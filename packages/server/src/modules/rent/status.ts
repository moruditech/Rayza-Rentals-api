import type { RentState } from '../../shared/index.js';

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

export function rentStatus(input: {
  rentCents: number;
  /** Months before `before` were charged this earlier rent. Oldest first. */
  earlierRents?: ReadonlyArray<{ before: string; rentCents: number }>;
  dueDay: number;
  /** Months due before this date are not counted: the later of moving in and starting to track. */
  trackedFrom: string;
  payments: ReadonlyArray<{ month: string; amountCents: number }>;
  today: string;
}): { state: RentState; month: string; dueDate: string; balanceCents: number } {
  const { rentCents, dueDay, today } = input;
  const paid = new Map<string, number>();
  for (const { month, amountCents } of input.payments)
    paid.set(month, (paid.get(month) ?? 0) + amountCents);
  const rentFor = (month: string) =>
    input.earlierRents?.find((earlier) => month < earlier.before)?.rentCents ?? rentCents;
  const owing = (month: string) => Math.max(0, rentFor(month) - (paid.get(month) ?? 0));
  const current = today.slice(0, 7);

  let month = input.trackedFrom.slice(0, 7);
  if (dueDateOf(month, dueDay) < input.trackedFrom) month = next(month);
  while (owing(month) === 0) month = next(month);
  const dueDate = dueDateOf(month, dueDay);

  if (dueDate < today) {
    let balanceCents = 0;
    for (let m = month; dueDateOf(m, dueDay) < today; m = next(m)) balanceCents += owing(m);
    return { state: 'late', month, dueDate, balanceCents };
  }
  const state: RentState =
    owing(current) === 0 ? 'paid' : owing(month) < rentFor(month) ? 'part_paid' : 'due';
  return { state, month, dueDate, balanceCents: owing(month) };
}
