import { z } from 'zod';
import { emailSchema, personNameSchema, saMobileSchema } from './common.js';
import { objectIdSchema } from './listings.js';

const cents = z.number().int().min(1).max(100_000_000);

/** Joining the waiting list of a rented or coming soon room. */
export const waitingJoinSchema = z.object({ email: emailSchema });

/** "Email me new rooms in this area", optionally under a rent. */
export const areaAlertSchema = z.object({
  email: emailSchema,
  areaId: objectIdSchema,
  maxRentCents: cents.optional(),
});

export const tenantCreateSchema = z.object({
  name: personNameSchema,
  mobile: saMobileSchema,
  rentCents: cents,
  dueDay: z.number().int().min(1).max(31),
  moveInDate: z.iso.date(),
  /** What the tenant already owed when tracking started. */
  openingCents: z.number().int().min(0).max(100_000_000).default(0),
  /** The deposit asked for. 0 when there is none. */
  depositCents: z.number().int().min(0).max(100_000_000).default(0),
});
export type TenantCreate = z.output<typeof tenantCreateSchema>;

export const PAYMENT_METHODS = ['cash', 'eft'] as const;

export const PAYMENT_KINDS = ['rent', 'deposit'] as const;

export const paymentCreateSchema = z.object({
  kind: z.enum(PAYMENT_KINDS).default('rent'),
  /** The month the rent is for, as YYYY-MM. */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.'),
  amountCents: cents,
  paidOn: z.iso.date(),
  method: z.enum(PAYMENT_METHODS),
});
export type PaymentCreate = z.output<typeof paymentCreateSchema>;

/** An extra amount owed for a month, or a reduction when negative (a part month). */
export const chargeCreateSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.'),
  amountCents: z
    .number()
    .int()
    .min(-100_000_000)
    .max(100_000_000)
    .refine((value) => value !== 0, 'Enter an amount.'),
  label: z.string().trim().min(2, 'Say what it is for.').max(60, 'Keep it short.'),
});
export type ChargeCreate = z.output<typeof chargeCreateSchema>;

export const DEPOSIT_OUT_KINDS = ['deduction', 'refund'] as const;

/** Deposit money that was used for damage or arrears, or paid back. */
export const depositOutCreateSchema = z.object({
  kind: z.enum(DEPOSIT_OUT_KINDS),
  amountCents: cents,
  date: z.iso.date(),
  note: z.string().trim().max(100, 'Keep it short.').default(''),
});
export type DepositOutCreate = z.output<typeof depositOutCreateSchema>;

export type RentState = 'paid' | 'part_paid' | 'late' | 'due';

export interface RentSummaryDto {
  listingId: string;
  state: RentState;
  /** The month that is owed next, or the oldest one that is late. */
  month: string;
  dueDate: string;
  /** What is still owed: every late month together, or the rest of the next month. */
  balanceCents: number;
}

export interface TenantSummaryDto extends RentSummaryDto {
  tenantId: string;
  name: string;
}

/** One line of the month-by-month statement. */
export interface StatementRowDto {
  /** Null for the opening balance. */
  month: string | null;
  rentCents: number;
  chargesCents: number;
  paidCents: number;
  owingCents: number;
}

export interface ChargeDto extends ChargeCreate {
  id: string;
}

export interface DepositOutDto extends DepositOutCreate {
  id: string;
}

export interface PaymentDto extends PaymentCreate {
  id: string;
  receiptNumber: string;
  /** The secret that lets anyone holding the receipt check it. */
  code: string;
  /** The names printed on the receipt, the same ones the check page shows. */
  landlord: string;
  room: string;
  /** The day a detail on the receipt was last changed. */
  changedOn: string | null;
  /** What was still owed after this payment. Null for payments recorded before this was kept. */
  balanceCents: number | null;
}

export const RECEIPT_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const RECEIPT_CODE_LENGTH = 12;

/** What anyone with the code can see. No phone number or address, and only the tenant's initials. */
export interface ReceiptCheckDto {
  receiptNumber: string;
  status: 'recorded' | 'cancelled';
  month: string;
  amountCents: number;
  paidOn: string;
  method: (typeof PAYMENT_METHODS)[number];
  landlord: string;
  tenantInitials: string;
  room: string;
  changedOn: string | null;
  kind: (typeof PAYMENT_KINDS)[number];
  balanceCents: number | null;
}

export interface TenancyDto extends TenantCreate, RentSummaryDto {
  tenantId: string;
  /** Newest first. */
  payments: PaymentDto[];
  charges: ChargeDto[];
  depositOut: DepositOutDto[];
  depositPaidCents: number;
  /** Paid in, less what was used or paid back. */
  depositHeldCents: number;
  /** Rent already paid for months after this one. */
  creditCents: number;
  /** Everything owed up to and including this month. */
  owedCents: number;
  /** Oldest first. */
  statement: StatementRowDto[];
}

/** This month across every room. */
export interface RentOverviewDto {
  month: string;
  expectedCents: number;
  receivedCents: number;
  owedCents: number;
  items: Array<{
    listingId: string;
    tenantId: string;
    name: string;
    room: string;
    state: RentState;
    expectedCents: number;
    receivedCents: number;
    owedCents: number;
  }>;
}
