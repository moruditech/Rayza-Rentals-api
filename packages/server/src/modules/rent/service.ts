import {
  AppError,
  type PaymentCreate,
  type PaymentDto,
  type RentSummaryDto,
  type TenancyDto,
  type TenantCreate,
} from '../../shared/index.js';
import type { Clock } from '../../platform/clock/index.js';
import type { AuditApi } from '../audit/index.js';
import type { ListingsApi } from '../listings/index.js';
import { newReceiptCode, type ReceiptRepository } from './infra/receipts.js';
import type { StoredPayment, Tenancy, TenancyData, TenancyRepository } from './infra/repository.js';
import { rentStatus } from './status.js';

const MAX_PAYMENTS = 600;

/** "Thandi Mokoena" becomes "T. M.". */
export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `${[...word][0]!.toUpperCase()}.`)
    .join(' ');

/** The rent tracker. Only the landlord who owns the room can read or change it. */
export function createRentService(deps: {
  tenancies: TenancyRepository;
  receipts: ReceiptRepository;
  listings: ListingsApi;
  landlordName: (userId: string) => Promise<string>;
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
      // Every payment has been issued before it is returned.
      payments: [...(payments as PaymentDto[])].reverse(),
    };
  };

  async function room(userId: string, listingId: string) {
    const found = await deps.listings.ownedRoom(userId, listingId);
    if (found === null) throw new AppError('NOT_FOUND');
    return found;
  }

  /** The names printed on a new receipt. */
  async function printed(userId: string, listingId: string) {
    return {
      landlord: await deps.landlordName(userId),
      room: await deps.listings.roomName(userId, listingId),
    };
  }

  /** Makes the check records match the payments. */
  async function publish(
    userId: string,
    listingId: string,
    data: TenancyData,
    payments: StoredPayment[],
  ): Promise<void> {
    for (const payment of payments as PaymentDto[]) {
      await deps.receipts.put({
        code: payment.code,
        landlordUserId: userId,
        listingId,
        changedOn: payment.changedOn,
        details: {
          receiptNumber: payment.receiptNumber,
          month: payment.month,
          amountCents: payment.amountCents,
          paidOn: payment.paidOn,
          method: payment.method,
          landlord: payment.landlord,
          room: payment.room,
          tenantInitials: initials(data.name),
        },
      });
    }
  }

  /** Gives a code to payments recorded before receipts could be checked. */
  async function issueMissing(userId: string, tenancy: Tenancy): Promise<Tenancy> {
    if (tenancy.data.payments.every((payment) => payment.code !== undefined)) return tenancy;
    const names = await printed(userId, tenancy.listingId);
    const data: TenancyData = {
      ...tenancy.data,
      payments: tenancy.data.payments.map((payment) =>
        payment.code === undefined
          ? { ...payment, ...names, code: newReceiptCode(), changedOn: null }
          : payment,
      ),
    };
    // Published first: a code is never shown that cannot be checked.
    await publish(userId, tenancy.listingId, data, data.payments);
    if (!(await deps.tenancies.save(userId, tenancy, data, deps.clock.now())))
      throw new AppError('CONFLICT', { message: 'This changed. Reload and try again.' });
    return { ...tenancy, version: tenancy.version + 1, data };
  }

  async function read(userId: string, listingId: string): Promise<TenancyDto | null> {
    await room(userId, listingId);
    const tenancy = await deps.tenancies.find(userId, listingId);
    return tenancy === null ? null : dto(await issueMissing(userId, tenancy));
  }

  async function current(userId: string, listingId: string): Promise<Tenancy> {
    await room(userId, listingId);
    const tenancy = await deps.tenancies.find(userId, listingId);
    if (tenancy === null) throw new AppError('NOT_FOUND');
    return issueMissing(userId, tenancy);
  }

  async function save(userId: string, tenancy: Tenancy, action: string, data: TenancyData) {
    const before = tenancy.data;
    const isNew = (payment: StoredPayment) => !before.payments.some((old) => old.id === payment.id);
    // New receipts are written first, so a code is never shown that cannot be checked.
    await publish(userId, tenancy.listingId, data, data.payments.filter(isNew));
    if (!(await deps.tenancies.save(userId, tenancy, data, deps.clock.now())))
      throw new AppError('CONFLICT', { message: 'This changed. Reload and try again.' });
    // Changed receipts are written only once the change is saved.
    await publish(
      userId,
      tenancy.listingId,
      data,
      data.payments.filter(
        (payment) =>
          !isNew(payment) && (data.name !== before.name || !before.payments.includes(payment)),
      ),
    );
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

  const forget = async (userId: string, listingId: string): Promise<boolean> => {
    const found = await deps.tenancies.find(userId, listingId);
    if (found === null) return false;
    await deps.receipts.expire(userId, listingId, deps.clock.now());
    return deps.tenancies.remove(userId, listingId);
  };

  return {
    read,

    check: (code: string) => deps.receipts.find(code, deps.clock.now()),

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
        // The receipts name the tenant, so a new name shows on them as a change.
        payments:
          tenant.name === tenancy.data.name
            ? tenancy.data.payments
            : tenancy.data.payments.map((payment) => ({ ...payment, changedOn: today() })),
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
      const names = await printed(userId, listingId);
      return save(userId, tenancy, 'rent.payment_recorded', {
        ...tenancy.data,
        issued: number,
        payments: [
          ...payments,
          {
            ...payment,
            ...names,
            code: newReceiptCode(),
            changedOn: null,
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
        payments: tenancy.data.payments.map((old: StoredPayment) =>
          old.id === paymentId &&
          (old.month !== payment.month ||
            old.amountCents !== payment.amountCents ||
            old.paidOn !== payment.paidOn ||
            old.method !== payment.method)
            ? { ...old, ...payment, changedOn: today() }
            : old,
        ),
      });
    },

    deletePayment: async (userId: string, listingId: string, paymentId: string) => {
      const tenancy = await current(userId, listingId);
      requirePayment(tenancy, paymentId);
      const gone = tenancy.data.payments.find((old) => old.id === paymentId) as PaymentDto;
      const result = await save(userId, tenancy, 'rent.payment_deleted', {
        ...tenancy.data,
        payments: tenancy.data.payments.filter((old) => old.id !== paymentId),
      });
      await deps.receipts.cancel(gone.code, today());
      return result;
    },

    /** Deletes the tenant's details and payments. The receipts can still be checked for a while. */
    movedOut: async (userId: string, listingId: string): Promise<void> => {
      if (!(await forget(userId, listingId))) throw new AppError('NOT_FOUND');
      await audit(userId, 'rent.moved_out', listingId);
    },

    forgetListing: async (event: { listingId: string; landlordUserId: string }): Promise<void> => {
      await forget(event.landlordUserId, event.listingId);
    },
    forgetLandlord: async (event: { landlordUserId: string }): Promise<void> => {
      await deps.tenancies.removeForLandlord(event.landlordUserId);
      await deps.receipts.removeForLandlord(event.landlordUserId);
    },
  };
}

export type RentService = ReturnType<typeof createRentService>;
