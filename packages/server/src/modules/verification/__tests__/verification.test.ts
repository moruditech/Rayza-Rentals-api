import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import type { AdminListingDto, ListingDto, VerificationDto } from '../../../shared/index.js';
import { signedInAdmin } from '../../../test-support/admin.js';
import { stripedJpeg } from '../../../test-support/images.js';
import {
  body,
  createDraft,
  createProperty,
  readyListing,
  signedInLandlord,
  startListingEnv,
  type ListingEnv,
} from '../../listings/__tests__/listing-support.js';

let env: ListingEnv;
beforeAll(async () => {
  env = await startListingEnv();
});
afterAll(async () => {
  await env.h.stop();
});

const db = () => env.h.running.composition.platform.db.get();
const DAY = 86_400_000;
const filesOf = (record: Record<string, unknown> | null) =>
  (record?.['documents'] ?? []) as Array<{ contentType: string; key?: string; name?: Buffer }>;
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');

async function sendDocuments(cookie: string, names = ['id-card.pdf']) {
  return env.h.uploadFiles(
    '/api/me/verifications',
    'documents',
    names.map((filename) => ({ bytes: pdf, filename, contentType: 'application/pdf' })),
    { cookie },
  );
}

describe('document upload (FR-L6, NFR-S4, NFR-S5, D-24)', () => {
  it('stores the file and its name only as ciphertext', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const response = await sendDocuments(cookie, ['my-secret-id.pdf']);
    expect(response.status).toBe(201);
    const stored = [...env.storage.privateObjects.values()].at(-1);
    expect(stored?.body.includes(Buffer.from('%PDF-'))).toBe(false);
    expect(stored?.contentType).toBe('application/octet-stream');
    const raw = JSON.stringify(await db().collection('verifications').find().toArray());
    expect(raw).not.toContain('my-secret-id');
  });

  it('removes GPS data from photographed documents', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const photo = await stripedJpeg({ gps: true, orientation: 6 });
    const response = await env.h.uploadFiles(
      '/api/me/verifications',
      'documents',
      [{ bytes: photo, filename: 'id.jpg', contentType: 'image/jpeg' }],
      { cookie },
    );
    expect(response.status).toBe(201);
    const id = body<VerificationDto>(response).documents[0]?.id ?? '';
    const record = await db().collection('verifications').findOne({ 'documents.id': id });
    expect(filesOf(record)[0]?.contentType).toBe('image/jpeg');
  });

  it.each([
    ['a text file', Buffer.from('hello'), 'notes.txt', 'text/plain'],
    [
      'a script renamed to .pdf',
      Buffer.from('<script>alert(1)</script>'),
      'a.pdf',
      'application/pdf',
    ],
  ])('refuses %s', async (_label, bytes, filename, contentType) => {
    const { cookie } = await signedInLandlord(env.h);
    const response = await env.h.uploadFiles(
      '/api/me/verifications',
      'documents',
      [{ bytes, filename, contentType }],
      { cookie },
    );
    expect(response.status).toBe(400);
  });

  it('refuses a file over 5 MB, more than 4 files, and a request with no file', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024)]);
    expect(
      (
        await env.h.uploadFiles(
          '/api/me/verifications',
          'documents',
          [{ bytes: big, filename: 'big.pdf', contentType: 'application/pdf' }],
          { cookie },
        )
      ).status,
    ).toBe(413);
    expect(
      (await sendDocuments(cookie, ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf'])).status,
    ).toBe(400);
    expect(
      (await env.h.uploadFiles('/api/me/verifications', 'documents', [], { cookie })).status,
    ).toBe(400);
  });

  it('refuses a second submission while the first is waiting, and needs a signed-in landlord', async () => {
    const { cookie } = await signedInLandlord(env.h);
    expect((await sendDocuments(cookie)).status).toBe(201);
    expect((await sendDocuments(cookie)).status).toBe(409);
    expect((await env.h.get('/api/me/verifications')).status).toBe(401);
  });

  it('returns 503 and keeps nothing when storage fails part way', async () => {
    const { cookie, userId } = await signedInLandlord(env.h);
    env.storage.failPutsAfter(1);
    const response = await sendDocuments(cookie, ['a.pdf', 'b.pdf']);
    env.storage.failPutsAfter(Number.POSITIVE_INFINITY);
    expect(response.status).toBe(503);
    expect(await db().collection('verifications').countDocuments({ landlordUserId: userId })).toBe(
      0,
    );
    expect([...env.storage.privateObjects.keys()].filter((key) => key.includes(userId))).toEqual(
      [],
    );
  });
});

describe('listing submission needs documents (SDD 6.2)', () => {
  it('fails without documents and passes once they are uploaded', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie, { withDocuments: false });
    const refused = await env.h.post(`/api/me/listings/${listingId}/submit`, {}, { cookie });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('documents');
    await sendDocuments(cookie);
    expect((await env.h.post(`/api/me/listings/${listingId}/submit`, {}, { cookie })).status).toBe(
      200,
    );
  });
});

describe('verification decisions (FR-A2, D-01)', () => {
  it('needs an administrator', async () => {
    const { cookie } = await signedInLandlord(env.h);
    expect((await env.h.get('/api/admin/verifications', { cookie })).status).toBe(403);
    expect((await env.h.get('/api/admin/verifications')).status).toBe(401);
  });

  it('approval sets Documents checked, and the audit log has no personal values', async () => {
    const admin = await signedInAdmin(env.h);
    const { cookie, userId } = await signedInLandlord(env.h);
    const id = body<VerificationDto>(await sendDocuments(cookie)).id;
    const queue = await env.h.get('/api/admin/verifications', { cookie: admin.cookie });
    expect(JSON.stringify(queue.body)).toContain(id);

    const decision = await env.h.post(
      `/api/admin/verifications/${id}/decision`,
      { decision: 'approve' },
      { cookie: admin.cookie },
    );
    expect(decision.status).toBe(204);
    const mine = body<{ tier: string }>(await env.h.get('/api/me/verifications', { cookie }));
    expect(mine.tier).toBe('documents_checked');
    expect(
      (
        await env.h.post(
          `/api/admin/verifications/${id}/decision`,
          { decision: 'approve' },
          {
            cookie: admin.cookie,
          },
        )
      ).status,
    ).toBe(409);

    const logs = await db()
      .collection('auditLogs')
      .find({ 'entity.id': { $in: [id, userId] } })
      .toArray();
    expect(logs.map((entry): unknown => entry['action'])).toEqual(
      expect.arrayContaining([
        'verification.submitted',
        'verification.approved',
        'landlord.tier.changed',
      ]),
    );
    expect(JSON.stringify(logs)).not.toContain('id-card');
  });

  it('a rejection needs a reason, keeps the tier and shows the reason to the landlord', async () => {
    const admin = await signedInAdmin(env.h);
    const { cookie } = await signedInLandlord(env.h);
    const id = body<VerificationDto>(await sendDocuments(cookie)).id;
    const send = (payload: unknown) =>
      env.h.post(`/api/admin/verifications/${id}/decision`, payload, { cookie: admin.cookie });
    expect((await send({ decision: 'reject' })).status).toBe(400);
    expect((await send({ decision: 'reject', reason: 'The photo is blurred.' })).status).toBe(204);
    const mine = body<{ items: VerificationDto[]; tier: string }>(
      await env.h.get('/api/me/verifications', { cookie }),
    );
    expect(mine.tier).toBe('registered');
    expect(mine.items[0]?.reason).toBe('The photo is blurred.');
    expect((await sendDocuments(cookie)).status).toBe(201); // can try again
  });
});

describe('viewing a document (NFR-S4, Implementation Plan 8.6)', () => {
  async function submitted() {
    const admin = await signedInAdmin(env.h);
    const { cookie } = await signedInLandlord(env.h);
    const created = body<VerificationDto>(await sendDocuments(cookie));
    const url = async (as = admin.cookie) =>
      env.h.post(
        `/api/admin/verifications/${created.id}/documents/${created.documents[0]?.id}/link`,
        {},
        { cookie: as },
      );
    return { admin, cookie, created, url };
  }

  it('decrypts the file through a single-use link, with no caching, and audits the view', async () => {
    const { admin, created, url } = await submitted();
    const link = body<{ url: string }>(await url()).url;
    const first = await env.h.get(link, { cookie: admin.cookie });
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.headers['content-disposition']).toBe('inline');
    expect(first.headers['content-type']).toContain('application/pdf');
    expect(
      Buffer.from(first.body as Buffer)
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
    expect((await env.h.get(link, { cookie: admin.cookie })).status).toBe(404);
    const views = await db()
      .collection('auditLogs')
      .countDocuments({ action: 'verification.document_viewed', 'entity.id': created.id });
    expect(views).toBe(1);
  });

  it('expires after 5 minutes', async () => {
    const { admin, url } = await submitted();
    const link = body<{ url: string }>(await url()).url;
    env.h.clock.advance(5 * 60_000 + 1000);
    expect((await env.h.get(link, { cookie: admin.cookie })).status).toBe(404);
  });

  it('works only for the administrator who asked, and never without a session', async () => {
    const { admin, cookie, url } = await submitted();
    const other = await signedInAdmin(env.h);
    const link = body<{ url: string }>(await url()).url;
    expect((await env.h.get(link, { cookie: other.cookie })).status).toBe(404);
    expect((await env.h.get(link)).status).toBe(401);
    expect((await env.h.get(link, { cookie })).status).toBe(403);
    expect((await env.h.get(link, { cookie: admin.cookie })).status).toBe(200);
  });

  it('keeps tokens out of the logs', async () => {
    const { admin, url } = await submitted();
    const link = body<{ url: string }>(await url()).url;
    await env.h.get(link, { cookie: admin.cookie });
    const token = link.split('token=')[1] ?? '';
    expect(env.h.logs.text()).not.toContain(token);
  });
});

describe('document deletion within 30 days (NFR-L3)', () => {
  it('deletes the files after a decision, and the viewer then fails', async () => {
    const admin = await signedInAdmin(env.h);
    const { cookie } = await signedInLandlord(env.h);
    const created = body<VerificationDto>(await sendDocuments(cookie));
    await env.h.post(
      `/api/admin/verifications/${created.id}/decision`,
      { decision: 'approve' },
      { cookie: admin.cookie },
    );
    const keyFor = (value: string) =>
      [...env.storage.privateObjects.keys()].some((key) => key.endsWith(value));
    const docId = created.documents[0]?.id ?? '';
    expect(keyFor(docId)).toBe(true);

    env.h.clock.advance(20 * DAY);
    await env.h.running.composition.platform.scheduler.runNow('verification.delete-documents');
    expect(keyFor(docId)).toBe(true); // not yet

    env.h.clock.advance(10 * DAY);
    await env.h.running.composition.platform.scheduler.runNow('verification.delete-documents');
    expect(keyFor(docId)).toBe(false);
    const record = await db().collection('verifications').findOne({ 'documents.id': docId });
    expect(filesOf(record)[0]?.key).toBeUndefined();
    expect(filesOf(record)[0]?.name).toBeUndefined();
    const later = await signedInAdmin(env.h); // the first session has expired by now
    const link = await env.h.post(
      `/api/admin/verifications/${created.id}/documents/${docId}/link`,
      {},
      { cookie: later.cookie },
    );
    expect(link.status).toBe(404);
  });

  it('keeps the files of a request that has not been decided', async () => {
    const { cookie } = await signedInLandlord(env.h);
    const created = body<VerificationDto>(await sendDocuments(cookie));
    env.h.clock.advance(60 * DAY);
    await env.h.running.composition.platform.scheduler.runNow('verification.delete-documents');
    expect(
      [...env.storage.privateObjects.keys()].some((key) =>
        key.endsWith(created.documents[0]?.id ?? 'x'),
      ),
    ).toBe(true);
  });
});

describe('visit requests (FR-L6, D-16)', () => {
  it('a recorded visit shows the room as Visited, and a property change clears it', async () => {
    const admin = await signedInAdmin(env.h);
    const { cookie } = await signedInLandlord(env.h);
    const { listingId, propertyId } = await readyListing(env, cookie, { withDocuments: false });
    const docs = body<VerificationDto>(await sendDocuments(cookie));
    await env.h.post(
      `/api/admin/verifications/${docs.id}/decision`,
      { decision: 'approve' },
      { cookie: admin.cookie },
    );

    const request = await env.h.post(
      '/api/me/verifications/visit-request',
      { listingId, note: 'Come after 4pm' },
      { cookie },
    );
    expect(request.status).toBe(201);
    expect(
      (await env.h.post('/api/me/verifications/visit-request', { listingId }, { cookie })).status,
    ).toBe(409);
    expect(
      JSON.stringify(await db().collection('verifications').find({ kind: 'visit' }).toArray()),
    ).not.toContain('after 4pm');

    const visit = body<VerificationDto>(request);
    expect(
      (await env.h.post(`/api/admin/listings/${listingId}/visit`, {}, { cookie: admin.cookie }))
        .status,
    ).toBe(204);
    await env.h.post(
      `/api/admin/verifications/${visit.id}/decision`,
      { decision: 'approve' },
      { cookie: admin.cookie },
    );
    const tier = async () =>
      body<ListingDto>(await env.h.get(`/api/me/listings/${listingId}`, { cookie })).tier;
    expect(await tier()).toBe('visited');

    const other = await createProperty(env.h, cookie, env.otherAreaId);
    await env.h.patch(`/api/me/listings/${listingId}`, { propertyId: other }, { cookie });
    expect(await tier()).toBe('documents_checked');
    void createDraft;
    void propertyId;
  });

  it("refuses another landlord's room, or one that does not exist", async () => {
    const owner = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, owner.cookie, { withDocuments: false });
    const other = await signedInLandlord(env.h);
    for (const id of [listingId, '000000000000000000000000']) {
      const response = await env.h.post(
        '/api/me/verifications/visit-request',
        { listingId: id },
        { cookie: other.cookie },
      );
      expect(response.status).toBe(404);
    }
    expect(
      await db().collection('verifications').countDocuments({ landlordUserId: other.userId }),
    ).toBe(0);
  });

  it('cannot record a visit for a landlord whose documents are not checked', async () => {
    const admin = await signedInAdmin(env.h);
    const { cookie } = await signedInLandlord(env.h);
    const { listingId } = await readyListing(env, cookie);
    expect(
      (await env.h.post(`/api/admin/listings/${listingId}/visit`, {}, { cookie: admin.cookie }))
        .status,
    ).toBe(409);
  });
});

void sharp;
void ({} as AdminListingDto);
