import { SweepDustError } from "../domain/errors.js";
import {
  parseAgentWalletQuoteStrategy,
  type AgentWalletQuoteStrategy,
} from "../agentWallet/quoteStrategy.js";
import { MAX_DECIMAL_STRING_LENGTH, isBoundedUnsignedDecimalString } from "../domain/decimal.js";
import type { HexAddress, SweepMode, TokenFilter, UsdAmountString } from "../domain/types.js";
import { compareDecimalStrings } from "../planner/profitability.js";
import {
  assertSupportedChainId,
  assertSupportedChainIds,
  parseSupportedChainId,
  parseSupportedSourceChainSelection,
  SUPPORTED_CHAIN_IDS,
} from "./supportedChains.js";
import {
  areNativeTokenSymbolsEquivalentForChain,
  normalizeDestinationTokenAddress,
  supportedChainById,
} from "./chains.js";
import { DEFAULT_MAX_SLIPPAGE_PERCENT, DEFAULT_SLIPPAGE_PERCENT } from "./slippage.js";
import { MAX_DUST_USD_PER_TOKEN } from "./sweepSafetyLimits.js";
import { parseTokenFilterList } from "./tokenFilters.js";

export interface CliOptions {
  execute: boolean;
  preflight: boolean;
  quoteOnly: boolean;
  inventoryParity: boolean;
  dryRun: boolean;
  waitForMfa: boolean;
  demoAccount: boolean;
  liveScan: boolean;
  includeRaw: boolean;
  progressJsonl: boolean;
  summaryOnly: boolean;
  executionConsent: boolean;
  sweepMode: SweepMode;
  sourceChainIds: number[];
  destinationChainId?: number;
  destinationToken?: HexAddress | "native" | string;
  destinationSymbol?: string;
  minDustUsdPerToken: UsdAmountString;
  maxDustUsdPerToken: UsdAmountString;
  minNetProfitUsd: UsdAmountString;
  maxTotalSweepUsd: UsdAmountString;
  maxGasAndFeesUsd: UsdAmountString;
  maxTotalFeesUsd: UsdAmountString;
  allowUneconomicSwaps: boolean;
  nativeGasReserveUsd: UsdAmountString;
  nativeMinBridgeUsd: UsdAmountString;
  destinationNativeTargetUsd: UsdAmountString;
  nativeSweepPercent: UsdAmountString;
  slippagePercent: UsdAmountString;
  maxSlippagePercent: UsdAmountString;
  quoteStrategy: AgentWalletQuoteStrategy;
  riskMode: "safe-only" | "include-unknown";
  includeTokens: TokenFilter[];
  ignoreTokens: TokenFilter[];
  statePath: string;
  auditLogPath: string;
  jobLogPath: string;
  sqlitePath: string;
}

const preflightSourceChainFallback = SUPPORTED_CHAIN_IDS;
const booleanCliFlags = new Set([
  "--execute",
  "--preflight",
  "--inventory-parity",
  "--quote",
  "--dry-run",
  "--demo-account",
  "--wait-for-mfa",
  "--live-scan",
  "--include-raw",
  "--progress-jsonl",
  "--summary-only",
  "--yes-i-understand-this-executes-real-swaps",
]);
const valueCliFlags = new Set([
  "--source-chains",
  "--sweep-mode",
  "--destination-chain",
  "--destination-chain-id",
  "--destination-token",
  "--destination-symbol",
  "--min-dust-usd",
  "--max-dust-usd",
  "--min-net-usd",
  "--max-total-usd",
  "--max-fee-per-operation-usd",
  "--max-fee-per-transaction-usd",
  "--max-fees-usd",
  "--max-total-fees-usd",
  "--allow-uneconomic-swaps",
  "--native-gas-reserve-usd",
  "--native-min-bridge-usd",
  "--destination-native-target-usd",
  "--native-sweep-percent",
  "--slippage-percent",
  "--max-slippage-percent",
  "--max-slippage",
  "--quote-strategy",
  "--risk-mode",
  "--include-tokens",
  "--ignore-tokens",
  "--state-path",
  "--audit-log-path",
  "--job-log-path",
  "--sqlite-path",
]);

export function parseCliOptions(
  argv: string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): CliOptions {
  assertKnownCliArguments(argv);
  assertCliAliasGroupNotCombined(argv, ["--destination-chain", "--destination-chain-id"]);
  assertCliAliasGroupNotCombined(argv, [
    "--max-fee-per-operation-usd",
    "--max-fee-per-transaction-usd",
    "--max-fees-usd",
  ]);
  assertCliAliasGroupNotCombined(argv, ["--max-slippage-percent", "--max-slippage"]);
  const execute = hasFlag(argv, "--execute");
  const preflight = hasFlag(argv, "--preflight");
  const inventoryParity = hasFlag(argv, "--inventory-parity");
  const quoteOnly = hasFlag(argv, "--quote") || inventoryParity;
  const dryRun = hasFlag(argv, "--dry-run");
  const demoAccount = hasFlag(argv, "--demo-account");

  if (dryRun && execute) {
    throw incompatibleFlags("--dry-run", "--execute");
  }

  if (quoteOnly && execute) {
    throw incompatibleFlags(inventoryParity ? "--inventory-parity" : "--quote", "--execute");
  }

  if (preflight && execute) {
    throw incompatibleFlags("--preflight", "--execute");
  }

  if (execute && demoAccount) {
    throw new SweepDustError(
      "--demo-account cannot be used with --execute.",
      "INVARIANT_FAILED",
      { flags: ["--demo-account", "--execute"] },
    );
  }

  const sourceChainIds = chainListArg(
    argv,
    env,
    "--source-chains",
    preflight ? preflightSourceChainFallback : [],
  );
  if (!preflight && sourceChainIds.length === 0) {
    throw new SweepDustError("Source chain scope is required. Use --source-chains <chain> or explicit all.", "INVARIANT_FAILED", {
      flag: "--source-chains",
      env: envNameForFlag("--source-chains"),
    });
  }
  const sweepMode = sweepModeArg(argv, env, { required: true });
  const destinationChainId = sweepMode === "single-destination"
    ? chainIdAliasArg(argv, env, ["--destination-chain", "--destination-chain-id"], {
      required: true,
    })
    : undefined;
  if (sweepMode === "per-chain-native" && destinationCliValuePresent(argv)) {
    throw new SweepDustError("per-chain-native sweep must not include destination CLI settings", "INVARIANT_FAILED", {
      sweepMode,
      flags: ["--destination-chain", "--destination-symbol"],
    });
  }
  assertSupportedChainIds(sourceChainIds, "--source-chains");
  if (destinationChainId !== undefined) {
    assertSupportedChainId(destinationChainId, "--destination-chain");
  }
  const expectedDestinationSymbol = destinationChainId !== undefined
    ? supportedChainById(destinationChainId)?.nativeTokenSymbol
    : undefined;
  const destinationTarget = destinationChainId !== undefined && expectedDestinationSymbol !== undefined
    ? destinationTokenAndSymbolArgs(argv, env, destinationChainId, expectedDestinationSymbol)
    : undefined;
  const destinationToken = destinationTarget?.destinationToken;
  const destinationSymbol = destinationTarget?.destinationSymbol;
  const maxSlippagePercent = percentAliasArg(
    argv,
    env,
    ["--max-slippage-percent", "--max-slippage"],
    DEFAULT_MAX_SLIPPAGE_PERCENT,
    "10",
  );
  const defaultSlippagePercent = compareDecimalStrings(DEFAULT_SLIPPAGE_PERCENT, maxSlippagePercent) <= 0
    ? DEFAULT_SLIPPAGE_PERCENT
    : maxSlippagePercent;
  const slippagePercent = percentArg(
    argv,
    env,
    "--slippage-percent",
    defaultSlippagePercent,
    "10",
  );
  if (compareDecimalStrings(maxSlippagePercent, slippagePercent) < 0) {
    throw new SweepDustError("Invalid max slippage CLI argument", "INVARIANT_FAILED", {
      flag: "--max-slippage-percent",
      value: maxSlippagePercent,
      min: slippagePercent,
    });
  }

  return {
    execute,
    preflight,
    quoteOnly,
    inventoryParity,
    dryRun,
    waitForMfa: hasFlag(argv, "--wait-for-mfa"),
    demoAccount,
    liveScan: hasFlag(argv, "--live-scan"),
    includeRaw: hasFlag(argv, "--include-raw"),
    progressJsonl: hasFlag(argv, "--progress-jsonl"),
    summaryOnly: hasFlag(argv, "--summary-only"),
    executionConsent: hasFlag(argv, "--yes-i-understand-this-executes-real-swaps"),
    sweepMode,
    sourceChainIds,
    ...(destinationChainId !== undefined ? { destinationChainId } : {}),
    ...(destinationToken !== undefined ? { destinationToken } : {}),
    ...(destinationSymbol !== undefined
      ? { destinationSymbol }
      : {}),
    minDustUsdPerToken: decimalArg(argv, env, "--min-dust-usd", "0"),
    maxDustUsdPerToken: cappedDecimalArg(
      argv,
      env,
      "--max-dust-usd",
      "100",
      MAX_DUST_USD_PER_TOKEN,
    ),
    minNetProfitUsd: decimalArg(argv, env, "--min-net-usd", "0"),
    maxTotalSweepUsd: decimalArg(argv, env, "--max-total-usd", "10000"),
    maxGasAndFeesUsd: decimalAliasGroupArg(
      argv,
      env,
      ["--max-fee-per-operation-usd", "--max-fee-per-transaction-usd", "--max-fees-usd"],
      "1",
    ),
    maxTotalFeesUsd: cappedDecimalArg(
      argv,
      env,
      "--max-total-fees-usd",
      "10",
      "100",
    ),
    allowUneconomicSwaps: booleanValueArg(argv, env, "--allow-uneconomic-swaps", false),
    nativeGasReserveUsd: decimalArg(argv, env, "--native-gas-reserve-usd", "0.50"),
    nativeMinBridgeUsd: decimalArg(argv, env, "--native-min-bridge-usd", "0"),
    destinationNativeTargetUsd: decimalArg(argv, env, "--destination-native-target-usd", "0"),
    nativeSweepPercent: percentArg(argv, env, "--native-sweep-percent", "100", "100"),
    slippagePercent,
    maxSlippagePercent,
    quoteStrategy: parseAgentWalletQuoteStrategy(
      stringArg(argv, env, "--quote-strategy", "provider-default"),
      "--quote-strategy",
    ),
    riskMode: riskModeArg(argv, env),
    includeTokens: tokenFiltersArg(argv, env, "--include-tokens"),
    ignoreTokens: tokenFiltersArg(argv, env, "--ignore-tokens"),
    statePath: stringArg(argv, env, "--state-path", ".sweep-dust/state.json"),
    auditLogPath: stringArg(argv, env, "--audit-log-path", ".sweep-dust/audit.jsonl"),
    jobLogPath: stringArg(argv, env, "--job-log-path", ".sweep-dust/jobs.jsonl"),
    sqlitePath: stringArg(argv, env, "--sqlite-path", ".sweep-dust/state.sqlite"),
  };
}

function destinationCliValuePresent(argv: string[]): boolean {
  return argValue(argv, "--destination-chain") !== undefined ||
    argValue(argv, "--destination-chain-id") !== undefined ||
    argValue(argv, "--destination-token") !== undefined ||
    argValue(argv, "--destination-symbol") !== undefined;
}

function destinationTokenAndSymbolArgs(
  argv: string[],
  env: NodeJS.ProcessEnv,
  destinationChainId: number,
  expectedNativeSymbol: string,
): {
  destinationToken: HexAddress | "native" | string;
  destinationSymbol?: string;
} {
  const rawTokenValue = argValue(argv, "--destination-token") ?? env[envNameForFlag("--destination-token")];
  const rawSymbolValue = argValue(argv, "--destination-symbol") ?? env[envNameForFlag("--destination-symbol")];
  const trimmedSymbol = rawSymbolValue?.trim();
  if (trimmedSymbol !== undefined && trimmedSymbol.length > 0 && !/^[A-Za-z0-9._-]{1,32}$/u.test(trimmedSymbol)) {
    throw new SweepDustError("Invalid --destination-symbol CLI argument", "INVARIANT_FAILED", {
      flag: "--destination-symbol",
    });
  }

  if (rawTokenValue === undefined || rawTokenValue.trim() === "") {
    return {
      destinationToken: "native",
      destinationSymbol: destinationSymbolArg(argv, env, destinationChainId, expectedNativeSymbol),
    };
  }

  const trimmedToken = rawTokenValue.trim();
  const normalizedToken = normalizeDestinationTokenAddress(trimmedToken);
  if (normalizedToken === "native") {
    if (trimmedSymbol !== undefined && trimmedSymbol !== "") {
      if (!areNativeTokenSymbolsEquivalentForChain(destinationChainId, trimmedSymbol, expectedNativeSymbol)) {
        throw new SweepDustError(
          "--destination-symbol must match the selected destination chain native token",
          "INVARIANT_FAILED",
          {
            flag: "--destination-symbol",
            destinationChainId,
            expectedSymbol: expectedNativeSymbol,
          },
        );
      }
    }
    return {
      destinationToken: "native",
      destinationSymbol: expectedNativeSymbol,
    };
  }

  if (normalizedToken !== undefined) {
    return {
      destinationToken: normalizedToken,
      ...(trimmedSymbol ? { destinationSymbol: trimmedSymbol } : {}),
    };
  }

  if (!/^[A-Za-z0-9._-]{1,32}$/u.test(trimmedToken)) {
    throw new SweepDustError("Invalid --destination-token CLI argument", "INVARIANT_FAILED", {
      flag: "--destination-token",
    });
  }

  if (areNativeTokenSymbolsEquivalentForChain(destinationChainId, trimmedToken, expectedNativeSymbol)) {
    if (trimmedSymbol && !areNativeTokenSymbolsEquivalentForChain(destinationChainId, trimmedSymbol, expectedNativeSymbol)) {
      throw new SweepDustError(
        "--destination-symbol must match the selected destination chain native token",
        "INVARIANT_FAILED",
        {
          flag: "--destination-symbol",
          destinationChainId,
          expectedSymbol: expectedNativeSymbol,
        },
      );
    }
    return {
      destinationToken: "native",
      destinationSymbol: expectedNativeSymbol,
    };
  }

  if (trimmedSymbol && trimmedSymbol.toUpperCase() !== trimmedToken.toUpperCase()) {
    throw new SweepDustError(
      "--destination-symbol must match --destination-token when both specify a symbol",
      "INVARIANT_FAILED",
      { flag: "--destination-symbol" },
    );
  }

  return {
    destinationToken: trimmedToken,
    destinationSymbol: trimmedSymbol || trimmedToken,
  };
}

function destinationSymbolArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  destinationChainId: number,
  expectedSymbol: string,
): string {
  const rawValue = argValue(argv, "--destination-symbol") ?? env[envNameForFlag("--destination-symbol")];
  if (rawValue === undefined || rawValue.trim() === "") {
    throw new SweepDustError("Missing required CLI argument --destination-symbol", "INVARIANT_FAILED", {
      flag: "--destination-symbol",
      env: envNameForFlag("--destination-symbol"),
    });
  }
  const value = rawValue.trim();
  if (value.toUpperCase() !== expectedSymbol.toUpperCase()) {
    throw new SweepDustError(
      "--destination-symbol must match the selected destination chain native token",
      "INVARIANT_FAILED",
      {
        flag: "--destination-symbol",
        destinationChainId,
        expectedSymbol,
      },
    );
  }
  return expectedSymbol;
}

function assertKnownCliArguments(argv: string[]): void {
  const seen = new Set<string>();
  for (let index = 2; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (!booleanCliFlags.has(argument) && !valueCliFlags.has(argument)) {
      throw new SweepDustError("Unknown CLI argument", "INVARIANT_FAILED", {
        argument: argument.startsWith("--") ? argument : "[positional]",
      });
    }
    if (seen.has(argument)) {
      throw new SweepDustError("Duplicate CLI argument", "INVARIANT_FAILED", { flag: argument });
    }
    seen.add(argument);
    if (!valueCliFlags.has(argument)) {
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new SweepDustError("Missing CLI argument value", "INVARIANT_FAILED", { flag: argument });
    }
    index += 1;
  }
}

function assertCliAliasGroupNotCombined(argv: string[], flags: readonly string[]): void {
  const presentFlags = flags.filter((flag) => argv.includes(flag));
  if (presentFlags.length > 1) {
    throw new SweepDustError("Conflicting CLI argument aliases", "INVARIANT_FAILED", {
      flags: presentFlags,
    });
  }
}

function riskModeArg(argv: string[], env: NodeJS.ProcessEnv): "safe-only" | "include-unknown" {
  const value = (argValue(argv, "--risk-mode") ?? env["SWEEP_DUST_RISK_MODE"] ?? "safe-only").trim();
  if (value === "safe-only" || value === "include-unknown") {
    return value;
  }
  throw new SweepDustError(
    "--risk-mode must be safe-only or include-unknown",
    "INVARIANT_FAILED",
    { flag: "--risk-mode" },
  );
}

function sweepModeArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  options: { required?: boolean } = {},
): SweepMode {
  const rawValue = argValue(argv, "--sweep-mode") ?? env[envNameForFlag("--sweep-mode")];
  if (rawValue === undefined) {
    if (options.required) {
      throw new SweepDustError(
        "--sweep-mode is required for CLI Preview and execute routes",
        "INVARIANT_FAILED",
        {
          flag: "--sweep-mode",
          env: envNameForFlag("--sweep-mode"),
        },
      );
    }
    return "single-destination";
  }
  const value = rawValue.trim();
  if (value === "single-destination" || value === "per-chain-native") {
    return value;
  }
  throw new SweepDustError(
    "--sweep-mode must be single-destination or per-chain-native",
    "INVARIANT_FAILED",
    { flag: "--sweep-mode" },
  );
}

function tokenFiltersArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flag: "--include-tokens" | "--ignore-tokens",
): TokenFilter[] {
  return parseTokenFilterList(argValue(argv, flag) ?? env[envNameForFlag(flag)], flag);
}

export function assertExecutionConsent(options: CliOptions): void {
  if (!options.execute || options.executionConsent) {
    return;
  }

  throw new SweepDustError(
    "Real swap execution requires --yes-i-understand-this-executes-real-swaps.",
    "INVARIANT_FAILED",
    {
      flag: "--yes-i-understand-this-executes-real-swaps",
      reason: "This command can create real MetaMask Agent Wallet swap approvals and transactions.",
    },
  );
}

function incompatibleFlags(a: string, b: string): SweepDustError {
  return new SweepDustError(`${a} cannot be combined with ${b}.`, "INVARIANT_FAILED", {
    flags: [a, b],
  });
}

function hasFlag(argv: string[], flag: string): boolean {
  return argv.includes(flag);
}

function stringArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flag: string,
  fallback: string,
): string {
  return argValue(argv, flag) ?? env[envNameForFlag(flag)] ?? fallback;
}

function booleanValueArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flag: string,
  fallback: boolean,
): boolean {
  const value = argValue(argv, flag) ?? env[envNameForFlag(flag)];
  if (value === undefined) {
    return fallback;
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  throw new SweepDustError("Invalid boolean CLI argument", "INVARIANT_FAILED", {
    flag,
    value,
  });
}

function aliasValue(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flags: readonly string[],
  fallback: string,
): { value: string; flag: string } {
  for (const flag of flags) {
    const value = argValue(argv, flag);
    if (value !== undefined) {
      return { value, flag };
    }
  }
  const envValues = flags
    .map((flag) => ({ flag, envName: envNameForFlag(flag), value: env[envNameForFlag(flag)] }))
    .filter((item): item is { flag: string; envName: string; value: string } => item.value !== undefined);
  const distinctEnvValues = new Set(envValues.map((item) => item.value));
  if (distinctEnvValues.size > 1) {
    throw new SweepDustError("Conflicting CLI environment aliases", "INVARIANT_FAILED", {
      env: envValues.map((item) => item.envName),
    });
  }
  const firstEnvValue = envValues[0];
  return firstEnvValue
    ? { value: firstEnvValue.value, flag: firstEnvValue.flag }
    : { value: fallback, flag: flags[0] ?? "[unknown]" };
}

function decimalArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flag: string,
  fallback: string,
): UsdAmountString {
  const value = stringArg(argv, env, flag, fallback);
  if (!isBoundedUnsignedDecimalString(value)) {
    throw new SweepDustError("Invalid decimal CLI argument", "INVARIANT_FAILED", {
      flag,
      value,
      maxLength: MAX_DECIMAL_STRING_LENGTH,
    });
  }
  return value;
}

function cappedDecimalArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flag: string,
  fallback: string,
  max: string,
): UsdAmountString {
  const value = decimalArg(argv, env, flag, fallback);
  if (compareDecimalStrings(value, max) > 0) {
    throw new SweepDustError("Decimal CLI argument exceeds safety ceiling", "INVARIANT_FAILED", {
      flag,
      max,
    });
  }
  return value;
}

function decimalAliasGroupArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flags: readonly string[],
  fallback: string,
): UsdAmountString {
  const { value, flag } = aliasValue(argv, env, flags, fallback);
  if (!isBoundedUnsignedDecimalString(value)) {
    throw new SweepDustError("Invalid decimal CLI argument", "INVARIANT_FAILED", {
      flag,
      value,
      maxLength: MAX_DECIMAL_STRING_LENGTH,
    });
  }
  return value;
}

function percentAliasArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flags: readonly string[],
  fallback: string,
  max: string,
): UsdAmountString {
  const { value, flag } = aliasValue(argv, env, flags, fallback);
  if (!isBoundedUnsignedDecimalString(value)) {
    throw new SweepDustError("Invalid decimal CLI argument", "INVARIANT_FAILED", {
      flag,
      value,
      maxLength: MAX_DECIMAL_STRING_LENGTH,
    });
  }
  if (compareDecimalStrings(value, max) > 0) {
    throw new SweepDustError("Invalid percent CLI argument", "INVARIANT_FAILED", {
      flag,
      value,
      max,
    });
  }
  return value;
}

function percentArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flag: string,
  fallback: string,
  max: string,
): UsdAmountString {
  const value = decimalArg(argv, env, flag, fallback);
  if (compareDecimalStrings(value, max) > 0) {
    throw new SweepDustError("Invalid percent CLI argument", "INVARIANT_FAILED", {
      flag,
      value,
      max,
    });
  }
  return value;
}

function chainIdArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flag: string,
  options: { fallback: number; required?: boolean },
): number {
  const value = argValue(argv, flag) ?? env[envNameForFlag(flag)];
  if (!value) {
    if (options.required) {
      throw new SweepDustError("Missing required CLI argument", "INVARIANT_FAILED", {
        flag,
        env: envNameForFlag(flag),
      });
    }
    return options.fallback;
  }
  return parseSupportedChainId(value, flag);
}

function chainIdAliasArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flags: readonly string[],
  options: { fallback?: number; required?: boolean },
): number {
  const { value, flag } = aliasValue(argv, env, flags, "");
  if (!value) {
    if (options.required) {
      const primaryFlag = flags[0] ?? "--destination-chain";
      throw new SweepDustError("Missing required CLI argument", "INVARIANT_FAILED", {
        flag: primaryFlag,
        env: envNameForFlag(primaryFlag),
      });
    }
    if (options.fallback === undefined) {
      const primaryFlag = flags[0] ?? "--destination-chain";
      throw new SweepDustError("Missing required CLI argument", "INVARIANT_FAILED", {
        flag: primaryFlag,
        env: envNameForFlag(primaryFlag),
      });
    }
    return options.fallback;
  }
  return parseSupportedChainId(value, flag);
}

function chainListArg(
  argv: string[],
  env: NodeJS.ProcessEnv,
  flag: string,
  fallback: number[],
): number[] {
  const value = argValue(argv, flag) ?? env[envNameForFlag(flag)];
  if (!value) {
    return [...fallback];
  }

  const chains = value.split(",").map((part) => part.trim());
  try {
    return parseSupportedSourceChainSelection(chains, fallback, flag);
  } catch (error) {
    if (error instanceof SweepDustError) {
      throw error;
    }
    throw new SweepDustError("Invalid chain list CLI argument", "INVARIANT_FAILED", {
      flag,
      value,
    });
  }
}

function argValue(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function envNameForFlag(flag: string): string {
  return `SWEEP_DUST_${flag.replace(/^--/, "").replace(/-/g, "_").toUpperCase()}`;
}
