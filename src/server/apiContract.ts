import { SUPPORTED_CHAIN_IDS } from "../config/supportedChains.js";
import { REVIEWED_AGENT_WALLET_CLI_VERSION } from "../config/agentWalletCliContract.js";
import { maxPreviewNaturalIntentLength } from "../intent/naturalPreviewIntent.js";
import { SWEEP_HTTP_USD_SAFETY_CEILINGS } from "./sweepHttpLimits.js";
import { SWEEP_DUST_VERSION } from "../config/productVersion.js";
import { skippedDiagnosticCodes } from "../domain/skippedDiagnostics.js";
import { publicExecutionFailureCategories } from "../jobs/publicExecutionFailureCategory.js";
import { publicAssetOutcomeReasonCodes } from "../output/publicAssetOutcomeReasonCode.js";

const chainAliasPattern = "(?:[A-Za-z0-9]+(?:[\\s_-]*[A-Za-z0-9]+)*)";
const sourceChainSelectionTokenPattern = `(?:[Aa][Ll][Ll]|!?(?:\\d+|${chainAliasPattern}))`;
const sourceChainSelectionPattern = `^${sourceChainSelectionTokenPattern}$`;
const sourceChainSelectionListPattern = `^${sourceChainSelectionTokenPattern}(?:\\s*,\\s*${sourceChainSelectionTokenPattern})*$`;
const destinationChainPattern = `^(?:\\d+|${chainAliasPattern})$`;

export const apiContract = {
  name: "Sweep Dust Agent Wallet API",
  version: SWEEP_DUST_VERSION,
  description:
    "Local API for previewing and submitting MetaMask Agent Wallet dust sweep jobs.",
  supportedProductionChainIds: [...SUPPORTED_CHAIN_IDS],
  endpoints: {
    health: {
      method: "GET",
      path: "/health",
      responseSchema: "healthResponse",
    },
    registry: {
      method: "GET",
      path: "/registry",
      responseSchema: "registryResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
    },
    agentWalletStatus: {
      method: "GET",
      path: "/agent-wallet/status",
      responseSchema: "agentWalletStatusResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      description:
        "Bounded read-only MetaMask Agent Wallet readiness check. The status read is capped by SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS, default 15000ms, and returns a safe blocked response instead of leaking raw CLI output.",
    },
    quoteProvidersStatus: {
      method: "GET",
      path: "/quote-providers/status",
      responseSchema: "quoteProvidersStatusResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      description:
        "Returns the safe MetaMask Agent Wallet provider readiness summary without returning credentials.",
    },
    metrics: {
      method: "GET",
      path: "/metrics",
      responseSchema: "metricsResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      description:
        "Returns safe aggregate operational metrics without wallet addresses, job ids, quote ids, polling ids, transaction hashes, raw errors, or API keys.",
    },
    operationsSnapshot: {
      method: "GET",
      path: "/ops/snapshot",
      responseSchema: "operationsSnapshotResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      description:
        "Returns a one-screen safe operations snapshot with aggregate metrics and active-job booleans/counts only. It does not return wallet addresses, job ids, idempotency keys, quote ids, polling ids, transaction hashes, raw errors, or API keys.",
    },
    doctor: {
      method: "GET",
      path: "/doctor",
      responseSchema: "doctorResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      description:
        "Returns a redacted local setup checklist for Agent Wallet CLI path, MM_HOME, token registry, storage, and preview-intent secret configuration. It does not scan, quote, submit swaps, watch requests, or execute transactions.",
    },
    previewSweep: {
      method: "POST",
      path: "/sweeps/preview",
      requestSchema: "previewSweepRequest",
      responseSchema: "previewSweepResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
    },
    skillSweepDustPreview: {
      method: "POST",
      path: "/skills/sweep-dust/preview",
      requestSchema: "previewSweepRequest",
      responseSchema: "skillSweepDustPreviewResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      description:
        "Agent Wallet Skill-friendly preview response. It reuses the normal sweep preview pipeline and returns a compact summary plus an exact consent object; it does not execute swaps or expose quote ids/raw payloads.",
    },
    skillSweepDustPreviewJobCreate: {
      method: "POST",
      path: "/skills/sweep-dust/preview-jobs",
      requestSchema: "previewSweepRequest",
      responseSchema: "previewJobAcceptedResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      description: "Starts a bounded read-only Preview job and returns a polling id plus sanitized progress.",
    },
    skillSweepDustPreviewJobGet: {
      method: "GET",
      path: "/skills/sweep-dust/preview-jobs/{previewJobId}",
      responseSchema: "previewJobPollResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      description: "Returns bounded Preview progress, a sanitized failure, or the completed public Skill Preview.",
    },
    skillSweepDustPreviewJobCancel: {
      method: "POST",
      path: "/skills/sweep-dust/preview-jobs/{previewJobId}/cancel",
      responseSchema: "previewJobAcceptedResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      description: "Cancels a running read-only Preview job. Cancellation never executes wallet actions.",
    },
    skillSweepDustExecute: {
      method: "POST",
      path: "/skills/sweep-dust/execute",
      requestSchema: "skillSweepDustExecuteRequest",
      responseSchema: "skillSweepDustExecuteResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      requiresPreviewIntent: true,
      requiresSingleUsePreviewIntent: true,
      requiresConsentObject: true,
      rejectsWhenActiveJobExists: true,
      description:
        "Agent Wallet Skill-friendly execute submission. It validates the exact consent object against the submitted settings, active registry hash, and reviewed preview hash, then submits the existing background job runner. It does not introduce a second execution path.",
    },
    preflightSweep: {
      method: "POST",
      path: "/sweeps/preflight",
      requestSchema: "preflightSweepRequest",
      responseSchema: "sweepPreflightResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      description:
        "Fast local safety checklist for real sweep readiness. It does not scan, quote, create a job, or execute swaps. Agent Wallet CLI failures and timeouts return 200 ready:false with the agent-wallet check blocked.",
    },
    executeSweep: {
      method: "POST",
      path: "/sweeps/execute",
      requestSchema: "executeSweepRequest",
      responseSchema: "executeSweepResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      requiresConsent: "EXECUTE_REAL_SWAPS",
      requiresPreviewIntent: true,
      requiresSingleUsePreviewIntent: true,
      rejectsWhenActiveJobExists: true,
    },
    submitJob: {
      method: "POST",
      path: "/jobs",
      requestSchema: "submitJobRequest",
      responseSchema: "jobResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      requiresConsent: "EXECUTE_REAL_SWAPS",
      requiresIdempotencyKey: true,
      requiresPreviewIntent: true,
      requiresSingleUsePreviewIntent: true,
      rejectsWhenActiveJobExists: true,
    },
    listJobs: {
      method: "GET",
      path: "/jobs",
      responseSchema: "jobListResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
    },
    getActiveJob: {
      method: "GET",
      path: "/jobs/active",
      responseSchema: "jobDiagnosticsResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
    },
    getJob: {
      method: "GET",
      path: "/jobs/{sweepId}",
      responseSchema: "jobResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      pathParamsSchema: "safeSweepId",
    },
    getJobDiagnostics: {
      method: "GET",
      path: "/jobs/{sweepId}/diagnostics",
      responseSchema: "jobDiagnosticsResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      pathParamsSchema: "safeSweepId",
    },
    recoverJob: {
      method: "POST",
      path: "/jobs/{sweepId}/recover",
      responseSchema: "jobRecoveryResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      pathParamsSchema: "safeSweepId",
      description:
        "Safely resumes local observation of a timed-out MetaMask Agent Wallet request using persisted polling ids. It never executes a new quote.",
    },
    cancelStaleJob: {
      method: "POST",
      path: "/jobs/{sweepId}/cancel-stale",
      requestSchema: "staleJobCancelRequest",
      responseSchema: "staleJobCancelResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      pathParamsSchema: "safeSweepId",
      description:
        "Cancels only local stale queued/running jobs with no persisted polling ids, after audit inspection. It does not cancel external wallet requests.",
    },
    getAudit: {
      method: "GET",
      path: "/sweeps/{sweepId}/audit",
      responseSchema: "auditResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      pathParamsSchema: "safeSweepId",
    },
  },
  schemas: {
    safeSweepId: {
      type: "string",
      pattern: "^[A-Za-z0-9._-]{1,96}$",
      maxLength: 96,
    },
    httpErrorResponse: {
      type: "object",
      required: ["ok", "error", "code"],
      properties: {
        ok: { const: false },
        error: { type: "string", minLength: 1, maxLength: 512 },
        code: { type: "string", minLength: 1, maxLength: 96 },
      },
      description:
        "Sanitized HTTP error envelope. Additional bounded diagnostic fields are route-specific and never contain raw provider output or secrets.",
    },
    sweepSettings: {
      type: "object",
      required: [
        "sweepMode",
        "sourceChainIds",
      ],
      allOf: [
        {
          if: {
            required: ["sweepMode"],
            properties: { sweepMode: { const: "single-destination" } },
          },
          then: {
            required: ["destinationChainId", "destinationToken", "destinationSymbol"],
          },
        },
        {
          if: {
            required: ["sweepMode"],
            properties: { sweepMode: { const: "per-chain-native" } },
          },
          then: {
            not: {
              anyOf: [
                { required: ["destinationChainId"] },
                { required: ["destinationToken"] },
                { required: ["destinationSymbol"] },
              ],
            },
          },
        },
      ],
      properties: {
        sweepMode: {
          enum: ["single-destination", "per-chain-native"],
          description:
            "Sweep intent mode. single-destination collects output into one explicit destination chain. per-chain-native keeps assets on their source chains and swaps ERC-20 dust into each chain native token.",
        },
        sourceChainIds: {
          oneOf: [
            {
              type: "array",
              items: {
                oneOf: [
                  { type: "integer", enum: SUPPORTED_CHAIN_IDS },
                  { type: "string", pattern: sourceChainSelectionPattern },
                ],
              },
              minItems: 1,
            },
            { type: "string", pattern: sourceChainSelectionListPattern },
          ],
          description:
            "Execution-safe supported source EVM chain ids selected by the user. This scope is required; use explicit all or all,!42161 only when the user requests every supported network. Unsupported or not-yet-safe chains remain rejected.",
        },
        nativeGasFundingChainIds: {
          oneOf: [
            {
              type: "array",
              items: {
                oneOf: [
                  { type: "integer", enum: SUPPORTED_CHAIN_IDS },
                  { type: "string", pattern: sourceChainSelectionPattern },
                ],
              },
            },
            { type: "string", pattern: sourceChainSelectionListPattern },
          ],
          description:
            "Optional execution-safe supported chains that may fund native gas top-ups without being scanned as dust source chains. Destination and selected source chains are always included in the effective funding policy.",
        },
        destinationChainId: {
          oneOf: [
            { type: "integer", enum: SUPPORTED_CHAIN_IDS },
            { type: "string", pattern: destinationChainPattern },
          ],
          description:
            "Execution-safe supported final chain where the user wants to collect output. Required only when sweepMode is single-destination; forbidden when sweepMode is per-chain-native.",
        },
        destinationToken: {
          const: "native",
          description:
            "Final output token. Required only when sweepMode is single-destination; forbidden when sweepMode is per-chain-native. The Agent Wallet MVP supports native destination tokens only.",
        },
        destinationSymbol: {
          type: "string",
          minLength: 1,
          description:
            "Native output symbol. Required only when sweepMode is single-destination and must match the destination chain native token. Forbidden when sweepMode is per-chain-native.",
        },
        minDustUsdPerToken: decimalString(
          "Minimum USD value per token to quote as dust.",
          SWEEP_HTTP_USD_SAFETY_CEILINGS.minDustUsdPerToken,
        ),
        maxDustUsdPerToken: decimalString(
          "Maximum USD value per token to treat as dust.",
          SWEEP_HTTP_USD_SAFETY_CEILINGS.maxDustUsdPerToken,
        ),
        minNetProfitUsd: decimalString("Minimum net USD value required after estimated fees."),
        maxTotalSweepUsd: decimalString(
          "Deprecated compatibility input. Ignored by new HTTP/UI/Skill clients; selected Preview value is reported through preview totals instead of a user-entered aggregate cap.",
          SWEEP_HTTP_USD_SAFETY_CEILINGS.maxTotalSweepUsd,
        ),
        maxGasAndFeesUsd: decimalString(
          "Backward-compatible alias for maxFeePerOperationUsd.",
          SWEEP_HTTP_USD_SAFETY_CEILINGS.maxGasAndFeesUsd,
        ),
        maxFeePerOperationUsd: decimalString(
          "Maximum fee budget for one executable swap, bridge, native bridge, or gas top-up operation.",
          SWEEP_HTTP_USD_SAFETY_CEILINGS.maxGasAndFeesUsd,
        ),
        allowUneconomicSwaps: {
          type: "boolean",
          description:
            "Advanced explicit cleanup mode. When true, fee-greater-than-value routes can be selected only if quote, simulation, slippage, fee cap, and consent checks still pass.",
        },
        nativeGasReserveUsd: decimalString(
          "Optional native gas reserve target per source chain. Underfunded source chains get a native gas top-up route before dust execution.",
          SWEEP_HTTP_USD_SAFETY_CEILINGS.nativeGasReserveUsd,
        ),
        nativeMinBridgeUsd: decimalString(
          "Optional minimum fee-adjusted native surplus USD required before adding a native_bridge collection step.",
          SWEEP_HTTP_USD_SAFETY_CEILINGS.nativeMinBridgeUsd,
        ),
        destinationNativeTargetUsd: decimalString(
          "Optional destination-chain native balance target. Native surplus collection is skipped when the destination balance already meets this USD target.",
          SWEEP_HTTP_USD_SAFETY_CEILINGS.destinationNativeTargetUsd,
        ),
        nativeSweepPercent: percentString(
          "Optional percent from 0 to 100 of fee-adjusted source-chain native surplus to collect. Defaults to 100.",
          "^(?:100(?:\\.0+)?|\\d{1,2}(?:\\.\\d+)?)$",
        ),
        slippagePercent: percentString(
        "Applied swap and bridge maximum slippage percent from 0 to 10. Defaults to 0.5 in the ordinary flow and is bound into preview intent before execution. Advanced callers may explicitly provide a different reviewed first-attempt value.",
          "^(?:10(?:\\.0+)?|\\d(?:\\.\\d+)?)$",
        ),
        maxSlippagePercent: percentString(
          "Optional maximum slippage percent from 0 to 10 used for the bounded Agent Wallet quote retry ladder. Defaults to slippagePercent and is bound into preview intent before execution.",
          "^(?:10(?:\\.0+)?|\\d(?:\\.\\d+)?)$",
        ),
        quoteStrategy: {
          type: "string",
          pattern: "^(?:provider-default|(?:cost|speed|impact|output)(?:,(?:cost|speed|impact|output)){0,3})$",
          description:
            "Optional ordered Agent Wallet v6 quote ranking criteria. Hidden from the basic flow and bound into Preview and consent.",
        },
        riskMode: {
          enum: ["safe-only", "include-unknown"],
          description:
            "Optional Preview risk admission mode. Unknown tokens remain fail-closed until the required metadata, safety, sellability, liquidity, balance, and quote evidence is available.",
        },
        includeTokens: tokenFilterList(
          "Optional chain-qualified token allow filter. If present, only these tokens can appear in the sweep candidate set. This does not make uncurated tokens executable.",
        ),
        ignoreTokens: tokenFilterList(
          "Optional chain-qualified token deny filter. Matching tokens are removed before policy, quote, or execution planning.",
        ),
      },
    },
    previewSweepRequest: {
      description:
        "Preview accepts either an ordinary one-phrase natural intent or explicit sweep settings. In both cases the server normalizes and retains concrete reviewed settings before any execute route can run.",
      oneOf: [
        {
          type: "object",
          required: ["intent"],
          description:
            "Ordinary one-phrase Preview input. Destination is inferred only when the phrase names one; ambiguous native-only requests are rejected before scan or quote.",
        },
        {
          allOf: [
            { $ref: "#/schemas/sweepSettings" },
            { not: { required: ["intent"] } },
          ],
          description:
            "Explicit operator Preview input for clients that already collect sweep mode, source chains, destination scope, and caps.",
        },
      ],
      unevaluatedProperties: false,
      optionalProperties: {
        intent: {
          type: "string",
          minLength: 1,
          maxLength: maxPreviewNaturalIntentLength,
          description:
            "Preview-only natural sweep intent for the ordinary one-phrase flow. The server normalizes it into explicit sweepMode, source chain, destination, fee, dust, and slippage settings before creating a reviewed Preview intent. It is never accepted by execute routes.",
        },
        includeRaw: { type: "boolean", default: false },
        externalTokenEvidenceConsent: {
          type: "boolean",
          default: false,
          description:
            "Explicit Preview-only consent to disclose only the chain id and candidate token address to the built-in read-only security, liquidity, and metadata providers. False keeps Preview in safe-only mode with no external token-address lookup. The consent is scoped to this request and never authorizes execution.",
        },
        autoNativeGasReserveUsd: {
          type: "boolean",
          default: false,
          description:
            "Preview-only request to derive a concrete per-chain native reserve from the maximum operation count and fee cap. The concrete value is returned in settings and must be reused unchanged for preflight and execute.",
        },
        previewTokenSelectionContextId: {
          type: "string",
          pattern: "^selection-[A-Za-z0-9-]{16,96}$",
          description: "Opaque local Preview selection context. It is valid only for a follow-up Preview with unchanged settings and registry.",
        },
        selectedPreviewTokenIds: {
          type: "array",
          minItems: 1,
          maxItems: 512,
          items: { type: "string", pattern: "^selection-token-[A-Za-z0-9-]{16,96}$" },
          description: "Opaque token row ids selected from the preceding local Preview. They cannot add new tokens.",
        },
      },
    },
    preflightSweepRequest: {
      allOf: [{ $ref: "#/schemas/sweepSettings" }],
      unevaluatedProperties: false,
      optionalProperties: {
        previewIntentToken: {
          type: "string",
          minLength: 16,
          maxLength: 4096,
          description:
            "Optional signed preview token to validate before submitting a real job.",
        },
      },
    },
    skillSweepDustExecuteRequest: {
      allOf: [{ $ref: "#/schemas/sweepSettings" }],
      unevaluatedProperties: false,
      required: ["idempotencyKey", "previewIntentToken", "consent"],
      properties: {
        idempotencyKey: {
          type: "string",
          pattern: "^[A-Za-z0-9._:-]{8,128}$",
          description:
            "Stable key generated once per Skill-confirmed attempt and reused for retries.",
        },
        previewIntentToken: {
          type: "string",
          minLength: 16,
          maxLength: 4096,
          description:
            "Signed token returned by POST /skills/sweep-dust/preview or POST /sweeps/preview. It binds this execute request to server-retained reviewed settings and can create only one background job.",
        },
        waitForMfa: { type: "boolean", default: false },
        includeRaw: { type: "boolean", default: false },
        consent: { $ref: "#/schemas/skillSweepDustConsent" },
      },
    },
    submitJobRequest: {
      allOf: [{ $ref: "#/schemas/sweepSettings" }],
      unevaluatedProperties: false,
      required: ["idempotencyKey", "previewIntentToken", "consent"],
      properties: {
        idempotencyKey: {
          type: "string",
          pattern: "^[A-Za-z0-9._:-]{8,128}$",
          description:
            "Stable key generated once per user-confirmed attempt and reused for retries.",
        },
        previewIntentToken: {
          type: "string",
          minLength: 16,
          maxLength: 4096,
          description:
            "Signed token returned by POST /sweeps/preview. It binds this execute request to server-retained reviewed settings and can create only one new background job. Route, fee, slippage, reserve, and token-selection settings do not need to be repeated while the retained Preview is available.",
        },
        waitForMfa: { type: "boolean", default: false },
        includeRaw: { type: "boolean", default: false },
        consent: {
          const: "EXECUTE_REAL_SWAPS",
          description: "Explicit execute consent required for real swap jobs.",
        },
      },
    },
    executeSweepRequest: {
      allOf: [{ $ref: "#/schemas/sweepSettings" }],
      unevaluatedProperties: false,
      required: ["previewIntentToken", "consent"],
      properties: {
        previewIntentToken: {
          type: "string",
          minLength: 16,
          maxLength: 4096,
          description:
            "Signed token returned by POST /sweeps/preview. It binds this execute request to server-retained reviewed settings and can create only one real execution. Route, fee, slippage, reserve, and token-selection settings do not need to be repeated while the retained Preview is available.",
        },
        waitForMfa: { type: "boolean", default: false },
        includeRaw: { type: "boolean", default: false },
        consent: {
          const: "EXECUTE_REAL_SWAPS",
          description: "Explicit execute consent required for real swap execution.",
        },
      },
    },
    job: {
      type: "object",
      additionalProperties: false,
      required: [
        "sweepId",
        "mode",
        "status",
        "completionEvidence",
        "independentFinalityVerified",
        "quoteIdCount",
        "pollingIdCount",
        "transactionHashCount",
        "errorCount",
        "hasQuoteIds",
        "hasPollingIds",
        "hasTransactionHashes",
        "chainExecutionTotalCount",
        "chainExecutionCompletedCount",
        "chainExecutionFailedCount",
        "chainExecutionRemainingCount",
        "createdAtUnixSeconds",
        "updatedAtUnixSeconds",
      ],
      properties: {
        sweepId: { type: "string" },
        mode: { enum: ["dry-run", "live-scan", "quote", "execute"] },
        status: {
          enum: ["queued", "running", "awaiting_mfa", "completed", "failed", "cancelled"],
        },
        completionEvidence: {
          enum: ["none", "agent_wallet_terminal", "transaction_hash_observed", "user_operation_hash_observed"],
          description: "Strongest safe execution evidence observed without exposing transaction identifiers.",
        },
        independentFinalityVerified: {
          const: false,
          description: "The current MVP trusts Agent Wallet terminal status and does not independently verify RPC confirmations or reorg finality.",
        },
        quoteIdCount: { type: "integer", minimum: 0 },
        pollingIdCount: { type: "integer", minimum: 0 },
        transactionHashCount: {
          type: "integer",
          minimum: 0,
          description: "Count of on-chain transaction hashes parsed from MetaMask Agent Wallet swap status.",
        },
        errorCount: { type: "integer", minimum: 0 },
        executionFailureCategory: {
          enum: [...publicExecutionFailureCategories],
          description:
            "Optional bounded failure category. Raw execution errors, quote ids, polling ids, calldata, and provider diagnostics are not exposed.",
        },
        outcomeSummary: { "$ref": "#/schemas/publicSweepExecutionOutcomeSummary" },
        hasQuoteIds: { type: "boolean" },
        hasPollingIds: { type: "boolean" },
        hasTransactionHashes: { type: "boolean" },
        chainExecutionTotalCount: {
          type: "integer",
          minimum: 0,
          description: "Total source-chain execution steps tracked for the bounded chain-by-chain job.",
        },
        chainExecutionCompletedCount: {
          type: "integer",
          minimum: 0,
          description: "Source-chain execution steps confirmed completed. Pending, broadcasting, and awaiting MFA are not counted as completed.",
        },
        chainExecutionFailedCount: {
          type: "integer",
          minimum: 0,
          description: "Source-chain execution steps that failed without exposing raw errors, ids, calldata, or wallet output.",
        },
        chainExecutionRemainingCount: {
          type: "integer",
          minimum: 0,
          description: "Source-chain execution steps not yet completed or failed. Pending is not success.",
        },
        createdAtUnixSeconds: { type: "integer" },
        updatedAtUnixSeconds: { type: "integer" },
      },
    },
    jobResponse: {
      type: "object",
      required: ["job"],
      properties: {
        job: { $ref: "#/schemas/job" },
      },
    },
    safeJobSummary: {
      type: "object",
      required: ["sweepId", "status", "updatedAtUnixSeconds"],
      additionalProperties: false,
      description:
        "Minimal job summary returned in conflict/replay errors. It intentionally excludes idempotency keys, preview intent hashes, registry hashes, quote ids, polling ids, transaction hashes, and errors.",
      properties: {
        sweepId: { type: "string" },
        status: {
          enum: ["queued", "running", "awaiting_mfa", "completed", "failed", "cancelled"],
        },
        updatedAtUnixSeconds: { type: "integer" },
      },
    },
    jobListResponse: {
      type: "object",
      required: ["jobs"],
      properties: {
        jobs: { type: "array", maxItems: 100, items: { $ref: "#/schemas/job" } },
        limit: { type: "integer", const: 100 },
        truncated: { type: "boolean" },
      },
    },
    jobDiagnostics: {
      type: "object",
      additionalProperties: false,
      required: [
        "sweepId",
        "status",
        "isActive",
        "isTerminal",
        "ageSeconds",
        "secondsSinceUpdate",
        "needsAttention",
        "recoveryAction",
        "recoveryHint",
        "beforeSubmitCheckpointCount",
        "submittedCheckpointCount",
        "legacyCheckpointCount",
        "hasAmbiguousSubmissionCheckpoint",
        "quoteIdCount",
        "pollingIdCount",
        "errorCount",
        "hasQuoteIds",
        "hasPollingIds",
      ],
      properties: {
        sweepId: { type: "string" },
        status: {
          enum: ["queued", "running", "awaiting_mfa", "completed", "failed", "cancelled"],
        },
        isActive: { type: "boolean" },
        isTerminal: { type: "boolean" },
        ageSeconds: { type: "integer", minimum: 0 },
        secondsSinceUpdate: { type: "integer", minimum: 0 },
        needsAttention: { type: "boolean" },
        recoveryAction: { enum: ["none", "wait", "approve_mfa", "inspect_audit"] },
        recoveryHint: { type: "string" },
        taskActiveHere: {
          type: "boolean",
          description:
            "True only when the current backend process still owns an in-memory worker for this active job.",
        },
        beforeSubmitCheckpointCount: { type: "integer", minimum: 0 },
        submittedCheckpointCount: { type: "integer", minimum: 0 },
        legacyCheckpointCount: { type: "integer", minimum: 0 },
        hasAmbiguousSubmissionCheckpoint: { type: "boolean" },
        quoteIdCount: { type: "integer", minimum: 0 },
        pollingIdCount: { type: "integer", minimum: 0 },
        errorCount: { type: "integer", minimum: 0 },
        hasQuoteIds: { type: "boolean" },
        hasPollingIds: { type: "boolean" },
      },
    },
    jobDiagnosticsResponse: {
      type: "object",
      required: ["job", "diagnostics"],
      properties: {
        job: { oneOf: [{ $ref: "#/schemas/job" }, { type: "null" }] },
        diagnostics: { oneOf: [{ $ref: "#/schemas/jobDiagnostics" }, { type: "null" }] },
      },
    },
    jobRecoveryResponse: {
      type: "object",
      required: ["job", "diagnostics", "scheduled"],
      properties: {
        job: { $ref: "#/schemas/job" },
        diagnostics: { $ref: "#/schemas/jobDiagnostics" },
        scheduled: {
          type: "boolean",
          description: "True when recovery work was queued in the background.",
        },
      },
    },
    staleJobCancelRequest: {
      type: "object",
      optionalProperties: {
        reason: {
          type: "string",
          maxLength: 256,
        },
      },
    },
    staleJobCancelResponse: {
      type: "object",
      required: ["job", "diagnostics", "cancelled"],
      properties: {
        job: { $ref: "#/schemas/job" },
        diagnostics: { $ref: "#/schemas/jobDiagnostics" },
        cancelled: { const: true },
      },
    },
    healthResponse: {
      type: "object",
      required: ["ok"],
      properties: { ok: { type: "boolean" } },
    },
    registryResponse: {
      type: "object",
      required: ["metadata", "riskSummary", "tokens"],
      properties: {
        metadata: {
          type: "object",
          additionalProperties: false,
          required: ["source", "sha256", "tokenCount", "signature"],
          properties: {
            source: {
              enum: ["configured-file", "in-memory"],
              description: "Safe registry source class; local filesystem paths are not returned.",
            },
            sha256: {
              type: "string",
              pattern: "^[a-f0-9]{64}$",
              description: "SHA-256 of the loaded raw registry JSON when read from disk.",
            },
            tokenCount: {
              type: "integer",
              minimum: 0,
              description: "Number of parsed and validated safe token entries.",
            },
            signature: {
              type: "object",
              additionalProperties: false,
              required: ["verified"],
              properties: {
                verified: { type: "boolean" },
                alg: { enum: ["ed25519"] },
                publicKeyFingerprint: {
                  type: "string",
                  pattern: "^[a-f0-9]{64}$",
                  description: "SHA-256 fingerprint of the configured registry public key.",
                },
                registrySha256: {
                  type: "string",
                  pattern: "^[a-f0-9]{64}$",
                  description: "SHA-256 declared by the detached signature artifact.",
                },
                registryByteLength: {
                  type: "integer",
                  minimum: 0,
                  description: "Registry byte length declared by the detached signature artifact.",
                },
                signedAtUnixSeconds: {
                  type: "integer",
                  minimum: 1,
                  description: "Signature creation time declared by the detached signature artifact.",
                },
              },
            },
          },
        },
        riskSummary: {
          type: "object",
          required: ["safe", "unknown", "suspicious", "spam", "unsellable", "executableByDefault", "blockedByDefault"],
          additionalProperties: false,
          description:
            "Aggregate counts for curated token risk metadata. executableByDefault is the count of registry entries eligible for default execution.",
          properties: {
            safe: { type: "integer", minimum: 0 },
            unknown: { type: "integer", minimum: 0 },
            suspicious: { type: "integer", minimum: 0 },
            spam: { type: "integer", minimum: 0 },
            unsellable: { type: "integer", minimum: 0 },
            executableByDefault: { type: "integer", minimum: 0 },
            blockedByDefault: { type: "integer", minimum: 0 },
          },
        },
        tokens: {
          type: "array",
          maxItems: 512,
          items: {
            type: "object",
            additionalProperties: false,
            required: [
              "chainId",
              "tokenFingerprint",
              "symbol",
              "decimals",
              "riskLevel",
              "riskReasonCount",
              "executableByDefault",
            ],
            properties: {
              chainId: { type: "integer", minimum: 1 },
              tokenFingerprint: {
                type: "string",
                pattern: "^[a-f0-9]{16}$",
                description: "Non-reversible display identifier; the token address is not returned.",
              },
              symbol: { type: "string" },
              decimals: { type: "integer", minimum: 0, maximum: 36 },
              riskLevel: { enum: ["safe", "unknown", "suspicious", "spam", "unsellable"] },
              riskReasonCount: { type: "integer", minimum: 0 },
              executableByDefault: { type: "boolean" },
              governance: {
                type: "object",
                additionalProperties: false,
                required: ["reviewedAt", "evidenceCount", "reviewerPresent", "rollbackTriggerPresent"],
                properties: {
                  reviewedAt: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
                  evidenceCount: { type: "integer", minimum: 0 },
                  reviewerPresent: { type: "boolean" },
                  rollbackTriggerPresent: { type: "boolean" },
                },
              },
            },
          },
        },
      },
    },
    agentWalletStatusResponse: {
      type: "object",
      required: [
        "walletConnected",
        "authenticated",
        "walletMode",
        "tradingMode",
        "executionBoundary",
        "executionReady",
        "blockers",
        "generatedAtUnixSeconds",
        "durationMs",
      ],
      properties: {
        walletConnected: {
          type: "boolean",
          description:
            "True when the selected Agent Wallet can be read. The public status response never returns its address.",
        },
        authenticated: { type: "boolean" },
        walletMode: { type: "string" },
        tradingMode: { type: "string" },
        activeAddressFingerprint: {
          type: "string",
          description: "Shortened active Agent Wallet address for local BYOK status only; never a full address.",
        },
        mnemonicEncrypted: {
          type: "boolean",
          description: "Whether Agent Wallet reports an encrypted BYOK mnemonic. No mnemonic is returned.",
        },
        runtimeUnlockConfigured: {
          type: "boolean",
          description: "Whether the local encrypted-BYOK runtime unlock is configured. No password is returned.",
        },
        executionBoundary: {
          type: "string",
          enum: ["guard-mode", "existing-wallet-local-bounded"],
          description:
            "Execution boundary currently required by the local app. existing-wallet-local-bounded is a local BYOK fallback, not Guard Mode.",
        },
        executionReady: {
          type: "boolean",
          description:
            "True only when the selected execution boundary is satisfied. Guard Mode remains the production target; existing-wallet-local-bounded requires explicit local BYOK consent.",
        },
        blockers: {
          type: "array",
          items: { type: "string" },
          description:
            "User-visible setup issues that currently block automated execution. Fail-soft status reads use Agent Wallet status is unavailable.",
        },
        generatedAtUnixSeconds: {
          type: "integer",
          minimum: 0,
          description: "Server timestamp for this local Agent Wallet status result.",
        },
        durationMs: {
          type: "integer",
          minimum: 0,
          description: "Approximate local Agent Wallet status read runtime in milliseconds.",
        },
      },
    },
    quoteProvidersStatusResponse: {
      type: "object",
      required: ["providers"],
      properties: {
        providers: {
          type: "array",
          items: { "$ref": "#/schemas/quoteProviderStatus" },
        },
      },
    },
    metricsResponse: {
      type: "object",
      required: ["generatedAtUnixSeconds", "jobs", "quoteProviders", "storage", "operations"],
      additionalProperties: false,
      properties: {
        generatedAtUnixSeconds: { type: "integer", minimum: 0 },
        jobs: {
          type: "object",
          required: ["total", "active", "byStatus", "latestUpdatedAtUnixSeconds"],
          properties: {
            total: { type: "integer", minimum: 0 },
            active: { type: "integer", minimum: 0 },
            byStatus: {
              type: "object",
              additionalProperties: { type: "integer", minimum: 0 },
            },
            latestUpdatedAtUnixSeconds: {
              oneOf: [{ type: "integer", minimum: 0 }, { type: "null" }],
            },
          },
        },
        quoteProviders: {
          type: "object",
          required: ["total", "enabled", "configured", "executableConfigured", "quoteOnlyEnabled"],
          properties: {
            total: { type: "integer", minimum: 0 },
            enabled: { type: "integer", minimum: 0 },
            configured: { type: "integer", minimum: 0 },
            executableConfigured: { type: "boolean" },
            quoteOnlyEnabled: { type: "integer", minimum: 0 },
          },
        },
        storage: {
          type: "object",
          additionalProperties: false,
          required: ["kind", "capacityStatus", "minimumFreeMiB"],
          properties: {
            kind: { enum: ["atomic-state", "jsonl", "sqlite"] },
            capacityStatus: { enum: ["pass", "block", "unavailable"] },
            minimumFreeMiB: { type: "integer", minimum: 1 },
          },
        },
        operations: {
          type: "object",
          additionalProperties: false,
          required: [
            "backupVerificationStatus",
            "backupAgeSeconds",
            "storageIntegrityStatus",
            "auditPressure",
            "queueDepth",
            "leaseLossCount",
            "unknownSubmissionCount",
          ],
          properties: {
            backupVerificationStatus: { enum: ["pass", "stale", "missing", "unavailable"] },
            backupAgeSeconds: { oneOf: [{ type: "integer", minimum: 0 }, { type: "null" }] },
            storageIntegrityStatus: { enum: ["pass", "fail", "unavailable"] },
            auditPressure: { enum: ["low", "medium", "high", "unavailable"] },
            queueDepth: { type: "integer", minimum: 0 },
            leaseLossCount: { oneOf: [{ type: "integer", minimum: 0 }, { type: "null" }] },
            unknownSubmissionCount: { oneOf: [{ type: "integer", minimum: 0 }, { type: "null" }] },
          },
        },
      },
    },
    operationsSnapshotResponse: {
      type: "object",
      required: ["generatedAtUnixSeconds", "activeJob", "metrics"],
      additionalProperties: false,
      properties: {
        generatedAtUnixSeconds: { type: "integer", minimum: 0 },
        activeJob: { "$ref": "#/schemas/operationsActiveJobSnapshot" },
        metrics: { "$ref": "#/schemas/metricsResponse" },
      },
    },
    operationsActiveJobSnapshot: {
      type: "object",
      required: ["present"],
      additionalProperties: false,
      properties: {
        present: { type: "boolean" },
        status: {
          enum: ["queued", "running", "awaiting_mfa", "completed", "failed", "cancelled"],
        },
        ageSeconds: { type: "integer", minimum: 0 },
        secondsSinceUpdate: { type: "integer", minimum: 0 },
        needsAttention: { type: "boolean" },
        recoveryAction: { enum: ["none", "wait", "approve_mfa", "inspect_audit"] },
        hasQuoteIds: { type: "boolean" },
        hasPollingIds: { type: "boolean" },
        errorCount: { type: "integer", minimum: 0 },
      },
    },
    doctorResponse: {
      type: "object",
      required: ["ok", "checks", "live"],
      additionalProperties: false,
      properties: {
        ok: { type: "boolean" },
        checks: {
          type: "array",
          items: { "$ref": "#/schemas/doctorCheck" },
        },
        live: { "$ref": "#/schemas/doctorLiveReadinessSummary" },
      },
    },
    doctorLiveReadinessSummary: {
      type: "object",
      required: ["ready", "status", "nextAction", "missing", "empty", "invalid", "storageBlockerCount"],
      additionalProperties: false,
      properties: {
        ready: { type: "boolean" },
        status: { enum: ["pass", "warn", "block"] },
        nextAction: {
          enum: [
            "ready",
            "fix-invalid-guards",
            "harden-storage",
            "install-reviewed-agent-wallet-cli",
            "refresh-agent-wallet-session",
            "set-live-guards",
          ],
          description:
            "Safe machine-readable operator action. It names only the next setup category and never returns secret values.",
        },
        missing: {
          type: "array",
          items: { type: "string" },
          description: "Missing live-execute guard key names only; values are never returned.",
        },
        empty: {
          type: "array",
          items: { type: "string" },
          description: "Present-but-empty live-execute guard key names only; values are never returned.",
        },
        invalid: {
          type: "array",
          items: { type: "string" },
          description: "Invalid live-execute guard key names only; values are never returned.",
        },
        storageBlockerCount: { type: "integer", minimum: 0 },
        sourceWalletExecutionMode: { type: "string" },
        safeHint: { type: "string" },
      },
    },
    doctorCheck: {
      type: "object",
      required: ["id", "status", "message"],
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        status: { enum: ["pass", "warn", "block"] },
        message: { type: "string" },
        details: {
          type: "object",
          description:
            "Safe setup metadata such as registry hash/count, storage kind, state path, signature fingerprint, and storage hardening states/counts. Secret env values and storage file contents are never returned.",
        },
      },
    },
    quoteProviderStatus: {
      type: "object",
      required: ["provider", "enabled", "configured", "executionMode", "description", "capabilitySummary"],
      properties: {
        provider: {
          const: "metamask-agent-wallet",
        },
        enabled: { type: "boolean" },
        configured: { type: "boolean" },
        executionMode: { enum: ["executable", "quote-only", "unavailable"] },
        baseUrl: { type: "string" },
        apiKeyConfigured: {
          type: "boolean",
          description: "Whether a provider API key is configured; the key value is never returned.",
        },
        integrator: { type: "string" },
        capabilitySummary: {
          type: "object",
          additionalProperties: false,
          required: [
            "reviewedCliMajor",
            "quoteHandlesReady",
            "statusPollingReady",
            "sequentialFallback",
            "experimentalExecutionDisabled",
            "experimentalCapabilitiesAdvertised",
          ],
          description:
            "Short user-facing Agent Wallet capability summary. Experimental execution modes remain disabled unless a separate reviewed adapter is added.",
          properties: {
            reviewedCliMajor: { oneOf: [{ const: 5 }, { type: "null" }] },
            quoteHandlesReady: { type: "boolean" },
            statusPollingReady: { type: "boolean" },
            sequentialFallback: { const: true },
            experimentalExecutionDisabled: { const: true },
            experimentalCapabilitiesAdvertised: { type: "boolean" },
          },
        },
        capabilities: {
          type: "object",
          additionalProperties: false,
          required: [
            "cliMajor",
            "quoteIdExecute",
            "pollingIdWatch",
            "quoteIdStatus",
            "quoteStrategy",
            "allQuotes",
            "transferGasToken",
            "smarterSwapRouting",
            "gaslessSwap",
            "atomicMultiTokenBatch",
            "integratorServiceFee",
          ],
          description:
            "Safe MetaMask Agent Wallet CLI capability probe result. Smarter routing, gasless swap, batch, and service-fee fields are explicit so callers do not infer unsupported execution modes.",
          properties: {
            cliMajor: { const: 5 },
            quoteIdExecute: { const: true },
            pollingIdWatch: { const: true },
            quoteIdStatus: { const: true },
            quoteStrategy: { const: true },
            allQuotes: { const: true },
            transferGasToken: { const: true },
            smarterSwapRouting: { const: false },
            gaslessSwap: { const: false },
            atomicMultiTokenBatch: { const: false },
            integratorServiceFee: { const: false },
          },
        },
        description: { type: "string" },
      },
    },
    sweepPipelineResult: {
      type: "object",
      required: ["mode", "execute", "preview", "policy", "balances"],
      properties: {
        preview: { "$ref": "#/schemas/sweepPreview" },
      },
    },
    previewTokenSelection: {
      type: "object",
      additionalProperties: false,
      required: ["selectionContextId", "expiresAtUnixSeconds", "tokens"],
      description: "Short-lived local token-selection rows from Preview. Token addresses and quote handles never appear here.",
      properties: {
        selectionContextId: { type: "string", pattern: "^selection-[A-Za-z0-9-]{16,96}$" },
        expiresAtUnixSeconds: { type: "integer" },
        tokens: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "chainId", "assetKind", "tokenFingerprint", "symbol", "amountHuman", "valueUsd", "admission", "selected"],
            properties: {
              id: { type: "string", pattern: "^selection-token-[A-Za-z0-9-]{16,96}$" },
              chainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
              assetKind: {
                enum: ["erc20", "native"],
                description: "Display-only asset kind. Native rows represent reviewed native bridge candidates; no native marker address is exposed.",
              },
              tokenFingerprint: { type: "string", pattern: "^[a-f0-9]{16}$" },
              symbol: { type: "string" },
              amountHuman: { type: "string" },
              valueUsd: { type: "string" },
              admission: { const: "AUTO_ELIGIBLE" },
              selected: { const: true },
            },
          },
        },
      },
    },
    previewJobProgress: {
      type: "object",
      additionalProperties: false,
      required: ["stage", "totalSourceChainCount", "completedSourceChainCount", "completedSourceChainIds"],
      properties: {
        stage: { enum: ["inventory", "metadata_risk", "quoting", "native_routes", "complete"] },
        totalSourceChainCount: { type: "integer", minimum: 0, maximum: SUPPORTED_CHAIN_IDS.length },
        completedSourceChainCount: { type: "integer", minimum: 0, maximum: SUPPORTED_CHAIN_IDS.length },
        completedSourceChainIds: { type: "array", items: { type: "integer", enum: SUPPORTED_CHAIN_IDS } },
        failedSourceChainIds: { type: "array", items: { type: "integer", enum: SUPPORTED_CHAIN_IDS } },
        uncoveredSourceChainIds: { type: "array", items: { type: "integer", enum: SUPPORTED_CHAIN_IDS } },
        totalCandidateCount: { type: "integer", minimum: 0, maximum: 512 },
        completedCandidateCount: { type: "integer", minimum: 0, maximum: 512 },
      },
    },
    previewJobFailure: {
      type: "object",
      required: ["ok", "error", "code"],
      description: "Sanitized failure category and bounded safe details. Quote ids, polling ids, addresses, calldata, credentials, and raw diagnostics are omitted.",
      properties: {
        ok: { const: false },
        error: { type: "string", maxLength: 512 },
        code: { type: "string", maxLength: 64 },
      },
    },
    previewJob: {
      type: "object",
      additionalProperties: false,
      required: ["id", "status", "progress"],
      properties: {
        id: { type: "string", pattern: "^preview-[A-Za-z0-9-]{16,96}$" },
        status: { enum: ["running", "completed", "failed", "cancelled"] },
        progress: { "$ref": "#/schemas/previewJobProgress" },
        failure: { "$ref": "#/schemas/previewJobFailure" },
      },
    },
    previewJobAcceptedResponse: {
      type: "object",
      additionalProperties: false,
      required: ["previewJob"],
      properties: {
        previewJob: { "$ref": "#/schemas/previewJob" },
      },
    },
    previewJobPollResponse: {
      type: "object",
      additionalProperties: false,
      required: ["previewJob"],
      properties: {
        previewJob: { "$ref": "#/schemas/previewJob" },
        skill: { "$ref": "#/schemas/skillSweepDustDescriptor" },
        summary: { "$ref": "#/schemas/skillSweepDustSummary" },
        consent: { "$ref": "#/schemas/skillSweepDustConsent" },
        inventoryParity: { "$ref": "#/schemas/skillSweepDustInventoryParity" },
        previewIntent: { "$ref": "#/schemas/skillSweepDustPreviewIntent" },
        preview: { "$ref": "#/schemas/sweepPreview" },
        settings: { "$ref": "#/schemas/sweepSettings" },
        tokenSelection: { "$ref": "#/schemas/previewTokenSelection" },
        automaticSweepBounds: { "$ref": "#/schemas/automaticSweepBounds" },
      },
    },
    previewSweepResponse: {
      type: "object",
      required: ["mode", "execute", "previewSummary", "preview", "policy", "balances", "settings", "previewIntent"],
      description:
        "Public preview response. It excludes wallet and token addresses, raw balances, internal permissions, the internal plan, executable quote ids, raw quote output, and quote-only provider request ids.",
      properties: {
        mode: { const: "quote" },
        execute: { const: false },
        previewSummary: { "$ref": "#/schemas/sweepPreviewSummary" },
        preview: { "$ref": "#/schemas/sweepPreview" },
        policy: { "$ref": "#/schemas/publicSweepPolicy" },
        balances: { type: "array", items: { "$ref": "#/schemas/publicDustBalance" } },
        settings: { "$ref": "#/schemas/sweepSettings" },
        inventoryParity: { "$ref": "#/schemas/skillSweepDustInventoryParity" },
        previewIntent: { "$ref": "#/schemas/previewIntent" },
        tokenSelection: { "$ref": "#/schemas/previewTokenSelection" },
        automaticSweepBounds: { "$ref": "#/schemas/automaticSweepBounds" },
      },
    },
    skillSweepDustPreviewResponse: {
      type: "object",
      additionalProperties: false,
      required: ["skill", "summary", "advanced", "consent", "previewIntent"],
      description:
        "Compact Agent Wallet Skill preview response for inventory scan, preview, bounded consent, and chain-by-chain execution orchestration. It intentionally excludes the internal plan, quote ids, raw quote output, calldata, approvals, provider requests, and execution-provider fallback.",
      properties: {
        skill: { "$ref": "#/schemas/skillSweepDustDescriptor" },
        summary: { "$ref": "#/schemas/skillSweepDustSummary" },
        advanced: { "$ref": "#/schemas/skillSweepDustAdvanced" },
        consent: { "$ref": "#/schemas/skillSweepDustConsent" },
        inventoryParity: { "$ref": "#/schemas/skillSweepDustInventoryParity" },
        previewIntent: { "$ref": "#/schemas/skillSweepDustPreviewIntent" },
        tokenSelection: { "$ref": "#/schemas/previewTokenSelection" },
        automaticSweepBounds: { "$ref": "#/schemas/automaticSweepBounds" },
      },
    },
    automaticSweepBounds: {
      type: "object",
      additionalProperties: false,
      required: ["selectedPreviewValueUsd", "nativeGasReserveUsd"],
      properties: {
        selectedPreviewValueUsd: {
          type: "object",
          additionalProperties: false,
          required: ["mode", "valueUsd"],
          properties: {
            mode: { enum: ["internal"] },
            valueUsd: decimalString("Informational selected Preview value; not a user-entered aggregate cap."),
            selectedTokenUsd: decimalString("Selected ERC-20 inventory value included in the automatic Preview value."),
            nativeRouteAllowanceUsd: decimalString("Native sweep and gas top-up allowance included in the automatic Preview value."),
            roundingMarginUsd: decimalString("Bounded rounding margin included in the automatic Preview value."),
          },
        },
        nativeGasReserveUsd: {
          type: "object",
          additionalProperties: false,
          required: ["mode", "valueUsd"],
          properties: {
            mode: { enum: ["auto", "manual"] },
            valueUsd: decimalString("Concrete native reserve bound to this Preview."),
            maxOperationsOnOneSourceChain: {
              type: "integer",
              minimum: 1,
              description: "Maximum selected operation count on one source chain; current-operation fees are added separately to the pre-execution target.",
            },
            feeCapPerOperationUsd: decimalString("Per-operation fee cap reserved for one future operation."),
            safetyBufferPercent: decimalString("Additional post-execution reserve buffer percent; native top-up quotes apply their own separate safety buffer."),
            floorUsd: decimalString("Minimum automatic native reserve."),
          },
        },
      },
    },
    skillSweepDustDescriptor: {
      type: "object",
      additionalProperties: false,
      required: ["name", "version", "executionBoundary", "executionMode", "reviewedCliVersion", "flow"],
      properties: {
        name: { const: "sweep-dust" },
        version: { type: "string" },
        executionBoundary: { const: "metamask-agent-wallet" },
        executionMode: { const: "quote-only" },
        reviewedCliVersion: { const: REVIEWED_AGENT_WALLET_CLI_VERSION },
        flow: {
          type: "array",
          items: {
            enum: ["inventory_scan", "preview", "bounded_consent", "chain_by_chain_execution"],
          },
        },
      },
    },
    skillSweepDustSummary: {
      type: "object",
      additionalProperties: false,
      required: [
        "sweepMode",
        "sourceChainIds",
        "sourceAddressFingerprint",
        "totalDustUsd",
        "maxTotalOutflowUsd",
        "estimatedFeesUsd",
        "feeBreakdown",
        "serviceFeeStatus",
        "fees",
        "expectedNetUsd",
        "expectedCleanupCostUsd",
        "cleanupCostUsd",
        "executableStepCount",
        "operationCount",
        "quotePlanReady",
        "executionAuthorityVerified",
        "submissionReady",
        "executionReady",
        "executionGroupCount",
        "blockedCount",
        "skippedCount",
        "skippedGroups",
        "skippedByCategory",
        "expectedResult",
        "recommendedAction",
        "topSkipReasons",
        "blockedReasonGroups",
        "caps",
        "maxSlippagePercent",
        "quoteStrategy",
        "nativeGasReserveUsd",
      ],
      properties: {
        sweepMode: { enum: ["single-destination", "per-chain-native"] },
        destinationChainId: {
          type: "integer",
          description: "Present only for single-destination previews.",
        },
        destinationToken: {
          const: "native",
          description: "Present only for single-destination previews.",
        },
        destinationSymbol: {
          type: "string",
          description: "Present only for single-destination previews.",
        },
        sourceChainIds: { type: "array", items: { type: "integer" } },
        sourceAddressFingerprint: {
          type: "string",
          pattern: "^(?:0x[0-9a-fA-F]{4}\\u2026[0-9a-fA-F]{4}|unavailable)$",
          description: "Short source-wallet fingerprint. The full wallet address is never returned.",
        },
        totalDustUsd: { type: "string" },
        maxTotalOutflowUsd: decimalString("Maximum total outflow shown for this reviewed Preview."),
        estimatedFeesUsd: { type: "string" },
        feeBreakdown: { "$ref": "#/schemas/sweepPreviewFeeBreakdown" },
        serviceFeeStatus: {
          type: "object",
          additionalProperties: false,
          required: ["enabled", "sweepDustServiceFeeUsd"],
          properties: {
            enabled: { const: false },
            sweepDustServiceFeeUsd: { const: "0" },
          },
        },
        fees: {
          type: "object",
          additionalProperties: false,
          required: [
            "estimatedTotalUsd",
            "maxAllowedPerOperationUsd",
            "sweepDustServiceFeeUsd",
            "metamaskServiceFeeUsd",
            "networkAndBridgeFeesUsd",
          ],
          properties: {
            estimatedTotalUsd: decimalString("Estimated total route fees."),
            maxAllowedPerOperationUsd: decimalString("Reviewed per-operation fee cap."),
            sweepDustServiceFeeUsd: { const: "0" },
            metamaskServiceFeeUsd: { type: ["string", "null"] },
            networkAndBridgeFeesUsd: { type: ["string", "null"] },
          },
        },
        expectedNetUsd: { type: "string" },
        expectedCleanupCostUsd: decimalString(
          "Explicit expected cleanup loss when estimated route fees exceed gross dust value; zero for profitable routes.",
        ),
        cleanupCostUsd: {
          ...decimalString(
          "Explicit cleanup loss when estimated route fees exceed gross dust value; zero for profitable routes.",
          ),
          deprecated: true,
        },
        executableStepCount: { type: "integer", minimum: 0 },
        operationCount: { type: "integer", minimum: 0 },
        quotePlanReady: {
          type: "boolean",
          description: "True when this reviewed Preview contains a complete quoted plan. It does not authorize submission.",
        },
        executionAuthorityVerified: {
          const: false,
          description: "The current quote-only build has no installed independently verified Agent Wallet execution authority.",
        },
        submissionReady: {
          const: false,
          description: "False in this quote-only build. Submission requires plan, wallet, and execution-authority readiness.",
        },
        executionReady: {
          type: "boolean",
          deprecated: true,
          description: "Compatibility alias for quotePlanReady. Clients must not use it alone to enable submission.",
        },
        executionGroupCount: {
          type: "integer",
          minimum: 0,
          description: "Number of deterministic source-chain execution groups in the Preview.",
        },
        blockedCount: { type: "integer", minimum: 0 },
        skippedCount: { type: "integer", minimum: 0 },
        skippedGroups: { type: "integer", minimum: 0 },
        skippedByCategory: {
          type: "object",
          additionalProperties: false,
          properties: Object.fromEntries([
            "danger",
            "noBalance",
            "noGas",
            "providerUnavailable",
            "noRoute",
            "noLiquidity",
            "unsupportedToken",
            "malformedQuote",
            "feeCap",
            "notProfitable",
            "policy",
            "execution",
            "other",
          ].map((category) => [category, { type: "integer", minimum: 1 }])),
        },
        expectedResult: {
          type: "string",
          description: "Short user-facing execution outcome for this Preview; it never includes internal bindings, token addresses, quote ids, calldata, or raw diagnostics.",
        },
        recommendedAction: {
          type: "string",
          description: "Bounded user-facing next action for the current Preview; it never includes token addresses, quote ids, calldata, or raw diagnostics.",
        },
        scanCoverage: { "$ref": "#/schemas/balanceScanCoverage" },
        topSkipReasons: {
          type: "array",
          items: { "$ref": "#/schemas/skillSweepDustSkipReasonCount" },
        },
        blockedReasonGroups: {
          type: "object",
          additionalProperties: false,
          required: [
            "unsafeGoPlus",
            "noLiquidityEvidence",
            "rawBalanceUnavailable",
            "noQuote",
            "policyOrCaps",
            "gasReserveProtected",
            "notProfitable",
            "execution",
            "unsupported",
          ],
          properties: {
            unsafeGoPlus: { type: "integer", minimum: 0 },
            noLiquidityEvidence: { type: "integer", minimum: 0 },
            rawBalanceUnavailable: { type: "integer", minimum: 0 },
            noQuote: { type: "integer", minimum: 0 },
            policyOrCaps: { type: "integer", minimum: 0 },
            gasReserveProtected: { type: "integer", minimum: 0 },
            notProfitable: { type: "integer", minimum: 0 },
            execution: { type: "integer", minimum: 0 },
            unsupported: { type: "integer", minimum: 0 },
          },
        },
        caps: {
          type: "object",
          additionalProperties: false,
          required: ["selectedPreviewValueUsd", "maxDustUsdPerToken", "maxFeePerOperationUsd", "allowUneconomicSwaps"],
          properties: {
            selectedPreviewValueUsd: {
              type: "string",
              description: "Derived value of assets selected into the reviewed Preview; not a separate user-entered total cap.",
            },
            maxDustUsdPerToken: { type: "string" },
            maxFeePerOperationUsd: { type: "string" },
            allowUneconomicSwaps: { type: "boolean" },
            maxGasAndFeesUsd: {
              type: "string",
              description: "Legacy alias for maxFeePerOperationUsd.",
            },
          },
        },
        maxSlippagePercent: { type: "string" },
        quoteStrategy: {
          type: "array",
          maxItems: 4,
          uniqueItems: true,
          items: { enum: ["cost", "speed", "impact", "output"] },
        },
        nativeGasReserveUsd: { type: "string" },
      },
    },
    skillSweepDustAdvanced: {
      type: "object",
      additionalProperties: false,
      required: ["redacted", "assetPreview", "blockedReasonExplanations"],
      description:
        "Advanced/operator Skill preview details. It is redacted and bounded; ordinary clients can render summary without these per-asset and diagnostic details.",
      properties: {
        redacted: { const: true },
        assetPreview: { "$ref": "#/schemas/skillSweepDustAssetPreview" },
        blockedDiagnosticDetails: {
          type: "object",
          additionalProperties: {
            type: "object",
            additionalProperties: { type: "integer", minimum: 1 },
          },
        },
        blockedReasonExplanations: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["group", "count", "explanation", "nextAction"],
            properties: {
              group: {
                enum: [
                  "unsafeGoPlus",
                  "noLiquidityEvidence",
                  "rawBalanceUnavailable",
                  "noQuote",
                  "policyOrCaps",
                  "gasReserveProtected",
                  "notProfitable",
                  "execution",
                  "unsupported",
                ],
              },
              count: { type: "integer", minimum: 1 },
              explanation: { type: "string" },
              nextAction: { type: "string" },
            },
          },
        },
        sourceNativeFallback: { "$ref": "#/schemas/skillSweepDustSourceNativeFallback" },
      },
    },
    skillSweepDustSourceNativeFallback: {
      type: "object",
      additionalProperties: false,
      required: ["attemptedGroupCount", "acceptedGroupCount", "rejectionCodeCounts", "redacted"],
      description:
        "Redacted diagnostics for the optional single-destination source-native consolidation fallback. It exposes bounded reason codes only and never quote ids, token addresses, calldata, or raw Agent Wallet diagnostics.",
      properties: {
        attemptedGroupCount: { type: "integer", minimum: 0 },
        acceptedGroupCount: { type: "integer", minimum: 0 },
        rejectionCodeCounts: {
          type: "object",
          additionalProperties: { type: "integer", minimum: 1 },
        },
        redacted: { const: true },
      },
    },
    skillSweepDustAssetPreview: {
      type: "object",
      additionalProperties: false,
      required: [
        "selectedAssetCount",
        "blockedAssetCount",
        "selectedAssetOmittedCount",
        "blockedAssetOmittedCount",
        "selectedAssets",
        "blockedAssets",
        "truncated",
        "redacted",
      ],
      properties: {
        selectedAssetCount: { type: "integer", minimum: 0 },
        blockedAssetCount: { type: "integer", minimum: 0 },
        selectedAssetOmittedCount: { type: "integer", minimum: 0 },
        blockedAssetOmittedCount: { type: "integer", minimum: 0 },
        selectedAssets: {
          type: "array",
          maxItems: 512,
          items: { "$ref": "#/schemas/skillSweepDustSelectedAssetPreview" },
        },
        blockedAssets: {
          type: "array",
          maxItems: 512,
          items: { "$ref": "#/schemas/skillSweepDustBlockedAssetPreview" },
        },
        truncated: { type: "boolean" },
        redacted: { const: true },
      },
      description:
        "Bounded per-asset public preview. It exposes symbols, chain ids, values, admission statuses, and reason codes only; token addresses, quote ids, polling ids, calldata, and raw diagnostics stay out of the public contract.",
    },
    skillSweepDustSelectedAssetPreview: {
      type: "object",
      additionalProperties: false,
      required: [
        "type",
        "route",
        "sourceChainId",
        "sellSymbol",
        "sellAmountHuman",
        "estimatedUsdValue",
        "buySymbol",
        "expectedReceiveAmountRaw",
        "minimumReceiveAmountRaw",
        "provider",
        "slippagePercent",
        "maxSlippagePercent",
        "estimatedFeeUsd",
        "requiresApproval",
        "admission",
      ],
      properties: {
        type: { enum: ["swap", "bridge", "gas_top_up", "native_bridge"] },
        route: { enum: ["swap", "bridge", "gas_top_up", "native_bridge"] },
        sourceChainId: { type: "integer" },
        destinationChainId: { type: "integer" },
        tokenFingerprint: { type: "string", pattern: "^[a-f0-9]{16}$" },
        sellSymbol: { type: "string" },
        sellAmountHuman: decimalString("Exact human-readable amount sold."),
        estimatedUsdValue: decimalString("Estimated USD value of the sold asset."),
        buySymbol: { type: "string" },
        expectedReceiveAmountRaw: { type: "string", pattern: "^[0-9]+$" },
        minimumReceiveAmountRaw: { type: "string", pattern: "^[0-9]+$" },
        provider: { const: "metamask-agent-wallet" },
        routeSelection: {
          type: "object",
          additionalProperties: false,
          required: ["mode", "candidateCount", "selectedIndex", "appliedStrategy"],
          properties: {
            mode: { const: "all-quotes" },
            candidateCount: { type: "integer", minimum: 1 },
            selectedIndex: { type: "integer", minimum: 0 },
            appliedStrategy: {
              type: "array",
              maxItems: 4,
              uniqueItems: true,
              items: { enum: ["cost", "speed", "impact", "output"] },
            },
          },
        },
        slippagePercent: decimalString("Applied slippage bound for this route."),
        maxSlippagePercent: decimalString("Maximum slippage bound for this Preview."),
        estimatedFeeUsd: decimalString("Estimated route fee."),
        requiresApproval: { type: "boolean" },
        gasPayment: {
          type: "object",
          additionalProperties: false,
          required: ["mode", "gasSponsored", "gasIncluded", "feeUsdCoverage", "gaslessRelayFeeUsd"],
          properties: {
            mode: { enum: ["native", "gas-included", "gasless-relay"] },
            gasSponsored: { type: "boolean" },
            gasIncluded: { type: "boolean" },
            feeUsdCoverage: { enum: ["complete", "network-fee-unpriced"] },
            gaslessRelayFeeUsd: decimalString("Gasless relay fee reported by Agent Wallet."),
            networkFee: {
              type: "object",
              additionalProperties: false,
              required: ["amount", "symbol"],
              properties: {
                amount: decimalString("Network fee amount."),
                symbol: { type: "string" },
                usd: decimalString("Network fee USD value when available."),
              },
            },
          },
        },
        admission: { const: "AUTO_ELIGIBLE" },
        routeRole: { const: "source_native_consolidation" },
      },
    },
    skillSweepDustBlockedAssetPreview: {
      type: "object",
      additionalProperties: false,
      required: ["chainId", "group", "reasonCode", "reason", "admission"],
      properties: {
        chainId: { type: "integer" },
        group: {
          enum: [
            "unsafeGoPlus",
            "noLiquidityEvidence",
            "rawBalanceUnavailable",
            "noQuote",
            "policyOrCaps",
            "gasReserveProtected",
            "notProfitable",
            "execution",
            "unsupported",
          ],
        },
        reasonCode: { enum: [...publicAssetOutcomeReasonCodes] },
        reason: {
          type: "string",
          minLength: 1,
          maxLength: 160,
          description: "Fixed or sanitized user-facing reason; raw provider diagnostics are never returned.",
        },
        admission: { enum: ["TECHNICALLY_UNAVAILABLE", "HARD_BLOCKED"] },
      },
    },
    skillSweepDustSkipReasonCount: {
      type: "object",
      additionalProperties: false,
      required: ["diagnosticCode", "count"],
      properties: {
        diagnosticCode: { enum: [...skippedDiagnosticCodes] },
        count: { type: "integer", minimum: 1 },
      },
    },
    skillSweepDustInventoryParity: {
      type: "object",
      additionalProperties: false,
      required: [
        "agentWalletInventoryCount",
        "previewBalanceCount",
        "previewExecutableStepCount",
        "previewBlockedCount",
        "inventoryCoverageDelta",
        "inventoryCoverageExplanation",
        "blockedDiagnosticCounts",
        "blockedReasonGroups",
        "blockedReasonExplanations",
        "redacted",
      ],
      description:
        "Redacted inventory parity summary for Skill previews. It exposes aggregate counts only and never token addresses, symbols, wallet addresses, raw reasons, quote ids, polling ids, transaction hashes, calldata, approvals, or provider payloads.",
      properties: {
        agentWalletInventoryCount: { type: "integer", minimum: 0 },
        agentWalletErc20Count: { type: "integer", minimum: 0 },
        agentWalletNativeCount: { type: "integer", minimum: 0 },
        previewBalanceCount: { type: "integer", minimum: 0 },
        previewExecutableStepCount: { type: "integer", minimum: 0 },
        previewBlockedCount: { type: "integer", minimum: 0 },
        inventoryCoverageDelta: { type: "integer", minimum: 0 },
        inventoryCoverageExplanation: {
          type: "object",
          additionalProperties: false,
          required: ["count", "explanation", "nextAction"],
          properties: {
            count: { type: "integer", minimum: 0 },
            explanation: { type: "string" },
            nextAction: { type: "string" },
          },
        },
        blockedDiagnosticCounts: {
          type: "object",
          additionalProperties: { type: "integer", minimum: 0 },
        },
        blockedDiagnosticDetails: {
          type: "object",
          additionalProperties: {
            type: "object",
            additionalProperties: { type: "integer", minimum: 1 },
          },
        },
        blockedReasonGroups: {
          type: "object",
          additionalProperties: false,
          required: [
            "unsafeGoPlus",
            "noLiquidityEvidence",
            "rawBalanceUnavailable",
            "noQuote",
            "policyOrCaps",
            "gasReserveProtected",
            "notProfitable",
            "execution",
            "unsupported",
          ],
          properties: {
            unsafeGoPlus: { type: "integer", minimum: 0 },
            noLiquidityEvidence: { type: "integer", minimum: 0 },
            rawBalanceUnavailable: { type: "integer", minimum: 0 },
            noQuote: { type: "integer", minimum: 0 },
            policyOrCaps: { type: "integer", minimum: 0 },
            gasReserveProtected: { type: "integer", minimum: 0 },
            notProfitable: { type: "integer", minimum: 0 },
            execution: { type: "integer", minimum: 0 },
            unsupported: { type: "integer", minimum: 0 },
          },
        },
        blockedReasonExplanations: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["group", "count", "explanation", "nextAction"],
            properties: {
              group: {
                enum: [
                  "unsafeGoPlus",
                  "noLiquidityEvidence",
                  "rawBalanceUnavailable",
                  "noQuote",
                  "policyOrCaps",
                  "gasReserveProtected",
                  "notProfitable",
                  "execution",
                  "unsupported",
                ],
              },
              count: { type: "integer", minimum: 1 },
              explanation: { type: "string" },
              nextAction: { type: "string" },
            },
          },
        },
        redacted: { const: true },
      },
    },    skillSweepDustConsent: {
      type: "object",
      additionalProperties: false,
      required: [
        "action",
        "executionBoundary",
        "executionProvider",
        "sweepMode",
        "sourceChainIds",
        "maxDustUsdPerToken",
        "maxFeePerOperationUsd",
        "allowUneconomicSwaps",
        "maxSlippagePercent",
        "quoteStrategy",
        "nativeGasReserveUsd",
        "adaptiveMode",
        "expectedCleanupCostUsd",
        "cleanupCostUsd",
        "requiredConsent",
      ],
      properties: {
        action: { const: "SWEEP_DUST" },
        executionBoundary: { const: "metamask-agent-wallet" },
        executionMode: { const: "quote-only" },
        reviewedCliVersion: { const: REVIEWED_AGENT_WALLET_CLI_VERSION },
        executionProvider: { const: "metamask-agent-wallet" },
        sweepMode: {
          enum: ["single-destination", "per-chain-native"],
          description:
            "Reviewed sweep intent mode. single-destination consent includes destinationChainId, destinationToken, and destinationSymbol. per-chain-native consent omits destination fields.",
        },
        sourceChainIds: { type: "array", items: { type: "integer" } },
        destinationChainId: {
          type: "integer",
          description: "Required only for single-destination consent. Omitted for per-chain-native consent.",
        },
        destinationToken: {
          const: "native",
          description: "Required only for single-destination consent. Omitted for per-chain-native consent.",
        },
        destinationSymbol: {
          type: "string",
          description: "Required only for single-destination consent. Omitted for per-chain-native consent.",
        },
        maxTotalSweepUsd: { type: "string" },
        maxDustUsdPerToken: { type: "string" },
        maxFeePerOperationUsd: { type: "string" },
        allowUneconomicSwaps: { type: "boolean" },
        maxGasAndFeesUsd: {
          type: "string",
          description: "Legacy alias for maxFeePerOperationUsd.",
        },
        maxSlippagePercent: { type: "string" },
        quoteStrategy: {
          type: "array",
          maxItems: 4,
          uniqueItems: true,
          items: { enum: ["cost", "speed", "impact", "output"] },
        },
        nativeGasReserveUsd: { type: "string" },
        adaptiveMode: { enum: ["safe-only", "include-unknown"] },
        expectedCleanupCostUsd: decimalString(
          "Preview-bound expected cleanup loss. Any change requires a fresh Preview and consent.",
        ),
        cleanupCostUsd: {
          ...decimalString(
          "Preview-bound cleanup loss. Any change requires a fresh Preview and consent.",
          ),
          deprecated: true,
        },
        requiredConsent: { const: "EXECUTE_REAL_SWAPS" },
      },
    },
    skillSweepDustExecuteResponse: {
      type: "object",
      additionalProperties: false,
      required: ["skill", "job", "execution"],
      description:
        "Skill execute submission response. The job is the same public job shape as POST /jobs and intentionally excludes idempotency keys, preview intent hashes, token registry hashes, quote ids, polling ids, transaction hashes, and wallet addresses. The execution object documents the bounded chain-by-chain background model for the agent.",
      properties: {
        skill: { "$ref": "#/schemas/skillSweepDustDescriptor" },
        job: { "$ref": "#/schemas/job" },
        execution: { "$ref": "#/schemas/skillSweepDustExecutionSubmission" },
      },
    },
    skillSweepDustExecutionSubmission: {
      type: "object",
      additionalProperties: false,
      required: [
        "model",
        "scanConcurrency",
        "sweepMode",
        "sourceChainIds",
        "progressSurface",
        "completionSemantics",
        "nextAction",
      ],
      description:
        "Agent-facing execution submission metadata. It exposes only the bounded background model, route scope, and completion semantics; it does not expose quote ids, polling ids, transaction hashes, preview intent hashes, token registry hashes, calldata, raw Agent Wallet output, or provider payloads.",
      properties: {
        model: { const: "chain-by-chain" },
        scanConcurrency: { const: 1 },
        sweepMode: {
          enum: ["single-destination", "per-chain-native"],
          description:
            "Submitted sweep mode. Destination fields are present only for single-destination submissions.",
        },
        sourceChainIds: { type: "array", items: { type: "integer" } },
        destinationChainId: {
          type: "integer",
          description: "Required only for single-destination submissions. Omitted for per-chain-native submissions.",
        },
        destinationToken: {
          const: "native",
          description: "Required only for single-destination submissions. Omitted for per-chain-native submissions.",
        },
        destinationSymbol: {
          type: "string",
          description: "Required only for single-destination submissions. Omitted for per-chain-native submissions.",
        },
        progressSurface: { const: "job" },
        completionSemantics: {
          type: "object",
          additionalProperties: false,
          required: ["pendingIsSuccess", "pendingStatuses", "terminalStatuses", "recoverySurface"],
          properties: {
            pendingIsSuccess: { const: false },
            pendingStatuses: { type: "array", items: { enum: ["queued", "running", "awaiting_mfa"] } },
            terminalStatuses: { type: "array", items: { enum: ["completed", "failed", "cancelled"] } },
            recoverySurface: { const: "job-diagnostics" },
          },
        },
        nextAction: { type: "string" },
      },
    },
    executeSweepResponse: {
      type: "object",
      required: ["mode", "execute", "preview", "policy", "balances", "agentWallet", "executionResult"],
      description:
        "Synchronous execute response. It excludes wallet and token addresses, raw balances, internal permissions, the internal plan, quote ids, polling ids, transaction hashes, and raw execution errors; use job/audit endpoints for safe counts and sanitized events.",
      properties: {
        mode: { const: "execute" },
        execute: { const: true },
        preview: {
          description:
            "Reviewed execute preview with executable quote ids and raw quote output omitted from every step.",
        },
        policy: { "$ref": "#/schemas/publicSweepPolicy" },
        balances: { type: "array", items: { "$ref": "#/schemas/publicDustBalance" } },
        agentWallet: { "$ref": "#/schemas/publicAgentWalletReadiness" },
        executionResult: { "$ref": "#/schemas/publicSweepExecutionResult" },
        audit: {
          type: "array",
          description: "Sanitized audit events; raw command output and execution identifiers are redacted.",
        },
        job: { "$ref": "#/schemas/job" },
      },
    },
    publicSweepPolicy: {
      type: "object",
      additionalProperties: false,
      required: [
        "sweepMode",
        "sourceChainIds",
        "nativeGasFundingChainIds",
        "tokenPermissionCount",
        "maxGasAndFeesUsd",
        "minNetProfitUsd",
        "expiry",
      ],
      properties: {
        sourceChainIds: { type: "array", items: { type: "integer", enum: SUPPORTED_CHAIN_IDS } },
        nativeGasFundingChainIds: { type: "array", items: { type: "integer", enum: SUPPORTED_CHAIN_IDS } },
        destinationChainId: {
          type: "integer",
          enum: SUPPORTED_CHAIN_IDS,
          description: "Present only for single-destination sweeps; omitted for per-chain-native.",
        },
        destinationToken: {
          const: "native",
          description: "Present only for single-destination sweeps; omitted for per-chain-native.",
        },
        destinationAssetType: {
          enum: ["native", "erc20"],
          description: "Present only for single-destination sweeps; omitted for per-chain-native.",
        },
        destinationSymbol: {
          type: "string",
          description: "Present only for single-destination sweeps; omitted for per-chain-native.",
        },
        tokenPermissionCount: { type: "integer", minimum: 0 },
        maxTotalSweepUsd: {
          type: "string",
          description:
            "Optional backward-compatible retained Preview value. New ordinary Skill consent omits this field; execute uses retained Preview settings.",
        },
        maxGasAndFeesUsd: { type: "string" },
        minNetProfitUsd: { type: "string" },
        expiry: { type: "object" },
      },
    },
    publicDustBalance: {
      type: "object",
      additionalProperties: false,
      required: [
        "chainId",
        "symbol",
        "humanAmount",
        "usdValue",
        "isDust",
        "rawBalanceState",
        "executionEvidenceState",
      ],
      properties: {
        chainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
        symbol: { type: "string" },
        humanAmount: { type: "string" },
        usdValue: { type: "string" },
        isDust: { type: "boolean" },
        rawBalanceState: { enum: ["resolved", "unavailable"] },
        executionEvidenceState: { enum: ["verified", "unverified"] },
      },
    },
    publicAgentWalletReadiness: {
      type: "object",
      additionalProperties: false,
      required: ["authenticated", "walletMode", "tradingMode", "executionBoundary", "executionReady", "blockers"],
      description:
        "Safe Agent Wallet readiness summary parsed from local CLI diagnostics. Raw authStatus/initShow command output is never returned.",
      properties: {
        authenticated: { type: "boolean" },
        walletMode: { type: "string" },
        tradingMode: { type: "string" },
        executionBoundary: {
          type: "string",
          enum: ["guard-mode", "existing-wallet-local-bounded"],
        },
        executionReady: { type: "boolean" },
        blockers: { type: "array", items: { type: "string" } },
      },
    },
    publicSweepExecutionResult: {
      type: "object",
      additionalProperties: false,
      required: [
        "status",
        "completionEvidence",
        "independentFinalityVerified",
        "transactionHashCount",
        "userOperationHashCount",
        "quoteIdCount",
        "pollingIdCount",
        "skippedCount",
        "errorCount",
        "hasTransactionHashes",
        "hasUserOperationHashes",
        "hasQuoteIds",
        "hasPollingIds",
      ],
      properties: {
        status: { enum: ["completed", "partially_completed", "failed", "expired", "cancelled"] },
        completionEvidence: {
          enum: ["none", "agent_wallet_terminal", "transaction_hash_observed", "user_operation_hash_observed"],
        },
        independentFinalityVerified: { const: false },
        transactionHashCount: { type: "integer", minimum: 0 },
        userOperationHashCount: { type: "integer", minimum: 0 },
        quoteIdCount: { type: "integer", minimum: 0 },
        pollingIdCount: { type: "integer", minimum: 0 },
        skippedCount: { type: "integer", minimum: 0 },
        errorCount: { type: "integer", minimum: 0 },
        hasTransactionHashes: { type: "boolean" },
        hasUserOperationHashes: { type: "boolean" },
        hasQuoteIds: { type: "boolean" },
        hasPollingIds: { type: "boolean" },
        executionStateUncertain: { type: "boolean" },
        executionGroupTotalCount: { type: "integer", minimum: 0 },
        executionGroupCompletedCount: { type: "integer", minimum: 0 },
        executionGroupFailedCount: { type: "integer", minimum: 0 },
        executionGroupRemainingCount: { type: "integer", minimum: 0 },
        finalDestinationAmountObserved: { type: "boolean" },
        outcomeSummary: { "$ref": "#/schemas/publicSweepExecutionOutcomeSummary" },
        needsAttention: { type: "boolean" },
        recoveryAction: { enum: ["inspect_audit"] },
        recoveryHint: { type: "string" },
      },
    },
    publicSweepExecutionOutcomeSummary: {
      type: "object",
      additionalProperties: false,
      required: [
        "assetOutcomeCount",
        "completedAssetCount",
        "submittedAssetCount",
        "failedAssetCount",
        "skippedAssetCount",
        "summaryLimit",
          "receivedAssets",
          "estimatedFeeUsdByChain",
          "outcomeCountsByChain",
          "submittedAssets",
          "failedAssets",
          "skippedAssets",
          "outcomes",
      ],
      properties: {
        assetOutcomeCount: { type: "integer", minimum: 0 },
        completedAssetCount: { type: "integer", minimum: 0 },
        submittedAssetCount: { type: "integer", minimum: 0 },
        failedAssetCount: { type: "integer", minimum: 0 },
        skippedAssetCount: { type: "integer", minimum: 0 },
        summaryLimit: {
          type: "object",
          additionalProperties: false,
          required: [
            "maxOutcomeRows",
            "includedOutcomeCount",
            "outcomeOmittedCount",
            "submittedAssetOmittedCount",
            "failedAssetOmittedCount",
            "skippedAssetOmittedCount",
          ],
          properties: {
            maxOutcomeRows: { const: 20 },
            includedOutcomeCount: { type: "integer", minimum: 0, maximum: 20 },
            outcomeOmittedCount: { type: "integer", minimum: 0 },
            submittedAssetOmittedCount: { type: "integer", minimum: 0 },
            failedAssetOmittedCount: { type: "integer", minimum: 0 },
            skippedAssetOmittedCount: { type: "integer", minimum: 0 },
          },
        },
          receivedAssets: { type: "array", items: { "$ref": "#/schemas/publicSweepReceivedAsset" } },
          estimatedFeeUsdByChain: { type: "array", items: { "$ref": "#/schemas/publicSweepFeeByChain" } },
          outcomeCountsByChain: { type: "array", items: { "$ref": "#/schemas/publicSweepOutcomeCountsByChain" } },
          submittedAssets: { type: "array", maxItems: 20, items: { "$ref": "#/schemas/publicSweepSkippedAsset" } },
          failedAssets: { type: "array", maxItems: 20, items: { "$ref": "#/schemas/publicSweepSkippedAsset" } },
          skippedAssets: { type: "array", maxItems: 20, items: { "$ref": "#/schemas/publicSweepSkippedAsset" } },
          outcomes: { type: "array", maxItems: 20, items: { "$ref": "#/schemas/publicSweepAssetExecutionOutcome" } },
      },
    },
    publicSweepReceivedAsset: {
      type: "object",
      additionalProperties: false,
      required: ["chainId", "symbol", "completedOperationCount", "estimatedSourceUsd", "amountEvidence"],
      properties: {
        chainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
        symbol: { type: "string" },
        completedOperationCount: { type: "integer", minimum: 1 },
        estimatedSourceUsd: { type: "string" },
        amountEvidence: { const: "agent_wallet_terminal" },
      },
    },
    publicSweepFeeByChain: {
      type: "object",
      additionalProperties: false,
      required: ["chainId", "estimatedFeesUsd"],
      properties: {
        chainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
        estimatedFeesUsd: { type: "string" },
      },
    },
    publicSweepOutcomeCountsByChain: {
      type: "object",
      additionalProperties: false,
      required: ["chainId", "completedAssetCount", "submittedAssetCount", "failedAssetCount", "skippedAssetCount"],
      properties: {
        chainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
        completedAssetCount: { type: "integer", minimum: 0 },
        submittedAssetCount: { type: "integer", minimum: 0 },
        failedAssetCount: { type: "integer", minimum: 0 },
        skippedAssetCount: { type: "integer", minimum: 0 },
      },
    },
    publicSweepSkippedAsset: {
      type: "object",
      additionalProperties: false,
      required: ["chainId", "symbol", "reasonCode"],
      properties: {
        chainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
        symbol: { type: "string" },
        reasonCode: { enum: [...publicAssetOutcomeReasonCodes] },
        reason: {
          type: "string",
          description: "Optional fixed or sanitized user-facing copy derived from reasonCode; raw provider diagnostics are never exposed.",
        },
      },
    },
    publicSweepAssetExecutionOutcome: {
      type: "object",
      additionalProperties: false,
      required: ["status", "chainId", "symbol"],
      properties: {
        status: { enum: ["completed", "submitted", "failed", "skipped"] },
        chainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
        symbol: { type: "string" },
        stepType: { enum: ["swap", "bridge", "gas_top_up", "native_bridge"] },
        targetChainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
        targetSymbol: { type: "string" },
        estimatedUsdValue: { type: "string" },
        estimatedFeesUsd: { type: "string" },
        reasonCode: { enum: [...publicAssetOutcomeReasonCodes] },
        reason: {
          type: "string",
          description: "Optional fixed or sanitized user-facing copy derived from reasonCode; raw provider diagnostics are never exposed.",
        },
      },
    },
    sweepPreflightResponse: {
      type: "object",
      required: [
        "ready",
        "generatedAtUnixSeconds",
        "durationMs",
        "tokenRegistryHash",
        "quoteProviders",
        "checks",
        "blockers",
        "warnings",
      ],
      properties: {
        ready: {
          type: "boolean",
          description:
            "True when all blocking local checks pass before submitting a real sweep job.",
        },
        generatedAtUnixSeconds: {
          type: "integer",
          minimum: 0,
          description: "Server timestamp for this preflight result.",
        },
        durationMs: {
          type: "integer",
          minimum: 0,
          description: "Approximate local preflight runtime in milliseconds.",
        },
        tokenRegistryHash: {
          type: "string",
          pattern: "^[a-f0-9]{64}$",
          description:
            "SHA-256 hash of the active token registry used for this preflight check.",
        },
        activeJobDiagnostics: {
          oneOf: [{ "$ref": "#/schemas/jobDiagnostics" }, { type: "null" }],
          description:
            "Diagnostics for the active job when the active-job check blocks submission.",
        },
        quoteProviders: {
          type: "array",
          items: { "$ref": "#/schemas/quoteProviderStatus" },
          description:
            "Safe provider readiness summary. Execution still uses MetaMask Agent Wallet only.",
        },
        checks: {
          type: "array",
          items: { "$ref": "#/schemas/sweepPreflightCheck" },
        },
        blockers: {
          type: "array",
          items: { type: "string" },
        },
        warnings: {
          type: "array",
          items: { type: "string" },
        },
      },
    },
    sweepPreflightCheck: {
      type: "object",
      required: ["id", "status", "message"],
      properties: {
        id: { enum: ["agent-wallet", "execution-authority", "storage", "token-registry", "quote-providers", "preview-intent", "active-job"] },
        status: { enum: ["pass", "warn", "block"] },
        message: { type: "string" },
        blockers: { type: "array", items: { type: "string" } },
        previewHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
        tokenRegistryHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
        expiresAtUnixSeconds: { type: "integer" },
        activeSweepId: { type: "string" },
        recoveryAction: { enum: ["none", "wait", "approve_mfa", "inspect_audit"] },
        recoveryHint: { type: "string" },
      },
    },
    sweepPreview: {
      type: "object",
      additionalProperties: false,
      required: [
        "userAccount",
        "sourceAddressFingerprint",
        "destination",
        "policyScope",
        "guardModePolicy",
        "totals",
        "executionGroups",
        "steps",
        "skipped",
      ],
      properties: {
        userAccount: {
          const: "connected-wallet",
          description: "Redacted connected-wallet marker; the wallet address remains inside the retained execution plan.",
        },
        sourceAddressFingerprint: {
          type: "string",
          pattern: "^(?:0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}|unavailable)$",
          description:
            "Short fingerprint derived from the source wallet bound to this Preview. The full wallet address is never returned.",
        },
        scanCoverage: { "$ref": "#/schemas/balanceScanCoverage" },
        destination: {
          type: "object",
          additionalProperties: false,
          required: ["chainId", "symbol"],
          properties: {
            chainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
            symbol: { type: "string" },
          },
        },
        totals: {
          type: "object",
          additionalProperties: false,
          required: [
            "grossUsd",
            "estimatedFeesUsd",
            "feeBreakdown",
            "expectedNetUsd",
            "expectedCleanupCostUsd",
            "cleanupCostUsd",
            "expectedDestinationAmountRaw",
            "minDestinationAmountRaw",
          ],
          properties: {
            grossUsd: { type: "string" },
            estimatedFeesUsd: { type: "string" },
            feeBreakdown: { "$ref": "#/schemas/sweepPreviewFeeBreakdown" },
            expectedNetUsd: { type: "string" },
            expectedCleanupCostUsd: decimalString(
              "Explicit expected cleanup loss when fees exceed gross value; zero otherwise.",
            ),
            cleanupCostUsd: {
              ...decimalString(
              "Explicit cleanup loss when fees exceed gross value; zero otherwise.",
              ),
              deprecated: true,
            },
            expectedDestinationAmountRaw: { type: "string", pattern: "^[0-9]+$" },
            minDestinationAmountRaw: { type: "string", pattern: "^[0-9]+$" },
          },
        },
        policyScope: { "$ref": "#/schemas/sweepPolicyScope" },
        guardModePolicy: { "$ref": "#/schemas/guardModePolicy" },
        executionGroups: {
          type: "array",
          items: { "$ref": "#/schemas/sweepPreviewExecutionGroup" },
          description:
            "Deterministic source-chain groups. Execution is sequential today; eligible same-chain swaps are grouped for a future Agent Wallet batch adapter without claiming current atomic multi-token execution.",
        },
        steps: {
          type: "array",
          items: { "$ref": "#/schemas/sweepPreviewStep" },
        },
        skipped: {
          type: "array",
          items: { "$ref": "#/schemas/sweepPreviewSkip" },
        },
      },
    },
    sweepPreviewSummary: {
      type: "object",
      additionalProperties: false,
      required: [
        "sweepMode",
        "sourceChainIds",
        "totalDustUsd",
        "estimatedFeesUsd",
        "expectedNetUsd",
        "expectedCleanupCostUsd",
        "cleanupCostUsd",
        "expectedResult",
        "executableStepCount",
        "operationCount",
        "skippedCount",
        "skippedGroups",
        "fees",
        "executionGroupCount",
        "topSkipReasons",
        "summaryLimit",
        "redacted",
      ],
      description:
        "Bounded ordinary-user Preview summary. It contains counts, fees, destination, skipped groups, and expected result, but never token addresses, quote ids, calldata, raw diagnostics, previewHash, or tokenRegistryHash.",
      properties: {
        sweepMode: { enum: ["single-destination", "per-chain-native"] },
        destination: {
          type: "object",
          additionalProperties: false,
          required: ["chainId", "token", "symbol"],
          properties: {
            chainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
            token: { const: "native" },
            symbol: { type: "string", maxLength: 24 },
          },
        },
        sourceChainIds: { type: "array", items: { type: "integer", enum: SUPPORTED_CHAIN_IDS } },
        totalDustUsd: { type: "string" },
        estimatedFeesUsd: { type: "string" },
        expectedNetUsd: { type: "string" },
        expectedCleanupCostUsd: decimalString(
          "Explicit expected cleanup loss when estimated fees exceed gross dust value; zero otherwise.",
        ),
        cleanupCostUsd: {
          ...decimalString(
          "Explicit cleanup loss when estimated fees exceed gross dust value; zero otherwise.",
          ),
          deprecated: true,
        },
        expectedResult: { type: "string", maxLength: 240 },
        executableStepCount: { type: "integer", minimum: 0 },
        operationCount: { type: "integer", minimum: 0 },
        skippedCount: { type: "integer", minimum: 0 },
        skippedGroups: { type: "integer", minimum: 0 },
        fees: {
          type: "object",
          additionalProperties: false,
          required: [
            "estimatedTotalUsd",
            "maxAllowedPerOperationUsd",
            "sweepDustServiceFeeUsd",
            "metamaskServiceFeeUsd",
            "networkAndBridgeFeesUsd",
          ],
          description:
            "Ordinary fee summary. It keeps Sweep Dust service fee disabled and avoids raw quote or provider fee diagnostics.",
          properties: {
            estimatedTotalUsd: { type: "string" },
            maxAllowedPerOperationUsd: { type: "string" },
            sweepDustServiceFeeUsd: { const: "0" },
            metamaskServiceFeeUsd: { type: ["string", "null"] },
            networkAndBridgeFeesUsd: { type: ["string", "null"] },
          },
        },
        executionGroupCount: { type: "integer", minimum: 0 },
        topSkipReasons: {
          type: "array",
          maxItems: 5,
          items: { "$ref": "#/schemas/skillSweepDustSkipReasonCount" },
        },
        summaryLimit: {
          type: "object",
          additionalProperties: false,
          required: ["includedStepCount", "includedSkippedAssetCount", "maxTopSkipReasons"],
          description:
            "Ordinary summary payload limits. Per-step and per-skipped-asset rows are intentionally omitted here; bounded details live in Advanced/operator views.",
          properties: {
            includedStepCount: { const: 0 },
            includedSkippedAssetCount: { const: 0 },
            maxTopSkipReasons: { const: 5 },
          },
        },
        redacted: { const: true },
      },
    },
    sweepPreviewFeeBreakdown: {
      type: "object",
      additionalProperties: false,
      required: [
        "reportingMode",
        "aggregateRouteFeesUsd",
        "sweepDustServiceFeeUsd",
        "metamaskServiceFeeUsd",
        "networkAndBridgeFeesUsd",
      ],
      properties: {
        reportingMode: { enum: ["agent_wallet_components", "agent_wallet_aggregate_only"] },
        aggregateRouteFeesUsd: { type: "string" },
        sweepDustServiceFeeUsd: { const: "0" },
        metamaskServiceFeeUsd: {
          type: ["string", "null"],
          description: "MetaMask service-fee total when every executable step provides complete v6 gas economics.",
        },
        networkAndBridgeFeesUsd: {
          type: ["string", "null"],
          description: "Remaining gas, network, route, and bridge fees when every executable step provides complete v6 gas economics.",
        },
      },
    },
    balanceScanCoverage: {
      type: "object",
      additionalProperties: false,
      required: [
        "requestedChainIds",
        "completedChainIds",
        "failedChainIds",
        "uncoveredChainIds",
        "complete",
      ],
      description:
        "Honest ERC-20 inventory scan coverage. Execute is blocked when any selected source chain failed or had no configured discovery path.",
      properties: {
        requestedChainIds: { type: "array", items: { type: "integer", enum: SUPPORTED_CHAIN_IDS } },
        completedChainIds: { type: "array", items: { type: "integer", enum: SUPPORTED_CHAIN_IDS } },
        failedChainIds: { type: "array", items: { type: "integer", enum: SUPPORTED_CHAIN_IDS } },
        uncoveredChainIds: { type: "array", items: { type: "integer", enum: SUPPORTED_CHAIN_IDS } },
        complete: { type: "boolean" },
      },
    },
    sweepPreviewExecutionGroup: {
      type: "object",
      required: [
        "id",
        "sourceChainId",
        "destinationChainId",
        "stepIndexes",
        "stepCount",
        "tokenStepCount",
        "gasTopUpStepCount",
        "nativeBridgeStepCount",
        "batchCandidateStepCount",
        "batchStatus",
        "currentExecutionMode",
      ],
      properties: {
        id: { type: "string", pattern: "^source-chain:[0-9]+$" },
        sourceChainId: { type: "integer" },
        destinationChainId: { type: "integer" },
        stepIndexes: { type: "array", items: { type: "integer", minimum: 0 } },
        stepCount: { type: "integer", minimum: 1 },
        tokenStepCount: { type: "integer", minimum: 0 },
        gasTopUpStepCount: { type: "integer", minimum: 0 },
        nativeBridgeStepCount: { type: "integer", minimum: 0 },
        batchCandidateStepCount: { type: "integer", minimum: 0 },
        batchStatus: {
          enum: ["ready_when_supported", "single_candidate", "not_applicable"],
        },
        currentExecutionMode: { const: "sequential" },
      },
    },
    sweepPolicyScope: {
      type: "object",
      required: [
        "sweepMode",
        "sourceChainIds",
        "nativeGasFundingChainIds",
        "executableProvider",
        "quoteStrategy",
        "allowedTokens",
      ],
      properties: {
        sweepMode: {
          enum: ["single-destination", "per-chain-native"],
          description:
            "Sweep intent mode. single-destination collects output into one explicit destination chain. per-chain-native keeps assets on their source chains and swaps ERC-20 dust into each chain native token.",
        },
        sourceChainIds: {
          type: "array",
          items: { type: "integer" },
          description: "Source chains included in the reviewed bounded policy.",
        },
        nativeGasFundingChainIds: {
          type: "array",
          items: { type: "integer" },
          description: "Native gas funding chains included in the reviewed bounded policy.",
        },
        destinationChainId: {
          type: "integer",
          description:
            "Destination chain included in the reviewed bounded policy only for single-destination sweeps. Omitted for per-chain-native sweeps.",
        },
        destinationToken: {
          const: "native",
          description:
            "Destination token included in the reviewed bounded policy only for single-destination sweeps. Omitted for per-chain-native sweeps.",
        },
        destinationSymbol: {
          type: "string",
          description:
            "Destination native symbol included in the reviewed bounded policy only for single-destination sweeps. Omitted for per-chain-native sweeps.",
        },
        executableProvider: {
          const: "metamask-agent-wallet",
          description: "Only MetaMask Agent Wallet is executable in this MVP.",
        },
        quoteStrategy: {
          type: "array",
          maxItems: 4,
          uniqueItems: true,
          items: { enum: ["cost", "speed", "impact", "output"] },
        },
        allowedTokens: {
          type: "array",
          items: { "$ref": "#/schemas/sweepPolicyScopeToken" },
          description:
            "Reviewed ERC-20 token safety scope included in the bounded policy. Raw token amounts are intentionally omitted from this public scope summary.",
        },
      },
    },
    sweepPolicyScopeToken: {
      type: "object",
      additionalProperties: false,
      required: ["chainId", "symbol", "maxUsdValue"],
      properties: {
        chainId: { type: "integer" },
        symbol: { type: "string" },
        maxUsdValue: { type: "string" },
      },
    },
    guardModePolicy: {
      type: "object",
      required: [
        "recommendedOutflowLimitUsd",
        "tokenRecipientAllowlistAddress",
        "policyTtlSeconds",
        "validUntilUnixSeconds",
        "executableProvider",
        "executionProvider",
        "serviceFee",
      ],
      properties: {
        recommendedOutflowLimitUsd: {
          type: "string",
          description: "Recommended MetaMask Guard Mode 24h outflow limit in USD.",
        },
        tokenRecipientAllowlistAddress: {
          const: "connected-wallet",
          description: "Redacted marker for the connected wallet recipient; the address is retained only inside the execution boundary.",
        },
        policyTtlSeconds: {
          type: "integer",
          minimum: 1,
          description: "Bounded policy TTL in seconds for the one-approval sweep intent.",
        },
        validUntilUnixSeconds: {
          type: "integer",
          description: "Unix timestamp when the bounded Guard Mode policy should stop being valid.",
        },
        executableProvider: {
          const: "metamask-agent-wallet",
          description:
            "Only MetaMask Agent Wallet quotes are executable in this reference implementation.",
        },
        executionProvider: {
          const: "metamask-agent-wallet",
          description:
            "Reserved execution provider contract. The Agent Wallet MVP has no external executor selection.",
        },
        serviceFee: {
          type: "object",
          additionalProperties: false,
          required: ["enabled", "bps", "recipient", "capUsd"],
          properties: {
            enabled: { const: false },
            bps: { const: "0" },
            recipient: { type: "null" },
            capUsd: { const: "0" },
          },
          description: "Reserved future Sweep Dust service fee contract. Disabled in the Agent Wallet MVP.",
        },
      },
    },
    metamaskExtensionDustSweepIntent: {
      type: "object",
      deprecated: true,
      executionAuthority: false,
      description:
        "Deprecated compatibility-only MetaMask Extension intent schema. It grants no execution authority and is not used by current HTTP, UI, or Skill product flows. Breaking removal requires a separate explicit approval.",
      required: [
        "action",
        "sweepMode",
        "sourceChainIds",
        "nativeGasFundingChainIds",
        "minDustUsdPerToken",
        "nativeGasReserveUsd",
        "maxFeePerOperationUsd",
        "slippagePercent",
        "maxSlippagePercent",
        "policyScope",
        "guardModePolicy",
        "previewIntent",
        "skippedDiagnosticCodes",
        "nativeQuoteBinding",
        "nativeExecuteBinding",
        "backgroundExecution",
        "hostExecutionProhibitions",
        "mustRequireFreshApprovalWhen",
        "executionBoundary",
      ],
      properties: {
        action: {
          const: "metamask.extension.sweepDust",
          description: "Native MetaMask Extension action that starts the Dust Sweep Intent flow.",
        },
        sweepMode: {
          enum: ["single-destination", "per-chain-native"],
          description:
            "User-selected sweep mode. single-destination collects into an explicit destination network; per-chain-native keeps assets on their source chains.",
        },
        sourceChainIds: {
          type: "array",
          items: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
          description: "Source networks selected in the Extension UI and bound into policy scope.",
        },
        nativeGasFundingChainIds: {
          type: "array",
          items: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
          description: "Networks explicitly allowed to fund native gas top-ups without being dust source networks.",
        },
        destinationChainId: {
          type: "integer",
          enum: SUPPORTED_CHAIN_IDS,
          description:
            "Destination network selected in the Extension UI and bound into policy scope. Required only for single-destination mode.",
        },
        destinationToken: {
          const: "native",
          description:
            "Destination token selected in the Extension UI and bound into policy scope. Required only for single-destination mode in the Agent Wallet MVP.",
        },
        destinationSymbol: {
          type: "string",
          description:
            "Destination native token selected in the Extension UI. Required only for single-destination mode.",
        },
        minDustUsdPerToken: decimalString("Minimum per-token dust value selected by the user."),
        nativeGasReserveUsd: decimalString("Native gas reserve preserved on each selected source chain."),
        maxTotalSweepUsd: decimalString("Deprecated compatibility field. Not a user-entered aggregate cap."),
        maxFeePerOperationUsd: decimalString("Maximum fee budget per executable operation covered by the bounded approval."),
        maxGasAndFeesUsd: decimalString("Legacy alias for maxFeePerOperationUsd."),
        slippagePercent: percentString(
          "Slippage percent covered by the bounded approval.",
          "^(?:10(?:\\.0+)?|\\d(?:\\.\\d+)?)$",
        ),
        maxSlippagePercent: percentString(
          "Maximum slippage percent covered by the bounded approval and quote retry ladder.",
          "^(?:10(?:\\.0+)?|\\d(?:\\.\\d+)?)$",
        ),
        policyScope: { "$ref": "#/schemas/sweepPolicyScope" },
        guardModePolicy: { "$ref": "#/schemas/guardModePolicy" },
        previewIntent: { "$ref": "#/schemas/previewIntent" },
        previewTokenSelection: { "$ref": "#/schemas/previewTokenSelection" },
        backgroundExecution: {
          type: "object",
          required: [
            "startMode",
            "chainExecutionStrategy",
            "scanConcurrency",
            "fullWalletPreScanRequired",
          ],
          properties: {
            startMode: {
              const: "after-agent-start",
              description:
                "The user starts a bounded agent intent first; balance discovery begins inside the running agent job.",
            },
            chainExecutionStrategy: {
              const: "scan-quote-execute-one-chain-at-a-time",
              description:
                "For multi-source sweeps, the native agent completes scan, safety admission, quote, and bounded execution for one source chain before moving to the next.",
            },
            scanConcurrency: {
              const: 1,
              description:
                "Production native sweep jobs must not fan out wallet scans across all selected source chains before the agent starts.",
            },
            fullWalletPreScanRequired: {
              const: false,
              description:
                "A complete pre-scan of every selected chain is not required for the native Extension flow; the reviewed policy envelope controls what the running agent may touch.",
            },
          },
          description:
            "Background execution model for MetaMask-native Sweep dust: start the bounded agent first, then scan, quote, execute, and summarize one source chain at a time.",
        },
        hostExecutionProhibitions: {
          type: "object",
          required: ["localAppMustNotReceive", "hostMustNotExpose"],
          properties: {
            localAppMustNotReceive: {
              type: "array",
              items: {
                enum: [
                  "raw-calldata",
                  "raw-transaction-request",
                  "provider-request",
                  "signing-method",
                  "approval-payload",
                  "third-party-router-payload",
                  "quote-id-preview-data",
                ],
              },
              description:
                "Execution-shaped host surfaces that the local app must not receive for native Extension execution.",
            },
            hostMustNotExpose: {
              type: "array",
              items: {
                enum: [
                  "private-key-material",
                  "mnemonic-material",
                  "byok-secret",
                  "raw-provider-diagnostics",
                  "execution-provider-fallback",
                ],
              },
              description:
                "Sensitive or bypass-capable surfaces that the native MetaMask host must keep outside the local app boundary.",
            },
          },
          description:
            "Machine-readable negative boundary for production integration: execute by typed Agent Wallet handle only, never by raw transaction/provider/signing payload.",
        },
        skippedDiagnosticCodes: {
          type: "array",
          items: {
            enum: [
              "risk_not_executable",
              "balance_raw_unavailable",
              "balance_zero_raw",
              "no_quote_insufficient_native_gas",
              "no_quote_unavailable",
              "quote_not_requested",
              "no_quote_agent_wallet_unavailable",
              "no_quote_agent_wallet_timeout",
              "no_quote_agent_wallet_rate_limited",
              "no_quote_agent_wallet_cannot_sell",
              "no_quote_route_unsupported",
              "no_quote_liquidity_unavailable",
              "no_quote_agent_wallet_identity_unverified",
              "no_quote_agent_wallet_validation_failed",
              "no_quote_agent_wallet_amount_validation_failed",
              "no_quote_agent_wallet_source_amount_validation_failed",
              "no_quote_agent_wallet_destination_amount_validation_failed",
              "no_quote_agent_wallet_token_validation_failed",
              "no_quote_agent_wallet_option_validation_failed",
              "no_quote_agent_wallet_route_validation_failed",
              "no_quote_agent_wallet_fee_validation_failed",
              "no_quote_agent_wallet_fee_usd_validation_failed",
              "no_quote_agent_wallet_network_fee_validation_failed",
              "no_quote_agent_wallet_network_fee_amount_validation_failed",
              "no_quote_agent_wallet_network_fee_symbol_validation_failed",
              "no_quote_agent_wallet_network_fee_shape_validation_failed",
              "no_quote_agent_wallet_gas_breakdown_validation_failed",
              "no_quote_agent_wallet_fee_token_validation_failed",
              "no_quote_agent_wallet_slippage_validation_failed",
              "no_quote_agent_wallet_candidate_set_validation_failed",
              "no_quote_agent_wallet_output_validation_failed",
              "no_quote_agent_wallet_security_warning",
              "no_quote_agent_wallet_quote_expired",
              "no_quote_agent_wallet_quote_handle_missing",
              "no_quote_agent_wallet_command_exception",
              "no_quote_agent_wallet_command_failed",
              "no_quote_agent_wallet_failed",
              "not_profitable",
              "policy_scope",
              "policy_dust_min",
              "policy_dust_max",
              "policy_not_dust",
              "policy_zero_balance",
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
            ],
          },
          description:
            "Bounded skipped-route diagnostic categories surfaced to MetaMask Extension/native UI and bound by the reviewed preview hash.",
        },
        nativeQuoteBinding: {
          type: "object",
          required: [
            "sourceSymbol",
            "destinationSymbol",
            "sourceChainId",
            "destinationChainId",
            "amount",
            "slippagePercent",
            "quoteStrategy",
            "destAssetAmountRaw",
            "minDestAssetAmountRaw",
            "estimatedFeesUsd",
          ],
          properties: {
            sourceSymbol: { const: "quote.fromSymbol" },
            destinationSymbol: { const: "quote.toSymbol" },
            sourceChainId: { const: "quote.fromChainId" },
            destinationChainId: { const: "quote.toChainId" },
            amount: { const: "quote.amount" },
            slippagePercent: { const: "quote.slippagePercent" },
            quoteStrategy: { const: "quote.quoteStrategy" },
            destAssetAmountRaw: { type: "string", pattern: "^[1-9]\\d{0,77}$" },
            minDestAssetAmountRaw: { type: "string", pattern: "^[1-9]\\d{0,77}$" },
            estimatedFeesUsd: decimalString("Native quote fee estimate bound before execution planning."),
          },
          description:
            "Native MetaMask quote handles must echo the reviewed route fields and slippage, plus bounded expected output, minimum output, and fee metadata; mismatches or invalid economics are rejected before execution planning.",
        },
        nativeExecuteBinding: {
          type: "object",
          additionalProperties: false,
          required: [
            "previewIntentHash",
            "tokenRegistryHash",
            "executionProvider",
            "serviceFee",
            "userAccount",
            "recipient",
            "policyExpiresAtUnixSeconds",
            "sweepMode",
            "sourceChainIds",
            "nativeGasFundingChainIds",
            "tokenPermissions",
            "nativeGasReserveUsd",
            "maxDustUsdPerToken",
            "maxGasAndFeesUsd",
            "allowUneconomicSwaps",
            "slippagePercent",
            "maxSlippagePercent",
            "quoteStrategy",
          ],
          allOf: [
            {
              if: {
                required: ["sweepMode"],
                properties: { sweepMode: { const: "single-destination" } },
              },
              then: {
                required: ["destinationChainId", "destinationToken", "destinationAsset", "destinationSymbol"],
              },
            },
            {
              if: {
                required: ["sweepMode"],
                properties: { sweepMode: { const: "per-chain-native" } },
              },
              then: {
                not: {
                  anyOf: [
                    { required: ["destinationChainId"] },
                    { required: ["destinationToken"] },
                    { required: ["destinationAsset"] },
                    { required: ["destinationSymbol"] },
                  ],
                },
              },
            },
          ],
          properties: {
            previewIntentHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
            tokenRegistryHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
            executionProvider: { const: "metamask-agent-wallet" },
            serviceFee: {
              type: "object",
              additionalProperties: false,
              required: ["enabled", "bps", "recipient", "capUsd"],
              properties: {
                enabled: { const: false },
                bps: { const: "0" },
                recipient: { const: null },
                capUsd: { const: "0" },
              },
            },
            userAccount: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
            recipient: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
            policyExpiresAtUnixSeconds: { type: "integer", minimum: 1 },
            sweepMode: {
              enum: ["single-destination", "per-chain-native"],
              description:
                "Reviewed sweep mode bound into the native execute envelope.",
            },
            sourceChainIds: {
              type: "array",
              minItems: 1,
              uniqueItems: true,
              items: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
            },
            nativeGasFundingChainIds: {
              type: "array",
              uniqueItems: true,
              items: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
            },
            destinationChainId: {
              type: "integer",
              enum: SUPPORTED_CHAIN_IDS,
              description: "Required only for single-destination; forbidden for per-chain-native.",
            },
            destinationToken: {
              const: "native",
              description: "Required only for single-destination; forbidden for per-chain-native.",
            },
            destinationAsset: {
              oneOf: [
                { const: "native" },
                { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
              ],
              description: "Required only for single-destination; forbidden for per-chain-native.",
            },
            destinationSymbol: {
              type: "string",
              minLength: 1,
              maxLength: 32,
              description: "Required only for single-destination; forbidden for per-chain-native.",
            },
            tokenPermissions: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["chainId", "token", "maxAmountRaw", "maxUsdValue"],
                properties: {
                  chainId: { type: "integer", enum: SUPPORTED_CHAIN_IDS },
                  token: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
                  maxAmountRaw: { type: "string", pattern: "^\\d{1,80}$" },
                  maxUsdValue: decimalString("Reviewed per-asset USD permission."),
                },
              },
            },
            nativeGasReserveUsd: decimalString("Reviewed native gas reserve covered by the native execute binding."),
            maxTotalSweepUsd: decimalString("Deprecated compatibility field retained for older native execute bindings; not a user-entered aggregate cap."),
            maxDustUsdPerToken: decimalString("Reviewed global per-token dust ceiling covered by the native execute binding."),
            maxGasAndFeesUsd: decimalString("Reviewed max fee USD per executable route covered by the native execute binding."),
            allowUneconomicSwaps: {
              type: "boolean",
              description: "Reviewed advanced cleanup-over-profit mode covered by the native execute binding.",
            },
            slippagePercent: percentString(
              "Reviewed slippage percent covered by the native execute binding.",
              "^(?:10(?:\\.0+)?|\\d(?:\\.\\d+)?)$",
            ),
            maxSlippagePercent: percentString(
              "Reviewed maximum slippage percent covered by the native execute binding.",
              "^(?:10(?:\\.0+)?|\\d(?:\\.\\d+)?)$",
            ),
            quoteStrategy: {
              type: "array",
              maxItems: 4,
              uniqueItems: true,
              items: { enum: ["cost", "speed", "impact", "output"] },
            },
          },
          description:
            "Native MetaMask execute calls require the exact reviewed provider, disabled service fee, preview, registry, account/recipient, token permissions, policy expiry, chain scope, native gas reserve, caps, and slippage metadata before the host receives a quote handle for execution.",
        },
        mustRequireFreshApprovalWhen: {
          type: "array",
          items: {
            enum: [
              "source-chain-changed",
              "destination-changed",
              "recipient-allowlist-changed",
              "token-registry-hash-changed",
              "skipped-diagnostic-code-changed",
              "route-provider-changed",
              "fee-cap-changed",
              "slippage-changed",
              "max-slippage-changed",
              "native-gas-reserve-changed",
              "max-executable-quote-delta-exceeded",
              "policy-expired",
              "preview-hash-changed",
            ],
          },
          description:
            "Changes that must invalidate the one-approval intent and force a new native MetaMask review before execution.",
        },
        executionBoundary: {
          const: "metamask-agent-wallet",
          description:
            "Execution remains inside MetaMask Agent Wallet; external providers are quote-only until MetaMask validates their route handles.",
        },
      },
    },
    sweepPreviewStep: {
      type: "object",
      required: [
        "admission",
        "type",
        "chainId",
        "sellSymbol",
        "sellAmountHuman",
        "buySymbol",
        "requiresApproval",
        "provider",
      ],
      properties: {
        admission: {
          const: "AUTO_ELIGIBLE",
          description:
            "The step passed balance, policy, risk, quote, fee, slippage, and route gates and is selected automatically unless the user deselects it before a fresh Preview.",
        },
        type: {
          enum: ["swap", "bridge", "gas_top_up", "native_bridge"],
          description:
            "swap and bridge sell ERC-20 dust balances. gas_top_up bridges native gas to an underfunded source chain before dust execution. native_bridge collects native dust surplus after preserving the gas reserve.",
        },
        chainId: {
          type: "integer",
          description: "Execution/source chain for this MetaMask Agent Wallet quote.",
        },
        sourceChainId: {
          type: "integer",
          description: "Present for bridge, gas_top_up, and native_bridge steps: chain the route starts from.",
        },
        destinationChainId: {
          type: "integer",
          description: "Present for bridge, gas_top_up, and native_bridge steps: chain the route sends funds to.",
        },
        sellSymbol: { type: "string" },
        sellAmountHuman: { type: "string" },
        estimatedUsdValue: {
          type: "string",
          description:
            "Dust USD value for swap/bridge, native gas reserve top-up USD value for gas_top_up, or fee-adjusted native surplus USD value for native_bridge.",
        },
        buySymbol: { type: "string" },
        expectedBuyAmountRaw: { type: "string" },
        minBuyAmountRaw: { type: "string" },
        estimatedFeesUsd: { type: "string" },
        requiresApproval: { type: "boolean" },
        provider: {
          enum: ["metamask-agent-wallet"],
          description: "Executable provider. Real execution currently uses MetaMask Agent Wallet only.",
        },
        quoteSelection: {
          type: "object",
          additionalProperties: false,
          required: [
            "mode",
            "candidateCount",
            "selectedIndex",
            "candidateSetHash",
            "selectedRouteHash",
            "appliedStrategy",
          ],
          properties: {
            mode: { const: "all-quotes" },
            candidateCount: { type: "integer", minimum: 1, maximum: 64 },
            selectedIndex: { type: "integer", minimum: 0, maximum: 63 },
            candidateSetHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
            selectedRouteHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
            appliedStrategy: {
              type: "array",
              minItems: 1,
              maxItems: 4,
              uniqueItems: true,
              items: { enum: ["cost", "speed", "impact", "output"] },
            },
          },
          description:
            "Agent Wallet v6 ranked all-quotes evidence. The selected executable quote must be candidate zero; hashes bind the complete candidate set and selected route without exposing quote handles.",
        },
        gasPayment: {
          type: "object",
          additionalProperties: false,
          required: [
            "mode",
            "gasSponsored",
            "gasIncluded",
            "gasIncluded7702",
            "sourceAssetHash",
            "feeUsdCoverage",
            "totalSourceAmountRaw",
            "swapSourceAmountRaw",
            "serviceFeeUsd",
            "gaslessRelayFeeUsd",
          ],
          properties: {
            mode: { enum: ["native", "gas-included", "gasless-relay"] },
            gasSponsored: { type: "boolean" },
            gasIncluded: { type: "boolean" },
            gasIncluded7702: { type: "boolean" },
            sourceAssetHash: {
              type: "string",
              pattern: "^[a-f0-9]{64}$",
              description: "Canonical source-asset identity hash used for execute-time fee-token repricing.",
            },
            feeUsdCoverage: { enum: ["complete"] },
            totalSourceAmountRaw: { type: "string", pattern: "^(?:0|[1-9]\\d{0,77})$" },
            swapSourceAmountRaw: { type: "string", pattern: "^(?:0|[1-9]\\d{0,77})$" },
            serviceFeeUsd: decimalString("MetaMask route/service fee reported by the selected quote."),
            gaslessRelayFeeUsd: decimalString("Gasless relay fee reported by the selected quote."),
            networkFee: {
              type: "object",
              additionalProperties: false,
              required: ["amount", "symbol", "usd"],
              properties: {
                amount: decimalString("Native network fee amount."),
                symbol: { type: "string" },
                usd: decimalString("Conservative USD estimate derived from fresh native price evidence."),
              },
            },
            serviceFeeToken: {
              type: "object",
              additionalProperties: false,
              required: ["chainId", "symbol", "amount", "amountRaw", "usd", "assetHash"],
              properties: {
                chainId: { type: "integer", minimum: 1 },
                symbol: { type: "string" },
                amount: decimalString("Human-readable source-token service fee amount."),
                amountRaw: { type: "string", pattern: "^[1-9]\\d{0,77}$" },
                usd: decimalString("USD value of the source-token service fee at quote time."),
                assetHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
              },
            },
            feeToken: {
              type: "object",
              additionalProperties: false,
              required: ["chainId", "symbol", "amount", "amountRaw", "usd", "assetHash"],
              properties: {
                chainId: { type: "integer", minimum: 1 },
                symbol: { type: "string" },
                amount: decimalString("Human-readable fee-token amount."),
                amountRaw: { type: "string", pattern: "^[1-9]\\d{0,77}$" },
                usd: decimalString("USD value of the gasless relay fee."),
                assetHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
              },
            },
          },
          description:
            "Selected Agent Wallet v6 gas-payment economics. Gasless fee-token identity and amount are bound without exposing its contract address.",
        },
      },
    },
    sweepPreviewSkip: {
      type: "object",
      required: ["chainId", "tokenFingerprint", "symbol", "code", "diagnosticCode", "admission", "reason"],
      properties: {
        chainId: { type: "integer" },
        tokenFingerprint: {
          type: "string",
          pattern: "^[a-f0-9]{16}$",
          description: "Non-reversible display identifier; the token address is not returned.",
        },
        symbol: { type: "string" },
        code: { enum: ["risk", "no_quote", "not_profitable", "policy", "execution", "unsupported"] },
        diagnosticCode: {
          enum: [...skippedDiagnosticCodes],
          description:
            "Bounded machine-readable skipped reason for MetaMask Extension/native UI. It is included in the reviewed preview hash and avoids parsing human-readable reason text.",
        },
        admission: {
          enum: ["TECHNICALLY_UNAVAILABLE", "HARD_BLOCKED"],
          description:
            "User-facing admission class. HARD_BLOCKED is reserved for dangerous or explicitly non-executable assets; TECHNICALLY_UNAVAILABLE covers missing quote, gas, fee, route, profitability, balance, or policy blockers.",
        },
        reason: { type: "string" },
      },
    },
    skillSweepDustPreviewIntent: {
      type: "object",
      additionalProperties: false,
      required: ["expiresAtUnixSeconds", "binding"],
      description:
        "Public Skill preview intent surface. Ordinary Skill output exposes only expiry and the local session binding marker. Local UI transports may include an opaque token for automatic submission; users are not asked to type it. The signed token still binds settings, reviewed preview hash, token registry hash, and backend instance internally.",
      properties: {
        token: { type: "string" },
        expiresAtUnixSeconds: { type: "integer" },
        binding: { const: "local-encrypted-preview-session" },
      },
    },
    previewIntent: {
      type: "object",
      required: ["token", "settingsHash", "previewHash", "tokenRegistryHash", "serverInstanceId", "expiresAtUnixSeconds"],
      properties: {
        token: { type: "string" },
        settingsHash: { type: "string" },
        previewHash: {
          type: "string",
          pattern: "^[a-f0-9]{64}$",
          description:
            "HMAC fingerprint of the reviewed preview. Execute recomputes the preview and rejects execution if it changed.",
        },
        tokenRegistryHash: {
          type: "string",
          pattern: "^[a-f0-9]{64}$",
          description:
            "SHA-256 of the token registry active when preview was created. Execute rejects the token if the active registry changed.",
        },
        serverInstanceId: {
          type: "string",
          description:
            "Opaque id for the current local backend process. Execute rejects the token after backend restart or process mismatch.",
        },
        expiresAtUnixSeconds: { type: "integer" },
      },
    },
    auditResponse: {
      type: "object",
      additionalProperties: false,
      required: ["sweepId", "audit"],
      properties: {
        sweepId: { $ref: "#/schemas/safeSweepId" },
        audit: {
          type: "array",
          items: { $ref: "#/schemas/publicAuditEvent" },
        },
      },
    },
    publicAuditEvent: {
      type: "object",
      additionalProperties: false,
      required: ["sweepId", "phase", "message", "createdAtUnixSeconds", "metadata"],
      properties: {
        sweepId: { $ref: "#/schemas/safeSweepId" },
        phase: { type: "string" },
        message: {
          type: "string",
          description:
            "Sanitized user-visible audit message. Wallet execution identifiers and credential-shaped text are redacted before this reaches the public API.",
        },
        createdAtUnixSeconds: { type: "integer", minimum: 0 },
        metadata: {
          type: "object",
          additionalProperties: true,
          description:
            "Sanitized metadata. Raw quote ids, polling ids, transaction hashes, raw command output, API keys, tokens, mnemonics, passwords, private keys, and public key material are redacted.",
          properties: {
            sourceChainId: {
              type: "integer",
              description: "Safe native gas readiness metadata: chain funding or starting the route.",
            },
            targetChainId: {
              type: "integer",
              description: "Safe native gas readiness metadata: chain waiting for the native reserve.",
            },
            attempt: {
              type: "integer",
              minimum: 0,
              description: "Safe native gas readiness metadata: current readiness polling attempt.",
            },
            maxAttempts: {
              type: "integer",
              minimum: 0,
              description: "Safe native gas readiness metadata: maximum readiness polling attempts.",
            },
            delayMs: {
              type: "integer",
              minimum: 0,
              description: "Safe native gas readiness metadata: delay between polling attempts in milliseconds.",
            },
            requiredUsdValue: {
              type: "string",
              description: "Safe native gas readiness metadata: required target-chain native reserve USD value.",
            },
            currentUsdValue: {
              type: "string",
              description: "Safe native gas readiness metadata: currently observed target-chain native USD value.",
            },
          },
        },
      },
    },
  },
  errors: {
    NOT_FOUND: "The requested local route or Sweep Dust job does not exist.",
    INVARIANT_FAILED: "Invalid request, missing consent, malformed idempotency key, or unsupported settings.",
    AGENT_WALLET_UNAVAILABLE:
      "MetaMask Agent Wallet CLI is unavailable or not configured in the current local environment.",
    AGENT_WALLET_NOT_READY:
      "MetaMask Agent Wallet is not authenticated or is not in server-wallet Guard Mode for execution.",
    AGENT_WALLET_COMMAND_FAILED:
      "Strict preview or execute command failed. Status and preflight routes fail soft instead of returning raw command output.",
    AGENT_WALLET_PARSE_FAILED:
      "Strict command output could not be parsed. Status and preflight routes fail soft instead of returning raw command output.",
    API_TOKEN_INVALID:
      "State-changing request or sensitive read request did not include the local API token expected by this server process.",
    ORIGIN_NOT_ALLOWED:
      "Request included a Host or Origin header that was not a local HTTP value allowed for state-changing or sensitive read routes.",
    RATE_LIMITED:
      "Protected local API route exceeded SWEEP_DUST_PROTECTED_RATE_LIMIT_PER_MINUTE for this client.",
    ACTIVE_JOB_EXISTS: "Another queued, running, or MFA-waiting sweep job already exists.",
    IDEMPOTENCY_KEY_CONFLICT:
      "The idempotency key was already used with a different preview intent; reuse the original request or run a fresh preview with a fresh key.",
    PREVIEW_INTENT_REQUIRED: "A real swap job request did not include a preview intent token.",
    PREVIEW_INTENT_INVALID: "The preview intent token is malformed, tampered, or does not match submitted settings.",
    PREVIEW_INTENT_EXPIRED: "The preview intent token has expired; run preview again.",
    PREVIEW_INTENT_REPLAYED:
      "The preview intent token was already used to create a different real execution; run preview again.",
    RECOVERY_NOT_POSSIBLE:
      "Recovery cannot be performed safely because the job has no persisted MetaMask polling id.",
    STALE_JOB_CANCEL_NOT_ALLOWED:
      "A job did not meet stale local no-polling-id cancellation preconditions.",
    NO_EXECUTABLE_STEPS:
      "The reviewed preview contains no executable MetaMask Agent Wallet quote ids to submit.",
    INTERNAL_ERROR: "Unexpected backend failure.",
  },
} as const;

function decimalString(description: string, hardMaximumUsd?: string) {
  return {
    type: "string",
    pattern: "^\\d+(?:\\.\\d+)?$",
    maxLength: 128,
    ...(hardMaximumUsd ? { hardMaximumUsd } : {}),
    description,
  } as const;
}

function percentString(description: string, pattern: string) {
  return {
    type: "string",
    pattern,
    maxLength: 128,
    description,
  } as const;
}

function tokenFilterList(description: string) {
  return {
    type: "array",
    items: {
      type: "string",
      pattern: "^\\d+:0x[0-9a-fA-F]{40}$",
    },
    description,
  };
}
