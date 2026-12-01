// server/modules/verification/verification.service.ts
import crypto from 'crypto';
import { db } from '../../config/supabase';
import { isDbConnected, query } from '../../config/db';
import { AuthUser, TrustScore, VerificationDecision } from '../../types';
import { ProvenanceService } from '../provenance/provenance.service';
import { ProductService } from '../products/product.service';
import { ArtisanService } from '../artisans/artisan.service';
import { matchPhysicalProduct, PhysicalMatchResult } from '../ai/visionMatcher.service';
import { AppError } from '../../middleware/errorHandler';
import { ERROR_CODES, TRUST_WEIGHTS } from '../../config/constants';

export class VerificationService {
  /**
   * Evaluates and records a formal cooperative or expert review decision on a handicraft product.
   */
  public static async verifyProduct(
    productId: string,
    input: {
      decision: VerificationDecision;
      notes?: string;
      checklist?: Record<string, boolean>;
    },
    verifier: AuthUser
  ): Promise<{
    verificationId: string;
    productStatus: string;
    trustScore: TrustScore;
  }> {
    const product = await ProductService.getProductById(productId, verifier);

    // PRD Rule 5: Cooperative scope enforcement
    if (
      verifier.role === 'COOPERATIVE' &&
      product.cooperativeId &&
      product.cooperativeId !== verifier.id &&
      product.cooperativeId !== verifier.cooperativeId
    ) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN,
        'You can only verify products belonging to artisans in your Cooperative.',
        403
      );
    }

    const verificationId = isDbConnected()
      ? crypto.randomUUID()
      : `ver-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    let nextStatus = product.status;
    if (input.decision === 'APPROVED') {
      nextStatus = 'VERIFIED';
    } else if (input.decision === 'REJECTED') {
      nextStatus = 'DISPUTED';
    }

    if (isDbConnected()) {
      await query(
        `UPDATE catalog.products SET status = $2, updated_at = NOW() WHERE id = $1`,
        [product.id, nextStatus]
      );
      await query(
        `INSERT INTO audit.audit_log (actor_user_id, action, entity_type, entity_id, new_values)
         VALUES ($1, 'PRODUCT_VERIFICATION', 'PRODUCT', $2, $3::jsonb)`,
        [verifier.id, product.id, JSON.stringify({ decision: input.decision, notes: input.notes })]
      );
    } else {
      product.status = nextStatus;
      product.updatedAt = new Date().toISOString();
    }

    const trustScore = await this.calculateTrustScore(product.id, input.decision);

    await ProvenanceService.recordEvent({
      productId: product.id,
      actorId: verifier.id,
      actorName: verifier.fullName,
      actorRole: verifier.role,
      eventType: verifier.role === 'COOPERATIVE' ? 'COOPERATIVE_VERIFIED' : 'PRODUCT_VERIFIED',
      metadata: {
        decision: input.decision,
        notes: input.notes,
        checklist: input.checklist,
        trustScore: trustScore.compositeScore,
      },
    });

    return {
      verificationId,
      productStatus: nextStatus,
      trustScore,
    };
  }

  /**
   * Computes an evidence-grounded Trust Score between 0.00 and 1.00.
   */
  public static async calculateTrustScore(
    productId: string,
    recentDecision?: VerificationDecision
  ): Promise<TrustScore> {
    const product = await ProductService.getProductById(productId);
    const artisan = await ArtisanService.getArtisanById(product.artisanId);
    const evidenceCount = product.evidence?.length || 0;
    const provenanceAudit = await ProvenanceService.getProductProvenance(product.id);

    const artisanFactor = artisan?.verificationStatus === 'VERIFIED'
      ? (artisan.giAuthorizedNo ? 1.0 : 0.9)
      : artisan?.verificationStatus === 'PENDING' ? 0.6 : 0.2;

    const coopFactor = product.cooperative ? 0.98 : 0.6;
    const evidenceFactor = Math.min(1.0, 0.4 + evidenceCount * 0.25);
    const provenanceFactor = provenanceAudit.isChainValid
      ? Math.min(1.0, 0.6 + provenanceAudit.totalEvents * 0.1)
      : 0.1;

    const compositeScore = Number(
      (
        artisanFactor * TRUST_WEIGHTS.ARTISAN_VERIFICATION +
        coopFactor * TRUST_WEIGHTS.COOPERATIVE_AUDIT +
        evidenceFactor * TRUST_WEIGHTS.EVIDENCE_INTEGRITY +
        provenanceFactor * TRUST_WEIGHTS.PROVENANCE_HISTORY
      ).toFixed(2)
    );

    if (isDbConnected()) {
      const res = await query(
        `INSERT INTO catalog.trust_scores (
          product_id, composite_score, artisan_factor, coop_factor, evidence_factor, provenance_factor, calculated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (product_id) DO UPDATE SET
          composite_score = EXCLUDED.composite_score,
          artisan_factor = EXCLUDED.artisan_factor,
          coop_factor = EXCLUDED.coop_factor,
          evidence_factor = EXCLUDED.evidence_factor,
          provenance_factor = EXCLUDED.provenance_factor,
          calculated_at = NOW()
        RETURNING *`,
        [
          product.id,
          compositeScore,
          Number(artisanFactor.toFixed(2)),
          Number(coopFactor.toFixed(2)),
          Number(evidenceFactor.toFixed(2)),
          Number(provenanceFactor.toFixed(2)),
        ]
      );
      const r = res.rows[0];
      return {
        id: r.id,
        productId: r.product_id,
        compositeScore: Number(r.composite_score),
        artisanFactor: Number(r.artisan_factor),
        coopFactor: Number(r.coop_factor),
        evidenceFactor: Number(r.evidence_factor),
        provenanceFactor: Number(r.provenance_factor),
        calculatedAt: new Date(r.calculated_at).toISOString(),
      };
    }

    const trustScore: TrustScore = {
      id: `ts-${product.id}`,
      productId: product.id,
      compositeScore,
      artisanFactor: Number(artisanFactor.toFixed(2)),
      coopFactor: Number(coopFactor.toFixed(2)),
      evidenceFactor: Number(evidenceFactor.toFixed(2)),
      provenanceFactor: Number(provenanceFactor.toFixed(2)),
      calculatedAt: new Date().toISOString(),
    };
    db.trustScores.set(product.id, trustScore);
    return trustScore;
  }

  /**
   * Physical Product Verification Endpoint (Strict 1:1 Targeted Authentication)
   */
  public static async physicalCheck(
    productIdOrCode: string,
    imageBase64OrUrl: string,
    locationMeta?: { latitude?: number; longitude?: number; city?: string; state?: string; country?: string },
    user?: AuthUser
  ): Promise<PhysicalMatchResult> {
    const product = await ProductService.getProductBy7CharId(productIdOrCode).catch(async () => {
      return ProductService.getProductById(productIdOrCode, user);
    });

    const registeredEvidence = (product.evidence || []).map((e) => ({
      id: e.id,
      label: e.label,
      fileUrl: e.fileUrl,
      fileHash: e.fileHash,
    }));

    // Always pass the authoritative 7-char QR/Product ID to Python 1:1 ML engine
    const startedAt = new Date().toISOString();
    const result = await matchPhysicalProduct(
      product.productId,
      imageBase64OrUrl,
      registeredEvidence,
      locationMeta
    );
    const completedAt = new Date().toISOString();

    const scanDecision: 'AUTHENTIC' | 'SUSPICIOUS' | 'INSUFFICIENT_EVIDENCE' =
      result.finalResult === 'AUTHENTIC'
        ? 'AUTHENTIC'
        : result.finalResult === 'INSUFFICIENT_EVIDENCE'
        ? 'INSUFFICIENT_EVIDENCE'
        : 'SUSPICIOUS';

    // Persist Layer 1 scan + metrics to PostgreSQL (even when INSUFFICIENT_EVIDENCE)
    let persistedScanId: string | null = null;
    if (isDbConnected() && result.status !== 'ERROR') {
      try {
        persistedScanId = crypto.randomUUID();
        await query(
          `INSERT INTO authentication.authentication_scans (
            id, submitted_qr_id, product_id, decision, reason_codes, started_at, completed_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            persistedScanId,
            product.productId.slice(0, 7),
            product.id,
            scanDecision,
            result.reasonCodes || [],
            startedAt,
            completedAt,
          ]
        );

        await query(
          `INSERT INTO authentication.verification_metrics (
            scan_id, ransac_inliers, inlier_ratio, reprojection_error, ssim_score,
            gradient_similarity, ncc_score, physical_similarity, hard_threshold_passed, ml_probability
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            persistedScanId,
            result.metrics?.ransacInliers ?? 0,
            result.metrics?.inlierRatio ?? 0,
            result.metrics?.reprojectionError ?? 100,
            result.metrics?.ssimScore ?? 0,
            result.metrics?.gradientSimilarity ?? 0,
            result.metrics?.nccScore ?? 0,
            result.physicalScore ?? Math.round((result.similarityScore || 0) * 100),
            Boolean(result.metrics?.hardThresholdPassed),
            result.metrics?.mlProbability ?? result.similarityScore ?? 0,
          ]
        );
      } catch (dbErr: any) {
        console.warn('[Verification] Failed to persist Layer 1 scan metrics:', dbErr.message);
      }
    }

    // Record provenance ledger ONLY for decisive AUTHENTIC or SUSPICIOUS outcomes (not ERROR / INSUFFICIENT_EVIDENCE)
    if (result.status !== 'ERROR' && scanDecision !== 'INSUFFICIENT_EVIDENCE') {
      await ProvenanceService.recordEvent({
        productId: product.id,
        actorId: user?.id || 'buyer-anonymous',
        actorName: user?.fullName || 'Customer / Buyer App',
        actorRole: user?.role || 'BUYER',
        eventType: scanDecision === 'AUTHENTIC' ? 'PHYSICAL_VERIFIED' : 'COUNTERFEIT_FLAGGED',
        metadata: {
          similarityScore: result.similarityScore,
          decision: result.decision || result.status,
          ransacInliers: result.metrics?.ransacInliers,
          lbpSimilarity: result.metrics?.lbpSimilarity,
          glcmSimilarity: result.metrics?.glcmSimilarity,
          sha256Verified: result.digitalIdentity?.sha256Integrity,
          location: locationMeta,
        },
      });
    }

    // PRD Rule 4 & TRD §8: Layer 2 triggers ONLY on SUSPICIOUS / COUNTERFEIT (never on INSUFFICIENT_EVIDENCE or ERROR)
    if (scanDecision === 'SUSPICIOUS' && result.status !== 'ERROR') {
      const incidentType = result.reasonCodes?.includes('HASH_MISMATCH')
        ? 'QR_CLONE_DETECTED'
        : 'TEXTURE_MISMATCH';

      if (isDbConnected() && persistedScanId) {
        try {
          const incidentId = crypto.randomUUID();
          const l2Inc = result.layer2Incident?.new_incident || result.layer2Incident?.incident;
          const anom = result.layer2Incident?.anomaly_detection;
          const hasGps = locationMeta?.latitude != null && locationMeta?.longitude != null;

          await query(
            `INSERT INTO intelligence.counterfeit_incidents (
              id, scan_id, product_id, incident_type, geo_lat, geo_lng, location_source, external_incident_code
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              incidentId,
              persistedScanId,
              product.id,
              incidentType,
              locationMeta?.latitude ?? null,
              locationMeta?.longitude ?? null,
              hasGps ? 'USER_PROVIDED' : null,
              l2Inc?.incident_id || null,
            ]
          );

          await query(
            `INSERT INTO intelligence.incident_features (
              incident_id, scan_velocity_1h, device_diversity_ratio, similarity_deficit,
              isolation_forest_anomaly_score, is_anomaly
            ) VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              incidentId,
              anom?.scan_velocity_1h ?? 1,
              anom?.device_diversity_ratio ?? 1.0,
              anom?.similarity_deficit ?? Number(((1 - (result.similarityScore || 0)) * 100).toFixed(2)),
              anom?.isolation_forest_anomaly_score ?? null,
              Boolean(anom?.is_anomaly),
            ]
          );

          await query(
            `INSERT INTO intelligence.fraud_alerts (
              id, product_id, ai_risk_score, ai_risk_level, detected_reasons, evidence_payload, human_review_status
            ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'PENDING')`,
            [
              crypto.randomUUID(),
              product.id,
              Number((1 - (result.similarityScore || 0)).toFixed(2)),
              result.riskLevel || 'HIGH',
              result.reasonCodes?.length
                ? result.reasonCodes
                : ['PHYSICAL_TEXTURE_ANOMALY', 'RANSAC_HOMOGRAPHY_REJECTION'],
              JSON.stringify({
                visualSimilarityScore: result.similarityScore,
                explanation: result.explanation,
                matchedEvidenceUrls: registeredEvidence.map((e) => e.fileUrl),
                scanId: persistedScanId,
              }),
            ]
          );
        } catch (l2Err: any) {
          console.warn('[Verification] Failed to persist Layer 2 incident/alert:', l2Err.message);
        }
      } else {
        const alertId = `fa-phys-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
        db.fraudAlerts.set(alertId, {
          id: alertId,
          productId: product.id,
          aiRiskScore: Number((1 - result.similarityScore).toFixed(2)),
          aiRiskLevel: result.riskLevel || 'HIGH',
          detectedReasons: ['PHYSICAL_TEXTURE_ANOMALY', 'GEOMETRIC_ALIGNMENT_FAILURE', 'RANSAC_HOMOGRAPHY_REJECTION'],
          evidencePayload: {
            visualSimilarityScore: result.similarityScore,
            explanation: result.explanation,
            matchedEvidenceUrls: registeredEvidence.map((e) => e.fileUrl),
          },
          humanReviewStatus: 'PENDING',
          product,
          createdAt: new Date().toISOString(),
        });
      }
    }

    return result;
  }

  /**
   * 1:N Physical Verification Endpoint (Discovery mode)
   */
  public static async physicalCheck1ToN(
    imageBase64OrUrl: string,
    locationMeta?: { latitude?: number; longitude?: number; city?: string; state?: string; country?: string },
    user?: AuthUser
  ): Promise<PhysicalMatchResult> {
    return matchPhysicalProduct('1-to-n-query', imageBase64OrUrl, [], locationMeta);
  }
}
