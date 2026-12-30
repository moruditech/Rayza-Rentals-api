import { z } from 'zod';
import { emailSchema, personNameSchema, saMobileSchema } from './common.js';

const cents = z.number().int().min(1).max(100_000_000);

/** Joining the waiting list of a rented or coming soon room. */
export const waitingJoinSchema = z.object({ email: emailSchema });

export const tenantCreateSchema = z.object({
  name: personNameSchema,
  mobile: saMobileSchema,
  rentCents: cents,
  dueDay: z.number().int().min(1).max(31),
  moveInDate: z.iso.date(),
});
export type TenantCreate = z.output<typeof tenantCreateSchema>;

export const PAYMENT_METHODS = ['cash', 'eft'] as const;

export const paymentCreateSchema = z.object({
  /** The month the rent is for, as YYYY-MM. */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.'),
  amountCents: cents,
  paidOn: z.iso.date(),
  method: z.enum(PAYMENT_METHODS),
});
export type PaymentCreate = z.output<typeof paymentCreateSchema>;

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
}

export interface TenancyDto extends TenantCreate, RentSummaryDto {
  /** Newest first. */
  payments: PaymentDto[];
}
