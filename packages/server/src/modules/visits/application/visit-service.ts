import {
  AppError,
  MAX_VISIT_PHOTOS,
  type AdminVisitDto,
  type LandlordVisitDto,
  type RoomCondition,
  type VisitResult,
  type VisitRoomDto,
  type VisitStatus,
  type VisitSummaryDto,
  type VisitTab,
} from '../../../shared/index.js';
import { sastDay, type Clock } from '../../../platform/clock/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import { enforceLimit, type RateLimiter } from '../../../platform/rate-limit/index.js';
import type { AuditApi } from '../../audit/index.js';
import type { LandlordsApi } from '../../landlords/index.js';
import type { ListingsApi, VisitFacts } from '../../listings/index.js';
import {
  badgeEnds,
  badgeKeys,
  checklist,
  differencesAddressed,
  itemName,
  listedItems,
  missingFrom,
} from '../domain/checklist.js';
import { emptyDetails, type Visit, type VisitRepository } from '../infra/visit-repository.js';
import { cleanVisitPhoto } from '../infra/visit-photo.js';

const DAY_MS = 86_400_000;
/** A badge is listed as due again this long before it ends. */
const DUE_DAYS = 30;
const PHOTO_MONTHS = 12;
const RECORD_MONTHS = 24;

/** A room has at most one of these at a time. */
const OPEN: readonly VisitStatus[] = [
  'requested',
  'scheduled',
  'in_progress',
  'needs_fixing',
  'to_confirm',
];
/** Where an agent may still work through the checklist. From "to confirm" it starts a new inspection. */
const INSPECTABLE = OPEN;

export interface Staff {
  id: string;
  name: string;
}

export interface LegacyVisitRequest {
  id: string;
  landlordUserId: string;
  listingId: string;
  note: string;
  preferredDay: string | null;
  createdAt: Date;
}

/** Requests made before visits had their own records. */
export interface LegacyRequests {
  pending(): Promise<LegacyVisitRequest[]>;
  remove(id: string): Promise<void>;
}

const monthsBefore = (time: Date, months: number): Date => {
  const result = new Date(time.getTime());
  result.setUTCMonth(result.getUTCMonth() - months);
  return result;
};

const conflict = (message: string): AppError => new AppError('CONFLICT', { message });
const CHANGED = 'This visit changed while you were working. Reload and try again.';

export function createVisitService(deps: {
  repository: VisitRepository;
  listings: ListingsApi['visits'];
  condemn: (listingId: string) => Promise<boolean>;
  landlords: LandlordsApi;
  staff: () => Promise<Staff[]>;
  legacy: LegacyRequests;
  events: EventBus;
  audit: AuditApi;
  clock: Clock;
  logger: Logger;
  requestLimiter: RateLimiter;
}) {
  const { repository, listings } = deps;

  const audit = (
    actor: { id: string; role: 'admin' | 'landlord' } | { id: null; role: 'system' },
    action: string,
    id: string,
  ) => deps.audit.record({ actor, action, entity: { type: 'visit', id } });
  const byStaff = (id: string) => ({ id, role: 'admin' as const });
  const bySystem = { id: null, role: 'system' as const };

  const nameOf = async (staffId: string): Promise<string | null> =>
    (await deps.staff()).find((member) => member.id === staffId)?.name ?? null;

  async function found(id: string): Promise<Visit> {
    const visit = await repository.find(id);
    if (visit === null) throw new AppError('NOT_FOUND');
    return visit;
  }

  async function factsOf(listingId: string): Promise<VisitFacts> {
    const facts = await listings.one(listingId);
    if (facts === null) throw new AppError('NOT_FOUND', { message: 'This room was removed.' });
    return facts;
  }

  /** Saves a change, reading again if another save got in first. */
  async function change(
    id: string,
    apply: (visit: Visit) => Promise<Visit> | Visit,
  ): Promise<Visit> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const visit = await found(id);
      const next = await apply(visit);
      if (await repository.save(next, deps.clock.now())) return next;
    }
    throw conflict(CHANGED);
  }

  function assertStatus(visit: Visit, allowed: readonly VisitStatus[]): void {
    if (!allowed.includes(visit.status)) throw conflict('This visit is already closed.');
  }

  const publish = async (
    visit: Visit,
    facts: VisitFacts,
    update: {
      kind: 'scheduled' | 'declined' | 'needs_fixing' | 'not_genuine';
      detail: string;
    },
  ): Promise<void> => {
    try {
      await deps.events.publish('VisitUpdated', {
        landlordUserId: visit.landlordUserId,
        areaName: facts.areaName,
        ...update,
      });
    } catch (error) {
      deps.logger.error('A visit handler failed', { visitId: visit.id, error });
    }
  };

  /** Earlier badges of a room make way for what was found now. */
  async function replaceEarlier(listingId: string, exceptId: string): Promise<void> {
    for (const earlier of await repository.ofListing(listingId)) {
      if (earlier.id === exceptId || !['visited', 'expired'].includes(earlier.status)) continue;
      await repository.save({ ...earlier, status: 'replaced' }, deps.clock.now());
    }
  }

  async function mark(id: string, facts: VisitFacts, visitedAt: (visit: Visit) => Date) {
    const saved = await change(id, (visit) => {
      assertStatus(visit, INSPECTABLE);
      const at = visitedAt(visit);
      return {
        ...visit,
        status: 'visited',
        visitedAt: at,
        expiresAt: badgeEnds(at),
        badgeKeys: badgeKeys(facts),
      };
    });
    await replaceEarlier(facts.id, id);
    await listings.setVisited(facts.id, saved.visitedAt);
  }

  /** Brings a room's visit records in line with what its listing says now. */
  async function reconcile(listingId: string): Promise<void> {
    const records = await repository.ofListing(listingId);
    if (records.length === 0) return;
    const facts = await listings.one(listingId);
    if (facts === null) return repository.removeOfListing(listingId);
    const now = deps.clock.now();
    for (const visit of records) {
      if (visit.status === 'visited') {
        const ended = visit.expiresAt !== null && visit.expiresAt <= now;
        if (!ended && visit.badgeKeys === badgeKeys(facts)) continue;
        const status = ended ? 'expired' : 'to_confirm';
        if (!(await repository.save({ ...visit, status }, now))) continue;
        await listings.setVisited(listingId, null);
        await audit(bySystem, 'visit.badge_removed', visit.id);
      } else if (visit.status === 'needs_fixing' && differencesAddressed(facts, visit.checks)) {
        await repository.save({ ...visit, status: 'to_confirm' }, now);
      }
    }
  }

  async function summary(visit: Visit, facts: VisitFacts): Promise<VisitSummaryDto> {
    return {
      id: visit.id,
      listingId: visit.listingId,
      status: visit.status,
      source: visit.source,
      roomName: facts.roomName,
      landlordName:
        (await deps.landlords.getProfile(visit.landlordUserId))?.displayName ?? 'Unknown',
      preferredDay: visit.preferredDay,
      scheduledDay: visit.scheduledDay,
      agentId: visit.agentId,
      agentName: visit.agentName,
      visitedAt: visit.visitedAt?.toISOString() ?? null,
      expiresAt: visit.expiresAt?.toISOString() ?? null,
      live: facts.approved && (await deps.landlords.canPublish(visit.landlordUserId)),
      createdAt: visit.createdAt.toISOString(),
    };
  }

  async function detail(id: string): Promise<AdminVisitDto> {
    const visit = await found(id);
    const facts = await factsOf(visit.listingId);
    const contact = await deps.landlords.getContact(visit.landlordUserId);
    return {
      ...(await summary(visit, facts)),
      address: `${facts.address}, ${facts.areaName}`,
      mobile: contact?.mobile ?? null,
      whatsappNumber: contact?.whatsappNumber ?? null,
      note: visit.note,
      items: checklist(facts, visit.checks),
      missing: missingFrom(facts),
      condition: visit.condition,
      notes: visit.notes,
      listingPhotos: facts.photos,
      photos: visit.photos.map((photo) => ({
        id: photo.id,
        url: `/api/admin/visits/${visit.id}/photos/${photo.id}`,
      })),
      history: (await repository.ofListing(visit.listingId))
        .filter((earlier) => earlier.id !== visit.id)
        .map((earlier) => ({
          id: earlier.id,
          status: earlier.status,
          at: (earlier.inspectedAt ?? earlier.createdAt).toISOString(),
          agentName: earlier.agentName,
          condition: earlier.condition,
        })),
    };
  }

  const blank = (facts: VisitFacts, now: Date): Visit => ({
    ...emptyDetails(),
    id: repository.newId(),
    listingId: facts.id,
    landlordUserId: facts.landlordUserId,
    status: 'requested',
    source: 'landlord',
    preferredDay: null,
    scheduledDay: null,
    agentId: null,
    photos: [],
    createdAt: now,
    updatedAt: now,
    inspectedAt: null,
    visitedAt: null,
    expiresAt: null,
    revision: 0,
  });

  /** The work of an agent at the door: starting over if the room was waiting to be confirmed. */
  async function working(visit: Visit, staffId: string): Promise<Visit> {
    assertStatus(visit, INSPECTABLE);
    const restart = visit.status === 'to_confirm';
    return {
      ...visit,
      ...(restart ? { checks: {}, condition: null, visitedAt: null, expiresAt: null } : {}),
      status: visit.status === 'needs_fixing' ? 'needs_fixing' : 'in_progress',
      agentId: staffId,
      agentName: await nameOf(staffId),
      inspectedAt: deps.clock.now(),
    };
  }

  return {
    reconcile,
    detail,

    /* ---------- Landlord ---------- */

    ask: async (
      userId: string,
      input: { listingIds: string[]; note: string; preferredDay: string | null },
    ): Promise<void> => {
      const own = new Map((await listings.ofLandlord(userId)).map((room) => [room.id, room]));
      // Another landlord's room must not reach the staff's visit list.
      const rooms = [...new Set(input.listingIds)].map((id) => {
        const room = own.get(id);
        if (room === undefined) throw new AppError('NOT_FOUND');
        return room;
      });
      await enforceLimit(deps.requestLimiter, userId);
      const waiting = new Set(
        (await repository.ofLandlord(userId))
          .filter((visit) => OPEN.includes(visit.status))
          .map((visit) => visit.listingId),
      );
      const fresh = rooms.filter((room) => !waiting.has(room.id));
      if (fresh.length === 0) throw conflict('A visit is already waiting for this room.');
      for (const room of fresh) {
        const visit = {
          ...blank(room, deps.clock.now()),
          note: input.note,
          preferredDay: input.preferredDay,
        };
        await repository.insert(visit);
        await audit({ id: userId, role: 'landlord' }, 'visit.requested', visit.id);
      }
    },

    ofLandlord: async (userId: string) => {
      const rooms = new Map((await listings.ofLandlord(userId)).map((room) => [room.id, room]));
      const visits = (await repository.ofLandlord(userId)).filter(
        (visit) => visit.status !== 'replaced' && rooms.has(visit.listingId),
      );
      const items: LandlordVisitDto[] = visits.map((visit) => {
        const facts = rooms.get(visit.listingId) as VisitFacts;
        return {
          id: visit.id,
          listingId: visit.listingId,
          roomName: facts.roomName,
          status: visit.status,
          preferredDay: visit.preferredDay,
          scheduledDay: visit.scheduledDay,
          declineReason: visit.status === 'declined' ? visit.declineReason : null,
          visitedAt: visit.visitedAt?.toISOString() ?? null,
          expiresAt: visit.expiresAt?.toISOString() ?? null,
          fixes:
            visit.status === 'needs_fixing'
              ? checklist(facts, visit.checks).filter(
                  (item) => visit.checks[item.key]?.result === 'differs',
                )
              : [],
        };
      });
      const live = await deps.landlords.canPublish(userId);
      return {
        items,
        rooms: [...rooms.values()].map((room): VisitRoomDto => roomDto(room, visits, live)),
      };
    },

    /* ---------- Staff ---------- */

    agents: () => deps.staff(),

    list: async (tab: VisitTab): Promise<VisitSummaryDto[]> => {
      const dueBy = new Date(deps.clock.now().getTime() + DUE_DAYS * DAY_MS);
      const visits = await repository.byStatus(tab === 'due' ? ['visited', 'expired'] : [tab]);
      const wanted =
        tab === 'due'
          ? visits.filter(
              (visit) =>
                visit.status === 'expired' ||
                (visit.expiresAt !== null && visit.expiresAt <= dueBy),
            )
          : visits;
      const out: VisitSummaryDto[] = [];
      for (const visit of wanted) {
        const facts = await listings.one(visit.listingId);
        if (facts !== null) out.push(await summary(visit, facts));
      }
      return out;
    },

    rooms: async (landlordUserId: string) => {
      const profile = await deps.landlords.getProfile(landlordUserId);
      if (profile === null) throw new AppError('NOT_FOUND');
      const contact = await deps.landlords.getContact(landlordUserId);
      const visits = await repository.ofLandlord(landlordUserId);
      const live = await deps.landlords.canPublish(landlordUserId);
      return {
        landlordName: profile.displayName,
        mobile: contact?.mobile ?? null,
        whatsappNumber: contact?.whatsappNumber ?? null,
        items: (await listings.ofLandlord(landlordUserId)).map((room) =>
          roomDto(room, visits, live),
        ),
      };
    },

    /** Door to door: the room's open visit, or a new one for the agent standing there. */
    start: async (staffId: string, listingId: string): Promise<AdminVisitDto> => {
      const facts = await factsOf(listingId);
      const open = (await repository.ofListing(listingId)).find((visit) =>
        OPEN.includes(visit.status),
      );
      if (open !== undefined) return detail(open.id);
      const now = deps.clock.now();
      const visit: Visit = {
        ...blank(facts, now),
        status: 'scheduled',
        source: 'staff',
        scheduledDay: sastDay(now),
        agentId: staffId,
        agentName: await nameOf(staffId),
      };
      await repository.insert(visit);
      await audit(byStaff(staffId), 'visit.started', visit.id);
      return detail(visit.id);
    },

    schedule: async (staffId: string, id: string, agentId: string, day: string): Promise<void> => {
      const agentName = await nameOf(agentId);
      if (agentName === null) {
        throw new AppError('VALIDATION_FAILED', { fields: { agentId: ['Choose an agent.'] } });
      }
      const saved = await change(id, (visit) => {
        assertStatus(visit, ['requested', 'scheduled']);
        return { ...visit, status: 'scheduled', agentId, agentName, scheduledDay: day };
      });
      await audit(byStaff(staffId), 'visit.scheduled', id);
      const facts = await factsOf(saved.listingId);
      if (saved.source === 'landlord') {
        await publish(saved, facts, { kind: 'scheduled', detail: day });
      }
    },

    decline: async (staffId: string, id: string, reason: string): Promise<void> => {
      const saved = await change(id, (visit) => {
        assertStatus(visit, ['requested', 'scheduled']);
        return { ...visit, status: 'declined', declineReason: reason };
      });
      await audit(byStaff(staffId), 'visit.declined', id);
      const facts = await factsOf(saved.listingId);
      if (saved.source === 'landlord') {
        await publish(saved, facts, { kind: 'declined', detail: reason });
      }
    },

    check: async (
      staffId: string,
      id: string,
      input: { key: string; result: VisitResult; note: string },
    ): Promise<AdminVisitDto> => {
      const visit = await found(id);
      const facts = await factsOf(visit.listingId);
      const listed = listedItems(facts).find((item) => item.key === input.key);
      if (listed === undefined) throw conflict('The listing changed. Reload and check it again.');
      await change(id, async (current) => {
        const next = await working(current, staffId);
        return {
          ...next,
          checks: {
            ...next.checks,
            [input.key]: { result: input.result, note: input.note, value: listed.value },
          },
        };
      });
      return detail(id);
    },

    report: async (
      staffId: string,
      id: string,
      input: { condition?: RoomCondition | undefined; notes?: string | undefined },
    ): Promise<AdminVisitDto> => {
      await change(id, async (current) => {
        const next = await working(current, staffId);
        return {
          ...next,
          condition: input.condition ?? next.condition,
          notes: input.notes ?? next.notes,
        };
      });
      return detail(id);
    },

    addPhoto: async (staffId: string, id: string, bytes: Buffer): Promise<AdminVisitDto> => {
      const visit = await found(id);
      assertStatus(visit, INSPECTABLE);
      const full = () => conflict(`You can add up to ${MAX_VISIT_PHOTOS} photos.`);
      if (visit.photos.length >= MAX_VISIT_PHOTOS) throw full();
      const photo = await repository.putPhoto(visit.landlordUserId, await cleanVisitPhoto(bytes));
      try {
        await change(id, async (current) => {
          const next = await working(current, staffId);
          if (next.photos.length >= MAX_VISIT_PHOTOS) throw full();
          return { ...next, photos: [...next.photos, photo] };
        });
      } catch (error) {
        await repository.removePhotoFile(photo.key);
        throw error;
      }
      return detail(id);
    },

    photo: async (id: string, photoId: string): Promise<Buffer> => {
      const photo = (await found(id)).photos.find((entry) => entry.id === photoId);
      if (photo === undefined) throw new AppError('NOT_FOUND');
      return repository.getPhoto(photo);
    },

    finish: async (
      staffId: string,
      id: string,
      input: {
        outcome: 'visited' | 'needs_fixing' | 'no_access' | 'not_genuine';
        newDay?: string | undefined;
        note?: string | undefined;
      },
    ): Promise<void> => {
      const visit = await found(id);
      assertStatus(visit, INSPECTABLE);
      const facts = await factsOf(visit.listingId);
      const agentName = await nameOf(staffId);
      const now = deps.clock.now();

      if (input.outcome === 'no_access') {
        await change(id, (current) => {
          assertStatus(current, INSPECTABLE);
          return {
            ...current,
            status: current.status === 'needs_fixing' ? 'needs_fixing' : 'scheduled',
            agentId: staffId,
            agentName,
            scheduledDay: input.newDay ?? current.scheduledDay,
          };
        });
        await audit(byStaff(staffId), 'visit.no_access', id);
        return;
      }

      if (input.outcome === 'not_genuine') {
        const saved = await change(id, (current) => {
          assertStatus(current, INSPECTABLE);
          return {
            ...current,
            status: 'not_genuine',
            agentId: staffId,
            agentName,
            notes: [current.notes, input.note].filter(Boolean).join('\n'),
            inspectedAt: now,
          };
        });
        await deps.condemn(facts.id);
        await listings.setVisited(facts.id, null);
        await replaceEarlier(facts.id, id);
        await audit(byStaff(staffId), 'visit.not_genuine', id);
        await publish(saved, facts, { kind: 'not_genuine', detail: '' });
        return;
      }

      if (visit.condition === null) {
        throw new AppError('VALIDATION_FAILED', {
          fields: { condition: ['Choose the condition of the room.'] },
        });
      }
      const items = checklist(facts, visit.checks);

      if (input.outcome === 'visited') {
        if (missingFrom(facts).length > 0) {
          throw conflict('The listing needs a room type, rent, sharing and at least 3 photos.');
        }
        if (items.some((item) => item.result !== 'matches')) {
          throw conflict('Every item must match before the room is marked as visited.');
        }
        await mark(id, facts, () => now);
        await audit(byStaff(staffId), 'visit.visited', id);
        return;
      }

      const differing = items.filter((item) => item.result === 'differs');
      if (differing.length === 0) throw conflict('Mark what differs first.');
      const saved = await change(id, (current) => {
        assertStatus(current, INSPECTABLE);
        return {
          ...current,
          status: 'needs_fixing',
          agentId: staffId,
          agentName,
          inspectedAt: now,
          visitedAt: null,
          expiresAt: null,
        };
      });
      await listings.setVisited(facts.id, null);
      await replaceEarlier(facts.id, id);
      await audit(byStaff(staffId), 'visit.needs_fixing', id);
      await publish(saved, facts, {
        kind: 'needs_fixing',
        detail: differing
          .map((item) => (item.note === '' ? itemName(item) : `${itemName(item)}: ${item.note}`))
          .join('; '),
      });
    },

    confirm: async (staffId: string, id: string): Promise<void> => {
      const visit = await found(id);
      if (visit.status !== 'to_confirm')
        throw conflict('This visit is not waiting to be confirmed.');
      const facts = await factsOf(visit.listingId);
      if (missingFrom(facts).length > 0) {
        throw conflict('The listing needs a room type, rent, sharing and at least 3 photos.');
      }
      const now = deps.clock.now();
      // Confirming keeps the date of the inspection. Only a new inspection renews the 12 months.
      const at = visit.visitedAt ?? visit.inspectedAt ?? now;
      if (badgeEnds(at) <= now) throw conflict('That visit is over a year old. Visit again.');
      await change(id, (current) => ({
        ...current,
        checks: Object.fromEntries(
          listedItems(facts).map((item) => [
            item.key,
            { result: 'matches', note: current.checks[item.key]?.note ?? '', value: item.value },
          ]),
        ),
      }));
      await mark(id, facts, () => at);
      await audit(byStaff(staffId), 'visit.confirmed', id);
    },

    /** Requests to arrange and rooms to confirm, for the daily staff summary. */
    countPending: () => repository.count(['requested', 'to_confirm']),

    /** A landlord's visits without photos or staff notes, for a data export. */
    exportFor: async (userId: string) =>
      (await repository.ofLandlord(userId)).map((visit) => ({
        listingId: visit.listingId,
        status: visit.status,
        note: visit.note,
        preferredDay: visit.preferredDay,
        scheduledDay: visit.scheduledDay,
        inspectedAt: visit.inspectedAt?.toISOString() ?? null,
        visitedAt: visit.visitedAt?.toISOString() ?? null,
        condition: visit.condition,
        createdAt: visit.createdAt.toISOString(),
      })),

    removeOfLandlord: (userId: string) => repository.removeOfLandlord(userId),
    removeOfListing: (listingId: string) => repository.removeOfListing(listingId),

    /** Moves requests and badges from before this module into visit records. Safe to run again. */
    adopt: async (): Promise<void> => {
      for (const request of await deps.legacy.pending()) {
        const facts = await listings.one(request.listingId);
        const open = (await repository.ofListing(request.listingId)).some((visit) =>
          OPEN.includes(visit.status),
        );
        if (facts !== null && !open) {
          await repository.insert({
            ...blank(facts, request.createdAt),
            note: request.note,
            preferredDay: request.preferredDay,
          });
        }
        await deps.legacy.remove(request.id);
      }
      for (const listingId of await listings.visitedIds()) {
        if ((await repository.ofListing(listingId)).length > 0) continue;
        const facts = await listings.one(listingId);
        if (facts === null) continue;
        const recorded = await deps.audit.list({
          action: 'listing.visit_recorded',
          entityId: listingId,
          limit: 1,
        });
        const at = new Date(recorded.items[0]?.at ?? facts.visitedAt ?? facts.updatedAt);
        const now = deps.clock.now();
        const ended = badgeEnds(at) <= now;
        await repository.insert({
          ...blank(facts, now),
          status: ended ? 'expired' : 'visited',
          source: 'staff',
          inspectedAt: at,
          visitedAt: at,
          expiresAt: badgeEnds(at),
          badgeKeys: badgeKeys(facts),
        });
        await listings.setVisited(listingId, ended ? null : at);
      }
    },

    /** Daily: ends old badges, catches missed edits and deletes what is past its time. */
    tidy: async (): Promise<void> => {
      for (const visit of await repository.byStatus(['visited', 'needs_fixing'])) {
        await reconcile(visit.listingId);
      }
      const now = deps.clock.now();
      await repository.removePhotosBefore(monthsBefore(now, PHOTO_MONTHS));
      await repository.removeUntouchedSince(monthsBefore(now, RECORD_MONTHS));
    },
  };

  function roomDto(room: VisitFacts, visits: Visit[], landlordLive: boolean): VisitRoomDto {
    const open = visits.find((visit) => visit.listingId === room.id && OPEN.includes(visit.status));
    return {
      listingId: room.id,
      roomName: room.roomName,
      status: room.status,
      badge: !room.visited ? null : room.approved && landlordLive ? 'visited' : 'visited_not_live',
      visitedAt: room.visited ? (room.visitedAt?.toISOString() ?? null) : null,
      openVisit: open === undefined ? null : { id: open.id, status: open.status },
    };
  }
}

export type VisitService = ReturnType<typeof createVisitService>;
