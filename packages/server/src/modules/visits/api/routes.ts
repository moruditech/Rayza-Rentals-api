import type { Request, Response, Router } from 'express';
import multer, { MulterError } from 'multer';
import {
  AppError,
  MAX_VISIT_PHOTO_BYTES,
  objectIdSchema,
  visitAskSchema,
  visitCheckSchema,
  visitDeclineSchema,
  visitFinishSchema,
  visitListSchema,
  visitReportSchema,
  visitScheduleSchema,
  visitStartSchema,
} from '../../../shared/index.js';
import type { VisitService } from '../application/visit-service.js';

function signedIn(req: Request): string {
  if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
  return req.auth.userId;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_VISIT_PHOTO_BYTES, files: 1, fields: 0 },
}).single('photo');

function receive(req: Request, res: Response): Promise<Buffer> {
  const invalid = () =>
    new AppError('VALIDATION_FAILED', { fields: { photo: ['Choose one photo.'] } });
  return new Promise((resolve, reject) => {
    upload(req, res, (error: unknown) => {
      if (error instanceof MulterError) {
        reject(error.code === 'LIMIT_FILE_SIZE' ? new AppError('PAYLOAD_TOO_LARGE') : invalid());
      } else if (error !== undefined && error !== null) {
        reject(error instanceof Error ? error : new Error('Upload failed'));
      } else if (req.file === undefined) {
        reject(invalid());
      } else {
        resolve(req.file.buffer);
      }
    });
  });
}

const param = (req: Request, name: string): string => String(req.params[name] ?? '');
const visitId = (req: Request): string => objectIdSchema.parse(req.params['id']);

export function registerVisitRoutes(
  routers: { landlord: Router; admin: Router },
  service: VisitService,
): void {
  routers.landlord.get('/visits', async (req, res) => {
    res.json(await service.ofLandlord(signedIn(req)));
  });

  routers.landlord.post('/visits', async (req, res) => {
    const { listingIds, note, preferredDay } = visitAskSchema.parse(req.body ?? {});
    const userId = signedIn(req);
    await service.ask(userId, {
      listingIds,
      note: note ?? '',
      preferredDay: preferredDay ?? null,
    });
    res.status(201).json(await service.ofLandlord(userId));
  });

  routers.admin.get('/visits', async (req, res) => {
    const { tab } = visitListSchema.parse(req.query);
    res.json({ items: await service.list(tab) });
  });

  routers.admin.get('/visits/agents', async (_req, res) => {
    res.json({ items: await service.agents() });
  });

  routers.admin.get('/visits/rooms', async (req, res) => {
    res.json(await service.rooms(objectIdSchema.parse(req.query['landlord'])));
  });

  routers.admin.post('/visits', async (req, res) => {
    const { listingId } = visitStartSchema.parse(req.body ?? {});
    res.status(201).json(await service.start(signedIn(req), listingId));
  });

  routers.admin.get('/visits/:id', async (req, res) => {
    res.json(await service.detail(visitId(req)));
  });

  routers.admin.post('/visits/:id/schedule', async (req, res) => {
    const { agentId, day } = visitScheduleSchema.parse(req.body ?? {});
    await service.schedule(signedIn(req), visitId(req), agentId, day);
    res.status(204).end();
  });

  routers.admin.post('/visits/:id/decline', async (req, res) => {
    const { reason } = visitDeclineSchema.parse(req.body ?? {});
    await service.decline(signedIn(req), visitId(req), reason);
    res.status(204).end();
  });

  routers.admin.post('/visits/:id/checks', async (req, res) => {
    const { key, result, note } = visitCheckSchema.parse(req.body ?? {});
    res.json(await service.check(signedIn(req), visitId(req), { key, result, note: note ?? '' }));
  });

  routers.admin.post('/visits/:id/report', async (req, res) => {
    const input = visitReportSchema.parse(req.body ?? {});
    res.json(await service.report(signedIn(req), visitId(req), input));
  });

  routers.admin.post('/visits/:id/photos', async (req, res) => {
    const staffId = signedIn(req);
    const id = visitId(req);
    res.status(201).json(await service.addPhoto(staffId, id, await receive(req, res)));
  });

  routers.admin.get('/visits/:id/photos/:photoId', async (req, res) => {
    const bytes = await service.photo(visitId(req), param(req, 'photoId'));
    res.set({
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      // The admin site is on another address than the API. The session still guards the file.
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    res.send(bytes);
  });

  routers.admin.post('/visits/:id/finish', async (req, res) => {
    const input = visitFinishSchema.parse(req.body ?? {});
    await service.finish(signedIn(req), visitId(req), input);
    res.status(204).end();
  });

  routers.admin.post('/visits/:id/confirm', async (req, res) => {
    await service.confirm(signedIn(req), visitId(req));
    res.status(204).end();
  });
}
