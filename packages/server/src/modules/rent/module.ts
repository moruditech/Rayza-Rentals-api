import type { Request } from 'express';
import type { AppModule } from '../../app/module.js';
import type { Platform } from '../../app/platform.js';
import { AppError, paymentCreateSchema, tenantCreateSchema } from '../../shared/index.js';
import type { AuditApi } from '../audit/index.js';
import type { ListingsApi } from '../listings/index.js';
import { createTenancyRepository, TENANCIES_COLLECTION } from './repository.js';
import { createRentService } from './service.js';

const userId = (req: Request): string => {
  if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
  return req.auth.userId;
};
const listingId = (req: Request): string => String(req.params['listingId'] ?? '');
const paymentId = (req: Request): string => String(req.params['paymentId'] ?? '');

export function createRentModule(
  platform: Platform,
  modules: { listings: ListingsApi; audit: AuditApi },
): { module: AppModule } {
  const tenancies = createTenancyRepository({
    getDb: () => platform.db.get(),
    cipher: platform.crypto.fieldCipher,
  });
  const service = createRentService({
    tenancies,
    listings: modules.listings,
    audit: modules.audit,
    clock: platform.clock,
  });

  const module: AppModule = {
    name: 'rent',
    collections: [TENANCIES_COLLECTION],
    registerIndexes: (db) => tenancies.ensureIndexes(db),
    registerRoutes: ({ landlord }) => {
      landlord.get('/rent', async (req, res) => {
        res.json({ items: await service.summaries(userId(req)) });
      });
      landlord.get('/rent/:listingId', async (req, res) => {
        res.json({ tenancy: await service.read(userId(req), listingId(req)) });
      });
      landlord.post('/rent/:listingId', async (req, res) => {
        const tenant = tenantCreateSchema.parse(req.body ?? {});
        res
          .status(201)
          .json({ tenancy: await service.addTenant(userId(req), listingId(req), tenant) });
      });
      landlord.post('/rent/:listingId/payments', async (req, res) => {
        const payment = paymentCreateSchema.parse(req.body ?? {});
        res
          .status(201)
          .json({ tenancy: await service.addPayment(userId(req), listingId(req), payment) });
      });
      landlord.patch('/rent/:listingId', async (req, res) => {
        const tenant = tenantCreateSchema.parse(req.body ?? {});
        res.json({ tenancy: await service.editTenant(userId(req), listingId(req), tenant) });
      });
      landlord.patch('/rent/:listingId/payments/:paymentId', async (req, res) => {
        const payment = paymentCreateSchema.parse(req.body ?? {});
        res.json({
          tenancy: await service.editPayment(
            userId(req),
            listingId(req),
            paymentId(req),
            payment,
          ),
        });
      });
      landlord.delete('/rent/:listingId/payments/:paymentId', async (req, res) => {
        res.json({
          tenancy: await service.deletePayment(userId(req), listingId(req), paymentId(req)),
        });
      });
      landlord.delete('/rent/:listingId', async (req, res) => {
        await service.movedOut(userId(req), listingId(req));
        res.status(204).end();
      });
    },
    registerSubscriptions: (bus) => {
      bus.subscribe('ListingDeleted', 'rent.onListingDeleted', service.forgetListing);
      bus.subscribe('LandlordDataDeleted', 'rent.onLandlordDeleted', service.forgetLandlord);
    },
  };
  return { module };
}
