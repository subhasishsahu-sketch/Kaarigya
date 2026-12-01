// server/modules/artisans/artisan.service.ts
import crypto from 'crypto';
import { db } from '../../config/supabase';
import { isDbConnected, query, withTransaction } from '../../config/db';
import { AppError } from '../../middleware/errorHandler';
import { ERROR_CODES } from '../../config/constants';
import { Artisan, AuthUser } from '../../types';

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

async function generateKalakritiArtisanId(): Promise<string> {
  const CHARSET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (let attempts = 0; attempts < 50; attempts++) {
    const bytes = crypto.randomBytes(5);
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += CHARSET[bytes[i] % CHARSET.length];
    }
    const candidate = `KAL-ART-${code}`;
    if (isDbConnected()) {
      const res = await query(
        `SELECT 1 FROM trust.artisans WHERE kalakriti_artisan_id = $1 LIMIT 1`,
        [candidate]
      );
      if (res.rows.length === 0) return candidate;
    } else {
      const exists = Array.from(db.artisans.values()).some((a) => a.kalakritiArtisanId === candidate);
      if (!exists) return candidate;
    }
  }
  return `KAL-ART-${Date.now().toString(36).toUpperCase().slice(-5)}`;
}

export class ArtisanService {
  public static async listCooperatives() {
    if (isDbConnected()) {
      const res = await query(
        `SELECT id, name, registration_number, state, district, member_count
         FROM trust.cooperative_guilds
         ORDER BY name ASC`
      );
      return res.rows.map((c) => ({
        id: c.id,
        name: c.name,
        registrationNo: c.registration_number,
        regionState: c.state,
        district: c.district,
        memberCount: Number(c.member_count || 1),
      }));
    }

    return Array.from(db.cooperatives.values()).map((c) => ({
      id: c.id,
      name: c.name,
      registrationNo: c.registrationNo,
      regionState: c.regionState,
      district: c.district,
      memberCount: c.memberCount,
    }));
  }

  public static async listPendingArtisans(user: AuthUser, queryCoopId?: string): Promise<Artisan[]> {
    const targetCoopId = user.role === 'COOPERATIVE' ? user.id : (queryCoopId || user.cooperativeId);

    if (isDbConnected()) {
      const params: any[] = [];
      let sql = `
        SELECT a.*, c.name AS cooperative_name
        FROM trust.artisans a
        LEFT JOIN trust.cooperative_guilds c ON c.id = a.cooperative_id
        WHERE a.verification_status = 'PENDING'
      `;
      if (targetCoopId) {
        params.push(targetCoopId);
        sql += ` AND a.cooperative_id = $1`;
      }
      sql += ` ORDER BY a.created_at DESC`;
      const res = await query(sql, params);
      return res.rows.map(mapArtisanRow);
    }

    return Array.from(db.artisans.values()).filter((a) => {
      if (a.verificationStatus !== 'PENDING') return false;
      if (targetCoopId) return a.cooperativeId === targetCoopId;
      return true;
    });
  }

  public static async listArtisans(): Promise<Artisan[]> {
    if (isDbConnected()) {
      const res = await query(
        `SELECT a.*, c.name AS cooperative_name
         FROM trust.artisans a
         LEFT JOIN trust.cooperative_guilds c ON c.id = a.cooperative_id
         ORDER BY a.created_at DESC`
      );
      return res.rows.map(mapArtisanRow);
    }
    return Array.from(db.artisans.values());
  }

  public static async getArtisanById(id: string): Promise<Artisan | null> {
    if (isDbConnected()) {
      const res = await query(
        `SELECT a.*, c.name AS cooperative_name
         FROM trust.artisans a
         LEFT JOIN trust.cooperative_guilds c ON c.id = a.cooperative_id
         WHERE a.id = $1 OR a.user_id = $1
         LIMIT 1`,
        [id]
      );
      return res.rows[0] ? mapArtisanRow(res.rows[0]) : null;
    }
    return db.artisans.get(id) || null;
  }

  public static async acceptArtisan(id: string, reviewer: AuthUser) {
    const artisan = await this.getArtisanById(id);
    if (!artisan) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Artisan '${id}' not found.`, 404);
    }

    if (
      reviewer.role === 'COOPERATIVE' &&
      artisan.cooperativeId !== reviewer.id &&
      artisan.cooperativeId !== reviewer.cooperativeId
    ) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN,
        'You can only approve artisan registration requests submitted to your Cooperative.',
        403
      );
    }

    const kalakritiId = artisan.kalakritiArtisanId || (await generateKalakritiArtisanId());

    if (isDbConnected()) {
      const updated = await withTransaction(async (client) => {
        const res = await client.query(
          `UPDATE trust.artisans
           SET verification_status = 'VERIFIED',
               kalakriti_artisan_id = $2,
               verified_at = COALESCE(verified_at, NOW()),
               updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [artisan.id, kalakritiId]
        );

        await client.query(
          `UPDATE trust.verification_requests
           SET status = 'VERIFIED',
               reviewed_by = $2,
               reviewed_at = NOW()
           WHERE artisan_id = $1 AND status = 'PENDING'`,
          [artisan.id, reviewer.id]
        );

        await client.query(
          `INSERT INTO audit.audit_log (actor_user_id, action, entity_type, entity_id, old_values, new_values)
           VALUES ($1, 'ARTISAN_VERIFIED', 'ARTISAN', $2, $3::jsonb, $4::jsonb)`,
          [
            reviewer.id,
            artisan.id,
            JSON.stringify({ verificationStatus: artisan.verificationStatus }),
            JSON.stringify({ verificationStatus: 'VERIFIED', kalakritiArtisanId: kalakritiId }),
          ]
        );

        return mapArtisanRow({ ...res.rows[0], cooperative_name: artisan.cooperativeName });
      });

      return {
        artisan: updated,
        kalakritiArtisanId: kalakritiId,
        message: `Artisan '${artisan.fullName}' verified successfully. Kalakriti Artisan ID '${kalakritiId}' generated and linked.`,
      };
    }

    const updated: Artisan = {
      ...artisan,
      verificationStatus: 'VERIFIED',
      kalakritiArtisanId: kalakritiId,
    };
    db.artisans.set(artisan.id, updated);
    return {
      artisan: updated,
      kalakritiArtisanId: kalakritiId,
      message: `Artisan '${artisan.fullName}' verified successfully. Kalakriti Artisan ID '${kalakritiId}' generated and linked.`,
    };
  }

  public static async rejectArtisan(id: string, reviewer: AuthUser, reason?: string) {
    const artisan = await this.getArtisanById(id);
    if (!artisan) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Artisan '${id}' not found.`, 404);
    }

    if (
      reviewer.role === 'COOPERATIVE' &&
      artisan.cooperativeId !== reviewer.id &&
      artisan.cooperativeId !== reviewer.cooperativeId
    ) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN,
        'You can only reject artisan registration requests submitted to your Cooperative.',
        403
      );
    }

    if (isDbConnected()) {
      const updated = await withTransaction(async (client) => {
        const res = await client.query(
          `UPDATE trust.artisans
           SET verification_status = 'REJECTED',
               kalakriti_artisan_id = NULL,
               updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [artisan.id]
        );

        await client.query(
          `UPDATE trust.verification_requests
           SET status = 'REJECTED',
               rejection_reason = $3,
               reviewed_by = $2,
               reviewed_at = NOW()
           WHERE artisan_id = $1 AND status = 'PENDING'`,
          [artisan.id, reviewer.id, reason || 'Rejected by Cooperative reviewer']
        );

        await client.query(
          `INSERT INTO audit.audit_log (actor_user_id, action, entity_type, entity_id, old_values, new_values)
           VALUES ($1, 'ARTISAN_REJECTED', 'ARTISAN', $2, $3::jsonb, $4::jsonb)`,
          [
            reviewer.id,
            artisan.id,
            JSON.stringify({ verificationStatus: artisan.verificationStatus }),
            JSON.stringify({ verificationStatus: 'REJECTED', reason: reason || null }),
          ]
        );

        return mapArtisanRow({ ...res.rows[0], cooperative_name: artisan.cooperativeName });
      });

      return {
        artisan: updated,
        message: `Artisan registration request for '${artisan.fullName}' rejected. Product registration access remains blocked.`,
      };
    }

    const updated: Artisan = {
      ...artisan,
      verificationStatus: 'REJECTED',
      kalakritiArtisanId: undefined,
    };
    db.artisans.set(artisan.id, updated);
    return {
      artisan: updated,
      message: `Artisan registration request for '${artisan.fullName}' rejected. Product registration access remains blocked.`,
    };
  }

  public static async updateArtisan(id: string, body: any, user: AuthUser): Promise<Artisan> {
    if (user.role !== 'ADMIN' && user.id !== id) {
      throw new AppError(ERROR_CODES.FORBIDDEN, 'You can only update your own artisan profile.', 403);
    }

    const artisan = await this.getArtisanById(id);
    if (!artisan) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Artisan '${id}' not found.`, 404);
    }

    if (isDbConnected()) {
      const specialties = body.craftSpecialties || artisan.craftSpecialties;
      const res = await query(
        `UPDATE trust.artisans
         SET full_name = COALESCE($2, full_name),
             craft_specialties = $3,
             craft_specialty = $4,
             experience_years = $5,
             preferred_lang = $6,
             bio = COALESCE($7, bio),
             craft_village = COALESCE($8, craft_village),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          artisan.id,
          body.fullName || null,
          specialties,
          specialties[0] || 'Traditional Craft',
          body.experienceYears ?? artisan.experienceYears,
          body.preferredLang || artisan.preferredLang,
          body.bio || null,
          body.clusterName || null,
        ]
      );
      return mapArtisanRow({ ...res.rows[0], cooperative_name: artisan.cooperativeName });
    }

    const updated: Artisan = {
      ...artisan,
      ...body,
      craftSpecialties: body.craftSpecialties || artisan.craftSpecialties,
      experienceYears: body.experienceYears ?? artisan.experienceYears,
      preferredLang: body.preferredLang || artisan.preferredLang,
    };
    db.artisans.set(artisan.id, updated);
    return updated;
  }
}
