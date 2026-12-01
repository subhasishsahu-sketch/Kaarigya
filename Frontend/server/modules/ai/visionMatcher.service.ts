// server/modules/ai/visionMatcher.service.ts
import { MLClientService, MLVerifyResponse } from './mlClient.service';

export interface PhysicalMatchResult {
  similarityScore: number;
  similarityPercent?: string;
  physicalScore?: number;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status?: string;
  decision?: string;
  physicalDecision?: string;
  digitalDecision?: string;
  finalDecision?: string;
  finalResult?: 'AUTHENTIC' | 'SUSPICIOUS' | 'INSUFFICIENT_EVIDENCE' | 'ERROR';
  digitalVerification?: 'PASS' | 'FAIL';
  roiVerification?: 'PASS' | 'FAIL';
  reasonCodes?: string[];
  matchedEvidence: Array<{
    evidenceId: string;
    label: string;
    imageUrl: string;
    confidence: number;
  }>;
  explanation: string;
  keyFeaturePoints: {
    weaveDensityMatch: boolean;
    motifAlignmentMatch: boolean;
    colorPaletteVariance: number;
    patinaTextureAuthenticity: number;
  };
  metrics?: {
    ransacInliers: number;
    inlierRatio?: number;
    reprojectionError?: number;
    ssimScore?: number;
    gradientSimilarity?: number;
    nccScore?: number;
    lbpSimilarity: number;
    glcmSimilarity: number;
    roiQuality: number;
    mlProbability?: number;
    hardThresholdPassed?: boolean;
    featurePath?: string;
    processingTimeSeconds: number;
  };
  digitalIdentity?: {
    manifestHash?: string;
    hasSignature?: boolean;
    sha256Integrity?: boolean;
    digitalDecision?: string;
  };
  layer2Incident?: Record<string, any> | null;
}

/**
 * Computer Vision & Feature Matching Service
 * Delegates physical image analysis to the Python ML Engine (ORB/AKAZE + LBP + GLCM + RANSAC + SHA-256 Manifest).
 */
export async function matchPhysicalProduct(
  productId: string,
  uploadedImageBase64OrUrl: string,
  registeredEvidence: Array<{ id: string; label: string; fileUrl: string; fileHash: string }>,
  locationMeta?: { latitude?: number; longitude?: number; city?: string; state?: string; country?: string }
): Promise<PhysicalMatchResult> {
  const isBase64 = uploadedImageBase64OrUrl.startsWith('data:') || uploadedImageBase64OrUrl.length > 500;

  const mlResponse: MLVerifyResponse | null = await MLClientService.verifyProduct({
    imageBase64: isBase64 ? uploadedImageBase64OrUrl : undefined,
    imageUrl: !isBase64 ? uploadedImageBase64OrUrl : undefined,
    productId,
    latitude: locationMeta?.latitude,
    longitude: locationMeta?.longitude,
    city: locationMeta?.city,
    state: locationMeta?.state,
    country: locationMeta?.country,
  });

  if (mlResponse && mlResponse.success && mlResponse.verification) {
    const v: any = mlResponse.verification;
    const similarity = v.similarity ?? 0.0;
    const finalResult: 'AUTHENTIC' | 'SUSPICIOUS' | 'INSUFFICIENT_EVIDENCE' =
      v.final_result ||
      (v.status === 'AUTHENTIC' || v.status === 'VERIFIED'
        ? 'AUTHENTIC'
        : v.status === 'INSUFFICIENT_EVIDENCE' ||
          v.status === 'ROI_DETECTION_FAILED' ||
          v.status === 'IMAGE_QUALITY_POOR' ||
          v.status === 'INSUFFICIENT_FEATURES'
        ? 'INSUFFICIENT_EVIDENCE'
        : 'SUSPICIOUS');

    const isAuthentic = finalResult === 'AUTHENTIC';
    const isInsufficient = finalResult === 'INSUFFICIENT_EVIDENCE';
    const isSuspicious = !isAuthentic && !isInsufficient;

    const riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' = isAuthentic
      ? 'LOW'
      : isInsufficient
      ? 'MEDIUM'
      : similarity < 0.4
      ? 'CRITICAL'
      : 'HIGH';

    const bestCand = mlResponse.best_candidate;
    const m = v.metrics || {};
    const inliers = m.ransac_inliers ?? bestCand?.ransac_inliers ?? 0;
    const lbpSim = bestCand?.lbp_similarity ?? 0.0;
    const glcmSim = bestCand?.glcm_similarity ?? 0.0;

    const explanation = isAuthentic
      ? `Real-time physical pattern matching confirmed authentic craft morphology (${v.similarity_percent || Math.round(similarity * 100) + '%'} similarity, ${inliers} RANSAC inliers, SHA-256 Digital Manifest verified).`
      : isInsufficient
      ? `Insufficient image evidence (${v.failure_reason || 'poor lighting, blur, or missing ROI'}). Please recapture a clear close-up photo.`
      : `Physical inspection detected anomaly: ${v.final_decision || v.decision} (${v.similarity_percent || Math.round(similarity * 100) + '%'} similarity against registered reference).`;

    // Align UI status cleanly: 'AUTHENTIC' when verified, 'INSUFFICIENT_EVIDENCE' when unclear, 'SUSPICIOUS' / 'COUNTERFEIT' when anomalous
    const normalizedStatus = isAuthentic
      ? 'AUTHENTIC'
      : isInsufficient
      ? 'INSUFFICIENT_EVIDENCE'
      : similarity < 0.4
      ? 'COUNTERFEIT'
      : 'SUSPICIOUS';

    return {
      similarityScore: similarity,
      similarityPercent: v.similarity_percent || `${Math.round(similarity * 100)}%`,
      physicalScore: v.physical_score ?? Math.round(similarity * 100),
      riskLevel,
      status: normalizedStatus,
      decision: v.decision,
      physicalDecision: v.physical_decision,
      digitalDecision: v.digital_decision,
      finalDecision: v.final_decision,
      finalResult,
      digitalVerification: v.digital_verification || (v.digital_decision === 'INVALID' ? 'FAIL' : 'PASS'),
      roiVerification: v.roi_verification || (isInsufficient ? 'FAIL' : 'PASS'),
      reasonCodes: v.reason_codes || [],
      matchedEvidence: registeredEvidence.map((e) => ({
        evidenceId: e.id,
        label: e.label,
        imageUrl: e.fileUrl,
        confidence: similarity,
      })),
      explanation,
      keyFeaturePoints: {
        weaveDensityMatch: inliers >= 6 || similarity >= 0.7,
        motifAlignmentMatch: lbpSim >= 0.65 || (m.ssim_score ?? 0) >= 0.65 || similarity >= 0.75,
        colorPaletteVariance: Number((1 - similarity).toFixed(2)),
        patinaTextureAuthenticity: Number(similarity.toFixed(2)),
      },
      metrics: {
        ransacInliers: inliers,
        inlierRatio: m.inlier_ratio ?? 0,
        reprojectionError: m.reprojection_error ?? 100,
        ssimScore: m.ssim_score ?? 0,
        gradientSimilarity: m.gradient_similarity ?? 0,
        nccScore: m.ncc_score ?? 0,
        lbpSimilarity: lbpSim,
        glcmSimilarity: glcmSim,
        roiQuality: v.roi_quality || 0.0,
        mlProbability: m.ml_probability ?? similarity,
        hardThresholdPassed: m.hard_threshold_passed ?? isAuthentic,
        featurePath: m.feature_path || 'KEYPOINT_RICH',
        processingTimeSeconds: v.processing_time_seconds || 0.0,
      },
      digitalIdentity: {
        manifestHash: v.digital_manifest_summary?.manifest_hash,
        sha256Integrity: Boolean(v.digital_manifest_summary?.sha256_integrity ?? (v.digital_verification !== 'FAIL')),
        hasSignature: Boolean(v.digital_manifest_summary?.manifest_hash),
        digitalDecision: v.digital_decision,
      },
      layer2Incident: mlResponse.layer2_intelligence,
    };
  }

  console.warn(`[VisionMatcher] ML service unavailable or failed for product ${productId}. Returning structured unverified state.`);

  return {
    similarityScore: 0.0,
    similarityPercent: 'N/A',
    physicalScore: 0,
    riskLevel: 'HIGH',
    status: 'ERROR',
    decision: 'ML_SERVICE_UNAVAILABLE',
    physicalDecision: 'NOT_VERIFIED',
    digitalDecision: 'N/A',
    finalDecision: 'SERVICE_OFFLINE',
    finalResult: 'ERROR',
    digitalVerification: 'FAIL',
    roiVerification: 'FAIL',
    reasonCodes: ['ML_SERVICE_UNAVAILABLE'],
    matchedEvidence: registeredEvidence.map((e) => ({
      evidenceId: e.id,
      label: e.label,
      imageUrl: e.fileUrl,
      confidence: 0.0,
    })),
    explanation: 'Python Physical Authentication Engine is currently unreachable. Verification could not be computed.',
    keyFeaturePoints: {
      weaveDensityMatch: false,
      motifAlignmentMatch: false,
      colorPaletteVariance: 1.0,
      patinaTextureAuthenticity: 0.0,
    },
  };
}
