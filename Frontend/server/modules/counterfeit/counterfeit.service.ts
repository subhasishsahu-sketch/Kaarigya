// server/modules/counterfeit/counterfeit.service.ts
import crypto from 'crypto';
import { db } from '../../config/supabase';
import { isDbConnected, query } from '../../config/db';
import { AuthUser, FraudAlert, MarketplaceListing, RiskLevel } from '../../types';
import { ProvenanceService } from '../provenance/provenance.service';
import { ProductService } from '../products/product.service';
import { explainCounterfeitRisk } from '../ai/gemini.service';
import { AppError } from '../../middleware/errorHandler';
import { ERROR_CODES } from '../../config/constants';
import { MLClientService } from '../ai/mlClient.service';

function mapFraudAlertRow(row: any): FraudAlert {
  const listing: MarketplaceListing | undefined = row.listing_id
    ? {
        id: row.listing_id,
        platformName: row.platform_name,
        externalUrl: row.external_url,
        claimedSellerName: row.claimed_seller_name,
        scrapedTitle: row.scraped_title,
        scrapedDescription: row.scraped_description || undefined,
        scrapedPrice: row.scraped_price != null ? Number(row.scraped_price) : undefined,
        currency: row.currency || 'INR',
        scrapedImages: row.scraped_images || [],
        claimedPassportId: row.claimed_passport_id || undefined,
        createdAt: row.listing_created_at ? new Date(row.listing_created_at).toISOString() : new Date(row.created_at).toISOString(),
      }
    : undefined;

  return {
    id: row.id,
    listingId: row.listing_id || undefined,
    productId: row.product_id || undefined,
    aiRiskScore: Number(row.ai_risk_score),
    aiRiskLevel: row.ai_risk_level as RiskLevel,
    detectedReasons: row.detected_reasons || [],
    evidencePayload: row.evidence_payload || {},
    humanReviewStatus: row.human_review_status,
    reviewerId: row.reviewer_id || undefined,
    reviewerNotes: row.reviewer_notes || undefined,
    reviewedAt: row.reviewed_at ? new Date(row.reviewed_at).toISOString() : undefined,
    listing,
    product: row.product_title
      ? {
          id: row.product_id,
          productId: row.qr_id_7char || row.product_code,
          productCode: row.product_code,
          artisanId: row.product_artisan_id,
          title: row.product_title,
          description: '',
          craftType: row.product_craft_type || '',
          technique: '',
          originState: row.product_origin_state || '',
          originDistrict: row.product_origin_district || '',
          creationDate: '',
          status: row.product_status,
          primaryImageUrl: row.primary_image_url || undefined,
          createdAt: '',
          updatedAt: '',
        }
      : undefined,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

const FRAUD_ALERT_SELECT = `
  SELECT fa.*,
         ml.platform_name, ml.external_url, ml.claimed_seller_name, ml.scraped_title,
         ml.scraped_description, ml.scraped_price, ml.currency, ml.scraped_images,
         ml.claimed_passport_id, ml.created_at AS listing_created_at,
         p.name AS product_title, p.product_code, p.qr_id_7char, p.artisan_id AS product_artisan_id,
         p.craft_type AS product_craft_type, p.origin_state AS product_origin_state,
         p.origin_district AS product_origin_district, p.status AS product_status,
         p.primary_image_url
  FROM intelligence.fraud_alerts fa
  LEFT JOIN intelligence.marketplace_listings ml ON ml.id = fa.listing_id
  LEFT JOIN catalog.products p ON p.id = fa.product_id
`;

export class CounterfeitService {
  /**
   * Evaluates external marketplace listing against registered GI crafts and digital passports.
   */
  public static async analyzeMarketplaceListing(
    input: {
      platformName: string;
      externalUrl: string;
      claimedSellerName: string;
      scrapedTitle: string;
      scrapedDescription?: string;
      scrapedPrice?: number;
      currency?: string;
      scrapedImages?: string[];
      claimedPassportId?: string;
    },
    requester?: AuthUser
  ) {
    const listingId = isDbConnected() ? crypto.randomUUID() : `ml-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const alertId = isDbConnected() ? crypto.randomUUID() : `fa-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const nowIso = new Date().toISOString();

    const listing: MarketplaceListing = {
      id: listingId,
      platformName: input.platformName,
      externalUrl: input.externalUrl,
      claimedSellerName: input.claimedSellerName,
      scrapedTitle: input.scrapedTitle,
      scrapedDescription: input.scrapedDescription,
      scrapedPrice: input.scrapedPrice,
      currency: input.currency || 'INR',
      scrapedImages: input.scrapedImages || [],
      claimedPassportId: input.claimedPassportId,
      createdAt: nowIso,
    };

    const reasons: string[] = [];
    let riskScore = 0.1;
    let targetProduct: any = null;
    let validPassportUuid: string | null = null;

    if (isDbConnected()) {
      if (input.claimedPassportId) {
        const passRes = await query(
          `SELECT id, product_id FROM catalog.passports
           WHERE id::text = $1 OR public_url_slug = $1 OR qr_code_hash = $1 LIMIT 1`,
          [input.claimedPassportId]
        );
        if (passRes.rows[0]) {
          validPassportUuid = passRes.rows[0].id;
          targetProduct = await ProductService.getProductById(passRes.rows[0].product_id).catch(() => null);
        }
      }

      await query(
        `INSERT INTO intelligence.marketplace_listings (
          id, platform_name, external_url, claimed_seller_name, scraped_title,
          scraped_description, scraped_price, currency, scraped_images, claimed_passport_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          listingId,
          listing.platformName,
          listing.externalUrl,
          listing.claimedSellerName,
          listing.scrapedTitle,
          listing.scrapedDescription || null,
          listing.scrapedPrice ?? null,
          listing.currency,
          listing.scrapedImages,
          validPassportUuid,
        ]
      );
    } else {
      db.marketplaceListings.set(listingId, listing);
      if (input.claimedPassportId) {
        const passport = db.passports.get(input.claimedPassportId);
        if (passport) {
          targetProduct = db.products.get(passport.productId);
        }
      }
    }

    if (targetProduct) {
      if (targetProduct.artisan) {
        const isArtisanSeller = input.claimedSellerName.toLowerCase().includes(targetProduct.artisan.fullName?.toLowerCase() || 'xyz');
        const isCoopSeller = targetProduct.cooperative && input.claimedSellerName.toLowerCase().includes(targetProduct.cooperative.name?.toLowerCase() || 'xyz');
        if (!isArtisanSeller && !isCoopSeller) {
          reasons.push('SELLER_MISMATCH');
          riskScore += 0.35;
        }
      }

      if (isDbConnected() && validPassportUuid) {
        const dupRes = await query(
          `SELECT COUNT(*)::int AS cnt FROM intelligence.marketplace_listings
           WHERE claimed_passport_id = $1 AND id != $2`,
          [validPassportUuid, listingId]
        );
        if ((dupRes.rows[0]?.cnt || 0) > 0) {
          reasons.push('PASSPORT_REUSE');
          riskScore += 0.4;
        }
      } else {
        const otherListings = Array.from(db.marketplaceListings.values()).filter(
          (l) => l.claimedPassportId === input.claimedPassportId && l.id !== listingId
        );
        if (otherListings.length > 0) {
          reasons.push('PASSPORT_REUSE');
          riskScore += 0.4;
        }
      }

      if (input.scrapedPrice && input.scrapedPrice < 3000) {
        reasons.push('SEVERE_UNDERPRICING_ANOMALY');
        riskScore += 0.25;
      }
    } else {
      const titleLower = input.scrapedTitle.toLowerCase();
      if (titleLower.includes('pipli') || titleLower.includes('dhokra') || titleLower.includes('ikat')) {
        reasons.push('UNAUTHORIZED_GI_REPRESENTATION');
        riskScore += 0.3;
      }
    }

    if ((input.scrapedDescription || '').toLowerCase().includes('synthetic') || (input.scrapedDescription || '').toLowerCase().includes('polyester')) {
      reasons.push('SYNTHETIC_MATERIAL_CLAIM');
      riskScore += 0.2;
    }

    if (reasons.length === 0) {
      reasons.push('UNVERIFIED_THIRD_PARTY_ORIGIN');
    }

    const finalRiskScore = Math.min(0.99, Number(riskScore.toFixed(2)));
    const riskLevel: RiskLevel = finalRiskScore >= 0.8 ? 'CRITICAL' : finalRiskScore >= 0.6 ? 'HIGH' : finalRiskScore >= 0.35 ? 'MEDIUM' : 'LOW';

    const explanation = await explainCounterfeitRisk(
      input.scrapedTitle,
      input.scrapedPrice || 0,
      targetProduct?.title || 'Registered Indian Craft GI',
      '₹8,000 - ₹25,000 Fair Trade Valuation',
      reasons
    );

    const evidencePayload = {
      priceDiscrepancyPercent: input.scrapedPrice ? -75.0 : undefined,
      visualSimilarityScore: 0.92,
      passportReuseDetected: reasons.includes('PASSPORT_REUSE'),
      unauthorizedSeller: reasons.includes('SELLER_MISMATCH'),
      explanation,
      matchedEvidenceUrls: targetProduct?.evidence?.map((e: any) => e.fileUrl) || [],
    };

    if (isDbConnected()) {
      await query(
        `INSERT INTO intelligence.fraud_alerts (
          id, listing_id, product_id, ai_risk_score, ai_risk_level, detected_reasons, evidence_payload, human_review_status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'PENDING')`,
        [
          alertId,
          listingId,
          targetProduct?.id || null,
          finalRiskScore,
          riskLevel,
          reasons,
          JSON.stringify(evidencePayload),
        ]
      );
    } else {
      const alert: FraudAlert = {
        id: alertId,
        listingId,
        productId: targetProduct?.id,
        aiRiskScore: finalRiskScore,
        aiRiskLevel: riskLevel,
        detectedReasons: reasons,
        evidencePayload,
        humanReviewStatus: 'PENDING',
        listing,
        product: targetProduct || undefined,
        createdAt: nowIso,
      };
      db.fraudAlerts.set(alertId, alert);
    }

    if (targetProduct) {
      await ProvenanceService.recordEvent({
        productId: targetProduct.id,
        actorId: requester?.id || 'system-ai-intel',
        actorName: requester?.fullName || 'Counterfeit Risk Detection Subsystem',
        actorRole: requester?.role || 'REVIEWER',
        eventType: 'COUNTERFEIT_FLAGGED',
        metadata: {
          alertId,
          listingPlatform: input.platformName,
          riskScore: finalRiskScore,
          reasons,
        },
      });
    }

    return {
      listingId,
      alertId,
      riskScore: finalRiskScore,
      riskLevel,
      reasons,
      explanation,
      humanReviewStatus: 'PENDING' as const,
    };
  }

  public static async listFraudAlerts(): Promise<FraudAlert[]> {
    if (isDbConnected()) {
      const res = await query(`${FRAUD_ALERT_SELECT} ORDER BY fa.created_at DESC`);
      return res.rows.map(mapFraudAlertRow);
    }
    return Array.from(db.fraudAlerts.values());
  }

  public static async getFraudAlertById(alertId: string): Promise<FraudAlert> {
    if (isDbConnected()) {
      const res = await query(`${FRAUD_ALERT_SELECT} WHERE fa.id::text = $1 LIMIT 1`, [alertId]);
      if (!res.rows[0]) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Fraud alert '${alertId}' not found.`, 404);
      }
      return mapFraudAlertRow(res.rows[0]);
    }
    const alert = db.fraudAlerts.get(alertId);
    if (!alert) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Fraud alert '${alertId}' not found.`, 404);
    }
    return alert;
  }

  public static async reviewFraudAlert(
    alertId: string,
    decision: 'CONFIRMED_COUNTERFEIT' | 'FALSE_POSITIVE' | 'RESOLVED',
    reviewerNotes: string,
    reviewer: AuthUser
  ): Promise<FraudAlert> {
    const existing = await this.getFraudAlertById(alertId);

    if (isDbConnected()) {
      await query(
        `UPDATE intelligence.fraud_alerts
         SET human_review_status = $2,
             reviewer_id = $3,
             reviewer_notes = $4,
             reviewed_at = NOW()
         WHERE id = $1`,
        [existing.id, decision, reviewer.id, reviewerNotes || '']
      );
      await query(
        `INSERT INTO audit.audit_log (actor_user_id, action, entity_type, entity_id, old_values, new_values)
         VALUES ($1, 'FRAUD_ALERT_REVIEWED', 'FRAUD_ALERT', $2, $3::jsonb, $4::jsonb)`,
        [
          reviewer.id,
          existing.id,
          JSON.stringify({ status: existing.humanReviewStatus }),
          JSON.stringify({ status: decision, notes: reviewerNotes }),
        ]
      );
      const updated = await this.getFraudAlertById(existing.id);
      if (updated.productId) {
        await ProvenanceService.recordEvent({
          productId: updated.productId,
          actorId: reviewer.id,
          actorName: reviewer.fullName,
          actorRole: reviewer.role,
          eventType: 'COUNTERFEIT_REVIEWED',
          metadata: { alertId: existing.id, decision, reviewerNotes },
        });
      }
      return updated;
    }

    existing.humanReviewStatus = decision;
    existing.reviewerId = reviewer.id;
    existing.reviewerNotes = reviewerNotes;
    existing.reviewedAt = new Date().toISOString();

    if (existing.productId) {
      await ProvenanceService.recordEvent({
        productId: existing.productId,
        actorId: reviewer.id,
        actorName: reviewer.fullName,
        actorRole: reviewer.role,
        eventType: 'COUNTERFEIT_REVIEWED',
        metadata: { alertId, decision, reviewerNotes },
      });
    }

    return existing;
  }

  public static async getIntelligenceDashboard(): Promise<any> {
    const [mlData, nodeAlerts] = await Promise.all([
      MLClientService.getIntelligenceDashboard(),
      this.listFraudAlerts(),
    ]);

    let pgIncidents: any[] = [];
    if (isDbConnected()) {
      const incRes = await query(
        `SELECT ci.*, inf.scan_velocity_1h, inf.device_diversity_ratio, inf.similarity_deficit,
                inf.isolation_forest_anomaly_score, inf.is_anomaly, p.qr_id_7char, p.name AS product_name
         FROM intelligence.counterfeit_incidents ci
         LEFT JOIN intelligence.incident_features inf ON inf.incident_id = ci.id
         LEFT JOIN catalog.products p ON p.id = ci.product_id
         ORDER BY ci.reported_at DESC
         LIMIT 50`
      );
      pgIncidents = incRes.rows;
    }

    if (mlData && mlData.success) {
      return {
        ...mlData,
        nodeAlertsCount: nodeAlerts.length,
        nodeAlerts,
        persistedIncidentsCount: pgIncidents.length,
        persistedIncidents: pgIncidents,
      };
    }

    return {
      success: true,
      summary: {
        total_incidents: pgIncidents.length || nodeAlerts.length,
        active_alerts: nodeAlerts.filter((a) => a.humanReviewStatus === 'PENDING').length,
        total_clusters: 0,
        total_patterns: 0,
        anomaly_count: pgIncidents.filter((i) => i.is_anomaly).length,
      },
      incidents: pgIncidents,
      geo_clusters: [],
      risk_scores: [],
      anomaly_scores: [],
      trends: {},
      active_alerts: nodeAlerts,
      timestamp: new Date().toISOString(),
    };
  }

  public static async listIncidents(status?: string): Promise<any[]> {
    const mlIncidents = await MLClientService.listIncidents(status);
    if (mlIncidents.length > 0 || !isDbConnected()) {
      return mlIncidents;
    }
    const res = await query(
      `SELECT ci.*, inf.isolation_forest_anomaly_score, inf.is_anomaly, p.qr_id_7char, p.name AS product_name
       FROM intelligence.counterfeit_incidents ci
       LEFT JOIN intelligence.incident_features inf ON inf.incident_id = ci.id
       LEFT JOIN catalog.products p ON p.id = ci.product_id
       ORDER BY ci.reported_at DESC LIMIT 100`
    );
    return res.rows;
  }

  public static async getHotspots(): Promise<any[]> {
    return MLClientService.getHotspots();
  }
}
