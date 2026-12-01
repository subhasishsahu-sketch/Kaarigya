// server/modules/provenance/provenance.service.ts
import crypto from 'crypto';
import { db } from '../../config/supabase';
import { isDbConnected, query } from '../../config/db';
import { ProvenanceEvent, ProvenanceEventType, UserRole } from '../../types';
import { GENESIS_PREVIOUS_HASH } from '../../config/constants';
import { computeEventHash, verifyProvenanceChain } from '../../utils/cryptoHash';

const ANONYMOUS_BUYER_UUID = '00000000-0000-4000-8000-000000000001';
const SYSTEM_INTEL_UUID = '00000000-0000-4000-8000-000000000002';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveActorUuid(actorId: string): string {
  if (UUID_REGEX.test(actorId)) return actorId;
  if (actorId.includes('intel')) return SYSTEM_INTEL_UUID;
  return ANONYMOUS_BUYER_UUID;
}

export class ProvenanceService {
  /**
   * Appends an immutable cryptographic event to the product's provenance chain.
   */
  public static async recordEvent(params: {
    productId: string;
    actorId: string;
    actorName?: string;
    actorRole?: UserRole;
    eventType: ProvenanceEventType;
    metadata: Record<string, any>;
  }): Promise<ProvenanceEvent> {
    const { productId, actorId, actorName, actorRole, eventType, metadata } = params;
    const timestamp = new Date().toISOString();

    if (isDbConnected()) {
      const resolvedActorId = resolveActorUuid(actorId);
      const prevRes = await query(
        `SELECT entry_hash FROM audit.provenance_ledger
         WHERE product_id = $1
         ORDER BY recorded_at DESC, id DESC
         LIMIT 1`,
        [productId]
      );
      const previousEventHash = prevRes.rows[0]?.entry_hash || GENESIS_PREVIOUS_HASH;
      const currentEventHash = computeEventHash(
        previousEventHash,
        productId,
        eventType,
        resolvedActorId,
        timestamp,
        metadata
      );
      const eventId = crypto.randomUUID();

      await query(
        `INSERT INTO audit.provenance_ledger (
          id, product_id, event_name, actor_id, actor_name, actor_role,
          event_payload, previous_entry_hash, entry_hash, recorded_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)`,
        [
          eventId,
          productId,
          eventType,
          resolvedActorId,
          actorName || 'Authorized System Entity',
          actorRole || 'ADMIN',
          JSON.stringify(metadata || {}),
          previousEventHash,
          currentEventHash,
          timestamp,
        ]
      );

      await query(
        `UPDATE catalog.passports
         SET latest_event_hash = $2, updated_at = NOW()
         WHERE product_id = $1`,
        [productId, currentEventHash]
      ).catch(() => {});

      return {
        id: eventId,
        productId,
        actorId: resolvedActorId,
        actorName: actorName || 'Authorized System Entity',
        actorRole: actorRole || 'ADMIN',
        eventType,
        timestamp,
        metadata,
        previousEventHash,
        currentEventHash,
      };
    }

    // In-memory fallback
    const productEvents = db.provenanceEvents
      .filter((e) => e.productId === productId)
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    const previousEvent = productEvents.length > 0 ? productEvents[productEvents.length - 1] : null;
    const previousEventHash = previousEvent ? previousEvent.currentEventHash : GENESIS_PREVIOUS_HASH;
    const currentEventHash = computeEventHash(
      previousEventHash,
      productId,
      eventType,
      actorId,
      timestamp,
      metadata
    );

    const event: ProvenanceEvent = {
      id: `ev-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      productId,
      actorId,
      actorName: actorName || 'Authorized System Entity',
      actorRole: actorRole || 'ADMIN',
      eventType,
      timestamp,
      metadata,
      previousEventHash,
      currentEventHash,
    };

    db.provenanceEvents.push(event);

    const passport = Array.from(db.passports.values()).find((p) => p.productId === productId);
    if (passport) {
      passport.latestEventHash = currentEventHash;
      passport.updatedAt = timestamp;
    }

    return event;
  }

  /**
   * Retrieves full chronological provenance events for a product and performs a cryptographic chain audit.
   */
  public static async getProductProvenance(productId: string): Promise<{
    productId: string;
    totalEvents: number;
    isChainValid: boolean;
    brokenIndex?: number;
    events: ProvenanceEvent[];
  }> {
    if (isDbConnected()) {
      let resolvedId = productId;
      if (!UUID_REGEX.test(productId)) {
        const lookup = await query(
          `SELECT id FROM catalog.products WHERE UPPER(qr_id_7char) = UPPER($1) OR UPPER(product_code) = UPPER($1) LIMIT 1`,
          [productId]
        );
        if (lookup.rows[0]?.id) {
          resolvedId = lookup.rows[0].id;
        } else {
          return { productId, totalEvents: 0, isChainValid: true, events: [] };
        }
      }

      const res = await query(
        `SELECT id, product_id, event_name, actor_id, actor_name, actor_role,
                event_payload, previous_entry_hash, entry_hash, recorded_at
         FROM audit.provenance_ledger
         WHERE product_id = $1
         ORDER BY recorded_at ASC, id ASC`,
        [resolvedId]
      );

      const events: ProvenanceEvent[] = res.rows.map((r) => ({
        id: r.id,
        productId: r.product_id,
        actorId: r.actor_id,
        actorName: r.actor_name || 'Authorized System Entity',
        actorRole: (r.actor_role || 'ADMIN') as UserRole,
        eventType: r.event_name as ProvenanceEventType,
        timestamp: new Date(r.recorded_at).toISOString(),
        metadata: r.event_payload || {},
        previousEventHash: r.previous_entry_hash,
        currentEventHash: r.entry_hash,
      }));

      const audit = verifyProvenanceChain(events);
      return {
        productId: resolvedId,
        totalEvents: events.length,
        isChainValid: audit.isValid,
        brokenIndex: audit.brokenIndex,
        events,
      };
    }

    const events = db.provenanceEvents
      .filter((e) => e.productId === productId)
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    const audit = verifyProvenanceChain(events);

    return {
      productId,
      totalEvents: events.length,
      isChainValid: audit.isValid,
      brokenIndex: audit.brokenIndex,
      events,
    };
  }
}
