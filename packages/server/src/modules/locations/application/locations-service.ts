import { AppError, type LocationDto, type LocationType } from '../../../shared/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { AuditApi } from '../../audit/index.js';
import { requiredParentType, slugFromName } from '../domain/location-rules.js';
import {
  DuplicateLocationError,
  type LocationRecord,
  type LocationRepository,
} from '../infra/location-repository.js';

export interface ResolvedArea {
  areaId: string;
  areaName: string;
  townId: string;
  townName: string;
  /** The centre of the area, for the approximate public location (DR-2). Null if none is set. */
  centroid: { lat: number; lng: number } | null;
}

/** Public API of the locations module (Architecture 3.3, Section 3.1). */
export interface LocationsApi {
  /** Active locations, for the search filters and the listing editor (GET /api/locations). */
  listActive(): Promise<LocationDto[]>;
  /** The area and its town. Null if the area does not exist or is switched off. */
  resolveArea(areaId: string): Promise<ResolvedArea | null>;
  /** Creates a location if it does not exist yet. Used by the seed script. */
  ensure(input: {
    type: LocationType;
    name: string;
    parentId: string | null;
    centroid?: { lat: number; lng: number };
  }): Promise<LocationDto>;
}

const toDto = ({ centroid: _centroid, ...dto }: LocationRecord): LocationDto => dto;

export interface AdminLocations {
  list(): Promise<LocationDto[]>;
  create(
    admin: { id: string },
    input: {
      type: LocationType;
      name: string;
      parentId: string | null;
      latitude?: number | undefined;
      longitude?: number | undefined;
    },
  ): Promise<LocationDto>;
  update(
    admin: { id: string },
    id: string,
    changes: {
      name?: string | undefined;
      active?: boolean | undefined;
      latitude?: number | undefined;
      longitude?: number | undefined;
    },
  ): Promise<LocationDto>;
}

export function createLocationsService(deps: {
  repository: LocationRepository;
  audit: AuditApi;
  clock: Clock;
}): { api: LocationsApi; admin: AdminLocations } {
  const { repository } = deps;

  async function create(input: {
    type: LocationType;
    name: string;
    parentId: string | null;
    centroid?: { lat: number; lng: number };
    active?: boolean;
  }): Promise<LocationRecord> {
    const expected = requiredParentType(input.type);
    if (expected === null) {
      if (input.parentId !== null) {
        throw new AppError('VALIDATION_FAILED', {
          fields: { parentId: ['A province has no parent.'] },
        });
      }
    } else {
      const parent = input.parentId === null ? null : await repository.findById(input.parentId);
      if (parent === null || parent.type !== expected) {
        throw new AppError('VALIDATION_FAILED', {
          fields: { parentId: [`Choose the ${expected} this belongs to.`] },
        });
      }
    }
    const slug = slugFromName(input.name);
    if (slug === '')
      throw new AppError('VALIDATION_FAILED', { fields: { name: ['Enter a name.'] } });
    try {
      return await repository.insert({ ...input, slug }, deps.clock.now());
    } catch (error) {
      if (error instanceof DuplicateLocationError) {
        throw new AppError('CONFLICT', {
          fields: { name: ['A place with this name already exists here.'] },
        });
      }
      throw error;
    }
  }

  const api: LocationsApi = {
    listActive: async () => {
      const active = await repository.list({ activeOnly: true });
      const ids = new Set(active.map((place) => place.id));
      // A hidden town hides its areas too.
      return active
        .filter((place) => place.parentId === null || ids.has(place.parentId))
        .map(toDto);
    },

    resolveArea: async (areaId) => {
      const area = await repository.findById(areaId);
      if (area === null || area.type !== 'area' || !area.active || area.parentId === null)
        return null;
      const town = await repository.findById(area.parentId);
      if (town === null || !town.active) return null;
      return {
        areaId: area.id,
        areaName: area.name,
        townId: town.id,
        townName: town.name,
        centroid: area.centroid,
      };
    },

    ensure: async (input) => {
      const existing = await repository.findBySlug(input.parentId, slugFromName(input.name));
      return toDto(existing ?? (await create(input)));
    },
  };

  const admin: AdminLocations = {
    list: async () => (await repository.list({ activeOnly: false })).map(toDto),

    create: async (actor, input) => {
      const centroid =
        input.latitude !== undefined && input.longitude !== undefined
          ? { lat: input.latitude, lng: input.longitude }
          : undefined;
      const created = await create({
        type: input.type,
        name: input.name,
        parentId: input.parentId,
        ...(centroid === undefined ? {} : { centroid }),
        // A new town stays hidden until the administrator switches it on.
        ...(input.type === 'town' ? { active: false } : {}),
      });
      await deps.audit.record({
        actor: { id: actor.id, role: 'admin' },
        action: 'location.created',
        entity: { type: 'location', id: created.id },
        meta: { locationType: created.type },
      });
      return toDto(created);
    },

    update: async (actor, id, changes) => {
      const set: Parameters<LocationRepository['update']>[1] = {};
      const fields: string[] = [];
      if (changes.name !== undefined) {
        const slug = slugFromName(changes.name);
        if (slug === '')
          throw new AppError('VALIDATION_FAILED', { fields: { name: ['Enter a name.'] } });
        set.name = changes.name;
        set.slug = slug;
        fields.push('name');
      }
      if (changes.active !== undefined) {
        set.active = changes.active;
        fields.push('active');
      }
      if (changes.latitude !== undefined && changes.longitude !== undefined) {
        set.centroid = { lat: changes.latitude, lng: changes.longitude };
        fields.push('centroid');
      }
      if (fields.length === 0)
        throw new AppError('VALIDATION_FAILED', { fields: { _form: ['Nothing to update.'] } });

      let updated: LocationRecord | null;
      try {
        updated = await repository.update(id, set, deps.clock.now());
      } catch (error) {
        if (error instanceof DuplicateLocationError) {
          throw new AppError('CONFLICT', {
            fields: { name: ['A place with this name already exists here.'] },
          });
        }
        throw error;
      }
      if (updated === null) throw new AppError('NOT_FOUND');
      await deps.audit.record({
        actor: { id: actor.id, role: 'admin' },
        action: 'location.updated',
        entity: { type: 'location', id },
        fields,
      });
      return toDto(updated);
    },
  };

  return { api, admin };
}
