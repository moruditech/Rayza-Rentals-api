import type { Request, Response, Router } from 'express';
import multer, { MulterError } from 'multer';
import {
  AppError,
  listingCreateSchema,
  comingSoonSchema,
  listingUpdateSchema,
  objectIdSchema,
  photoOrderSchema,
  propertyCreateSchema,
  propertyUpdateSchema,
} from '../../../shared/index.js';
import { MAX_UPLOAD_BYTES } from '../../media/index.js';
import type { ListingsService, LandlordListingAction } from '../application/listings-service.js';
import type { PropertiesService } from '../application/properties-service.js';

/** The signed-in landlord. The guard has already checked this, so it is a safety net only. */
function userId(req: Request): string {
  if (req.auth?.role !== 'landlord') throw new AppError('UNAUTHENTICATED');
  return req.auth.userId;
}

const param = (req: Request, name: string): string => objectIdSchema.parse(req.params[name]);

const uploadOne = multer({
  storage: multer.memoryStorage(),
  // One file, no other form fields. The type is judged by content later, not by what the browser says (NFR-S5).
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0, parts: 1 },
}).single('photo');

/** Reads one uploaded photo from a multipart request. */
function receivePhoto(req: Request, res: Response): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    uploadOne(req, res, (error: unknown) => {
      if (error instanceof MulterError) {
        reject(
          error.code === 'LIMIT_FILE_SIZE'
            ? new AppError('PAYLOAD_TOO_LARGE')
            : new AppError('VALIDATION_FAILED', {
                fields: { photo: ['Send one photo at a time.'] },
              }),
        );
      } else if (error !== undefined && error !== null) {
        reject(error instanceof Error ? error : new Error('Upload failed'));
      } else if (req.file === undefined) {
        reject(
          new AppError('VALIDATION_FAILED', { fields: { photo: ['Choose a photo to upload.'] } }),
        );
      } else {
        resolve(req.file.buffer);
      }
    });
  });
}

const ACTION_PATHS: Record<string, LandlordListingAction> = {
  pause: 'pause',
  resume: 'resume',
  rented: 'markRented',
  renew: 'renew',
  relist: 'relist',
};

/** /api/me/properties and /api/me/listings (FR-L2 to FR-L5, FR-L8). Mounted behind the landlord guard. */
export function registerLandlordRoutes(
  router: Router,
  services: { properties: PropertiesService; listings: ListingsService },
): void {
  const { properties, listings } = services;

  // ---- Properties ----
  router.get('/properties', async (req, res) => {
    res.json({ items: await properties.list(userId(req)) });
  });

  router.post('/properties', async (req, res) => {
    const input = propertyCreateSchema.parse(req.body ?? {});
    res.status(201).json(await properties.create(userId(req), input));
  });

  router.get('/properties/:id', async (req, res) => {
    res.json(await properties.get(userId(req), param(req, 'id')));
  });

  router.patch('/properties/:id', async (req, res) => {
    const update = propertyUpdateSchema.parse(req.body ?? {});
    const { property, returnedToReview } = await properties.update(
      userId(req),
      param(req, 'id'),
      update,
    );
    res.json({ property, listingsReturnedToReview: returnedToReview });
  });

  // ---- Listings ----
  router.get('/listings', async (req, res) => {
    res.json({ items: await listings.list(userId(req)) });
  });

  router.post('/listings', async (req, res) => {
    const { propertyId } = listingCreateSchema.parse(req.body ?? {});
    res.status(201).json(await listings.create(userId(req), propertyId));
  });

  router.get('/listings/:id', async (req, res) => {
    res.json(await listings.get(userId(req), param(req, 'id')));
  });

  router.patch('/listings/:id', async (req, res) => {
    const patch = listingUpdateSchema.parse(req.body ?? {});
    res.json(await listings.update(userId(req), param(req, 'id'), patch));
  });

  router.delete('/listings/:id', async (req, res) => {
    await listings.remove(userId(req), param(req, 'id'));
    res.status(204).end();
  });

  router.post('/listings/:id/copy', async (req, res) => {
    res.status(201).json(await listings.copy(userId(req), param(req, 'id')));
  });

  // ---- Photos ----
  router.post('/listings/:id/photos', async (req, res) => {
    const id = param(req, 'id');
    const owner = userId(req);
    const bytes = await receivePhoto(req, res);
    res.status(201).json(await listings.addPhoto(owner, id, bytes));
  });

  router.patch('/listings/:id/photos', async (req, res) => {
    const { photoIds } = photoOrderSchema.parse(req.body ?? {});
    res.json(await listings.reorderPhotos(userId(req), param(req, 'id'), photoIds));
  });

  router.delete('/listings/:id/photos/:photoId', async (req, res) => {
    const photoId = String(req.params['photoId'] ?? '');
    res.json(await listings.removePhoto(userId(req), param(req, 'id'), photoId));
  });

  // ---- Status actions ----
  router.post('/listings/:id/submit', async (req, res) => {
    res.json(await listings.submit(userId(req), param(req, 'id')));
  });

  router.post('/listings/:id/coming-soon', async (req, res) => {
    const { freeFrom } = comingSoonSchema.parse(req.body ?? {});
    res.json(await listings.comingSoon(userId(req), param(req, 'id'), freeFrom));
  });

  for (const [path, action] of Object.entries(ACTION_PATHS)) {
    router.post(`/listings/:id/${path}`, async (req, res) => {
      res.json(await listings.act(userId(req), param(req, 'id'), action));
    });
  }
}
