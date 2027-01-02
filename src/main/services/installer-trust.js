'use strict';

const TRUST_STATES = Object.freeze({
  VERIFIED: 'Verified',
  SIGNED: 'Signed',
  UNKNOWN: 'Unknown',
  INVALID: 'Invalid',
});

const INVALID_AUTH_STATUSES = new Set([
  'invalid',
  'hashmismatch',
  'nottrusted',
  'nottusted',
  'revoked',
]);

function classifyInstallerTrust({
  hasManifestSha256 = false,
  sha256Matched = null,
  authenticodeStatus = 'Unknown',
  publisher = '',
  isLocalDiscovered = false,
} = {}) {
  const authNorm = String(authenticodeStatus || '').trim().toLowerCase();

  if (sha256Matched === false || INVALID_AUTH_STATUSES.has(authNorm)) {
    return TRUST_STATES.INVALID;
  }
  if (hasManifestSha256 && sha256Matched === true) {
    return TRUST_STATES.VERIFIED;
  }
  if (authNorm === 'valid') {
    return TRUST_STATES.SIGNED;
  }
  // Never assume discovered executables or unsigned files without matching hashes are trusted
  void publisher;
  void isLocalDiscovered;
  return TRUST_STATES.UNKNOWN;
}

module.exports = {
  TRUST_STATES,
  classifyInstallerTrust,
};
