import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

import { validateSupportedChainCatalog } from "../config/supportedChains.js";
import { readOperatorJsonArtifact, readOperatorTextArtifact } from "./operatorArtifact.js";
import { buildReleaseManifest } from "./releaseManifest.js";
import { skillPackageSourceMatchesAllowlist } from "./skillPackage.js";

type SecurityAuditStatus = "pass" | "fail";

export interface SecurityAuditCheck {
  id: string;
  status: SecurityAuditStatus;
  message: string;
}

export interface SecurityAuditReport {
  ok: boolean;
  generatedAtUnixSeconds: number;
  checks: SecurityAuditCheck[];
}

export interface SecurityAuditInput {
  rootDir?: string;
  generatedAtUnixSeconds?: number;
}

export interface SecurityAuditCliInput extends SecurityAuditInput {
  argv?: string[];
}

const requiredScripts = [
  ["build", "script-build"],
  ["test", "script-test"],
  ["setup:windows", "script-setup-windows"],
  ["setup:portable", "script-setup-portable"],
  ["agent-wallet:quote-shape-probe", "script-agent-wallet-quote-shape-probe"],
  ["doctor", "script-doctor"],
  ["env:diagnose", "script-env-diagnose"],
  ["e2e:local", "script-e2e-local"],
  ["e2e:live-readonly", "script-e2e-live-readonly"],
  ["e2e:live-execute", "script-e2e-live-execute"],
  ["registry:sign", "script-registry-sign"],
  ["registry:verify", "script-registry-verify"],
  ["curation:status", "script-curation-status"],
  ["curation:provider-evidence", "script-curation-provider-evidence"],
  ["curation:positive-evidence", "script-curation-positive-evidence"],
  ["storage:migrate", "script-storage-migrate"],
  ["chains:audit", "script-chains-audit"],
  ["ci:verify-portable-release", "script-ci-verify-portable-release"],
  ["release:check", "script-release-check"],
  ["release:manifest", "script-release-manifest"],
  ["release:bundle", "script-release-bundle"],
  ["release:verify-bundle", "script-release-verify-bundle"],
  ["release:sign-bundle", "script-release-sign-bundle"],
  ["release:verify-signature", "script-release-verify-signature"],
  ["skill:package", "script-skill-package"],
  ["skill:verify-package", "script-skill-verify-package"],
  ["skill:sign-package", "script-skill-sign-package"],
  ["skill:verify-signature", "script-skill-verify-signature"],
  ["security:audit-local", "script-security-audit-local"],
  ["security:sbom", "script-security-sbom"],
] as const;

const requiredDocs = [
  ["security-threat-model.md", "doc-security-threat-model"],
  ["security-review-checklist.md", "doc-security-review-checklist"],
  ["security-review-report.md", "doc-security-review-report"],
  ["demo-consensys.md", "doc-demo-consensys"],
  ["demo-script.md", "doc-demo-script"],
  ["controlled-canary-checklist.md", "doc-controlled-canary-checklist"],
  ["external-security-review.md", "doc-external-security-review"],
  ["windows-install-runbook.md", "doc-windows-runbook"],
  ["api-contract.md", "doc-api-contract"],
  ["token-registry-governance.md", "doc-token-registry-governance"],
  ["external-provider-execution-validation.md", "doc-external-provider-execution-validation"],
  ["skill-package-lifecycle.md", "doc-skill-package-lifecycle"],
  ["service-fee-design.md", "doc-service-fee-design"],
  ["decisions/README.md", "doc-decision-index"],
  ["decisions/0004-service-fee-activation-boundary.md", "doc-service-fee-activation-boundary"],
] as const;

const requiredCanaryChecklistItems = [
  [
    "Do not run real swaps from CI, release checks, or unattended Codex work.",
    "doc-canary-no-unattended-real-swaps",
  ],
  [
    "`per-chain-native`: execute one tightly bounded operation",
    "doc-canary-per-chain-native-required",
  ],
  [
    "Per-chain-native canary must record terminal success plus post-execution\n  read-only verification on the source chain.",
    "doc-canary-per-chain-native-terminal-readonly-verification",
  ],
  [
    "`single-destination`: execute one tightly bounded operation",
    "doc-canary-single-destination-required",
  ],
  [
    "Single-destination canary must record terminal success plus post-execution\n  read-only verification of the expected destination effect.",
    "doc-canary-single-destination-terminal-readonly-verification",
  ],
  [
    "Changing token or native-asset selection invalidates the previous Preview and consent; run a fresh Preview and collect fresh exact consent before any later execute attempt.",
    "doc-canary-token-selection-fresh-preview",
  ],
  [
    "run this check only after terminal success; `awaiting_mfa`, `approved`, `pending`, or `broadcasted` is not enough evidence for replay safety;",
    "doc-canary-repeat-submit-terminal-only",
  ],
  [
    "Public canary reports must not expose wallet addresses, quote IDs, polling IDs, transaction hashes, token addresses, calldata, raw diagnostics, `.env` values, preview hashes, token registry hashes, or internal Preview/session tokens.",
    "doc-canary-public-report-redaction",
  ],
  [
    "Canary evidence records must use this bounded public template instead of raw\nCLI output:",
    "doc-canary-bounded-evidence-template",
  ],
  [
    "fresh Preview binding verified boolean;\n- active Agent Wallet binding verified boolean;\n- token registry binding verified boolean;\n- operation-count cap verified boolean;",
    "doc-canary-binding-booleans",
  ],
  [
    "The ordinary user must not type or see wallet addresses, `.env` values, `previewHash`, `tokenRegistryHash`, quote handles, token addresses, calldata, raw diagnostics, or internal Preview/session tokens.",
    "doc-canary-ordinary-user-no-internal-bindings",
  ],
  [
    "Read-only Preview and summary-only evidence never count as execute consent or terminal canary success; real-swap readiness still requires fresh exact consent, MFA completion when required, terminal Agent Wallet success, and post-execution read-only verification.",
    "doc-canary-readonly-not-terminal-success",
  ],
  [
    "`transaction_hash_observed` and `user_operation_hash_observed` are not\n  terminal canary success by themselves; they still require terminal Agent\n  Wallet success plus post-execution read-only verification;",
    "doc-canary-hash-observed-not-terminal-success",
  ],
  [
    "Owner signing and MFA must be completed only by the user/operator in MetaMask; unattended Codex work must skip canaries that require wallet approval.",
    "doc-canary-user-only-wallet-approval",
  ],
] as const;

const requiredManifestPaths = [
  "package.json",
  "README.md",
  ".env.example",
  "config/token-registry.json",
  "config/token-registry.json.sig.json",
  "config/token-registry-public.pem",
  "scripts/setup-portable.mjs",
  "scripts/setup-windows.ps1",
  "scripts/verify-portable-release.mjs",
  "skills/sweep-dust/SKILL.md",
  "skills/sweep-dust/permissions.json",
  "skills/sweep-dust/config/token-registry-public.pem",
  "skills/sweep-dust/runtime/runtime-manifest.json",
  "skills/sweep-dust/runtime/sweep-dust-runtime.mjs",
  "skills/sweep-dust/references/contract.md",
  "skills/sweep-dust/references/safety.md",
  "skills/sweep-dust/workflows/sweep.md",
] as const;

const requiredRedLines = [
  [
    "Do not execute real swaps in automated tests.",
    "doc-red-line-no-automated-real-swaps",
  ],
  [
    "Do not treat read-only Preview or `--summary-only` evidence as execute consent or terminal canary success.",
    "doc-red-line-readonly-not-execute-success",
  ],
  [
    "Do not run `e2e:live-execute` unless the current shell explicitly sets every required `SWEEP_DUST_LIVE_EXECUTE_*` guard, including the expected wallet, reviewed Preview and registry hashes, consent, route, and bounded caps.",
    "doc-red-line-live-execute-guards",
  ],
  [
    "Controlled live execute matrix checks storage-hardening blockers directly before reading the Agent Wallet address, quoting, or executing; it does not rely only on doctor, CLI preflight, or HTTP preflight.",
    "doc-red-line-live-execute-storage-hardening",
  ],
  [
    "Controlled live execute fails closed before quoting or executing when the active Agent Wallet address is unavailable or does not exactly match `SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET`",
    "doc-live-execute-active-wallet-binding",
  ],
  [
    "Every Agent Wallet quote submission re-reads the active wallet address; an unavailable or changed address stops that and all remaining submissions before `executeQuote`.",
    "doc-live-execute-per-submission-wallet-binding",
  ],
  [
    "Native-paid Agent Wallet 8.0.0 quotes require a conservative `networkFee.usd` estimate derived from current source-chain native balance valuation before becoming executable; missing price evidence blocks the route, Preview includes that estimate in `estimatedFeesUsd`, and execute recomputes it against the reviewed per-operation fee cap before every submission.",
    "doc-native-network-fee-usd-cap",
  ],
  [
    "Gas-included Agent Wallet 8.0.0 source-token service and relay fees bind raw amounts and opaque asset identities into Preview; execute reprices them from the fresh raw balance and current USD valuation with upward rounding, and identity, price, or per-operation fee-cap drift makes zero `executeQuote` calls.",
    "doc-gasless-fee-token-repricing",
  ],
  [
    "Ordinary CLI, HTTP, and UI flows default to profitability-first (`allowUneconomicSwaps=false`) so strictly positive net USD is required while quote, positive gross output, risk, slippage, per-operation fee cap, native reserve/outflow, route, and fresh-balance guards still pass. Explicit `allowUneconomicSwaps=true` opts into zero-net cleanup admission, and either value is Preview/consent/execute bound.",
    "doc-positive-net-benefit-required",
  ],
  [
    "`doctor` CLI and the authenticated local HTTP endpoint run the same bounded version, auth-status, init-status, and active-EVM-wallet probes; failures expose only bounded categories and recovery actions, never raw CLI output or wallet addresses.",
    "doc-doctor-agent-wallet-health-boundary",
  ],
  [
    "Do not add external execution until a separate reviewed security design and MetaMask-native binding boundary exist.",
    "doc-red-line-no-external-execution",
  ],
  [
    "Do not treat Agent Wallet CLI text parsing as a permanent production contract.",
    "doc-red-line-no-cli-contract",
  ],
  [
    "Do not expose the local HTTP API beyond localhost.",
    "doc-red-line-no-public-api",
  ],
  [
    "Do not skip Preview and preflight before a real job.",
    "doc-red-line-preview-preflight",
  ],
  [
    "Do not add tokens to the registry without a curation process and a signed registry update.",
    "doc-red-line-token-curation",
  ],
  [
    "Do not add executable tokens without updating `docs/token-registry-governance.md` changelog and rollback criteria.",
    "doc-red-line-token-registry-governance",
  ],
] as const;

const requiredSecurityChecklistItems = [
  [
    "`chains:audit` verifies the configured production mainnet supported-chain ids are present in `mm chains list --toon` EIP-155 output, reports reviewed non-MVP Agent Wallet chains as `diagnosticOnlyAgentWalletChainIds`, and fails on unknown extra EIP-155 ids via `unclassifiedAgentWalletChainIds`.",
    "doc-chain-surface-audit",
  ],
  [
    "`chains:audit` separates Agent Wallet ERC-20 discovery from native-balance discovery: Avalanche and Celo remain Agent Wallet ERC-20 discovery chains, while their native balances are reported under RPC native fallback chain ids `[43114, 42220]`.",
    "doc-chain-surface-audit-native-fallback-split",
  ],
  [
    "`chains:audit` Agent Wallet discovery failures return `nextAction: refresh-agent-wallet-profile` with bounded command args and exit code only, without raw stdout, stderr, wallet diagnostics, addresses, quote ids, polling ids, or secrets.",
    "doc-chain-surface-audit-failure-recovery",
  ],
  [
    "The supported-chain catalog security gate requires unique chain ids, unique normalized aliases, explicit execution-safe status, explicit Agent Wallet balance-discovery coverage metadata, and complete RPC/native token metadata before release.",
    "doc-supported-chain-catalog-consistency",
  ],
  [
    "Product ERC-20 inventory is supplied by MetaMask Agent Wallet. `SWEEP_DUST_ERC20_DISCOVERY_URL` is not wired into product inventory and cannot enumerate or add assets; bounded RPC fallbacks resolve only metadata/raw balance for already discovered identities.",
    "doc-read-only-discovery-no-execution-payloads",
  ],
  [
    "Agent Wallet parse-shape diagnostics collapse execution-shaped field names such as quote IDs, polling IDs, token addresses, calldata, provider requests, transaction requests, transaction hashes, spenders, recipients, and user-operation payloads into a bounded `unsafe-payload-key` bucket before public diagnostics or aggregate blocker details can include them.",
    "doc-agent-wallet-parse-shape-key-redaction",
  ],
  [
    "Live-readonly and Skill Advanced/operator parse-shape summaries also sanitize compound `object.keys.*` buckets segment by segment, so mixed safe and execution-shaped field labels cannot expose quote IDs or calldata-shaped names.",
    "doc-agent-wallet-compound-parse-shape-key-redaction",
  ],
  [
    "Live-readonly `--summary-only` output is a user-facing aggregate Preview only: it omits internal/public Preview session tokens, preview hashes, registry hashes, quote IDs, token addresses, calldata, raw diagnostics, wallet diagnostics, and raw route rows even when the full read-only report contains them.",
    "doc-live-readonly-summary-only-session-redaction",
  ],
  [
    "Doctor and public setup guidance treat remote portfolio discovery as unsupported and never require, validate for product use, or print `SWEEP_DUST_ERC20_DISCOVERY_URL`.",
    "doc-read-only-discovery-doctor-safe-endpoint",
  ],
  [
    "gas top-ups whose target is not a selected source chain, native surplus bridges whose destination is not the final policy chain",
    "doc-native-route-execution-preflight",
  ],
  [
    "Execute mode requires a reviewed preview hash before scanning, quoting, creating a job, or calling Agent Wallet execution.",
    "doc-execute-reviewed-preview-hash-required",
  ],
  [
    "Reviewed preview hash binds skipped-route diagnostic codes, so a policy/no-quote/risk explanation category change requires a fresh preview approval.",
    "doc-preview-hash-skipped-diagnostics",
  ],
  [
    "Skipped-route diagnostics prefer bounded machine `diagnosticCode` fields; sanitized human reason text is a legacy fallback and cannot override the machine code.",
    "doc-skipped-diagnostic-machine-precedence",
  ],
  [
    "Execute mode rejects a bound token registry hash that differs from the signed registry metadata before scanning, quoting, creating a job, or calling Agent Wallet execution.",
    "doc-execute-token-registry-hash-match-required",
  ],
  [
    "`release:check` fails when detached registry signature metadata does not match the current shipped registry SHA-256 and byte length, even before optional public-key verification.",
    "doc-token-registry-release-signature-metadata",
  ],
  [
    "`release:sign-bundle` signs exact verified `release-manifest.json` bytes with Ed25519 into a deterministic detached artifact outside the bundle; `release:verify-signature` rechecks bundle integrity and rejects wrong keys, changed manifests, malformed artifacts, and in-bundle signature paths.",
    "doc-release-bundle-detached-signature",
  ],
  [
    "Executable MetaMask Agent Wallet quotes must match the requested source/destination chain, source/destination symbol, and human amount before quote IDs can enter an executable plan.",
    "doc-executable-agent-wallet-quote-route-binding",
  ],
  [
    "Native route executable quotes must match both the reviewed human amount and its 18-decimal raw amount before executeQuote is called.",
    "doc-native-route-raw-amount-binding",
  ],
  [
    "HTTP/UI sweep settings enforce hard USD ceilings before preview, job creation, or execute: minimum dust at 100 USD, maximum dust per token at 1,000 USD, native minimum bridge and destination native target at 100 USD, and per-operation fee plus native gas reserve at 25 USD. New ordinary clients do not send or display an aggregate total cap.",
    "doc-http-ui-hard-usd-ceilings",
  ],
  [
    "Destination symbols must match the selected destination chain native token before preview, job creation, or execute; supported native symbols include ETH, POL, BNB, AVAX, and CELO.",
    "doc-destination-native-symbol-binding",
  ],
  [
    "Preview responses bind selected dust value, maximum total outflow, per-operation fee cap, aggregate Agent Wallet route fees, disabled zero Sweep Dust service fee, slippage, native gas reserve, native minimum bridge, destination native target, and native sweep percent. The ordinary UI explicitly shows maximum total outflow and `Sweep Dust service fee: Disabled (0 bps; 0 USD cap)`; any fee-policy drift is labeled unsafe. When every executable 8.0.0 step has complete gas economics, the main UI separates MetaMask service fees from remaining gas/network/route/bridge fees; incomplete evidence falls back to an honest aggregate-only total. The fixed execution provider remains hidden from the ordinary flow.",
    "doc-preview-native-settings-review",
  ],
  [
    "Preview policy scope renders selected source chains, destination, executable provider, and reviewed token safety summaries without raw token amounts; this scope is bound into the reviewed preview hash.",
    "doc-preview-policy-scope-review",
  ],
  [
    "The API contract exposes a MetaMask Extension Dust Sweep Intent schema that binds source chains, destination, dust thresholds, native gas reserve, per-operation fee cap, slippage cap, policy scope, Guard Mode policy, preview intent, skipped diagnostic codes, fresh-approval triggers, and the MetaMask Agent Wallet execution boundary.",
    "doc-metamask-extension-intent-contract",
  ],
  [
    "Native MetaMask quote handles must echo reviewed route, slippage, expected raw output, minimum raw output, and fee USD fields, and native execute calls require reviewed preview, registry, policy expiry, chain scope, native gas reserve, cap, and slippage metadata before the host receives a quote handle for execution.",
    "doc-native-quote-execute-binding",
  ],
  [
    "Machine-readable `hostExecutionProhibitions` in the Extension intent contract forbids raw calldata, raw transaction requests, provider requests, signing methods, approval payloads, third-party router payloads, quote IDs as preview data, secret material, raw provider diagnostics, and execution-provider fallback from crossing into the local app boundary.",
    "doc-extension-host-execution-prohibitions",
  ],
  [
    "Preview UI explains skipped-route reasons, bounded machine-readable skipped diagnostic codes, native gas top-up purpose, and when policy or route changes require a fresh approval.",
    "doc-preview-operator-explanations",
  ],
  [
    "Machine-readable `/contract` schema requires bounded `preview.skipped[].diagnosticCode` enum values for MetaMask Extension/native UI handoff.",
    "doc-contract-skipped-diagnostic-schema",
  ],
  [
    "Token safety feed simulation verdicts can downgrade curated tokens for malicious-transfer, approval-expanding, honeypot, fee-on-transfer, blacklist, privileged-owner, paused, frozen, proxy-upgrade-risk, rebasing balance behavior, mutable token supply, owner-mint, mutable fee/trading controls, tax, and sellability behavior before quote creation.",
    "doc-token-simulation-safety-feed",
  ],
  [
    "Token simulation trace feeds accept only bounded transfer/approval/sell/state result fields, including drain-on-transfer, transfer/approval/sell native-balance drain, transfer-triggered external calls, unexpected external call targets, transfer/sell supply mutation, unexpected recipient/spender, unchanged transfer recipient balance, transfer sender/recipient blacklisting, approval/sell blacklist side effects, transfer/sell max-amount limits, sender/recipient loss bps, approval-triggered external calls, approval balance mutation, allowance mismatch, nonzero allowance reset requirements, permit-only approval requirements, unlimited approval, non-revocable approval, buy-succeeds-sell-fails honeypot, no sell output, unchanged sell output balance, unexpected sell output token, unexpected sell output recipient, sell input drain beyond requested amount, whitelist-only sell, blocked DEX router/pair/aggregator route, unavailable sell liquidity, sell shortfall/tax, blacklist, paused/frozen, trading-disabled, transfer-restricted, sanctions-risk, rebasing balance behavior, mutable token supply, mutable fee controls, mutable trading rules, proxy, hidden owner, owner-mint, and privileged owner signals; reject calldata/provider payload fields; and convert simulator evidence into non-executable risk downgrades before quote creation.",
    "doc-token-simulation-trace-feed",
  ],
  [
    "Unsafe simulation verdicts take precedence over contradictory safe feed labels and cannot be overridden into executable routes.",
    "doc-token-simulation-overrides-safe-label",
  ],
  [
    "Safety feed and simulation feed explicit reason text rejects credential-shaped or execution-id-shaped diagnostics before those reasons can reach preview, audit, or UI surfaces.",
    "doc-token-feed-reason-redaction",
  ],
  [
    "Optional local token safety evidence and the pinned official GoPlus endpoint can downgrade curated-safe tokens to non-executable risk levels; arbitrary remote safety-feed URLs are rejected by native production transport and cannot become trust roots.",
    "doc-token-safety-feed-explicit-disablement",
  ],
  [
    "Optional GoPlus token security checks hard-block honeypot/cannot-sell, blacklist, proxy, owner-control, owner-mint, mutable fee/blacklist, tax-above-policy, paused/frozen, and sanctions signals. Benign missing/omitted coverage may remain warning-tier \`AUTO_ELIGIBLE\` but cannot bypass quote/simulation or execute gates.",
    "doc-goplus-token-safety-coverage",
  ],
  [
    "Local, built-in Honeypot.is, or HTTPS adaptive admission security evidence is used only when GoPlus omits a candidate or the GoPlus provider response is unavailable, rejects execution-shaped fields, sends only chain id and token address with explicit external lookup consent, and cannot override unsafe GoPlus, safety-feed, policy, quote, or execution guards. The built-in simulation is enabled by default once that consent exists and can be explicitly disabled by an operator.",
    "doc-adaptive-security-evidence-fallback",
  ],
  [
    "Adaptive admission external lookup consent can also enable token-address-only GeckoTerminal decimals lookup for ERC-20 metadata resolution; it must not send wallet addresses, balances, calldata, quote ids, polling ids, or execution payloads.",
    "doc-adaptive-metadata-decimals-consent",
  ],
  [
    "Extra per-chain read-only ERC-20 metadata RPC fallbacks must use HTTPS URLs without credentials, query, or fragment, remain limited to read-only decimals and `balanceOf` calls, and disable contract-controlled CCIP Read/offchain HTTP resolution.",
    "doc-extra-erc20-metadata-rpc-fallback-boundary",
  ],
  [
    "`curation:status` is read-only and reports only local artifact presence/counts, bounded review blocked-code counts, optional signature verification state, and bounded next action without token addresses, artifact paths, raw evidence, registry contents, quote IDs, calldata, key material, wallet diagnostics, or secrets; when draft entries are blocked only by metadata verification, sellability, and liquidity evidence gaps, and provider/positive evidence is absent, the next action points to explicit-consent provider evidence collection.",
    "doc-curation-status-boundary",
  ],
  [
    "Optional live-readonly private curation artifacts are created exclusively with owner-only mode or a verified private Windows ACL; ACL failure removes the newly created file, and public output reports only write status and candidate count without token addresses, balances, raw reasons, output path, quote IDs, calldata, or wallet secrets.",
    "doc-live-readonly-private-curation-acl",
  ],
  [
    "`curation:provider-evidence --preflight` validates draft/provider readiness without sending token addresses, fetching providers, or writing output; fetch mode requires explicit external lookup consent before sending private candidate token addresses to DexScreener, GeckoTerminal, GoPlus, or similar provider APIs, validates HTTPS provider endpoints, writes only a private local provider-evidence artifact, and prints only aggregate counts plus bounded skip-code counts.",
    "doc-curation-provider-evidence-consent",
  ],
  [
    "`curation:positive-evidence` normalizes local provider evidence into bounded positive evidence only when metadata matches the draft, liquidity is positive, sellability is true, tax is within policy, every required security field has explicit positive coverage, and honeypot, blacklist, pause/freeze, proxy, owner-risk, and sanctions flags are false.",
    "doc-curation-positive-evidence-boundary",
  ],
  [
    "`SWEEP_DUST_AGENT_WALLET_ADAPTER=native` is fail-closed in the local MVP until the MetaMask host injects a typed native Agent Wallet client.",
    "doc-native-agent-wallet-adapter-fail-closed",
  ],
  [
    "The native MetaMask Agent Wallet adapter requires the complete typed quote-handle gateway surface before calling any host method.",
    "doc-native-agent-wallet-complete-gateway",
  ],
  [
    "The native MetaMask Agent Wallet adapter validates the injected wallet address as an EVM address, rejects unsafe quote or polling identifiers, rejects quote handles whose source symbol, destination symbol, source chain, destination chain, human amount, slippage, expected raw output, minimum raw output, or fee USD metadata drift from the requested quote input/economics, and rejects unknown pending request statuses before they enter planning, execution, recovery, or audit paths.",
    "doc-native-agent-wallet-adapter-validation",
  ],
  [
    "The native MetaMask Agent Wallet adapter rejects quote and pending-request handles that include own, inherited, or nested raw execution payload fields such as calldata, calls, transaction requests, user operations, authorization lists, target, spender, recipient, permit, value, or transaction hash before they enter planning, execution, recovery, or audit paths.",
    "doc-native-agent-wallet-raw-payload-rejection",
  ],
  [
    "The native MetaMask Agent Wallet adapter rejects unsafe or oversized read-only host text from auth status, wallet initialization status, balance scans, and swap status before it can enter preflight, scanner, UI, logs, or API responses.",
    "doc-native-agent-wallet-read-only-output-rejection",
  ],
  [
    "Executor completion requires a follow-up terminal-success swap status after Agent Wallet submission; `awaiting_mfa`, `pending`, `broadcasted`, and `approved` requests remain non-success states and cannot emit a completed execution result.",
    "doc-executor-terminal-success-required",
  ],
  [
    "Doctor storage hardening reports active atomic state encryption state, atomic backup encryption state, corrupt artifact count, SQLite WAL/SHM/rollback/master-journal/sidecar lock/index/corrupt metadata presence or counts, and legacy JSONL artifact states without returning file contents.",
    "doc-storage-hardening-inventory",
  ],
  [
    "Real execute preflight and HTTP/CLI execute paths require `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` so SQLite job/audit payloads are encrypted before live swaps.",
    "doc-real-execute-storage-encryption-required",
  ],
  [
    "`storage:migrate` dry-runs by default, encrypts readable plaintext active atomic state, atomic backups, and legacy JSONL job/audit lines in place, requires `--checkpoint-sqlite` before requesting `PRAGMA wal_checkpoint(TRUNCATE)` for SQLite WAL/SHM metadata, and blocks rollback/master-journal, SQLite sidecar lock/index metadata, and corrupt SQLite artifacts for manual review without reading or deleting it.",
    "doc-storage-maintenance-migration",
  ],
  [
    "`storage:migrate -- --harden-private-acl` is dry-run by default; only the explicit `--apply` form restricts and re-verifies the owned dedicated storage root and exact private artifacts. It never recursively changes unrelated siblings. Failure remains bounded and state files are not deleted, moved, or rewritten by ACL recovery.",
    "doc-storage-maintenance-private-acl-recovery",
  ],
  [
    "Execute preflight and real execute block on readable plaintext active atomic state, atomic backups, or legacy JSONL artifacts, unreadable storage artifacts, persistent atomic locks, corrupt atomic artifacts, SQLite rollback/master-journal metadata, orphaned SQLite WAL/SHM metadata without the configured database file, SQLite sidecar lock/index metadata, and corrupt SQLite storage artifacts; SQLite WAL/SHM metadata beside an existing database remains diagnostic/checkpoint-only.",
    "doc-storage-execute-rollback-journal-blocker",
  ],
  [
    "Job read and diagnostics endpoints expose compact recovery state and wallet execution identifier counts/booleans instead of wallet address, route settings, registry hash, raw quote IDs, polling IDs, transaction hashes, or error arrays.",
    "doc-job-diagnostics-response-redaction",
  ],
  [
    "Doctor live-execute readiness includes storage-hardening blockers as safe messages, so configured consent/caps cannot appear ready while plaintext, unreadable, lock, or corrupt storage artifacts remain.",
    "doc-doctor-live-execute-storage-blockers",
  ],
  [
    "Retained execution plans carry the exact Preview settings hash; the machine-readable reasoning gate blocks missing, malformed, or changed settings before Agent Wallet execute.",
    "doc-retained-plan-settings-hash",
  ],
  [
    "Retained Preview settings, bundled Skill builders, standalone Skill runtime Preview arguments, local Preview sessions, policy building, and doctor live-execute readiness reject missing or invalid `sweepMode` before job creation, policy construction, or Agent Wallet execution; no retained path may fall back to a hidden `single-destination` mode.",
    "doc-retained-sweep-mode-required",
  ],
  [
    "Large-wallet Skill Preview keeps ordinary `summary` aggregate-only and caps Advanced/operator selected and blocked asset samples with omitted counts; token addresses, quote IDs, calldata, raw diagnostics, preview hashes, token registry hashes, and Preview session tokens stay out of summary, consent, and capped asset rows.",
    "doc-skill-large-wallet-preview-cap",
  ],
  [
    "Fresh token revalidation requires a present bigint raw balance and integer decimals in `0..36`; missing runtime fields cannot pass JavaScript comparisons as an implicit valid balance.",
    "doc-fresh-token-runtime-shape",
  ],
  [
    "Insufficient native gas quote failures for curated executable dust trigger a bounded native gas top-up quote and one dust quote retry before the token is skipped.",
    "doc-insufficient-native-gas-top-up-retry",
  ],
  [
    "Native gas top-up funding selection accounts for cumulative accepted top-up value plus quoted route fees before accepting a funding chain, falls back or skips instead of draining the funding chain below its native reserve, and does not collect native surplus from chains already funding gas top-ups in the same plan.",
    "doc-native-gas-top-up-fee-aware-funding",
  ],
  [
    "After a native gas top-up quote completes, executor polls the target-chain native reserve before submitting the dependent dust quote, records source chain, target chain, attempt count, and delay in sanitized audit metadata, and pauses only after the bounded wait is exhausted.",
    "doc-post-top-up-native-readiness",
  ],
  [
    "Failed jobs with `native_gas_top_up_not_ready` tell the operator to inspect audit, wait for target-chain native gas, rerun Preview, and start a new job instead of recovering through MFA.",
    "doc-native-gas-top-up-not-ready-recovery",
  ],
  [
    "Public synchronous execute summaries may expose only whitelisted recovery guidance for `native_gas_top_up_not_ready` and still omit raw execution errors.",
    "doc-public-execute-guidance-redacts-errors",
  ],
] as const;

const requiredTokenRegistryGovernanceItems = [
  ["Curation Criteria", "doc-token-registry-governance-curation-criteria"],
  ["## Changelog", "doc-token-registry-governance-changelog"],
  ["## Rollback Criteria", "doc-token-registry-governance-rollback"],
  ["sign the exact registry bytes", "doc-token-registry-governance-signed-update"],
  ["Existing preview intent tokens bind the registry hash", "doc-token-registry-governance-preview-binding"],
  ["bounded `governance` object", "doc-token-registry-governance-entry-metadata"],
  ["Release curation fails if a disabled metadata-only entry is still labeled `safe`", "doc-token-registry-governance-disabled-safe"],
] as const;

const requiredExternalProviderValidationItems = [
  [
    "External provider adapters are not present in the current MVP.",
    "doc-external-provider-validation-absent-status",
  ],
  [
    "MetaMask exposes a native validation boundary",
    "doc-external-provider-validation-metamask-boundary",
  ],
  [
    "The local backend must never submit third-party `target`, `data`, `selector`, `spender`, `recipient`, permit, approval, or bridge calldata directly.",
    "doc-external-provider-validation-no-raw-calldata",
  ],
  [
    "Future design must keep preview intent binding coverage for MetaMask validation handle digest, reviewed preview intent digest, and expiry.",
    "doc-external-provider-validation-preview-binding",
  ],
  [
    "Inherited or custom-prototype handle payloads must be rejected before route validation.",
    "doc-external-provider-validation-prototype-rejection",
  ],
] as const;

interface CurrentTruthDocumentationInvariant {
  id: string;
  description: string;
  requiredPatterns: readonly RegExp[];
  forbiddenPatterns?: readonly RegExp[];
}

const forbiddenCurrentTruthClaims = [
  /\b(?:Agent Wallet|CLI)[^.\n]{0,60}\bv6\b/i,
  /\b(?:Agent Wallet|CLI)[^.\n]{0,60}\b6\.\d+\.\d+\b/i,
  /\bgreen (?:release|production(?:-release)?)(?: checks?)?\s+(?:proves?|establish(?:es)?|means?|authorizes?)\b/i,
  /\b(?:always|automatically|unconditionally)\s+(?:execute|submit)\b/i,
  /\b(?:execute|submit)(?:s|ted|ting)?\s+(?:automatically|unconditionally)\b/i,
  /(?:^|[.!?]\s+)(?![^.!?\n]*(?:never|does not|must not|cannot|do not)\b)[^.!?\n]*\b(?:forward|pass|inherit)(?:s|ed|ing)?\s+`?MM_PASSWORD`?\b/im,
  /\b(?:the (?:app|application|runtime)|Sweep Dust|submission paths?|execution paths?)\b(?![^.!?\n]{0,100}\b(?:block(?:s|ed|ing)?|stop(?:s|ped|ping)?|reject(?:s|ed|ing)?|does not|must not|cannot)\b)[^.!?\n]{0,100}\bspawn(?:s|ed|ing)?\b[^.!?\n]{0,100}(?:without (?:independently )?verified [^.!?\n]*authority|while [^.!?\n]*authority is (?:absent|unverified))/i,
] as const;

const requiredExternalSecurityReviewItems: readonly CurrentTruthDocumentationInvariant[] = [
  {
    id: "doc-external-security-review-questions",
    description: "a dedicated reviewer-question section",
    requiredPatterns: [/^##\s+Review Questions\s*$/im],
  },
  {
    id: "doc-external-security-review-red-lines",
    description: "a dedicated current red-lines section",
    requiredPatterns: [/^##\s+Current Red Lines\s*$/im],
  },
  {
    id: "doc-external-security-review-residual-risks",
    description: "a dedicated current residual-risks section",
    requiredPatterns: [/^##\s+Current Residual Risks\s*$/im],
  },
  {
    id: "doc-external-security-review-evidence-map",
    description: "an evidence map covering pre-spawn revalidation and package truthfulness",
    requiredPatterns: [
      /^##\s+Evidence Map\s*$/im,
      /pre-spawn revalidation/i,
      /package truthfulness/i,
    ],
  },
  {
    id: "doc-external-security-review-preview-binding",
    description: "Preview-bound consent with expiry, drift, and replay protection",
    requiredPatterns: [
      /Preview(?:\/|[^.\n]{0,40})consent[^.\n]{0,40}binding/i,
      /\bexpir(?:y|ed)\b/i,
      /\b(?:drift|replay)\b/i,
    ],
  },
  {
    id: "doc-external-security-review-agent-wallet-boundary",
    description: "the Agent Wallet 8.0.0 execution-authority and zero-spawn HTTP boundary",
    requiredPatterns: [
      /guard-mode-consent-bound/i,
      /Agent Wallet CLI\s+`?8\.0\.0`?/i,
      /execution authority/i,
      /zero-spawn/i,
    ],
  },
  {
    id: "doc-external-security-review-native-read-only-boundary",
    description: "bounded read-only evidence with raw CLI/provider output redaction",
    requiredPatterns: [
      /\b(?:read-only|live-readonly)\b/i,
      /raw (?:CLI|provider) output|raw diagnostics/i,
      /\b(?:redaction|omit(?:s|ted)?|without exposing)\b/i,
    ],
  },
  {
    id: "doc-external-security-review-live-readiness-evidence",
    description: "truthful quote-plan, execution-authority, and submission readiness separation",
    requiredPatterns: [
      /\bquotePlanReady\b/,
      /\bexecutionAuthorityVerified\b/,
      /\bsubmissionReady\b/,
      /\bproduction readiness\b|\bproduction-ready\b/i,
    ],
  },
  {
    id: "doc-external-security-review-active-wallet-binding",
    description: "isolated BYOK profile and active-account binding review",
    requiredPatterns: [
      /\bSWEEP_DUST_BYOK_MM_HOME\b/,
      /\bMM_HOME\b/,
      /\b(?:isolation|overlap|distinct)\b/i,
      /\b(?:active account|account binding)\b/i,
    ],
  },
  {
    id: "doc-external-security-review-chain-audit-recovery",
    description: "external-service-dependent read-only evidence that cannot prove terminal swap behavior",
    requiredPatterns: [
      /live-readonly evidence/i,
      /depends on external services/i,
      /cannot prove terminal swap behavior/i,
    ],
  },
];

const requiredSecurityReviewReportItems: readonly CurrentTruthDocumentationInvariant[] = [
  {
    id: "doc-security-review-report-chain-audit-recovery",
    description: "the complete current 8.0.0 trust and execution-authority boundary",
    requiredPatterns: [
      /guard-mode-consent-bound/i,
      /Agent Wallet dependency is CLI\s+`?8\.0\.0`?/i,
      /\bSWEEP_DUST_BYOK_MM_HOME\b/,
      /\bMM_HOME\b/,
      /\bquotePlanReady\b/,
      /\bexecutionAuthorityVerified\b/,
      /\bsubmissionReady\b/,
      /stop before process spawn/i,
      /Future execution[^.\n]*fresh exact review and bounded consent/i,
      /child environments exclude[^.\n]*secrets/i,
      /not a production-readiness certification/i,
    ],
  },
];

const requiredDemoScriptItems: readonly CurrentTruthDocumentationInvariant[] = [
  {
    id: "doc-demo-script-presentation-flow",
    description: "a quote-only demo goal and review-only flow",
    requiredPatterns: [
      /^##\s+Demo Goal\s*$/im,
      /^##\s+Demo Flow\s*$/im,
      /\bquote-only\b/i,
      /End the demo at review/i,
    ],
  },
  {
    id: "doc-demo-script-live-execute",
    description: "no live-execute segment and future-only Preview-bound consent",
    requiredPatterns: [
      /Agent Wallet CLI\s+`?8\.0\.0`?/i,
      /\bSWEEP_DUST_BYOK_MM_HOME\b/,
      /\bquotePlanReady\b/,
      /\bexecutionAuthorityVerified\b/,
      /\bsubmissionReady\b/,
      /future executable build[^.\n]*fresh quote[^.\n]*fresh bounded consent/i,
    ],
    forbiddenPatterns: [
      /^#{1,6}\s+(?:Controlled\s+)?Live Execute(?:\s+Segment)?\s*$/im,
      /\be2e:live-execute\b/i,
    ],
  },
  {
    id: "doc-demo-script-screenshot-checklist",
    description: "a screenshot checklist that keeps addresses, credentials, identifiers, and calldata private",
    requiredPatterns: [
      /^##\s+Screenshot Checklist\s*$/im,
      /wallet or token addresses/i,
      /quote or polling identifiers/i,
      /private keys/i,
      /mnemonics/i,
      /passwords/i,
      /API tokens/i,
      /calldata/i,
      /\.env/i,
    ],
  },
  {
    id: "doc-demo-script-recommended-action-ux",
    description: "reviewer next steps for typed independently verifiable authority",
    requiredPatterns: [
      /^##\s+What To Ask MetaMask\s*$/im,
      /typed Agent Wallet \/ Extension SDK/i,
      /independently verifiable execution authority/i,
      /opaque execute-by-reviewed-quote handles/i,
    ],
  },
  {
    id: "doc-demo-script-secret-redaction",
    description: "public demo output redacts wallet data, execution identifiers, credentials, and raw provider output",
    requiredPatterns: [
      /no wallet address/i,
      /token address/i,
      /quote identifier/i,
      /transaction identifier/i,
      /raw provider output/i,
      /mnemonic/i,
      /password/i,
      /\.env/i,
    ],
  },
];

const requiredRunbookItems = [
  [
    "Native gas top-up bridges source-chain gas before execute.",
    "doc-windows-runbook-native-gas-top-up",
  ],
  [
    "`chains:audit` `refresh-agent-wallet-profile` means re-authenticate or reinitialize the local Agent Wallet profile, then rerun `doctor` and `chains:audit` without printing raw Agent Wallet diagnostics.",
    "doc-windows-runbook-chain-audit-profile-recovery",
  ],
  [
    "Do not run `release:check`, `release:bundle`, or `release:verify-bundle` in parallel with `build`, because `build` cleans and rewrites compiled output under `dist`.",
    "doc-windows-runbook-serialized-release-pipeline",
  ],
] as const;

const requiredGoalRuntimeV3Items = [
  [
    "Never print session contents, quote/polling IDs, Preview hashes, registry hashes, or backend instance bindings in ordinary output.",
    "doc-goal-runtime-v3-ordinary-output-no-internal-bindings",
  ],
] as const;

const forbiddenPortablePathFragments = [
  "D:\\npm.cmd",
  "D:\\node.exe",
  "C:\\test-agent",
  "093ab186a06e7c28",
] as const;

const skillPortableSurfacePaths = [
  "skills/sweep-dust/SKILL.md",
  "skills/sweep-dust/references/contract.md",
  "skills/sweep-dust/references/safety.md",
  "skills/sweep-dust/workflows/sweep.md",
  "skills/sweep-dust/scripts/sweep-dust.mjs",
  "skills/sweep-dust/permissions.json",
  "skills/sweep-dust/runtime/runtime-manifest.json",
] as const;

const reviewedSkillPublicOutputProhibitions = [
  "wallet-address",
  "token-address",
  "quote-id",
  "polling-id",
  "transaction-hash",
  "calldata",
  "raw-provider-diagnostics",
  "credentials",
  "env-value",
  "preview-hash",
  "token-registry-hash",
  "preview-session-token",
  "quote-handle",
] as const;

const forbiddenSkillPortableSurfaceFragments = [
  "C:\\",
  "C:/",
  "D:\\",
  "D:/",
  "npm.cmd",
  ".cmd",
  ".bat",
  ".ps1",
  "powershell",
  "PowerShell",
  "node_modules",
  ".release",
] as const;

const requiredProductReferenceItems: readonly CurrentTruthDocumentationInvariant[] = [
  {
    id: "doc-readme-byok-existing-wallet",
    description: "an existing encrypted BYOK wallet instead of a replacement custody wallet",
    requiredPatterns: [/existing encrypted BYOK wallet/i, /not a replacement wallet/i],
  },
  {
    id: "doc-readme-one-immutable-batch-preview",
    description: "one immutable batch Preview invalidated by binding drift",
    requiredPatterns: [/one immutable batch Preview/i, /drift requires a fresh Preview/i],
  },
  {
    id: "doc-readme-one-bounded-approval",
    description: "one Preview-bound approval with consent reserved for a future executable release",
    requiredPatterns: [
      /one batch approval[^.\n]*bounded[^.\n]*Preview/i,
      /future executable release/i,
      /fresh Preview/i,
      /fresh bounded consent/i,
      /current build stops at quote review/i,
    ],
  },
  {
    id: "doc-readme-controlled-cli-execute-boundary",
    description: "the exact CLI 8.0.0, Guard Mode + isolated BYOK profile, no-chat-password, and authority boundary",
    requiredPatterns: [
      /Agent Wallet CLI owns encrypted mnemonic storage/i,
      /MetaMask Agent Wallet CLI\s+`?8\.0\.0`?/i,
      /\bSWEEP_DUST_BYOK_MM_HOME\b/,
      /\bMM_HOME\b/,
      /Ordinary users never enter[^.\n]*password/i,
      /swap submission remains blocked before spawn/i,
      /\bguard-mode-consent-bound\b/i,
    ],
  },
  {
    id: "doc-readme-ordinary-user-no-internal-bindings",
    description: "ordinary-user redaction of wallet, environment, Preview, quote, token, calldata, and diagnostic bindings",
    requiredPatterns: [
      /Ordinary users (?:do not|never)/i,
      /wallet address/i,
      /\.env/i,
      /previewHash/,
      /tokenRegistryHash/,
      /quote handles/i,
      /token addresses/i,
      /calldata/i,
      /raw diagnostics/i,
      /Preview\/session tokens/i,
    ],
  },
];

const requiredServiceFeeDesignItems = [
  [
    "Failed, cancelled, blocked, MFA-pending, and uncertain states collect zero fee.",
    "doc-service-fee-terminal-success-only",
  ],
  [
    "For partial execution, charge only successful operations and reconcile each operation once.",
    "doc-service-fee-partial-failure-accounting",
  ],
  [
    "Show Sweep Dust fee, MetaMask/provider fee, gas and bridge fees, total cost, and net received before consent.",
    "doc-service-fee-user-visible-before-consent",
  ],
] as const;

const forbiddenPathFragments = [
  ".mm-home",
  ".sweep-dust",
  "node_modules",
  "dist/tests",
  ".npm-cache",
  ".playwright-mcp",
  ".release",
  "state.json.lock",
  "state.json.bak",
  "docs/agent-progress.md",
  ".corrupt-",
  "mnemonic",
  "seed",
  "secret",
] as const;

export function buildSecurityAuditReport(input: SecurityAuditInput = {}): SecurityAuditReport {
  const rootDir = input.rootDir ?? ".";
  const generatedAtUnixSeconds = input.generatedAtUnixSeconds ?? Math.floor(Date.now() / 1000);
  const scripts = readPackageScripts(join(rootDir, "package.json"));
  const manifest = buildReleaseManifest({ rootDir, generatedAtUnixSeconds });
  const manifestPaths = manifest.files.map((file) => file.path);
  const checks: SecurityAuditCheck[] = [
    forbiddenManifestPathsGate(manifestPaths),
    skillPackageSourceGate(rootDir),
    ...requiredManifestPaths.map((path) => manifestPathGate(manifestPaths, path)),
    envExampleSafetyGate(rootDir),
    envExampleExplicitRouteGate(rootDir),
    envExampleSignedTokenRegistryExecuteDefaultGate(rootDir),
    publicReleaseTextCredentialGate(rootDir, manifestPaths),
    ...requiredScripts.map(([scriptName, id]) => scriptGate(scripts, scriptName, id)),
    testTypecheckGate(scripts),
    oneClickExecuteGate(scripts),
    avSensitivePowerShellScriptGate(scripts),
    installLifecycleScriptGate(scripts),
    safeMmQuoteFieldProbeGate(rootDir),
    packageLockSupplyChainGate(rootDir),
    supportedChainCatalogGate(),
    ...requiredDocs.map(([filename, id]) => docGate(rootDir, filename, id)),
    ...requiredServiceFeeDesignItems.map(([requiredText, id]) =>
      docContainsGate(rootDir, "service-fee-design.md", requiredText, id)
    ),
    ...requiredCanaryChecklistItems.map(([requiredText, id]) =>
      docContainsGate(rootDir, "controlled-canary-checklist.md", requiredText, id)
    ),
    docContainsGate(
      rootDir,
      "security-review-checklist.md",
      "Current Red Lines",
      "doc-current-red-lines",
    ),
    ...requiredRedLines.map(([requiredText, id]) =>
      docContainsGate(rootDir, "security-review-checklist.md", requiredText, id)
    ),
    ...requiredSecurityChecklistItems.map(([requiredText, id]) =>
      docContainsGate(rootDir, "security-review-checklist.md", requiredText, id)
    ),
    ...requiredTokenRegistryGovernanceItems.map(([requiredText, id]) =>
      docContainsGate(rootDir, "token-registry-governance.md", requiredText, id)
    ),
    tokenRegistryChangelogCoverageGate(rootDir),
    ...requiredExternalProviderValidationItems.map(([requiredText, id]) =>
      docContainsGate(rootDir, "external-provider-execution-validation.md", requiredText, id)
    ),
    ...requiredExternalSecurityReviewItems.map((invariant) =>
      currentTruthDocGate(rootDir, join("docs", "external-security-review.md"), invariant)
    ),
    ...requiredSecurityReviewReportItems.map((invariant) =>
      currentTruthDocGate(rootDir, join("docs", "security-review-report.md"), invariant)
    ),
    ...requiredDemoScriptItems.map((invariant) =>
      currentTruthDocGate(rootDir, join("docs", "demo-script.md"), invariant)
    ),
    ...requiredRunbookItems.map(([requiredText, id]) =>
      docContainsGate(rootDir, "windows-install-runbook.md", requiredText, id)
    ),
    ...requiredGoalRuntimeV3Items.map(([requiredText, id]) =>
      docContainsGate(rootDir, "goal-skill-first-runtime-v3.md", requiredText, id)
    ),
    fileExcludesGate(
      rootDir,
      join("docs", "windows-install-runbook.md"),
      forbiddenPortablePathFragments,
      "doc-windows-runbook-portable-paths",
    ),
    fileExcludesGate(
      rootDir,
      "README.md",
      forbiddenPortablePathFragments,
      "doc-readme-portable-paths",
    ),
    skillPortableSurfaceGate(rootDir),
    skillPublicOutputProhibitionsGate(rootDir),
    ...requiredProductReferenceItems.map((invariant) =>
      currentTruthDocGate(rootDir, "README.md", invariant)
    ),
    sourceAgentWalletIdInterpolationGate(rootDir),
    sourceCliErrorObjectCoercionGate(rootDir),
    sourceNoHiddenSweepModeFallbackGate(rootDir),
    sourcePlannerDestinationCoverageGate(rootDir),
    sourceSkillPreviewNoAggregateTotalCapGate(rootDir),
    sourceSkillPreviewNoAdvancedSlippageGate(rootDir),
    sourceSkillPreviewNoAdvancedSlippageOutputGate(rootDir),
    sourceSkillPreflightCapabilitySummaryGate(rootDir),
    sourceAgentWalletExperimentalQuoteFlagsDisabledGate(rootDir),
    sourceAgentWalletTrustedCliResolverGate(rootDir),
    sourceWebPreviewNoRawSkippedReasonGate(rootDir),
    sourceSafePreviewSummaryWhitelistGate(rootDir),
    sourcePreviewTokenSelectionInvalidatesRetainedPreviewGate(rootDir),
    sourceLiveReadonlyProgressJsonlAllowlistGate(rootDir),
    sourceLiveExecuteSummaryRedactsBindingHashesGate(rootDir),
    sourceExecuteEntrypointsRequireLeaseGate(rootDir),
    sourcePublicExecutionFinalAmountRawRedactionGate(rootDir),
    sourceApiContractSkippedDiagnosticGate(rootDir),
  ];

  return {
    ok: checks.every((check) => check.status === "pass"),
    generatedAtUnixSeconds,
    checks,
  };
}

function skillPackageSourceGate(rootDir: string): SecurityAuditCheck {
  return skillPackageSourceMatchesAllowlist(rootDir)
    ? {
      id: "skill-package-source-allowlist",
      status: "pass",
      message: "Standalone Skill source tree matches the exact reviewed package allowlist.",
    }
    : {
      id: "skill-package-source-allowlist",
      status: "fail",
      message: "Standalone Skill source tree is missing reviewed files or contains unreviewed files.",
    };
}

export function runSecurityAuditCli(input: SecurityAuditCliInput = {}): string {
  const argv = input.argv ?? process.argv.slice(2);
  const rootDir = readRootArg(argv);
  const auditInput: SecurityAuditInput = { rootDir };
  if (input.generatedAtUnixSeconds !== undefined) {
    auditInput.generatedAtUnixSeconds = input.generatedAtUnixSeconds;
  }
  return `${JSON.stringify(
    buildSecurityAuditReport(auditInput),
    null,
    2,
  )}\n`;
}

function readRootArg(argv: string[]): string {
  const rootIndex = argv.indexOf("--root");
  if (rootIndex === -1) {
    return ".";
  }

  const root = argv[rootIndex + 1];
  if (!root) {
    throw new Error("--root requires a value");
  }
  return root;
}

function envExampleSafetyGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, ".env.example");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit environment example");
  } catch {
    return { id: "env-example-no-real-consent-or-secrets", status: "fail", message: ".env.example could not be read." };
  }

  const unsafeKeys = parseEnvExampleAssignments(content)
    .filter(([key, value]) => isUnsafeEnvExampleValue(key, value))
    .map(([key]) => key);

  return unsafeKeys.length === 0
    ? {
      id: "env-example-no-real-consent-or-secrets",
      status: "pass",
      message: ".env.example does not embed live execute consent or secret values.",
    }
    : {
      id: "env-example-no-real-consent-or-secrets",
      status: "fail",
      message: `.env.example embeds unsafe values for: ${unsafeKeys.join(", ")}`,
    };
}

function envExampleExplicitRouteGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, ".env.example");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit environment example");
  } catch {
    return {
      id: "env-example-explicit-route-no-wallet-secret",
      status: "fail",
      message: ".env.example could not be read.",
    };
  }

  const assignments = new Map(parseEnvExampleAssignments(content));
  const routeKeys = [
    "SWEEP_DUST_SOURCE_CHAINS",
    "SWEEP_DUST_DESTINATION_CHAIN",
    "SWEEP_DUST_DESTINATION_SYMBOL",
  ];
  const configuredRouteKeys = routeKeys.filter((key) => Boolean(assignments.get(key)?.trim()));
  const includesWalletSecretSlot = assignments.has("SWEEP_DUST_TEST_WALLET_PRIVATE_KEY");

  return configuredRouteKeys.length === 0 && !includesWalletSecretSlot
    ? {
      id: "env-example-explicit-route-no-wallet-secret",
      status: "pass",
      message: ".env.example requires an explicit route and exposes no wallet private-key slot.",
    }
    : {
      id: "env-example-explicit-route-no-wallet-secret",
      status: "fail",
      message: ".env.example must not preselect source/destination routes or expose a wallet private-key slot.",
    };
}

function envExampleSignedTokenRegistryExecuteDefaultGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, ".env.example");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit environment example");
  } catch {
    return {
      id: "env-example-signed-token-registry-execute-default",
      status: "fail",
      message: ".env.example could not be read.",
    };
  }

  const assignments = new Map(parseEnvExampleAssignments(content));
  const value = assignments.get("SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE")?.toLowerCase();
  return value === "true" || value === "1" || value === "yes"
    ? {
      id: "env-example-signed-token-registry-execute-default",
      status: "pass",
      message: ".env.example requires signed token registries for real execute by default.",
    }
    : {
      id: "env-example-signed-token-registry-execute-default",
      status: "fail",
      message: ".env.example must set SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE=true.",
    };
}

function publicReleaseTextCredentialGate(rootDir: string, manifestPaths: string[]): SecurityAuditCheck {
  const unsafeFiles = manifestPaths
    .filter(isPublicReleaseTextPath)
    .filter((path) => releaseTextContainsCredentialMaterial(join(rootDir, path)));

  return unsafeFiles.length === 0
    ? {
      id: "release-public-text-no-credential-material",
      status: "pass",
      message: "Public release text files do not embed credential-like material.",
    }
    : {
      id: "release-public-text-no-credential-material",
      status: "fail",
      message: `Public release text files embed credential-like material: ${unsafeFiles.join(", ")}`,
    };
}

function forbiddenManifestPathsGate(paths: string[]): SecurityAuditCheck {
  const unsafePaths = paths.filter((path) => isForbiddenReleasePath(path));
  return unsafePaths.length === 0
    ? {
      id: "release-manifest-forbidden-paths",
      status: "pass",
      message: "Release manifest excludes local secrets, runtime state, dependency output, and key material paths.",
    }
    : {
      id: "release-manifest-forbidden-paths",
      status: "fail",
      message: `Release manifest includes forbidden paths: ${unsafePaths.join(", ")}`,
    };
}

function manifestPathGate(paths: string[], requiredPath: string): SecurityAuditCheck {
  return paths.includes(requiredPath)
    ? {
      id: `release-manifest-${requiredPath.replaceAll("/", "-").replaceAll(".", "")}`,
      status: "pass",
      message: `Release manifest includes ${requiredPath}.`,
    }
    : {
      id: `release-manifest-${requiredPath.replaceAll("/", "-").replaceAll(".", "")}`,
      status: "fail",
      message: `Release manifest is missing ${requiredPath}.`,
    };
}

function scriptGate(
  scripts: Record<string, string>,
  scriptName: string,
  id: string,
): SecurityAuditCheck {
  return scripts[scriptName]
    ? { id, status: "pass", message: `package.json script ${scriptName} is present.` }
    : { id, status: "fail", message: `package.json script ${scriptName} is missing.` };
}

function testTypecheckGate(scripts: Record<string, string>): SecurityAuditCheck {
  const configured = Boolean(scripts["typecheck:tests"]?.trim());
  const enforced = scripts["test"]?.includes("typecheck:tests") === true;
  return configured && enforced
    ? {
      id: "script-test-enforces-typecheck",
      status: "pass",
      message: "The standard test script enforces strict source and test typechecking.",
    }
    : {
      id: "script-test-enforces-typecheck",
      status: "fail",
      message: "The standard test script must run the typecheck:tests gate.",
    };
}

function oneClickExecuteGate(scripts: Record<string, string>): SecurityAuditCheck {
  const unsafeScriptNames = Object.entries(scripts)
    .filter(([, command]) =>
      command.includes("--yes-i-understand-this-executes-real-swaps") ||
      command.includes("EXECUTE_REAL_SWAPS")
    )
    .map(([scriptName]) => scriptName);

  return unsafeScriptNames.length === 0
    ? {
      id: "script-no-one-click-real-execute",
      status: "pass",
      message: "No package script embeds real swap consent.",
    }
    : {
      id: "script-no-one-click-real-execute",
      status: "fail",
      message: `Package scripts embed real swap consent: ${unsafeScriptNames.join(", ")}`,
    };
}

function avSensitivePowerShellScriptGate(scripts: Record<string, string>): SecurityAuditCheck {
  const forbiddenPatterns = [
    /-EncodedCommand\b/iu,
    /-ExecutionPolicy\s+Bypass\b/iu,
    /WindowStyle\s+Hidden\b/iu,
  ];
  const unsafeScriptNames = Object.entries(scripts)
    .filter(([, command]) => forbiddenPatterns.some((pattern) => pattern.test(command)))
    .map(([scriptName]) => scriptName);

  return unsafeScriptNames.length === 0
    ? {
      id: "script-no-av-sensitive-powershell-flags",
      status: "pass",
      message: "Package scripts avoid AV-sensitive PowerShell launch flags.",
    }
    : {
      id: "script-no-av-sensitive-powershell-flags",
      status: "fail",
      message: `Package scripts use AV-sensitive PowerShell launch flags: ${unsafeScriptNames.join(", ")}`,
    };
}

function installLifecycleScriptGate(scripts: Record<string, string>): SecurityAuditCheck {
  const lifecycleNames = ["preinstall", "install", "postinstall", "prepare"];
  const configured = lifecycleNames.filter((name) => Boolean(scripts[name]?.trim()));
  return configured.length === 0
    ? {
      id: "script-no-install-lifecycle-hooks",
      status: "pass",
      message: "Package installation has no lifecycle hooks.",
    }
    : {
      id: "script-no-install-lifecycle-hooks",
      status: "fail",
      message: `Package installation lifecycle hooks are forbidden: ${configured.join(", ")}`,
    };
}

function safeMmQuoteFieldProbeGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "scripts", "safe-mm-quote-field-probe.mjs");
  let source: string;
  try {
    source = readOperatorTextArtifact(path, "Safe Agent Wallet quote field probe");
  } catch {
    return {
      id: "source-safe-mm-quote-field-probe",
      status: "fail",
      message: "Safe Agent Wallet quote field probe is missing or unreadable.",
    };
  }
  const requiredFragments = [
    "argv.length !== 6",
    "assertSupportedProbeChains(input",
    "AgentWalletAdapter",
    "AbortController",
    "execute: false",
    "ok: false",
    "rawExposed: false",
    "process.exitCode = await runProbe()",
  ];
  const forbiddenFragments = [
    "execFileSync",
    "shell: true",
    'toSymbol = "ETH"',
    'toChainIdText = "8453"',
    '"--from-chain"',
    '"--to-chain"',
  ];
  const safe = requiredFragments.every((fragment) => source.includes(fragment))
    && forbiddenFragments.every((fragment) => !source.includes(fragment));
  return safe
    ? {
      id: "source-safe-mm-quote-field-probe",
      status: "pass",
      message: "Quote field probe requires an explicit bounded route, uses the shared no-shell adapter, and fails closed.",
    }
    : {
      id: "source-safe-mm-quote-field-probe",
      status: "fail",
      message: "Quote field probe lost its explicit-route, no-shell, bounded-timeout, or fail-closed contract.",
    };
}

function packageLockSupplyChainGate(rootDir: string): SecurityAuditCheck {
  try {
    const packageJson = readOperatorJsonArtifact(
      join(rootDir, "package.json"),
      "Security audit package metadata",
    );
    const packageLock = readOperatorJsonArtifact(
      join(rootDir, "package-lock.json"),
      "Security audit package lock",
    );
    if (
      !isRecord(packageJson) ||
      !isRecord(packageLock) ||
      packageLock["lockfileVersion"] !== 3 ||
      !isRecord(packageLock["packages"]) ||
      !isRecord(packageLock["packages"][""])
    ) {
      return packageLockSupplyChainFailure();
    }

    const rootPackage = packageLock["packages"][""];
    if (
      rootPackage["name"] !== packageJson["name"] ||
      rootPackage["version"] !== packageJson["version"] ||
      !sameStringRecord(rootPackage["dependencies"], packageJson["dependencies"]) ||
      !sameStringRecord(rootPackage["devDependencies"], packageJson["devDependencies"])
    ) {
      return packageLockSupplyChainFailure();
    }

    const directVersions = [packageJson["dependencies"], packageJson["devDependencies"]]
      .filter(isRecord)
      .flatMap((dependencies) => Object.values(dependencies));
    if (directVersions.some((value) => typeof value !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value))) {
      return packageLockSupplyChainFailure();
    }

    const allowedLicenses = new Set([
      "(Apache-2.0 AND MIT)",
      "(MIT-0 OR Apache-2.0)",
      "0BSD",
      "Apache-2.0",
      "BSD-2-Clause",
      "BSD-3-Clause",
      "ISC",
      "MIT",
      "MPL-2.0",
    ]);
    const packageEntries = new Map<string, Record<string, unknown>>();
    const packagesRequiringReview = new Set<string>();
    for (const [path, value] of Object.entries(packageLock["packages"])) {
      if (!path.startsWith("node_modules/")) {
        continue;
      }
      if (!isRecord(value)) {
        return packageLockSupplyChainFailure();
      }
      packageEntries.set(path, value);
      if (
        typeof value["version"] !== "string" ||
        !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value["version"]) ||
        typeof value["license"] !== "string" ||
        !allowedLicenses.has(value["license"]) ||
        typeof value["resolved"] !== "string" ||
        !isTrustedNpmRegistryUrl(value["resolved"]) ||
        typeof value["integrity"] !== "string" ||
        !isExactSha512Integrity(value["integrity"])
      ) {
        return packageLockSupplyChainFailure();
      }
      if (requiresNativePackageReview(value)) {
        packagesRequiringReview.add(path);
      }
    }
    if (!nativePackageAllowlistMatches(rootDir, packageEntries, packagesRequiringReview)) {
      return packageLockSupplyChainFailure();
    }
    return {
      id: "package-lock-supply-chain",
      status: "pass",
      message: `Package lock pins ${packageEntries.size} dependency artifacts with trusted sha512 integrity and licenses; ${packagesRequiringReview.size} lifecycle or platform-native artifacts match the exact reviewed allowlist.`,
    };
  } catch {
    return packageLockSupplyChainFailure();
  }
}

function packageLockSupplyChainFailure(): SecurityAuditCheck {
  return {
    id: "package-lock-supply-chain",
    status: "fail",
    message: "Package lock must pin every dependency and devDependency to exact trusted-registry sha512 artifacts with approved licenses; lifecycle and platform-native artifacts require an exact reviewed path, version, and integrity allowlist entry.",
  };
}

function isExactSha512Integrity(value: string): boolean {
  const match = /^sha512-([A-Za-z0-9+/]+={0,2})$/u.exec(value);
  if (!match?.[1]) {
    return false;
  }
  try {
    const digest = Buffer.from(match[1], "base64");
    return digest.byteLength === 64 && digest.toString("base64") === match[1];
  } catch {
    return false;
  }
}

function requiresNativePackageReview(value: Record<string, unknown>): boolean {
  return value["hasInstallScript"] === true ||
    value["gypfile"] === true ||
    Array.isArray(value["cpu"]) ||
    Array.isArray(value["os"]) ||
    Array.isArray(value["libc"]);
}

function nativePackageAllowlistMatches(
  rootDir: string,
  packageEntries: ReadonlyMap<string, Record<string, unknown>>,
  packagesRequiringReview: ReadonlySet<string>,
): boolean {
  const allowlistPath = join(rootDir, "config", "package-lock-native-allowlist.json");
  if (packagesRequiringReview.size === 0) {
    return !existsSync(allowlistPath);
  }
  if (!existsSync(allowlistPath)) {
    return false;
  }

  const parsed = readOperatorJsonArtifact(
    allowlistPath,
    "Package lock lifecycle and native artifact allowlist",
  );
  if (!isRecord(parsed) || parsed["schemaVersion"] !== 1 || !Array.isArray(parsed["reviewedPackages"])) {
    return false;
  }

  const reviewedPaths = new Set<string>();
  for (const reviewed of parsed["reviewedPackages"]) {
    if (
      !isRecord(reviewed) ||
      Object.keys(reviewed).some((key) => !["path", "version", "integrity"].includes(key)) ||
      typeof reviewed["path"] !== "string" ||
      typeof reviewed["version"] !== "string" ||
      typeof reviewed["integrity"] !== "string" ||
      reviewedPaths.has(reviewed["path"]) ||
      !packagesRequiringReview.has(reviewed["path"])
    ) {
      return false;
    }
    const locked = packageEntries.get(reviewed["path"]);
    if (
      !locked ||
      locked["version"] !== reviewed["version"] ||
      locked["integrity"] !== reviewed["integrity"]
    ) {
      return false;
    }
    reviewedPaths.add(reviewed["path"]);
  }
  return reviewedPaths.size === packagesRequiringReview.size;
}

function sameStringRecord(left: unknown, right: unknown): boolean {
  const normalize = (value: unknown): Record<string, string> => isRecord(value)
    ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    : {};
  const leftEntries = Object.entries(normalize(left)).sort(([a], [b]) => a.localeCompare(b));
  const rightEntries = Object.entries(normalize(right)).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(leftEntries) === JSON.stringify(rightEntries);
}

function isTrustedNpmRegistryUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "registry.npmjs.org" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function supportedChainCatalogGate(): SecurityAuditCheck {
  const findings = validateSupportedChainCatalog();
  return findings.length === 0
    ? {
      id: "supported-chain-catalog-consistent",
      status: "pass",
      message: "Supported chain catalog has unique chain ids, unique aliases, and complete execution metadata.",
    }
    : {
      id: "supported-chain-catalog-consistent",
      status: "fail",
      message: `Supported chain catalog is inconsistent: ${findings.join("; ")}`,
    };
}

function sourceAgentWalletIdInterpolationGate(rootDir: string): SecurityAuditCheck {
  const unsafeFiles = listSourceFiles(join(rootDir, "src"))
    .filter((path) => sourceContainsAgentWalletIdInterpolation(path))
    .map((path) => path.slice(rootDir.length + 1).replaceAll("\\", "/"));

  return unsafeFiles.length === 0
    ? {
      id: "source-no-agent-wallet-id-public-interpolation",
      status: "pass",
      message: "Source code does not interpolate Agent Wallet quote or polling ids into text.",
    }
    : {
      id: "source-no-agent-wallet-id-public-interpolation",
      status: "fail",
      message: `Source code interpolates Agent Wallet ids into text: ${unsafeFiles.join(", ")}`,
    };
}

function sourceCliErrorObjectCoercionGate(rootDir: string): SecurityAuditCheck {
  const unsafeFiles = listSourceFiles(join(rootDir, "src"))
    .filter((path) => sourceContainsCliErrorObjectCoercion(path))
    .map((path) => path.slice(rootDir.length + 1).replaceAll("\\", "/"));

  return unsafeFiles.length === 0
    ? {
      id: "source-no-cli-error-object-coercion",
      status: "pass",
      message: "Source code serializes CLI error objects explicitly instead of string-coercing them.",
    }
    : {
      id: "source-no-cli-error-object-coercion",
      status: "fail",
      message: `Source code string-coerces formatted CLI error objects: ${unsafeFiles.join(", ")}`,
    };
}

function sourceNoHiddenSweepModeFallbackGate(rootDir: string): SecurityAuditCheck {
  const checkedFiles = [
    join("src", "policy", "policyBuilder.ts"),
    join("src", "cli", "doctor.ts"),
    join("src", "cli", "liveReadonlyMatrix.ts"),
    join("src", "cli", "liveExecuteMatrix.ts"),
    join("src", "skills", "skillRuntimeCli.ts"),
  ];
  const forbiddenSnippets = [
    "request.sweepMode ?? \"single-destination\"",
    "request.sweepMode ?? 'single-destination'",
    "settings.sweepMode ?? \"single-destination\"",
    "settings.sweepMode ?? 'single-destination'",
    "env[\"SWEEP_DUST_SWEEP_MODE\"]?.trim() || \"single-destination\"",
    "env['SWEEP_DUST_SWEEP_MODE']?.trim() || 'single-destination'",
    "sweepMode || \"single-destination\"",
    "sweepMode || 'single-destination'",
  ];
  const unsafeFiles: string[] = [];

  for (const relativePath of checkedFiles) {
    const path = join(rootDir, relativePath);
    let content: string;
    try {
      content = readOperatorTextArtifact(path, "Security audit source artifact");
    } catch {
      return {
        id: "source-no-hidden-sweep-mode-fallback",
        status: "fail",
        message: `${relativePath.replaceAll("\\", "/")} could not be read.`,
      };
    }
    if (forbiddenSnippets.some((snippet) => content.includes(snippet))) {
      unsafeFiles.push(relativePath.replaceAll("\\", "/"));
    }
  }

  return unsafeFiles.length === 0
    ? {
      id: "source-no-hidden-sweep-mode-fallback",
      status: "pass",
      message: "Source guards do not fall back to a hidden single-destination sweep mode.",
    }
    : {
      id: "source-no-hidden-sweep-mode-fallback",
      status: "fail",
      message: `Source guards contain hidden single-destination sweep mode fallback: ${unsafeFiles.join(", ")}`,
    };
}

function sourcePlannerDestinationCoverageGate(rootDir: string): SecurityAuditCheck {
  const requiredTestSnippets: Array<[string, string]> = [
    [
      join("tests", "planner.test.ts"),
      "keeps all-supported per-chain-native groups local to each source chain",
    ],
    [
      join("tests", "planner.test.ts"),
      "binds all-supported single-destination groups to explicit destination %i",
    ],
    [
      join("tests", "planner.test.ts"),
      "rejects single-destination planning without an explicit destination chain",
    ],
    [
      join("tests", "sweepPipeline.test.ts"),
      "builds single-destination Preview for every supported destination without hidden defaults",
    ],
    [
      join("tests", "sweepPipeline.test.ts"),
      "quotes per-chain-native routes to the source-chain native token without bridge steps",
    ],
  ];
  const missing: string[] = [];

  for (const [relativePath, requiredText] of requiredTestSnippets) {
    let content: string;
    try {
      content = readOperatorTextArtifact(join(rootDir, relativePath), "Security audit test artifact");
    } catch {
      missing.push(`${relativePath.replaceAll("\\", "/")}:unreadable`);
      continue;
    }
    if (!content.includes(requiredText)) {
      missing.push(`${relativePath.replaceAll("\\", "/")}:${requiredText}`);
    }
  }

  return missing.length === 0
    ? {
      id: "source-planner-destination-coverage",
      status: "pass",
      message: "Planner and Preview tests cover explicit destinations across supported chains without hidden defaults.",
    }
    : {
      id: "source-planner-destination-coverage",
      status: "fail",
      message: `Planner/destination coverage is missing required invariants: ${missing.join(", ")}`,
    };
}

function sourceLiveExecuteSummaryRedactsBindingHashesGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "cli", "liveExecuteMatrix.ts");
  const entrypointPath = join(rootDir, "src", "liveExecuteMatrix.ts");
  let content: string;
  let entrypointContent: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
    entrypointContent = readOperatorTextArtifact(entrypointPath, "Security audit source artifact");
  } catch {
    return {
      id: "source-live-execute-summary-redacts-binding-hashes",
      status: "fail",
      message: "Live execute summary source files could not be read.",
    };
  }

  const summaryBlocks = extractObjectBlocks(content, "summary: {");
  if (summaryBlocks.length < 2) {
    return {
      id: "source-live-execute-summary-redacts-binding-hashes",
      status: "fail",
      message: "Controlled live-execute public summaries could not be verified.",
    };
  }

  const unsafeBlocks = summaryBlocks.filter((block) =>
    /\bpreviewHash\s*(?::|,|\})|\bpreviewHashesByChain\s*(?::|,|\})|\btokenRegistryHash\s*(?::|,|\})/u.test(block)
  );
  const missingBindingBooleans = summaryBlocks.filter((block) =>
    !/\bpreviewBindingVerified\s*:\s*true\b/u.test(block) ||
    !/\btokenRegistryBindingVerified\s*:\s*true\b/u.test(block)
  );
  const hasChainCount = summaryBlocks.some((block) => /\bpreviewBindingChainCount\s*:/u.test(block));
  const compactFormatter = /export\s+function\s+formatLiveExecutePreflightSummaryOnlyReport\s*\([\s\S]*?\n\}\n\nfunction\s+safePreflightExecutionSettings/u
    .exec(entrypointContent)?.[0];
  const hasCompactPreflightFormatter = compactFormatter !== undefined &&
    compactFormatter.includes("previewHashPresent") &&
    compactFormatter.includes("tokenRegistryHashPresent") &&
    compactFormatter.includes("sourceChainCount") &&
    compactFormatter.includes("capCount") &&
    compactFormatter.includes("blockerCount") &&
    compactFormatter.includes("warningCount");
  const compactPreflightPrintsHashValues = compactFormatter !== undefined &&
    /\b\w*Hash\w*\s*:\s*report\.hashes\?\.(?:previewHash|tokenRegistryHash)\b/u
      .test(compactFormatter);

  if (unsafeBlocks.length > 0) {
    return {
      id: "source-live-execute-summary-redacts-binding-hashes",
      status: "fail",
      message: "Controlled live-execute public summaries must not expose Preview or registry hash fields.",
    };
  }
  if (missingBindingBooleans.length > 0 || !hasChainCount) {
    return {
      id: "source-live-execute-summary-redacts-binding-hashes",
      status: "fail",
      message: "Controlled live-execute public summaries must expose safe binding booleans and sequential chain count.",
    };
  }
  if (!hasCompactPreflightFormatter || compactPreflightPrintsHashValues) {
    return {
      id: "source-live-execute-summary-redacts-binding-hashes",
      status: "fail",
      message: "Controlled live-execute compact preflight must expose binding booleans/counts instead of Preview or registry hash values.",
    };
  }

  return {
    id: "source-live-execute-summary-redacts-binding-hashes",
    status: "pass",
    message: "Controlled live-execute public summaries expose binding booleans/counts instead of Preview or registry hashes.",
  };
}

function sourceExecuteEntrypointsRequireLeaseGate(rootDir: string): SecurityAuditCheck {
  const sourceFiles = {
    liveExecute: join(rootDir, "src", "cli", "liveExecuteMatrix.ts"),
    skillRuntime: join(rootDir, "src", "skills", "skillRuntimeCli.ts"),
    httpServer: join(rootDir, "src", "server", "httpServer.ts"),
  };
  let liveExecute: string;
  let skillRuntime: string;
  let httpServer: string;
  try {
    liveExecute = readOperatorTextArtifact(sourceFiles.liveExecute, "Security audit source artifact");
    skillRuntime = readOperatorTextArtifact(sourceFiles.skillRuntime, "Security audit source artifact");
    httpServer = readOperatorTextArtifact(sourceFiles.httpServer, "Security audit source artifact");
  } catch {
    return {
      id: "source-execute-entrypoints-require-lease",
      status: "fail",
      message: "A production execute entrypoint source file could not be read.",
    };
  }

  const missing: string[] = [];
  const requireFragments = (scope: string, content: string, fragments: string[]): void => {
    for (const fragment of fragments) {
      if (!content.includes(fragment)) {
        missing.push(`${scope}:${fragment}`);
      }
    }
  };
  const reservedCanaryCallCount = liveExecute.split("executeReservedLivePlan({").length - 1;
  if (reservedCanaryCallCount < 2) {
    missing.push("live-execute:both-canary-paths-use-reserved-helper");
  }
  requireFragments("live-execute", liveExecute, [
    "async function executeReservedLivePlan(",
    "acquireSweepJobExecutionLease({",
    "lease.startHeartbeat()",
    "const jobStore = lease.jobStore",
    "lease.bindAgentWallet(",
    "lease.bindStatusStore(",
    "lease.release()",
  ]);
  requireFragments("skill-runtime", skillRuntime, [
    "export async function runSkillRuntimeExecute(",
    "acquireSweepJobExecutionLease({",
    "executionLease.startHeartbeat()",
    "agentWallet: executionLease.bindAgentWallet(",
    "statusStore: executionLease.bindStatusStore(",
    "jobStore: executionLease.jobStore",
    "executionLease.release()",
  ]);
  requireFragments("http-server", httpServer, [
    "context.path === \"/sweeps/execute\"",
    "executionLease = acquireSweepJobExecutionLease({",
    "executionLease.startHeartbeat()",
    "jobStore = executionLease.jobStore",
    "executionLease?.release()",
    "execution_lease_unsupported",
    "executionLease.bindAgentWallet(",
    "executionLease.bindStatusStore(",
  ]);

  return missing.length === 0
    ? {
      id: "source-execute-entrypoints-require-lease",
      status: "pass",
      message: "Controlled canary, Skill, and synchronous HTTP execute entrypoints require an active execution lease.",
    }
    : {
      id: "source-execute-entrypoints-require-lease",
      status: "fail",
      message: `Production execute entrypoints lost required lease invariants: ${missing.join(", ")}`,
    };
}

function sourcePreviewTokenSelectionInvalidatesRetainedPreviewGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "server", "httpServer.ts");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
  } catch {
    return {
      id: "source-preview-token-selection-invalidates-retained-preview",
      status: "fail",
      message: "src/server/httpServer.ts could not be read.",
    };
  }

  const applySelectionBlock = /function\s+applyPreviewTokenSelection\s*\([\s\S]*?\n\}\n\nfunction\s+createPreviewTokenSelection/u
    .exec(content)?.[0];
  const createSelectionBlock = /function\s+createPreviewTokenSelection\s*\([\s\S]*?\n\}\n\nfunction\s+cloneSweepPipelineSettings/u
    .exec(content)?.[0];
  const deletesInvalidatedPreview = applySelectionBlock !== undefined &&
    applySelectionBlock.includes("selection.invalidatesRetainedPreviewKey") &&
    /retainedPreviews\.delete\s*\(\s*selection\.invalidatesRetainedPreviewKey\s*\)/u.test(applySelectionBlock);
  const bindsInvalidationKey = createSelectionBlock !== undefined &&
    createSelectionBlock.includes("invalidatesRetainedPreviewKey") &&
    createSelectionBlock.includes("previewIntentTokenHash(clientPreviewIntentToken)");

  return deletesInvalidatedPreview && bindsInvalidationKey
    ? {
      id: "source-preview-token-selection-invalidates-retained-preview",
      status: "pass",
      message: "Preview token selection invalidates the retained reviewed Preview before refined Preview execution.",
    }
    : {
      id: "source-preview-token-selection-invalidates-retained-preview",
      status: "fail",
      message: "Preview token selection must delete the retained reviewed Preview and bind the invalidation key to the Preview token.",
    };
}

function sourceLiveReadonlyProgressJsonlAllowlistGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "liveReadonlyMatrix.ts");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
  } catch {
    return {
      id: "source-live-readonly-progress-jsonl-allowlist",
      status: "fail",
      message: "src/liveReadonlyMatrix.ts could not be read.",
    };
  }

  const usesFormatter = content.includes("formatLiveReadonlyProgressJsonlEvent(event)");
  const writesRawSpread = /JSON\.stringify\s*\(\s*\{\s*type\s*:\s*["']live_readonly_progress["']\s*,\s*\.\.\.event\s*\}/u
    .test(content);
  const formatter = /export\s+function\s+formatLiveReadonlyProgressJsonlEvent\s*\([\s\S]*?\n\}\n\nexport\s+function\s+formatLiveReadonlyMatrixSummaryOnlyReport/u
    .exec(content)?.[0];
  const hasAllowlistedFields = formatter !== undefined &&
    formatter.includes('"phase"') &&
    formatter.includes('"completedChainCount"') &&
    formatter.includes('"totalChainCount"') &&
    formatter.includes("safeCompactLabel") &&
    formatter.includes("numericSummaryField");

  return usesFormatter && !writesRawSpread && hasAllowlistedFields
    ? {
      id: "source-live-readonly-progress-jsonl-allowlist",
      status: "pass",
      message: "Live read-only progress JSONL is built from allowlisted compact fields instead of raw progress events.",
    }
    : {
      id: "source-live-readonly-progress-jsonl-allowlist",
      status: "fail",
      message: "Live read-only progress JSONL must use an allowlisted compact formatter and never spread raw progress events.",
    };
}

function sourceWebPreviewNoRawSkippedReasonGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "server", "webAssets.ts");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
  } catch {
    return {
      id: "source-web-preview-no-raw-skipped-reason",
      status: "fail",
      message: "src/server/webAssets.ts could not be read.",
    };
  }

  const renderPreview = /function\s+renderPreview\s*\([\s\S]*?\nfunction\s+skippedAssetStatusLabel/u
    .exec(content)?.[0];
  if (!renderPreview) {
    return {
      id: "source-web-preview-no-raw-skipped-reason",
      status: "fail",
      message: "Ordinary web Preview renderer could not be verified.",
    };
  }

  return /escapeHtml\s*\(\s*item\.reason\s*\)/u.test(renderPreview)
    ? {
      id: "source-web-preview-no-raw-skipped-reason",
      status: "fail",
      message: "Ordinary web Preview skipped rows must not render raw skipped reasons.",
    }
    : {
      id: "source-web-preview-no-raw-skipped-reason",
      status: "pass",
      message: "Ordinary web Preview skipped rows avoid raw skipped reasons.",
    };
}

function sourceSafePreviewSummaryWhitelistGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "scripts", "safe-preview-summary.mjs");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
  } catch {
    return {
      id: "source-safe-preview-summary-whitelist",
      status: "fail",
      message: "scripts/safe-preview-summary.mjs could not be read.",
    };
  }

  const summaryBuilder = /function\s+buildSafeSummary\s*\([\s\S]*?\n\}\n\nfunction\s+/u.exec(content)?.[0];
  if (!summaryBuilder) {
    return {
      id: "source-safe-preview-summary-whitelist",
      status: "fail",
      message: "Safe Preview summary builder could not be verified.",
    };
  }

  const requiredFields = [
    "expectedResultPresent",
    "estimatedFeeTotalUsd",
    "maxFeePerOperationUsd",
    "sweepDustServiceFeeUsd",
    "safeDecimalString",
    "safeBlockedDiagnosticDetails",
    "safeBlockedReasonGroups",
  ];
  const missingFields = requiredFields.filter((field) => !summaryBuilder.includes(field));
  const exposesRawExpectedResult = /\bexpectedResult\s*:/u.test(summaryBuilder);
  const exposesRawProviderFee = /\brawProviderFee\b/u.test(summaryBuilder);
  const exposesRawBlockedDiagnostics =
    /blockedDiagnosticDetails\s*:\s*parsed\.summary\?\.blockedDiagnosticDetails/u.test(summaryBuilder) ||
    /blockedReasonGroups\s*:\s*parsed\.summary\?\.blockedReasonGroups/u.test(summaryBuilder);

  if (missingFields.length > 0 || exposesRawExpectedResult || exposesRawProviderFee || exposesRawBlockedDiagnostics) {
    return {
      id: "source-safe-preview-summary-whitelist",
      status: "fail",
      message: "Safe Preview summary must expose only reviewed expected-result presence, fee aggregates, and sanitized blocker aggregates.",
    };
  }

  return {
    id: "source-safe-preview-summary-whitelist",
    status: "pass",
    message: "Safe Preview summary exposes whitelisted expected-result presence, fee aggregates, and sanitized blocker aggregates without raw Preview text.",
  };
}

function sourceSkillPreviewNoAggregateTotalCapGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "skills", "skillRuntimeCli.ts");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
  } catch {
    return {
      id: "source-skill-preview-no-aggregate-total-cap",
      status: "fail",
      message: "src/skills/skillRuntimeCli.ts could not be read.",
    };
  }

  const allowlist = /const\s+previewValueArguments\s*=\s*new\s+Set\s*\(\s*\[([\s\S]*?)\]\s*\)\s*;/u.exec(content);
  if (!allowlist) {
    return {
      id: "source-skill-preview-no-aggregate-total-cap",
      status: "fail",
      message: "Bundled Skill Preview argument allowlist could not be verified.",
    };
  }

  return allowlist[1]?.includes('"--max-total-usd"') === true ||
      allowlist[1]?.includes("'--max-total-usd'") === true
    ? {
      id: "source-skill-preview-no-aggregate-total-cap",
      status: "fail",
      message: "Bundled Skill Preview argument allowlist must not expose --max-total-usd.",
    }
    : {
      id: "source-skill-preview-no-aggregate-total-cap",
      status: "pass",
      message: "Bundled Skill Preview argument allowlist does not expose aggregate total cap input.",
    };
}

function sourceSkillPreviewNoAdvancedSlippageGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "skills", "skillRuntimeCli.ts");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
  } catch {
    return {
      id: "source-skill-preview-no-advanced-slippage-input",
      status: "fail",
      message: "src/skills/skillRuntimeCli.ts could not be read.",
    };
  }

  const allowlist = /const\s+previewValueArguments\s*=\s*new\s+Set\s*\(\s*\[([\s\S]*?)\]\s*\)\s*;/u.exec(content);
  if (!allowlist) {
    return {
      id: "source-skill-preview-no-advanced-slippage-input",
      status: "fail",
      message: "Bundled Skill Preview argument allowlist could not be verified.",
    };
  }

  return allowlist[1]?.includes('"--slippage-percent"') === true ||
      allowlist[1]?.includes("'--slippage-percent'") === true
    ? {
      id: "source-skill-preview-no-advanced-slippage-input",
      status: "fail",
      message: "Bundled Skill Preview argument allowlist must not expose --slippage-percent.",
    }
    : {
      id: "source-skill-preview-no-advanced-slippage-input",
      status: "pass",
      message: "Bundled Skill Preview argument allowlist exposes only the visible max slippage input.",
    };
}

function sourceSkillPreviewNoAdvancedSlippageOutputGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "skills", "sweepDustSkill.ts");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
  } catch {
    return {
      id: "source-skill-preview-no-advanced-slippage-output",
      status: "fail",
      message: "src/skills/sweepDustSkill.ts could not be read.",
    };
  }

  const previewBuilder =
    /export\s+function\s+buildSkillSweepDustPreviewResult[\s\S]*?export\s+function\s+skillSweepDustDescriptor/u
      .exec(content);
  if (!previewBuilder) {
    return {
      id: "source-skill-preview-no-advanced-slippage-output",
      status: "fail",
      message: "Bundled Skill Preview result builder could not be verified.",
    };
  }

  return /\bslippagePercent\s*:/u.test(previewBuilder[0] ?? "")
    ? {
      id: "source-skill-preview-no-advanced-slippage-output",
      status: "fail",
      message: "Bundled Skill Preview result must not expose slippagePercent.",
    }
    : {
      id: "source-skill-preview-no-advanced-slippage-output",
      status: "pass",
      message: "Bundled Skill Preview result exposes only maxSlippagePercent.",
    };
}

function sourceSkillPreflightCapabilitySummaryGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "skills", "skillRuntimeCli.ts");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
  } catch {
    return {
      id: "source-skill-preflight-capability-summary",
      status: "fail",
      message: "src/skills/skillRuntimeCli.ts could not be read.",
    };
  }

  const exposesRawCapabilities = /\bcapabilities\s*:\s*agentWalletCapabilities\b/u.test(content);
  const hasBoundedExperimentalSummary = content.includes("capabilitySummary")
    && content.includes("sequentialFallback")
    && content.includes("experimentalExecutionDisabled")
    && content.includes("experimentalCapabilitiesAdvertised");
  if (!hasBoundedExperimentalSummary || exposesRawCapabilities) {
    return {
      id: "source-skill-preflight-capability-summary",
      status: "fail",
      message: "Ordinary Skill preflight must expose bounded capabilitySummary with sequential fallback and disabled experimental execution instead of raw Agent Wallet capabilities.",
    };
  }

  return {
    id: "source-skill-preflight-capability-summary",
    status: "pass",
    message: "Ordinary Skill preflight exposes bounded capabilitySummary with sequential fallback and disabled experimental execution instead of raw Agent Wallet capabilities.",
  };
}

function sourceAgentWalletExperimentalQuoteFlagsDisabledGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "agentWallet", "agentWalletAdapter.ts");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
  } catch {
    return {
      id: "source-agent-wallet-experimental-quote-flags-disabled",
      status: "fail",
      message: "src/agentWallet/agentWalletAdapter.ts could not be read.",
    };
  }

  const quoteSwapMatch = /async\s+quoteSwap\s*\([^)]*\)\s*(?::[^{]+)?\{[\s\S]*?\n\s*\}/u.exec(content);
  const quoteSwapSource = quoteSwapMatch?.[0] ?? content;
  const probesExperimentalCapabilities = content.includes("smarterSwapRouting")
    && content.includes("gaslessSwap")
    && content.includes("atomicMultiTokenBatch")
    && content.includes("--gasless")
    && content.includes("--batch")
    && (content.includes("--smart") || content.includes("--smarter"));
  const quoteUsesExperimentalFlags =
    /args\.push\s*\([^)]*["']--(?:smart|smarter|gasless|batch)["']/u.test(quoteSwapSource)
    || /\[\s*["']--(?:smart|smarter|gasless|batch)["']/u.test(quoteSwapSource);

  return probesExperimentalCapabilities && !quoteUsesExperimentalFlags
    ? {
      id: "source-agent-wallet-experimental-quote-flags-disabled",
      status: "pass",
      message: "Agent Wallet quote path probes smarter/gasless/batch capabilities but keeps experimental quote flags disabled.",
    }
    : {
      id: "source-agent-wallet-experimental-quote-flags-disabled",
      status: "fail",
      message: "Agent Wallet quote path must probe smarter/gasless/batch capabilities without passing experimental quote flags.",
    };
}

function sourceAgentWalletTrustedCliResolverGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "agentWallet", "commandRunner.ts");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit source artifact");
  } catch {
    return {
      id: "source-agent-wallet-trusted-cli-resolver",
      status: "fail",
      message: "src/agentWallet/commandRunner.ts could not be read.",
    };
  }

  const requiresReviewedPackage = content.includes("resolveTrustedAgentWalletEntryPoint")
    && content.includes("trustedGlobalAgentWalletPackageRoots")
    && content.includes("@metamask/agent-wallet")
    && content.includes("REVIEWED_AGENT_WALLET_CLI_VERSION")
    && content.includes("isAbsolute(configuredPath)");
  const hasUntrustedDiscovery = content.includes("discoverPathMmCliPath")
    || content.includes("discoverLocalMmCliPath")
    || content.includes(".npm-cache");
  return requiresReviewedPackage && !hasUntrustedDiscovery
    ? {
      id: "source-agent-wallet-trusted-cli-resolver",
      status: "pass",
      message: "Agent Wallet CLI resolution accepts only the reviewed package and rejects PATH, workspace, and npx-cache discovery.",
    }
    : {
      id: "source-agent-wallet-trusted-cli-resolver",
      status: "fail",
      message: "Agent Wallet CLI resolution must require the reviewed package and reject PATH, workspace, and npx-cache discovery.",
    };
}

function sourceApiContractSkippedDiagnosticGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "src", "server", "apiContract.ts");
  let content: string;
  try {
    content = readOperatorTextArtifact(path, "Security audit documentation artifact");
  } catch {
    return {
      id: "source-api-contract-skipped-diagnostics",
      status: "fail",
      message: "src/server/apiContract.ts could not be read.",
    };
  }

  const requiredSnippets = [
    "sweepPreviewSkip",
    "metamaskExtensionDustSweepIntent",
    '"diagnosticCode"',
    "skippedDiagnosticCodes",
    "skipped-diagnostic-code-changed",
    "risk_not_executable",
    "no_quote_insufficient_native_gas",
    "no_quote_unavailable",
    "not_profitable",
    "policy_scope",
    "policy_fee_cap",
    "policy_native_reserve_protected",
    "policy_native_gas_top_up",
    "policy_native_gas_top_up_scope",
    "policy_native_gas_top_up_quote_unavailable",
    "policy_native_gas_top_up_funding_reserve",
    "policy_native_gas_top_up_sweep_cap",
    "policy_native_gas_top_up_fee_cap",
    "policy_native_gas_top_up_route_quality",
    "policy_sweep_cap",
    "policy_route_quality",
    "policy_other",
    "execution",
    "unsupported_destination_native",
    "unsupported",
  ];
  const missing = requiredSnippets.filter((snippet) => !content.includes(snippet));

  return missing.length === 0
    ? {
      id: "source-api-contract-skipped-diagnostics",
      status: "pass",
      message: "API contract exposes required bounded skipped diagnostic codes.",
    }
    : {
      id: "source-api-contract-skipped-diagnostics",
      status: "fail",
      message: `API contract skipped diagnostics schema is missing: ${missing.join(", ")}`,
    };
}

function sourcePublicExecutionFinalAmountRawRedactionGate(rootDir: string): SecurityAuditCheck {
  const artifacts = [
    join("src", "output", "executionPresenter.ts"),
    join("src", "server", "apiContract.ts"),
    join("docs", "api-contract.md"),
  ];
  const contents: Array<{ path: string; content: string }> = [];
  try {
    for (const relativePath of artifacts) {
      contents.push({
        path: relativePath.replaceAll("\\", "/"),
        content: readOperatorTextArtifact(
          join(rootDir, relativePath),
          "Security audit public execution artifact",
        ),
      });
    }
  } catch {
    return {
      id: "source-public-execution-final-amount-redaction",
      status: "fail",
      message: "Public execution redaction source files could not be read.",
    };
  }

  const presenter = contents.find((artifact) => artifact.path === "src/output/executionPresenter.ts")?.content ?? "";
  const contract = contents.find((artifact) => artifact.path === "src/server/apiContract.ts")?.content ?? "";
  const docs = contents.find((artifact) => artifact.path === "docs/api-contract.md")?.content ?? "";
  const unsafePublicArtifacts = contents
    .filter((artifact) => {
      if (artifact.path === "src/output/executionPresenter.ts") {
        return /\bfinalDestinationAmountRaw\s*\?:/u.test(artifact.content) ||
          /\bfinalDestinationAmountRaw\s*:/u.test(artifact.content);
      }
      return artifact.content.includes("finalDestinationAmountRaw");
    })
    .map((artifact) => artifact.path);
  const hasObservedFlag =
    presenter.includes("finalDestinationAmountObserved: true") &&
    contract.includes("finalDestinationAmountObserved: { type: \"boolean\" }") &&
    docs.includes("finalDestinationAmountObserved: true") &&
    docs.includes("raw final destination amounts");

  return unsafePublicArtifacts.length === 0 && hasObservedFlag
    ? {
      id: "source-public-execution-final-amount-redaction",
      status: "pass",
      message: "Public execution summaries expose a final-amount observation flag instead of raw final destination amounts.",
    }
    : {
      id: "source-public-execution-final-amount-redaction",
      status: "fail",
      message: unsafePublicArtifacts.length > 0
        ? `Public execution artifacts must not expose finalDestinationAmountRaw: ${unsafePublicArtifacts.join(", ")}`
        : "Public execution artifacts must expose finalDestinationAmountObserved and document raw final amount redaction.",
    };
}

function extractObjectBlocks(content: string, startNeedle: string): string[] {
  const blocks: string[] = [];
  let searchIndex = 0;
  while (searchIndex < content.length) {
    const startIndex = content.indexOf(startNeedle, searchIndex);
    if (startIndex < 0) {
      break;
    }
    const openIndex = content.indexOf("{", startIndex);
    if (openIndex < 0) {
      break;
    }

    let depth = 0;
    for (let index = openIndex; index < content.length; index += 1) {
      const char = content[index];
      if (char === "{") {
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
      }
      if (depth === 0) {
        blocks.push(content.slice(startIndex, index + 1));
        searchIndex = index + 1;
        break;
      }
    }
    if (searchIndex <= startIndex) {
      break;
    }
  }
  return blocks;
}

function sourceContainsCliErrorObjectCoercion(path: string): boolean {
  try {
    const content = readOperatorTextArtifact(path, "Security audit documentation artifact");
    return /\$\{\s*formatCliError\s*\(/.test(content) ||
      /String\s*\(\s*formatCliError\s*\(/.test(content) ||
      /\+\s*formatCliError\s*\(/.test(content);
  } catch {
    return false;
  }
}

function listSourceFiles(dir: string): string[] {
  try {
    return readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry);
      const stat = statSync(path);
      if (stat.isDirectory()) {
        return listSourceFiles(path);
      }
      return path.endsWith(".ts") ? [path] : [];
    });
  } catch {
    return [];
  }
}

function sourceContainsAgentWalletIdInterpolation(path: string): boolean {
  try {
    const content = readOperatorTextArtifact(path, "Security audit documentation artifact");
    return /\$\{\s*(?:quoteId|pollingId|fallbackPollingId)\b/.test(content);
  } catch {
    return false;
  }
}

function docGate(rootDir: string, filename: string, id: string): SecurityAuditCheck {
  const path = join(rootDir, "docs", filename);
  return existsSync(path)
    ? { id, status: "pass", message: `${filename} is present.` }
    : { id, status: "fail", message: `${filename} is missing.` };
}

function docContainsGate(rootDir: string, filename: string, requiredText: string, id: string): SecurityAuditCheck {
  return fileContainsGate(rootDir, join("docs", filename), requiredText, id);
}

function fileContainsGate(
  rootDir: string,
  relativePath: string,
  requiredText: string,
  id: string,
): SecurityAuditCheck {
  const path = join(rootDir, relativePath);
  try {
    const content = readOperatorTextArtifact(path, "Security audit documentation artifact");
    return content.includes(requiredText)
      ? { id, status: "pass", message: `${relativePath} documents ${requiredText}.` }
      : { id, status: "fail", message: `${relativePath} is missing ${requiredText}.` };
  } catch {
    return { id, status: "fail", message: `${relativePath} could not be read.` };
  }
}

function currentTruthDocGate(
  rootDir: string,
  relativePath: string,
  invariant: CurrentTruthDocumentationInvariant,
): SecurityAuditCheck {
  const path = join(rootDir, relativePath);
  try {
    const content = readOperatorTextArtifact(path, "Security audit documentation artifact");
    const missingRequiredPattern = invariant.requiredPatterns.some((pattern) => !pattern.test(content));
    const forbiddenClaimPresent = [
      ...forbiddenCurrentTruthClaims,
      ...(invariant.forbiddenPatterns ?? []),
    ].some((pattern) => pattern.test(content));

    return !missingRequiredPattern && !forbiddenClaimPresent
      ? {
        id: invariant.id,
        status: "pass",
        message: `${relativePath} satisfies ${invariant.description}.`,
      }
      : {
        id: invariant.id,
        status: "fail",
        message: `${relativePath} does not satisfy ${invariant.description}.`,
      };
  } catch {
    return {
      id: invariant.id,
      status: "fail",
      message: `${relativePath} could not be read.`,
    };
  }
}

function fileExcludesGate(
  rootDir: string,
  relativePath: string,
  forbiddenFragments: readonly string[],
  id: string,
): SecurityAuditCheck {
  const path = join(rootDir, relativePath);
  try {
    const content = readOperatorTextArtifact(path, "Security audit documentation artifact");
    const matches = forbiddenFragments.filter((fragment) => content.includes(fragment));
    return matches.length === 0
      ? { id, status: "pass", message: `${relativePath} contains no workspace-specific paths.` }
      : { id, status: "fail", message: `${relativePath} contains workspace-specific paths.` };
  } catch {
    return { id, status: "fail", message: `${relativePath} could not be read.` };
  }
}

function skillPortableSurfaceGate(rootDir: string): SecurityAuditCheck {
  const unsafeFiles: string[] = [];
  const missingFiles: string[] = [];

  for (const relativePath of skillPortableSurfacePaths) {
    try {
      const content = readOperatorTextArtifact(
        join(rootDir, relativePath),
        "Skill portable surface artifact",
      );
      if (forbiddenSkillPortableSurfaceFragments.some((fragment) => content.includes(fragment))) {
        unsafeFiles.push(relativePath);
      }
    } catch {
      missingFiles.push(relativePath);
    }
  }

  if (missingFiles.length > 0) {
    return {
      id: "skill-portable-surface",
      status: "fail",
      message: "Installable Skill portable surface files are missing.",
    };
  }

  return unsafeFiles.length === 0
    ? {
      id: "skill-portable-surface",
      status: "pass",
      message: "Installable Skill docs, launcher, permissions, and manifest contain no workspace-specific paths or operator-only shell commands.",
    }
    : {
      id: "skill-portable-surface",
      status: "fail",
      message: "Installable Skill portable surface contains workspace-specific paths or operator-only shell commands.",
    };
}

function skillPublicOutputProhibitionsGate(rootDir: string): SecurityAuditCheck {
  const path = join(rootDir, "skills", "sweep-dust", "permissions.json");
  let parsed: unknown;
  try {
    parsed = readOperatorJsonArtifact(path, "Skill permissions manifest");
  } catch {
    return {
      id: "skill-public-output-prohibitions",
      status: "fail",
      message: "Installable Skill permissions manifest could not be read.",
    };
  }

  const prohibitions = typeof parsed === "object" && parsed !== null
    ? (parsed as { publicOutputProhibitions?: unknown }).publicOutputProhibitions
    : undefined;
  const valid = Array.isArray(prohibitions) &&
    prohibitions.length === reviewedSkillPublicOutputProhibitions.length &&
    reviewedSkillPublicOutputProhibitions.every((entry, index) => prohibitions[index] === entry);

  return valid
    ? {
      id: "skill-public-output-prohibitions",
      status: "pass",
      message: "Installable Skill permissions prohibit ordinary public output of internal wallet, quote, Preview, environment, and raw execution data.",
    }
    : {
      id: "skill-public-output-prohibitions",
      status: "fail",
      message: "Installable Skill permissions must preserve the exact reviewed public-output prohibition list.",
    };
}

function tokenRegistryChangelogCoverageGate(rootDir: string): SecurityAuditCheck {
  const registryPath = join(rootDir, "config", "token-registry.json");
  const governancePath = join(rootDir, "docs", "token-registry-governance.md");
  let registryEntries: Array<{ chainId: number; symbol: string; token: string }>;
  let governanceText: string;
  try {
    registryEntries = parseRegistryChangelogEntries(readOperatorTextArtifact(
      registryPath,
      "Token registry changelog",
    ));
    governanceText = readOperatorTextArtifact(governancePath, "Token registry governance document").toLowerCase();
  } catch {
    return {
      id: "doc-token-registry-changelog-covers-shipped-entries",
      status: "fail",
      message: "Token registry changelog coverage could not be checked.",
    };
  }

  const missing = registryEntries.filter((entry) => {
    const token = entry.token.toLowerCase();
    const symbol = entry.symbol.toLowerCase();
    return !governanceText.includes(token) ||
      !governanceText.includes(symbol) ||
      !governanceText.includes(`chain ${entry.chainId}`) && !governanceText.includes(`chainid ${entry.chainId}`);
  });

  return missing.length === 0
    ? {
      id: "doc-token-registry-changelog-covers-shipped-entries",
      status: "pass",
      message: "Token registry governance changelog covers every shipped registry entry by chain, symbol, and address.",
    }
    : {
      id: "doc-token-registry-changelog-covers-shipped-entries",
      status: "fail",
      message: `Token registry governance changelog is missing shipped entries: ${missing.map((entry) => `${entry.chainId}:${entry.symbol}`).join(", ")}`,
    };
}

function parseRegistryChangelogEntries(raw: string): Array<{ chainId: number; symbol: string; token: string }> {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("registry must be an array");
  }
  return parsed.map((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry["chainId"] !== "number" ||
      !Number.isSafeInteger(entry["chainId"]) ||
      typeof entry["symbol"] !== "string" ||
      entry["symbol"].trim().length === 0 ||
      typeof entry["token"] !== "string" ||
      !/^0x[0-9a-fA-F]{40}$/.test(entry["token"])
    ) {
      throw new Error("registry entry cannot be checked");
    }
    return {
      chainId: entry["chainId"],
      symbol: entry["symbol"],
      token: entry["token"],
    };
  });
}

function parseEnvExampleAssignments(content: string): Array<[string, string]> {
  return content
    .split(/\r?\n/)
    .map((line): [string, string] | undefined => {
      const trimmed = line.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#")) {
        return undefined;
      }
      const separatorIndex = trimmed.indexOf("=");
      if (separatorIndex === -1) {
        return undefined;
      }
      return [
        trimmed.slice(0, separatorIndex).trim(),
        trimmed.slice(separatorIndex + 1).trim(),
      ];
    })
    .filter((entry): entry is [string, string] => entry !== undefined);
}

function isUnsafeEnvExampleValue(key: string, value: string): boolean {
  if (value.length === 0) {
    return false;
  }

  const normalizedKey = key.toUpperCase();
  if (normalizedKey === "SWEEP_DUST_LIVE_EXECUTE_CONSENT") {
    return value === "EXECUTE_REAL_SWAPS";
  }
  if (normalizedKey.endsWith("_API_KEY")) {
    return true;
  }
  if (normalizedKey.includes("PRIVATE_KEY")) {
    return true;
  }
  if (normalizedKey.includes("SECRET")) {
    return true;
  }
  if (normalizedKey.includes("ENCRYPTION_KEY")) {
    return true;
  }
  return false;
}

function isPublicReleaseTextPath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").toLowerCase();
  return normalized === "readme.md" || normalized === ".env.example" || normalized.startsWith("docs/");
}

function releaseTextContainsCredentialMaterial(path: string): boolean {
  try {
    const content = readOperatorTextArtifact(path, "Security audit release artifact");
    return credentialMaterialPatterns.some((pattern) => pattern.test(content));
  } catch {
    return false;
  }
}

function readPackageScripts(packageJsonPath: string): Record<string, string> {
  try {
    const parsed = readOperatorJsonArtifact(packageJsonPath, "Security audit package metadata");
    if (isRecord(parsed) && isRecord(parsed["scripts"])) {
      return Object.fromEntries(
        Object.entries(parsed["scripts"]).filter((entry): entry is [string, string] =>
          typeof entry[1] === "string"
        ),
      );
    }
  } catch {
    return {};
  }
  return {};
}

const credentialMaterialPatterns = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  /\bwhsec_[A-Za-z0-9]{16,}\b/,
  /\bpreview_[A-Za-z0-9_-]{32,}\b/,
  /\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/,
  /\b(?:mnemonic|seed phrase)\s*[:=]\s*[a-z]+(?:\s+[a-z]+){2,}/i,
] as const;

function isForbiddenReleasePath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").toLowerCase();
  return normalized === ".env" ||
    isPrivateKeyReleasePath(normalized) ||
    forbiddenPathFragments.some((fragment) => normalized.includes(fragment));
}

function isPrivateKeyReleasePath(normalizedPath: string): boolean {
  const name = basename(normalizedPath);
  return /(?:^|[-_.])(?:private|secret)(?:[-_.]|$)/i.test(name) &&
    /\.(?:key|pem|p8|p12)$/i.test(name);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
