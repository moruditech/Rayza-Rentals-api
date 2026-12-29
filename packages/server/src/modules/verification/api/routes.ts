import type { Request, Response, Router } from 'express';
import multer, { MulterError } from 'multer';
import {
  AppError,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENTS,
  objectIdSchema,
  verificationDecisionSchema,
  visitRequestSchema,
} from '../../../shared/index.js';
import type { VerificationService } from '../application/verification-service.js';

function signedIn(req: Request): string {
  if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
  return req.auth.userId;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_BYTES, files: MAX_DOCUMENTS, fields: 0 },
}).array('documents', MAX_DOCUMENTS);

function receive(req: Request, res: Response): Promise<Array<{ name: string; bytes: Buffer }>> {
  const invalid = (message: string) =>
    new AppError('VALIDATION_FAILED', { fields: { documents: [message] } });
  return new Promise((resolve, reject) => {
    upload(req, res, (error: unknown) => {
      if (error instanceof MulterError) {
        reject(
          error.code === 'LIMIT_FILE_SIZE'
            ? new AppError('PAYLOAD_TOO_LARGE')
            : invalid(`Send up to ${MAX_DOCUMENTS} files.`),
        );
      } else if (error !== undefined && error !== null) {
        reject(error instanceof Error ? error : new Error('Upload failed'));
      } else {
        const files = Array.isArray(req.files) ? req.files : [];
        if (files.length === 0) reject(invalid('Choose at least one file.'));
        else resolve(files.map((file) => ({ name: file.originalname, bytes: file.buffer })));
      }
    });
  });
}

export function registerVerificationRoutes(
  routers: { landlord: Router; admin: Router },
  service: VerificationService,
): void {
  routers.landlord.get('/verifications', async (req, res) => {
    res.json(await service.listOwn(signedIn(req)));
  });

  routers.landlord.post('/verifications', async (req, res) => {
    const userId = signedIn(req);
    res.status(201).json(await service.upload(userId, await receive(req, res)));
  });

  routers.landlord.post('/verifications/visit-request', async (req, res) => {
    const { listingId, note, preferredDay } = visitRequestSchema.parse(req.body ?? {});
    res
      .status(201)
      .json(await service.requestVisit(signedIn(req), listingId, note ?? '', preferredDay));
  });

  /** Field agents arrange visits. Identity documents are not for them. */
  const visitsOnly = (req: Request): boolean => req.auth?.staffRole === 'field_agent';

  routers.admin.get('/verifications', async (req, res) => {
    const { landlord } = req.query;
    const items = await service.queue(
      typeof landlord === 'string'
        ? { landlordUserId: objectIdSchema.parse(landlord) }
        : { status: 'submitted' },
    );
    res.json({ items: visitsOnly(req) ? items.filter((item) => item.kind === 'visit') : items });
  });

  const param = (req: Request, name: string): string => String(req.params[name] ?? '');

  routers.admin.post('/verifications/:id/decision', async (req, res) => {
    const { decision, reason } = verificationDecisionSchema.parse(req.body ?? {});
    const id = param(req, 'id');
    if (visitsOnly(req)) {
      const waiting = await service.queue({ status: 'submitted' });
      if (!waiting.some((item) => item.id === id && item.kind === 'visit')) {
        throw new AppError('FORBIDDEN', { message: 'Your role does not allow this.' });
      }
    }
    await service.decide(signedIn(req), id, decision, reason);
    res.status(204).end();
  });

  routers.admin.post('/verifications/:id/documents/:docId/link', async (req, res) => {
    const url = await service.createLink(signedIn(req), param(req, 'id'), param(req, 'docId'));
    res.status(201).json({ url });
  });

  routers.admin.get('/verifications/:id/documents/:docId', async (req, res) => {
    const token = typeof req.query['token'] === 'string' ? req.query['token'] : '';
    const file = await service.openDocument(
      signedIn(req),
      param(req, 'id'),
      param(req, 'docId'),
      token,
    );
    res.set({
      'Content-Type': file.contentType,
      'Content-Disposition': 'inline',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      // The page is only the file: let the browser's own viewer show it, and nothing else.
      'Content-Security-Policy':
        "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'none'",
    });
    res.send(file.bytes);
  });
}
