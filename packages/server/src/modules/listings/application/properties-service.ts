import { AppError, type PropertyDto } from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import type { AuditApi } from '../../audit/index.js';
import type { LocationsApi, ResolvedArea } from '../../locations/index.js';
import type { ListingRepository } from '../infra/listing-repository.js';
import type { ApprovedVersions } from './approved.js';
import type {
  PropertyChanges,
  PropertyRecord,
  PropertyRepository,
} from '../infra/property-repository.js';
import { toPropertyDto } from './listing-dto.js';

export interface PropertyInput {
  areaId: string;
  exactAddress: string;
  latitude?: number | undefined;
  longitude?: number | undefined;
  landmarks?: string | undefined;
  livesOnProperty?: boolean | undefined;
}

export interface PropertyUpdate {
  areaId?: string | undefined;
  exactAddress?: string | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
  landmarks?: string | undefined;
  livesOnProperty?: boolean | undefined;
}

export interface PropertiesService {
  list(userId: string): Promise<PropertyDto[]>;
  get(userId: string, id: string): Promise<PropertyDto>;
  create(userId: string, input: PropertyInput): Promise<PropertyDto>;
  /** A changed address or area puts the property's published rooms in the review queue (D-09). */
  update(
    userId: string,
    id: string,
    update: PropertyUpdate,
  ): Promise<{ property: PropertyDto; returnedToReview: number }>;
}

const AREA_GONE = 'That area is not available. Choose another.';

/** About 1 km: two decimal places of latitude and longitude. The public location is never more exact than this (DR-2). */
export function approximateLocation(
  latitude: number,
  longitude: number,
): { lat: number; lng: number } {
  return { lat: Math.round(latitude * 100) / 100, lng: Math.round(longitude * 100) / 100 };
}

function publicLocationFor(
  latitude: number | undefined | null,
  longitude: number | undefined | null,
  area: ResolvedArea,
): { lat: number; lng: number } | null {
  if (
    latitude !== undefined &&
    latitude !== null &&
    longitude !== undefined &&
    longitude !== null
  ) {
    return approximateLocation(latitude, longitude);
  }
  return area.centroid;
}

export function createPropertiesService(deps: {
  properties: PropertyRepository;
  listings: ListingRepository;
  locations: LocationsApi;
  audit: AuditApi;
  clock: Clock;
  approved: ApprovedVersions;
  events: EventBus;
  logger: Logger;
}): PropertiesService {
  async function requireArea(areaId: string): Promise<ResolvedArea> {
    const area = await deps.locations.resolveArea(areaId);
    if (area === null) throw new AppError('VALIDATION_FAILED', { fields: { areaId: [AREA_GONE] } });
    return area;
  }

  async function owned(userId: string, id: string): Promise<PropertyRecord> {
    const found = await deps.properties.findOwned(userId, id);
    if (found === null) throw new AppError('NOT_FOUND');
    return found;
  }

  return {
    list: async (userId) => (await deps.properties.listOwned(userId)).map(toPropertyDto),

    get: async (userId, id) => toPropertyDto(await owned(userId, id)),

    create: async (userId, input) => {
      const area = await requireArea(input.areaId);
      const record = await deps.properties.insert(
        {
          landlordUserId: userId,
          areaId: area.areaId,
          areaName: area.areaName,
          townName: area.townName,
          exactAddress: input.exactAddress,
          latitude: input.latitude,
          longitude: input.longitude,
          landmarks: input.landmarks,
          livesOnProperty: input.livesOnProperty ?? false,
          publicLocation: publicLocationFor(input.latitude, input.longitude, area),
        },
        deps.clock.now(),
      );
      await deps.audit.record({
        actor: { id: userId, role: 'landlord' },
        action: 'property.created',
        entity: { type: 'property', id: record.id },
      });
      return toPropertyDto(record);
    },

    update: async (userId, id, update) => {
      const before = await owned(userId, id);
      const changes: PropertyChanges = {};
      const fields: string[] = [];
      let reviewNeeded = false;
      let area: ResolvedArea | null = null;

      if (update.areaId !== undefined && update.areaId !== before.areaId) {
        area = await requireArea(update.areaId);
        changes.areaId = area.areaId;
        changes.areaName = area.areaName;
        changes.townName = area.townName;
        fields.push('areaId');
        reviewNeeded = true;
      }
      if (update.exactAddress !== undefined && update.exactAddress !== before.exactAddress) {
        changes.exactAddress = update.exactAddress;
        fields.push('exactAddress');
        reviewNeeded = true;
      }
      if (update.latitude !== undefined && update.longitude !== undefined) {
        if (update.latitude !== before.latitude || update.longitude !== before.longitude) {
          changes.coordinates = { latitude: update.latitude, longitude: update.longitude };
          fields.push('coordinates');
          reviewNeeded = true;
        }
      }
      if (update.landmarks !== undefined && update.landmarks !== (before.landmarks ?? '')) {
        changes.landmarks = update.landmarks === '' ? null : update.landmarks;
        fields.push('landmarks');
      }
      if (
        update.livesOnProperty !== undefined &&
        update.livesOnProperty !== before.livesOnProperty
      ) {
        changes.livesOnProperty = update.livesOnProperty;
        fields.push('livesOnProperty');
      }
      if (fields.length === 0) return { property: toPropertyDto(before), returnedToReview: 0 };

      if (fields.includes('areaId') || fields.includes('coordinates')) {
        const currentArea = area ?? (await requireArea(changes.areaId ?? before.areaId));
        const lat = changes.coordinates?.latitude ?? before.latitude;
        const lng = changes.coordinates?.longitude ?? before.longitude;
        changes.publicLocation = publicLocationFor(lat, lng, currentArea);
      }

      const now = deps.clock.now();
      const rooms = (await deps.listings.listOwned(userId)).filter(
        (room) => room.propertyId === id,
      );
      if (reviewNeeded) for (const room of rooms) await deps.approved.keep(room);
      const saved = await deps.properties.update(userId, id, changes, now);
      if (saved === null) throw new AppError('NOT_FOUND');
      if (area !== null)
        await deps.listings.syncArea(
          userId,
          id,
          { areaId: area.areaId, areaName: area.areaName, townName: area.townName },
          now,
        );
      let queued = 0;
      if (reviewNeeded) {
        await deps.listings.reviewRentedForProperty(userId, id, now);
        for (const room of rooms) {
          if (await deps.approved.settle(userId, room.id)) queued += 1;
        }
      }

      if (reviewNeeded) {
        for (const room of rooms) {
          try {
            await deps.events.publish('ListingEdited', {
              listingId: room.id,
              landlordUserId: userId,
            });
          } catch (error) {
            deps.logger.error('A listing edit handler failed', { listingId: room.id, error });
          }
        }
      }

      await deps.audit.record({
        actor: { id: userId, role: 'landlord' },
        action: 'property.updated',
        entity: { type: 'property', id },
        fields,
        meta: { rooms: rooms.length },
      });
      return { property: toPropertyDto(saved), returnedToReview: queued };
    },
  };
}
