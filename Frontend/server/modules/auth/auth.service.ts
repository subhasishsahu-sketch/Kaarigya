// server/modules/auth/auth.service.ts
import crypto from 'crypto';
import { db } from '../../config/supabase';
import { isDbConnected, query, withTransaction } from '../../config/db';
import { hashPassword, signJwt, verifyPassword } from '../../utils/jwt';
import { sha256 } from '../../utils/cryptoHash';
import { AppError } from '../../middleware/errorHandler';
import { ERROR_CODES } from '../../config/constants';
import { Artisan, Cooperative, UserRole } from '../../types';

function mapArtisanRow(row: any): Artisan {
  return {
    id: row.id,
    cooperativeId: row.cooperative_id || undefined,
    cooperativeName: row.cooperative_name || undefined,
    fullName: row.full_name,
    craftSpecialties: Array.isArray(row.craft_specialties) && row.craft_specialties.length > 0
      ? row.craft_specialties
      : [row.craft_specialty].filter(Boolean),
    experienceYears: Number(row.experience_years || 1),
    regionState: row.state,
    district: row.district,
    clusterName: row.craft_village || undefined,
    preferredLang: row.preferred_lang || 'en',
    bio: row.bio || undefined,
    avatarUrl: row.avatar_url || undefined,
    giAuthorizedNo: row.gi_authorized_no || undefined,
    verificationStatus: row.verification_status,
    kalakritiArtisanId: row.kalakriti_artisan_id || undefined,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
  };
}

function mapCoopRow(row: any): Cooperative {
  return {
    id: row.id,
    name: row.name,
    registrationNo: row.registration_number,
    regionState: row.state,
    district: row.district,
    headArtisanName: row.head_artisan_name || undefined,
    verificationStatus: row.verification_status,
    establishedYear: row.established_year || undefined,
    memberCount: Number(row.member_count || 1),
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
  };
}

export class AuthService {
  public static async getProfileBundle(userId: string) {
    if (isDbConnected()) {
      const userRes = await query(
        `SELECT id, email, phone, full_name, role, is_active, created_at
         FROM identity.users WHERE id = $1 LIMIT 1`,
        [userId]
      );
      const u = userRes.rows[0];
      if (!u) return null;

      const artRes = await query(
        `SELECT a.*, c.name AS cooperative_name
         FROM trust.artisans a
         LEFT JOIN trust.cooperative_guilds c ON c.id = a.cooperative_id
         WHERE a.user_id = $1 OR a.id = $1
         LIMIT 1`,
        [userId]
      );
      const coopRes = await query(
        `SELECT * FROM trust.cooperative_guilds WHERE id = $1 LIMIT 1`,
        [userId]
      );

      return {
        user: {
          id: u.id,
          email: u.email,
          role: u.role as UserRole,
          fullName: u.full_name,
          phoneNumber: u.phone || undefined,
          cooperativeId: artRes.rows[0]?.cooperative_id || (u.role === 'COOPERATIVE' ? u.id : undefined),
        },
        artisanProfile: artRes.rows[0] ? mapArtisanRow(artRes.rows[0]) : undefined,
        cooperativeProfile: coopRes.rows[0] ? mapCoopRow(coopRes.rows[0]) : undefined,
      };
    }

    const memUser = db.users.get(userId);
    if (!memUser) return null;
    return {
      user: {
        id: memUser.id,
        email: memUser.email,
        role: memUser.role as UserRole,
        fullName: memUser.fullName,
        phoneNumber: memUser.phoneNumber,
        cooperativeId: db.artisans.get(memUser.id)?.cooperativeId || (memUser.role === 'COOPERATIVE' ? memUser.id : undefined),
      },
      artisanProfile: db.artisans.get(userId),
      cooperativeProfile: db.cooperatives.get(userId),
    };
  }

  public static async login(identifier: string, password?: string, userAgent?: string, ipAddress?: string) {
    const clean = (identifier || '').trim();
    if (!clean) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Email or phone number is required.', 400);
    }
    const isDemoMode = process.env.DEMO_MODE !== 'false';

    if (isDbConnected()) {
      const res = await query(
        `SELECT id, email, phone, password_hash, full_name, role, is_active
         FROM identity.users
         WHERE LOWER(email) = LOWER($1) OR phone = $1
         LIMIT 1`,
        [clean]
      );
      const u = res.rows[0];
      if (!u || !u.is_active) {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Invalid credentials or user not found.', 401);
      }

      if (password && password.trim().length > 0) {
        if (!verifyPassword(password, u.password_hash)) {
          throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Incorrect password.', 401);
        }
      } else if (!isDemoMode) {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Password is required.', 401);
      }

      const bundle = await this.getProfileBundle(u.id);
      const token = signJwt({
        sub: u.id,
        email: u.email,
        role: u.role,
        fullName: u.full_name,
        cooperativeId: bundle?.user.cooperativeId,
      });

      const expiresAt = new Date(Date.now() + 7 * 86400 * 1000).toISOString();
      await query(
        `INSERT INTO identity.sessions (user_id, refresh_token_hash, user_agent, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [u.id, sha256(token), userAgent || null, expiresAt]
      ).catch(() => {});

      await query(`UPDATE identity.users SET last_login_at = NOW() WHERE id = $1`, [u.id]).catch(() => {});

      return { token, ...bundle };
    }

    // In-memory fallback
    const memUser = Array.from(db.users.values()).find(
      (u) => u.email.toLowerCase() === clean.toLowerCase() || u.phoneNumber === clean
    );
    if (!memUser || !memUser.isActive) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Invalid credentials or user not found.', 401);
    }
    if (password && password.trim().length > 0 && memUser.passwordHash) {
      if (!verifyPassword(password, memUser.passwordHash)) {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Incorrect password.', 401);
      }
    } else if (!isDemoMode) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Password is required.', 401);
    }

    const bundle = await this.getProfileBundle(memUser.id);
    const token = signJwt({
      sub: memUser.id,
      email: memUser.email,
      role: memUser.role,
      fullName: memUser.fullName,
      cooperativeId: bundle?.user.cooperativeId,
    });
    return { token, ...bundle };
  }

  public static async switchRole(role: UserRole) {
    if (process.env.DEMO_MODE === 'false') {
      throw new AppError(ERROR_CODES.FORBIDDEN, 'Role switching is disabled outside DEMO_MODE.', 403);
    }

    if (isDbConnected()) {
      const res = await query(
        `SELECT id, email, role, full_name FROM identity.users
         WHERE role = $1 AND is_active = TRUE
           AND email NOT LIKE '%@system.kaarigya.in'
         ORDER BY created_at ASC LIMIT 1`,
        [role]
      );
      const u = res.rows[0];
      if (!u) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `No demo user found for role '${role}'`, 404);
      }
      const bundle = await this.getProfileBundle(u.id);
      const token = signJwt({
        sub: u.id,
        email: u.email,
        role: u.role,
        fullName: u.full_name,
        cooperativeId: bundle?.user.cooperativeId,
      });
      return { token, ...bundle };
    }

    const user = Array.from(db.users.values()).find((u) => u.role === role);
    if (!user) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `No demo user found for role '${role}'`, 404);
    }
    const bundle = await this.getProfileBundle(user.id);
    const token = signJwt({
      sub: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      cooperativeId: bundle?.user.cooperativeId,
    });
    return { token, ...bundle };
  }

  public static async listDemoUsers() {
    if (isDbConnected()) {
      const res = await query(
        `SELECT id, email, role, full_name FROM identity.users
         WHERE is_active = TRUE AND email NOT LIKE '%@system.kaarigya.in'
         ORDER BY created_at ASC`
      );
      return res.rows.map((u) => ({
        id: u.id,
        email: u.email,
        role: u.role,
        fullName: u.full_name,
        token: signJwt({ sub: u.id, email: u.email, role: u.role, fullName: u.full_name }),
      }));
    }

    return Array.from(db.users.values()).map((u) => ({
      id: u.id,
      email: u.email,
      role: u.role,
      fullName: u.fullName,
      token: signJwt({ sub: u.id, email: u.email, role: u.role, fullName: u.fullName }),
    }));
  }

  public static async registerArtisan(input: {
    fullName: string;
    email: string;
    phoneNumber: string;
    craftSpecialties: string[] | string;
    experienceYears?: number;
    regionState: string;
    district: string;
    clusterName?: string;
    cooperativeId: string;
    preferredLang?: string;
    bio?: string;
    password?: string;
  }) {
    const normEmail = input.email.trim().toLowerCase();
    const normPhone = input.phoneNumber.trim();
    const specialties = Array.isArray(input.craftSpecialties)
      ? input.craftSpecialties
      : [input.craftSpecialties];
    const primarySpecialty = specialties[0] || 'Traditional Craft';
    const expYears = Number(input.experienceYears) || 1;
    const avatarUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(input.fullName)}&background=5D634C&color=fff`;
    const bioText = input.bio?.trim() || `Master artisan specializing in ${specialties.join(', ')}.`;
    const pwHash = hashPassword(input.password || 'kalakriti123');

    if (isDbConnected()) {
      const coopRes = await query(
        `SELECT id, name FROM trust.cooperative_guilds WHERE id = $1 LIMIT 1`,
        [input.cooperativeId]
      );
      const cooperative = coopRes.rows[0];
      if (!cooperative) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Selected Cooperative '${input.cooperativeId}' does not exist.`, 400);
      }

      const dupRes = await query(
        `SELECT u.id FROM identity.users u
         LEFT JOIN trust.artisans a ON a.user_id = u.id
         WHERE (LOWER(u.email) = $1 OR u.phone = $2)
           AND (a.verification_status IN ('PENDING', 'VERIFIED') OR a.id IS NULL)
         LIMIT 1`,
        [normEmail, normPhone]
      );
      if (dupRes.rows.length > 0) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          'An active registration or verification request already exists for this email or phone number.',
          400
        );
      }

      const userId = crypto.randomUUID();
      const created = await withTransaction(async (client) => {
        await client.query(
          `INSERT INTO identity.users (id, email, phone, password_hash, full_name, role, status, is_active)
           VALUES ($1, $2, $3, $4, $5, 'ARTISAN', 'ACTIVE', TRUE)`,
          [userId, normEmail, normPhone, pwHash, input.fullName.trim()]
        );

        await client.query(
          `INSERT INTO identity.user_roles (user_id, role_id)
           SELECT $1, id FROM identity.roles WHERE code = 'ARTISAN'
           ON CONFLICT DO NOTHING`,
          [userId]
        );

        const artRes = await client.query(
          `INSERT INTO trust.artisans (
            id, user_id, cooperative_id, full_name, craft_specialty, craft_specialties,
            experience_years, state, district, craft_village, preferred_lang, bio,
            avatar_url, verification_status
          ) VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'PENDING')
          RETURNING *`,
          [
            userId,
            cooperative.id,
            input.fullName.trim(),
            primarySpecialty,
            specialties,
            expYears,
            input.regionState.trim(),
            input.district.trim(),
            input.clusterName?.trim() || '',
            input.preferredLang || 'en',
            bioText,
            avatarUrl,
          ]
        );

        await client.query(
          `INSERT INTO trust.artisan_memberships (artisan_id, cooperative_id, is_active)
           VALUES ($1, $2, TRUE)`,
          [userId, cooperative.id]
        );

        await client.query(
          `INSERT INTO trust.verification_requests (artisan_id, cooperative_id, status)
           VALUES ($1, $2, 'PENDING')`,
          [userId, cooperative.id]
        );

        await client.query(
          `INSERT INTO audit.audit_log (actor_user_id, action, entity_type, entity_id, new_values)
           VALUES ($1, 'ARTISAN_REGISTERED', 'ARTISAN', $1, $2::jsonb)`,
          [userId, JSON.stringify({ cooperativeId: cooperative.id, status: 'PENDING' })]
        );

        return mapArtisanRow({ ...artRes.rows[0], cooperative_name: cooperative.name });
      });

      const token = signJwt({
        sub: userId,
        email: normEmail,
        role: 'ARTISAN',
        fullName: input.fullName.trim(),
        cooperativeId: cooperative.id,
      });

      return {
        token,
        user: {
          id: userId,
          email: normEmail,
          role: 'ARTISAN' as UserRole,
          fullName: input.fullName.trim(),
          phoneNumber: normPhone,
          cooperativeId: cooperative.id,
        },
        artisanProfile: created,
        message: `Artisan registration completed. Verification request submitted to ${cooperative.name}. Status: PENDING.`,
      };
    }

    // In-memory fallback
    const cooperative = db.cooperatives.get(input.cooperativeId);
    if (!cooperative) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Selected Cooperative '${input.cooperativeId}' does not exist.`, 400);
    }

    const existingArtisan = Array.from(db.artisans.values()).find((a) => {
      const u = db.users.get(a.id);
      const emailMatch = u?.email?.toLowerCase() === normEmail;
      const phoneMatch = u?.phoneNumber === normPhone;
      return (emailMatch || phoneMatch) && (a.verificationStatus === 'PENDING' || a.verificationStatus === 'VERIFIED');
    });
    if (existingArtisan) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        'An active registration or verification request already exists for this email or phone number.',
        400
      );
    }

    const userId = crypto.randomUUID();
    const now = new Date().toISOString();
    const newUser = {
      id: userId,
      email: normEmail,
      role: 'ARTISAN' as UserRole,
      fullName: input.fullName.trim(),
      phoneNumber: normPhone,
      passwordHash: pwHash,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    db.users.set(userId, newUser);

    const newArtisan: Artisan = {
      id: userId,
      cooperativeId: cooperative.id,
      cooperativeName: cooperative.name,
      fullName: input.fullName.trim(),
      craftSpecialties: specialties,
      experienceYears: expYears,
      regionState: input.regionState.trim(),
      district: input.district.trim(),
      clusterName: input.clusterName?.trim() || '',
      preferredLang: input.preferredLang || 'en',
      bio: bioText,
      avatarUrl,
      verificationStatus: 'PENDING',
      kalakritiArtisanId: undefined,
      createdAt: now,
    };
    db.artisans.set(userId, newArtisan);

    const token = signJwt({
      sub: userId,
      email: normEmail,
      role: 'ARTISAN',
      fullName: newUser.fullName,
      cooperativeId: cooperative.id,
    });

    return {
      token,
      user: {
        id: newUser.id,
        email: newUser.email,
        role: newUser.role,
        fullName: newUser.fullName,
        phoneNumber: newUser.phoneNumber,
        cooperativeId: cooperative.id,
      },
      artisanProfile: newArtisan,
      message: `Artisan registration completed. Verification request submitted to ${cooperative.name}. Status: PENDING.`,
    };
  }
}
