/**
 * Email templates (Implementation Plan 7.2). Pure: they turn data into a subject and text.
 * Priority decides the order when the daily cap is reached: 1 is sent first.
 * Phase 5 has the account templates. Listing and reminder templates are added in Phases 7 and 9.
 */

export interface TemplateDataMap {
  /** The code for two-step sign-in. */
  login_code: { code: string; minutes: string };
  /** Link to confirm a new account's email address (FR-L1). */
  email_verification: { token: string };
  /** Staff made an account for a landlord, who sets the password. */
  landlord_invite: { token: string };
  /** The link is to the admin console, passed in the data. */
  staff_invite: { url: string };
  /** Link to set a new password (FR-L10). */
  password_reset: { token: string };
  /** Link sent to the new address when an administrator changes a landlord's email (FR-A8). */
  admin_email_change: { token: string };
  /** Listing review results (FR-A1). */
  listing_approved: { areaName: string };
  listing_rejected: { areaName: string; reason: string };
  listing_changes_requested: { areaName: string; reason: string };
  /** Changes to a published room were not approved. The approved version still shows. */
  listing_changes_refused: { areaName: string; reason: string };
  listing_restored: { areaName: string; reason: string };
  listing_suspension_lifted: { areaName: string; reason: string };
  listing_suspended: { areaName: string; reason: string };
  listing_removed: { areaName: string; reason: string };
  availability_reminder: { token: string; areaName: string; days: string };
  email_changed_notice: Record<string, never>;
  /** To the new address: the change happens only when this link is used. */
  email_change_confirm: { url: string };
  /** To the old address. */
  email_change_notice: Record<string, never>;
  staff_password_reset: { url: string };
  account_details_changed: { reason: string };
  account_deleted: Record<string, never>;
  verification_approved: { what: string };
  visit_scheduled: { areaName: string; day: string };
  visit_declined: { areaName: string; reason: string };
  /** What an inspection found to differ from the listing. */
  visit_needs_fixing: { areaName: string; list: string };
  verification_rejected: { what: string; reason: string };
  /** To staff each morning when something is waiting. */
  admin_daily_summary: { lines: string; url: string };
  admin_scam_report: { areaName: string; url: string };
  account_suspended: { reason: string };
  account_reinstated: Record<string, never>;
  /** Nothing else is sent until the address is confirmed with this link. */
  waiting_confirm: { areaName: string; url: string };
  area_alert_confirm: { areaName: string; upTo: string; url: string };
  /** A new room for someone's area alert. */
  area_room: { areaName: string; rent: string; url: string; unsubscribeUrl: string };
  /** To people on a room's waiting list. Both addresses are on the tenant site. */
  room_available: { areaName: string; url: string; unsubscribeUrl: string };
  /** To administrators: visitors say a room is taken (FR-S3). */
  admin_room_flagged: { areaName: string; flags: string; url: string };
}

export type TemplateName = keyof TemplateDataMap;
export type EmailPriority = 1 | 2 | 3;

interface TemplateDefinition<T extends TemplateName> {
  readonly priority: EmailPriority;
  /** True when the email contains a link, which needs LANDLORD_APP_URL (links are never built from request headers). */
  readonly needsLink: boolean;
  render(data: TemplateDataMap[T], context: RenderContext): RenderedEmail;
}

export interface RenderContext {
  /** LANDLORD_APP_URL, an origin without a trailing slash. */
  readonly appUrl: string;
  readonly recipientName: string | undefined;
}

export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

function link(appUrl: string, path: string, token: string): string {
  return `${appUrl}${path}?token=${encodeURIComponent(token)}`;
}

function layout(options: {
  name: string | undefined;
  intro: string;
  buttonText: string;
  url: string;
  outro: string;
  unsubscribeUrl?: string;
}): { text: string; html: string } {
  const greeting = options.name === undefined ? 'Hello,' : `Hello ${options.name},`;
  const stop = options.unsubscribeUrl;
  const text = [
    greeting,
    '',
    options.intro,
    '',
    `${options.buttonText}: ${options.url}`,
    '',
    options.outro,
    '',
    ...(stop === undefined ? [] : [`Unsubscribe: ${stop}`, '']),
    'Rayza Rentals',
  ].join('\n');
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${escapeHtml(options.intro)}</p>`,
    `<p><a href="${escapeHtml(options.url)}" style="display:inline-block;padding:12px 20px;background:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:8px">${escapeHtml(options.buttonText)}</a></p>`,
    `<p>If the button does not work, copy this address into your browser:<br>${escapeHtml(options.url)}</p>`,
    `<p>${escapeHtml(options.outro)}</p>`,
    '<p>Rayza Rentals</p>',
    ...(stop === undefined ? [] : [`<p><a href="${escapeHtml(stop)}">Unsubscribe</a></p>`]),
  ].join('\n');
  return { text, html };
}

/** A message that shows a code and has no link. */
function codeLayout(options: {
  name: string | undefined;
  intro: string;
  code: string;
  outro: string;
}): { text: string; html: string } {
  const greeting = options.name === undefined ? 'Hello,' : `Hello ${options.name},`;
  const text = [
    greeting,
    '',
    options.intro,
    '',
    options.code,
    '',
    options.outro,
    '',
    'Rayza Rentals',
  ].join('\n');
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${escapeHtml(options.intro)}</p>`,
    `<p style="font-size:32px;font-weight:bold;letter-spacing:6px">${escapeHtml(options.code)}</p>`,
    `<p>${escapeHtml(options.outro)}</p>`,
    '<p>Rayza Rentals</p>',
  ].join('\n');
  return { text, html };
}

const definitions: { [T in TemplateName]: TemplateDefinition<T> } = {
  login_code: {
    priority: 1,
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: 'Your Rayza Rentals code',
      ...codeLayout({
        name: recipientName,
        intro: `Your code expires in ${data.minutes} minutes.`,
        code: data.code,
        outro: 'If you did not ask for it, someone may know your password.',
      }),
    }),
  },
  email_verification: {
    priority: 1,
    needsLink: true,
    render: (data, { appUrl, recipientName }) => ({
      subject: 'Confirm your email address',
      ...layout({
        name: recipientName,
        intro:
          'Thank you for registering with Rayza Rentals. Please confirm your email address to activate your account.',
        buttonText: 'Confirm my email',
        url: link(appUrl, '/verify-email', data.token),
        outro: 'If you did not register, you can ignore this email.',
      }),
    }),
  },
  landlord_invite: {
    priority: 1,
    needsLink: true,
    render: (data, { appUrl, recipientName }) => ({
      subject: 'Confirm your Rayza Rentals account',
      ...layout({
        name: recipientName,
        intro:
          'The Rayza Rentals team created a landlord account for you. Choose a password to confirm it. Your account stays closed until you do.',
        buttonText: 'Set my password',
        url: link(appUrl, '/accept-invite', data.token),
        outro:
          'The link works once, for 7 days. If you did not ask for an account, ignore this email and it is deleted after 30 days.',
      }),
    }),
  },
  staff_invite: {
    priority: 1,
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: 'Join the Rayza Rentals team',
      ...layout({
        name: recipientName,
        intro: 'You have been added to the Rayza Rentals admin team. Choose a password to join.',
        buttonText: 'Set my password',
        url: data.url,
        outro: 'The link works once, for 7 days.',
      }),
    }),
  },
  email_change_confirm: {
    priority: 1,
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: 'Confirm your new email address',
      ...layout({
        name: recipientName,
        intro: 'Confirm that this is the new email address for your Rayza Rentals account.',
        buttonText: 'Confirm email address',
        url: data.url,
        outro: 'The link works once, for 24 hours. If you did not expect this, ignore it.',
      }),
    }),
  },
  email_change_notice: notice(
    'A change of email address was requested',
    () =>
      'Someone asked to change the email address on your account. If this was not you, contact us now.',
  ),
  staff_password_reset: {
    priority: 1,
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: 'Reset your password',
      ...layout({
        name: recipientName,
        intro: 'We received a request to reset your Rayza Rentals admin password.',
        buttonText: 'Set a new password',
        url: data.url,
        outro: 'The link works once, for 1 hour. If you did not ask for this, ignore this email.',
      }),
    }),
  },
  account_details_changed: notice<'account_details_changed'>(
    'Your account details were changed',
    (data) => `Our team changed your name or numbers. Reason: ${data.reason}`,
  ),
  account_deleted: notice(
    'Your account was deleted',
    () => 'Your Rayza Rentals account and data have been deleted, as asked with your password.',
  ),
  password_reset: {
    priority: 1,
    needsLink: true,
    render: (data, { appUrl, recipientName }) => ({
      subject: 'Reset your password',
      ...layout({
        name: recipientName,
        intro:
          'We received a request to reset your Rayza Rentals password. The link below works once and expires soon.',
        buttonText: 'Choose a new password',
        url: link(appUrl, '/reset-password', data.token),
        outro:
          'If you did not ask for this, you can ignore this email. Your password has not changed.',
      }),
    }),
  },
  admin_email_change: {
    priority: 1,
    needsLink: true,
    render: (data, { appUrl, recipientName }) => ({
      subject: 'Confirm your new email address',
      ...layout({
        name: recipientName,
        intro:
          'An administrator changed the email address on your Rayza Rentals account to this one, after checking your identity. Please confirm it.',
        buttonText: 'Confirm my email',
        url: link(appUrl, '/verify-email', data.token),
        outro: 'If you did not ask for this change, please contact us.',
      }),
    }),
  },
  listing_approved: {
    priority: 2,
    needsLink: true,
    render: (data, context) =>
      listingEmail(
        'Your room is approved',
        (area) => `Your room in ${area} has been approved.`,
      ).render({ areaName: data.areaName, reason: '' }, context),
  },
  listing_rejected: listingEmail(
    'Your room was not approved',
    (area) => `Your room in ${area} was not approved.`,
  ),
  listing_changes_requested: listingEmail(
    'Please change your room listing',
    (area) => `Your room in ${area} needs changes before it can be approved.`,
  ),
  listing_changes_refused: listingEmail(
    'Your changes were not approved',
    (area) =>
      `The changes to your room in ${area} were not approved. Your room is as it was before them.`,
  ),
  listing_restored: listingEmail(
    'Your room is showing again',
    (area) => `We checked your room in ${area}. It is showing to tenants again.`,
  ),
  listing_suspension_lifted: listingEmail(
    'Your suspension was lifted',
    (area) =>
      `We lifted the suspension on your room in ${area}. It shows to tenants again once we have reviewed it.`,
  ),
  listing_suspended: listingEmail(
    'Your room has been suspended',
    (area) => `We suspended your room in ${area}. Tenants can no longer see it.`,
  ),
  listing_removed: listingEmail(
    'Your room has been removed',
    (area) => `We removed your room in ${area} from Rayza Rentals.`,
  ),
  availability_reminder: {
    priority: 3,
    needsLink: true,
    render: (data, { appUrl, recipientName }) => ({
      subject: 'Is your room still available?',
      ...layout({
        name: recipientName,
        intro: `Your room in ${data.areaName} will be hidden in ${data.days === '1' ? '1 day' : `${data.days} days`} unless you confirm it.`,
        buttonText: 'Answer now',
        url: link(appUrl, '/confirm-availability', data.token),
        outro: 'It takes one tap. You can also renew it on your dashboard.',
      }),
    }),
  },
  waiting_confirm: {
    priority: 1,
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: 'Confirm your email address',
      ...layout({
        name: recipientName,
        intro: `Confirm that we may email you when the room in ${data.areaName} is listed again.`,
        buttonText: 'Confirm',
        url: String(data.url),
        outro: 'If you did not ask for this, ignore this email. The link works for 2 days.',
      }),
    }),
  },
  area_alert_confirm: {
    priority: 1,
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: 'Confirm your room alert',
      ...layout({
        name: recipientName,
        intro: `Confirm that we may email you new rooms in ${data.areaName}${data.upTo}.`,
        buttonText: 'Confirm',
        url: String(data.url),
        outro: 'If you did not ask for this, ignore this email. The link works for 2 days.',
      }),
    }),
  },
  area_room: {
    priority: 2,
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: `A new room in ${data.areaName}`,
      ...layout({
        name: recipientName,
        intro: `A room in ${data.areaName} is listed at ${data.rent} a month.`,
        buttonText: 'See the room',
        url: String(data.url),
        outro: 'You get this because you asked us to email you.',
        unsubscribeUrl: data.unsubscribeUrl,
      }),
    }),
  },
  room_available: {
    priority: 2,
    // The links are to the tenant site, passed in the data.
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: 'A room you are waiting for is available',
      ...layout({
        name: recipientName,
        intro: `The room in ${data.areaName} is listed again.`,
        buttonText: 'See the room',
        url: String(data.url),
        outro: 'You get this because you asked us to email you.',
        unsubscribeUrl: data.unsubscribeUrl,
      }),
    }),
  },
  email_changed_notice: notice(
    'Your email address was changed',
    () =>
      'An administrator changed the email address on your account. If you did not ask for this, contact us now.',
  ),
  account_suspended: notice<'account_suspended'>(
    'Your account has been suspended',
    (data) => `Your rooms are hidden from tenants. Reason: ${data.reason}`,
  ),
  account_reinstated: notice(
    'Your account is active again',
    () => 'Your suspension has ended. Your live rooms show again.',
  ),
  verification_approved: notice<'verification_approved'>(
    'Your request was approved',
    (data) => `Your ${data.what} was approved.`,
  ),
  verification_rejected: notice<'verification_rejected'>(
    'Your request was not approved',
    (data) => `Your ${data.what} was not approved. Reason: ${data.reason}`,
  ),
  visit_scheduled: visitEmail<'visit_scheduled'>(
    'Your room visit is booked',
    (data) => `We will visit your room in ${data.areaName} on ${data.day}.`,
  ),
  visit_declined: visitEmail<'visit_declined'>(
    'We cannot visit your room',
    (data) => `We cannot visit your room in ${data.areaName}. Reason: ${data.reason}`,
  ),
  visit_needs_fixing: visitEmail<'visit_needs_fixing'>(
    'Your room listing needs fixing',
    (data) =>
      `Our visit found differences at your room in ${data.areaName}. Please fix: ${data.list}.`,
  ),
  admin_daily_summary: {
    priority: 3,
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: 'Work waiting on Rayza Rentals',
      ...layout({
        name: recipientName,
        intro: `Waiting for you: ${data.lines}.`,
        buttonText: 'Open the admin console',
        url: String(data.url),
        outro: 'This is sent once a day, only when something is waiting.',
      }),
    }),
  },
  admin_scam_report: {
    priority: 1,
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: 'A room was reported as a scam',
      ...layout({
        name: recipientName,
        intro: `A visitor reported a room in ${data.areaName} as a suspected scam.`,
        buttonText: 'Open the admin console',
        url: String(data.url),
        outro: 'Check it in the reports queue.',
      }),
    }),
  },
  admin_room_flagged: {
    priority: 2,
    // The link is to the admin console, passed in the data, not to LANDLORD_APP_URL.
    needsLink: false,
    render: (data, { recipientName }) => ({
      subject: 'A room has been flagged as taken',
      ...layout({
        name: recipientName,
        intro: `${data.flags} visitors say a room in ${data.areaName} may already be taken. It is still showing to tenants.`,
        buttonText: 'Open the admin console',
        url: String(data.url),
        outro:
          'Check whether it is taken, then remove or suspend it from the reports queue, or restore it to clear the flags.',
      }),
    }),
  },
};

function visitEmail<T extends 'visit_scheduled' | 'visit_declined' | 'visit_needs_fixing'>(
  subject: string,
  intro: (data: TemplateDataMap[T]) => string,
): TemplateDefinition<T> {
  return {
    priority: 1,
    needsLink: true,
    render: (data, { appUrl, recipientName }) => ({
      subject,
      ...layout({
        name: recipientName,
        intro: intro(data),
        buttonText: 'Open your dashboard',
        url: `${appUrl}/verification`,
        outro: 'Rayza Rentals',
      }),
    }),
  };
}

/** A short message about the account. */
function notice<
  T extends
    | 'email_changed_notice'
    | 'email_change_notice'
    | 'account_suspended'
    | 'account_reinstated'
    | 'account_details_changed'
    | 'account_deleted'
    | 'verification_approved'
    | 'verification_rejected',
>(subject: string, intro: (data: TemplateDataMap[T]) => string): TemplateDefinition<T> {
  return {
    priority: 1,
    needsLink: true,
    render: (data, { appUrl, recipientName }) => ({
      subject,
      ...layout({
        name: recipientName,
        intro: intro(data),
        buttonText: 'Contact us',
        url: `${appUrl}/contact-admin`,
        outro: 'Rayza Rentals',
      }),
    }),
  };
}

function listingEmail<
  T extends
    | 'listing_rejected'
    | 'listing_changes_requested'
    | 'listing_changes_refused'
    | 'listing_restored'
    | 'listing_suspension_lifted'
    | 'listing_suspended'
    | 'listing_removed',
>(subject: string, intro: (areaName: string) => string): TemplateDefinition<T> {
  return {
    priority: 2,
    needsLink: true,
    render: (data, { appUrl, recipientName }) => ({
      subject,
      ...layout({
        name: recipientName,
        intro: `${intro(data.areaName)}${data.reason === '' ? '' : ` Reason: ${data.reason}`}`,
        buttonText: 'Open my rooms',
        url: `${appUrl}/dashboard`,
        outro: 'You can see all your rooms on your dashboard.',
      }),
    }),
  };
}

export function templatePriority(name: TemplateName): EmailPriority {
  return definitions[name].priority;
}

export function templateNeedsLink(name: TemplateName): boolean {
  return definitions[name].needsLink;
}

export function renderTemplate<T extends TemplateName>(
  name: T,
  data: TemplateDataMap[T],
  context: RenderContext,
): RenderedEmail {
  return (definitions[name] as TemplateDefinition<T>).render(data, context);
}

export const TEMPLATE_NAMES = Object.keys(definitions) as TemplateName[];
