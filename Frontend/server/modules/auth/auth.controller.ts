// server/modules/auth/auth.controller.ts
import { Router, Request, Response, NextFunction } from 'express';
import { AuthService } from './auth.service';
import { sendSuccess, sendError } from '../../utils/responseEnvelope';
import { ERROR_CODES } from '../../config/constants';
import { UserRole } from '../../types';
import { isDbConnected, query } from '../../config/db';
import { sha256 } from '../../utils/cryptoHash';

export const authRouter = Router();

// GET /api/auth/me - Return currently authenticated user profile
authRouter.get('/me', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      return sendError(res, ERROR_CODES.UNAUTHORIZED, 'Not authenticated', 401);
    }
    const bundle = await AuthService.getProfileBundle(req.user.id);
    if (!bundle) {
      return sendError(res, ERROR_CODES.UNAUTHORIZED, 'User record not found', 401);
    }
    return sendSuccess(res, bundle);
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/login - Authenticate via email/phone + password (or demo mode)
authRouter.post('/login', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { identifier, email, phoneNumber, password } = req.body;
    const loginId = identifier || email || phoneNumber;
    const result = await AuthService.login(
      loginId,
      password,
      req.headers['user-agent'],
      req.ip
    );
    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/logout - Revoke active JWT session
authRouter.post('/logout', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1]?.trim() : undefined;
    if (token && isDbConnected()) {
      await query(
        `UPDATE identity.sessions SET revoked_at = NOW() WHERE refresh_token_hash = $1`,
        [sha256(token)]
      ).catch(() => {});
    }
    return sendSuccess(res, { loggedOut: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/switch-role - Role switching in DEMO_MODE
authRouter.post('/switch-role', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { role } = req.body;
    const validRoles: UserRole[] = ['ARTISAN', 'BUYER', 'COOPERATIVE', 'REVIEWER', 'ADMIN'];
    if (!validRoles.includes(role)) {
      return sendError(res, ERROR_CODES.VALIDATION_ERROR, `Invalid role. Allowed: ${validRoles.join(', ')}`, 400);
    }
    const result = await AuthService.switchRole(role);
    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/demo-users - List available demo users
authRouter.get('/demo-users', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const users = await AuthService.listDemoUsers();
    return sendSuccess(res, users);
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/register-artisan - Register a new Artisan and submit verification request
authRouter.post('/register-artisan', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      fullName,
      email,
      phoneNumber,
      craftSpecialties,
      experienceYears,
      regionState,
      district,
      clusterName,
      cooperativeId,
      preferredLang,
      bio,
      password,
    } = req.body;

    if (!fullName || !email || !phoneNumber || !craftSpecialties || !regionState || !district || !cooperativeId) {
      return sendError(
        res,
        ERROR_CODES.VALIDATION_ERROR,
        'Missing required registration fields: fullName, email, phoneNumber, craftSpecialties, regionState, district, cooperativeId',
        400
      );
    }

    const result = await AuthService.registerArtisan({
      fullName,
      email,
      phoneNumber,
      craftSpecialties,
      experienceYears,
      regionState,
      district,
      clusterName,
      cooperativeId,
      preferredLang,
      bio,
      password,
    });
    return sendSuccess(res, result, 201);
  } catch (err) {
    next(err);
  }
});
