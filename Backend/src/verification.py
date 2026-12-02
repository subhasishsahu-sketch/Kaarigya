"""
Kalakriti — Layer 1 Physical Verification Module (1:1 Targeted & 1:N Discovery).

Implements TRD §7 & §9.2:
1. Strict 1:1 targeted authentication (QR ID -> Exact Product -> Exact Reference)
   with zero fallback to unrelated products.
2. Pre-scoring SHA-256 cryptographic manifest integrity check (RSA excluded).
3. Pre-flight image quality gate & single optimal ROI detection.
4. Dual-path ROI verification:
   - Keypoint-Rich path: ORB/AKAZE + Lowe Ratio + RANSAC Homography + LBP + GLCM
   - Low-Texture fallback: NCC + Phase Correlation + SSIM + Gradient Similarity
5. Calibrated Logistic Regression probability + cascading deterministic logic gate
   distinctly separating AUTHENTIC, SUSPICIOUS, and INSUFFICIENT_EVIDENCE.
"""

import os
import time
import logging
from pathlib import Path
from datetime import datetime
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple, Any

import cv2
import numpy as np
from skimage.metrics import structural_similarity as ssim

from src.utils import VerificationStatus, ConfidenceLevel, load_json
from src.image_loader import normalize_image
from src.roi_detection import select_roi, TextureROI
from src.image_quality import analyze_quality, QualityReport
from src.preprocessing import preprocess_roi
from src.feature_extraction import (
    generate_fingerprint,
    PhysicalFingerprint,
    draw_keypoints_preview,
    CURRENT_FEATURE_VERSION,
    CURRENT_PREPROCESSING_VERSION,
    CURRENT_MODEL_VERSION,
)
from src.matching import match_descriptors
from src.ransac import estimate_ransac
from src.texture_features import compare_lbp_histograms
from src.glcm_features import compare_glcm_features
from src.feature_vector import build_feature_vector, feature_dict_to_array
from src.registry import ProductRegistry

logger = logging.getLogger(__name__)


# =============================================================================
# Data Classes
# =============================================================================

@dataclass
class CandidateMatch:
    """Match comparison against a single registered product."""
    product_id: str
    similarity_score: float             # In [0, 1]
    genuine_probability: float
    feature_dict: Dict[str, float]
    ransac_inliers: int
    candidate_matches: int
    lbp_similarity: float
    glcm_similarity: float
    reprojection_error: float
    inlier_ratio: float = 0.0
    ssim_score: float = 0.0
    gradient_similarity: float = 0.0
    ncc_score: float = 0.0
    phase_correlation: float = 0.0
    feature_path: str = "KEYPOINT_RICH"
    hard_threshold_passed: bool = True


@dataclass
class VerificationResult:
    """Final result of Layer 1 verification (1:1 or 1:N)."""
    query_name: str
    status: VerificationStatus
    decision: str                       # Display decision
    physical_decision: str              # "VERIFIED", "NOT_VERIFIED", or failure code
    digital_decision: str               # "VERIFIED", "INVALID", or "N/A"
    final_decision: str                 # "AUTHENTIC", "COUNTERFEIT / ...", "INSUFFICIENT_EVIDENCE"
    confidence: ConfidenceLevel
    matched_product_id: str
    best_candidate_id: str
    similarity: float
    threshold: float
    roi_quality: float
    quality_report: Optional[QualityReport] = None
    roi: Optional[TextureROI] = None
    failure_reason: str = ""
    candidate_rankings: List[CandidateMatch] = field(default_factory=list)
    digital_manifest_summary: Dict[str, Any] = field(default_factory=dict)
    reason_codes: List[str] = field(default_factory=list)
    digital_verification: str = "PASS"   # TRD §9.2: PASS / FAIL
    roi_verification: str = "PASS"       # TRD §9.2: PASS / FAIL
    final_result: str = "AUTHENTIC"      # TRD §9.2: AUTHENTIC / SUSPICIOUS / INSUFFICIENT_EVIDENCE

    # Versioning & Performance Diagnostics
    model_version: str = CURRENT_MODEL_VERSION
    feature_version: str = CURRENT_FEATURE_VERSION
    preprocessing_version: str = CURRENT_PREPROCESSING_VERSION
    processing_time: float = 0.0
    timestamp: str = ""

    def to_dict(self) -> Dict[str, Any]:
        top_cand = self.candidate_rankings[0] if self.candidate_rankings else None
        return {
            "query_image": self.query_name,
            "product_id": self.matched_product_id,
            "qr_id": self.matched_product_id,
            "best_candidate": self.best_candidate_id,
            "similarity": round(float(self.similarity), 4),
            "similarity_percent": f"{self.similarity * 100:.1f}%",
            "physical_score": int(round(float(self.similarity) * 100)),
            "threshold": round(float(self.threshold), 4),
            "threshold_percent": f"{self.threshold * 100:.1f}%",
            "decision": self.decision,
            "physical_decision": self.physical_decision,
            "digital_decision": self.digital_decision,
            "final_decision": self.final_decision,
            "digital_verification": self.digital_verification,
            "roi_verification": self.roi_verification,
            "final_result": self.final_result,
            "reason_codes": self.reason_codes,
            "status": self.status.value,
            "confidence": self.confidence.value,
            "roi_quality": round(float(self.roi_quality), 4),
            "failure_reason": self.failure_reason,
            "model_version": self.model_version,
            "feature_version": self.feature_version,
            "preprocessing_version": self.preprocessing_version,
            "processing_time_seconds": round(float(self.processing_time), 3),
            "timestamp": self.timestamp or datetime.now().isoformat(),
            "digital_manifest_summary": self.digital_manifest_summary,
            "metrics": {
                "ransac_inliers": top_cand.ransac_inliers if top_cand else 0,
                "inlier_ratio": round(float(top_cand.inlier_ratio), 4) if top_cand else 0.0,
                "reprojection_error": round(float(top_cand.reprojection_error), 4) if top_cand else 100.0,
                "ssim_score": round(float(top_cand.ssim_score), 4) if top_cand else 0.0,
                "gradient_similarity": round(float(top_cand.gradient_similarity), 4) if top_cand else 0.0,
                "ncc_score": round(float(top_cand.ncc_score), 4) if top_cand else 0.0,
                "phase_correlation": round(float(top_cand.phase_correlation), 4) if top_cand else 0.0,
                "ml_probability": round(float(top_cand.genuine_probability), 4) if top_cand else 0.0,
                "hard_threshold_passed": top_cand.hard_threshold_passed if top_cand else False,
                "feature_path": top_cand.feature_path if top_cand else "NONE",
            },
            "total_candidates_searched": len(self.candidate_rankings),
            "top_candidates": [
                {
                    "product_id": c.product_id,
                    "similarity": round(float(c.similarity_score), 4),
                    "ransac_inliers": c.ransac_inliers,
                    "lbp_similarity": round(float(c.lbp_similarity), 4),
                    "glcm_similarity": round(float(c.glcm_similarity), 4),
                }
                for c in self.candidate_rankings[:5]
            ],
        }


# =============================================================================
# Threshold Helper
# =============================================================================

def _resolve_threshold(
    config: dict,
    threshold_override: Optional[float],
    threshold_file_path: Optional[str],
) -> float:
    if threshold_override is not None:
        return float(threshold_override)
    if threshold_file_path:
        tp = Path(threshold_file_path)
        if not tp.is_absolute():
            tp = Path(__file__).resolve().parent.parent / tp
        if tp.exists():
            threshold_file_path = str(tp)
        elif not os.path.exists(threshold_file_path):
            threshold_file_path = ""
    if threshold_file_path and os.path.exists(threshold_file_path):
        try:
            t_data = load_json(threshold_file_path)
            return float(t_data.get("threshold", t_data.get("recommended_threshold", 0.85)))
        except Exception as e:
            logger.warning(f"Could not load threshold from {threshold_file_path}: {e}")
    return float(config.get("decision", {}).get("verification_threshold", 0.85))


# =============================================================================
# Low-Texture Fallback Similarity (NCC, Phase Correlation, SSIM, Gradient)
# =============================================================================

def _compare_low_texture(query_gray: np.ndarray, ref_gray: np.ndarray) -> Dict[str, float]:
    """
    Compare two grayscale ROI patches for low-texture craft surfaces (TRD §7.1):
    NCC, Phase Correlation, SSIM, and Gradient Similarity.
    """
    target_size = (ref_gray.shape[1], ref_gray.shape[0])
    q_resized = cv2.resize(query_gray, target_size, interpolation=cv2.INTER_AREA)

    # 1. Normalized Cross-Correlation (NCC)
    try:
        res = cv2.matchTemplate(q_resized.astype(np.float32), ref_gray.astype(np.float32), cv2.TM_CCOEFF_NORMED)
        ncc_raw = float(np.max(res))
        ncc_score = max(0.0, min(1.0, (ncc_raw + 1.0) / 2.0 if ncc_raw < 0 else ncc_raw))
    except Exception:
        ncc_score = 0.0

    # 2. Phase Correlation
    try:
        q_f = np.float32(q_resized)
        r_f = np.float32(ref_gray)
        _, response = cv2.phaseCorrelate(r_f, q_f)
        phase_score = max(0.0, min(1.0, float(response)))
    except Exception:
        phase_score = 0.0

    # 3. Structural Similarity Index (SSIM)
    try:
        ssim_val = float(ssim(ref_gray, q_resized, data_range=255))
        ssim_score = max(0.0, min(1.0, ssim_val))
    except Exception:
        ssim_score = 0.0

    # 4. Gradient Similarity (Sobel magnitude cosine similarity)
    try:
        gx_q = cv2.Sobel(q_resized, cv2.CV_32F, 1, 0, ksize=3)
        gy_q = cv2.Sobel(q_resized, cv2.CV_32F, 0, 1, ksize=3)
        mag_q = cv2.magnitude(gx_q, gy_q).ravel()

        gx_r = cv2.Sobel(ref_gray, cv2.CV_32F, 1, 0, ksize=3)
        gy_r = cv2.Sobel(ref_gray, cv2.CV_32F, 0, 1, ksize=3)
        mag_r = cv2.magnitude(gx_r, gy_r).ravel()

        denom = float(np.linalg.norm(mag_q) * np.linalg.norm(mag_r))
        grad_sim = max(0.0, min(1.0, float(np.dot(mag_q, mag_r) / denom))) if denom > 1e-9 else 0.0
    except Exception:
        grad_sim = 0.0

    return {
        "ncc_score": ncc_score,
        "phase_correlation": phase_score,
        "ssim_score": ssim_score,
        "gradient_similarity": grad_sim,
    }


def _manifest_summary_from_record(rec) -> Dict[str, Any]:
    if not rec or not rec.manifest:
        return {}
    return {
        "product_name": rec.product_name,
        "manufacturer_id": rec.manufacturer_id,
        "category": rec.category,
        "batch_number": rec.batch_number,
        "manufacturing_location": rec.manufacturing_location,
        "registered_at": rec.registration_timestamp,
        "manifest_hash": rec.manifest_hash or "",
        "sha256_integrity": True,
    }


# =============================================================================
# Strict 1:1 Targeted Verification Engine (TRD §7)
# =============================================================================

def verify_query_image_1_to_1(
    query_image: np.ndarray,
    target_product_id: str,
    query_name: str,
    registry: ProductRegistry,
    model,
    scaler,
    feature_names: List[str],
    config: dict,
    threshold_override: Optional[float] = None,
    threshold_file_path: Optional[str] = "artifacts/thresholds/threshold.json",
) -> VerificationResult:
    """
    Strict 1:1 physical authentication for a specific QR / Product ID (TRD §7).
    Never falls back to another product in the registry.
    """
    t_start = time.time()
    timestamp_iso = datetime.now().isoformat()
    threshold = _resolve_threshold(config, threshold_override, threshold_file_path)

    # 1. Exact Product Lookup
    rec = registry.get_product(target_product_id)
    if rec is None or rec.fingerprint is None:
        return VerificationResult(
            query_name=query_name,
            status=VerificationStatus.PRODUCT_NOT_FOUND,
            decision="PRODUCT NOT FOUND",
            physical_decision="NOT_FOUND",
            digital_decision="FAIL",
            final_decision="PRODUCT_NOT_FOUND",
            digital_verification="FAIL",
            roi_verification="FAIL",
            final_result="SUSPICIOUS",
            reason_codes=["PRODUCT_NOT_FOUND", "QR_NOT_FOUND"],
            confidence=ConfidenceLevel.LOW,
            matched_product_id=target_product_id,
            best_candidate_id="NONE",
            similarity=0.0,
            threshold=threshold,
            roi_quality=0.0,
            failure_reason=f"Product '{target_product_id}' is not enrolled in the physical fingerprint registry.",
            processing_time=time.time() - t_start,
            timestamp=timestamp_iso,
        )

    # 2. Pre-Scoring Cryptographic Integrity Check (SHA-256 only, TRD §7.2)
    is_digital_valid, digital_msg = registry.validate_product(target_product_id)
    manifest_summary = _manifest_summary_from_record(rec)
    if not is_digital_valid:
        logger.warning(f"Cryptographic pre-check failed for {target_product_id}: {digital_msg}")
        return VerificationResult(
            query_name=query_name,
            status=VerificationStatus.SUSPICIOUS,
            decision="COUNTERFEIT / DIGITAL_ID_INVALID",
            physical_decision="SKIPPED",
            digital_decision="INVALID",
            final_decision="COUNTERFEIT / DIGITAL_ID_INVALID",
            digital_verification="FAIL",
            roi_verification="FAIL",
            final_result="SUSPICIOUS",
            reason_codes=["HASH_MISMATCH", "DIGITAL_SIGNATURE_INVALID"],
            confidence=ConfidenceLevel.LOW,
            matched_product_id=target_product_id,
            best_candidate_id=target_product_id,
            similarity=0.0,
            threshold=threshold,
            roi_quality=0.0,
            digital_manifest_summary=manifest_summary,
            failure_reason=digital_msg,
            processing_time=time.time() - t_start,
            timestamp=timestamp_iso,
        )

    # 3. Pre-flight Quality & ROI Detection
    quality_report = analyze_quality(query_image, query_name, config)
    normalized_query, _ = normalize_image(query_image, config)
    query_roi = select_roi(normalized_query, query_name, config)

    if query_roi is None or not query_roi.is_valid:
        reason = query_roi.failure_reason if query_roi else "Failed to locate suitable texture surface"
        return VerificationResult(
            query_name=query_name,
            status=VerificationStatus.INSUFFICIENT_EVIDENCE,
            decision="INSUFFICIENT EVIDENCE",
            physical_decision="INSUFFICIENT_EVIDENCE",
            digital_decision="VERIFIED",
            final_decision="INSUFFICIENT_EVIDENCE",
            digital_verification="PASS",
            roi_verification="FAIL",
            final_result="INSUFFICIENT_EVIDENCE",
            reason_codes=["ROI_NOT_VERIFIED", "INSUFFICIENT_IMAGE_EVIDENCE"],
            confidence=ConfidenceLevel.LOW,
            matched_product_id=target_product_id,
            best_candidate_id=target_product_id,
            similarity=0.0,
            threshold=threshold,
            roi_quality=query_roi.quality_score if query_roi else 0.0,
            quality_report=quality_report,
            roi=query_roi,
            digital_manifest_summary=manifest_summary,
            failure_reason=reason,
            processing_time=time.time() - t_start,
            timestamp=timestamp_iso,
        )

    # 4. Preprocess & Extract Fingerprint
    orig_gray, proc_gray = preprocess_roi(query_roi.roi_image, config)
    query_fp = generate_fingerprint(
        processed_gray=proc_gray,
        item_id=query_name,
        roi_position=query_roi.position,
        roi_size=query_roi.size,
        config=config,
        roi_quality=query_roi.quality_score,
    )
    if query_fp is None:
        return VerificationResult(
            query_name=query_name,
            status=VerificationStatus.INSUFFICIENT_EVIDENCE,
            decision="INSUFFICIENT EVIDENCE",
            physical_decision="INSUFFICIENT_EVIDENCE",
            digital_decision="VERIFIED",
            final_decision="INSUFFICIENT_EVIDENCE",
            digital_verification="PASS",
            roi_verification="FAIL",
            final_result="INSUFFICIENT_EVIDENCE",
            reason_codes=["INSUFFICIENT_IMAGE_EVIDENCE"],
            confidence=ConfidenceLevel.LOW,
            matched_product_id=target_product_id,
            best_candidate_id=target_product_id,
            similarity=0.0,
            threshold=threshold,
            roi_quality=query_roi.quality_score,
            quality_report=quality_report,
            roi=query_roi,
            digital_manifest_summary=manifest_summary,
            failure_reason="Could not extract physical features from query ROI.",
            processing_time=time.time() - t_start,
            timestamp=timestamp_iso,
        )

    ref_fp = rec.fingerprint
    min_kps_keypoint_path = int(config.get("matching", {}).get("min_matches", 8))
    min_inliers = int(config.get("ransac", {}).get("min_inliers", 6))

    # Compute supplemental low-texture metrics when reference ROI patch exists
    lt_metrics = (
        _compare_low_texture(proc_gray, ref_fp.roi_patch)
        if ref_fp.roi_patch is not None
        else {"ncc_score": 0.0, "phase_correlation": 0.0, "ssim_score": 0.0, "gradient_similarity": 0.0}
    )

    use_keypoint_path = (
        query_fp.num_keypoints >= min_kps_keypoint_path
        and ref_fp.num_keypoints >= min_kps_keypoint_path
        and query_fp.descriptors is not None
        and ref_fp.descriptors is not None
    )

    if use_keypoint_path:
        cand = compare_fingerprints(
            query_fp=query_fp,
            ref_fp=ref_fp,
            product_id=target_product_id,
            model=model,
            scaler=scaler,
            feature_names=feature_names,
            config=config,
            query_quality_score=query_roi.quality_score,
            roi_size=query_roi.size,
        )
        cand.ssim_score = lt_metrics["ssim_score"]
        cand.gradient_similarity = lt_metrics["gradient_similarity"]
        cand.ncc_score = lt_metrics["ncc_score"]
        cand.phase_correlation = lt_metrics["phase_correlation"]
        cand.feature_path = "KEYPOINT_RICH"
        cand.hard_threshold_passed = cand.ransac_inliers >= min_inliers

        # TRD §7.3 Cascading Logic Gate: ML cannot override hard geometric failure
        if not cand.hard_threshold_passed:
            physical_passed = False
            similarity = min(cand.similarity_score, 0.55)
            cand.similarity_score = similarity
            reason_codes = ["RANSAC_HARD_THRESHOLD_FAILED", "PHYSICAL_MISMATCH"]
            reason_str = (
                f"Physical hard threshold failed for '{target_product_id}': "
                f"RANSAC inliers={cand.ransac_inliers} < minimum {min_inliers}."
            )
        elif cand.similarity_score >= threshold:
            physical_passed = True
            similarity = cand.similarity_score
            reason_codes = []
            reason_str = (
                f"1:1 Physical fingerprint matched '{target_product_id}' "
                f"with {similarity * 100:.1f}% similarity ({cand.ransac_inliers} RANSAC inliers)."
            )
        else:
            physical_passed = False
            similarity = cand.similarity_score
            reason_codes = ["PHYSICAL_MISMATCH"]
            reason_str = (
                f"1:1 Physical similarity ({similarity * 100:.1f}%) below threshold "
                f"({threshold * 100:.1f}%) for '{target_product_id}'."
            )
    else:
        # Low-Texture Fallback Path (TRD §7.1: NCC, Phase Correlation, SSIM, Gradient + LBP/GLCM)
        if ref_fp.roi_patch is None:
            return VerificationResult(
                query_name=query_name,
                status=VerificationStatus.INSUFFICIENT_EVIDENCE,
                decision="INSUFFICIENT EVIDENCE",
                physical_decision="INSUFFICIENT_EVIDENCE",
                digital_decision="VERIFIED",
                final_decision="INSUFFICIENT_EVIDENCE",
                digital_verification="PASS",
                roi_verification="FAIL",
                final_result="INSUFFICIENT_EVIDENCE",
                reason_codes=["INSUFFICIENT_IMAGE_EVIDENCE"],
                confidence=ConfidenceLevel.LOW,
                matched_product_id=target_product_id,
                best_candidate_id=target_product_id,
                similarity=0.0,
                threshold=threshold,
                roi_quality=query_roi.quality_score,
                quality_report=quality_report,
                roi=query_roi,
                digital_manifest_summary=manifest_summary,
                failure_reason="Low-texture surface without stored reference ROI patch.",
                processing_time=time.time() - t_start,
                timestamp=timestamp_iso,
            )

        lbp_sim = compare_lbp_histograms(ref_fp.lbp_histogram, query_fp.lbp_histogram).get("lbp_similarity", 0.0)
        glcm_sim = compare_glcm_features(ref_fp.glcm_vector, query_fp.glcm_vector).get("glcm_similarity", 0.0)
        lt_score = (
            0.30 * lt_metrics["ssim_score"]
            + 0.25 * lt_metrics["ncc_score"]
            + 0.20 * lt_metrics["gradient_similarity"]
            + 0.10 * lt_metrics["phase_correlation"]
            + 0.10 * lbp_sim
            + 0.05 * glcm_sim
        )
        lt_score = float(max(0.0, min(1.0, lt_score)))
        lt_threshold = min(threshold, 0.78)
        hard_ok = lt_metrics["ssim_score"] >= 0.45 and lt_metrics["ncc_score"] >= 0.45
        cand = CandidateMatch(
            product_id=target_product_id,
            similarity_score=lt_score,
            genuine_probability=lt_score,
            feature_dict={"ssim_score": lt_metrics["ssim_score"], "ncc_score": lt_metrics["ncc_score"]},
            ransac_inliers=0,
            candidate_matches=0,
            lbp_similarity=lbp_sim,
            glcm_similarity=glcm_sim,
            reprojection_error=0.0,
            inlier_ratio=0.0,
            ssim_score=lt_metrics["ssim_score"],
            gradient_similarity=lt_metrics["gradient_similarity"],
            ncc_score=lt_metrics["ncc_score"],
            phase_correlation=lt_metrics["phase_correlation"],
            feature_path="LOW_TEXTURE",
            hard_threshold_passed=hard_ok,
        )
        physical_passed = hard_ok and (lt_score >= lt_threshold)
        similarity = lt_score
        reason_codes = [] if physical_passed else ["LOW_TEXTURE_MISMATCH"]
        reason_str = (
            f"Low-texture fallback verified '{target_product_id}' ({lt_score * 100:.1f}%)."
            if physical_passed
            else f"Low-texture surface mismatch for '{target_product_id}' ({lt_score * 100:.1f}%)."
        )

    if physical_passed:
        status = VerificationStatus.VERIFIED
        final_result = "AUTHENTIC"
        display_decision = "AUTHENTIC"
        physical_decision_str = "VERIFIED"
        conf = ConfidenceLevel.HIGH if similarity >= threshold + 0.08 else ConfidenceLevel.MEDIUM
    else:
        status = VerificationStatus.SUSPICIOUS
        final_result = "SUSPICIOUS"
        display_decision = "COUNTERFEIT / PHYSICAL_MISMATCH"
        physical_decision_str = "NOT_VERIFIED"
        conf = ConfidenceLevel.LOW

    return VerificationResult(
        query_name=query_name,
        status=status,
        decision=display_decision,
        physical_decision=physical_decision_str,
        digital_decision="VERIFIED",
        final_decision=display_decision,
        digital_verification="PASS",
        roi_verification="PASS",
        final_result=final_result,
        reason_codes=reason_codes,
        confidence=conf,
        matched_product_id=target_product_id if physical_passed else target_product_id,
        best_candidate_id=target_product_id,
        similarity=similarity,
        threshold=threshold,
        roi_quality=query_roi.quality_score,
        quality_report=quality_report,
        roi=query_roi,
        failure_reason=reason_str,
        candidate_rankings=[cand],
        digital_manifest_summary=manifest_summary,
        model_version=query_fp.model_version,
        feature_version=query_fp.feature_version,
        preprocessing_version=query_fp.preprocessing_version,
        processing_time=time.time() - t_start,
        timestamp=timestamp_iso,
    )


# =============================================================================
# 1:N Verification Engine (Discovery Mode)
# =============================================================================

def verify_query_image_1_to_n(
    query_image: np.ndarray,
    query_name: str,
    registry: ProductRegistry,
    model,
    scaler,
    feature_names: List[str],
    config: dict,
    threshold_override: Optional[float] = None,
    threshold_file_path: Optional[str] = "artifacts/thresholds/threshold.json",
    debug_dir: Optional[str] = None,
) -> VerificationResult:
    """
    Perform 1:N discovery verification of a query photograph against all registered products.
    """
    t_start = time.time()
    timestamp_iso = datetime.now().isoformat()
    threshold = _resolve_threshold(config, threshold_override, threshold_file_path)

    quality_report = analyze_quality(query_image, query_name, config)
    registered_products = registry.list_products()
    if not registered_products:
        return VerificationResult(
            query_name=query_name,
            status=VerificationStatus.REGISTRY_EMPTY,
            decision="NOT VERIFIED / UNKNOWN",
            physical_decision="NOT_VERIFIED",
            digital_decision="N/A",
            final_decision="COUNTERFEIT / UNKNOWN",
            digital_verification="FAIL",
            roi_verification="FAIL",
            final_result="SUSPICIOUS",
            reason_codes=["REGISTRY_EMPTY"],
            confidence=ConfidenceLevel.LOW,
            matched_product_id="UNKNOWN",
            best_candidate_id="NONE",
            similarity=0.0,
            threshold=threshold,
            roi_quality=0.0,
            quality_report=quality_report,
            failure_reason="Registry database contains no registered products.",
            processing_time=time.time() - t_start,
            timestamp=timestamp_iso,
        )

    normalized_query, _ = normalize_image(query_image, config)
    query_roi = select_roi(normalized_query, query_name, config)
    if query_roi is None or not query_roi.is_valid:
        reason = query_roi.failure_reason if query_roi else "Failed to locate suitable texture surface"
        return VerificationResult(
            query_name=query_name,
            status=VerificationStatus.ROI_DETECTION_FAILED,
            decision="ROI DETECTION FAILED",
            physical_decision="ROI_DETECTION_FAILED",
            digital_decision="N/A",
            final_decision="COUNTERFEIT / UNKNOWN",
            digital_verification="PASS",
            roi_verification="FAIL",
            final_result="INSUFFICIENT_EVIDENCE",
            reason_codes=["ROI_NOT_VERIFIED", "INSUFFICIENT_IMAGE_EVIDENCE"],
            confidence=ConfidenceLevel.LOW,
            matched_product_id="UNKNOWN",
            best_candidate_id="NONE",
            similarity=0.0,
            threshold=threshold,
            roi_quality=query_roi.quality_score if query_roi else 0.0,
            quality_report=quality_report,
            roi=query_roi,
            failure_reason=reason,
            processing_time=time.time() - t_start,
            timestamp=timestamp_iso,
        )

    orig_gray, proc_gray = preprocess_roi(query_roi.roi_image, config)
    query_fingerprint = generate_fingerprint(
        processed_gray=proc_gray,
        item_id=query_name,
        roi_position=query_roi.position,
        roi_size=query_roi.size,
        config=config,
        roi_quality=query_roi.quality_score,
    )

    if query_fingerprint is None or query_fingerprint.num_keypoints < 4:
        return VerificationResult(
            query_name=query_name,
            status=VerificationStatus.INSUFFICIENT_FEATURES,
            decision="NOT VERIFIED / UNKNOWN",
            physical_decision="INSUFFICIENT_FEATURES",
            digital_decision="N/A",
            final_decision="COUNTERFEIT / UNKNOWN",
            digital_verification="PASS",
            roi_verification="FAIL",
            final_result="INSUFFICIENT_EVIDENCE",
            reason_codes=["INSUFFICIENT_IMAGE_EVIDENCE"],
            confidence=ConfidenceLevel.LOW,
            matched_product_id="UNKNOWN",
            best_candidate_id="NONE",
            similarity=0.0,
            threshold=threshold,
            roi_quality=query_roi.quality_score,
            quality_report=quality_report,
            roi=query_roi,
            failure_reason="Insufficient distinctive keypoints found in query ROI.",
            processing_time=time.time() - t_start,
            timestamp=timestamp_iso,
        )

    if debug_dir and config.get("debug", {}).get("save_keypoint_preview", True):
        kp_objs = [cv2.KeyPoint(x=p[0], y=p[1], size=10) for p in query_fingerprint.keypoint_coords]
        draw_keypoints_preview(
            orig_gray,
            kp_objs,
            query_name,
            os.path.join(debug_dir, f"{query_name}_query_keypoints.jpg"),
        )

    candidates = []
    min_inliers = int(config.get("ransac", {}).get("min_inliers", 6))

    for product_record in registered_products:
        pid = product_record.product_id
        ref_fp = product_record.fingerprint
        cand = compare_fingerprints(
            query_fp=query_fingerprint,
            ref_fp=ref_fp,
            product_id=pid,
            model=model,
            scaler=scaler,
            feature_names=feature_names,
            config=config,
            query_quality_score=query_roi.quality_score,
            roi_size=query_roi.size,
        )
        cand.hard_threshold_passed = cand.ransac_inliers >= min_inliers
        candidates.append(cand)

    candidates.sort(key=lambda c: c.similarity_score, reverse=True)
    best_candidate = candidates[0]
    best_similarity = best_candidate.similarity_score
    best_pid = best_candidate.product_id

    if best_similarity >= threshold:
        physical_passed = True
        physical_decision_str = "VERIFIED"
        matched_id = best_pid
        conf = ConfidenceLevel.HIGH if best_similarity >= threshold + 0.08 else ConfidenceLevel.MEDIUM
        reason_str = f"Physical surface fingerprint matched registered product '{best_pid}' with {best_similarity * 100:.1f}% confidence."
    else:
        physical_passed = False
        physical_decision_str = "NOT_VERIFIED / UNKNOWN"
        matched_id = "UNKNOWN"
        conf = ConfidenceLevel.LOW
        reason_str = (
            f"No registered fingerprint exceeded the verification threshold ({threshold * 100:.1f}%). "
            f"Best candidate was '{best_pid}' at {best_similarity * 100:.1f}%."
        )

    digital_passed = False
    digital_decision_str = "N/A"
    manifest_summary = {}

    if physical_passed:
        is_digital_valid, digital_msg = registry.validate_product(matched_id)
        if is_digital_valid:
            digital_passed = True
            digital_decision_str = "VERIFIED"
        else:
            digital_passed = False
            digital_decision_str = "INVALID"
            logger.warning(f"Digital identity validation failed for {matched_id}: {digital_msg}")
        manifest_summary = _manifest_summary_from_record(registry.get_product(matched_id))

    if physical_passed and digital_passed:
        status = VerificationStatus.VERIFIED
        final_decision_str = "AUTHENTIC"
        display_decision = "AUTHENTIC"
        final_result = "AUTHENTIC"
        digital_ver = "PASS"
        reason_codes: List[str] = []
    elif physical_passed and not digital_passed:
        status = VerificationStatus.SUSPICIOUS
        final_decision_str = "COUNTERFEIT / DIGITAL_ID_INVALID"
        display_decision = "COUNTERFEIT / DIGITAL_ID_INVALID"
        final_result = "SUSPICIOUS"
        digital_ver = "FAIL"
        reason_codes = ["HASH_MISMATCH", "DIGITAL_SIGNATURE_INVALID"]
        reason_str = f"Physical fingerprint matched '{matched_id}' but SHA-256 manifest verification failed."
    else:
        status = VerificationStatus.NOT_VERIFIED
        final_decision_str = "COUNTERFEIT / UNKNOWN"
        display_decision = "COUNTERFEIT / UNKNOWN"
        final_result = "SUSPICIOUS"
        digital_ver = "PASS"
        reason_codes = ["PHYSICAL_MISMATCH"]

    return VerificationResult(
        query_name=query_name,
        status=status,
        decision=display_decision,
        physical_decision=physical_decision_str,
        digital_decision=digital_decision_str,
        final_decision=final_decision_str,
        digital_verification=digital_ver,
        roi_verification="PASS",
        final_result=final_result,
        reason_codes=reason_codes,
        confidence=conf,
        matched_product_id=matched_id,
        best_candidate_id=best_pid,
        similarity=best_similarity,
        threshold=threshold,
        roi_quality=query_roi.quality_score,
        quality_report=quality_report,
        roi=query_roi,
        failure_reason=reason_str,
        candidate_rankings=candidates,
        digital_manifest_summary=manifest_summary,
        model_version=query_fingerprint.model_version,
        feature_version=query_fingerprint.feature_version,
        preprocessing_version=query_fingerprint.preprocessing_version,
        processing_time=time.time() - t_start,
        timestamp=timestamp_iso,
    )


# =============================================================================
# Pairwise Fingerprint Comparison
# =============================================================================

def compare_fingerprints(
    query_fp: PhysicalFingerprint,
    ref_fp: PhysicalFingerprint,
    product_id: str,
    model,
    scaler,
    feature_names: List[str],
    config: dict,
    query_quality_score: float,
    roi_size: Tuple[int, int],
) -> CandidateMatch:
    """
    Compare query fingerprint against a reference product fingerprint.
    Computes keypoint descriptor matching, RANSAC homography, LBP similarity,
    GLCM similarity, and calibrated Logistic Regression prediction.
    """
    match_res = match_descriptors(
        ref_descriptors=ref_fp.descriptors,
        ver_descriptors=query_fp.descriptors,
        ref_keypoints_coords=ref_fp.keypoint_coords,
        ver_keypoints_coords=query_fp.keypoint_coords,
        ref_id=product_id,
        ver_id="query",
        config=config,
    )

    if match_res is None or match_res.cross_checked_count < 4:
        ransac_ratio = 0.0
        reproj_err = 100.0
        spread = 0.0
        avg_dist = 256.0
        norm_matches = 0.0
        inlier_count = 0
        cand_matches = match_res.cross_checked_count if match_res else 0
    else:
        roi_area = float(roi_size[0] * roi_size[1])
        ransac_res = estimate_ransac(
            ref_keypoint_coords=ref_fp.keypoint_coords,
            ver_keypoint_coords=query_fp.keypoint_coords,
            ref_indices=match_res.matched_ref_indices,
            ver_indices=match_res.matched_ver_indices,
            matches=match_res.good_matches,
            roi_area=roi_area,
            config=config,
        )

        ransac_ratio = ransac_res.inlier_ratio if ransac_res.valid else 0.0
        reproj_err = ransac_res.reprojection_error_mean if ransac_res.valid else 100.0
        spread = ransac_res.spatial_spread if ransac_res.valid else 0.0
        avg_dist = ransac_res.avg_inlier_descriptor_distance if ransac_res.valid else 256.0
        max_kps = max(ref_fp.num_keypoints, query_fp.num_keypoints, 1)
        norm_matches = match_res.cross_checked_count / max_kps
        inlier_count = ransac_res.inlier_count
        cand_matches = match_res.cross_checked_count

    lbp_res = compare_lbp_histograms(
        ref_histogram=ref_fp.lbp_histogram,
        ver_histogram=query_fp.lbp_histogram,
    )
    lbp_sim = lbp_res.get("lbp_similarity", 0.0)

    glcm_res = compare_glcm_features(
        ref_glcm_vector=ref_fp.glcm_vector,
        ver_glcm_vector=query_fp.glcm_vector,
    )
    glcm_sim = glcm_res.get("glcm_similarity", 0.0)
    glcm_dist = glcm_res.get("glcm_distance", 1.0)

    roi_area = float(roi_size[0] * roi_size[1])
    use_extended = len(feature_names) > 8 if feature_names else False
    feat_dict = build_feature_vector(
        ransac_inlier_ratio=ransac_ratio,
        reprojection_error=reproj_err,
        spatial_spread=spread,
        avg_descriptor_distance=avg_dist,
        normalized_match_count=norm_matches,
        lbp_similarity=lbp_sim,
        glcm_similarity=glcm_sim,
        glcm_distance=glcm_dist,
        candidate_match_count=cand_matches,
        inlier_count=inlier_count,
        keypoint_density_ref=ref_fp.num_keypoints / roi_area * 10000.0,
        keypoint_density_ver=query_fp.num_keypoints / roi_area * 10000.0,
        quality_difference=abs(query_quality_score - ref_fp.roi_quality),
        use_extended=use_extended,
    )

    if model is not None and feature_names:
        feat_vector = feature_dict_to_array(feat_dict, feature_names).reshape(1, -1)
        if scaler is not None:
            feat_vector = scaler.transform(feat_vector)

        try:
            probs = model.predict_proba(feat_vector)[0]
            genuine_prob = float(probs[1]) if len(probs) == 2 else (float(probs[0]) if model.classes_[0] == 1 else 0.0)
        except Exception:
            genuine_prob = _heuristic_similarity(ransac_ratio, lbp_sim, glcm_sim, norm_matches, reproj_err)
    else:
        genuine_prob = _heuristic_similarity(ransac_ratio, lbp_sim, glcm_sim, norm_matches, reproj_err)

    heuristic_score = _heuristic_similarity(ransac_ratio, lbp_sim, glcm_sim, norm_matches, reproj_err)
    if inlier_count >= 12 and ransac_ratio > 0.6 and lbp_sim > 0.70:
        similarity = 0.6 * genuine_prob + 0.4 * heuristic_score
    elif inlier_count < 4 or ransac_ratio < 0.2:
        similarity = min(genuine_prob, heuristic_score)
    else:
        similarity = 0.5 * genuine_prob + 0.5 * heuristic_score

    return CandidateMatch(
        product_id=product_id,
        similarity_score=float(min(1.0, max(0.0, similarity))),
        genuine_probability=float(genuine_prob),
        feature_dict=feat_dict,
        ransac_inliers=inlier_count,
        candidate_matches=cand_matches,
        lbp_similarity=lbp_sim,
        glcm_similarity=glcm_sim,
        reprojection_error=reproj_err,
        inlier_ratio=float(ransac_ratio),
    )


def _heuristic_similarity(
    inlier_ratio: float,
    lbp_sim: float,
    glcm_sim: float,
    norm_matches: float,
    reproj_err: float,
) -> float:
    """Compute physical similarity score in [0, 1] combining geometry, LBP, and GLCM."""
    err_score = max(0.0, 1.0 - min(reproj_err, 20.0) / 20.0)
    score = (
        0.35 * inlier_ratio +
        0.25 * lbp_sim +
        0.20 * glcm_sim +
        0.10 * min(1.0, norm_matches * 3.0) +
        0.10 * err_score
    )
    return float(max(0.0, min(1.0, score)))
