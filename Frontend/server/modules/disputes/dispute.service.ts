// server/modules/disputes/dispute.service.ts
import crypto from 'crypto';
import { db } from '../../config/supabase';
import { isDbConnected, query } from '../../config/db';
import { Dispute, DisputeReason, AuthUser } from '../../types';
import { ProvenanceService } from '../provenance/provenance.service';
import { ProductService } from '../products/product.service';
import { AppError } from '../../middleware/errorHandler';
import { ERROR_CODES } from '../../config/constants';

function mapDisputeRow(row: any): Dispute {
  return {
    id: row.id,
    productId: row.product_id,
    initiatorId: row.initiator_id,
    initiatorName: row.initiator_name || undefined,
    reason: row.reason as DisputeReason,
    description: row.description,
    evidenceUrls: row.evidence_urls || [],
    status: row.status,
    resolutionNotes: row.resolution_notes || undefined,
    resolvedBy: row.resolved_by || undefined,
    resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : undefined,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export class DisputeService {
  /**
   * Lodges a formal dispute on a product authenticity claim or compensation violation.
   */
  public static async createDispute(
    input: {
      productId: string;
      reason: DisputeReason;
      description: string;
      evidenceUrls?: string[];
    },
    user: AuthUser
  ): Promise<Dispute> {
    const product = await ProductService.getProductById(input.productId, user);
    const disputeId = isDbConnected()
      ? crypto.randomUUID()
      : `disp-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    let dispute: Dispute;

    if (isDbConnected()) {
      const res = await query(
        `INSERT INTO trust.disputes (
          id, product_id, initiator_id, initiator_name, reason, description, evidence_urls, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'OPEN')
        RETURNING *`,
        [
          disputeId,
          product.id,
          user.id,
          user.fullName,
          input.reason,
          input.description,
          input.evidenceUrls || [],
        ]
      );
      await query(`UPDATE catalog.products SET status = 'DISPUTED', updated_at = NOW() WHERE id = $1`, [product.id]);
      dispute = mapDisputeRow(res.rows[0]);
    } else {
      dispute = {
        id: disputeId,
        productId: product.id,
        initiatorId: user.id,
        initiatorName: user.fullName,
        reason: input.reason,
        description: input.description,
        evidenceUrls: input.evidenceUrls || [],
        status: 'OPEN',
        createdAt: new Date().toISOString(),
      };
      db.disputes.set(disputeId, dispute);
      product.status = 'DISPUTED';
    }

    await ProvenanceService.recordEvent({
      productId: product.id,
      actorId: user.id,
      actorName: user.fullName,
      actorRole: user.role,
      eventType: 'DISPUTE_CREATED',
      metadata: {
        disputeId,
        reason: input.reason,
        description: input.description,
      },
    });

    return dispute;
  }

  public static async listDisputes(): Promise<Dispute[]> {
    if (isDbConnected()) {
      const res = await query(`SELECT * FROM trust.disputes ORDER BY created_at DESC`);
      return res.rows.map(mapDisputeRow);
    }
    return Array.from(db.disputes.values());
  }

  /**
   * Resolves an open dispute with authorized tribunal notes.
   */
  public static async resolveDispute(
    disputeId: string,
    input: {
      resolutionStatus: 'RESOLVED_VALID' | 'RESOLVED_REJECTED';
      notes: string;
    },
    resolver: AuthUser
  ): Promise<Dispute> {
    let dispute: Dispute | undefined;

    if (isDbConnected()) {
      const existing = await query(`SELECT * FROM trust.disputes WHERE id::text = $1 LIMIT 1`, [disputeId]);
      if (!existing.rows[0]) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Dispute '${disputeId}' not found.`, 404);
      }
      dispute = mapDisputeRow(existing.rows[0]);

      const product = await ProductService.getProductById(dispute.productId, resolver).catch(() => null);
      if (
        resolver.role === 'COOPERATIVE' &&
        product?.cooperativeId &&
        product.cooperativeId !== resolver.id &&
        product.cooperativeId !== resolver.cooperativeId
      ) {
        throw new AppError(ERROR_CODES.FORBIDDEN, 'You can only resolve disputes for your Cooperative.', 403);
      }

      const res = await query(
        `UPDATE trust.disputes
         SET status = $2,
             resolution_notes = $3,
             resolved_by = $4,
             resolved_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [dispute.id, input.resolutionStatus, input.notes, resolver.id]
      );
      const nextProdStatus = input.resolutionStatus === 'RESOLVED_VALID' ? 'ACTIVE' : 'DISPUTED';
      await query(`UPDATE catalog.products SET status = $2, updated_at = NOW() WHERE id = $1`, [
        dispute.productId,
        nextProdStatus,
      ]);
      await query(
        `INSERT INTO audit.audit_log (actor_user_id, action, entity_type, entity_id, new_values)
         VALUES ($1, 'DISPUTE_RESOLVED', 'DISPUTE', $2, $3::jsonb)`,
        [resolver.id, dispute.id, JSON.stringify({ resolutionStatus: input.resolutionStatus, notes: input.notes })]
      );
      dispute = mapDisputeRow(res.rows[0]);
    } else {
      dispute = db.disputes.get(disputeId);
      if (!dispute) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Dispute '${disputeId}' not found.`, 404);
      }
      dispute.status = input.resolutionStatus;
      dispute.resolutionNotes = input.notes;
      dispute.resolvedBy = resolver.id;
      dispute.resolvedAt = new Date().toISOString();

      const product = db.products.get(dispute.productId);
      if (product) {
        product.status = input.resolutionStatus === 'RESOLVED_VALID' ? 'ACTIVE' : 'DISPUTED';
      }
    }

    await ProvenanceService.recordEvent({
      productId: dispute.productId,
      actorId: resolver.id,
      actorName: resolver.fullName,
      actorRole: resolver.role,
      eventType: 'DISPUTE_RESOLVED',
      metadata: {
        disputeId: dispute.id,
        resolutionStatus: input.resolutionStatus,
        notes: input.notes,
      },
    });

    return dispute;
  }
}
