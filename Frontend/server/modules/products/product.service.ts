// server/modules/products/product.service.ts
import crypto from 'crypto';
import QRCode from 'qrcode';
import { db } from '../../config/supabase';
import { isDbConnected, query, withTransaction } from '../../config/db';
import { Product, ProductEvidence, ProductMaterial, AuthUser } from '../../types';
import { ProvenanceService } from '../provenance/provenance.service';
import { ArtisanService } from '../artisans/artisan.service';
import { AppError } from '../../middleware/errorHandler';
import { ERROR_CODES } from '../../config/constants';
import { sha256 } from '../../utils/cryptoHash';
import { MLClientService } from '../ai/mlClient.service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_LOOKUP_CODE_REGEX = /^([A-Z0-9]{7}|CRAFT-[A-Z0-9-]{2,50})$/;

function mapCategoryCode(craftType: string): string {
  const lower = (craftType || '').toLowerCase();
  if (lower.includes('dhokra') || lower.includes('metal') || lower.includes('brass')) return 'METAL_CASTING';
  if (lower.includes('ikat') || lower.includes('weave') || lower.includes('handloom') || lower.includes('silk')) return 'HANDLOOM_WEAVING';
  if (lower.includes('palm') || lower.includes('pattachitra') || lower.includes('paint')) return 'PAINTING_ENGRAVING';
  return 'APPLIQUE';
}

async function hydratePgProducts(rows: any[]): Promise<Product[]> {
  if (rows.length === 0) return [];
  const productIds = rows.map((r) => r.id);

  const [matsRes, mediaRes] = await Promise.all([
    query(`SELECT * FROM catalog.product_materials WHERE product_id = ANY($1::uuid[])`, [productIds]),
    query(`SELECT * FROM catalog.product_media WHERE product_id = ANY($1::uuid[]) ORDER BY created_at ASC`, [productIds]),
  ]);

  const matsByProd = new Map<string, ProductMaterial[]>();
  for (const m of matsRes.rows) {
    const arr = matsByProd.get(m.product_id) || [];
    arr.push({
      id: m.id,
      productId: m.product_id,
      name: m.name,
      source: m.source,
      organicCert: m.organic_cert || undefined,
      percentage: Number(m.percentage || 100),
    });
    matsByProd.set(m.product_id, arr);
  }

  const evByProd = new Map<string, ProductEvidence[]>();
  const primaryMediaByProd = new Map<string, string>();
  const workshopMediaByProd = new Map<string, string>();
  const roiMediaByProd = new Map<string, string>();

  for (const e of mediaRes.rows) {
    const arr = evByProd.get(e.product_id) || [];
    arr.push({
      id: e.id,
      productId: e.product_id,
      uploadedBy: e.uploaded_by || '',
      evidenceType: e.media_purpose as any,
      label: e.label,
      fileUrl: e.storage_key,
      fileHash: e.sha256_hash,
      geoLat: e.geo_lat != null ? Number(e.geo_lat) : undefined,
      geoLng: e.geo_lng != null ? Number(e.geo_lng) : undefined,
      geoTagLabel: e.geo_tag_label || undefined,
      capturedAt: new Date(e.captured_at).toISOString(),
      createdAt: new Date(e.created_at).toISOString(),
    });
    evByProd.set(e.product_id, arr);

    if (e.storage_key) {
      if (e.media_purpose === 'PRIMARY_IMAGE' && !primaryMediaByProd.has(e.product_id)) {
        primaryMediaByProd.set(e.product_id, e.storage_key);
      } else if (e.media_purpose === 'WORKSHOP_PHOTO' && !workshopMediaByProd.has(e.product_id)) {
        workshopMediaByProd.set(e.product_id, e.storage_key);
      } else if (e.media_purpose === 'ROI_REFERENCE') {
        roiMediaByProd.set(e.product_id, e.storage_key);
      }
    }
  }

  return rows.map((r) => ({
    id: r.id,
    productId: r.qr_id_7char || r.product_code,
    productCode: r.product_code,
    artisanId: r.artisan_id,
    cooperativeId: r.cooperative_id || undefined,
    title: r.name,
    description: r.description || '',
    craftType: r.craft_type,
    giTagName: r.gi_tag_name || undefined,
    technique: r.technique,
    originState: r.origin_state,
    originDistrict: r.origin_district,
    creationDate: r.creation_date ? new Date(r.creation_date).toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
    dimensions: r.dimensions || undefined,
    weightGrams: r.weight_grams != null ? Number(r.weight_grams) : undefined,
    status: r.status,
    materials: matsByProd.get(r.id) || [],
    evidence: evByProd.get(r.id) || [],
    verificationUrl: r.verification_url || undefined,
    qrCodeDataUrl: r.qr_code_data_url || undefined,
    fingerprintImageDataUrl: r.fingerprint_image_data_url || roiMediaByProd.get(r.id) || undefined,
    primaryImageUrl: r.primary_image_url || primaryMediaByProd.get(r.id) || workshopMediaByProd.get(r.id) || roiMediaByProd.get(r.id) || undefined,
    processVideoUrl: r.process_video_url || undefined,
    processVideoStatus: r.process_video_status || undefined,
    processVideoDuration: r.process_video_duration != null ? Number(r.process_video_duration) : undefined,
    processVideoTimestamp: r.process_video_timestamp ? new Date(r.process_video_timestamp).toISOString() : undefined,
    artisan: r.artisan_full_name
      ? {
          id: r.artisan_id,
          fullName: r.artisan_full_name,
          craftSpecialties: r.artisan_specialties || [],
          experienceYears: Number(r.artisan_exp || 1),
          regionState: r.artisan_state,
          district: r.artisan_district,
          clusterName: r.artisan_village || undefined,
          giAuthorizedNo: r.artisan_gi || undefined,
          verificationStatus: r.artisan_status,
        }
      : undefined,
    cooperative: r.coop_name
      ? {
          id: r.cooperative_id,
          name: r.coop_name,
          registrationNo: r.coop_reg || undefined,
          regionState: r.coop_state,
          district: r.coop_district,
        }
      : undefined,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

const PRODUCT_SELECT_SQL = `
  SELECT p.*,
         a.full_name AS artisan_full_name,
         a.craft_specialties AS artisan_specialties,
         a.experience_years AS artisan_exp,
         a.state AS artisan_state,
         a.district AS artisan_district,
         a.craft_village AS artisan_village,
         a.gi_authorized_no AS artisan_gi,
         a.verification_status AS artisan_status,
         c.name AS coop_name,
         c.registration_number AS coop_reg,
         c.state AS coop_state,
         c.district AS coop_district
  FROM catalog.products p
  LEFT JOIN trust.artisans a ON a.id = p.artisan_id
  LEFT JOIN trust.cooperative_guilds c ON c.id = p.cooperative_id
`;

export class ProductService {
  /**
   * Generates a cryptographically secure, globally unique 7-character alphanumeric Product ID.
   */
  public static async generate7CharProductId(): Promise<string> {
    const CHARSET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    for (let attempts = 0; attempts < 30; attempts++) {
      const bytes = crypto.randomBytes(7);
      let result = '';
      for (let i = 0; i < 7; i++) {
        result += CHARSET[bytes[i] % CHARSET.length];
      }
      if (isDbConnected()) {
        const res = await query(
          `SELECT 1 FROM catalog.products WHERE qr_id_7char = $1
           UNION ALL
           SELECT 1 FROM catalog.qr_codes WHERE qr_id = $1 LIMIT 1`,
          [result]
        );
        if (res.rows.length === 0) return result;
      } else if (!db.productsBy7CharId.has(result)) {
        return result;
      }
    }
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, 'Could not generate a unique 7-character Product ID', 500);
  }

  /**
   * Registers a new craft product with materials, QR code, SHA-256 manifest, and Python ML fingerprint.
   */
  public static async createProduct(input: any, user: AuthUser): Promise<Product> {
    const artisanId = user.role === 'ARTISAN' ? user.id : input.artisanId || user.id;
    const artisan = await ArtisanService.getArtisanById(artisanId);

    // Enforce strict Artisan Verification & Kalakriti Artisan ID check (PRD Rule 1)
    if (user.role === 'ARTISAN') {
      if (!artisan || artisan.verificationStatus !== 'VERIFIED' || !artisan.kalakritiArtisanId) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN,
          `Product registration is blocked. Artisan account status is '${artisan?.verificationStatus || 'UNVERIFIED'}'. Cooperative/Guild approval and a valid Kalakriti Artisan ID are required.`,
          403
        );
      }
    }

    const productId7 = await this.generate7CharProductId();
    const internalId = isDbConnected() ? crypto.randomUUID() : `prod-${Date.now()}-${productId7}`;
    const productCode = `CRAFT-${(input.originState || 'IND').slice(0, 2).toUpperCase()}-${new Date().getFullYear()}-${productId7}`;

    const materials: ProductMaterial[] = (input.materials || []).map((m: any, idx: number) => ({
      id: isDbConnected() ? crypto.randomUUID() : `mat-${internalId}-${idx}`,
      productId: internalId,
      name: m.name,
      source: m.source || 'Artisan Workshop Stock',
      organicCert: m.organicCert,
      percentage: m.percentage || 100,
    }));

    const evidence: ProductEvidence[] = (input.evidence || []).map((ev: any, idx: number) => ({
      id: isDbConnected() ? crypto.randomUUID() : `ev-${internalId}-${idx}`,
      productId: internalId,
      uploadedBy: user.id,
      evidenceType: ev.evidenceType,
      label: ev.label,
      fileUrl: ev.fileUrl,
      fileHash: sha256(ev.fileUrl + ev.label),
      geoLat: ev.geoLat,
      geoLng: ev.geoLng,
      geoTagLabel: ev.geoTagLabel,
      capturedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    }));

    const primaryImgUrl =
      (typeof input.image === 'string' && input.image.trim() ? input.image.trim() : '') ||
      evidence.find((e) => e.evidenceType === 'PRIMARY_IMAGE' && e.fileUrl)?.fileUrl ||
      evidence.find((e) => e.fileUrl)?.fileUrl ||
      '';

    if (primaryImgUrl && !evidence.some((e) => e.evidenceType === 'PRIMARY_IMAGE')) {
      evidence.unshift({
        id: isDbConnected() ? crypto.randomUUID() : `ev-${internalId}-primary`,
        productId: internalId,
        uploadedBy: user.id,
        evidenceType: 'PRIMARY_IMAGE',
        label: 'Registered Product Primary Image',
        fileUrl: primaryImgUrl,
        fileHash: sha256(primaryImgUrl + 'PRIMARY_IMAGE'),
        capturedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      });
    }

    const publicBaseUrl = process.env.VITE_PUBLIC_URL || process.env.APP_URL || 'http://localhost:3001';
    const verificationUrl = `${publicBaseUrl}/verify/${productId7}`;

    let qrCodeDataUrl = '';
    try {
      qrCodeDataUrl = await QRCode.toDataURL(verificationUrl, {
        errorCorrectionLevel: 'H',
        margin: 2,
        width: 600,
        color: { dark: '#1C1917', light: '#FAF7F2' },
      });
    } catch (qrErr) {
      console.warn('Failed to generate QR code data URL:', qrErr);
    }

    let mlRegistration: any = null;
    if (primaryImgUrl) {
      mlRegistration = await MLClientService.registerProduct({
        productId: productId7,
        name: input.title,
        category: input.craftType,
        location: `${input.originDistrict || ''}, ${input.originState || 'India'}`,
        imageBase64: primaryImgUrl.startsWith('data:') ? primaryImgUrl : undefined,
        imageUrl: !primaryImgUrl.startsWith('data:') ? primaryImgUrl : undefined,
        force: true,
      });
    }

    const manifestPayload = {
      product_id: productId7,
      product_code: productCode,
      artisan_id: artisan?.kalakritiArtisanId || artisanId,
      title: input.title,
    };
    const manifestHash = mlRegistration?.manifest_hash || sha256(manifestPayload);

    if (isDbConnected()) {
      const catCode = mapCategoryCode(input.craftType);
      const catRes = await query(
        `SELECT id FROM catalog.craft_categories WHERE code = $1 LIMIT 1`,
        [catCode]
      );
      let categoryId = catRes.rows[0]?.id;
      if (!categoryId) {
        const fallbackCat = await query(`SELECT id FROM catalog.craft_categories LIMIT 1`);
        categoryId = fallbackCat.rows[0]?.id;
      }

      const effectiveArtisanId = artisan?.id || artisanId;
      const cooperativeId = artisan?.cooperativeId || user.cooperativeId || null;
      const nowIso = new Date().toISOString();

      await withTransaction(async (client) => {
        await client.query(
          `INSERT INTO catalog.products (
            id, product_code, qr_id_7char, artisan_id, cooperative_id, category_id,
            name, description, craft_type, gi_tag_name, technique, origin_state, origin_district,
            creation_date, dimensions, weight_grams, status, verification_url, qr_code_data_url,
            fingerprint_image_data_url, primary_image_url, process_video_url, process_video_status,
            process_video_duration, process_video_timestamp
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10, $11, $12, $13,
            $14, $15::jsonb, $16, 'ACTIVE', $17, $18,
            $19, $20, $21, $22, $23, $24
          )`,
          [
            internalId,
            productCode,
            productId7,
            effectiveArtisanId,
            cooperativeId,
            categoryId,
            input.title,
            input.description,
            input.craftType,
            input.giTagName || null,
            input.technique,
            input.originState,
            input.originDistrict,
            input.creationDate || nowIso.split('T')[0],
            input.dimensions ? JSON.stringify(input.dimensions) : null,
            input.weightGrams || null,
            verificationUrl,
            qrCodeDataUrl,
            mlRegistration?.roi_image_base64 || primaryImgUrl,
            primaryImgUrl,
            input.processVideoUrl || null,
            input.processVideoStatus || (input.processVideoUrl ? 'SUBMITTED' : null),
            input.processVideoDuration || null,
            input.processVideoUrl ? nowIso : null,
          ]
        );

        for (const m of materials) {
          await client.query(
            `INSERT INTO catalog.product_materials (id, product_id, name, source, organic_cert, percentage)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [m.id, internalId, m.name, m.source, m.organicCert || null, m.percentage]
          );
        }

        let firstMediaId: string | null = null;
        for (const ev of evidence) {
          if (!firstMediaId) firstMediaId = ev.id;
          await client.query(
            `INSERT INTO catalog.product_media (
              id, product_id, uploaded_by, media_purpose, label, storage_key, sha256_hash,
              geo_lat, geo_lng, geo_tag_label, captured_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              ev.id,
              internalId,
              user.id,
              ev.evidenceType,
              ev.label,
              ev.fileUrl,
              ev.fileHash,
              ev.geoLat ?? null,
              ev.geoLng ?? null,
              ev.geoTagLabel || null,
              ev.capturedAt,
            ]
          );
        }

        let roiMediaId: string | null = null;
        if (mlRegistration?.roi_image_base64) {
          roiMediaId = crypto.randomUUID();
          await client.query(
            `INSERT INTO catalog.product_media (
              id, product_id, uploaded_by, media_purpose, label, storage_key, sha256_hash, captured_at
            ) VALUES ($1, $2, $3, 'ROI_REFERENCE', $4, $5, $6, $7)`,
            [
              roiMediaId,
              internalId,
              user.id,
              'Extracted Texture ROI Reference',
              mlRegistration.roi_image_base64,
              sha256(mlRegistration.roi_image_base64),
              nowIso,
            ]
          );
        }

        const firstGeo = evidence.find((e) => e.geoLat != null && e.geoLng != null);
        await client.query(
          `INSERT INTO catalog.product_locations (product_id, cluster_name, district, state, geo_lat, geo_lng)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (product_id) DO NOTHING`,
          [
            internalId,
            artisan?.clusterName || `${input.originDistrict} Cluster`,
            input.originDistrict,
            input.originState,
            firstGeo?.geoLat ?? null,
            firstGeo?.geoLng ?? null,
          ]
        );

        const qrCodeId = crypto.randomUUID();
        await client.query(
          `INSERT INTO catalog.qr_codes (id, qr_id, product_id, status, activated_at)
           VALUES ($1, $2, $3, 'ACTIVE', NOW())`,
          [qrCodeId, productId7, internalId]
        );

        await client.query(
          `INSERT INTO catalog.qr_manifests (qr_code_id, manifest_data, manifest_hash)
           VALUES ($1, $2::jsonb, $3)`,
          [qrCodeId, JSON.stringify(manifestPayload), manifestHash]
        );

        if (mlRegistration?.fingerprint_summary) {
          const fs = mlRegistration.fingerprint_summary;
          await client.query(
            `INSERT INTO catalog.roi_fingerprints (
              product_id, media_id, feature_type, x_min_norm, y_min_norm, width_norm, height_norm,
              spectral_histogram, algorithm_version
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, '2.0.0')
            ON CONFLICT (product_id) DO NOTHING`,
            [
              internalId,
              roiMediaId || firstMediaId,
              (fs.num_keypoints || 0) >= 8 ? 'KEYPOINT_RICH' : 'LOW_FEATURE',
              0.25,
              0.25,
              0.5,
              0.5,
              JSON.stringify(fs),
            ]
          );
        }
      });

      await ProvenanceService.recordEvent({
        productId: internalId,
        actorId: user.id,
        actorName: user.fullName,
        actorRole: user.role,
        eventType: 'PRODUCT_CREATED',
        metadata: {
          productId: productId7,
          productCode,
          craftType: input.craftType,
          materialsCount: materials.length,
          evidenceCount: evidence.length,
          origin: `${input.originDistrict}, ${input.originState}`,
          manifestHash,
        },
      });

      return this.getProductById(internalId, user);
    }

    // In-memory fallback
    const newProduct: Product = {
      id: internalId,
      productId: productId7,
      productCode,
      artisanId,
      cooperativeId: artisan?.cooperativeId || user.cooperativeId,
      title: input.title,
      description: input.description,
      craftType: input.craftType,
      giTagName: input.giTagName,
      technique: input.technique,
      originState: input.originState,
      originDistrict: input.originDistrict,
      creationDate: input.creationDate || new Date().toISOString().split('T')[0],
      dimensions: input.dimensions,
      weightGrams: input.weightGrams,
      status: 'ACTIVE',
      materials,
      evidence,
      verificationUrl,
      qrCodeDataUrl,
      fingerprintImageDataUrl: mlRegistration?.roi_image_base64 || primaryImgUrl,
      primaryImageUrl: primaryImgUrl,
      processVideoUrl: input.processVideoUrl || undefined,
      processVideoStatus: input.processVideoStatus || (input.processVideoUrl ? 'SUBMITTED' : undefined),
      processVideoDuration: input.processVideoDuration || undefined,
      processVideoTimestamp: input.processVideoUrl ? new Date().toISOString() : undefined,
      artisan: artisan
        ? {
            id: artisan.id,
            fullName: artisan.fullName,
            craftSpecialties: artisan.craftSpecialties,
            experienceYears: artisan.experienceYears,
            regionState: artisan.regionState,
            district: artisan.district,
            clusterName: artisan.clusterName,
            giAuthorizedNo: artisan.giAuthorizedNo,
            verificationStatus: artisan.verificationStatus,
          }
        : undefined,
      cooperative: artisan?.cooperativeId ? db.cooperatives.get(artisan.cooperativeId) : undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    db.products.set(internalId, newProduct);
    db.productsBy7CharId.set(productId7, internalId);

    await ProvenanceService.recordEvent({
      productId: internalId,
      actorId: user.id,
      actorName: user.fullName,
      actorRole: user.role,
      eventType: 'PRODUCT_CREATED',
      metadata: {
        productId: productId7,
        productCode,
        craftType: newProduct.craftType,
        materialsCount: materials.length,
        evidenceCount: evidence.length,
        origin: `${newProduct.originDistrict}, ${newProduct.originState}`,
        manifestHash,
      },
    });

    return newProduct;
  }

  /**
   * Activates / updates the live-captured ROI texture after Step 7 dual-scan (QR + ROI).
   */
  public static async activateRoi(productIdOrCode: string, roiImageUrl: string, user: AuthUser): Promise<Product> {
    const product = await this.getProductById(productIdOrCode, user);
    const mlReg = await MLClientService.registerProduct({
      productId: product.productId,
      name: product.title,
      category: product.craftType,
      location: `${product.originDistrict}, ${product.originState}`,
      imageBase64: roiImageUrl.startsWith('data:') ? roiImageUrl : undefined,
      imageUrl: !roiImageUrl.startsWith('data:') ? roiImageUrl : undefined,
      force: true,
    });

    if (!mlReg || !mlReg.success) {
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        'Physical ROI fingerprint enrollment failed in Python ML engine.',
        502
      );
    }

    const storedRoiDataUrl = mlReg.roi_image_base64 || roiImageUrl;

    if (isDbConnected()) {
      const fs = mlReg.fingerprint_summary || ({} as any);
      const roiMediaId = await withTransaction(async (client) => {
        await client.query(
          `UPDATE catalog.products
           SET fingerprint_image_data_url = $2,
               primary_image_url = COALESCE(NULLIF(primary_image_url, ''), $3),
               status = 'ACTIVE',
               updated_at = NOW()
           WHERE id = $1`,
          [product.id, storedRoiDataUrl, roiImageUrl]
        );

        const existingRoiMedia = await client.query(
          `SELECT id FROM catalog.product_media
           WHERE product_id = $1 AND media_purpose = 'ROI_REFERENCE'
           LIMIT 1`,
          [product.id]
        );

        let mediaId: string;
        if (existingRoiMedia.rows.length > 0) {
          mediaId = existingRoiMedia.rows[0].id;
          await client.query(
            `UPDATE catalog.product_media
             SET storage_key = $2,
                 sha256_hash = $3,
                 captured_at = NOW()
             WHERE id = $1`,
            [mediaId, roiImageUrl, sha256(roiImageUrl)]
          );
        } else {
          mediaId = crypto.randomUUID();
          await client.query(
            `INSERT INTO catalog.product_media (
              id, product_id, uploaded_by, media_purpose, label, storage_key, sha256_hash, captured_at
            ) VALUES ($1, $2, $3, 'ROI_REFERENCE', $4, $5, $6, NOW())`,
            [
              mediaId,
              product.id,
              user.id,
              'Step 7 Captured ROI Reference',
              roiImageUrl,
              sha256(roiImageUrl),
            ]
          );
        }

        await client.query(
          `UPDATE catalog.qr_codes SET status = 'ACTIVE', activated_at = COALESCE(activated_at, NOW())
           WHERE product_id = $1`,
          [product.id]
        );

        await client.query(
          `INSERT INTO catalog.roi_fingerprints (product_id, media_id, feature_type, spectral_histogram, algorithm_version)
           VALUES ($1, $2, $3, $4::jsonb, '2.0.0')
           ON CONFLICT (product_id) DO UPDATE SET
             media_id = EXCLUDED.media_id,
             feature_type = EXCLUDED.feature_type,
             spectral_histogram = EXCLUDED.spectral_histogram`,
          [
            product.id,
            mediaId,
            (fs.num_keypoints || 0) >= 8 ? 'KEYPOINT_RICH' : 'LOW_FEATURE',
            JSON.stringify(fs),
          ]
        );

        return mediaId;
      });

      await ProvenanceService.recordEvent({
        productId: product.id,
        actorId: user.id,
        actorName: user.fullName,
        actorRole: user.role,
        eventType: 'EVIDENCE_ADDED',
        metadata: {
          stage: 'STEP7_DUAL_SCAN_ROI',
          mediaId: roiMediaId,
          manifestHash: mlReg.manifest_hash,
          numKeypoints: fs.num_keypoints,
        },
      });
      return this.getProductById(product.id, user);
    }

    product.fingerprintImageDataUrl = storedRoiDataUrl;
    if (!product.primaryImageUrl) {
      product.primaryImageUrl = roiImageUrl;
    }
    product.evidence = product.evidence || [];
    const existingEv = product.evidence.find((e) => e.evidenceType === 'ROI_REFERENCE');
    if (existingEv) {
      existingEv.fileUrl = roiImageUrl;
      existingEv.fileHash = sha256(roiImageUrl);
    } else {
      product.evidence.push({
        id: `ev-${product.id}-roi`,
        productId: product.id,
        uploadedBy: user.id,
        evidenceType: 'ROI_REFERENCE',
        label: 'Step 7 Captured ROI Reference',
        fileUrl: roiImageUrl,
        fileHash: sha256(roiImageUrl),
        capturedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      });
    }
    product.status = 'ACTIVE';
    product.updatedAt = new Date().toISOString();
    return product;
  }

  public static async getProductBy7CharId(code: string): Promise<Product> {
    const cleanCode = (code || '').trim().toUpperCase();

    if (!cleanCode || !VALID_LOOKUP_CODE_REGEX.test(cleanCode)) {
      throw new AppError(
        ERROR_CODES.QR_INVALID,
        'Invalid QR code format. Not a registered Kalakriti tag.',
        400
      );
    }

    if (isDbConnected()) {
      const res = await query(
        `${PRODUCT_SELECT_SQL}
         WHERE UPPER(p.qr_id_7char) = $1
            OR UPPER(p.product_code) = $1
         LIMIT 1`,
        [cleanCode]
      );
      if (res.rows.length > 0) {
        const hydrated = await hydratePgProducts(res.rows);
        return hydrated[0];
      }
      throw new AppError(
        ERROR_CODES.QR_NOT_FOUND,
        `Product ID '${cleanCode}' is not registered in the Kalakriti database.`,
        404
      );
    }

    const internalId = db.productsBy7CharId.get(cleanCode);
    let product: Product | undefined = internalId ? db.products.get(internalId) : db.products.get(cleanCode);
    if (!product) {
      for (const p of db.products.values()) {
        if (p.productId?.toUpperCase() === cleanCode || p.productCode?.toUpperCase() === cleanCode) {
          product = p;
          break;
        }
      }
    }
    if (!product) {
      throw new AppError(
        ERROR_CODES.QR_NOT_FOUND,
        `Product ID '${cleanCode}' is not registered in the Kalakriti database.`,
        404
      );
    }
    return product;
  }

  public static async getProductById(productId: string, requestingUser?: AuthUser): Promise<Product> {
    if (isDbConnected()) {
      if (!UUID_REGEX.test(productId)) {
        return this.getProductBy7CharId(productId);
      }
      const res = await query(`${PRODUCT_SELECT_SQL} WHERE p.id = $1 LIMIT 1`, [productId]);
      if (res.rows.length === 0) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Product with ID '${productId}' was not found.`, 404);
      }
      const hydrated = await hydratePgProducts(res.rows);
      return hydrated[0];
    }

    const product = db.products.get(productId);
    if (!product) {
      if (!UUID_REGEX.test(productId) && !productId.startsWith('prod-')) {
        return this.getProductBy7CharId(productId);
      }
      throw new AppError(ERROR_CODES.NOT_FOUND, `Product with ID '${productId}' was not found.`, 404);
    }
    return product;
  }

  public static async updateProduct(productId: string, updates: any, user: AuthUser): Promise<Product> {
    const product = await this.getProductById(productId, user);

    if (user.role !== 'ADMIN' && product.artisanId !== user.id) {
      throw new AppError(ERROR_CODES.FORBIDDEN, 'You do not have permission to modify this product record.', 403);
    }

    if ((product.status === 'VERIFIED' || product.status === 'ACTIVE') && user.role !== 'ADMIN') {
      throw new AppError(
        ERROR_CODES.FORBIDDEN,
        'Product has already been formally verified and locked with a digital passport. Modifications require administrator audit.',
        403
      );
    }

    if (isDbConnected()) {
      await query(
        `UPDATE catalog.products
         SET name = COALESCE($2, name),
             description = COALESCE($3, description),
             craft_type = COALESCE($4, craft_type),
             technique = COALESCE($5, technique),
             updated_at = NOW()
         WHERE id = $1`,
        [
          product.id,
          updates.title || null,
          updates.description || null,
          updates.craftType || null,
          updates.technique || null,
        ]
      );
      return this.getProductById(product.id, user);
    }

    const updated: Product = {
      ...product,
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    db.products.set(product.id, updated);
    return updated;
  }

  public static async addEvidence(productId: string, evidenceItem: any, user: AuthUser): Promise<ProductEvidence> {
    const product = await this.getProductById(productId, user);
    const fileHash = sha256(evidenceItem.fileUrl + evidenceItem.label);
    const nowIso = new Date().toISOString();

    if (isDbConnected()) {
      const evId = crypto.randomUUID();
      await query(
        `INSERT INTO catalog.product_media (
          id, product_id, uploaded_by, media_purpose, label, storage_key, sha256_hash,
          geo_lat, geo_lng, geo_tag_label, captured_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          evId,
          product.id,
          user.id,
          evidenceItem.evidenceType,
          evidenceItem.label,
          evidenceItem.fileUrl,
          fileHash,
          evidenceItem.geoLat ?? null,
          evidenceItem.geoLng ?? null,
          evidenceItem.geoTagLabel || null,
          nowIso,
        ]
      );

      await ProvenanceService.recordEvent({
        productId: product.id,
        actorId: user.id,
        actorName: user.fullName,
        actorRole: user.role,
        eventType: 'EVIDENCE_ADDED',
        metadata: {
          evidenceType: evidenceItem.evidenceType,
          label: evidenceItem.label,
          fileHash,
        },
      });

      return {
        id: evId,
        productId: product.id,
        uploadedBy: user.id,
        evidenceType: evidenceItem.evidenceType,
        label: evidenceItem.label,
        fileUrl: evidenceItem.fileUrl,
        fileHash,
        geoLat: evidenceItem.geoLat,
        geoLng: evidenceItem.geoLng,
        geoTagLabel: evidenceItem.geoTagLabel,
        capturedAt: nowIso,
        createdAt: nowIso,
      };
    }

    const newEvidence: ProductEvidence = {
      id: `ev-${product.id}-${Date.now()}`,
      productId: product.id,
      uploadedBy: user.id,
      evidenceType: evidenceItem.evidenceType,
      label: evidenceItem.label,
      fileUrl: evidenceItem.fileUrl,
      fileHash,
      geoLat: evidenceItem.geoLat,
      geoLng: evidenceItem.geoLng,
      geoTagLabel: evidenceItem.geoTagLabel,
      capturedAt: nowIso,
      createdAt: nowIso,
    };

    if (!product.evidence) product.evidence = [];
    product.evidence.push(newEvidence);
    product.updatedAt = nowIso;

    await ProvenanceService.recordEvent({
      productId: product.id,
      actorId: user.id,
      actorName: user.fullName,
      actorRole: user.role,
      eventType: 'EVIDENCE_ADDED',
      metadata: {
        evidenceType: newEvidence.evidenceType,
        label: newEvidence.label,
        fileHash: newEvidence.fileHash,
      },
    });

    return newEvidence;
  }

  public static async listProducts(): Promise<Product[]> {
    if (isDbConnected()) {
      const res = await query(`${PRODUCT_SELECT_SQL} WHERE p.status != 'ARCHIVED' ORDER BY p.created_at DESC`);
      return hydratePgProducts(res.rows);
    }
    return Array.from(db.products.values()).filter((p) => p.status !== 'ARCHIVED');
  }
}
