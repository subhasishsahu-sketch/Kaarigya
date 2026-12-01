// server/modules/compensation/compensation.service.ts
import crypto from 'crypto';
import { db } from '../../config/supabase';
import { isDbConnected, query } from '../../config/db';
import { CompensationRecord, AuthUser } from '../../types';
import { ProvenanceService } from '../provenance/provenance.service';
import { ProductService } from '../products/product.service';
import { AppError } from '../../middleware/errorHandler';
import { ERROR_CODES } from '../../config/constants';

function mapCompRow(row: any): CompensationRecord {
  return {
    id: row.id,
    productId: row.product_id,
    grossSaleAmount: Number(row.gross_sale_amount),
    artisanPayout: Number(row.artisan_payout),
    cooperativeFee: Number(row.cooperative_fee),
    logisticsMaterials: Number(row.logistics_materials),
    platformFee: Number(row.platform_fee),
    currency: row.currency || 'INR',
    payoutStatus: row.payout_status,
    disbursementTxId: row.disbursement_tx_id || undefined,
    disbursedAt: row.disbursed_at ? new Date(row.disbursed_at).toISOString() : undefined,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export class CompensationService {
  /**
   * Records a fair-trade transaction split for a sold craft product.
   */
  public static async recordSale(
    productId: string,
    input: {
      grossSaleAmount: number;
      artisanPayoutPercent?: number;
      cooperativeFeePercent?: number;
      logisticsMaterialsPercent?: number;
      platformFeePercent?: number;
      currency?: string;
      disbursementTxId?: string;
    },
    user: AuthUser
  ): Promise<CompensationRecord> {
    const product = await ProductService.getProductById(productId, user);

    // PRD Rule 5: Cooperative scope enforcement
    if (
      user.role === 'COOPERATIVE' &&
      product.cooperativeId &&
      product.cooperativeId !== user.id &&
      product.cooperativeId !== user.cooperativeId
    ) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN,
        'You can only manage compensation for products belonging to your Cooperative.',
        403
      );
    }

    const gross = input.grossSaleAmount;
    const artPct = (input.artisanPayoutPercent ?? 80) / 100;
    const coopPct = (input.cooperativeFeePercent ?? 10) / 100;
    const logPct = (input.logisticsMaterialsPercent ?? 7) / 100;
    const platPct = (input.platformFeePercent ?? 3) / 100;

    const artisanPayout = Number((gross * artPct).toFixed(2));
    const cooperativeFee = Number((gross * coopPct).toFixed(2));
    const logisticsMaterials = Number((gross * logPct).toFixed(2));
    const platformFee = Number((gross * platPct).toFixed(2));
    const payoutStatus = input.disbursementTxId ? 'DISBURSED' : 'ESCROWED';
    const disbursedAt = input.disbursementTxId ? new Date().toISOString() : null;

    let record: CompensationRecord;

    if (isDbConnected()) {
      const res = await query(
        `INSERT INTO trust.compensation_records (
          id, product_id, gross_sale_amount, artisan_payout, cooperative_fee,
          logistics_materials, platform_fee, currency, payout_status, disbursement_tx_id, disbursed_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (product_id) DO UPDATE SET
          gross_sale_amount = EXCLUDED.gross_sale_amount,
          artisan_payout = EXCLUDED.artisan_payout,
          cooperative_fee = EXCLUDED.cooperative_fee,
          logistics_materials = EXCLUDED.logistics_materials,
          platform_fee = EXCLUDED.platform_fee,
          payout_status = EXCLUDED.payout_status,
          disbursement_tx_id = COALESCE(EXCLUDED.disbursement_tx_id, trust.compensation_records.disbursement_tx_id),
          disbursed_at = COALESCE(EXCLUDED.disbursed_at, trust.compensation_records.disbursed_at)
        RETURNING *`,
        [
          crypto.randomUUID(),
          product.id,
          gross,
          artisanPayout,
          cooperativeFee,
          logisticsMaterials,
          platformFee,
          input.currency || 'INR',
          payoutStatus,
          input.disbursementTxId || null,
          disbursedAt,
        ]
      );
      await query(`UPDATE catalog.products SET status = 'SOLD', updated_at = NOW() WHERE id = $1`, [product.id]);
      record = mapCompRow(res.rows[0]);
    } else {
      record = {
        id: `cr-${product.id}`,
        productId: product.id,
        grossSaleAmount: gross,
        artisanPayout,
        cooperativeFee,
        logisticsMaterials,
        platformFee,
        currency: input.currency || 'INR',
        payoutStatus,
        disbursementTxId: input.disbursementTxId,
        disbursedAt: disbursedAt || undefined,
        createdAt: new Date().toISOString(),
      };
      db.compensationRecords.set(product.id, record);
      product.status = 'SOLD';
    }

    await ProvenanceService.recordEvent({
      productId: product.id,
      actorId: user.id,
      actorName: user.fullName,
      actorRole: user.role,
      eventType: 'PRODUCT_SOLD',
      metadata: {
        grossSaleAmount: record.grossSaleAmount,
        artisanPayout: record.artisanPayout,
        cooperativeFee: record.cooperativeFee,
        payoutStatus: record.payoutStatus,
      },
    });

    return record;
  }

  /**
   * Retrieves transparent compensation record for a craft product.
   */
  public static async getCompensation(productId: string): Promise<CompensationRecord> {
    if (isDbConnected()) {
      const product = await ProductService.getProductById(productId);
      const res = await query(
        `SELECT * FROM trust.compensation_records WHERE product_id = $1 LIMIT 1`,
        [product.id]
      );
      if (!res.rows[0]) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Compensation record for product '${productId}' was not found.`, 404);
      }
      return mapCompRow(res.rows[0]);
    }

    const record = db.compensationRecords.get(productId);
    if (!record) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Compensation record for product '${productId}' was not found.`, 404);
    }
    return record;
  }
}
