// Writes api-spec/openapi.json. Request bodies come from the server's own zod schemas; responses are
// described here and must be kept in step with the DTO types in packages/server/src/shared/schemas.
//
//   npm run build && npm run spec
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const sharedPath = process.env.SHARED_DIST ?? 'packages/server/dist/shared/index.js';
const S = await import(pathToFileURL(resolve(sharedPath)).href);
const { z } = S;

/* ---------- small helpers ---------- */
const str = { type: 'string' };
const int = { type: 'integer' };
const num = { type: 'number' };
const bool = { type: 'boolean' };
const time = { type: 'string', format: 'date-time' };
const day = { type: 'string', format: 'date' };
const one = (values) => ({ type: 'string', enum: [...values] });
const nul = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const arr = (items) => ({ type: 'array', items });
const map = (additionalProperties) => ({ type: 'object', additionalProperties });
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const items = (name) => obj({ items: arr(ref(name)) });
const plus = (name, properties) => ({ allOf: [ref(name), obj(properties)] });

const terms = obj(Object.fromEntries(S.TERM_KEYS.map((key) => [key, bool])));
const tier = one(S.VERIFICATION_TIERS);
const status = one(S.LISTING_STATUSES);
const photo = obj({ thumbUrl: nul(str), displayUrl: nul(str), width: int, height: int });

/* ---------- responses ---------- */
const card = {
  slug: str,
  roomType: nul(one(S.ROOM_TYPES)),
  rentCents: int,
  area: obj({ name: str, townName: str }),
  terms: arr(one(S.TERM_KEYS)),
  inclusions: arr(one(S.INCLUSIONS)),
  otherInclusions: arr(str),
  tier: one(['documents_checked', 'visited']),
  lastConfirmedAvailableAt: nul(time),
  freeFrom: nul(day),
  thumbUrl: nul(str),
  thumbWidth: nul(int),
  thumbHeight: nul(int),
};

const listing = {
  id: str,
  slug: str,
  status,
  propertyId: str,
  area: nul(obj({ id: str, name: str, townName: str })),
  roomType: nul(one(S.ROOM_TYPES)),
  rentCents: nul(int),
  depositCents: nul(int),
  inclusions: arr(one(S.INCLUSIONS)),
  otherInclusions: arr(str),
  sharing: nul(one(S.SHARING_ARRANGEMENTS)),
  occupants: nul(int),
  rules: arr(str),
  description: str,
  terms,
  availableFrom: nul(day),
  photos: arr(plus('PhotoSize', { id: str })),
  changesPending: bool,
  expiresAt: nul(time),
  reviewNote: nul(str),
  freeFrom: nul(day),
  tier,
  visitedAt: nul(time),
  createdAt: time,
  updatedAt: time,
};

const verification = {
  id: str,
  kind: one(['documents', 'visit']),
  status: one(['submitted', 'approved', 'rejected']),
  listingId: nul(str),
  preferredDay: nul(day),
  note: str,
  reason: nul(str),
  documents: arr(obj({ id: str, name: str, contentType: str, size: int, available: bool })),
  createdAt: time,
  decidedAt: nul(time),
};

const visitStatus = one(S.VISIT_STATUSES);

const visitItem = obj({
  key: str,
  kind: one(['address', 'room_type', 'sharing', 'rent', 'deposit', 'included', 'photos', 'rules']),
  text: nul(str),
  cents: nul(int),
  roomType: nul(one(S.ROOM_TYPES)),
  sharing: nul(one(S.SHARING_ARRANGEMENTS)),
  inclusion: nul(one(S.INCLUSIONS)),
  result: nul(one(S.VISIT_RESULTS)),
  note: str,
  changed: bool,
});

const visitSummary = {
  id: str,
  listingId: str,
  status: visitStatus,
  source: one(['landlord', 'staff']),
  roomName: str,
  landlordName: str,
  preferredDay: nul(day),
  scheduledDay: nul(day),
  agentId: nul(str),
  agentName: nul(str),
  visitedAt: nul(time),
  expiresAt: nul(time),
  live: bool,
  createdAt: time,
};

const visitPhoto = obj({ id: str, url: nul(str) });

const adminVisit = {
  ...visitSummary,
  address: str,
  mobile: nul(str),
  whatsappNumber: nul(str),
  note: str,
  items: arr(visitItem),
  missing: arr(one(['room_type', 'rent', 'sharing', 'photos'])),
  condition: nul(one(S.ROOM_CONDITIONS)),
  notes: str,
  listingPhotos: arr(visitPhoto),
  photos: arr(visitPhoto),
  history: arr(
    obj({
      id: str,
      status: visitStatus,
      at: time,
      agentName: nul(str),
      condition: nul(one(S.ROOM_CONDITIONS)),
    }),
  ),
};

const visitRoom = obj({
  listingId: str,
  roomName: str,
  status,
  badge: nul(one(['visited', 'visited_not_live'])),
  visitedAt: nul(time),
  openVisit: nul(obj({ id: str, status: visitStatus })),
});

const landlordVisit = obj({
  id: str,
  listingId: str,
  roomName: str,
  status: visitStatus,
  preferredDay: nul(day),
  scheduledDay: nul(day),
  declineReason: nul(str),
  visitedAt: nul(time),
  expiresAt: nul(time),
  fixes: arr(visitItem),
});

const state = one(['ready', 'not_configured', 'failing']);

const rentSummary = {
  listingId: str,
  state: one(['paid', 'part_paid', 'late', 'due']),
  month: str,
  dueDate: day,
  balanceCents: int,
};

const schemas = {
  VisitSummary: obj(visitSummary),
  AdminVisit: obj(adminVisit),
  VisitRooms: obj({
    landlordName: str,
    mobile: nul(str),
    whatsappNumber: nul(str),
    items: arr(visitRoom),
  }),
  LandlordVisits: obj({ items: arr(landlordVisit), rooms: arr(visitRoom) }),
  Error: obj({
    error: {
      type: 'object',
      properties: { code: one(S.ERROR_CODES), message: str, fields: map(arr(str)), requestId: str },
      required: ['code', 'message'],
    },
  }),
  PhotoSize: photo,
  Location: obj({
    id: str,
    type: one(S.LOCATION_TYPES),
    name: str,
    slug: str,
    parentId: nul(str),
    active: bool,
  }),
  ListingCard: obj(card),
  SearchPage: obj({
    items: arr(ref('ListingCard')),
    nextCursor: nul(str),
    total: int,
    facets: obj({
      areas: {
        ...map(int),
        description: 'Rooms per area ID, with every filter except the area applied.',
      },
      roomTypes: {
        ...map(int),
        description: 'Rooms per room type, with every filter except the room type applied.',
      },
      terms: { ...map(int), description: 'Rooms in the result that accept each term.' },
      utilities: { ...int, description: 'Rooms in the result with water and electricity.' },
      sharing: {
        ...obj({ private: int, shared: int }),
        description: 'Private and shared rooms, with every filter except this one applied.',
      },
      visited: { ...int, description: 'Rooms in the result that staff have visited.' },
      rentHistogram: {
        ...arr(int),
        description:
          '8 bars, each R300 (30000 cents) wide: bar n counts rents from n x 30000 cents up to the next bar. ' +
          'The last bar has no upper limit. Every filter except rent is applied.',
      },
      withoutMaxRent: {
        ...int,
        description: 'Rooms that would match if the maximum rent were removed.',
      },
    }),
  }),
  PublicListing: obj({
    taken: bool,
    visitedAt: nul(time),
    ...card,
    terms,
    depositCents: nul(int),
    sharing: nul(one(S.SHARING_ARRANGEMENTS)),
    occupants: nul(int),
    rules: arr(str),
    description: str,
    availableFrom: nul(day),
    photos: arr(ref('PhotoSize')),
    landlordName: str,
    shareImageUrl: nul(str),
    landmarks: nul(str),
    approximateLocation: nul(obj({ lat: num, lng: num })),
  }),
  Sitemap: obj({
    rooms: arr(obj({ slug: str, updatedAt: time })),
    areas: arr(obj({ id: str, slug: str, name: str, rooms: int })),
  }),
  Account: obj({
    id: str,
    role: one(S.USER_ROLES),
    staffRole: nul(one(S.STAFF_ROLES)),
    fullName: str,
    email: str,
    mobile: nul(str),
    whatsappNumber: nul(str),
    twoStep: bool,
  }),
  Property: obj({
    id: str,
    areaId: str,
    areaName: str,
    townName: str,
    exactAddress: str,
    latitude: nul(num),
    longitude: nul(num),
    landmarks: nul(str),
    livesOnProperty: bool,
  }),
  Listing: obj(listing),
  AdminListing: plus('Listing', {
    landlordUserId: str,
    landlordName: str,
    mobile: nul(str),
    whatsappNumber: nul(str),
    exactAddress: str,
    landlordChecked: bool,
    mobileCheck: nul(ref('NumberCheck')),
    whatsappCheck: nul(ref('NumberCheck')),
    previous: nul(ref('ApprovedVersion')),
  }),
  NumberCheck: obj({ confirmedAt: nul(time), otherAccount: bool, blocked: bool }),
  ApprovedVersion: obj({
    rentCents: nul(int),
    areaName: str,
    exactAddress: str,
    mobile: nul(str),
    whatsappNumber: nul(str),
    photos: arr(plus('PhotoSize', { id: str })),
  }),
  WaitingCounts: obj({ items: arr(obj({ listingId: str, count: int })) }),
  RentSummaries: obj({ items: arr(obj({ ...rentSummary, tenantId: str, name: str })) }),
  RentOverview: obj({
    month: str,
    expectedCents: int,
    receivedCents: int,
    owedCents: int,
    items: arr(
      obj({
        listingId: str,
        tenantId: str,
        name: str,
        room: str,
        state: rentSummary.state,
        expectedCents: int,
        receivedCents: int,
        owedCents: int,
      }),
    ),
  }),
  ReceiptCheck: obj({
    receiptNumber: str,
    status: { type: 'string', enum: ['recorded', 'cancelled'] },
    month: str,
    amountCents: int,
    paidOn: day,
    method: { type: 'string', enum: ['cash', 'eft'] },
    landlord: str,
    tenantInitials: str,
    room: str,
    changedOn: nul(day),
    kind: one(S.PAYMENT_KINDS),
    balanceCents: nul(int),
  }),
  TenancyReply: obj({ tenancies: arr(ref('Tenancy')) }),
  Tenancy: obj({
    ...rentSummary,
    name: str,
    mobile: str,
    rentCents: int,
    dueDay: int,
    moveInDate: day,
    tenantId: str,
    openingCents: int,
    depositCents: int,
    depositPaidCents: int,
    depositHeldCents: int,
    creditCents: int,
    owedCents: int,
    statement: arr(
      obj({
        month: nul(str),
        rentCents: int,
        chargesCents: int,
        paidCents: int,
        owingCents: int,
      }),
    ),
    charges: arr(obj({ id: str, month: str, amountCents: int, label: str })),
    depositOut: arr(
      obj({ id: str, kind: one(S.DEPOSIT_OUT_KINDS), amountCents: int, date: day, note: str }),
    ),
    payments: arr(
      obj({
        id: str,
        receiptNumber: str,
        code: str,
        landlord: str,
        room: str,
        changedOn: nul(day),
        month: str,
        amountCents: int,
        paidOn: day,
        method: one(S.PAYMENT_METHODS),
        kind: one(S.PAYMENT_KINDS),
        balanceCents: nul(int),
      }),
    ),
  }),
  ListingStats: obj({
    days: int,
    items: arr(
      obj({
        listingId: str,
        views: int,
        whatsapp: int,
        calls: int,
        totalViews: int,
        totalContacts: int,
      }),
    ),
  }),
  Verification: obj(verification),
  VerificationList: obj({ items: arr(ref('Verification')), tier }),
  AdminVerification: plus('Verification', { landlordUserId: str, landlordName: str, tier }),
  Availability: obj({
    areaName: str,
    roomType: nul(one(S.ROOM_TYPES)),
    rentCents: nul(int),
    expiresAt: time,
  }),
  ContactRequest: obj({
    id: str,
    name: str,
    mobile: str,
    message: str,
    landlordUserId: nul(str),
    createdAt: time,
  }),
  AdminLandlord: obj({
    userId: str,
    fullName: str,
    email: str,
    mobile: nul(str),
    whatsappNumber: nul(str),
    tier,
    suspended: bool,
    invited: bool,
  }),
  Staff: obj({
    id: str,
    fullName: str,
    email: str,
    role: one(S.STAFF_ROLES),
    status: one(['invited', 'active', 'disabled']),
  }),
  AdminRoom: obj({ id: str, status, areaName: str, exactAddress: str }),
  AdminReport: obj({
    id: str,
    kind: one(['report', 'unavailable', 'reused_photo', 'blocklist']),
    reason: nul(one(S.REPORT_REASONS)),
    details: str,
    flagCount: int,
    flagThreshold: int,
    photoHash: nul(str),
    createdAt: time,
    overdue: bool,
    landlordUserId: str,
    room: nul(
      obj({
        id: str,
        slug: str,
        status,
        areaName: str,
        roomType: nul(one(S.ROOM_TYPES)),
        rentCents: nul(int),
        removed: bool,
      }),
    ),
    relatedRoomId: nul(str),
  }),
  ReportSummary: obj({ open: int, overdue: int, total: int }),
  BlocklistEntry: obj({
    id: str,
    type: one(S.BLOCKLIST_TYPES),
    hashPreview: str,
    reason: str,
    createdAt: time,
  }),
  AdminStats: obj({
    days: int,
    listings: map(int),
    views: int,
    contacts: int,
    daily: arr(obj({ date: day, views: int, contacts: int })),
  }),
  SystemStatus: obj({
    database: state,
    email: state,
    storage: state,
    encryption: state,
    emailLookup: state,
    nameSearch: state,
    publicSiteUrl: state,
    landlordAppUrl: state,
    adminAppUrl: state,
    assetsUrl: state,
    storageProvider: { type: ['string', 'null'], enum: ['cloudinary', 'r2', null] },
    heldEmails: int,
  }),
  AuditPage: obj({
    items: arr(
      obj({
        id: str,
        at: time,
        actorId: nul(str),
        actorRole: one(S.AUDIT_ACTOR_ROLES),
        action: str,
        entity: obj({ type: str, id: nul(str) }),
        fields: arr(str),
        meta: { type: 'object' },
      }),
    ),
    nextCursor: nul(str),
  }),
};

/* ---------- operations ---------- */
const json = (schema) => ({ 'application/json': { schema } });
const fromZod = (schema) => {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, {
    io: 'input',
    unrepresentable: 'any',
  });
  return rest;
};

const paths = {};
function op(method, path, summary, options = {}) {
  const { auth, body, multipart, query, status: code = 200, response, limit } = options;
  const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
    name,
    in: 'path',
    required: true,
    schema: str,
  }));
  for (const [name, schema] of Object.entries(query ?? {}))
    parameters.push({ name, in: 'query', required: false, schema });
  if (auth && method !== 'get') parameters.push({ $ref: '#/components/parameters/RayzaRequest' });
  const requestBody = body ?? multipart;
  (paths[path] ??= {})[method] = {
    summary: limit ? `${summary}. Limit: ${limit}` : summary,
    security: auth ? [{ [auth]: [] }] : [],
    ...(parameters.length ? { parameters } : {}),
    ...(body ? { requestBody: { required: true, content: json(fromZod(body)) } } : {}),
    ...(multipart
      ? {
          requestBody: {
            required: true,
            content: { 'multipart/form-data': { schema: requestBody } },
          },
        }
      : {}),
    responses: {
      [code]: { description: 'Success', ...(response ? { content: json(response) } : {}) },
      default: { description: 'Error. A 429 carries Retry-After.', content: json(ref('Error')) },
    },
  };
}

const L = 'landlordSession';
const A = 'adminSession';

op('get', '/api/locations', 'Towns and areas (cached 5 minutes)', { response: items('Location') });
op('get', '/api/listings', 'Search public rooms, 12 a page (cached 1 minute)', {
  query: {
    areaId: str,
    minRentCents: int,
    maxRentCents: int,
    roomType: one(S.ROOM_TYPES),
    terms: { type: 'string', description: 'Comma separated' },
    visitedOnly: bool,
    utilitiesOnly: bool,
    sharing: one(['private', 'shared']),
    availableBy: { type: 'string', format: 'date' },
    sort: one(['recent', 'rent_asc', 'rent_desc', 'verification']),
    cursor: str,
  },
  response: ref('SearchPage'),
});
op('get', '/api/listings/{slug}', 'One public room (cached 1 minute). 404 if not public', {
  response: ref('PublicListing'),
});
op('get', '/api/saved-listings', 'Saved rooms in one request. Unknown slugs are left out', {
  query: { slugs: { type: 'string', description: 'Comma separated, at most 50' } },
  response: items('PublicListing'),
});
op('get', '/api/sitemap', 'Public rooms and areas', { response: ref('Sitemap') });
op('post', '/api/listings/{slug}/view', 'Count a view', {
  body: S.viewRequestSchema,
  status: 204,
  limit: 'over the limit, views are silently not counted',
});
op('post', '/api/listings/{slug}/contact', 'Reveal the WhatsApp or call link', {
  body: S.contactRequestSchema,
  response: obj({ url: str }),
  limit: '30 an hour per visitor',
});
op('post', '/api/listings/{slug}/reports', 'Report a room', {
  body: S.reportSchema,
  status: 204,
  limit: '5 an hour per visitor',
});
op('post', '/api/listings/{slug}/unavailable', 'Flag a room as taken', {
  status: 204,
  limit: '5 an hour per visitor',
});
op('get', '/api/availability/{token}', 'The question in an availability email', {
  response: ref('Availability'),
});
op('post', '/api/availability/{token}', 'Answer it', {
  body: S.availabilityAnswerSchema,
  status: 204,
});
op('post', '/api/contact-admin', 'Ask an administrator for help', {
  body: S.contactAdminSchema,
  status: 202,
  response: obj({ received: bool }),
  limit: '5 an hour per visitor, 3 a day per mobile',
});

op('post', '/api/auth/register', 'Register a landlord', {
  body: S.registerSchema,
  status: 201,
  response: obj({ status: str }),
  limit: '10 an hour per visitor',
});
op('post', '/api/auth/verify-email', 'Confirm the email address', {
  body: S.verifyEmailSchema,
  response: obj({ status: str }),
});
op('post', '/api/auth/resend-verification', 'Send the confirmation again', {
  body: S.resendVerificationSchema,
  status: 202,
  response: obj({ status: str }),
  limit: '10 an hour per visitor, 3 per account',
});
op('post', '/api/auth/login', 'Landlord sign-in. Sets the rayza_sid cookie', {
  body: S.loginSchema,
  // With two-step on, no cookie yet: the challenge goes to /api/auth/login/code with the emailed code.
  response: { anyOf: [ref('Account'), obj({ twoStep: bool, challenge: str })] },
  limit: 'growing delays after failures',
});
op('post', '/api/auth/login/code', 'The emailed code. Sets the rayza_sid cookie', {
  body: S.codeSchema,
  response: ref('Account'),
  limit: '5 wrong codes',
});
op('post', '/api/auth/login/resend', 'Email a new sign-in code', {
  body: S.resendCodeSchema,
  response: obj({ status: str }),
  limit: 'once a minute, 10 emails an hour per account',
});
op('post', '/api/auth/logout', 'Landlord sign-out', { status: 204 });
op('post', '/api/auth/forgot-password', 'Ask for a reset link', {
  body: S.forgotPasswordSchema,
  status: 202,
  response: obj({ status: str }),
  limit: '10 an hour per visitor, 3 per account',
});
op('post', '/api/auth/reset-password', 'Set a new password from a link', {
  body: S.resetPasswordSchema,
  response: obj({ status: str }),
});

op('get', '/api/me', 'The signed-in landlord', { auth: L, response: ref('Account') });
op('patch', '/api/me', 'Change name or numbers', {
  auth: L,
  body: S.updateAccountSchema,
  response: ref('Account'),
});
op('delete', '/api/me', 'Delete my personal data, permanently', {
  auth: L,
  body: S.deleteOwnAccountSchema,
  status: 204,
});
op('post', '/api/me/password', 'Change password. Ends other sessions', {
  auth: L,
  body: S.changePasswordSchema,
  response: obj({ status: str }),
  limit: 'growing delays after failures',
});
op('get', '/api/me/properties', 'My properties', { auth: L, response: items('Property') });
op('post', '/api/me/properties', 'Add a property', {
  auth: L,
  body: S.propertyCreateSchema,
  status: 201,
  response: ref('Property'),
});
op('get', '/api/me/properties/{id}', 'One property', { auth: L, response: ref('Property') });
op('patch', '/api/me/properties/{id}', 'Change a property', {
  auth: L,
  body: S.propertyUpdateSchema,
  response: obj({ property: ref('Property'), listingsReturnedToReview: int }),
});
op('get', '/api/me/listings', 'My listings', { auth: L, response: items('Listing') });
op('post', '/api/me/listings', 'Start a draft', {
  auth: L,
  body: S.listingCreateSchema,
  status: 201,
  response: ref('Listing'),
});
op('get', '/api/me/listings/{id}', 'One listing', { auth: L, response: ref('Listing') });
op('patch', '/api/me/listings/{id}', 'Save listing fields', {
  auth: L,
  body: S.listingUpdateSchema,
  response: ref('Listing'),
});
op('delete', '/api/me/listings/{id}', 'Remove a listing', { auth: L, status: 204 });
op('post', '/api/me/listings/{id}/photos', 'Add one photo (JPEG, PNG or WebP, 6 MB at most)', {
  auth: L,
  multipart: obj({ photo: { type: 'string', format: 'binary' } }),
  status: 201,
  response: ref('Listing'),
  limit: '60 an hour',
});
op('patch', '/api/me/listings/{id}/photos', 'Reorder photos', {
  auth: L,
  body: S.photoOrderSchema,
  response: ref('Listing'),
});
op('delete', '/api/me/listings/{id}/photos/{photoId}', 'Remove a photo', {
  auth: L,
  response: ref('Listing'),
});
for (const [path, label] of [
  ['submit', 'Send for review'],
  ['pause', 'Pause'],
  ['resume', 'Resume'],
  ['rented', 'Mark as rented'],
  ['renew', 'Renew'],
  ['relist', 'List a rented room again. Goes to review if numbers or property details changed'],
])
  op('post', `/api/me/listings/{id}/${path}`, label, { auth: L, response: ref('Listing') });
op('post', '/api/me/listings/{id}/copy', 'A new draft with the same details and no photos', {
  auth: L,
  status: 201,
  response: ref('Listing'),
});
op('post', '/api/me/listings/{id}/coming-soon', 'Set or remove Coming soon on a rented room', {
  auth: L,
  body: S.comingSoonSchema,
  response: ref('Listing'),
});
op('post', '/api/listings/{slug}/waiting-list', 'Email me when this room is listed again', {
  body: S.waitingJoinSchema,
  status: 204,
});
op('post', '/api/waiting-list/unsubscribe', 'Leave a waiting list with the emailed link', {
  body: z.object({ token: z.string() }),
  status: 204,
});
op('post', '/api/waiting-list/confirm', 'Confirm an address with the emailed link', {
  body: z.object({ token: z.string() }),
  status: 204,
});
op('post', '/api/area-alerts', 'Email me new rooms in this area', {
  body: S.areaAlertSchema,
  status: 204,
});
op('get', '/api/receipts/{code}', 'Check a rent receipt', { response: ref('ReceiptCheck') });
op('get', '/api/me/waiting-list', 'How many are waiting for each room', {
  auth: L,
  response: ref('WaitingCounts'),
});
op('get', '/api/me/rent', 'Where each tenant stands', { auth: L, response: ref('RentSummaries') });
op('get', '/api/me/rent-overview', 'This month across every room', {
  auth: L,
  response: ref('RentOverview'),
});
op('get', '/api/me/rent/{listingId}', "One room's tenants, payments and statements", {
  auth: L,
  response: ref('TenancyReply'),
});
op('post', '/api/me/rent/{listingId}', 'Add a tenant to a rented room', {
  auth: L,
  body: S.tenantCreateSchema,
  status: 201,
  response: ref('TenancyReply'),
});
const tenantPath = '/api/me/rent/{listingId}/tenants/{tenantId}';
op('patch', tenantPath, "Correct a tenant's details. A new rent counts from this month", {
  auth: L,
  body: S.tenantCreateSchema,
  response: ref('TenancyReply'),
});
op('delete', tenantPath, "Moved out: delete the tenant's details and payments", {
  auth: L,
  status: 204,
});
for (const [path, body, what] of [
  ['payments', S.paymentCreateSchema, 'Record a payment'],
  ['charges', S.chargeCreateSchema, 'Add a charge or reduction'],
  ['deposit', S.depositOutCreateSchema, 'Use or pay back deposit'],
]) {
  op('post', `${tenantPath}/${path}`, what, {
    auth: L,
    body,
    status: 201,
    response: ref('TenancyReply'),
  });
}
op('patch', `${tenantPath}/payments/{paymentId}`, 'Correct a payment', {
  auth: L,
  body: S.paymentCreateSchema,
  response: ref('TenancyReply'),
});
for (const [path, what] of [
  ['payments/{paymentId}', 'Delete a payment'],
  ['charges/{chargeId}', 'Delete a charge'],
  ['deposit/{entryId}', 'Delete a deposit entry'],
]) {
  op('delete', `${tenantPath}/${path}`, what, { auth: L, response: ref('TenancyReply') });
}
op('get', '/api/me/stats', 'Views and contacts per listing', {
  auth: L,
  query: { days: { type: 'integer', minimum: 1, maximum: 90, default: 30 } },
  response: ref('ListingStats'),
});
op('get', '/api/me/verifications', 'My verification requests and level', {
  auth: L,
  response: ref('VerificationList'),
});
op('post', '/api/me/verifications', 'Upload up to 4 documents together, 5 MB each', {
  auth: L,
  multipart: obj({ documents: arr({ type: 'string', format: 'binary' }) }),
  status: 201,
  response: ref('Verification'),
  limit: '10 an hour',
});
op('get', '/api/me/visits', 'My visit requests and badges', {
  auth: L,
  response: ref('LandlordVisits'),
});
op('post', '/api/me/visits', 'Ask for a visit to one or more rooms', {
  auth: L,
  body: S.visitAskSchema,
  status: 201,
  response: ref('LandlordVisits'),
  limit: '20 an hour',
});

op('post', '/api/admin/auth/login', 'Administrator sign-in', {
  body: S.adminLoginSchema,
  // Sets the rayza_admin_sid cookie, unless a code is needed: then a challenge is returned instead.
  response: {
    type: 'object',
    properties: { twoStep: bool, challenge: str },
    required: ['twoStep'],
  },
  limit: 'growing delays after failures',
});
paths['/api/admin/auth/login'].post.parameters = [{ $ref: '#/components/parameters/RayzaRequest' }];
op('post', '/api/admin/auth/login/code', 'The emailed code. Sets the rayza_admin_sid cookie', {
  body: S.codeSchema,
  response: obj({ status: str }),
  limit: '5 wrong codes',
});
op('post', '/api/admin/auth/login/resend', 'Email a new sign-in code', {
  body: S.resendCodeSchema,
  response: obj({ status: str }),
  limit: 'once a minute, 10 emails an hour per account',
});
for (const path of ['/api/admin/auth/login/code', '/api/admin/auth/login/resend']) {
  paths[path].post.parameters = [{ $ref: '#/components/parameters/RayzaRequest' }];
}
for (const [base, auth, who] of [
  ['/api/me/two-step', L, 'landlord'],
  ['/api/admin/security/two-step', A, 'super administrator'],
]) {
  op('post', `${base}/start`, `Turn on two-step (${who}): check the password, email a code`, {
    auth,
    body: S.passwordOnlySchema,
    response: obj({ challenge: str }),
  });
  op('post', `${base}/confirm`, `Turn on two-step (${who}): enter the code`, {
    auth,
    body: S.codeSchema,
    response: ref('Account'),
    limit: '5 wrong codes',
  });
  op('post', `${base}/resend`, `Turn on two-step (${who}): email a new code`, {
    auth,
    body: S.resendCodeSchema,
    response: obj({ status: str }),
    limit: 'once a minute',
  });
  op('post', `${base}/disable`, `Turn off two-step (${who})`, {
    auth,
    body: S.passwordOnlySchema,
    response: ref('Account'),
  });
}
op('post', '/api/me/email', 'Ask to change my email address', {
  auth: L,
  body: S.changeOwnEmailSchema,
  status: 202,
  response: obj({ status: str }),
});
op('post', '/api/auth/confirm-email', 'Confirm a new email address (landlord)', {
  body: S.verifyEmailSchema,
  response: obj({ status: str }),
});
op('post', '/api/admin/auth/confirm-email', 'Confirm a new email address (staff)', {
  body: S.verifyEmailSchema,
  response: obj({ status: str }),
});
op('post', '/api/admin/auth/forgot-password', 'Staff ask for a reset link', {
  body: S.forgotPasswordSchema,
  status: 202,
  response: obj({ status: str }),
});
op('post', '/api/admin/auth/reset-password', 'Staff set a new password from a link', {
  body: S.resetPasswordSchema,
  response: obj({ status: str }),
});
for (const path of ['confirm-email', 'forgot-password', 'reset-password'])
  paths[`/api/admin/auth/${path}`].post.parameters = [
    { $ref: '#/components/parameters/RayzaRequest' },
  ];
op('patch', '/api/admin/me', 'Change my name. Staff', {
  auth: A,
  body: S.updateStaffProfileSchema,
  response: ref('Account'),
});
op('post', '/api/admin/me/password', 'Change my password. Staff', {
  auth: A,
  body: S.changePasswordSchema,
  response: obj({ status: str }),
});
op('post', '/api/admin/me/email', 'Ask to change my email address. Staff', {
  auth: A,
  body: S.changeOwnEmailSchema,
  status: 202,
  response: obj({ status: str }),
});
op('post', '/api/admin/landlords/{id}/send-reset', 'Email a landlord a reset link. Super admin', {
  auth: A,
  status: 204,
});
op('patch', '/api/admin/landlords/{id}', 'Correct a landlord name or numbers. Super admin', {
  auth: A,
  body: S.adminEditLandlordSchema,
  status: 204,
});
op('post', '/api/auth/accept-invite', 'A landlord confirms an account made by staff', {
  body: S.acceptInviteSchema,
  status: 204,
});
op('post', '/api/admin/auth/accept-invite', 'A new member of staff sets a password', {
  body: S.acceptInviteSchema,
  status: 204,
});
paths['/api/admin/auth/accept-invite'].post.parameters = [
  { $ref: '#/components/parameters/RayzaRequest' },
];
op('get', '/api/admin/team', 'Staff accounts. Super admin', { auth: A, response: items('Staff') });
op('post', '/api/admin/team', 'Invite a member of staff. Super admin', {
  auth: A,
  body: S.staffInviteSchema,
  status: 201,
  response: ref('Staff'),
});
op('patch', '/api/admin/team/{id}', 'Change a role, disable or enable. Super admin', {
  auth: A,
  body: S.staffUpdateSchema,
  response: ref('Staff'),
});
op('post', '/api/admin/team/{id}/invite', 'Send the invitation again. Super admin', {
  auth: A,
  status: 204,
});
op('post', '/api/admin/landlords', 'Make a landlord account. Super admin or field agent', {
  auth: A,
  body: S.landlordCreateSchema,
  status: 201,
  response: obj({ userId: str }),
});
op('post', '/api/admin/landlords/{id}/invite', 'Send the landlord invitation again', {
  auth: A,
  status: 204,
});
op('post', '/api/admin/auth/logout', 'Admin sign-out', { auth: A, status: 204 });
op('get', '/api/admin/me', 'The signed-in administrator', { auth: A, response: ref('Account') });
op('get', '/api/admin/stats', 'Counts and a 7-day series', {
  auth: A,
  response: ref('AdminStats'),
});
op('get', '/api/admin/system/status', 'Integration states', {
  auth: A,
  response: ref('SystemStatus'),
});
op('get', '/api/admin/audit-logs', 'Audit log', {
  auth: A,
  query: { limit: int, cursor: str, action: str, actorId: str, entityType: str, entityId: str },
  response: ref('AuditPage'),
});
op('get', '/api/admin/listings/queue', 'Listings waiting for review', {
  auth: A,
  response: items('AdminListing'),
});
op('post', '/api/admin/listings/{id}/decision', 'Approve, reject or request changes', {
  auth: A,
  body: S.listingDecisionSchema,
  status: 204,
});
op('post', '/api/admin/listings/{id}/number-confirmed', 'Record that a number was reached', {
  auth: A,
  body: S.numberConfirmSchema,
  status: 204,
});
op('post', '/api/admin/listings/{id}/lift-suspension', 'Send a suspended room back to review', {
  auth: A,
  status: 204,
});
op('get', '/api/admin/visits', 'Visits in one list', {
  auth: A,
  query: { tab: one(S.VISIT_TABS) },
  response: obj({ items: arr(ref('VisitSummary')) }),
});
op('post', '/api/admin/visits', "Open a room's visit, or start one", {
  auth: A,
  body: S.visitStartSchema,
  status: 201,
  response: ref('AdminVisit'),
});
op('get', '/api/admin/visits/agents', 'Staff who can be given a visit', {
  auth: A,
  response: obj({ items: arr(obj({ id: str, name: str })) }),
});
op('get', '/api/admin/visits/rooms', 'A landlord’s rooms for a visit', {
  auth: A,
  query: { landlord: str },
  response: ref('VisitRooms'),
});
op('get', '/api/admin/visits/{id}', 'One visit with its checklist', {
  auth: A,
  response: ref('AdminVisit'),
});
op('post', '/api/admin/visits/{id}/schedule', 'Give it an agent and a date', {
  auth: A,
  body: S.visitScheduleSchema,
  status: 204,
});
op('post', '/api/admin/visits/{id}/decline', 'Decline with a reason', {
  auth: A,
  body: S.visitDeclineSchema,
  status: 204,
});
op('post', '/api/admin/visits/{id}/checks', 'Save one item', {
  auth: A,
  body: S.visitCheckSchema,
  response: ref('AdminVisit'),
});
op('post', '/api/admin/visits/{id}/report', 'Save the condition and notes', {
  auth: A,
  body: S.visitReportSchema,
  response: ref('AdminVisit'),
});
op('post', '/api/admin/visits/{id}/photos', 'Add a photo, 10 MB', {
  auth: A,
  multipart: obj({ photo: { type: 'string', format: 'binary' } }),
  status: 201,
  response: ref('AdminVisit'),
});
op('get', '/api/admin/visits/{id}/photos/{photoId}', 'One photo (JPEG)', { auth: A });
op('post', '/api/admin/visits/{id}/finish', 'Record the result', {
  auth: A,
  body: S.visitFinishSchema,
  status: 204,
});
op('post', '/api/admin/visits/{id}/confirm', 'Confirm a fix or a change', {
  auth: A,
  status: 204,
});
op('post', '/api/admin/data-export', 'Everything held about one person (super administrator)', {
  auth: A,
  body: S.dataExportSchema,
  response: { type: 'object', additionalProperties: true },
});
op('get', '/api/admin/landlords/search', 'Find a landlord', {
  auth: A,
  query: { q: str },
  response: items('AdminLandlord'),
  limit: '30 a minute',
});
op('get', '/api/admin/landlords/{id}', 'One landlord', { auth: A, response: ref('AdminLandlord') });
op('get', '/api/admin/landlords/{id}/rooms', 'Their rooms', {
  auth: A,
  response: items('AdminRoom'),
});
op('post', '/api/admin/landlords/{id}/change-email', 'Change their email', {
  auth: A,
  body: S.changeEmailSchema,
  status: 204,
});
op('post', '/api/admin/landlords/{id}/suspend', 'Suspend', {
  auth: A,
  body: S.suspendSchema,
  status: 204,
});
op('post', '/api/admin/landlords/{id}/reinstate', 'Reinstate', { auth: A, status: 204 });
op('post', '/api/admin/landlords/{id}/delete', 'Delete their data', {
  auth: A,
  body: S.deleteLandlordSchema,
  status: 204,
});
op('get', '/api/admin/contact-requests', 'Open help requests', {
  auth: A,
  response: items('ContactRequest'),
});
op('post', '/api/admin/contact-requests/{id}/outcome', 'Close one', {
  auth: A,
  body: S.contactOutcomeSchema,
  status: 204,
});
op('get', '/api/admin/verifications', 'Waiting requests, or one landlord’s', {
  auth: A,
  query: { landlord: str },
  response: items('AdminVerification'),
});
op('post', '/api/admin/verifications/{id}/decision', 'Approve or reject', {
  auth: A,
  body: S.verificationDecisionSchema,
  status: 204,
});
op(
  'post',
  '/api/admin/verifications/{id}/documents/{docId}/link',
  'Make a single-use viewing link (5 minutes)',
  { auth: A, status: 201, response: obj({ url: str }) },
);
op('get', '/api/admin/verifications/{id}/documents/{docId}', 'Open the document', {
  auth: A,
  query: { token: str },
});
op('get', '/api/admin/reports', 'Open reports', { auth: A, response: items('AdminReport') });
op('post', '/api/admin/reports/{id}/action', 'Act on a report', {
  auth: A,
  body: S.reportActionSchema,
  status: 204,
});
op('get', '/api/admin/report-summary', 'Report counts', {
  auth: A,
  response: ref('ReportSummary'),
});
op('get', '/api/admin/blocklist', 'Blocklist', { auth: A, response: items('BlocklistEntry') });
op('post', '/api/admin/blocklist', 'Block a mobile, email or photo hash', {
  auth: A,
  body: S.blocklistEntrySchema,
  status: 204,
});
op('delete', '/api/admin/blocklist/{id}', 'Unblock', { auth: A, status: 204 });

op('get', '/api/admin/locations', 'All places, including switched-off ones', {
  auth: A,
  response: items('Location'),
});
op('post', '/api/admin/locations', 'Add a place', {
  auth: A,
  body: S.locationCreateSchema,
  status: 201,
  response: ref('Location'),
});
op('patch', '/api/admin/locations/{id}', 'Change or switch off a place', {
  auth: A,
  body: S.locationUpdateSchema,
  response: ref('Location'),
});

const spec = {
  openapi: '3.1.0',
  info: {
    title: 'Rayza Rentals API',
    version: '1.0.0',
    description:
      'Send requests with credentials from the dashboards. Every POST, PATCH and DELETE under /api/auth, /api/me and /api/admin from a browser needs the X-Rayza-Request header. ' +
      'A tenant web server may send X-Server-Auth (TENANT_SERVER_SECRET) and X-Client-IP so limits apply per visitor. Money is whole cents.',
  },
  paths,
  components: {
    schemas,
    parameters: {
      RayzaRequest: {
        name: 'X-Rayza-Request',
        in: 'header',
        required: true,
        schema: { type: 'string', example: '1' },
      },
    },
    securitySchemes: {
      landlordSession: { type: 'apiKey', in: 'cookie', name: 'rayza_sid' },
      adminSession: { type: 'apiKey', in: 'cookie', name: 'rayza_admin_sid' },
    },
  },
};

writeFileSync(new URL('openapi.json', import.meta.url), `${JSON.stringify(spec, null, 2)}\n`);
console.log(`openapi.json: ${Object.keys(paths).length} paths`);
