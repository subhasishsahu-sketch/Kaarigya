// src/utils/qrParser.ts
// Strict parser and validator for Kalakriti QR payloads and Product IDs.

export const VALID_QR_CODE_REGEX = /^([A-Z0-9]{7}|CRAFT-[A-Z0-9-]{2,50})$/;

export interface ParsedQrResult {
  code: string | null;
  raw: string;
  errorReason?: string;
}

/**
 * Parses scanned QR text or manually entered code:
 * - If it's a Kalakriti verify URL (e.g. .../verify/K7B9X3Q), extracts K7B9X3Q.
 * - If it's a JSON payload containing productId/code/id, extracts it.
 * - Validates the extracted/direct code strictly matches ^[A-Z0-9]{7}$ or CRAFT-...
 * - Never falls back to a default or raw URL string when invalid.
 */
export function parseKalakritiQrPayload(rawData: string): ParsedQrResult {
  const raw = (rawData || '').trim();
  if (!raw) {
    return {
      code: null,
      raw,
      errorReason: 'Empty QR code payload.',
    };
  }

  let candidate: string | null = null;

  // 1. Check URL with /verify/:code
  if (/^https?:\/\//i.test(raw) || raw.includes('/verify/')) {
    const verifyMatch = raw.match(/\/verify\/([^/?#]+)/i);
    if (verifyMatch && verifyMatch[1]) {
      try {
        candidate = decodeURIComponent(verifyMatch[1]).trim().toUpperCase();
      } catch {
        candidate = verifyMatch[1].trim().toUpperCase();
      }
    } else {
      return {
        code: null,
        raw,
        errorReason: 'Invalid QR code format. Not a registered Kalakriti tag.',
      };
    }
  } else if (raw.startsWith('{') && raw.endsWith('}')) {
    // 2. Check JSON payload (e.g. {"productId": "K7B9X3Q"})
    try {
      const obj = JSON.parse(raw);
      const val = obj?.productId ?? obj?.code ?? obj?.id;
      if (typeof val === 'string' && val.trim()) {
        candidate = val.trim().toUpperCase();
      }
    } catch {
      return {
        code: null,
        raw,
        errorReason: 'Invalid QR code format. Not a registered Kalakriti tag.',
      };
    }
  } else {
    // 3. Direct code input
    candidate = raw.toUpperCase();
  }

  if (candidate && VALID_QR_CODE_REGEX.test(candidate)) {
    return { code: candidate, raw };
  }

  return {
    code: null,
    raw,
    errorReason: 'Invalid QR code format. Not a registered Kalakriti tag.',
  };
}
