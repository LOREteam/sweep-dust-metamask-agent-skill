# Standalone Skill Package Lifecycle

The normal-user distribution is the minimal `sweep-dust` Skill package, not the full developer release bundle.

## Build And Verify

Cross-shell single-line commands:

```powershell
npm.cmd run build
npm.cmd run skill:package
npm.cmd run skill:verify-package -- --package .release\sweep-dust-skill-0.1.0-<timestamp> --root .
```

The package contains exactly 11 reviewed files under `skills/sweep-dust` plus the outer `release-manifest.json`. It contains no application source, server, Web UI, dependency tree, package lifecycle hooks, local state, credentials, or external execution providers. The manifest declares `executionMode: "guard-mode-consent-bound"` and `requiresExternalAgentWalletAuthority: true`, and `permissions.json` enforces `guard-mode-execution` with `fresh-exact-consent`.

Use `skill:package -- --out <directory>` when the package must be written outside `.release`.
- **With `--root <reviewed-repository>`:** `skill:verify-package` (and `release:verify-bundle`, `release:sign-bundle`, `release:verify-signature`, `publish:check`) byte-compares the packaged runtime, `runtime-manifest.json`, and all three `token-registry*` files against the reviewed source repository.
- **Without `--root` (detached package):** the verifier checks the internal `release-manifest.json`, inner `runtime-manifest.json`, forbidden operator-only runtime markers, `permissions.json` schema, and the bundled token registry Ed25519 signature against the compiled pinned public key SHA-256 fingerprint (`d3660710ae22ead36188d343a30bfabc39819eb620cf2ef963e6b28799860a33`).

Use the existing detached Ed25519 release signing boundary for publication (both standalone Skill packages and full release bundles):

```powershell
npm.cmd run skill:sign-package -- --bundle .release\sweep-dust-skill-0.1.0-<timestamp> --private-key C:\secure\release-ed25519-private.pem --root .
npm.cmd run skill:verify-signature -- --bundle .release\sweep-dust-skill-0.1.0-<timestamp> --public-key C:\secure\release-ed25519-public.pem --root .
```

The private key stays outside the repository and distribution package.

## Publication Trust And Evidence

Package verification and a mathematically valid signature are necessary but not sufficient for publication. The full release `publish:check` additionally requires:

1. a detached signature over the exact verified release manifest from a pre-enrolled publisher key;
2. a signed independent-review verdict bound to that same manifest hash, byte length, and file count;
3. a signed cross-platform payload containing exactly Windows, macOS, and Linux on Node `22.18.0` and `24`, with the same source, Skill, SBOM, and release digests.

Publisher, reviewer, and matrix-evidence signers are separate trust roles and must have distinct fingerprints. Trusted and revoked SHA-256 fingerprints are compile-time policy, never environment variables, command-line enrollment, or values calculated from the local artifact. Revocation is evaluated before trust.

The CI aggregate artifact is an unsigned evidence candidate. It becomes usable by `publish:check` only after an enrolled matrix-evidence signer independently signs its canonical payload. Missing runs, duplicate matrix identities, mixed source digests, artifact drift, an untrusted key, or any signer-role reuse fails closed.

Key rotation requires an explicit reviewed policy update that adds the new fingerprint, a transition release signed under the approved process, and then revocation of the old fingerprint. Compromise response revokes the affected fingerprint, withdraws artifacts signed by it, invalidates retained Preview sessions, and requires a fresh verified package, fresh Preview, and fresh consent. Rollback never restores a revoked artifact or carries Preview/consent across runtime or key changes.

## Install And Update Contract

The host installer should:

1. Download or receive the versioned package without executing it.
2. Verify the detached signature and `skill:verify-package` result.
3. Stage only the complete `skills/sweep-dust` directory.
4. Activate the staged directory only after verification succeeds.
5. Retain the previous verified directory until the new version passes `preflight`.

There is no Skill-provided installer or update script. This keeps installation inside the host's normal Skill mechanism and prevents install-time code execution.

## Rollback

Rollback switches the host back to the previous verified Skill directory. It must not restore or replace the per-user Sweep Dust state directory (`<state-root>/runtime.env` and encrypted state). Preview sessions are encrypted outside the package and bound to the exact runtime SHA-256; an update or rollback invalidates sessions created by another runtime. The user must create a fresh Preview and provide fresh consent before execute.

The host must never merge files from two package versions. Verification fails closed on missing, extra, modified, broadened-permission, invalid-registry, unpinned-key, or operator-only runtime content.
