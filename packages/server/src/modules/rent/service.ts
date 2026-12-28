import {
  AppError,
  type PaymentCreate,
  type RentSummaryDto,
  type TenancyDto,
  type TenantCreate,
} from '../../shared/index.js';
import type { Clock } from '../../platform/clock/index.js';
import type { AuditApi } from '../audit/index.js';
import type { ListingsApi } from '../listings/index.js';
import type { Tenancy, TenancyData, TenancyRepository } from './repository.js';
import { rentStatus } from './status.js';

const MAX_PAYMENTS = 600;

/** The rent tracker. Only the landlord who owns the room can read or change it. */
export function createRentService(deps: {
  tenancies: TenancyRepository;
  listings: ListingsApi;
  audit: AuditApi;
  clock: Clock;
}) {
  const today = () =>
    new Date(deps.clock.now().getTime() + 2 * 3_600_000).toISOString().slice(0, 10);

  const audit = (userId: string, action: string, listingId: string) =>
    deps.audit.record({
      actor: { id: userId, role: 'landlord' },
      action,
      entity: { type: 'listing', id: listingId },
    });

  const summary = ({ listingId, data }: Tenancy): RentSummaryDto => ({
    listingId,
    ...rentStatus({ ...data, today: today() }),
  });

  const dto = (tenancy: Tenancy): TenancyDto => {
    const { trackedFrom: _, payments, ...tenant } = tenancy.data;
    return {
      ...tenant,
      ...summary(tenancy),
      payments: [...payments].reverse(),
    };
  };

  async function room(userId: string, listingId: string) {
    const found = await deps.listings.ownedRoom(userId, listingId);
    if (found === null) throw new AppError('NOT_FOUND');
    return found;
  }

  async function read(userId: string, listingId: string): Promise<TenancyDto | null> {
    await room(userId, listingId);
    const tenancy = await deps.tenancies.find(userId, listingId);
    return tenancy === null ? null : dto(tenancy);
  }

  return {
    read,

    summaries: async (userId: string): Promise<RentSummaryDto[]> =>
      (await deps.tenancies.list(userId)).map(summary),

    addTenant: async (userId: string, listingId: string, tenant: TenantCreate) => {
      if ((await room(userId, listingId)).status !== 'rented')
        throw new AppError('CONFLICT', { message: 'Mark the room as rented first.' });
      const date = today();
      const data: TenancyData = {
        ...tenant,
        trackedFrom: tenant.moveInDate > date ? tenant.moveInDate : date,
        payments: [],
      };
      if (!(await deps.tenancies.insert(userId, listingId, data, deps.clock.now())))
        throw new AppError('CONFLICT', { message: 'This room already has a tenant.' });
      await audit(userId, 'rent.tenant_added', listingId);
      return read(userId, listingId);
    },

    addPayment: async (userId: string, listingId: string, payment: PaymentCreate) => {
      await room(userId, listingId);
      const tenancy = await deps.tenancies.find(userId, listingId);
      if (tenancy === null) throw new AppError('NOT_FOUND');
      if (payment.paidOn > today())
        throw new AppError('VALIDATION_FAILED', {
          fields: { paidOn: ['The payment date cannot be in the future.'] },
        });
      const count = tenancy.data.payments.length;
      if (count >= MAX_PAYMENTS)
        throw new AppError('CONFLICT', { message: 'No more payments can be added.' });
      const data: TenancyData = {
        ...tenancy.data,
        payments: [
          ...tenancy.data.payments,
          {
            ...payment,
            id: String(count + 1),
            receiptNumber: `${tenancy.id.slice(-6).toUpperCase()}-${String(count + 1).padStart(3, '0')}`,
          },
        ],
      };
      if (!(await deps.tenancies.save(userId, tenancy, data, deps.clock.now())))
        throw new AppError('CONFLICT', { message: 'This changed. Reload and try again.' });
      await audit(userId, 'rent.payment_recorded', listingId);
      return read(userId, listingId);
    },

    /** Deletes the tenant's details and payments. */
    movedOut: async (userId: string, listingId: string): Promise<void> => {
      if (!(await deps.tenancies.remove(userId, listingId))) throw new AppError('NOT_FOUND');
      await audit(userId, 'rent.moved_out', listingId);
    },

    forgetListing: async (event: { listingId: string; landlordUserId: string }): Promise<void> => {
      await deps.tenancies.remove(event.landlordUserId, event.listingId);
    },
    forgetLandlord: (event: { landlordUserId: string }) =>
      deps.tenancies.removeForLandlord(event.landlordUserId),
  };
}

export type RentService = ReturnType<typeof createRentService>;
