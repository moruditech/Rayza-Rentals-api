import type { RentState, StatementRowDto } from '../../shared/index.js';

/** Where a tenant stands. Pure. Dates are YYYY-MM-DD and months YYYY-MM, in South African time. */

const next = (month: string): string => {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
};

/** Day 31 means the last day in a shorter month. */
export function dueDateOf(month: string, dueDay: number): string {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return `${month}-${String(Math.min(dueDay, last)).padStart(2, '0')}`;
}

/** More months than any tenancy lasts. Only stops a loop that bad data would never end. */
const MAX_MONTHS = 600;

export interface RentInput {
  rentCents: number;
  /** Months before `before` were charged this earlier rent. Oldest first. */
  earlierRents?: ReadonlyArray<{ before: string; rentCents: number }>;
  dueDay: number;
  /** Months due before this date are not counted: the later of moving in and starting to track. */
  trackedFrom: string;
  /** A payment for an earlier month counts that month too, but never before this one. */
  moveInMonth?: string;
  openingCents?: number;
  charges?: ReadonlyArray<{ month: string; amountCents: number }>;
  /** Rent payments only, not deposits. */
  payments: ReadonlyArray<{ month: string; amountCents: number }>;
  today: string;
}

export interface RentPosition {
  state: RentState;
  month: string;
  dueDate: string;
  balanceCents: number;
  owedCents: number;
  creditCents: number;
  statement: StatementRowDto[];
}

/**
 * All rent payments form one amount that settles the oldest debt first: the opening balance,
 * then each month's rent and charges. What is left over pays later months.
 */
export function rentStatus(input: RentInput): RentPosition {
  const { rentCents, dueDay, today } = input;
  const charges = input.charges ?? [];
  const current = today.slice(0, 7);

  let first = input.trackedFrom.slice(0, 7);
  if (dueDateOf(first, dueDay) < input.trackedFrom) first = next(first);
  const moveIn = input.moveInMonth ?? input.trackedFrom.slice(0, 7);
  for (const { month } of input.payments) if (month < first && month >= moveIn) first = month;

  const rentFor = (month: string) =>
    input.earlierRents?.find((earlier) => month < earlier.before)?.rentCents ?? rentCents;
  /** A charge for a month before counting started is owed with the first month. */
  const chargesFor = (month: string) =>
    charges
      .filter((charge) => (charge.month < first ? first : charge.month) === month)
      .reduce((sum, charge) => sum + charge.amountCents, 0);
  const lastCharge = charges.reduce(
    (last, charge) => (charge.month > last ? charge.month : last),
    '',
  );

  let pool = input.payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  const take = (due: number) => {
    const paid = Math.min(pool, due);
    pool -= paid;
    return paid;
  };

  interface Line extends StatementRowDto {
    dueDate: string;
    label: string;
  }
  const lines: Line[] = [];
  const opening = input.openingCents ?? 0;
  if (opening > 0) {
    const paid = take(opening);
    lines.push({
      month: null,
      label: first,
      // Already owed when tracking started, so it is overdue at once.
      dueDate: '',
      rentCents: 0,
      chargesCents: opening,
      paidCents: paid,
      owingCents: opening - paid,
    });
  }

  let month = first;
  for (let i = 0; i < MAX_MONTHS; i += 1) {
    const rent = rentFor(month);
    const extra = chargesFor(month);
    // A reduction larger than the month's rent is money towards the next one.
    if (rent + extra < 0) pool -= rent + extra;
    const due = Math.max(0, rent + extra);
    const paid = take(due);
    lines.push({
      month,
      label: month,
      dueDate: dueDateOf(month, dueDay),
      rentCents: rent,
      chargesCents: extra,
      paidCents: paid,
      owingCents: due - paid,
    });
    const owesSomething = lines.some((line) => line.owingCents > 0);
    if (month >= current && owesSomething && month >= lastCharge) break;
    month = next(month);
  }

  const owing = lines.filter((line) => line.owingCents > 0);
  const total = (items: Line[]) => items.reduce((sum, line) => sum + line.owingCents, 0);
  const owedCents = total(lines.filter((line) => line.month === null || line.month <= current));
  const creditCents = lines
    .filter((line) => line.month !== null && line.month > current)
    .reduce((sum, line) => sum + line.paidCents, pool);

  // Months ahead appear only once something has been paid towards them.
  const statement = lines
    .filter((line) => line.month === null || line.month <= current || line.paidCents > 0)
    .map(({ dueDate: _due, label: _label, ...row }) => row);

  const oldest = owing[0]!;
  const dueDate = oldest.dueDate || input.trackedFrom;
  const late = owing.filter((line) => line.dueDate < today);
  const shared = { month: oldest.label, dueDate, owedCents, creditCents, statement };
  if (late.length > 0) return { ...shared, state: 'late', balanceCents: total(late) };

  const thisMonth = lines.find((line) => line.month === current);
  const state: RentState =
    thisMonth?.owingCents === 0 ? 'paid' : oldest.paidCents > 0 ? 'part_paid' : 'due';
  return { ...shared, state, balanceCents: oldest.owingCents };
}
