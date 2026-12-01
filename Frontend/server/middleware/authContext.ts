// server/middleware/authContext.ts
import { Request, Response, NextFunction } from 'express';
import { db, getSupabase } from '../config/supabase';
import { isDbConnected, query } from '../config/db';
import { verifyJwt } from '../utils/jwt';
import { AuthUser, UserRole } from '../types';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveUserFromStore(userId: string): Promise<AuthUser | null> {
  if (isDbConnected() && UUID_REGEX.test(userId)) {
    const res = await query(
      `SELECT u.id, u.email, u.role, u.full_name, u.phone, u.is_active,
              a.cooperative_id
       FROM identity.users u
       LEFT JOIN trust.artisans a ON a.user_id = u.id
       WHERE u.id = $1 AND u.is_active = TRUE
       LIMIT 1`,
      [userId]
    );
    const row = res.rows[0];
    if (row) {
      return {
        id: row.id,
        email: row.email,
        role: row.role as UserRole,
        fullName: row.full_name,
        phoneNumber: row.phone || undefined,
        cooperativeId: row.cooperative_id || (row.role === 'COOPERATIVE' ? row.id : undefined),
      };
    }
  }

  const memUser = db.users.get(userId);
  if (memUser && memUser.isActive) {
    return {
      id: memUser.id,
      email: memUser.email,
      role: memUser.role as UserRole,
      fullName: memUser.fullName,
      phoneNumber: memUser.phoneNumber,
      cooperativeId: db.artisans.get(memUser.id)?.cooperativeId || (memUser.role === 'COOPERATIVE' ? memUser.id : undefined),
    };
  }
  return null;
}

/**
 * Authentication Middleware
 * Validates HS256 JWT, Supabase JWT, or authorized demo token (when DEMO_MODE != 'false'),
 * loads verified user record from PostgreSQL (or in-memory fallback), and attaches `req.user`.
 */
export async function authContext(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next();
    }

    const token = authHeader.split(' ')[1]?.trim();
    if (!token) {
      return next();
    }

    // 1. Verify internal HS256 JWT
    const jwtPayload = verifyJwt(token);
    if (jwtPayload) {
      const resolved = await resolveUserFromStore(jwtPayload.sub);
      if (resolved) {
        req.user = resolved;
        return next();
      }
    }

    // 2. Try Supabase Auth JWT verification if Supabase client is configured
    const supabase = getSupabase();
    if (supabase) {
      const { data: { user: sbUser }, error } = await supabase.auth.getUser(token);
      if (sbUser && !error) {
        const resolved = await resolveUserFromStore(sbUser.id);
        if (resolved) {
          req.user = resolved;
          return next();
        }
      }
    }

    // 3. Demo token evaluation (ONLY enabled when DEMO_MODE != 'false')
    const isDemoMode = process.env.DEMO_MODE !== 'false';
    if (isDemoMode) {
      const demoUserMap: Record<string, string> = {
        'demo-artisan': '33333333-3333-4333-8333-333333333333',
        'demo-coop': '11111111-1111-4111-8111-111111111111',
        'demo-reviewer': '66666666-6666-4666-8666-666666666666',
        'demo-admin': '77777777-7777-4777-8777-777777777777',
        'demo-buyer': '88888888-8888-4888-8888-888888888888',
      };

      // Also support legacy 001_seed_data UUIDs mapped to valid v4 UUIDs
      const legacyMap: Record<string, string> = {
        '11111111-1111-1111-1111-111111111111': '11111111-1111-4111-8111-111111111111',
        '22222222-2222-2222-2222-222222222222': '22222222-2222-4222-8222-222222222222',
        '33333333-3333-3333-3333-333333333333': '33333333-3333-4333-8333-333333333333',
        '44444444-4444-4444-4444-444444444444': '44444444-4444-4444-8444-444444444444',
        '55555555-5555-5555-5555-555555555555': '55555555-5555-4555-8555-555555555555',
        '66666666-6666-6666-6666-666666666666': '66666666-6666-4666-8666-666666666666',
        '77777777-7777-7777-7777-777777777777': '77777777-7777-4777-8777-777777777777',
        '88888888-8888-8888-8888-888888888888': '88888888-8888-4888-8888-888888888888',
      };

      let candidateId = token.startsWith('user-') ? token.replace('user-', '') : (demoUserMap[token] || token);
      if (isDbConnected() && legacyMap[candidateId]) {
        candidateId = legacyMap[candidateId];
      }
      const resolved = await resolveUserFromStore(candidateId);
      if (resolved) {
        req.user = resolved;
      }
    }

    next();
  } catch (err) {
    console.error('Error resolving auth context:', err);
    next();
  }
}
