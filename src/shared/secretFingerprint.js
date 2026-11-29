// Secret finding fingerprint (QFP-007, epic 51 FR-255, NFR-020). A dismissal
// of a secret finding is stored by this fingerprint, so it survives
// re-analysis, a new commit and a moved line: SHA-256 (hex) of the rule id,
// the path and the masked preview. Never the secret value, never the line or
// the commit. metric_secret_finding has no fingerprint column; main and the
// worker compute it when they read. Node only (node:crypto): not for the
// renderer, which gets the fingerprint over IPC.
import crypto from 'node:crypto';

/**
 * @param {{ruleId: string, path: string, maskedPreview: string}} finding
 * @returns {string}  64 hex characters
 */
export function secretFingerprint({ ruleId, path, maskedPreview }) {
  return crypto
    .createHash('sha256')
    .update([String(ruleId), String(path), String(maskedPreview)].join('\u0000'))
    .digest('hex');
}
