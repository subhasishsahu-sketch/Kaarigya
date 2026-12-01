# Kaarigya (Kalakriti) — Full Project Test, Architecture & Backend Implementation Plan

**Date:** 2026-12-01  
**Objective:** Test the entire project, audit the codebase against `Workflow/TRD.md`, `Workflow/PRD.md`, and `Workflow/Data Base.md`, and define a concrete plan to make the backend fully workable **without modifying any Frontend React code** (`Frontend/src/**`).

---

## 1. Executive Summary

The repository currently splits backend responsibilities across **three** partially disconnected layers:

1. **React SPA (`Frontend/src/`)** — Compiles and bundles cleanly (`tsc --noEmit` and `vite build` pass). It communicates exclusively with `/api/*` via `Frontend/src/services/api.ts` using a `{ success, data }` / `{ success, error: { code, message, details } }` JSON envelope.
2. **Node/Express BFF (`Frontend/server.ts` + `Frontend/server/`)** — Serves `/api/*` and Vite/static assets on port `3001`. Currently **9 out of 10 modules run purely in-memory** (`Frontend/server/config/supabase.ts` `InMemoryDatabase`), with only `ProductPgService` (`Frontend/server/modules/products/product.pg.service.ts`) partially wired to PostgreSQL—and that partial wiring breaks when PG is offline or when other modules read from in-memory `Map`s.
3. **Python Backend (`Backend/`)** — Contains **two competing FastAPI entrypoints**:
   - `Backend/ml_api.py` (port `8000`, invoked by `START.bat` and `MLClientService`): Implements the real CV/ML + Layer 2 pipeline (`src/` + `layer2/`), persisting fingerprints and incidents as local JSON/NPZ files on disk rather than PostgreSQL.
   - `Backend/main.py` + `Backend/api/endpoints.py` + `Backend/db/models.py`: An older SQLite/SQLAlchemy prototype whose `sqlalchemy` dependency is not installed in the active Python environment and whose `PATH_A` matching is mocked.

**Core Constraint:** Because `Frontend/src/services/api.ts` defines the exact REST contract consumed by the React UI, **the Express API surface under `/api/*` (routes, request bodies, and response envelopes) must remain 100% compatible** while replacing in-memory storage, broken DB fallbacks, and prototype gaps with a real, PostgreSQL-backed, TRD/PRD-compliant backend.

---

## 2. Project Test Results (Observed)

### 2.1 Frontend (`Frontend/`)
| Check | Command | Result | Notes |
| --- | --- | --- | --- |
| Dependencies | `npm install --no-audit --no-fund` | **PASS** | `node_modules` was missing initially; installed 325 packages (Node `v24.12.0`, npm `11.6.2`). |
| TypeScript Check | `npm run lint` (`tsc --noEmit`) | **PASS** | 0 errors. |
| Production Build | `npm run build` (`vite build` + `esbuild server.ts`) | **PASS** | Built `dist/index.html`, `dist/assets/*`, and `dist/server.cjs` (116.2 kb). |
| Env Config | `Test-Path Frontend/.env` | **MISSING** | Only `Frontend/.env.example` exists (`DEMO_MODE=false`, `NODE_ENV=production`, `JWT_SECRET=` empty). |
| Server Boot | `node dist/server.cjs` | **BOOTS (with warning)** | Logs `JWT_SECRET environment variable is missing in production environment!` and listens on `0.0.0.0:3001`. |

### 2.2 Backend (`Backend/`)
| Check | Command | Result | Notes |
| --- | --- | --- | --- |
| Root `pytest` discovery | `python -m pytest -v` | **2 COLLECTION ERRORS** | `Backend/test_label_workflow.py` and `Backend/test_pipeline.py` execute `urllib.request.urlopen('http://localhost:3001/api/products')` at module import time instead of inside `def test_*` / `if __name__ == "__main__":`. |
| Unit/Integration Suite | `python -m pytest tests/ -v` | **62 PASSED, 1 FAILED** | Failed test: `tests/test_layer2_duplicate.py::TestDuplicateDetector::test_unrelated_detection` (`AssertionError: assert 'CF-2026-000001' is None`). |
| `ml_api.py` import | `python -c "import ml_api"` | **PASS (with warnings)** | Loads `models/random_forest.joblib` with `InconsistentVersionWarning` (pickled with scikit-learn `1.7.2`, running on `1.9.0`). Auto-generates RSA keys in `Backend/keys/`. |
| `main.py` import | `python -c "import main"` | **FAIL** | `ModuleNotFoundError: No module named 'sqlalchemy'` in `Backend/db/database.py`. |

---

## 3. Gap Analysis: TRD, PRD, Database Schema vs. Current Implementation

### 3.1 Architecture & Data Persistence Gaps
| Area | Spec (`TRD.md` / `PRD.md` / `Data Base.md`) | Current State | Impact |
| --- | --- | --- | --- |
| **PostgreSQL Persistence** | All domain entities persisted in 6 schemas (`identity`, `trust`, `catalog`, `authentication`, `intelligence`, `audit`) in `Workflow/Data Base.md` and `002_production_schema.sql`. | `Frontend/server/` uses `InMemoryDatabase` (`supabase.ts`) for 9 of 10 modules. Only `ProductPgService` uses `pg`, and only for `list`, `get`, `lookupByCode`, `createProduct`, `addEvidence`. | Data is lost on restart. If PG is connected, `ProductPgService.createProduct` writes to PG while `verifyProduct`, `issuePassport`, `physicalCheck`, `recordCompensation`, `createDispute`, and `artisanRouter` read from empty/stale in-memory `Map`s and throw `404`. |
| **DB Availability Check** | Graceful fallback or explicit DB health check. | `Frontend/server/config/db.ts` `getPool()` returns a non-null `Pool` even when PG is down. `product.controller.ts` `isDbAvailable()` only checks `getPool() !== null`. | `GET /api/products` crashes with `ECONNREFUSED` whenever `DATABASE_URL` / local PG is not running. |
| **Seed Data Bug** | Valid UUIDs for `catalog.craft_categories.id`. | `Frontend/server/db/seeds/002_seed_demo_data.sql` line 46 uses `'cat-00000001-0000-0000-0000-000000000001'`, which is **not a valid UUID**. | `npm run seed` will fail on `catalog.craft_categories` with `invalid input syntax for type uuid`. |
| **Schema Drift (`Data Base.md` vs `002_production_schema.sql`)** | `Data Base.md` uses PostGIS `GEOMETRY(Point, 4326)`, `catalog.products.category_id` FK, `artisan_memberships`, and `audit.provenance_ledger` without `actor_name`/`actor_role`. | `002_production_schema.sql` uses `geo_lat`/`geo_lng`, `craft_type` text, `qr_code_data_url`, `fingerprint_image_data_url`, and adds `actor_name`/`actor_role`. `001_initial_schema.sql` is an older flat schema. | `ProductPgService` targets `002_production_schema.sql`. Missing tables in `002_production_schema.sql` for Frontend features: `passports`, `compensation_records`, `disputes`, `marketplace_listings`, `trust_scores`. |
| **Two Python FastAPI Apps** | Single unified FastAPI ML/CV service (`TRD.md` §3). | Both `Backend/ml_api.py` (used by `START.bat` and `MLClientService`) and `Backend/main.py` (`api/endpoints.py`, `db/models.py`) exist. | Confusion and broken imports (`main.py` fails without `sqlalchemy` and mocks `PATH_A`). |

### 3.2 Authentication & RBAC Gaps (`TRD.md` §4, `PRD.md` §2-3)
- **No real JWT login/password flow:** `Frontend/server/middleware/authContext.ts` only accepts Supabase JWTs OR demo tokens (`user-<id>`, `demo-artisan`, etc.) when `DEMO_MODE !== 'false'`.
- **Broken default `.env.example`:** `Frontend/.env.example` sets `DEMO_MODE=false` and `JWT_SECRET=` (empty). Without Supabase configured, **every protected endpoint returns `401 Unauthorized`**.
- **In-memory Auth & Artisan Onboarding:** `POST /api/auth/register-artisan`, `POST /api/auth/switch-role`, `GET /api/artisans/pending`, `POST /api/artisans/:id/accept`, and `POST /api/artisans/:id/reject` only mutate in-memory `db.users`, `db.artisans`, and `db.cooperatives` instead of `identity.users`, `trust.artisans`, and `trust.verification_requests`.

### 3.3 Layer 1 Physical Authentication Gaps (`TRD.md` §2, §6, §7)
- **Strict 1:1 vs 1:N Violation:** `TRD.md` §7 states Layer 1 must be **strict 1:1 targeted physical authentication** (`QR ID -> Exact Product -> Exact Reference Data`) with no fallback to default products. However, `Backend/ml_api.py` `/ml/verify` (line 307) always executes `verify_query_image_1_to_n(...)` across the whole registry and then picks `req.product_id` from `candidate_rankings` (falling back to `candidate_rankings[0]` if `req.product_id` is not found in rankings!).
- **Missing Product-Specific 1:1 Endpoint / Mode:** When `req.product_id` is passed to `/ml/verify`, it must load **only** that product's enrolled fingerprint from `ProductRegistry` (and return `PRODUCT_NOT_FOUND` / `QR_NOT_FOUND` if missing), never falling back to another candidate.
- **Scikit-learn Pickle Mismatch:** `Backend/models/random_forest.joblib` was serialized with `scikit-learn 1.7.2` and emits `InconsistentVersionWarning` under `1.9.0`. It should be re-trained/re-exported with `train.py` in the active environment.
- **Disk vs. DB Fingerprint Sync:** `Backend/ml_api.py` stores fingerprints in `Backend/data/fingerprints/*.json` + `*.npz`, while `002_production_schema.sql` defines `catalog.roi_fingerprints` and `authentication.authentication_scans` / `verification_metrics`. Scans performed via `/api/products/:id/physical-check` are not persisted to `authentication.authentication_scans` or `authentication.verification_metrics`.

### 3.4 Layer 2 Counterfeit Intelligence Gaps (`TRD.md` §8, `PRD.md` §6)
- **Failing Duplicate Detector Test:** `tests/test_layer2_duplicate.py::TestDuplicateDetector::test_unrelated_detection` fails because `DuplicateDetector.find_related()` links an unrelated `P005` low-similarity event to `CF-2026-000001`.
- **Disconnected Node & Python Layer 2 Stores:** `CounterfeitService` (`Frontend/server/modules/counterfeit/counterfeit.service.ts`) stores marketplace fraud alerts in `db.fraudAlerts` (in-memory), while `ml_api.py` stores physical counterfeit incidents in `Backend/data/layer2/`. `GET /api/fraud-alerts/intelligence/dashboard` merges them ad-hoc, and `POST /api/fraud-alerts/:id/review` only updates the in-memory map.

---

## 4. Plan to Make the Backend Workable Without Changing the Frontend

> **Rule:** Zero edits to `Frontend/src/**`. All changes are confined to `Frontend/server/**`, `Frontend/.env`, and `Backend/**`.

### Phase 1: Stabilize Environment, Config & Test Hygiene (Quick Wins)
1. **Create `Frontend/.env`** from `.env.example` with working local defaults:
   - `NODE_ENV=development` (or `production` with a real `JWT_SECRET`)
   - `DEMO_MODE=true` (until full password login UI is added, since `Frontend/src/components/common/AuthModal.tsx` uses `/auth/switch-role` and `/auth/demo-users`)
   - `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/kaarigya`
   - `ML_SERVICE_URL=http://127.0.0.1:8000`
2. **Fix `Frontend/server/config/db.ts` & `isDbAvailable()`:**
   - Add an async `checkDbConnection()` health probe at startup (`SELECT 1`) that sets a `dbConnected` boolean flag and logs clearly whether PostgreSQL is active or falling back to in-memory mode, instead of assuming `getPool() !== null` means PG is reachable.
3. **Fix `Backend/` Test & Model Hygiene:**
   - Guard top-level execution in `Backend/test_label_workflow.py` and `Backend/test_pipeline.py` with `if __name__ == "__main__":` (or convert to proper `pytest` tests using `TestClient`) so `pytest` from `Backend/` runs cleanly.
   - Fix `DuplicateDetector.find_related()` in `Backend/layer2/incident/duplicate_detector.py` so `test_unrelated_detection` passes (63/63 passing).
   - Re-run `Backend/train.py` to regenerate `Backend/models/random_forest.joblib` under `scikit-learn 1.9.0` (eliminating `InconsistentVersionWarning`).
   - Deprecate/archive `Backend/main.py`, `Backend/api/`, and `Backend/db/` (or add `sqlalchemy` only if needed) so `Backend/ml_api.py` is the single unambiguous Python service.

### Phase 2: Complete PostgreSQL Schema & Seeds (`Frontend/server/db/`)
1. **Fix `Frontend/server/db/seeds/002_seed_demo_data.sql`:**
   - Replace invalid UUIDs `'cat-00000001-...'` with valid v4 UUIDs (e.g., `'c0000001-0000-4000-8000-000000000001'`).
2. **Add `003_complete_domain_tables.sql` migration** (non-destructive `CREATE TABLE IF NOT EXISTS`) to support all Frontend modules that `002_production_schema.sql` omitted:
   - `catalog.passports` (`id`, `product_id`, `passport_version`, `status`, `qr_code_hash`, `nfc_tag_uid`, `public_url_slug`, `latest_event_hash`, `created_at`, `updated_at`)
   - `catalog.trust_scores` (`id`, `product_id`, `composite_score`, `artisan_factor`, `coop_factor`, `evidence_factor`, `provenance_factor`, `calculated_at`)
   - `trust.compensation_records` (`id`, `product_id`, `gross_sale_amount`, `artisan_payout`, `cooperative_fee`, `logistics_materials`, `platform_fee`, `currency`, `payout_status`, `disbursement_tx_id`, `disbursed_at`, `created_at`)
   - `trust.disputes` (`id`, `product_id`, `initiator_id`, `initiator_name`, `reason`, `description`, `evidence_urls`, `status`, `resolution_notes`, `resolved_by`, `resolved_at`, `created_at`)
   - `intelligence.marketplace_listings` (`id`, `platform_name`, `external_url`, `claimed_seller_name`, `scraped_title`, `scraped_description`, `scraped_price`, `currency`, `scraped_images`, `claimed_passport_id`, `created_at`)
3. **Run & verify `npm run seed`** in `Frontend/` against local PostgreSQL 16+.

### Phase 3: Wire All Express Services to PostgreSQL (Preserving `/api/*` Contracts)
Implement `.pg.service.ts` (or unified repository layer) for every remaining module in `Frontend/server/modules/` when `dbConnected === true`, keeping the exact JSON response shapes expected by `Frontend/src/services/api.ts`:

| Module | Endpoints Preserved | Target PG Tables |
| --- | --- | --- |
| **Auth** | `GET /api/auth/me`, `POST /api/auth/switch-role`, `GET /api/auth/demo-users`, `POST /api/auth/register-artisan` | `identity.users`, `trust.artisans`, `trust.cooperative_guilds`, `trust.verification_requests` |
| **Artisans** | `GET /api/artisans`, `GET /api/artisans/cooperatives`, `GET /api/artisans/pending`, `GET /api/artisans/:id`, `PATCH /api/artisans/:id`, `POST /api/artisans/:id/accept`, `POST /api/artisans/:id/reject` | `trust.artisans`, `trust.cooperative_guilds`, `trust.verification_requests`, `audit.audit_log` |
| **Products** | `PATCH /api/products/:id`, `POST /api/products/:id/evidence` (in addition to existing `list`, `get`, `lookup`, `create`) | `catalog.products`, `catalog.product_evidence`, `audit.provenance_ledger` |
| **Passports** | `POST /api/passports`, `GET /api/passports/:id`, `GET /api/passports/qr/:qrHash` | `catalog.passports`, `catalog.products`, `catalog.trust_scores`, `audit.provenance_ledger` |
| **Verification** | `POST /api/verify/:productId`, `POST /api/products/:id/physical-check`, `POST /api/verify/physical-1-to-n` | `catalog.products`, `catalog.trust_scores`, `authentication.authentication_scans`, `authentication.verification_metrics`, `intelligence.counterfeit_incidents`, `audit.provenance_ledger` |
| **Provenance** | `GET /api/products/:id/provenance`, `POST /api/products/:id/provenance/validate` | `audit.provenance_ledger` |
| **Counterfeit** | `POST /api/listings/analyze`, `GET /api/fraud-alerts`, `GET /api/fraud-alerts/:id`, `POST /api/fraud-alerts/:id/review`, `GET /api/fraud-alerts/intelligence/*` | `intelligence.marketplace_listings`, `intelligence.counterfeit_incidents`, `intelligence.risk_alerts`, `audit.provenance_ledger` |
| **Compensation** | `GET /api/products/:id/compensation`, `POST /api/products/:id/compensation` | `trust.compensation_records`, `catalog.products`, `audit.provenance_ledger` |
| **Disputes** | `GET /api/disputes`, `POST /api/disputes`, `POST /api/disputes/:id/resolve` | `trust.disputes`, `catalog.products`, `audit.provenance_ledger` |

### Phase 4: Enforce TRD Compliance in Python ML Service (`Backend/ml_api.py`)
1. **True 1:1 Mode in `/ml/verify`:**
   - When `req.product_id` is provided (which `VerificationService.physicalCheck` always sends), look up **only** that exact product in `ProductRegistry`.
   - If not enrolled, return a structured `404` / `PRODUCT_NOT_FOUND` (no fallback to `candidate_rankings[0]`).
   - Run feature extraction + matching + RSA manifest verification strictly against that single product's stored fingerprint.
   - Keep `verify_query_image_1_to_n` strictly for `/api/verify/physical-1-to-n` (when `req.product_id` is `None` or `'1-to-n-query'`).
2. **Pre-seed Demo Product Fingerprint:**
   - Ensure the seeded demo product (`K7B9X3Q` / `CRAFT-OD-2026-00124`) has a corresponding enrolled fingerprint in `Backend/data/fingerprints/` (or auto-enroll on startup if missing) so out-of-the-box buyer QR + physical verification works immediately.
3. **Persist Layer 1 Scan Metrics & Layer 2 Incidents to PostgreSQL:**
   - Either have `VerificationService` (Node) write the returned `mlResponse` metrics into `authentication.authentication_scans`, `authentication.verification_metrics`, and `intelligence.counterfeit_incidents`, or share PostgreSQL directly. Doing it in Node's `VerificationService` keeps `Backend/ml_api.py` stateless/focused on CV+ML and avoids dual DB connection pools.

### Phase 5: End-to-End Verification Checklist
1. `cd Backend && python -m pytest tests/ -v` → **63/63 passed**.
2. `cd Frontend && npm run migrate && npm run seed` → **0 SQL errors**.
3. Start `Backend/ml_api.py` (port `8000`) and `Frontend/server.ts` (port `3001`).
4. Verify `/api/health` reports `mlService.status === "healthy"` and PostgreSQL connected.
5. Run full E2E flow without touching `Frontend/src/**`:
   - Register new artisan → Cooperative approves → `KAL-ART-*` ID generated.
   - Verified artisan registers product → 7-char ID + QR + ML fingerprint + RSA signature + PG row created.
   - Buyer scans QR / runs physical check → `1:1` ML verification succeeds for genuine image, flags counterfeit + creates Layer 2 incident for mismatched image.
   - Cooperative/Admin views Counterfeit Intelligence dashboard, reviews alert, records compensation, and resolves dispute — all persisted across server restarts.
