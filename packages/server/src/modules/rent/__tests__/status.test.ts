import { describe, expect, it } from 'vitest';
import { dueDateOf, rentStatus } from '../status.js';

const base = { rentCents: 200_000, dueDay: 1, trackedFrom: '2026-10-01', payments: [] };
const paid = (month: string, amountCents = 200_000) => ({ month, amountCents });

describe('rent status', () => {
  it('uses the last day of a short month', () => {
    expect(dueDateOf('2027-02', 31)).toBe('2027-02-28');
  });

  it('is due until the due date has passed, then late', () => {
    expect(rentStatus({ ...base, today: '2026-10-01' }).state).toBe('due');
    expect(rentStatus({ ...base, today: '2026-10-02' }).state).toBe('late');
  });

  it('adds up every late month', () => {
    const result = rentStatus({
      ...base,
      today: '2026-12-15',
      payments: [paid('2026-10', 50_000)],
    });
    expect(result).toMatchObject({ state: 'late', month: '2026-10', balanceCents: 550_000 });
  });

  it('shows paid and part paid', () => {
    const late = { ...base, dueDay: 25, today: '2026-10-10' };
    expect(rentStatus({ ...late, payments: [paid('2026-10')] }).state).toBe('paid');
    expect(rentStatus({ ...late, payments: [paid('2026-10', 1)] }).state).toBe('part_paid');
  });

  it('does not count a due date from before tracking started', () => {
    const result = rentStatus({ ...base, trackedFrom: '2026-10-05', today: '2026-10-05' });
    expect(result).toMatchObject({ state: 'due', month: '2026-11' });
  });

  it('charges earlier months the rent of that time', () => {
    const result = rentStatus({
      ...base,
      rentCents: 250_000,
      earlierRents: [{ before: '2026-12', rentCents: 200_000 }],
      payments: [paid('2026-10'), paid('2026-11')],
      today: '2026-12-15',
    });
    expect(result).toMatchObject({ state: 'late', month: '2026-12', balanceCents: 250_000 });
  });

  it('settles the oldest debt first with one large payment', () => {
    const result = rentStatus({
      ...base,
      today: '2026-12-15',
      payments: [paid('2026-12', 500_000)],
    });
    expect(result).toMatchObject({ state: 'late', month: '2026-12', balanceCents: 100_000 });
  });

  it('keeps what is paid over as credit for later months', () => {
    const result = rentStatus({
      ...base,
      today: '2026-10-01',
      payments: [paid('2026-10', 500_000)],
    });
    expect(result).toMatchObject({ state: 'paid', month: '2026-12', creditCents: 300_000 });
    expect(result.statement.map((row) => row.paidCents)).toEqual([200_000, 200_000, 100_000]);
  });

  it('charges the opening balance first', () => {
    const result = rentStatus({ ...base, openingCents: 100_000, today: '2026-10-01' });
    expect(result).toMatchObject({ state: 'late', balanceCents: 100_000, owedCents: 300_000 });
    expect(result.statement[0]).toMatchObject({ month: null, owingCents: 100_000 });
  });

  it('adds charges and reductions to their month', () => {
    const charges = [
      { month: '2026-10', amountCents: -50_000 },
      { month: '2026-10', amountCents: 10_000 },
    ];
    const result = rentStatus({ ...base, charges, today: '2026-10-01' });
    expect(result).toMatchObject({ state: 'due', balanceCents: 160_000 });
  });

  it('counts a month a payment names when the tenant had moved in', () => {
    const result = rentStatus({
      ...base,
      trackedFrom: '2026-10-05',
      moveInMonth: '2026-10',
      today: '2026-10-05',
      payments: [paid('2026-10')],
    });
    expect(result).toMatchObject({ state: 'paid', month: '2026-11' });
  });
});
