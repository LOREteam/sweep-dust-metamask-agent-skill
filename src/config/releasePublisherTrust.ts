/**
 * Offline publication trust is intentionally compile-time only. The release
 * owner must review and add a real Ed25519 SPKI SHA-256 fingerprint here before
 * `publish:check` can pass. Do not source these values from process state.
 */
export const trustedReleasePublisherFingerprintsSha256: readonly string[] = Object.freeze<string[]>([]);

/** A revoked fingerprint always wins, including while it is still trusted. */
export const revokedReleasePublisherFingerprintsSha256: readonly string[] = Object.freeze<string[]>([]);

/** Independently controlled review keys accepted for an exact final-bundle review attestation. */
export const trustedIndependentReviewFingerprintsSha256: readonly string[] = Object.freeze<string[]>([]);

/** CI/release-engineering keys accepted for the complete OS and Node evidence matrix. */
export const trustedCrossPlatformEvidenceFingerprintsSha256: readonly string[] = Object.freeze<string[]>([]);

/** Revocation wins for either evidence signer, even while the key remains trusted. */
export const revokedReleaseEvidenceFingerprintsSha256: readonly string[] = Object.freeze<string[]>([]);
