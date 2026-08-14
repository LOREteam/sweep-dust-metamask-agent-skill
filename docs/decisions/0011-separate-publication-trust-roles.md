# ADR 0011: Separate Publication Trust Roles

Status: Accepted

## Decision

Sweep Dust publication uses three independent Ed25519 trust roles: release publisher, exact-bundle reviewer, and cross-platform evidence signer. Their SHA-256 public-key fingerprints are compile-time policy, must be distinct, and are checked against revocation before trust. Environment variables, CLI arguments, CI output, and locally calculated hashes cannot enroll a key.

CI produces an unsigned, deterministic candidate containing exactly six OS/Node runs bound to one release manifest, SBOM, Skill runtime manifest, and source digest. Publication requires a signature over that candidate from the enrolled matrix-evidence role in addition to the publisher signature and independent-review attestation.

These release roles do not grant Agent Wallet execution authority. The independently signed full Agent Wallet bundle uses a separate trust root and remains unavailable in the current quote-only build.

## Rotation And Compromise

Rotation is an explicit reviewed code/policy change. A compromised key is revoked before any replacement is trusted; artifacts and Preview sessions bound to the affected release are invalidated. Rollback may select only a still-trusted verified artifact and always requires a fresh Preview and fresh consent.
