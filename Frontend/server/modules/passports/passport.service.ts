// server/modules/passports/passport.service.ts
import crypto from 'crypto';
import { db } from '../../config/supabase';
import { isDbConnected, query } from '../../config/db';
import { DigitalPassport, AuthUser } from '../../types';
import { ProvenanceService } from '../provenance/provenance.service';
import { ProductService } from '../products/product.service';
import { AppError } from '../../middleware/errorHandler';
import { ERROR_CODES } from '../../config/constants';
import { generatePassportSlug, generateQrHash } from '../../utils/cryptoHash';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapPassportRow(row: any): DigitalPassport {
  return {
    id: row.id,
    productId: row.product_id,
    passportVersion: Number(row.passport_version || 1),
    status: row.status,
    qrCodeHash: row.qr_code_hash,
    nfcTagUid: row.nfc_tag_uid || undefined,
    publicUrlSlug: row.public_url_slug,
    latestEventHash: row.latest_event_hash,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export class PassportService {
  /**
   * Mints an official digital passport for an authenticated, verified craft product.
   */
  public static async issuePassport(
    productId: string,
    user: AuthUser,
    nfcTagUid?: string
  ): Promise<DigitalPassport> {
    const product = await ProductService.getProductById(productId, user);

    if (isDbConnected()) {
      const existing = await query(
        `SELECT * FROM catalog.passports WHERE product_id = $1 LIMIT 1`,
        [product.id]
      );
      if (existing.rows[0]) {
        const tsRes = await query(`SELECT * FROM catalog.trust_scores WHERE product_id = $1 LIMIT 1`, [product.id]);
        const ts = tsRes.rows[0];
        return {
          ...mapPassportRow(existing.rows[0]),
          product,
          trustScore: ts
            ? {
                id: ts.id,
                productId: ts.product_id,
                compositeScore: Number(ts.composite_score),
                artisanFactor: Number(ts.artisan_factor),
                coopFactor: Number(ts.coop_factor),
                evidenceFactor: Number(ts.evidence_factor),
                provenanceFactor: Number(ts.provenance_factor),
                calculatedAt: new Date(ts.calculated_at).toISOString(),
              }
            : undefined,
        };
      }

      const passportId = crypto.randomUUID();
      const publicUrlSlug = generatePassportSlug(product.productCode, product.title);
      const qrCodeHash = generateQrHash(product.id, publicUrlSlug);
      const provenance = await ProvenanceService.getProductProvenance(product.id);
      const latestEventHash = provenance.events.length > 0
        ? provenance.events[provenance.events.length - 1].currentEventHash
        : '0000000000000000000000000000000000000000000000000000000000000000';

      const ins = await query(
        `INSERT INTO catalog.passports (
          id, product_id, passport_version, status, qr_code_hash, nfc_tag_uid, public_url_slug, latest_event_hash
        ) VALUES ($1, $2, 1, 'ACTIVE', $3, $4, $5, $6)
        RETURNING *`,
        [passportId, product.id, qrCodeHash, nfcTagUid || null, publicUrlSlug, latestEventHash]
      );

      await query(`UPDATE catalog.products SET status = 'ACTIVE', updated_at = NOW() WHERE id = $1`, [product.id]);

      await ProvenanceService.recordEvent({
        productId: product.id,
        actorId: user.id,
        actorName: user.fullName,
        actorRole: user.role,
        eventType: 'PASSPORT_CREATED',
        metadata: { passportId, publicUrlSlug, qrCodeHash },
      });

      return { ...mapPassportRow(ins.rows[0]), product };
    }

    const existingPassport = Array.from(db.passports.values()).find((p) => p.productId === product.id);
    if (existingPassport) {
      return existingPassport;
    }

    const passportId = `pass-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const publicUrlSlug = generatePassportSlug(product.productCode, product.title);
    const qrCodeHash = generateQrHash(product.id, publicUrlSlug);
    const provenance = await ProvenanceService.getProductProvenance(product.id);
    const latestEventHash = provenance.events.length > 0
      ? provenance.events[provenance.events.length - 1].currentEventHash
      : '0000000000000000000000000000000000000000000000000000000000000000';

    const passport: DigitalPassport = {
      id: passportId,
      productId: product.id,
      passportVersion: 1,
      status: 'ACTIVE',
      qrCodeHash,
      nfcTagUid,
      publicUrlSlug,
      latestEventHash,
      product,
      trustScore: db.trustScores.get(product.id),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    db.passports.set(passportId, passport);
    product.status = 'ACTIVE';
    product.updatedAt = new Date().toISOString();

    await ProvenanceService.recordEvent({
      productId: product.id,
      actorId: user.id,
      actorName: user.fullName,
      actorRole: user.role,
      eventType: 'PASSPORT_CREATED',
      metadata: { passportId, publicUrlSlug, qrCodeHash },
    });

    return passport;
  }

  /**
   * Resolves a public passport by ID, slug, QR hash, or 7-char product code.
   */
  public static async getPublicPassport(idOrSlug: string) {
    let passport: DigitalPassport | undefined;

    if (isDbConnected()) {
      const res = await query(
        `SELECT pa.*
         FROM catalog.passports pa
         JOIN catalog.products p ON p.id = pa.product_id
         WHERE pa.public_url_slug = $1
            OR pa.qr_code_hash = $1
            OR UPPER(p.qr_id_7char) = UPPER($1)
            OR ($2::boolean AND (pa.id::text = $1 OR pa.product_id::text = $1))
         LIMIT 1`,
        [idOrSlug, UUID_REGEX.test(idOrSlug)]
      );
      if (res.rows[0]) {
        passport = mapPassportRow(res.rows[0]);
      }
    } else {
      passport = db.passports.get(idOrSlug);
      if (!passport) {
        passport = Array.from(db.passports.values()).find(
          (p) => p.publicUrlSlug === idOrSlug || p.qrCodeHash === idOrSlug || p.productId === idOrSlug
        );
      }
    }

    if (!passport) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 'Digital Passport not found or revoked.', 404);
    }

    const product = await ProductService.getProductById(passport.productId);
    const provenanceAudit = await ProvenanceService.getProductProvenance(passport.productId);

    let trustScore: any;
    if (isDbConnected()) {
      const tsRes = await query(`SELECT * FROM catalog.trust_scores WHERE product_id = $1 LIMIT 1`, [passport.productId]);
      const ts = tsRes.rows[0];
      if (ts) {
        trustScore = {
          id: ts.id,
          productId: ts.product_id,
          compositeScore: Number(ts.composite_score),
          artisanFactor: Number(ts.artisan_factor),
          coopFactor: Number(ts.coop_factor),
          evidenceFactor: Number(ts.evidence_factor),
          provenanceFactor: Number(ts.provenance_factor),
          calculatedAt: new Date(ts.calculated_at).toISOString(),
        };
      }
    } else {
      trustScore = db.trustScores.get(passport.productId);
    }

    const publicArtisan = product?.artisan
      ? {
          fullName: product.artisan.fullName,
          craftSpecialties: product.artisan.craftSpecialties,
          experienceYears: product.artisan.experienceYears,
          clusterName: product.artisan.clusterName,
          regionState: product.artisan.regionState,
          district: product.artisan.district,
          giAuthorizedNo: product.artisan.giAuthorizedNo,
          verificationStatus: product.artisan.verificationStatus,
        }
      : null;

    const publicCooperative = product?.cooperative
      ? {
          name: product.cooperative.name,
          registrationNo: product.cooperative.registrationNo,
          regionState: product.cooperative.regionState,
          district: product.cooperative.district,
          establishedYear: product.cooperative.establishedYear,
        }
      : null;

    return {
      passport: {
        id: passport.id,
        productId: passport.productId,
        passportVersion: passport.passportVersion,
        status: passport.status,
        qrCodeHash: passport.qrCodeHash,
        publicUrlSlug: passport.publicUrlSlug,
        latestEventHash: passport.latestEventHash,
        createdAt: passport.createdAt,
      },
      product: {
        ...product,
        artisan: publicArtisan,
        cooperative: publicCooperative,
      },
      trustScore,
      provenanceAudit: {
        totalEvents: provenanceAudit.totalEvents,
        isChainValid: provenanceAudit.isChainValid,
        events: provenanceAudit.events.map((e) => ({
          eventType: e.eventType,
          actorRole: e.actorRole,
          timestamp: e.timestamp,
          currentEventHash: e.currentEventHash,
        })),
      },
    };
  }
}
