-- Seed Data: 002_seed_demo_data.sql
-- Idempotent seed data with valid RFC-4122 UUIDs aligned with 002_production_schema.sql.
-- Default demo password for all seeded users: kalakriti123

-- 1. Roles
INSERT INTO identity.roles (id, code, name, description) VALUES
('a0000001-0000-4000-8000-000000000001', 'ARTISAN', 'Master Artisan', 'Registers craft items and physical evidence'),
('a0000001-0000-4000-8000-000000000002', 'COOPERATIVE', 'Cooperative Verifier', 'Verifies affiliated artisans, compensation, and regional alerts'),
('a0000001-0000-4000-8000-000000000003', 'BUYER', 'Buyer / Consumer', 'Scans QR codes and executes Layer 1 authentication'),
('a0000001-0000-4000-8000-000000000004', 'REVIEWER', 'GI Registry Evaluator', 'Reviews counterfeit alerts and disputes'),
('a0000001-0000-4000-8000-000000000005', 'ADMIN', 'National Registry Admin', 'Maintains national oversight and policies')
ON CONFLICT (code) DO NOTHING;

-- 2. Users (including system/anonymous actors for immutable provenance ledger FKs)
-- Password hash corresponds to 'kalakriti123' using Node crypto.scryptSync
INSERT INTO identity.users (id, email, phone, password_hash, full_name, role, status, is_active) VALUES
('00000000-0000-4000-8000-000000000001', 'anonymous.buyer@system.kaarigya.in', NULL, 'scrypt:kaarigya2026seed:100fec1f355519b809a149b8d3260ecfdaa5c1bdaa5d40d78e93e9baf1e1d577f53246fc5d5f26db8782bd059a63d73ca723dccdd9922d0d6235de2b27310375', 'Customer / Buyer App', 'BUYER', 'ACTIVE', TRUE),
('00000000-0000-4000-8000-000000000002', 'layer2.intel@system.kaarigya.in', NULL, 'scrypt:kaarigya2026seed:100fec1f355519b809a149b8d3260ecfdaa5c1bdaa5d40d78e93e9baf1e1d577f53246fc5d5f26db8782bd059a63d73ca723dccdd9922d0d6235de2b27310375', 'Counterfeit Risk Detection Subsystem', 'REVIEWER', 'ACTIVE', TRUE),
('11111111-1111-4111-8111-111111111111', 'odisha.handicrafts.coop@craftpass.in', '+91 674 2530190', 'scrypt:kaarigya2026seed:100fec1f355519b809a149b8d3260ecfdaa5c1bdaa5d40d78e93e9baf1e1d577f53246fc5d5f26db8782bd059a63d73ca723dccdd9922d0d6235de2b27310375', 'Utkal Craft Producers Cooperative Ltd.', 'COOPERATIVE', 'ACTIVE', TRUE),
('22222222-2222-4222-8222-222222222222', 'bastarcraft.federation@craftpass.in', '+91 7782 229100', 'scrypt:kaarigya2026seed:100fec1f355519b809a149b8d3260ecfdaa5c1bdaa5d40d78e93e9baf1e1d577f53246fc5d5f26db8782bd059a63d73ca723dccdd9922d0d6235de2b27310375', 'Bastar Dhokra Shilp Samiti', 'COOPERATIVE', 'ACTIVE', TRUE),
('33333333-3333-4333-8333-333333333333', 'subhadra.mahapatra@craftpass.in', '+91 9437 128901', 'scrypt:kaarigya2026seed:100fec1f355519b809a149b8d3260ecfdaa5c1bdaa5d40d78e93e9baf1e1d577f53246fc5d5f26db8782bd059a63d73ca723dccdd9922d0d6235de2b27310375', 'Subhadra Mahapatra', 'ARTISAN', 'ACTIVE', TRUE),
('44444444-4444-4444-8444-444444444444', 'rameshwar.baghel@craftpass.in', '+91 9826 341209', 'scrypt:kaarigya2026seed:100fec1f355519b809a149b8d3260ecfdaa5c1bdaa5d40d78e93e9baf1e1d577f53246fc5d5f26db8782bd059a63d73ca723dccdd9922d0d6235de2b27310375', 'Rameshwar Baghel', 'ARTISAN', 'ACTIVE', TRUE),
('55555555-5555-4555-8555-555555555555', 'kalyani.meher@craftpass.in', '+91 9438 567812', 'scrypt:kaarigya2026seed:100fec1f355519b809a149b8d3260ecfdaa5c1bdaa5d40d78e93e9baf1e1d577f53246fc5d5f26db8782bd059a63d73ca723dccdd9922d0d6235de2b27310375', 'Kalyani Meher', 'ARTISAN', 'ACTIVE', TRUE),
('66666666-6666-4666-8666-666666666666', 'reviewer@craftpass.in', '+91 11 23456789', 'scrypt:kaarigya2026seed:100fec1f355519b809a149b8d3260ecfdaa5c1bdaa5d40d78e93e9baf1e1d577f53246fc5d5f26db8782bd059a63d73ca723dccdd9922d0d6235de2b27310375', 'Dr. Arindam Sen (GI Registry Evaluator)', 'REVIEWER', 'ACTIVE', TRUE),
('77777777-7777-4777-8777-777777777777', 'admin@craftpass.in', '+91 11 23456700', 'scrypt:kaarigya2026seed:100fec1f355519b809a149b8d3260ecfdaa5c1bdaa5d40d78e93e9baf1e1d577f53246fc5d5f26db8782bd059a63d73ca723dccdd9922d0d6235de2b27310375', 'National Craft Board Administrator', 'ADMIN', 'ACTIVE', TRUE),
('88888888-8888-4888-8888-888888888888', 'buyer.ananya@gmail.com', '+91 9820 112233', 'scrypt:kaarigya2026seed:100fec1f355519b809a149b8d3260ecfdaa5c1bdaa5d40d78e93e9baf1e1d577f53246fc5d5f26db8782bd059a63d73ca723dccdd9922d0d6235de2b27310375', 'Ananya Deshmukh', 'BUYER', 'ACTIVE', TRUE)
ON CONFLICT (id) DO NOTHING;

-- 3. User-Role Mappings
INSERT INTO identity.user_roles (user_id, role_id) VALUES
('11111111-1111-4111-8111-111111111111', 'a0000001-0000-4000-8000-000000000002'),
('22222222-2222-4222-8222-222222222222', 'a0000001-0000-4000-8000-000000000002'),
('33333333-3333-4333-8333-333333333333', 'a0000001-0000-4000-8000-000000000001'),
('44444444-4444-4444-8444-444444444444', 'a0000001-0000-4000-8000-000000000001'),
('55555555-5555-4555-8555-555555555555', 'a0000001-0000-4000-8000-000000000001'),
('66666666-6666-4666-8666-666666666666', 'a0000001-0000-4000-8000-000000000004'),
('77777777-7777-4777-8777-777777777777', 'a0000001-0000-4000-8000-000000000005'),
('88888888-8888-4888-8888-888888888888', 'a0000001-0000-4000-8000-000000000003')
ON CONFLICT DO NOTHING;

-- 4. Cooperative Guilds
INSERT INTO trust.cooperative_guilds (id, name, registration_number, state, district, head_artisan_name, verification_status, established_year, member_count) VALUES
('11111111-1111-4111-8111-111111111111', 'Utkal Craft Producers Cooperative Ltd.', 'COOP-OD-1984-092', 'Odisha', 'Puri', 'Brundaban Mahapatra', 'VERIFIED', 1984, 184),
('22222222-2222-4222-8222-222222222222', 'Bastar Dhokra Shilp Samiti', 'COOP-CG-1996-310', 'Chhattisgarh', 'Bastar', 'Ghasiram Kashyap', 'VERIFIED', 1996, 92)
ON CONFLICT (id) DO NOTHING;

-- 5. Verified Artisans & Memberships
INSERT INTO trust.artisans (
    id, user_id, kalakriti_artisan_id, cooperative_id, full_name, craft_specialty,
    craft_specialties, experience_years, state, district, craft_village, preferred_lang,
    bio, avatar_url, gi_authorized_no, verification_status, verified_at
) VALUES
(
    '33333333-3333-4333-8333-333333333333',
    '33333333-3333-4333-8333-333333333333',
    'KAL-ART-33333',
    '11111111-1111-4111-8111-111111111111',
    'Subhadra Mahapatra',
    'Pipli Appliqué',
    ARRAY['Pipli Appliqué', 'Chitrakathi Appliqué Tapestries'],
    28,
    'Odisha',
    'Puri',
    'Pipli Craft Village',
    'or',
    '4th generation appliqué master certified by the National Craft Board with Geographical Indication (GI) accreditation.',
    'https://images.unsplash.com/photo-1544005313-94ddf0286df2?auto=format&fit=crop&w=400&q=80',
    'GI-OD-PIPLI-0442',
    'VERIFIED',
    NOW() - INTERVAL '180 days'
),
(
    '44444444-4444-4444-8444-444444444444',
    '44444444-4444-4444-8444-444444444444',
    'KAL-ART-44444',
    '22222222-2222-4222-8222-222222222222',
    'Rameshwar Baghel',
    'Dhokra Lost Wax Brass Casting',
    ARRAY['Dhokra Lost Wax Brass Casting', 'Bastar Bell Metal Statues'],
    34,
    'Chhattisgarh',
    'Bastar',
    'Kondagaon Brass Guild',
    'hi',
    'Presidential Awardee for authentic bell metal cire-perdue technique honoring tribal heritage.',
    'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=400&q=80',
    'GI-CG-DHOKRA-0189',
    'VERIFIED',
    NOW() - INTERVAL '150 days'
),
(
    '55555555-5555-4555-8555-555555555555',
    '55555555-5555-4555-8555-555555555555',
    'KAL-ART-55555',
    '11111111-1111-4111-8111-111111111111',
    'Kalyani Meher',
    'Sambalpuri Double Ikat',
    ARRAY['Sambalpuri Double Ikat', 'Bandhakala Silk Weaving'],
    22,
    'Odisha',
    'Bargarh',
    'Bargarh Handloom Cluster',
    'or',
    'Master weaver known for complex natural-dyed bandhakala motifs woven on pit looms.',
    'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&q=80',
    'GI-OD-IKAT-0812',
    'VERIFIED',
    NOW() - INTERVAL '120 days'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO trust.artisan_memberships (id, artisan_id, cooperative_id, is_active) VALUES
('b0000001-0000-4000-8000-000000000001', '33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', TRUE),
('b0000001-0000-4000-8000-000000000002', '44444444-4444-4444-8444-444444444444', '22222222-2222-4222-8222-222222222222', TRUE),
('b0000001-0000-4000-8000-000000000003', '55555555-5555-4555-8555-555555555555', '11111111-1111-4111-8111-111111111111', TRUE)
ON CONFLICT (id) DO NOTHING;

-- 6. Craft Categories (Valid RFC-4122 UUIDs)
INSERT INTO catalog.craft_categories (id, code, name, description) VALUES
('c0000001-0000-4000-8000-000000000001', 'APPLIQUE', 'Appliqué & Needlework', 'Hand-stitched layered fabric traditions including Pipli Appliqué'),
('c0000001-0000-4000-8000-000000000002', 'METAL_CASTING', 'Dhokra Metal Casting', 'Lost-wax cire-perdue bell metal and brass casting'),
('c0000001-0000-4000-8000-000000000003', 'HANDLOOM_WEAVING', 'Handloom Weaving', 'Double ikat, Sambalpuri, and traditional pit-loom weaving'),
('c0000001-0000-4000-8000-000000000004', 'PAINTING_ENGRAVING', 'Pattachitra & Palm Leaf', 'Natural pigment scroll painting and etched palm leaf manuscripts')
ON CONFLICT (code) DO NOTHING;

-- 7. Demo Product (K7B9X3Q / CRAFT-OD-2026-00124)
INSERT INTO catalog.products (
    id, product_code, qr_id_7char, artisan_id, cooperative_id, category_id,
    name, description, craft_type, gi_tag_name, technique, origin_state, origin_district,
    creation_date, dimensions, weight_grams, status, crafting_duration_hours, fair_trade_price,
    verification_url, primary_image_url
) VALUES (
    'aaaa1111-1111-4111-8111-111111111111',
    'CRAFT-OD-2026-00124',
    'K7B9X3Q',
    '33333333-3333-4333-8333-333333333333',
    '11111111-1111-4111-8111-111111111111',
    'c0000001-0000-4000-8000-000000000001',
    'Sacred Lotus Pipli Appliqué Tapestry',
    'Hand-stitched temple canopy cloth with 108 lotus petals layered with hand-dyed organic khadi cotton and mirror insets.',
    'Appliqué & Needlework',
    'Pipli Applique Work (GI-86)',
    'Traditional Hand Embroidery & Layered Needlework',
    'Odisha',
    'Puri',
    '2026-02-04',
    '{"widthCm": 120, "heightCm": 180, "depthCm": 1}'::jsonb,
    850,
    'ACTIVE',
    96.0,
    14500.00,
    'http://localhost:3001/verify/K7B9X3Q',
    'https://images.unsplash.com/photo-1606744824163-985d376605aa?auto=format&fit=crop&w=1200&q=80'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.product_materials (id, product_id, name, source, percentage) VALUES
('e0000001-0000-4000-8000-000000000001', 'aaaa1111-1111-4111-8111-111111111111', 'Organic Handspun Khadi Cotton', 'Odisha Khadi Board, Cuttack', 85.00),
('e0000001-0000-4000-8000-000000000002', 'aaaa1111-1111-4111-8111-111111111111', 'Natural Madder & Turmeric Vegetable Dyes', 'Sambalpur Botanical Extractors', 15.00)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.product_locations (id, product_id, cluster_name, district, state, geo_lat, geo_lng, gps_accuracy_meters) VALUES
('e1000001-0000-4000-8000-000000000001', 'aaaa1111-1111-4111-8111-111111111111', 'Pipli Craft Village', 'Puri', 'Odisha', 19.8135, 85.8312, 12.5)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.product_media (id, product_id, uploaded_by, media_purpose, label, storage_key, mime_type, file_size_bytes, sha256_hash, geo_lat, geo_lng, geo_tag_label) VALUES
('e2000001-0000-4000-8000-000000000001', 'aaaa1111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 'WORKSHOP_PHOTO', 'Primary Finished Tapestry', 'https://images.unsplash.com/photo-1606744824163-985d376605aa?auto=format&fit=crop&w=1200&q=80', 'image/jpeg', 245760, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 19.8135, 85.8312, 'Pipli Master Workshop, Puri District, Odisha'),
('e2000001-0000-4000-8000-000000000002', 'aaaa1111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 'PROCESS_VIDEO', 'Needlework & Mirror Setting In-Progress', 'https://images.unsplash.com/photo-1579783900882-c0d3dad7b119?auto=format&fit=crop&w=1200&q=80', 'image/jpeg', 198400, 'c4ca4238a0b923820dcc509a6f75849b27ae41e4649b934ca495991b7852b855', 19.8135, 85.8312, 'Pipli Master Workshop, Puri District, Odisha')
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.qr_codes (id, qr_id, product_id, status, activated_at) VALUES
('e3000001-0000-4000-8000-000000000001', 'K7B9X3Q', 'aaaa1111-1111-4111-8111-111111111111', 'ACTIVE', NOW() - INTERVAL '10 days')
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.qr_manifests (id, qr_code_id, manifest_data, manifest_hash) VALUES (
    'e4000001-0000-4000-8000-000000000001',
    'e3000001-0000-4000-8000-000000000001',
    '{"product_id":"K7B9X3Q","product_code":"CRAFT-OD-2026-00124","artisan_id":"KAL-ART-33333","title":"Sacred Lotus Pipli Applique Tapestry"}'::jsonb,
    encode(digest('{"product_id":"K7B9X3Q","product_code":"CRAFT-OD-2026-00124","artisan_id":"KAL-ART-33333","title":"Sacred Lotus Pipli Applique Tapestry"}', 'sha256'), 'hex')
)
ON CONFLICT (id) DO NOTHING;

-- 8. Digital Passport & Trust Score
INSERT INTO catalog.passports (id, product_id, passport_version, status, qr_code_hash, nfc_tag_uid, public_url_slug, latest_event_hash) VALUES (
    'd0000001-0000-4000-8000-000000000001',
    'aaaa1111-1111-4111-8111-111111111111',
    1,
    'ACTIVE',
    'qr-hash-pipli-00124-9482f',
    'NFC-PIPLI-001',
    'passport-craft-od-2026-00124',
    'f9a2b8e34c718a2b5e092147db189e32a67bc418a098ef123490abcde8761234'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.trust_scores (id, product_id, composite_score, artisan_factor, coop_factor, evidence_factor, provenance_factor) VALUES (
    'd1000001-0000-4000-8000-000000000001',
    'aaaa1111-1111-4111-8111-111111111111',
    0.98, 1.00, 0.96, 0.98, 0.98
)
ON CONFLICT (id) DO NOTHING;

-- 9. Compensation Record
INSERT INTO trust.compensation_records (id, product_id, gross_sale_amount, artisan_payout, cooperative_fee, logistics_materials, platform_fee, currency, payout_status, disbursement_tx_id, disbursed_at) VALUES (
    'd2000001-0000-4000-8000-000000000001',
    'aaaa1111-1111-4111-8111-111111111111',
    14500.00, 11600.00, 1450.00, 1015.00, 435.00, 'INR', 'DISBURSED', 'UPI-REF-948291084-IND', NOW() - INTERVAL '2 days'
)
ON CONFLICT (id) DO NOTHING;

-- 10. Marketplace Listing & Fraud Alert
INSERT INTO intelligence.marketplace_listings (id, platform_name, external_url, claimed_seller_name, scraped_title, scraped_description, scraped_price, currency, scraped_images, claimed_passport_id) VALUES (
    'f0000001-0000-4000-8000-000000000001',
    'Etsy Clone Global',
    'https://marketplace.mock/listing/cheap-odisha-lotus-tapestry',
    'GlobalCraftExports_Wholesale',
    'Handmade Indian Sacred Lotus Wall Hanging',
    'Mass exported reproduction of Odisha traditional textile tapestry. Synthetic blend fabric with printed borders.',
    1200.00,
    'INR',
    ARRAY['https://images.unsplash.com/photo-1606744824163-985d376605aa?auto=format&fit=crop&w=400&q=80'],
    'd0000001-0000-4000-8000-000000000001'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO intelligence.fraud_alerts (id, listing_id, product_id, ai_risk_score, ai_risk_level, detected_reasons, evidence_payload, human_review_status) VALUES (
    'f1000001-0000-4000-8000-000000000001',
    'f0000001-0000-4000-8000-000000000001',
    'aaaa1111-1111-4111-8111-111111111111',
    0.94,
    'CRITICAL',
    ARRAY['PASSPORT_REUSE', 'SEVERE_UNDERPRICING_ANOMALY', 'UNREGISTERED_SELLER_MISMATCH', 'SYNTHETIC_MATERIAL_CLAIM'],
    '{"priceDiscrepancyPercent":-91.7,"visualSimilarityScore":0.96,"passportReuseDetected":true,"unauthorizedSeller":true,"explanation":"Listing utilizes authentic passport photo of CRAFT-OD-2026-00124 but offers it at 8% of registered fair-trade craft value with unauthorized overseas seller credentials."}'::jsonb,
    'PENDING'
)
ON CONFLICT (id) DO NOTHING;

-- 11. Genesis Provenance Ledger Events (hashes match Frontend/server/utils/cryptoHash.ts canonicalJson)
INSERT INTO audit.provenance_ledger (id, product_id, event_name, actor_id, actor_name, actor_role, event_payload, previous_entry_hash, entry_hash, recorded_at)
SELECT
    'e9000001-0000-4000-8000-000000000001',
    'aaaa1111-1111-4111-8111-111111111111',
    'PRODUCT_CREATED',
    '33333333-3333-4333-8333-333333333333',
    'Subhadra Mahapatra',
    'ARTISAN',
    '{"craftType":"Appliqué & Needlework","origin":"Pipli Village","title":"Sacred Lotus Pipli Appliqué Tapestry"}'::jsonb,
    '0000000000000000000000000000000000000000000000000000000000000000',
    encode(digest(
      '0000000000000000000000000000000000000000000000000000000000000000|aaaa1111-1111-4111-8111-111111111111|PRODUCT_CREATED|33333333-3333-4333-8333-333333333333|2026-02-04T09:00:00.000Z|{"craftType":"Appliqué & Needlework","origin":"Pipli Village","title":"Sacred Lotus Pipli Appliqué Tapestry"}',
      'sha256'
    ), 'hex'),
    '2026-02-04T09:00:00.000Z'::timestamptz
WHERE NOT EXISTS (
    SELECT 1 FROM audit.provenance_ledger WHERE product_id = 'aaaa1111-1111-4111-8111-111111111111'
);

INSERT INTO audit.provenance_ledger (id, product_id, event_name, actor_id, actor_name, actor_role, event_payload, previous_entry_hash, entry_hash, recorded_at)
SELECT
    'e9000001-0000-4000-8000-000000000002',
    'aaaa1111-1111-4111-8111-111111111111',
    'COOPERATIVE_VERIFIED',
    '11111111-1111-4111-8111-111111111111',
    'Utkal Craft Producers Cooperative Ltd.',
    'COOPERATIVE',
    '{"coopName":"Utkal Craft Producers Cooperative Ltd.","giMatch":true,"inspector":"Brundaban Mahapatra"}'::jsonb,
    p1.entry_hash,
    encode(digest(
      p1.entry_hash || '|aaaa1111-1111-4111-8111-111111111111|COOPERATIVE_VERIFIED|11111111-1111-4111-8111-111111111111|2026-02-08T09:00:00.000Z|{"coopName":"Utkal Craft Producers Cooperative Ltd.","giMatch":true,"inspector":"Brundaban Mahapatra"}',
      'sha256'
    ), 'hex'),
    '2026-02-08T09:00:00.000Z'::timestamptz
FROM audit.provenance_ledger p1
WHERE p1.id = 'e9000001-0000-4000-8000-000000000001'
  AND NOT EXISTS (
    SELECT 1 FROM audit.provenance_ledger WHERE id = 'e9000001-0000-4000-8000-000000000002'
);
