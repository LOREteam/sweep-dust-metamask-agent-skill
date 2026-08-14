#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";

const marker = "--";
const previewChildEnvAllowlist = new Set([
  "APPDATA",
  "COMSPEC",
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOCALAPPDATA",
  "MM_CLI_PATH",
  "MM_HOME",
  "NUMBER_OF_PROCESSORS",
  "OS",
  "PATH",
  "PATHEXT",
  "PROCESSOR_ARCHITECTURE",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  "SHELL",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "TZ",
  "USER",
  "USERDOMAIN",
  "USERNAME",
  "USERPROFILE",
  "WINDIR",
  "XDG_STATE_HOME",
  "SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO",
  "SWEEP_DUST_ADAPTIVE_ADMISSION_CONCURRENCY",
  "SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT",
  "SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_BASE_URL",
  "SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_ENABLED",
  "SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS",
  "SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_TIMEOUT_MS",
  "SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED",
  "SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_PATH",
  "SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_URL",
  "SWEEP_DUST_AGENT_READ_ONLY_RETRY_DELAY_MS",
  "SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS",
  "SWEEP_DUST_AGENT_WALLET_ADAPTER",
  "SWEEP_DUST_ALLOW_UNECONOMIC_SWAPS",
  "SWEEP_DUST_BYOK_MM_HOME",
  "SWEEP_DUST_DEFAULT_RECIPIENT",
  "SWEEP_DUST_DEXSCREENER_BASE_URL",
  "SWEEP_DUST_ERC20_DISCOVERY_URL",
  "SWEEP_DUST_ERC20_METADATA_AUTO",
  "SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT",
  "SWEEP_DUST_ERC20_METADATA_EXTRA_RPC_BUDGET_MS",
  "SWEEP_DUST_ERC20_METADATA_TIMEOUT_MS",
  "SWEEP_DUST_EXPECTED_BYOK_ADDRESS",
  "SWEEP_DUST_GECKOTERMINAL_BASE_URL",
  "SWEEP_DUST_GOPLUS_BASE_URL",
  "SWEEP_DUST_GOPLUS_TIMEOUT_MS",
  "SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED",
  "SWEEP_DUST_HOME",
  "SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT",
  "SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_CONCURRENCY",
  "SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_TIMEOUT_MS",
  "SWEEP_DUST_LIVE_READONLY_COMMAND_TIMEOUT_MS",
  "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN",
  "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS",
  "SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL",
  "SWEEP_DUST_LIVE_READONLY_MATRIX_TIMEOUT_MS",
  "SWEEP_DUST_LIVE_READONLY_MAX_DUST_USD",
  "SWEEP_DUST_LIVE_READONLY_MAX_FEE_PER_OPERATION_USD",
  "SWEEP_DUST_LIVE_READONLY_MAX_FEES_USD",
  "SWEEP_DUST_LIVE_READONLY_MAX_TOTAL_USD",
  "SWEEP_DUST_LIVE_READONLY_MIN_DUST_USD",
  "SWEEP_DUST_LIVE_READONLY_NATIVE_GAS_RESERVE_USD",
  "SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM",
  "SWEEP_DUST_LIVE_READONLY_QUOTE_TRACE",
  "SWEEP_DUST_LIVE_READONLY_SCENARIO_ID",
  "SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS",
  "SWEEP_DUST_MAX_SLIPPAGE_PERCENT",
  "SWEEP_DUST_NATIVE_GAS_RESERVE_USD",
  "SWEEP_DUST_PREVIEW_QUOTE_BUDGET_MS",
  "SWEEP_DUST_PRIVATE_CURATION_CANDIDATES_PATH",
  "SWEEP_DUST_QUOTE_CONCURRENCY",
  "SWEEP_DUST_QUOTE_STRATEGY",
  "SWEEP_DUST_RISK_MODE",
  "SWEEP_DUST_SLIPPAGE_PERCENT",
  "SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE",
  "SWEEP_DUST_SWEEP_MODE",
  "SWEEP_DUST_TOKEN_REGISTRY_PATH",
  "SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY",
  "SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH",
  "SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH",
  "SWEEP_DUST_TOKEN_SAFETY_FEED_PATH",
  "SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256",
  "SWEEP_DUST_TOKEN_SAFETY_FEED_TIMEOUT_MS",
  "SWEEP_DUST_TOKEN_SAFETY_FEED_URL",
  "SWEEP_DUST_TOKEN_SIMULATION_FEED_PATH",
  "SWEEP_DUST_USER_ACCOUNT",
]);
const previewChildDynamicEnvPatterns = [
  /^(?:ARBITRUM|ARBITRUM_SEPOLIA|AVALANCHE|AVALANCHE_FUJI|BASE|BASE_SEPOLIA|BSC|BSC_TESTNET|CELO|ETHEREUM|LINEA|LINEA_SEPOLIA|OPTIMISM|OPTIMISM_SEPOLIA|POLYGON|POLYGON_AMOY|SEPOLIA)_RPC_URL$/u,
  /^SWEEP_DUST_ERC20_METADATA_RPC_URLS_\d+$/u,
  /^SWEEP_DUST_NATIVE_PRICE_USD_(?:AVAX|BNB|CELO|ETH|POL)$/u,
];
const markerIndex = process.argv.indexOf(marker);
const wrapperArgs = markerIndex >= 0 ? process.argv.slice(2, markerIndex) : [];
const commandArgs = markerIndex >= 0 ? process.argv.slice(markerIndex + 1) : process.argv.slice(2);
const progressTiming = wrapperArgs.includes("--progress-timing");
const unknownWrapperArg = wrapperArgs.find((arg) => arg !== "--progress-timing");

if (unknownWrapperArg) {
  console.log(JSON.stringify({
    ok: false,
    error: "unknown-wrapper-argument",
  }, null, 2));
  process.exitCode = 2;
} else if (commandArgs.length === 0) {
  console.log(JSON.stringify({
    ok: false,
    error: "missing-command",
    usage: "node scripts/safe-preview-summary.mjs [--progress-timing] -- node skills/sweep-dust/scripts/sweep-dust.mjs preview --intent <intent>",
  }, null, 2));
  process.exitCode = 2;
} else if (progressTiming) {
  runWithProgressTiming(commandArgs)
    .catch(() => {
      console.log(JSON.stringify({
        ok: false,
        error: "preview-summary-failed",
        errorName: "PreviewSummaryError",
      }, null, 2));
      process.exitCode = 1;
    });
} else {
  runSyncSummary(commandArgs);
}

function runSyncSummary(commandArgs) {
  try {
    const output = execFileSync(commandArgs[0], commandArgs.slice(1), {
      encoding: "utf8",
      env: previewChildEnv(),
      maxBuffer: 100 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    console.log(JSON.stringify(buildSafeSummary(JSON.parse(output)), null, 2));
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      error: "preview-summary-failed",
      errorName: error instanceof Error ? error.name : "UnknownError",
    }, null, 2));
    process.exitCode = 1;
  }
}

async function runWithProgressTiming(commandArgs) {
  const startedAtMs = Date.now();
  const events = [];
  let stdout = "";
  let stderrTail = "";
  const child = spawn(commandArgs[0], commandArgs.slice(1), {
    env: previewChildEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderrTail += chunk;
    const lines = stderrTail.split(/\r?\n/u);
    stderrTail = lines.pop() ?? "";
    for (const line of lines) {
      const event = safeProgressEvent(line, startedAtMs);
      if (event) {
        events.push(event);
      }
    }
  });
  const exitCode = await new Promise((resolve) => {
    child.on("close", resolve);
  });
  const parsed = JSON.parse(stdout);
  const summary = buildSafeSummary(parsed);
  console.log(JSON.stringify({
    ...summary,
    exitCode,
    durationMs: Date.now() - startedAtMs,
    progressTiming: summarizeProgressTiming(events),
  }, null, 2));
}

function previewChildEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => {
      const normalizedKey = key.toUpperCase();
      return previewChildEnvAllowlist.has(normalizedKey) ||
        previewChildDynamicEnvPatterns.some((pattern) => pattern.test(normalizedKey));
    }),
  );
}

function buildSafeSummary(parsed) {
  const assetRows = (parsed.assets?.groups ?? []).flatMap((group) => group.assets ?? []);
  return {
      ok: true,
      sweepMode: parsed.summary?.sweepMode,
      hasDestinationChain: Object.prototype.hasOwnProperty.call(parsed.summary ?? {}, "destinationChainId"),
      requestedChainCount: parsed.summary?.requestedChainCount,
      completedChainCount: parsed.summary?.completedChainCount,
      failedChainCount: parsed.summary?.failedChainCount,
      uncoveredChainCount: parsed.summary?.uncoveredChainCount,
      executableStepCount: parsed.summary?.executableStepCount,
      blockedCount: parsed.summary?.blockedCount,
      assetTotalCount: parsed.assets?.totalCount,
      defaultSelectedCount: parsed.assets?.defaultSelectedCount,
      selectedExecutableCount: assetRows.filter((row) => row.status === "executable" && row.selected === true).length,
      selectedBlockedCount: assetRows.filter((row) => row.status === "blocked" && row.selected === true).length,
      unselectedBlockedCount: assetRows.filter((row) => row.status === "blocked" && row.selected === false).length,
      recommendedActionPresent: typeof parsed.summary?.recommendedAction === "string",
      expectedResultPresent: typeof parsed.summary?.expectedResult === "string",
      estimatedFeeTotalUsd: safeDecimalString(parsed.summary?.fees?.estimatedTotalUsd),
      maxFeePerOperationUsd: safeDecimalString(parsed.summary?.fees?.maxAllowedPerOperationUsd),
      sweepDustServiceFeeUsd: safeDecimalString(parsed.summary?.fees?.sweepDustServiceFeeUsd),
      topSkipReasons: Array.isArray(parsed.summary?.topSkipReasons) ? parsed.summary.topSkipReasons : [],
      blockedDiagnosticDetails: safeBlockedDiagnosticDetails(parsed.summary?.blockedDiagnosticDetails),
      blockedReasonGroups: safeBlockedReasonGroups(parsed.summary?.blockedReasonGroups),
  };
}

function safeDecimalString(value) {
  return typeof value === "string" && /^\d+(?:\.\d+)?$/u.test(value) ? value : undefined;
}

function safeBlockedReasonGroups(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const entries = [];
  for (const [group, count] of Object.entries(value)) {
    if (!isSafeBlockedReasonGroup(group) || !safeNonNegativeInteger(count)) {
      continue;
    }
    entries.push([group, count]);
  }
  return entries.length > 0
    ? Object.fromEntries(entries.sort(([left], [right]) => left.localeCompare(right)))
    : null;
}

function isSafeBlockedReasonGroup(value) {
  return [
    "unsafeGoPlus",
    "noLiquidityEvidence",
    "rawBalanceUnavailable",
    "noQuote",
    "policyOrCaps",
    "gasReserveProtected",
    "notProfitable",
    "execution",
    "unsupported",
  ].includes(value);
}

function safeBlockedDiagnosticDetails(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const groups = [];
  for (const [group, buckets] of Object.entries(value)) {
    if (!isSafeBlockedDiagnosticDetailGroup(group) || !buckets || typeof buckets !== "object" || Array.isArray(buckets)) {
      continue;
    }
    const safeBuckets = new Map();
    for (const [bucket, count] of Object.entries(buckets)) {
      const safeBucket = safeBlockedDiagnosticDetailBucket(group, bucket);
      if (!safeBucket || !safeNonNegativeInteger(count)) {
        continue;
      }
      safeBuckets.set(safeBucket, (safeBuckets.get(safeBucket) ?? 0) + count);
    }
    if (safeBuckets.size > 0) {
      groups.push([
        group,
        Object.fromEntries([...safeBuckets.entries()].sort(([left], [right]) => left.localeCompare(right))),
      ]);
    }
  }
  return groups.length > 0
    ? Object.fromEntries(groups.sort(([left], [right]) => left.localeCompare(right)))
    : null;
}

function isSafeBlockedDiagnosticDetailGroup(value) {
  return [
    "noQuote",
    "agentWalletQuoteCommandFailureShape",
    "agentWalletQuoteFailureShape",
    "agentWalletQuoteParseShape",
  ].includes(value);
}

function safeBlockedDiagnosticDetailBucket(group, value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 160) {
    return undefined;
  }
  if (group === "noQuote") {
    return /^[a-zA-Z][a-zA-Z0-9]{0,79}$/u.test(value) ? value : undefined;
  }
  if (group === "agentWalletQuoteFailureShape") {
    return value === "quote_handle_missing_without_value_shape" ? value : undefined;
  }
  if (group === "agentWalletQuoteCommandFailureShape") {
    return /^exit\.(?:zero|positive|negative|non_integer|missing)\.public_code\.(?:absent|liquidity_unavailable|[A-Z][A-Z0-9_]{1,63})$/u.test(value)
      ? value
      : undefined;
  }
  if (group === "agentWalletQuoteParseShape") {
    return safeAgentWalletQuoteParseShapeBucket(value);
  }
  return undefined;
}

function safeAgentWalletQuoteParseShapeBucket(value) {
  const dot = value.indexOf(".");
  if (dot <= 0) {
    return undefined;
  }
  const field = safeAgentWalletQuoteParseField(value.slice(0, dot));
  const shape = safeAgentWalletQuoteParseShape(value.slice(dot + 1));
  return field && shape ? `${field}.${shape}` : undefined;
}

function safeAgentWalletQuoteParseField(value) {
  if (isUnsafeAgentWalletDiagnosticKey(value)) {
    return "unsafe-payload-key";
  }
  return /^(?:allQuotes|destAsset|destAssetAmount|destChainId|estimatedFeesUsd|feeData(?:\.[a-zA-Z0-9_-]{1,32})?(?:\.(?:amount|asset|usd))?|gasIncludedBreakdown(?:\.[a-zA-Z0-9_-]{1,64})?|minDestAssetAmount|networkFee(?:\.(?:amount|symbol|usd))?|quoteEconomicsBinding|slippage|srcAsset|srcAssetAmount|srcChainId|strategy)$/u.test(value)
    ? value
    : undefined;
}

function safeAgentWalletQuoteParseShape(value) {
  const objectKeysPrefix = "object.keys.";
  if (value.startsWith(objectKeysPrefix)) {
    const key = value.slice(objectKeysPrefix.length);
    const safeKey = safeAgentWalletQuoteParseObjectKeys(key);
    return safeKey ? `${objectKeysPrefix}${safeKey}` : undefined;
  }
  return /^(?:array\.count\.(?:0|1-4|5-16|>16)|boolean|null|number|object(?:\.keys\.[a-zA-Z0-9._-]{1,120})?|string(?:\.[a-zA-Z0-9._-]{1,120})?|undefined)$/u.test(value)
    ? value
    : undefined;
}

function safeAgentWalletQuoteParseObjectKeys(value) {
  const safeParts = [];
  for (const part of value.split("_")) {
    if (part.length === 0 || part.length > 64 || !/^[a-zA-Z0-9.-]+$/u.test(part)) {
      return undefined;
    }
    const safePart = isUnsafeAgentWalletDiagnosticKey(part) ? "unsafe-payload-key" : part;
    if (safeParts[safeParts.length - 1] !== safePart) {
      safeParts.push(safePart);
    }
  }
  const safeValue = safeParts.join("_");
  return safeValue.length > 0 && safeValue.length <= 120 ? safeValue : undefined;
}

function isUnsafeAgentWalletDiagnosticKey(value) {
  const normalized = value.replace(/[^a-z0-9]/giu, "").toLowerCase();
  return [
    "authorization",
    "authorizationlist",
    "calldata",
    "call",
    "calls",
    "data",
    "duplicatequoteid",
    "permit",
    "pollingid",
    "providerrequest",
    "quoteid",
    "rawdiagnostic",
    "rawdiagnostics",
    "recipient",
    "selectedquote",
    "spender",
    "target",
    "to",
    "tokenaddress",
    "transactionhash",
    "transactionid",
    "transactionrequest",
    "txhash",
    "useroperation",
    "value",
  ].includes(normalized);
}

function safeNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function safeProgressEvent(line, startedAtMs) {
  try {
    const parsed = JSON.parse(line);
    if (!parsed || typeof parsed !== "object" || typeof parsed.stage !== "string") {
      return undefined;
    }
    return {
      tMs: Date.now() - startedAtMs,
      stage: safeStage(parsed.stage),
      completedSourceChainCount: safeInteger(parsed.completedSourceChainCount),
      totalSourceChainCount: safeInteger(parsed.totalSourceChainCount),
      completedCandidateCount: safeInteger(parsed.completedCandidateCount),
      totalCandidateCount: safeInteger(parsed.totalCandidateCount),
    };
  } catch {
    return undefined;
  }
}

function summarizeProgressTiming(events) {
  const byStage = new Map();
  for (const event of events) {
    const current = byStage.get(event.stage) ?? {
      firstMs: event.tMs,
      lastMs: event.tMs,
      eventCount: 0,
    };
    current.lastMs = event.tMs;
    current.eventCount += 1;
    for (const key of [
      "completedSourceChainCount",
      "totalSourceChainCount",
      "completedCandidateCount",
      "totalCandidateCount",
    ]) {
      if (event[key] !== undefined) {
        current[key] = event[key];
      }
    }
    byStage.set(event.stage, current);
  }
  return Object.fromEntries([...byStage.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function safeStage(stage) {
  return /^[a-z_]{1,32}$/u.test(stage) ? stage : "unknown";
}

function safeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
