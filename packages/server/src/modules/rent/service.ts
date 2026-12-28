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
    ...rentStatus({
      ...data,
      // Months before moving in, or before tracking started, are not counted.
      trackedFrom: data.moveInDate > data.addedOn ? data.moveInDate : data.addedOn,
      today: today(),
    }),
  });

  const dto = (tenancy: Tenancy): TenancyDto => {
    const { addedOn: _a, earlierRents: _e, issued: _i, payments, ...tenant } = tenancy.data;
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

  async function current(userId: string, listingId: string): Promise<Tenancy> {
    await room(userId, listingId);
    const tenancy = await deps.tenancies.find(userId, listingId);
    if (tenancy === null) throw new AppError('NOT_FOUND');
    return tenancy;
  }

  async function save(userId: string, tenancy: Tenancy, action: string, data: TenancyData) {
    if (!(await deps.tenancies.save(userId, tenancy, data, deps.clock.now())))
      throw new AppError('CONFLICT', { message: 'This changed. Reload and try again.' });
    await audit(userId, action, tenancy.listingId);
    return read(userId, tenancy.listingId);
  }

  const notInFuture = (paidOn: string) => {
    if (paidOn > today())
      throw new AppError('VALIDATION_FAILED', {
        fields: { paidOn: ['The payment date cannot be in the future.'] },
      });
  };

  const requirePayment = (tenancy: Tenancy, paymentId: string) => {
    if (!tenancy.data.payments.some((payment) => payment.id === paymentId))
      throw new AppError('NOT_FOUND');
  };

  return {
    read,

    summaries: async (userId: string): Promise<RentSummaryDto[]> =>
      (await deps.tenancies.list(userId)).map(summary),

    addTenant: async (userId: string, listingId: string, tenant: TenantCreate) => {
      if ((await room(userId, listingId)).status !== 'rented')
        throw new AppError('CONFLICT', { message: 'Mark the room as rented first.' });
      const data: TenancyData = {
        ...tenant,
        addedOn: today(),
        earlierRents: [],
        issued: 0,
        payments: [],
      };
      if (!(await deps.tenancies.insert(userId, listingId, data, deps.clock.now())))
        throw new AppError('CONFLICT', { message: 'This room already has a tenant.' });
      await audit(userId, 'rent.tenant_added', listingId);
      return read(userId, listingId);
    },

    editTenant: async (userId: string, listingId: string, tenant: TenantCreate) => {
      const tenancy = await current(userId, listingId);
      const { rentCents, earlierRents } = tenancy.data;
      const month = today().slice(0, 7);
      // A new rent counts from this month. Earlier months keep what was charged then.
      const changed =
        tenant.rentCents !== rentCents && !earlierRents.some((earlier) => earlier.before === month);
      return save(userId, tenancy, 'rent.tenant_edited', {
        ...tenancy.data,
        ...tenant,
        earlierRents: changed ? [...earlierRents, { before: month, rentCents }] : earlierRents,
      });
    },

    addPayment: async (userId: string, listingId: string, payment: PaymentCreate) => {
      const tenancy = await current(userId, listingId);
      notInFuture(payment.paidOn);
      const { issued, payments } = tenancy.data;
      if (issued >= MAX_PAYMENTS)
        throw new AppError('CONFLICT', { message: 'No more payments can be added.' });
      const number = issued + 1;
      return save(userId, tenancy, 'rent.payment_recorded', {
        ...tenancy.data,
        issued: number,
        payments: [
          ...payments,
          {
            ...payment,
            id: String(number),
            receiptNumber: `${tenancy.id.slice(-6).toUpperCase()}-${String(number).padStart(3, '0')}`,
          },
        ],
      });
    },

    /** The receipt number stays with the corrected payment. */
    editPayment: async (
      userId: string,
      listingId: string,
      paymentId: string,
      payment: PaymentCreate,
    ) => {
      const tenancy = await current(userId, listingId);
      notInFuture(payment.paidOn);
      requirePayment(tenancy, paymentId);
      return save(userId, tenancy, 'rent.payment_edited', {
        ...tenancy.data,
        payments: tenancy.data.payments.map((old) =>
          old.id === paymentId ? { ...old, ...payment } : old,
        ),
      });
    },

    deletePayment: async (userId: string, listingId: string, paymentId: string) => {
      const tenancy = await current(userId, listingId);
      requirePayment(tenancy, paymentId);
      return save(userId, tenancy, 'rent.payment_deleted', {
        ...tenancy.data,
        payments: tenancy.data.payments.filter((old) => old.id !== paymentId),
      });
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
