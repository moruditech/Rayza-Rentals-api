import { ObjectId } from 'mongodb';
import { signedInAdmin } from '../../../test-support/admin.js';
import sharp from 'sharp';
import { memoryStorage, type MemoryStorage } from '../../../test-support/memory-storage.js';
import { stripedJpeg } from '../../../test-support/images.js';
import {
  newLandlord,
  registerVerified,
  signIn,
  startHarness,
  type Harness,
} from '../../../test-support/app-harness.js';

export interface ListingEnv {
  h: Harness;
  storage: MemoryStorage;
  areaId: string;
  otherAreaId: string;
}

/** A full app with in-memory photo storage and a Witbank area to list rooms in. */
export async function startListingEnv(): Promise<ListingEnv> {
  const storage = memoryStorage();
  const h = await startHarness({ storage });
  const locations = h.running.composition.apis?.locations;
  if (locations === undefined) throw new Error('locations API missing');
  const province = await locations.ensure({ type: 'province', name: 'Mpumalanga', parentId: null });
  const town = await locations.ensure({ type: 'town', name: 'Witbank', parentId: province.id });
  const area = await locations.ensure({
    type: 'area',
    name: 'Klarinet',
    parentId: town.id,
    centroid: { lat: -25.88, lng: 29.18 },
  });
  const other = await locations.ensure({ type: 'area', name: 'Reyno Ridge', parentId: town.id });
  return { h, storage, areaId: area.id, otherAreaId: other.id };
}

export interface SignedIn {
  userId: string;
  cookie: string;
}

export async function signedInLandlord(h: Harness, overrides = {}): Promise<SignedIn> {
  const landlord = await registerVerified(h, newLandlord(overrides));
  const { cookie } = await signIn(h, landlord);
  const me = (await h.get('/api/me', { cookie })).body as { id: string };
  return { userId: me.id, cookie };
}

export const body = <T>(response: { body: unknown }): T => response.body as T;

export const completeFields = (propertyId: string) => ({
  propertyId,
  roomType: 'single_room',
  rentCents: 90_000,
  depositCents: 90_000,
  inclusions: ['water', 'wifi'],
  sharing: 'private_room',
  occupants: 1,
  rules: ['No smoking inside.'],
  description: 'A clean room near the taxi rank.',
  terms: { monthToMonth: true, noPayslipRequired: true },
  availableFrom: '2027-01-01',
});

export async function createProperty(
  h: Harness,
  cookie: string,
  areaId: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const response = await h.post(
    '/api/me/properties',
    { areaId, exactAddress: '12 Main Street, Klarinet', ...extra },
    { cookie },
  );
  if (response.status !== 201)
    throw new Error(`Property failed: ${response.status} ${JSON.stringify(response.body)}`);
  return body<{ id: string }>(response).id;
}

export async function createDraft(h: Harness, cookie: string, propertyId: string): Promise<string> {
  const response = await h.post('/api/me/listings', { propertyId }, { cookie });
  if (response.status !== 201)
    throw new Error(`Listing failed: ${response.status} ${JSON.stringify(response.body)}`);
  return body<{ id: string }>(response).id;
}

export async function addPhotos(
  h: Harness,
  cookie: string,
  listingId: string,
  count: number,
): Promise<void> {
  for (let seed = 0; seed < count; seed += 1) {
    const response = await h.upload(
      `/api/me/listings/${listingId}/photos`,
      await stripedJpeg({ seed: seed + 10, width: 640, height: 480 }),
      { cookie },
    );
    if (response.status !== 201)
      throw new Error(`Photo failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
}

/** Records submitted documents without uploading files, for tests of other rules. */
export async function markDocumentsSubmitted(h: Harness, cookie: string): Promise<void> {
  const me = (await h.get('/api/me', { cookie })).body as { id: string };
  await h.running.composition.platform.db.get().collection('verifications').insertOne({
    landlordUserId: me.id,
    kind: 'documents',
    status: 'submitted',
    documents: [],
    links: [],
    createdAt: new Date(),
  });
}

/** A listing ready to submit: property, complete details and three photos. */
export async function readyListing(
  env: ListingEnv,
  cookie: string,
  options: { withDocuments?: boolean } = {},
): Promise<{ listingId: string; propertyId: string }> {
  if (options.withDocuments !== false) await markDocumentsSubmitted(env.h, cookie);
  const propertyId = await createProperty(env.h, cookie, env.areaId);
  const listingId = await createDraft(env.h, cookie, propertyId);
  const saved = await env.h.patch(`/api/me/listings/${listingId}`, completeFields(propertyId), {
    cookie,
  });
  if (saved.status !== 200) throw new Error(`Details failed: ${saved.status}`);
  await addPhotos(env.h, cookie, listingId, 3);
  return { listingId, propertyId };
}

/** Stands in for the administrator's approval until Phase 7 builds it. */
export async function approveDirectly(
  h: Harness,
  listingId: string,
  expiresInDays = 14,
): Promise<void> {
  const db = h.running.composition.platform.db.get();
  await db.collection('listings').updateOne(
    { _id: new ObjectId(listingId) },
    {
      $set: {
        status: 'active',
        publishedAt: h.clock.now(),
        expiresAt: new Date(h.clock.now().getTime() + expiresInDays * 86_400_000),
      },
    },
  );
}

export async function setStatusDirectly(
  h: Harness,
  listingId: string,
  status: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const db = h.running.composition.platform.db.get();
  await db
    .collection('listings')
    .updateOne({ _id: new ObjectId(listingId) }, { $set: { status, ...extra } });
}

export async function listingDoc(h: Harness, listingId: string) {
  return h.running.composition.platform.db
    .get()
    .collection('listings')
    .findOne({ _id: new ObjectId(listingId) });
}

export const imageMeta = (buffer: Buffer) => sharp(buffer).metadata();

export interface PublishedRoom {
  slug: string;
  listingId: string;
  landlord: SignedIn;
}

const publishAdmins = new WeakMap<Harness, { cookie: string; userId: string; at: number }>();

/**
 * A room that is live in public, made the real way: a landlord with checked documents submits it and an
 * administrator approves it. `fields` replaces any of the default room details.
 */
export async function publishRoom(
  env: ListingEnv,
  options: { fields?: Record<string, unknown>; areaId?: string; landlord?: SignedIn } = {},
): Promise<PublishedRoom> {
  const { h } = env;
  // A tests may move the clock a long way, which ends the administrator's session: sign in again then.
  const cached = publishAdmins.get(h);
  const admin =
    cached !== undefined &&
    h.clock.now().getTime() - cached.at < 3_600_000 &&
    h.clock.now().getTime() >= cached.at
      ? cached
      : { ...(await signedInAdmin(h)), at: h.clock.now().getTime() };
  publishAdmins.set(h, admin);
  const landlord = options.landlord ?? (await signedInLandlord(h));
  await markDocumentsSubmitted(h, landlord.cookie);
  await h.running.composition.apis?.landlords.setTier({
    userId: landlord.userId,
    tier: 'documents_checked',
    adminId: admin.userId,
  });
  const propertyId = await createProperty(h, landlord.cookie, options.areaId ?? env.areaId);
  const listingId = await createDraft(h, landlord.cookie, propertyId);
  const saved = await h.patch(
    `/api/me/listings/${listingId}`,
    { ...completeFields(propertyId), ...options.fields },
    { cookie: landlord.cookie },
  );
  if (saved.status !== 200) throw new Error(`Details failed: ${saved.status}`);
  await addPhotos(h, landlord.cookie, listingId, 3);
  const submit = await h.post(
    `/api/me/listings/${listingId}/submit`,
    {},
    { cookie: landlord.cookie },
  );
  if (submit.status !== 200) throw new Error(`Submit failed: ${submit.status}`);
  const doc = await listingDoc(h, listingId);
  const approve = await h.post(
    `/api/admin/listings/${listingId}/decision`,
    { decision: 'approve', seenUpdatedAt: (doc?.['updatedAt'] as Date).toISOString() },
    { cookie: admin.cookie },
  );
  if (approve.status !== 204) throw new Error(`Approve failed: ${approve.status}`);
  return { slug: doc?.['slug'] as string, listingId, landlord };
}
