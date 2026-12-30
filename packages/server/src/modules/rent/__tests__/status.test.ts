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
});
