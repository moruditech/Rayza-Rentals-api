import { enforceLimit } from '../../../platform/rate-limit/index.js';
import {
  AppError,
  type AdminVerificationDto,
  type VerificationDto,
} from '../../../shared/index.js';
import type { EventBus } from '../../../platform/events/index.js';
import type { Logger } from '../../../platform/logging/index.js';
import type { Clock } from '../../../platform/clock/index.js';
import type { RateLimiter } from '../../../platform/rate-limit/index.js';
import type { AuditApi } from '../../audit/index.js';
import type { LandlordsApi } from '../../landlords/index.js';
import { cleanDocument } from '../infra/document-files.js';
import type { Verification, VerificationRepository } from '../infra/verification-repository.js';

/** Files are removed this long after a decision, inside the 30-day limit (NFR-L3). */
const DELETE_AFTER_DAYS = 29;
/** Proposed (Implementation Plan 8.6). */
const LINK_MINUTES = 5;
const DAY_MS = 86_400_000;

/** Whether a room is this landlord's. The listings module answers it. */
export interface ListingOwnership {
  owns(userId: string, listingId: string): Promise<boolean>;
}

const toDto = ({ landlordUserId: _owner, ...dto }: Verification): VerificationDto => dto;

export function createVerificationService(deps: {
  repository: VerificationRepository;
  landlords: LandlordsApi;
  audit: AuditApi;
  clock: Clock;
  uploadLimiter: RateLimiter;
  listings: ListingOwnership;
  events: EventBus;
  logger: Logger;
}) {
  const { repository } = deps;

  const audit = (
    actor: { id: string; role: 'admin' | 'landlord' },
    action: string,
    id: string,
    meta?: Record<string, string>,
  ) =>
    deps.audit.record({
      actor,
      action,
      entity: { type: 'verification', id },
      ...(meta === undefined ? {} : { meta }),
    });

  return {
    listOwn: async (userId: string) => ({
      items: (await repository.list({ landlordUserId: userId })).map(toDto),
      tier: await deps.landlords.getTier(userId),
    }),

    hasSubmittedDocuments: (userId: string) => repository.hasDocuments(userId),

    upload: async (
      userId: string,
      files: Array<{ name: string; bytes: Buffer }>,
    ): Promise<VerificationDto> => {
      if (await repository.hasPending(userId, 'documents')) {
        throw new AppError('CONFLICT', { message: 'Your documents are already being reviewed.' });
      }
      await enforceLimit(deps.uploadLimiter, userId);
      const clean = [];
      for (const file of files) {
        clean.push({ name: file.name.slice(0, 100), ...(await cleanDocument(file.bytes)) });
      }
      const created = await repository.createDocuments(userId, clean, deps.clock.now());
      await audit({ id: userId, role: 'landlord' }, 'verification.submitted', created.id);
      return toDto(created);
    },

    requestVisit: async (
      userId: string,
      listingId: string,
      note: string,
      preferredDay?: string,
    ) => {
      // Another landlord's room must not reach the administrator's visit list.
      if (!(await deps.listings.owns(userId, listingId))) throw new AppError('NOT_FOUND');
      if (await repository.hasPending(userId, 'visit')) {
        throw new AppError('CONFLICT', { message: 'You already have a visit request waiting.' });
      }
      const created = await repository.createVisitRequest(
        userId,
        listingId,
        note,
        deps.clock.now(),
        preferredDay,
      );
      await audit({ id: userId, role: 'landlord' }, 'verification.visit_requested', created.id);
      return toDto(created);
    },

    queue: async (query: {
      landlordUserId?: string;
      status?: VerificationDto['status'];
    }): Promise<AdminVerificationDto[]> =>
      Promise.all(
        (await repository.list(query)).map(async (record) => ({
          ...record,
          landlordName:
            (await deps.landlords.getProfile(record.landlordUserId))?.displayName ?? 'Unknown',
          tier: await deps.landlords.getTier(record.landlordUserId),
        })),
      ),

    decide: async (
      adminId: string,
      id: string,
      decision: 'approve' | 'reject',
      reason: string | undefined,
    ): Promise<void> => {
      const record = await repository.find(id);
      if (record === null) throw new AppError('NOT_FOUND');
      if (record.status !== 'submitted') {
        throw new AppError('CONFLICT', { message: 'This has already been decided.' });
      }
      // Tier first: it is safe to repeat, so a failure here leaves the request open to try again.
      if (
        decision === 'approve' &&
        record.kind === 'documents' &&
        (await deps.landlords.getTier(record.landlordUserId)) === 'registered'
      ) {
        await deps.landlords.setTier({
          userId: record.landlordUserId,
          tier: 'documents_checked',
          adminId,
        });
      }
      const now = deps.clock.now();
      const status = decision === 'approve' ? 'approved' : 'rejected';
      const done = await repository.decide(record, {
        status,
        reason: decision === 'approve' ? undefined : reason,
        reviewerId: adminId,
        now,
        deleteAfter: new Date(now.getTime() + DELETE_AFTER_DAYS * DAY_MS),
      });
      if (!done) throw new AppError('CONFLICT', { message: 'This has already been decided.' });
      await audit({ id: adminId, role: 'admin' }, `verification.${status}`, id, {
        kind: record.kind,
      });
      // The decision is saved, so a failed email is logged, not returned.
      try {
        await deps.events.publish('VerificationDecided', {
          landlordUserId: record.landlordUserId,
          kind: record.kind,
          approved: decision === 'approve',
          reason: decision === 'approve' ? '' : (reason ?? ''),
        });
      } catch (error) {
        deps.logger.error('A verification handler failed', { verificationId: id, error });
      }
    },

    createLink: async (adminId: string, id: string, documentId: string) => {
      const now = deps.clock.now();
      const token = await repository.createLink(
        id,
        documentId,
        adminId,
        now,
        new Date(now.getTime() + LINK_MINUTES * 60_000),
      );
      if (token === null) throw new AppError('NOT_FOUND');
      return `/api/admin/verifications/${id}/documents/${documentId}?token=${token}`;
    },

    openDocument: async (adminId: string, id: string, documentId: string, token: string) => {
      const file = await repository.openLink(id, documentId, adminId, token, deps.clock.now());
      if (file === null) {
        throw new AppError('NOT_FOUND', {
          message: 'This link has been used or has expired. Create a new one.',
        });
      }
      await audit({ id: adminId, role: 'admin' }, 'verification.document_viewed', id);
      return file;
    },
  };
}

export type VerificationService = ReturnType<typeof createVerificationService>;
