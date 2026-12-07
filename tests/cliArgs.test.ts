import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  assertExecutionConsent,
  parseCliOptions,
} from "../src/config/cliArgs.js";
import { cliPipelineSettings } from "../src/config/cliPipelineSettings.js";
import { SUPPORTED_CHAINS } from "../src/config/chains.js";
import { SUPPORTED_CHAIN_IDS } from "../src/config/supportedChains.js";
import { SweepDustError } from "../src/domain/errors.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

const singleDestinationMode = ["--sweep-mode", "single-destination"] as const;
const repositoryRoot = process.cwd();
const safeCliCwd = mkdtempSync(join(tmpdir(), "sweep-cli-args-"));
const tsxCliPath = resolve(repositoryRoot, "node_modules/tsx/dist/cli.mjs");
const mainCliPath = resolve(repositoryRoot, "src/index.ts");

describe("parseCliOptions", () => {
  it.each(["--help", "-h"])(
    "prints main CLI help for %s before parsing execute flags or accessing Agent Wallet",
    (helpFlag) => {
      const result = spawnSync(process.execPath, [
        tsxCliPath,
        mainCliPath,
        "--execute",
        helpFlag,
      ], {
        cwd: safeCliCwd,
        env: safeTestEnv({
          MM_CLI_PATH: "C:\\definitely-missing\\mm.cmd",
          SWEEP_DUST_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
        }),
        encoding: "utf8",
        timeout: 5_000,
      });

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("Usage: npm.cmd run start:cli");
      expect(result.stdout).toContain("--destination-chain-id <id|alias>");
      expect(result.stdout).toContain("--max-fee-per-transaction-usd <amount>");
      expect(result.stdout).toContain("--max-slippage <percent>");
      expect(result.stdout).toContain("--progress-jsonl");
      expect(result.stdout).not.toContain("EXECUTE_REAL_SWAPS");
      expect(result.stdout).not.toContain("AGENT_WALLET");
    },
  );

  it("parses source chains, destination, thresholds, and output flags", () => {
    const options = parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--quote",
        ...singleDestinationMode,
        "--source-chains",
        "59144,42161",
        "--destination-chain",
        "59144",
        "--destination-symbol",
        "ETH",
        "--min-dust-usd",
        "0.05",
        "--max-dust-usd",
        "7.5",
        "--min-net-usd",
        "0",
        "--max-total-usd",
        "25",
        "--max-fees-usd",
        "4",
        "--native-gas-reserve-usd",
        "0.75",
        "--native-min-bridge-usd",
        "1.25",
        "--destination-native-target-usd",
        "10",
        "--native-sweep-percent",
        "50",
        "--slippage-percent",
        "0.75",
        "--max-slippage-percent",
        "5",
        "--include-raw",
        "--progress-jsonl",
        "--state-path",
        ".sweep-dust/custom-state.json",
        "--audit-log-path",
        ".sweep-dust/custom.jsonl",
        "--job-log-path",
        ".sweep-dust/jobs.jsonl",
        "--include-tokens",
        "59144:0x1789E0043623282D5DCC7F213D703C6D8BAfBB04",
        "--ignore-tokens",
        "42161:0x912ce59144191c1204e64559fe8253a0e49e6548",
      ],
      {},
    );

    expect(options).toMatchObject({
      execute: false,
      quoteOnly: true,
      sweepMode: "single-destination",
      sourceChainIds: [59144, 42161],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
      minDustUsdPerToken: "0.05",
      maxDustUsdPerToken: "7.5",
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "25",
      maxGasAndFeesUsd: "4",
      nativeGasReserveUsd: "0.75",
      nativeMinBridgeUsd: "1.25",
      destinationNativeTargetUsd: "10",
      nativeSweepPercent: "50",
      slippagePercent: "0.75",
      maxSlippagePercent: "5",
      includeRaw: true,
      progressJsonl: true,
      statePath: ".sweep-dust/custom-state.json",
      auditLogPath: ".sweep-dust/custom.jsonl",
      jobLogPath: ".sweep-dust/jobs.jsonl",
      includeTokens: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        },
      ],
      ignoreTokens: [
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        },
      ],
    });
  });

  it("emits bounded Preview progress JSONL to stderr when requested", () => {
    const result = spawnSync(process.execPath, [
      tsxCliPath,
      mainCliPath,
      "--dry-run",
      "--demo-account",
      "--sweep-mode",
      "per-chain-native",
      "--source-chains",
      "base",
      "--progress-jsonl",
    ], {
      cwd: safeCliCwd,
      env: safeTestEnv({
        MM_CLI_PATH: "C:\\definitely-missing\\mm.cmd",
        SWEEP_DUST_TOKEN_REGISTRY_PATH: resolve(repositoryRoot, "config/token-registry.json"),
      }),
      encoding: "utf8",
      timeout: 5_000,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"execute": false');
    expect(result.stderr).toContain('"type":"sweep_progress"');
    expect(result.stderr).toContain('"stage":"inventory"');
    expect(result.stderr).toContain('"stage":"complete"');
    expect(result.stderr).not.toMatch(/quote|0x[0-9a-f]{40}|calldata/iu);
  });

  it("parses explicit per-chain-native sweep mode", () => {
    const options = parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--quote",
        "--sweep-mode",
        "per-chain-native",
        "--source-chains",
        "59144",
      ],
      {},
    );

    expect(options.sweepMode).toBe("per-chain-native");
    expect(options.destinationChainId).toBeUndefined();
    expect(options.destinationSymbol).toBeUndefined();
  });

  it("rejects per-chain-native sweep mode with destination CLI settings", () => {
    expect(() => parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--quote",
        "--sweep-mode",
        "per-chain-native",
        "--source-chains",
        "59144",
        "--destination-chain",
        "59144",
      ],
      {},
    )).toThrow(/destination CLI settings/);
  });

  it("ignores stale destination env when per-chain-native is explicit", () => {
    const options = parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--quote",
        "--sweep-mode",
        "per-chain-native",
        "--source-chains",
        "59144",
      ],
      {
        SWEEP_DUST_DESTINATION_CHAIN: "linea",
        SWEEP_DUST_DESTINATION_SYMBOL: "ETH",
      },
    );

    expect(options.sweepMode).toBe("per-chain-native");
    expect(options.destinationChainId).toBeUndefined();
    expect(options.destinationSymbol).toBeUndefined();
  });

  it("rejects unknown sweep modes", () => {
    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--source-chains",
      "59144",
      "--destination-chain",
      "59144",
      "--sweep-mode",
      "hidden-base",
    ], {})).toThrow(/--sweep-mode/);
  });

  it("parses preflight mode without requiring execution consent", () => {
    const options = parseCliOptions([
      "node",
      "src/index.ts",
      "--preflight",
      "--summary-only",
      ...singleDestinationMode,
      "--destination-chain",
      "linea",
      "--destination-symbol",
      "ETH",
    ], {});

    expect(options.preflight).toBe(true);
    expect(options.summaryOnly).toBe(true);
    expect(options.execute).toBe(false);
    expect(options.destinationChainId).toBe(59144);
    expect(() => assertExecutionConsent(options)).not.toThrow();
  });

  it("requires explicit sweep mode and destination for single-destination preflight", () => {
    expect(() => parseCliOptions(["node", "src/index.ts", "--preflight"], {}))
      .toThrow(/--sweep-mode/);

    expect(() => parseCliOptions(["node", "src/index.ts", "--preflight", ...singleDestinationMode], {}))
      .toThrow(/Missing required CLI argument/);

    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--preflight",
      ...singleDestinationMode,
      "--destination-chain",
      "linea",
    ], {})).toThrow(/--destination-symbol/);
  });

  it("parses inventory parity mode as read-only quote mode", () => {
    const options = parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--inventory-parity",
        ...singleDestinationMode,
        "--source-chains",
        "59144",
        "--destination-chain",
        "optimism",
        "--destination-symbol",
        "ETH",
      ],
      {},
    );

    expect(options.inventoryParity).toBe(true);
    expect(options.execute).toBe(false);
    expect(options.quoteOnly).toBe(true);
    expect(() => assertExecutionConsent(options)).not.toThrow();
  });
  it("requires an explicit source chain scope outside preflight mode", () => {
    expect(() => parseCliOptions(["node", "src/index.ts", "--destination-chain", "linea"], {}))
      .toThrow(SweepDustError);
  });

  it("requires an explicit destination chain outside preflight mode", () => {
    expect(() => parseCliOptions(["node", "src/index.ts", "--source-chains", "base"], {}))
      .toThrow(SweepDustError);
    try {
      parseCliOptions(["node", "src/index.ts", "--source-chains", "base", ...singleDestinationMode], {});
      throw new Error("Expected missing destination chain to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(SweepDustError);
      expect((error as SweepDustError).details).toMatchObject({
        flag: "--destination-chain",
        env: "SWEEP_DUST_DESTINATION_CHAIN",
      });
    }
  });

  it("uses the same product defaults as the local preview UI", () => {
    const options = parseCliOptions(
      ["node", "src/index.ts", ...singleDestinationMode, "--source-chains", "base", "--destination-chain", "base", "--destination-symbol", "ETH"],
      {},
    );

    expect(options).toMatchObject({
      minDustUsdPerToken: "0",
      maxDustUsdPerToken: "100",
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "10000",
      maxGasAndFeesUsd: "1",
      maxTotalFeesUsd: "10",
      allowUneconomicSwaps: false,
      nativeGasReserveUsd: "0.50",
      slippagePercent: "0.5",
      maxSlippagePercent: "0.5",
    });
  });

  it("starts at 0.5 percent while preserving the visible maximum slippage", () => {
    const options = parseCliOptions(
      [
        "node",
        "src/index.ts",
        ...singleDestinationMode,
        "--source-chains",
        "base",
        "--destination-chain",
        "base",
        "--destination-symbol",
        "ETH",
        "--max-slippage-percent",
        "3",
      ],
      {},
    );

    expect(options.slippagePercent).toBe("0.5");
    expect(options.maxSlippagePercent).toBe("3");
  });

  it("uses a lower user maximum as the first slippage attempt", () => {
    const options = parseCliOptions(
      [
        "node",
        "src/index.ts",
        ...singleDestinationMode,
        "--source-chains",
        "base",
        "--destination-chain",
        "base",
        "--destination-symbol",
        "ETH",
        "--max-slippage-percent",
        "0.25",
      ],
      {},
    );

    expect(options.slippagePercent).toBe("0.25");
    expect(options.maxSlippagePercent).toBe("0.25");
  });

  it("accepts v3 slippage values above the old 5 percent cap", () => {
    const options = parseCliOptions(
      [
        "node",
        "src/index.ts",
        ...singleDestinationMode,
        "--source-chains",
        "base",
        "--destination-chain",
        "base",
        "--destination-symbol",
        "ETH",
        "--slippage-percent",
        "5.01",
        "--max-slippage-percent",
        "10",
      ],
      {},
    );

    expect(options.slippagePercent).toBe("5.01");
    expect(options.maxSlippagePercent).toBe("10");
  });

  it("uses environment fallbacks for product settings", () => {
    const options = parseCliOptions(["node", "src/index.ts"], {
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_SOURCE_CHAINS: "59144",
      SWEEP_DUST_DESTINATION_CHAIN: "42161",
      SWEEP_DUST_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_MIN_DUST_USD: "0.02",
      SWEEP_DUST_MAX_DUST_USD: "3",
      SWEEP_DUST_MIN_NET_USD: "0.10",
      SWEEP_DUST_MAX_TOTAL_USD: "9",
      SWEEP_DUST_MAX_FEES_USD: "1",
      SWEEP_DUST_NATIVE_GAS_RESERVE_USD: "0.25",
      SWEEP_DUST_NATIVE_MIN_BRIDGE_USD: "0.80",
      SWEEP_DUST_DESTINATION_NATIVE_TARGET_USD: "12",
      SWEEP_DUST_NATIVE_SWEEP_PERCENT: "75",
      SWEEP_DUST_SLIPPAGE_PERCENT: "0.25",
      SWEEP_DUST_MAX_SLIPPAGE_PERCENT: "4",
      SWEEP_DUST_STATE_PATH: ".sweep-dust/env-state.json",
      SWEEP_DUST_AUDIT_LOG_PATH: ".sweep-dust/env.jsonl",
      SWEEP_DUST_JOB_LOG_PATH: ".sweep-dust/env-jobs.jsonl",
      SWEEP_DUST_INCLUDE_TOKENS: "59144:0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
      SWEEP_DUST_IGNORE_TOKENS: "42161:0x912ce59144191c1204e64559fe8253a0e49e6548",
    });

    expect(options.sourceChainIds).toEqual([59144]);
    expect(options.destinationChainId).toBe(42161);
    expect(options.minDustUsdPerToken).toBe("0.02");
    expect(options.maxDustUsdPerToken).toBe("3");
    expect(options.minNetProfitUsd).toBe("0.10");
    expect(options.nativeGasReserveUsd).toBe("0.25");
    expect(options.nativeMinBridgeUsd).toBe("0.80");
    expect(options.destinationNativeTargetUsd).toBe("12");
    expect(options.nativeSweepPercent).toBe("75");
    expect(options.slippagePercent).toBe("0.25");
    expect(options.maxSlippagePercent).toBe("4");
    expect(options.statePath).toBe(".sweep-dust/env-state.json");
    expect(options.auditLogPath).toBe(".sweep-dust/env.jsonl");
    expect(options.jobLogPath).toBe(".sweep-dust/env-jobs.jsonl");
    expect(options.includeTokens).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
      },
    ]);
    expect(options.ignoreTokens).toEqual([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
      },
    ]);
  });

  it("accepts the explicit per-operation fee alias from CLI and environment", () => {
    expect(parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
      "--destination-symbol",
      "ETH",
      "--max-fee-per-operation-usd",
      "0.2",
    ], {}).maxGasAndFeesUsd).toBe("0.2");

    expect(parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
      "--destination-symbol",
      "ETH",
      "--max-fee-per-transaction-usd",
      "0.4",
    ], {}).maxGasAndFeesUsd).toBe("0.4");

    expect(parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
    ], {
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_MAX_FEE_PER_OPERATION_USD: "0.3",
    }).maxGasAndFeesUsd).toBe("0.3");

    expect(parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
    ], {
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_MAX_FEE_PER_TRANSACTION_USD: "0.5",
    }).maxGasAndFeesUsd).toBe("0.5");
  });

  it("parses explicit cleanup-over-profit mode as a reviewed boolean setting", () => {
    const options = parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
      "--destination-symbol",
      "ETH",
      "--allow-uneconomic-swaps",
      "true",
    ], {});
    expect(options.allowUneconomicSwaps).toBe(true);
    expect(cliPipelineSettings(options).allowUneconomicSwaps).toBe(true);

    const explicitOptOut = parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
      "--destination-symbol",
      "ETH",
      "--allow-uneconomic-swaps",
      "false",
    ], {});
    expect(explicitOptOut.allowUneconomicSwaps).toBe(false);
    expect(cliPipelineSettings(explicitOptOut).allowUneconomicSwaps).toBe(false);

    expect(parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
    ], {
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_ALLOW_UNECONOMIC_SWAPS: "false",
    }).allowUneconomicSwaps).toBe(false);
  });

  it("accepts user-facing destination and max-slippage aliases", () => {
    const options = parseCliOptions([
      "node",
      "src/index.ts",
      "--quote",
      ...singleDestinationMode,
      "--source-chains",
      "all-supported",
      "--destination-chain-id",
      "8453",
      "--destination-symbol",
      "ETH",
      "--max-slippage",
      "10",
    ], {});

    expect(options.destinationChainId).toBe(8453);
    expect(options.slippagePercent).toBe("0.5");
    expect(options.maxSlippagePercent).toBe("10");

    expect(parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "base",
    ], {
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_DESTINATION_CHAIN_ID: "8453",
      SWEEP_DUST_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_MAX_SLIPPAGE: "7",
    })).toMatchObject({
      destinationChainId: 8453,
      slippagePercent: "0.5",
      maxSlippagePercent: "7",
    });
  });

  it("rejects conflicting per-operation fee aliases", () => {
    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
      "--max-fee-per-operation-usd",
      "0.2",
      "--max-fees-usd",
      "0.3",
    ], {})).toThrow("Conflicting CLI argument aliases");

    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
      "--max-fee-per-operation-usd",
      "0.2",
      "--max-fee-per-transaction-usd",
      "0.3",
    ], {})).toThrow("Conflicting CLI argument aliases");

    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
    ], {
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_MAX_FEE_PER_OPERATION_USD: "0.2",
      SWEEP_DUST_MAX_FEES_USD: "0.3",
    })).toThrow("Conflicting CLI environment aliases");
  });

  it("rejects conflicting destination and slippage aliases", () => {
    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "base",
      "--destination-chain",
      "base",
      "--destination-chain-id",
      "8453",
    ], {})).toThrow("Conflicting CLI argument aliases");

    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--source-chains",
      "base",
      "--destination-chain",
      "base",
      "--max-slippage-percent",
      "5",
      "--max-slippage",
      "6",
    ], {})).toThrow("Conflicting CLI argument aliases");

    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--source-chains",
      "base",
    ], {
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_DESTINATION_CHAIN: "base",
      SWEEP_DUST_DESTINATION_CHAIN_ID: "8453",
    })).toThrow("Conflicting CLI environment aliases");

    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "base",
      "--destination-chain",
      "base",
    ], {
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_MAX_SLIPPAGE_PERCENT: "5",
      SWEEP_DUST_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_MAX_SLIPPAGE: "6",
    })).toThrow("Conflicting CLI environment aliases");
  });

  it("accepts Base, OP Mainnet, and Polygon PoS as supported user-input chains", () => {
    const options = parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--quote",
        ...singleDestinationMode,
        "--source-chains",
        "8453,10,137",
        "--destination-chain",
        "8453",
        "--destination-symbol",
        "ETH",
      ],
      {},
    );

    expect(options.sourceChainIds).toEqual([8453, 10, 137]);
    expect(options.destinationChainId).toBe(8453);
  });

  it("expands all source chains and supports exclusions", () => {
    const allOptions = parseCliOptions(
      ["node", "src/index.ts", ...singleDestinationMode, "--source-chains", "all", "--destination-chain", "linea", "--destination-symbol", "ETH"],
      {},
    );
    const excludedOptions = parseCliOptions(
      ["node", "src/index.ts", ...singleDestinationMode, "--source-chains", "all,!42161", "--destination-chain", "linea", "--destination-symbol", "ETH"],
      {},
    );

    expect(allOptions.sourceChainIds).toEqual(SUPPORTED_CHAIN_IDS);
    expect(excludedOptions.sourceChainIds).toEqual(SUPPORTED_CHAIN_IDS.filter((chainId) => chainId !== 42161));
  });

  it("accepts supported source and destination chain aliases", () => {
    const options = parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--quote",
        ...singleDestinationMode,
        "--source-chains",
        "ethereum,bsc,avalanche,celo,linea,base",
        "--destination-chain",
        "polygon",
        "--destination-symbol",
        "POL",
      ],
      {},
    );
    const excludedOptions = parseCliOptions(
      ["node", "src/index.ts", ...singleDestinationMode, "--source-chains", "all,!arbitrum", "--destination-chain", "linea", "--destination-symbol", "ETH"],
      {},
    );

    expect(options.sourceChainIds).toEqual([1, 56, 43114, 42220, 59144, 8453]);
    expect(options.destinationChainId).toBe(137);
    expect(options.destinationSymbol).toBe("POL");
    expect(excludedOptions.sourceChainIds).toEqual(SUPPORTED_CHAIN_IDS.filter((chainId) => chainId !== 42161));
  });

  it.each(SUPPORTED_CHAINS.filter((chain) => chain.executionSafe).map((chain) => [
    chain.name,
    chain.aliases[0]!,
    chain.chainId,
    chain.nativeTokenSymbol,
  ] as const))(
    "parses explicit single-destination CLI route for %s",
    (_name, alias, chainId, nativeSymbol) => {
      const options = parseCliOptions(
        [
          "node",
          "src/index.ts",
          "--quote",
          ...singleDestinationMode,
          "--source-chains",
          "all-supported",
          "--destination-chain",
          alias,
          "--destination-symbol",
          nativeSymbol.toLowerCase(),
        ],
        {},
      );

      expect(options.sweepMode).toBe("single-destination");
      expect(options.sourceChainIds).toEqual(SUPPORTED_CHAIN_IDS);
      expect(options.destinationChainId).toBe(chainId);
      expect(options.destinationSymbol).toBe(nativeSymbol);
    },
  );

  it("validates explicit destination symbol against the selected chain native token", () => {
    const options = parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--quote",
        ...singleDestinationMode,
        "--source-chains",
        "base",
        "--destination-chain-id",
        "8453",
        "--destination-symbol",
        "eth",
      ],
      {},
    );

    expect(options.destinationChainId).toBe(8453);
    expect(options.destinationSymbol).toBe("ETH");
    expect(() => parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--quote",
        ...singleDestinationMode,
        "--source-chains",
        "base",
        "--destination-chain-id",
        "8453",
        "--destination-symbol",
        "POL",
      ],
      {},
    )).toThrow("--destination-symbol must match the selected destination chain native token");
    expect(() => parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--quote",
        ...singleDestinationMode,
        "--source-chains",
        "base",
        "--destination-chain",
        "polygon",
      ],
      {
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_DESTINATION_SYMBOL: "ETH",
      },
    )).toThrow("--destination-symbol must match the selected destination chain native token");
  });

  it("rejects invalid compare provider names", () => {
    expect(() =>
      parseCliOptions(["node", "src/index.ts", "--destination-chain", "linea", "--compare-providers", "relay,nope"], {}),
    ).toThrow(SweepDustError);
  });

  it("rejects invalid token filter arguments", () => {
    expect(() =>
      parseCliOptions(["node", "src/index.ts", "--destination-chain", "linea", "--include-tokens", "59144:LINEA"], {}),
    ).toThrow(SweepDustError);
  });

  it("rejects incompatible execution and preview flags", () => {
    expect(() =>
      parseCliOptions(["node", "src/index.ts", "--execute", "--quote"], {}),
    ).toThrow(SweepDustError);
  });

  it("rejects incompatible preflight and execution flags", () => {
    expect(() =>
      parseCliOptions(["node", "src/index.ts", "--preflight", "--execute"], {}),
    ).toThrow(SweepDustError);
  });

  it("rejects invalid chain lists", () => {
    expect(() =>
      parseCliOptions(["node", "src/index.ts", "--source-chains", "59144,nope"], {}),
    ).toThrow(SweepDustError);
  });

  it("rejects source chain exclusions that remove every chain", () => {
    expect(() =>
      parseCliOptions([
        "node",
        "src/index.ts",
        "--source-chains",
        `all,${SUPPORTED_CHAIN_IDS.map((chainId) => `!${chainId}`).join(",")}`,
      ], {}),
    ).toThrow(SweepDustError);
  });

  it("rejects excessively long decimal arguments", () => {
    expect(() =>
      parseCliOptions(["node", "src/index.ts", "--destination-chain", "linea", "--max-dust-usd", "1".repeat(129)], {}),
    ).toThrow(SweepDustError);
    expect(() =>
      parseCliOptions(["node", "src/index.ts", "--destination-chain", "linea", "--min-dust-usd", "1".repeat(129)], {}),
    ).toThrow(SweepDustError);
  });

  it("rejects unknown, duplicate, and missing-value arguments", () => {
    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
      "--max-fee-usd",
      "1",
    ], {})).toThrow("Unknown CLI argument");
    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--source-chains",
      "59144",
      "--source-chains",
      "8453",
      "--destination-chain",
      "linea",
    ], {})).toThrow("Duplicate CLI argument");
    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--source-chains",
      "59144",
      "--destination-chain",
    ], {})).toThrow("Missing CLI argument value");
  });

  it("rejects native sweep percent above 100", () => {
    expect(() =>
      parseCliOptions([
        "node",
        "src/index.ts",
        ...singleDestinationMode,
        "--source-chains",
        "linea",
        "--destination-chain",
        "linea",
        "--native-sweep-percent",
        "100.01",
      ], {}),
    ).toThrow(SweepDustError);
  });

  it("rejects slippage percent above 10", () => {
    expect(() =>
      parseCliOptions([
        "node",
        "src/index.ts",
        ...singleDestinationMode,
        "--source-chains",
        "linea",
        "--destination-chain",
        "linea",
        "--slippage-percent",
        "10.01",
      ], {}),
    ).toThrow(SweepDustError);
  });

  it("accepts Ethereum and rejects unsupported destination chains", () => {
    expect(() =>
      parseCliOptions(["node", "src/index.ts", ...singleDestinationMode, "--source-chains", "1", "--destination-chain", "ethereum", "--destination-symbol", "ETH"], {}),
    ).not.toThrow();

    expect(() =>
      parseCliOptions(["node", "src/index.ts", ...singleDestinationMode, "--source-chains", "1", "--destination-chain", "999999"], {}),
    ).toThrow(SweepDustError);
  });

  it("requires explicit sweep mode for CLI Preview and execute routes", () => {
    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--quote",
      "--source-chains",
      "base",
      "--destination-chain",
      "base",
    ], {})).toThrow("--sweep-mode is required for CLI Preview and execute routes");

    expect(parseCliOptions([
      "node",
      "src/index.ts",
      "--quote",
      "--source-chains",
      "base",
      "--destination-chain",
      "base",
    ], {
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_DESTINATION_SYMBOL: "ETH",
    })).toMatchObject({
      sweepMode: "single-destination",
      destinationChainId: 8453,
    });
  });
});

describe("assertExecutionConsent", () => {
  it("requires explicit consent before real swap execution", () => {
    const options = parseCliOptions([
      "node",
      "src/index.ts",
      "--execute",
      ...singleDestinationMode,
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
      "--destination-symbol",
      "ETH",
    ], {});

    expect(() => assertExecutionConsent(options)).toThrow(SweepDustError);
  });

  it("accepts explicit consent for real swap execution", () => {
    const options = parseCliOptions([
      "node",
      "src/index.ts",
      "--execute",
      ...singleDestinationMode,
      "--source-chains",
      "59144",
      "--destination-chain",
      "linea",
      "--destination-symbol",
      "ETH",
      "--yes-i-understand-this-executes-real-swaps",
    ], {});

    expect(() => assertExecutionConsent(options)).not.toThrow();
  });

  it("supports --destination-token and --max-total-fees-usd with bounds", () => {
    const erc20Options = parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "8453",
      "--destination-chain",
      "8453",
      "--destination-token",
      "0x833589FCD6eDb6E08f4c7C32D4f71b54bdA02913",
      "--max-total-fees-usd",
      "25",
    ], {});
    expect(erc20Options.destinationToken).toBe("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(erc20Options.maxTotalFeesUsd).toBe("25");
    expect(cliPipelineSettings(erc20Options)).toMatchObject({
      destinationToken: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      maxTotalFeesUsd: "25",
    });

    const nativeSentinel = parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "8453",
      "--destination-chain",
      "8453",
      "--destination-token",
      "0xEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE",
      "--destination-symbol",
      "ETH",
    ], {});
    expect(nativeSentinel.destinationToken).toBe("native");

    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      ...singleDestinationMode,
      "--source-chains",
      "8453",
      "--destination-chain",
      "8453",
      "--destination-symbol",
      "ETH",
      "--max-total-fees-usd",
      "100.01",
    ], {})).toThrow(/safety ceiling/u);

    expect(() => parseCliOptions([
      "node",
      "src/index.ts",
      "--sweep-mode",
      "per-chain-native",
      "--source-chains",
      "8453",
      "--destination-token",
      "USDC",
    ], {})).toThrow(/destination CLI settings/u);
  });
});
