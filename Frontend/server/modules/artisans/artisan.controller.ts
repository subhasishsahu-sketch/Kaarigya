// server/modules/artisans/artisan.controller.ts
import { Router, Request, Response, NextFunction } from 'express';
import { ArtisanService } from './artisan.service';
import { requireAuth, requireRole } from '../../middleware/rbacGuard';
import { sendSuccess, sendError } from '../../utils/responseEnvelope';
import { ERROR_CODES } from '../../config/constants';

export const artisanRouter = Router();

// GET /api/artisans/cooperatives - List registered Cooperatives/Guilds for registration
artisanRouter.get('/cooperatives', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const list = await ArtisanService.listCooperatives();
    return sendSuccess(res, list);
  } catch (err) {
    next(err);
  }
});

// GET /api/artisans/pending - List pending artisan registration requests (Filtered strictly per Cooperative)
artisanRouter.get('/pending', requireAuth, requireRole(['COOPERATIVE', 'ADMIN']), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pendingRequests = await ArtisanService.listPendingArtisans(
      req.user!,
      req.query.cooperativeId as string | undefined
    );
    return sendSuccess(res, pendingRequests);
  } catch (err) {
    next(err);
  }
});

// GET /api/artisans - List all artisans
artisanRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const list = await ArtisanService.listArtisans();
    return sendSuccess(res, list);
  } catch (err) {
    next(err);
  }
});

// GET /api/artisans/:id - Get artisan profile
artisanRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const artisan = await ArtisanService.getArtisanById(req.params.id);
    if (!artisan) {
      return sendError(res, ERROR_CODES.NOT_FOUND, `Artisan '${req.params.id}' not found.`, 404);
    }
    return sendSuccess(res, artisan);
  } catch (err) {
    next(err);
  }
});

// POST /api/artisans/:id/accept - Cooperative accepts pending artisan, status = VERIFIED, generates Kalakriti Artisan ID
artisanRouter.post('/:id/accept', requireAuth, requireRole(['COOPERATIVE', 'ADMIN']), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await ArtisanService.acceptArtisan(req.params.id, req.user!);
    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

// POST /api/artisans/:id/reject - Cooperative rejects pending artisan, status = REJECTED, no Kalakriti Artisan ID
artisanRouter.post('/:id/reject', requireAuth, requireRole(['COOPERATIVE', 'ADMIN']), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await ArtisanService.rejectArtisan(req.params.id, req.user!, req.body?.reason);
    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/artisans/:id - Update artisan profile
artisanRouter.patch('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await ArtisanService.updateArtisan(req.params.id, req.body, req.user!);
    return sendSuccess(res, updated);
  } catch (err) {
    next(err);
  }
});
