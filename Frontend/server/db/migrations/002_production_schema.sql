-- Migration: 002_production_schema.sql
-- Kalakriti (Kaarigya) — Production Database Schema (Workflow/Data Base.md + Domain Extensions)
-- Idempotent & PostGIS-optional (runs cleanly on Supabase Cloud PostgreSQL and local PostgreSQL 16+).

-- 1. Extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
DO $$ BEGIN
  CREATE EXTENSION IF NOT EXISTS "citext";
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'citext extension unavailable; continuing with case-normalized TEXT';
END $$;

DO $$ BEGIN
  CREATE EXTENSION IF NOT EXISTS "postgis";
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'PostGIS extension unavailable; continuing with numeric lat/lng + JSONB geometry columns';
END $$;

-- 2. Domain Schemas
CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS trust;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS authentication;
CREATE SCHEMA IF NOT EXISTS intelligence;
CREATE SCHEMA IF NOT EXISTS audit;

-- 3. Enums (Idempotent)
DO $$ BEGIN
  CREATE TYPE identity.user_status AS ENUM ('ACTIVE', 'SUSPENDED', 'DEACTIVATED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE trust.verification_status AS ENUM ('PENDING', 'VERIFIED', 'REJECTED', 'REVOKED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE catalog.product_status AS ENUM (
    'DRAFT', 'SUBMITTED', 'REGISTERED', 'VERIFIED', 'ACTIVE', 'SOLD', 'DISPUTED', 'FLAGGED', 'ARCHIVED'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE catalog.roi_feature_type AS ENUM ('KEYPOINT_RICH', 'LOW_FEATURE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE catalog.qr_status AS ENUM ('PENDING_ACTIVATION', 'ACTIVE', 'REVOKED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE authentication.scan_decision AS ENUM ('AUTHENTIC', 'SUSPICIOUS', 'INSUFFICIENT_EVIDENCE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE intelligence.incident_type AS ENUM ('TEXTURE_MISMATCH', 'QR_CLONE_DETECTED', 'UNREGISTERED_TAG');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE intelligence.location_source AS ENUM ('USER_PROVIDED', 'IP_ESTIMATED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE intelligence.risk_level AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- =============================================================================
-- 4. IDENTITY DOMAIN
-- =============================================================================

CREATE TABLE IF NOT EXISTS identity.users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT UNIQUE NOT NULL,
    phone VARCHAR(32) UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL DEFAULT '',
    role VARCHAR(50) NOT NULL DEFAULT 'BUYER',
    status identity.user_status NOT NULL DEFAULT 'ACTIVE',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_login_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_identity_users_email_lower
  ON identity.users (LOWER(email));

CREATE TABLE IF NOT EXISTS identity.roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(50) UNIQUE NOT NULL,
    name VARCHAR(100) NOT NULL,
    description TEXT
);

CREATE TABLE IF NOT EXISTS identity.user_roles (
    user_id UUID NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
    role_id UUID NOT NULL REFERENCES identity.roles(id) ON DELETE RESTRICT,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (user_id, role_id)
);

CREATE TABLE IF NOT EXISTS identity.sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
    refresh_token_hash CHAR(64) UNIQUE NOT NULL,
    user_agent TEXT,
    ip_address INET,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS identity.notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    type VARCHAR(50) NOT NULL,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- =============================================================================
-- 5. TRUST DOMAIN
-- =============================================================================

CREATE TABLE IF NOT EXISTS trust.cooperative_guilds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    registration_number VARCHAR(100) UNIQUE NOT NULL,
    state TEXT NOT NULL,
    district TEXT NOT NULL,
    head_artisan_name TEXT,
    verification_status VARCHAR(32) NOT NULL DEFAULT 'VERIFIED',
    established_year INT,
    member_count INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS trust.artisans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID UNIQUE NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
    kalakriti_artisan_id VARCHAR(30) UNIQUE,
    cooperative_id UUID REFERENCES trust.cooperative_guilds(id) ON DELETE SET NULL,
    full_name TEXT NOT NULL,
    craft_specialty TEXT NOT NULL,
    craft_specialties TEXT[] NOT NULL DEFAULT '{}',
    experience_years INT NOT NULL DEFAULT 1,
    state TEXT NOT NULL,
    district TEXT NOT NULL,
    craft_village TEXT,
    preferred_lang VARCHAR(10) NOT NULL DEFAULT 'en',
    bio TEXT,
    avatar_url TEXT,
    gi_authorized_no VARCHAR(100),
    verification_status trust.verification_status NOT NULL DEFAULT 'PENDING',
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_artisan_verified_id CHECK (
        (verification_status = 'VERIFIED' AND kalakriti_artisan_id IS NOT NULL) OR
        (verification_status != 'VERIFIED')
    )
);

CREATE TABLE IF NOT EXISTS trust.artisan_memberships (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    artisan_id UUID NOT NULL REFERENCES trust.artisans(id) ON DELETE RESTRICT,
    cooperative_id UUID NOT NULL REFERENCES trust.cooperative_guilds(id) ON DELETE RESTRICT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    left_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS trust.verification_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    artisan_id UUID NOT NULL REFERENCES trust.artisans(id) ON DELETE RESTRICT,
    cooperative_id UUID NOT NULL REFERENCES trust.cooperative_guilds(id) ON DELETE RESTRICT,
    status trust.verification_status NOT NULL DEFAULT 'PENDING',
    rejection_reason TEXT,
    reviewed_by UUID REFERENCES identity.users(id) ON DELETE RESTRICT,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    reviewed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS trust.compensation_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID UNIQUE NOT NULL,
    gross_sale_amount NUMERIC(12,2) NOT NULL,
    artisan_payout NUMERIC(12,2) NOT NULL,
    cooperative_fee NUMERIC(12,2) NOT NULL,
    logistics_materials NUMERIC(12,2) NOT NULL,
    platform_fee NUMERIC(12,2) NOT NULL,
    currency VARCHAR(10) NOT NULL DEFAULT 'INR',
    payout_status VARCHAR(32) NOT NULL DEFAULT 'ESCROWED',
    disbursement_tx_id VARCHAR(128),
    disbursed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS trust.disputes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL,
    initiator_id UUID NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
    initiator_name TEXT,
    reason VARCHAR(64) NOT NULL,
    description TEXT NOT NULL,
    evidence_urls TEXT[] NOT NULL DEFAULT '{}',
    status VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    resolution_notes TEXT,
    resolved_by UUID REFERENCES identity.users(id) ON DELETE RESTRICT,
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- =============================================================================
-- 6. CATALOG DOMAIN
-- =============================================================================

CREATE TABLE IF NOT EXISTS catalog.craft_categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(50) UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS catalog.products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_code VARCHAR(64) UNIQUE NOT NULL,
    qr_id_7char VARCHAR(7) UNIQUE,
    artisan_id UUID NOT NULL REFERENCES trust.artisans(id) ON DELETE RESTRICT,
    cooperative_id UUID REFERENCES trust.cooperative_guilds(id) ON DELETE SET NULL,
    category_id UUID NOT NULL REFERENCES catalog.craft_categories(id) ON DELETE RESTRICT,
    name TEXT NOT NULL,
    description TEXT,
    craft_type TEXT NOT NULL DEFAULT 'Traditional Craft',
    gi_tag_name TEXT,
    technique TEXT NOT NULL DEFAULT 'Traditional Handcrafting',
    origin_state TEXT NOT NULL DEFAULT 'India',
    origin_district TEXT NOT NULL DEFAULT 'Craft Cluster',
    creation_date DATE NOT NULL DEFAULT CURRENT_DATE,
    dimensions JSONB,
    weight_grams INT,
    status catalog.product_status NOT NULL DEFAULT 'DRAFT',
    crafting_duration_hours NUMERIC(6,1),
    fair_trade_price NUMERIC(12,2),
    verification_url TEXT,
    qr_code_data_url TEXT,
    fingerprint_image_data_url TEXT,
    primary_image_url TEXT,
    process_video_url TEXT,
    process_video_status VARCHAR(32),
    process_video_duration NUMERIC(8,2),
    process_video_timestamp TIMESTAMPTZ,
    registered_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- Add FK constraints to compensation_records & disputes once catalog.products exists
DO $$ BEGIN
  ALTER TABLE trust.compensation_records
    ADD CONSTRAINT fk_comp_product FOREIGN KEY (product_id) REFERENCES catalog.products(id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE trust.disputes
    ADD CONSTRAINT fk_dispute_product FOREIGN KEY (product_id) REFERENCES catalog.products(id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS catalog.product_materials (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES catalog.products(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'Artisan Workshop Stock',
    organic_cert TEXT,
    percentage NUMERIC(5,2) NOT NULL DEFAULT 100.00,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS catalog.product_locations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID UNIQUE NOT NULL REFERENCES catalog.products(id) ON DELETE RESTRICT,
    cluster_name TEXT NOT NULL,
    district TEXT NOT NULL,
    state TEXT NOT NULL,
    geo_lat DOUBLE PRECISION,
    geo_lng DOUBLE PRECISION,
    gps_accuracy_meters NUMERIC(6,2),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS catalog.product_media (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES catalog.products(id) ON DELETE RESTRICT,
    uploaded_by UUID REFERENCES identity.users(id) ON DELETE SET NULL,
    media_purpose VARCHAR(40) NOT NULL,
    label TEXT NOT NULL DEFAULT 'Workshop Evidence',
    storage_key TEXT NOT NULL,
    mime_type VARCHAR(100) NOT NULL DEFAULT 'image/jpeg',
    file_size_bytes BIGINT NOT NULL DEFAULT 0,
    sha256_hash CHAR(64) NOT NULL,
    geo_lat DOUBLE PRECISION,
    geo_lng DOUBLE PRECISION,
    geo_tag_label TEXT,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS catalog.roi_fingerprints (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID UNIQUE NOT NULL REFERENCES catalog.products(id) ON DELETE RESTRICT,
    media_id UUID REFERENCES catalog.product_media(id) ON DELETE SET NULL,
    feature_type catalog.roi_feature_type NOT NULL,
    x_min_norm NUMERIC(6,5) NOT NULL DEFAULT 0,
    y_min_norm NUMERIC(6,5) NOT NULL DEFAULT 0,
    width_norm NUMERIC(6,5) NOT NULL DEFAULT 0.5,
    height_norm NUMERIC(6,5) NOT NULL DEFAULT 0.5,
    descriptor_matrix BYTEA,
    spectral_histogram JSONB,
    algorithm_version VARCHAR(30) NOT NULL DEFAULT '2.0.0',
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS catalog.qr_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    qr_id VARCHAR(7) UNIQUE NOT NULL,
    product_id UUID UNIQUE NOT NULL REFERENCES catalog.products(id) ON DELETE RESTRICT,
    status catalog.qr_status NOT NULL DEFAULT 'PENDING_ACTIVATION',
    activated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_qr_id_format CHECK (qr_id ~ '^[A-Z0-9]{7}$')
);

CREATE TABLE IF NOT EXISTS catalog.qr_manifests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    qr_code_id UUID UNIQUE NOT NULL REFERENCES catalog.qr_codes(id) ON DELETE RESTRICT,
    manifest_data JSONB NOT NULL,
    manifest_hash CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS catalog.passports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID UNIQUE NOT NULL REFERENCES catalog.products(id) ON DELETE RESTRICT,
    passport_version INT NOT NULL DEFAULT 1,
    status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    qr_code_hash VARCHAR(128) UNIQUE NOT NULL,
    nfc_tag_uid VARCHAR(64) UNIQUE,
    public_url_slug VARCHAR(128) UNIQUE NOT NULL,
    latest_event_hash CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS catalog.trust_scores (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID UNIQUE NOT NULL REFERENCES catalog.products(id) ON DELETE CASCADE,
    composite_score NUMERIC(4,2) NOT NULL,
    artisan_factor NUMERIC(4,2) NOT NULL,
    coop_factor NUMERIC(4,2) NOT NULL,
    evidence_factor NUMERIC(4,2) NOT NULL,
    provenance_factor NUMERIC(4,2) NOT NULL,
    calculated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- =============================================================================
-- 7. AUTHENTICATION (LAYER 1) DOMAIN
-- =============================================================================

CREATE TABLE IF NOT EXISTS authentication.authentication_scans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    submitted_qr_id VARCHAR(7) NOT NULL,
    product_id UUID REFERENCES catalog.products(id) ON DELETE RESTRICT,
    decision authentication.scan_decision NOT NULL,
    reason_codes TEXT[] NOT NULL DEFAULT '{}',
    started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    completed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS authentication.verification_metrics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scan_id UUID UNIQUE NOT NULL REFERENCES authentication.authentication_scans(id) ON DELETE CASCADE,
    ransac_inliers INTEGER,
    inlier_ratio NUMERIC(5,4),
    reprojection_error NUMERIC(8,4),
    ssim_score NUMERIC(5,4) NOT NULL DEFAULT 0,
    gradient_similarity NUMERIC(5,4) NOT NULL DEFAULT 0,
    ncc_score NUMERIC(5,4),
    physical_similarity NUMERIC(5,2) NOT NULL DEFAULT 0,
    hard_threshold_passed BOOLEAN NOT NULL DEFAULT FALSE,
    ml_probability NUMERIC(5,4),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- =============================================================================
-- 8. INTELLIGENCE (LAYER 2) DOMAIN
-- =============================================================================

CREATE TABLE IF NOT EXISTS intelligence.counterfeit_incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scan_id UUID UNIQUE NOT NULL REFERENCES authentication.authentication_scans(id) ON DELETE RESTRICT,
    product_id UUID REFERENCES catalog.products(id) ON DELETE RESTRICT,
    incident_type intelligence.incident_type NOT NULL,
    geo_lat DOUBLE PRECISION,
    geo_lng DOUBLE PRECISION,
    location_source intelligence.location_source,
    provenance_displacement_km NUMERIC(8,2),
    external_incident_code VARCHAR(64),
    reported_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS intelligence.incident_features (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id UUID UNIQUE NOT NULL REFERENCES intelligence.counterfeit_incidents(id) ON DELETE CASCADE,
    scan_velocity_1h INTEGER NOT NULL DEFAULT 1,
    device_diversity_ratio NUMERIC(4,3) NOT NULL DEFAULT 1.0,
    similarity_deficit NUMERIC(5,2) NOT NULL DEFAULT 0,
    isolation_forest_anomaly_score NUMERIC(6,5),
    is_anomaly BOOLEAN NOT NULL DEFAULT FALSE,
    extracted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS intelligence.clustering_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    eps_km NUMERIC(6,2) NOT NULL DEFAULT 50.00,
    min_samples INTEGER NOT NULL DEFAULT 3,
    total_clusters_found INTEGER NOT NULL DEFAULT 0,
    executed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS intelligence.risk_areas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    clustering_run_id UUID NOT NULL REFERENCES intelligence.clustering_runs(id) ON DELETE CASCADE,
    cluster_index INTEGER NOT NULL,
    centroid_lat DOUBLE PRECISION NOT NULL,
    centroid_lng DOUBLE PRECISION NOT NULL,
    area_geojson JSONB,
    incident_count INTEGER NOT NULL,
    composite_risk_score NUMERIC(5,2) NOT NULL,
    risk_level intelligence.risk_level NOT NULL,
    calculated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS intelligence.risk_alerts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    risk_area_id UUID REFERENCES intelligence.risk_areas(id) ON DELETE CASCADE,
    alert_title TEXT NOT NULL,
    alert_details JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_resolved BOOLEAN NOT NULL DEFAULT FALSE,
    resolved_by UUID REFERENCES identity.users(id) ON DELETE RESTRICT,
    dispatched_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS intelligence.marketplace_listings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform_name VARCHAR(100) NOT NULL,
    external_url TEXT NOT NULL,
    claimed_seller_name VARCHAR(255) NOT NULL,
    scraped_title VARCHAR(255) NOT NULL,
    scraped_description TEXT,
    scraped_price NUMERIC(12,2),
    currency VARCHAR(10) NOT NULL DEFAULT 'INR',
    scraped_images TEXT[] NOT NULL DEFAULT '{}',
    claimed_passport_id UUID REFERENCES catalog.passports(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS intelligence.fraud_alerts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    listing_id UUID REFERENCES intelligence.marketplace_listings(id) ON DELETE CASCADE,
    product_id UUID REFERENCES catalog.products(id) ON DELETE SET NULL,
    ai_risk_score NUMERIC(4,2) NOT NULL,
    ai_risk_level intelligence.risk_level NOT NULL,
    detected_reasons TEXT[] NOT NULL DEFAULT '{}',
    evidence_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    human_review_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    reviewer_id UUID REFERENCES identity.users(id) ON DELETE SET NULL,
    reviewer_notes TEXT,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- =============================================================================
-- 9. AUDIT DOMAIN
-- =============================================================================

CREATE TABLE IF NOT EXISTS audit.audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id UUID REFERENCES identity.users(id) ON DELETE RESTRICT,
    action VARCHAR(100) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id UUID NOT NULL,
    old_values JSONB,
    new_values JSONB,
    ip_address INET,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS audit.provenance_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES catalog.products(id) ON DELETE RESTRICT,
    event_name VARCHAR(60) NOT NULL,
    actor_id UUID NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
    actor_name TEXT,
    actor_role VARCHAR(32),
    event_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    previous_entry_hash CHAR(64) NOT NULL,
    entry_hash CHAR(64) NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE OR REPLACE FUNCTION audit.prevent_ledger_tampering()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Modifications or deletions to audit.provenance_ledger are strictly prohibited.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_protect_provenance_ledger ON audit.provenance_ledger;
CREATE TRIGGER trg_protect_provenance_ledger
BEFORE UPDATE OR DELETE ON audit.provenance_ledger
FOR EACH ROW EXECUTE FUNCTION audit.prevent_ledger_tampering();

-- =============================================================================
-- 10. OPTIONAL POSTGIS GEOMETRY COLUMNS & INDEXES (ONLY WHEN POSTGIS EXISTS)
-- =============================================================================

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
    ALTER TABLE catalog.product_locations ADD COLUMN IF NOT EXISTS geom GEOMETRY(Point, 4326);
    ALTER TABLE intelligence.counterfeit_incidents ADD COLUMN IF NOT EXISTS location_geom GEOMETRY(Point, 4326);
    ALTER TABLE intelligence.risk_areas ADD COLUMN IF NOT EXISTS area_geom GEOMETRY(Polygon, 4326);
    ALTER TABLE intelligence.risk_areas ADD COLUMN IF NOT EXISTS centroid_geom GEOMETRY(Point, 4326);

    CREATE INDEX IF NOT EXISTS idx_incidents_spatial_point
      ON intelligence.counterfeit_incidents USING GIST (location_geom);
    CREATE INDEX IF NOT EXISTS idx_risk_areas_centroid
      ON intelligence.risk_areas USING GIST (centroid_geom);
    CREATE INDEX IF NOT EXISTS idx_risk_areas_polygon
      ON intelligence.risk_areas USING GIST (area_geom);
  END IF;
END $$;

-- =============================================================================
-- 11. STANDARD INDEXES
-- =============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS idx_qr_codes_lookup
  ON catalog.qr_codes (qr_id) WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_products_artisan_id ON catalog.products (artisan_id);
CREATE INDEX IF NOT EXISTS idx_products_qr_7char ON catalog.products (qr_id_7char);
CREATE INDEX IF NOT EXISTS idx_roi_fingerprints_product ON catalog.roi_fingerprints (product_id);
CREATE INDEX IF NOT EXISTS idx_verification_requests_queue
  ON trust.verification_requests (cooperative_id, status) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_provenance_product_chronological
  ON audit.provenance_ledger (product_id, recorded_at ASC);
CREATE INDEX IF NOT EXISTS idx_fraud_alerts_status ON intelligence.fraud_alerts (human_review_status);
CREATE INDEX IF NOT EXISTS idx_disputes_status ON trust.disputes (status);
