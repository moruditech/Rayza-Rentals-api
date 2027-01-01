import type { Request } from 'express';
import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import {
  AppError,
  chargeCreateSchema,
  depositOutCreateSchema,
  paymentCreateSchema,
  tenantCreateSchema,
} from '../../shared/index.js';
import { rateLimit } from '../../platform/rate-limit/index.js';
import type { AuditApi } from '../audit/index.js';
import type { LandlordsApi } from '../landlords/index.js';
import type { ListingsApi } from '../listings/index.js';
import { createReceiptRepository, RECEIPTS_COLLECTION } from './infra/receipts.js';
import { createTenancyRepository, TENANCIES_COLLECTION } from './infra/repository.js';
import { createRentService } from './service.js';

const userId = (req: Request): string => {
  if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
  return req.auth.userId;
};
const listingId = (req: Request): string => String(req.params['listingId'] ?? '');
const param = (req: Request, name: string): string => String(req.params[name] ?? '');

export interface RentApi {
  /** A landlord's rent records, and any kept about this number as a tenant. */
  exportFor(input: { userId: string | null; mobile: string | null }): Promise<{
    asLandlord: unknown[];
    asTenant: unknown[];
  }>;
}

export function createRentModule(
  platform: Platform,
  modules: { listings: ListingsApi; landlords: LandlordsApi; audit: AuditApi },
): { module: AppModule; api: RentApi } {
  const tenancies = createTenancyRepository({
    getDb: () => platform.db.get(),
    cipher: platform.crypto.fieldCipher,
  });
  const receipts = createReceiptRepository({
    getDb: () => platform.db.get(),
    cipher: platform.crypto.fieldCipher,
  });
  const service = createRentService({
    tenancies,
    receipts,
    landlordName: async (id) => (await modules.landlords.getProfile(id))?.displayName ?? 'Landlord',
    listings: modules.listings,
    audit: modules.audit,
    clock: platform.clock,
  });

  // A room with a tenant on record is not listed again until they have moved out.
  modules.listings.beforeRelist(async (landlordUserId, id) => {
    if (await service.hasTenant(landlordUserId, id)) {
      throw new AppError('CONFLICT', {
        message: 'Mark the tenant as moved out before listing the room again.',
      });
    }
  });

  const module: AppModule = {
    name: 'rent',
    collections: [TENANCIES_COLLECTION, RECEIPTS_COLLECTION],
    registerIndexes: async (db) => {
      await tenancies.ensureIndexes(db);
      await receipts.ensureIndexes(db);
    },
    registerRoutes: ({ landlord, public: open }) => {
      // Codes are too long to guess. The limit stops anyone trying.
      open.get(
        '/receipts/:code',
        rateLimit({
          limiter: platform.limiters.database('receipt:check', { windowMs: 3_600_000, max: 30 }),
          key: (req) => req.clientIp,
        }),
        async (req, res) => {
          const receipt = await service.check(String(req.params['code'] ?? ''));
          if (receipt === null) throw new AppError('NOT_FOUND');
          res.json(receipt);
        },
      );
      landlord.get('/rent', async (req, res) => {
        res.json({ items: await service.summaries(userId(req)) });
      });
      landlord.get('/rent-overview', async (req, res) => {
        res.json(await service.overview(userId(req)));
      });
      landlord.get('/rent/:listingId', async (req, res) => {
        res.json({ tenancies: await service.read(userId(req), listingId(req)) });
      });
      landlord.post('/rent/:listingId', async (req, res) => {
        const tenant = tenantCreateSchema.parse(req.body ?? {});
        res
          .status(201)
          .json({ tenancies: await service.addTenant(userId(req), listingId(req), tenant) });
      });

      const base = '/rent/:listingId/tenants/:tenantId';
      const ids = (req: Request) => [userId(req), listingId(req), param(req, 'tenantId')] as const;

      landlord.patch(base, async (req, res) => {
        const tenant = tenantCreateSchema.parse(req.body ?? {});
        res.json({ tenancies: await service.editTenant(...ids(req), tenant) });
      });
      landlord.delete(base, async (req, res) => {
        await service.movedOut(...ids(req));
        res.status(204).end();
      });
      landlord.post(`${base}/payments`, async (req, res) => {
        const payment = paymentCreateSchema.parse(req.body ?? {});
        res.status(201).json({ tenancies: await service.addPayment(...ids(req), payment) });
      });
      landlord.patch(`${base}/payments/:paymentId`, async (req, res) => {
        const payment = paymentCreateSchema.parse(req.body ?? {});
        res.json({
          tenancies: await service.editPayment(...ids(req), param(req, 'paymentId'), payment),
        });
      });
      landlord.delete(`${base}/payments/:paymentId`, async (req, res) => {
        res.json({
          tenancies: await service.deletePayment(...ids(req), param(req, 'paymentId')),
        });
      });
      landlord.post(`${base}/charges`, async (req, res) => {
        const charge = chargeCreateSchema.parse(req.body ?? {});
        res.status(201).json({ tenancies: await service.addCharge(...ids(req), charge) });
      });
      landlord.delete(`${base}/charges/:chargeId`, async (req, res) => {
        res.json({ tenancies: await service.deleteCharge(...ids(req), param(req, 'chargeId')) });
      });
      landlord.post(`${base}/deposit`, async (req, res) => {
        const entry = depositOutCreateSchema.parse(req.body ?? {});
        res.status(201).json({ tenancies: await service.addDepositOut(...ids(req), entry) });
      });
      landlord.delete(`${base}/deposit/:entryId`, async (req, res) => {
        res.json({
          tenancies: await service.deleteDepositOut(...ids(req), param(req, 'entryId')),
        });
      });
    },
    registerSubscriptions: (bus) => {
      bus.subscribe('ListingDeleted', 'rent.onListingDeleted', service.forgetListing);
      bus.subscribe('LandlordDataDeleted', 'rent.onLandlordDeleted', service.forgetLandlord);
    },
  };
  const api: RentApi = {
    exportFor: async ({ userId, mobile }) => ({
      asLandlord:
        userId === null
          ? []
          : (await tenancies.list(userId)).map(({ listingId, data }) => ({ listingId, ...data })),
      asTenant:
        mobile === null
          ? []
          : (await tenancies.all())
              .filter(({ data }) => data.mobile === mobile)
              .map(({ listingId, data }) => ({ listingId, ...data })),
    }),
  };
  return { module, api };
}
