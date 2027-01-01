import {
  AppError,
  type ChargeCreate,
  type DepositOutCreate,
  type PaymentCreate,
  type PaymentDto,
  type RentOverviewDto,
  type TenancyDto,
  type TenantCreate,
  type TenantSummaryDto,
} from '../../shared/index.js';
import type { Clock } from '../../platform/clock/index.js';
import type { AuditApi } from '../audit/index.js';
import type { ListingsApi } from '../listings/index.js';
import { newReceiptCode, type ReceiptRepository } from './infra/receipts.js';
import type { StoredPayment, Tenancy, TenancyData, TenancyRepository } from './infra/repository.js';
import { rentStatus } from './status.js';

/** Receipt numbers, charges and deposit entries, each. */
const MAX_ENTRIES = 600;
const MAX_TENANTS = 12;

/** "Thandi Mokoena" becomes "T. M.". */
export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `${[...word][0]!.toUpperCase()}.`)
    .join(' ');

const kindOf = (payment: StoredPayment) => payment.kind ?? 'rent';

const sum = (items: ReadonlyArray<{ amountCents: number }>) =>
  items.reduce((total, item) => total + item.amountCents, 0);

const depositPaid = (data: TenancyData) =>
  sum(data.payments.filter((payment) => kindOf(payment) === 'deposit'));

const depositHeld = (data: TenancyData) => depositPaid(data) - sum(data.depositOut ?? []);

const conflict = (message: string) => new AppError('CONFLICT', { message });
const CHANGED = 'This changed. Reload and try again.';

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

  const position = (data: TenancyData) =>
    rentStatus({
      ...data,
      payments: data.payments.filter((payment) => kindOf(payment) === 'rent'),
      // Months before moving in, or before tracking started, are not counted.
      trackedFrom: data.moveInDate > data.addedOn ? data.moveInDate : data.addedOn,
      moveInMonth: data.moveInDate.slice(0, 7),
      today: today(),
    });

  const summary = ({ id, listingId, data }: Tenancy): TenantSummaryDto => {
    const { state, month, dueDate, balanceCents } = position(data);
    return { listingId, tenantId: id, name: data.name, state, month, dueDate, balanceCents };
  };

  const dto = (tenancy: Tenancy): TenancyDto => {
    const { data } = tenancy;
    return {
      ...summary(tenancy),
      ...position(data),
      mobile: data.mobile,
      rentCents: data.rentCents,
      dueDay: data.dueDay,
      moveInDate: data.moveInDate,
      openingCents: data.openingCents ?? 0,
      depositCents: data.depositCents ?? 0,
      depositPaidCents: depositPaid(data),
      depositHeldCents: depositHeld(data),
      charges: data.charges ?? [],
      depositOut: data.depositOut ?? [],
      // Every payment has been issued before it is returned.
      payments: (data.payments as PaymentDto[])
        .map((payment) => ({
          ...payment,
          kind: payment.kind ?? 'rent',
          balanceCents: payment.balanceCents ?? null,
        }))
        .reverse(),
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
          kind: payment.kind ?? 'rent',
          balanceCents: payment.balanceCents ?? null,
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
      throw conflict(CHANGED);
    return { ...tenancy, version: tenancy.version + 1, data };
  }

  async function read(userId: string, listingId: string): Promise<TenancyDto[]> {
    await room(userId, listingId);
    const found = await deps.tenancies.findForRoom(userId, listingId);
    const out: TenancyDto[] = [];
    for (const tenancy of found) out.push(dto(await issueMissing(userId, tenancy)));
    return out;
  }

  async function current(userId: string, listingId: string, tenantId: string): Promise<Tenancy> {
    await room(userId, listingId);
    const found = await deps.tenancies.findForRoom(userId, listingId);
    const tenancy = found.find((item) => item.id === tenantId);
    if (tenancy === undefined) throw new AppError('NOT_FOUND');
    return issueMissing(userId, tenancy);
  }

  async function save(userId: string, tenancy: Tenancy, action: string, data: TenancyData) {
    const before = tenancy.data;
    const isNew = (payment: StoredPayment) => !before.payments.some((old) => old.id === payment.id);
    // New receipts are written first, so a code is never shown that cannot be checked.
    await publish(userId, tenancy.listingId, data, data.payments.filter(isNew));
    if (!(await deps.tenancies.save(userId, tenancy, data, deps.clock.now())))
      throw conflict(CHANGED);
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

  const notInFuture = (field: 'paidOn' | 'date', value: string) => {
    if (value > today())
      throw new AppError('VALIDATION_FAILED', {
        fields: { [field]: ['The date cannot be in the future.'] },
      });
  };

  const requireEntry = (items: ReadonlyArray<{ id: string }>, id: string) => {
    if (!items.some((item) => item.id === id)) throw new AppError('NOT_FOUND');
  };

  /** Deposit paid back or used can never be more than was paid in. */
  const requireDeposit = (data: TenancyData) => {
    if (depositHeld(data) < 0) {
      throw new AppError('VALIDATION_FAILED', {
        fields: { amountCents: ['This is more than the deposit held.'] },
      });
    }
  };

  /** The balance printed on a receipt: what is still owed once this payment counts. */
  const balanceAfter = (data: TenancyData, kind: 'rent' | 'deposit'): number =>
    kind === 'rent'
      ? position(data).owedCents
      : Math.max(0, (data.depositCents ?? 0) - depositPaid(data));

  /** Receipts of one tenant stay checkable for a while after the record is deleted. */
  async function remove(userId: string, tenancy: Tenancy): Promise<boolean> {
    const codes = tenancy.data.payments.flatMap((payment) => payment.code ?? []);
    await deps.receipts.expireCodes(userId, codes, deps.clock.now());
    return deps.tenancies.remove(userId, tenancy.id);
  }

  return {
    read,

    check: (code: string) => deps.receipts.find(code, deps.clock.now()),

    summaries: async (userId: string): Promise<TenantSummaryDto[]> =>
      (await deps.tenancies.list(userId)).map(summary),

    hasTenant: async (userId: string, listingId: string): Promise<boolean> =>
      (await deps.tenancies.findForRoom(userId, listingId)).length > 0,

    overview: async (userId: string): Promise<RentOverviewDto> => {
      const month = today().slice(0, 7);
      const items: RentOverviewDto['items'] = [];
      for (const tenancy of await deps.tenancies.list(userId)) {
        const { data, listingId, id } = tenancy;
        const { state, owedCents, statement } = position(data);
        const row = statement.find((line) => line.month === month);
        items.push({
          listingId,
          tenantId: id,
          name: data.name,
          room: await deps.listings.roomName(userId, listingId),
          state,
          expectedCents: row ? Math.max(0, row.rentCents + row.chargesCents) : 0,
          receivedCents: sum(
            data.payments.filter((p) => kindOf(p) === 'rent' && p.paidOn.startsWith(month)),
          ),
          owedCents,
        });
      }
      const total = (key: 'expectedCents' | 'receivedCents' | 'owedCents') =>
        items.reduce((value, item) => value + item[key], 0);
      return {
        month,
        expectedCents: total('expectedCents'),
        receivedCents: total('receivedCents'),
        owedCents: total('owedCents'),
        items,
      };
    },

    addTenant: async (userId: string, listingId: string, tenant: TenantCreate) => {
      if ((await room(userId, listingId)).status !== 'rented')
        throw conflict('Mark the room as rented first.');
      if ((await deps.tenancies.findForRoom(userId, listingId)).length >= MAX_TENANTS)
        throw conflict('This room cannot take more tenants.');
      const data: TenancyData = {
        ...tenant,
        addedOn: today(),
        earlierRents: [],
        issued: 0,
        payments: [],
        charges: [],
        depositOut: [],
        entries: 0,
      };
      await deps.tenancies.insert(userId, listingId, data, deps.clock.now());
      await audit(userId, 'rent.tenant_added', listingId);
      return read(userId, listingId);
    },

    editTenant: async (
      userId: string,
      listingId: string,
      tenantId: string,
      tenant: TenantCreate,
    ) => {
      const tenancy = await current(userId, listingId, tenantId);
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

    addPayment: async (
      userId: string,
      listingId: string,
      tenantId: string,
      payment: PaymentCreate,
    ) => {
      const tenancy = await current(userId, listingId, tenantId);
      notInFuture('paidOn', payment.paidOn);
      const { issued, payments } = tenancy.data;
      if (issued >= MAX_ENTRIES) throw conflict('No more payments can be added.');
      const number = issued + 1;
      const names = await printed(userId, listingId);
      const added: StoredPayment = {
        ...payment,
        ...names,
        code: newReceiptCode(),
        changedOn: null,
        id: String(number),
        receiptNumber: `${tenancy.id.slice(-6).toUpperCase()}-${String(number).padStart(3, '0')}`,
      };
      const data = { ...tenancy.data, issued: number, payments: [...payments, added] };
      added.balanceCents = balanceAfter(data, payment.kind);
      return save(userId, tenancy, 'rent.payment_recorded', data);
    },

    /** The receipt number stays with the corrected payment. */
    editPayment: async (
      userId: string,
      listingId: string,
      tenantId: string,
      paymentId: string,
      payment: PaymentCreate,
    ) => {
      const tenancy = await current(userId, listingId, tenantId);
      notInFuture('paidOn', payment.paidOn);
      requireEntry(tenancy.data.payments, paymentId);
      let edited: StoredPayment | undefined;
      const payments = tenancy.data.payments.map((old) => {
        const same =
          old.month === payment.month &&
          old.amountCents === payment.amountCents &&
          old.paidOn === payment.paidOn &&
          old.method === payment.method &&
          kindOf(old) === payment.kind;
        if (old.id !== paymentId || same) return old;
        edited = { ...old, ...payment, changedOn: today() };
        return edited;
      });
      const data = { ...tenancy.data, payments };
      requireDeposit(data);
      if (edited) edited.balanceCents = balanceAfter(data, payment.kind);
      return save(userId, tenancy, 'rent.payment_edited', data);
    },

    deletePayment: async (
      userId: string,
      listingId: string,
      tenantId: string,
      paymentId: string,
    ) => {
      const tenancy = await current(userId, listingId, tenantId);
      requireEntry(tenancy.data.payments, paymentId);
      const gone = tenancy.data.payments.find((old) => old.id === paymentId) as PaymentDto;
      const data = {
        ...tenancy.data,
        payments: tenancy.data.payments.filter((old) => old.id !== paymentId),
      };
      requireDeposit(data);
      const result = await save(userId, tenancy, 'rent.payment_deleted', data);
      await deps.receipts.cancel(gone.code, today());
      return result;
    },

    addCharge: async (
      userId: string,
      listingId: string,
      tenantId: string,
      charge: ChargeCreate,
    ) => {
      const tenancy = await current(userId, listingId, tenantId);
      const number = (tenancy.data.entries ?? 0) + 1;
      if (number > MAX_ENTRIES) throw conflict('No more can be added.');
      return save(userId, tenancy, 'rent.charge_added', {
        ...tenancy.data,
        entries: number,
        charges: [...(tenancy.data.charges ?? []), { ...charge, id: String(number) }],
      });
    },

    deleteCharge: async (userId: string, listingId: string, tenantId: string, chargeId: string) => {
      const tenancy = await current(userId, listingId, tenantId);
      const charges = tenancy.data.charges ?? [];
      requireEntry(charges, chargeId);
      return save(userId, tenancy, 'rent.charge_deleted', {
        ...tenancy.data,
        charges: charges.filter((charge) => charge.id !== chargeId),
      });
    },

    addDepositOut: async (
      userId: string,
      listingId: string,
      tenantId: string,
      entry: DepositOutCreate,
    ) => {
      const tenancy = await current(userId, listingId, tenantId);
      notInFuture('date', entry.date);
      const number = (tenancy.data.entries ?? 0) + 1;
      if (number > MAX_ENTRIES) throw conflict('No more can be added.');
      const data = {
        ...tenancy.data,
        entries: number,
        depositOut: [...(tenancy.data.depositOut ?? []), { ...entry, id: String(number) }],
      };
      requireDeposit(data);
      return save(userId, tenancy, 'rent.deposit_out_added', data);
    },

    deleteDepositOut: async (
      userId: string,
      listingId: string,
      tenantId: string,
      entryId: string,
    ) => {
      const tenancy = await current(userId, listingId, tenantId);
      const entries = tenancy.data.depositOut ?? [];
      requireEntry(entries, entryId);
      return save(userId, tenancy, 'rent.deposit_out_deleted', {
        ...tenancy.data,
        depositOut: entries.filter((entry) => entry.id !== entryId),
      });
    },

    /** Deletes the tenant's details and payments. The receipts can still be checked for a while. */
    movedOut: async (userId: string, listingId: string, tenantId: string): Promise<void> => {
      const tenancy = await current(userId, listingId, tenantId);
      if (!(await remove(userId, tenancy))) throw new AppError('NOT_FOUND');
      await audit(userId, 'rent.moved_out', listingId);
    },

    forgetListing: async (event: { listingId: string; landlordUserId: string }): Promise<void> => {
      const { landlordUserId, listingId } = event;
      // Also catches receipts of payments that were deleted.
      await deps.receipts.expire(landlordUserId, listingId, deps.clock.now());
      for (const tenancy of await deps.tenancies.findForRoom(landlordUserId, listingId))
        await deps.tenancies.remove(landlordUserId, tenancy.id);
    },
    forgetLandlord: async (event: { landlordUserId: string }): Promise<void> => {
      await deps.tenancies.removeForLandlord(event.landlordUserId);
      await deps.receipts.removeForLandlord(event.landlordUserId);
    },
  };
}

export type RentService = ReturnType<typeof createRentService>;
