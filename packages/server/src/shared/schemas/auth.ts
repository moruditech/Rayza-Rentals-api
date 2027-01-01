import { STAFF_ROLES, type StaffRole } from '../enums/index.js';
import { z } from 'zod';
import { emailSchema, passwordSchema, personNameSchema, saMobileSchema } from './common.js';

/** A link token as sent in an email: 256 random bits, base64url. Lengths are loose on purpose. */
/** A super administrator asks for everything held about a person. */
export const dataExportSchema = z.object({
  email: emailSchema,
  mobile: saMobileSchema.optional(),
});

export const linkTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{20,128}$/, 'This link is not valid or has expired.');

/** A landlord signs in with an email address or a mobile number (SDD 4.5). */
const identifierSchema = z
  .string()
  .trim()
  .min(1, 'Enter your email address or mobile number.')
  .max(254, 'Enter your email address or mobile number.');

export const registerSchema = z.object({
  fullName: personNameSchema,
  mobile: saMobileSchema,
  /** Only if different from the mobile number (D-05). */
  whatsappNumber: saMobileSchema.optional(),
  email: emailSchema,
  password: passwordSchema,
  acceptTerms: z.literal(true, {
    error: 'You must accept the terms of use and privacy notice to register.',
  }),
});
export type RegisterInput = z.input<typeof registerSchema>;
export type RegisterData = z.output<typeof registerSchema>;

export const verifyEmailSchema = z.object({ token: linkTokenSchema });

export const resendVerificationSchema = z.object({ identifier: identifierSchema });

export const loginSchema = z.object({
  identifier: identifierSchema,
  /** Not checked against the password policy: it only has to be present. */
  password: z.string().min(1, 'Enter your password.').max(1024, 'Enter your password.'),
  keepSignedIn: z.boolean().default(false),
});
export type LoginInput = z.input<typeof loginSchema>;

export const forgotPasswordSchema = z.object({ identifier: identifierSchema });

export const resetPasswordSchema = z.object({ token: linkTokenSchema, password: passwordSchema });

export const adminLoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password.').max(1024, 'Enter your password.'),
});

/** A challenge stands for a sign-in, or a change, that is waiting for its emailed code. */
export const codeSchema = z.object({
  challenge: linkTokenSchema,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code.'),
});

export const resendCodeSchema = z.object({ challenge: linkTokenSchema });

export const passwordOnlySchema = z.object({
  password: z.string().min(1, 'Enter your password.').max(1024, 'Enter your password.'),
});

/** Fields a landlord can change themselves. The email address is changed only by an administrator (SDD 4.7). */
export const updateAccountSchema = z
  .object({
    fullName: personNameSchema.optional(),
    mobile: saMobileSchema.optional(),
    /** null removes the separate WhatsApp number. */
    whatsappNumber: saMobileSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' });

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password.').max(1024),
  password: passwordSchema,
});

/** A landlord deleting their own data (NFR-L4). The word guards against a slip. */
export const deleteOwnAccountSchema = z.object({
  confirm: z.literal('DELETE'),
  password: z.string().min(1, 'Enter your password.').max(1024, 'Enter your password.'),
});

export const changeOwnEmailSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password.').max(1024, 'Enter your password.'),
});

/** Administrators change only their name here. */
export const updateStaffProfileSchema = z.object({ fullName: personNameSchema });

/** What the API returns about the signed-in person. */
export interface AccountDto {
  id: string;
  role: 'landlord' | 'admin';
  /** Null for landlords. */
  staffRole: StaffRole | null;
  fullName: string;
  email: string;
  mobile: string | null;
  whatsappNumber: string | null;
  /** A code is emailed at sign-in. */
  twoStep: boolean;
}

/** A new member of staff. They choose their password from the emailed link. */
export const staffInviteSchema = z.object({
  fullName: personNameSchema,
  email: emailSchema,
  role: z.enum(STAFF_ROLES),
});

export const staffUpdateSchema = z
  .object({
    role: z.enum(STAFF_ROLES).optional(),
    disabled: z.boolean().optional(),
    fullName: personNameSchema.optional(),
    email: emailSchema.optional(),
  })
  .refine((value) => Object.values(value).some((v) => v !== undefined), 'Nothing to change.');

/** A landlord account made by staff. The landlord confirms it from the emailed link. */
export const landlordCreateSchema = z.object({
  fullName: personNameSchema,
  email: emailSchema,
  mobile: saMobileSchema,
  whatsappNumber: saMobileSchema.optional(),
});

export const acceptInviteSchema = z.object({
  token: linkTokenSchema,
  password: passwordSchema,
  /** Required from landlords. */
  acceptTerms: z.boolean().optional(),
});

export interface StaffDto {
  id: string;
  fullName: string;
  email: string;
  role: StaffRole;
  status: 'invited' | 'active' | 'disabled';
}
