import { mkdtempSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyLocalHttpServerSafetyLimits,
  closeHttpRuntimeState,
  createHttpRuntimeState,
  createJsonResponse,
  createTextResponse,
  handleHttpRequest as handleHttpRequestWithRealCapacity,
  localApiTokenFromEnv,
  parseSweepHttpRequest,
  previewEnvironmentWithExternalTokenEvidenceConsent,
  processPreviewIntentServerInstanceId,
  readJsonBodyFromString,
  sweepHttpRequestFieldNames,
  assertJsonBodyContentLength,
  assertJsonRequestHeaders,
  handleLocalClientError,
  loopbackPortFromEnv,
  writeResponseSafely,
  type HttpRequestContext,
  type ParsedSweepHttpRequest,
} from "../src/server/httpServer.js";
import { apiContract } from "../src/server/apiContract.js";
import { SWEEP_HTTP_USD_SAFETY_CEILINGS } from "../src/server/sweepHttpLimits.js";
import { agentWalletExecutionAuthorityBlocker } from "../src/agentWallet/executionAuthority.js";
import { parseCliOptions } from "../src/config/cliArgs.js";
import { SweepDustError } from "../src/domain/errors.js";
import { skippedDiagnosticCodes } from "../src/domain/skippedDiagnostics.js";
import { publicExecutionFailureCategories } from "../src/jobs/publicExecutionFailureCategory.js";
import { publicAssetOutcomeReasonCodes } from "../src/output/publicAssetOutcomeReasonCode.js";
import { InMemorySweepJobStore, type SweepJobStore } from "../src/jobs/sweepJobStore.js";
import {
  acquireSweepJobExecutionLease,
  sweepJobExecutionLeaseLossCount,
} from "../src/jobs/sweepJobExecutionLease.js";
import type { SweepJobRunnerInput } from "../src/jobs/sweepJobRunner.js";
import type { HexAddress } from "../src/domain/types.js";
import type { SweepJobRecoveryInput } from "../src/jobs/sweepJobRecovery.js";
import {
  createPreviewIntent,
  executionPlanBindingHash,
  previewIntentTokenHash,
} from "../src/security/previewIntent.js";
import type {
  SweepPipelineResult,
  SweepPipelineSettings,
  SweepPreviewProgress,
} from "../src/service/sweepPipeline.js";
import { writeLocalStateAtomic } from "../src/storage/localState.js";
import { createPersistentJobStore } from "../src/storage/persistentStores.js";
import { createVerifiedSqliteBackup } from "../src/storage/sqliteStores.js";
import { minimumFreeStorageBytesForExecution } from "../src/storage/storageCapacity.js";
import { SUPPORTED_CHAINS } from "../src/config/chains.js";
import { REVIEWED_AGENT_WALLET_CLI_VERSION } from "../src/config/agentWalletCliContract.js";
import { maxPreviewNaturalIntentLength } from "../src/intent/naturalPreviewIntent.js";
import { SUPPORTED_CHAIN_IDS } from "../src/config/supportedChains.js";

const sqliteExecutionDir = mkdtempSync(join(tmpdir(), "sweep-http-sqlite-"));
const syntheticByokAddress = "0x1234567890abcdef1234567890abcdef12345678" as HexAddress;
const sqliteExecutionEnv = {
  SWEEP_DUST_STORAGE_KIND: "sqlite",
  SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
  SWEEP_DUST_STATE_PATH: join(sqliteExecutionDir, "state.json"),
  SWEEP_DUST_JOB_LOG_PATH: join(sqliteExecutionDir, "jobs.jsonl"),
  SWEEP_DUST_AUDIT_LOG_PATH: join(sqliteExecutionDir, "audit.jsonl"),
  SWEEP_DUST_SQLITE_PATH: join(sqliteExecutionDir, "state.sqlite"),
};
const baseSweepRequest = {
  sweepMode: "single-destination",
  sourceChainIds: [59144],
  destinationChainId: 59144,
  destinationToken: "native",
  destinationSymbol: "ETH",
  minDustUsdPerToken: "0.05",
  maxDustUsdPerToken: "5",
  minNetProfitUsd: "0",
  maxTotalSweepUsd: "20",
  maxGasAndFeesUsd: "3",
};

function httpExecutionPlanHashForTest(
  plan: SweepPipelineResult["plan"],
  previewSecret: string,
): string {
  const bindingSecret = createHash("sha256")
    .update("sweep-dust-http-execution-plan-v1\0", "utf8")
    .update(previewSecret, "utf8")
    .digest("hex");
  return executionPlanBindingHash(plan, bindingSecret);
}

async function immediateTimeoutRunner<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  _timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  void operation(controller.signal).catch(() => undefined);
  controller.abort();
  await Promise.resolve();
  throw new Error("deterministic timeout");
}

function handleHttpRequest(context: HttpRequestContext) {
  return handleHttpRequestWithRealCapacity({
    storageCapacityReport: {
      status: "pass",
      minimumFreeBytes: minimumFreeStorageBytesForExecution,
      availableBytes: minimumFreeStorageBytesForExecution * 2,
    },
    ...context,
  });
}

function singleDestinationJobFields(settings: SweepPipelineSettings): {
  destinationChainId: number;
  destinationToken: "native";
  destinationSymbol: string;
} {
  if (settings.destinationChainId === undefined || settings.destinationToken !== "native" || settings.destinationSymbol === undefined) {
    throw new Error("test fixture requires single-destination settings");
  }
  return {
    destinationChainId: settings.destinationChainId,
    destinationToken: settings.destinationToken,
    destinationSymbol: settings.destinationSymbol,
  };
}

describe("local HTTP server safety limits", () => {
  it("uses an OS-assigned loopback port by default and rejects malformed overrides", () => {
    expect(loopbackPortFromEnv({})).toBe(0);
    expect(loopbackPortFromEnv({ SWEEP_DUST_PORT: "0" })).toBe(0);
    expect(loopbackPortFromEnv({ SWEEP_DUST_PORT: "8787" })).toBe(8787);
    expect(() => loopbackPortFromEnv({ SWEEP_DUST_PORT: "65536" })).toThrow("TCP port");
    expect(() => loopbackPortFromEnv({ SWEEP_DUST_PORT: "8787;evil" })).toThrow("TCP port");
  });

  it("bounds slow requests, persistent sockets, headers, and connections", () => {
    const server = createServer();

    applyLocalHttpServerSafetyLimits(server);

    expect(server.headersTimeout).toBe(10_000);
    expect(server.requestTimeout).toBe(30_000);
    expect(server.keepAliveTimeout).toBe(5_000);
    expect(server.maxHeadersCount).toBe(64);
    expect(server.maxConnections).toBe(64);
    expect(server.maxRequestsPerSocket).toBe(100);
    server.close();
  });

  it("contains response write failures after a client disconnect", () => {
    const response = {
      destroyed: false,
      writableEnded: false,
      writeHead: vi.fn(() => {
        throw new Error("socket closed");
      }),
      end: vi.fn(),
      destroy: vi.fn(),
    } as unknown as ServerResponse;

    expect(writeResponseSafely(response, createJsonResponse({ ok: true }))).toBe(false);
    expect(response.destroy).toHaveBeenCalledOnce();
  });

  it("returns a bounded empty response for malformed HTTP clients", () => {
    const socket = {
      destroyed: false,
      writable: true,
      end: vi.fn(),
      destroy: vi.fn(),
    };

    handleLocalClientError(socket);

    expect(socket.end).toHaveBeenCalledWith(
      "HTTP/1.1 400 Bad Request\r\n" +
      "Connection: close\r\n" +
      "Content-Length: 0\r\n\r\n",
    );
    expect(socket.destroy).not.toHaveBeenCalled();
  });

  it("destroys a malformed client socket that is no longer writable", () => {
    const socket = {
      destroyed: false,
      writable: false,
      end: vi.fn(),
      destroy: vi.fn(),
    };

    handleLocalClientError(socket);

    expect(socket.end).not.toHaveBeenCalled();
    expect(socket.destroy).toHaveBeenCalledOnce();
  });
});

describe("parseSweepHttpRequest", () => {
  it("keeps runtime request field allowlists identical to the published schemas", () => {
    const settings = Object.keys(apiContract.schemas.sweepSettings.properties);
    const expectedFields = {
      preview: [...settings, ...Object.keys(apiContract.schemas.previewSweepRequest.optionalProperties)],
      preflight: [...settings, ...Object.keys(apiContract.schemas.preflightSweepRequest.optionalProperties)],
      "skill-execute": [...settings, ...Object.keys(apiContract.schemas.skillSweepDustExecuteRequest.properties)],
      "job-execute": [...settings, ...Object.keys(apiContract.schemas.submitJobRequest.properties)],
      execute: [...settings, ...Object.keys(apiContract.schemas.executeSweepRequest.properties)],
    } as const;

    for (const [surface, fields] of Object.entries(expectedFields)) {
      expect(sweepHttpRequestFieldNames(surface as keyof typeof expectedFields)).toEqual([...fields].sort());
    }
  });

  it("keeps runtime USD safety ceilings identical to the published contract", () => {
    const properties = apiContract.schemas.sweepSettings.properties;
    for (const [field, ceiling] of Object.entries(SWEEP_HTTP_USD_SAFETY_CEILINGS)) {
      expect(properties[field as keyof typeof properties]).toMatchObject({ hardMaximumUsd: ceiling });
    }
  });

  it.each([
    ["scientific notation", { maxDustUsdPerToken: "1e2" }],
    ["non-finite text", { maxDustUsdPerToken: "Infinity" }],
    ["leading decimal point", { maxDustUsdPerToken: ".5" }],
    ["full-width digits", { maxDustUsdPerToken: "２５" }],
    ["confusable destination symbol", { destinationSymbol: "ЕTH" }],
    ["NUL suffix", { destinationSymbol: "ETH\u0000" }],
    ["non-ASCII chain alias", { sourceChainIds: ["bаse"] }],
  ])("rejects adversarial %s input", (_label, patch) => {
    expect(() => parseSweepHttpRequest("preview", { ...baseSweepRequest, ...patch })).toThrow(SweepDustError);
  });

  it.each(["__proto__", "prototype", "constructor"])("rejects prototype-related request key %s", (field) => {
    const request = JSON.parse(JSON.stringify({ ...baseSweepRequest, [field]: { polluted: true } }));

    expect(() => parseSweepHttpRequest("preview", request)).toThrow(/Unknown HTTP sweep request field/);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it("defaults an omitted per-token cap to 100 USD", () => {
    const { maxDustUsdPerToken: _omitted, ...requestWithoutPerTokenCap } = baseSweepRequest;

    expect(parseSweepHttpRequest("preview", requestWithoutPerTokenCap).settings.maxDustUsdPerToken).toBe("100");
  });

  it("does not require a user-provided total sweep cap", () => {
    const { maxTotalSweepUsd: _omitted, ...requestWithoutTotalCap } = baseSweepRequest;

    expect(parseSweepHttpRequest("preview", requestWithoutTotalCap).settings.maxTotalSweepUsd).toBe("10000");
  });

  it("ignores legacy total sweep cap input", () => {
    expect(parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      maxTotalSweepUsd: "1",
    }).settings.maxTotalSweepUsd).toBe("10000");
  });

  it("accepts opaque token selection only for a follow-up Preview", () => {
    const selection = {
      previewTokenSelectionContextId: "selection-12345678-1234-1234-1234-123456789012",
      selectedPreviewTokenIds: ["selection-token-12345678-1234-1234-1234-123456789012"],
    };

    expect(parseSweepHttpRequest("preview", { ...baseSweepRequest, ...selection }))
      .toMatchObject(selection);
    expect(() => parseSweepHttpRequest("execute", {
      ...baseSweepRequest,
      ...selection,
      consent: "EXECUTE_REAL_SWAPS",
    })).toThrow(SweepDustError);
  });

  it("enables required external token evidence only for a consented unknown-token Preview", () => {
    const parsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      riskMode: "include-unknown",
      externalTokenEvidenceConsent: true,
    });
    const env = previewEnvironmentWithExternalTokenEvidenceConsent({}, parsed);

    expect(parsed.externalTokenEvidenceConsent).toBe(true);
    expect(env).toMatchObject({
      SWEEP_DUST_RISK_MODE: "include-unknown",
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ERC20_METADATA_AUTO: "true",
      SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    });
  });

  it("does not enable external token evidence without Preview consent or for execute", () => {
    const externallyEnabledEnv = {
      SWEEP_DUST_RISK_MODE: "include-unknown",
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ERC20_METADATA_AUTO: "true",
      SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
    };
    const preview = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      riskMode: "safe-only",
    });
    const execute = parseSweepHttpRequest("execute", {
      ...baseSweepRequest,
      riskMode: "include-unknown",
      consent: "EXECUTE_REAL_SWAPS",
    });

    for (const parsed of [preview, execute]) {
      expect(previewEnvironmentWithExternalTokenEvidenceConsent(externallyEnabledEnv, parsed))
        .toMatchObject({
          SWEEP_DUST_RISK_MODE: "safe-only",
          SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "false",
          SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "false",
          SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: undefined,
          SWEEP_DUST_ERC20_METADATA_AUTO: "false",
          SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT: undefined,
          SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "false",
        });
    }
  });

  it("rejects external token evidence consent in safe-only mode", () => {
    expect(() => parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      riskMode: "safe-only",
      externalTokenEvidenceConsent: true,
    })).toThrow("External token evidence consent requires include-unknown risk mode");
  });

  it("accepts per-chain-native as an explicit sweep mode", () => {
    const {
      destinationChainId: _destinationChainId,
      destinationToken: _destinationToken,
      destinationSymbol: _destinationSymbol,
      ...perChainNativeRequest
    } = baseSweepRequest;
    const parsed = parseSweepHttpRequest("preview", {
      ...perChainNativeRequest,
      sweepMode: "per-chain-native",
    });

    expect(parsed.settings.sweepMode).toBe("per-chain-native");
    expect(parsed.settings.destinationChainId).toBeUndefined();
    expect(parsed.settings.destinationToken).toBeUndefined();
    expect(parsed.settings.destinationSymbol).toBeUndefined();
  });

  it("normalizes HTTP Preview natural per-chain native intent without destination defaults", () => {
    const parsed = parseSweepHttpRequest("preview", {
      intent: "swap all dust into native tokens on each chain",
    });

    expect(parsed.settings).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: SUPPORTED_CHAIN_IDS,
      maxDustUsdPerToken: "100",
      maxGasAndFeesUsd: "1",
      maxSlippagePercent: "0.5",
      riskMode: "include-unknown",
    });
    expect(parsed.settings.destinationChainId).toBeUndefined();
    expect(parsed.settings.destinationToken).toBeUndefined();
    expect(parsed.settings.destinationSymbol).toBeUndefined();
  });

  it("normalizes HTTP Preview natural single-destination intent with ordinary limits", () => {
    const parsed = parseSweepHttpRequest("preview", {
      intent: "collect dust up to $200 from all chains into Linea ETH, fee not above $1 per operation, slippage up to 7%",
    });

    expect(parsed.settings).toMatchObject({
      sweepMode: "single-destination",
      sourceChainIds: SUPPORTED_CHAIN_IDS,
      destinationChainId: 59144,
      destinationToken: "native",
      destinationSymbol: "ETH",
      maxDustUsdPerToken: "200",
      maxGasAndFeesUsd: "1",
      slippagePercent: "0.5",
      maxSlippagePercent: "7",
      riskMode: "include-unknown",
    });
  });

  it("merges HTTP Preview natural intent with changed ordinary UI limits", () => {
    const parsed = parseSweepHttpRequest("preview", {
      intent: "collect dust from all chains into Linea ETH",
      maxDustUsdPerToken: "75",
      maxFeePerOperationUsd: "0.25",
      maxSlippagePercent: "6",
    });

    expect(parsed.settings).toMatchObject({
      sweepMode: "single-destination",
      sourceChainIds: SUPPORTED_CHAIN_IDS,
      destinationChainId: 59144,
      destinationToken: "native",
      destinationSymbol: "ETH",
      maxDustUsdPerToken: "75",
      maxGasAndFeesUsd: "0.25",
      slippagePercent: "0.5",
      maxSlippagePercent: "6",
    });
  });

  it("rejects ambiguous HTTP natural Preview intent without choosing a hidden destination", () => {
    expect(() => parseSweepHttpRequest("preview", {
      intent: "collect all dust into ETH",
    })).toThrow(/Natural Preview intent is ambiguous/);
  });

  it.each([
    "collect dust into Base ETH with mnemonic=must-not-enter-preview",
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
  ])("rejects credential-like HTTP natural intent before Preview parsing", (unsafeIntent) => {
    let thrown: unknown;
    try {
      parseSweepHttpRequest("preview", { intent: unsafeIntent });
    } catch (error) {
      thrown = error;
    }

    expect(String(thrown)).toContain("Natural Preview intent must not contain wallet credentials");
    expect(String(thrown)).not.toContain(unsafeIntent);
  });

  it("rejects HTTP execute bodies that try to use natural intent instead of a reviewed Preview", () => {
    expect(() => parseSweepHttpRequest("execute", {
      ...baseSweepRequest,
      consent: "EXECUTE_REAL_SWAPS",
      previewIntentToken: "p".repeat(32),
      intent: "collect dust from all chains into Linea ETH",
    })).toThrow(/only valid when creating a fresh Preview/);
  });

  it("rejects per-chain-native requests that include destination fields", () => {
    expect(() => parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      sweepMode: "per-chain-native",
    })).toThrow(/destination fields/);
  });

  it("rejects unknown sweep modes", () => {
    expect(() => parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      sweepMode: "base-eth-default",
    })).toThrow(/Invalid sweep mode/);
  });
  it("accepts at most the bounded 512-token Preview selection", () => {
    const tokenIds = Array.from(
      { length: 512 },
      (_, index) => `selection-token-${String(index).padStart(16, "0")}`,
    );
    const request = {
      ...baseSweepRequest,
      previewTokenSelectionContextId: "selection-12345678-1234-1234-1234-123456789012",
      selectedPreviewTokenIds: tokenIds,
    };

    expect(parseSweepHttpRequest("preview", request).selectedPreviewTokenIds).toHaveLength(512);
    expect(() => parseSweepHttpRequest("preview", {
      ...request,
      selectedPreviewTokenIds: [...tokenIds, "selection-token-5120000000000000"],
    })).toThrow(/Invalid Preview token selection/);
  });
  it("maps preview body to pipeline mode and settings", () => {
    const parsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      nativeGasReserveUsd: "0.75",
      nativeMinBridgeUsd: "1.25",
      destinationNativeTargetUsd: "10",
      nativeSweepPercent: "50",
      slippagePercent: "0.75",
      maxSlippagePercent: "5",
      allowUneconomicSwaps: false,
      nativeGasFundingChainIds: [8453, "42161"],
      includeRaw: false,
      includeTokens: ["59144:0x1789E0043623282D5DCC7F213D703C6D8BAfBB04"],
      ignoreTokens: ["59144:0x0000000000000000000000000000000000000001"],
    });

    expect(parsed).toEqual({
      mode: "quote",
      includeRaw: false,
      externalTokenEvidenceConsent: false,
      waitForMfa: false,
      allowDemoAccount: false,
      executionConsent: false,
      settings: {
        sweepMode: "single-destination",
        sourceChainIds: [59144],
        destinationChainId: 59144,
        destinationToken: "native",
        destinationSymbol: "ETH",
        minDustUsdPerToken: "0.05",
        maxDustUsdPerToken: "5",
        minNetProfitUsd: "0",
        maxTotalSweepUsd: "10000",
        maxGasAndFeesUsd: "3",
        allowUneconomicSwaps: false,
        nativeGasReserveUsd: "0.75",
        nativeMinBridgeUsd: "1.25",
        destinationNativeTargetUsd: "10",
        nativeSweepPercent: "50",
        slippagePercent: "0.75",
        maxSlippagePercent: "5",
        quoteStrategy: [],
        nativeGasFundingChainIds: [8453, 42161],
        includeTokens: [
          {
            chainId: 59144,
            token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          },
        ],
        ignoreTokens: [
          {
            chainId: 59144,
            token: "0x0000000000000000000000000000000000000001",
          },
        ],
      },
    });
  });

  it("uses the product defaults when ordinary Preview controls are omitted", () => {
    const parsed = parseSweepHttpRequest("preview", {
      sweepMode: "single-destination",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationToken: "native",
      destinationSymbol: "ETH",
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "20",
      maxGasAndFeesUsd: "3",
    });

    expect(parsed.settings).toMatchObject({
      minDustUsdPerToken: "0",
      maxDustUsdPerToken: "100",
      nativeGasReserveUsd: "0.50",
      slippagePercent: "0.5",
      maxSlippagePercent: "0.5",
      allowUneconomicSwaps: true,
      quoteStrategy: [],
    });
  });

  it("starts at 0.5 percent while preserving the visible maximum slippage", () => {
    const parsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      maxSlippagePercent: "3",
    });

    expect(parsed.settings.slippagePercent).toBe("0.5");
    expect(parsed.settings.maxSlippagePercent).toBe("3");
  });

  it("uses a lower visible maximum as the first slippage attempt", () => {
    const parsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      maxSlippagePercent: "0.25",
    });

    expect(parsed.settings.slippagePercent).toBe("0.25");
    expect(parsed.settings.maxSlippagePercent).toBe("0.25");
  });

  it("accepts v3 slippage values above the old 5 percent cap", () => {
    const parsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      slippagePercent: "5.01",
      maxSlippagePercent: "10",
    });

    expect(parsed.settings.slippagePercent).toBe("5.01");
    expect(parsed.settings.maxSlippagePercent).toBe("10");
  });

  it("parses an advanced ordered quote strategy and rejects duplicates", () => {
    const request = {
      sweepMode: "single-destination",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationToken: "native",
      destinationSymbol: "ETH",
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "20",
      maxGasAndFeesUsd: "3",
    };

    expect(parseSweepHttpRequest("preview", {
      ...request,
      quoteStrategy: "output,cost,speed,impact",
    }).settings.quoteStrategy).toEqual(["output", "cost", "speed", "impact"]);
    expect(() => parseSweepHttpRequest("preview", {
      ...request,
      quoteStrategy: "cost,cost",
    })).toThrow("Invalid Agent Wallet quote strategy");
  });

  it("keeps ordinary CLI and HTTP Preview defaults aligned", () => {
    const cli = parseCliOptions(
      [
        "node",
        "src/index.ts",
        "--sweep-mode",
        "single-destination",
        "--source-chains",
        "linea",
        "--destination-chain",
        "linea",
        "--destination-symbol",
        "ETH",
      ],
      {},
    );
    const http = parseSweepHttpRequest("preview", {
      sweepMode: "single-destination",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationToken: "native",
      destinationSymbol: "ETH",
      minNetProfitUsd: "0",
    });

    expect(http.settings).toMatchObject({
      minDustUsdPerToken: cli.minDustUsdPerToken,
      maxDustUsdPerToken: cli.maxDustUsdPerToken,
      minNetProfitUsd: cli.minNetProfitUsd,
      maxTotalSweepUsd: cli.maxTotalSweepUsd,
      maxGasAndFeesUsd: cli.maxGasAndFeesUsd,
      nativeGasReserveUsd: cli.nativeGasReserveUsd,
      slippagePercent: cli.slippagePercent,
      maxSlippagePercent: cli.maxSlippagePercent,
    });
  });

  it("rejects malformed token filter fields", () => {
    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        includeTokens: ["59144:LINEA"],
      }),
    ).toThrow(/Invalid token filter/);
  });

  it("accepts automatic bound derivation only on the Preview surface", () => {
    const parsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      autoNativeGasReserveUsd: true,
    });

    expect(parsed).toMatchObject({
      mode: "quote",
      autoNativeGasReserveUsd: true,
    });
    for (const surface of ["preflight", "execute"] as const) {
      expect(() => parseSweepHttpRequest(surface, {
        ...baseSweepRequest,
        ...(surface === "execute" ? { consent: "EXECUTE_REAL_SWAPS" } : {}),
        autoNativeGasReserveUsd: true,
      })).toThrow(/Unknown HTTP sweep request field/);
    }
  });

  it("defaults ordinary HTTP Preview to automatic bounds unless native reserve is explicitly set", () => {
    const natural = parseSweepHttpRequest("preview", {
      intent: "collect dust from all chains into Linea ETH",
    });
    expect(natural.autoNativeGasReserveUsd).toBe(true);

    const manual = parseSweepHttpRequest("preview", {
      intent: "collect dust from all chains into Linea ETH",
      nativeGasReserveUsd: "0.75",
    });
    expect(manual.autoNativeGasReserveUsd).toBeUndefined();
    expect(manual.settings.nativeGasReserveUsd).toBe("0.75");
  });

  it("rejects deprecated aggregate total auto-derivation as a public Preview field", () => {
    expect(() => parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      autoMaxTotalSweepUsd: true,
    })).toThrow(/Unknown HTTP sweep request field/);
  });

  it("rejects non-boolean automatic bound flags", () => {
    expect(() => parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      autoNativeGasReserveUsd: "true",
    })).toThrow(/Invalid boolean/);
  });

  it("rejects unknown top-level fields without echoing their names or values", () => {
    const unknownField = "providerRequest";
    const unknownValue = "credential-shaped-private-value";
    let caught: unknown;
    try {
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        [unknownField]: { method: unknownValue },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Unknown HTTP sweep request field",
      details: { unknownFieldCount: 1 },
    });
    expect(JSON.stringify(caught)).not.toContain(unknownField);
    expect(JSON.stringify(caught)).not.toContain(unknownValue);
  });

  it.each([
    {
      label: "synchronous Preview",
      path: "/sweeps/preview",
      body: () => ({ ...sweepBody() }),
    },
    {
      label: "Skill Preview",
      path: "/skills/sweep-dust/preview",
      body: () => ({ ...sweepBody() }),
    },
    {
      label: "background Skill Preview",
      path: "/skills/sweep-dust/preview-jobs",
      body: () => ({ ...sweepBody() }),
    },
    {
      label: "preflight",
      path: "/sweeps/preflight",
      body: () => ({ ...sweepBody() }),
    },
    {
      label: "synchronous execute",
      path: "/sweeps/execute",
      body: () => ({
        ...sweepBody(),
        consent: "EXECUTE_REAL_SWAPS",
        previewIntentToken: createPreviewToken(),
      }),
    },
    {
      label: "job execute",
      path: "/jobs",
      body: () => ({
        ...sweepBody(),
        consent: "EXECUTE_REAL_SWAPS",
        idempotencyKey: "forbidden-field-boundary-job",
        previewIntentToken: createPreviewToken(),
      }),
    },
    {
      label: "Skill execute",
      path: "/skills/sweep-dust/execute",
      body: () => ({
        ...sweepBody(),
        consent: skillSweepDustConsent("d".repeat(64), "c".repeat(64)),
        idempotencyKey: "forbidden-field-boundary-skill-job",
        previewIntentToken: createPreviewToken("c".repeat(64), "d".repeat(64)),
      }),
    },
  ])("rejects every forbidden signer or secret field before $label side effects", async ({ path, body }) => {
    const forbiddenFields = [
      "mnemonic",
      "seedPhrase",
      "privateKey",
      "password",
      "provider",
      "signature",
      "calldata",
      "sourceAddress",
    ] as const;
    const runtimeState = createHttpRuntimeState({});
    try {
      for (const [index, field] of forbiddenFields.entries()) {
        const forbiddenValue = `forbidden-input-value-${index}-93d487a1`;
        const runSweepPipeline = vi.fn(async () => fakeSweepPipelineResult());
        const submitSweepJob = vi.fn((_input: SweepJobRunnerInput) => {
          throw new Error("submitSweepJob must not run for a forbidden request field");
        });
        const createPreviewIntentSpy = vi.fn((input: Parameters<typeof createPreviewIntent>[0]) =>
          createPreviewIntent(input)
        );
        const jobStore = new InMemorySweepJobStore(() => 1_000);
        const response = await handleHttpRequest({
          method: "POST",
          path,
          body: { ...body(), [field]: forbiddenValue },
          tokenRegistry: [],
          jobStore,
          runtimeState,
          env: sqliteExecutionEnv,
          runSweepPipeline,
          submitSweepJob,
          createPreviewIntent: createPreviewIntentSpy,
          previewIntentSecret: "test-secret",
          nowUnixSeconds: 1_000,
        });

        expect(response.statusCode, `${path}:${field}`).toBe(400);
        expect(JSON.parse(response.body)).toMatchObject({
          code: "INVARIANT_FAILED",
          error: "Unknown HTTP sweep request field",
          unknownFieldCount: 1,
        });
        expect(response.body, `${path}:${field}:field-name`).not.toContain(field);
        expect(response.body, `${path}:${field}:field-value`).not.toContain(forbiddenValue);
        expect(runSweepPipeline, `${path}:${field}:pipeline`).not.toHaveBeenCalled();
        expect(submitSweepJob, `${path}:${field}:submission`).not.toHaveBeenCalled();
        expect(createPreviewIntentSpy, `${path}:${field}:preview-intent`).not.toHaveBeenCalled();
        expect(jobStore.list(), `${path}:${field}:job-store`).toEqual([]);
        expect(runtimeState.retainedPreviews.size, `${path}:${field}:retention`).toBe(0);
        expect(runtimeState.previewJobs.size, `${path}:${field}:preview-jobs`).toBe(0);
      }
    } finally {
      await closeHttpRuntimeState(runtimeState);
    }
  });

  it.each([
    ["waitForMfa", true],
    ["consent", "EXECUTE_REAL_SWAPS"],
    ["idempotencyKey", "preview-must-not-accept-this-key"],
    ["previewIntentToken", "preview-must-not-accept-this-token"],
  ])("rejects execute-only field %s on the Preview surface", (field, value) => {
    expect(() => parseSweepHttpRequest("preview", { ...baseSweepRequest, [field]: value }))
      .toThrow(/Unknown HTTP sweep request field/);
  });

  it("rejects a job-only idempotency key on the synchronous execute surface", () => {
    expect(() => parseSweepHttpRequest("execute", {
      ...baseSweepRequest,
      consent: "EXECUTE_REAL_SWAPS",
      previewIntentToken: "preview-token-123456",
      idempotencyKey: "job-only-idempotency-key",
    })).toThrow(/Unknown HTTP sweep request field/);
  });

  it("accepts only preflight-specific fields on the preflight surface", () => {
    const parsed = parseSweepHttpRequest("preflight", {
      ...baseSweepRequest,
      previewIntentToken: "preview-token-123456",
    });
    expect(parsed.previewIntentToken).toBe("preview-token-123456");
    expect(() => parseSweepHttpRequest("preflight", {
      ...baseSweepRequest,
      includeRaw: true,
    })).toThrow(/Unknown HTTP sweep request field/);
  });

  it("requires explicit consent for execute bodies", () => {
    expect(() =>
      parseSweepHttpRequest("execute", {
        ...baseSweepRequest,
        waitForMfa: true,
      }),
    ).toThrow(/requires consent/);
  });

  it("accepts execute bodies with a preview intent token", () => {
    const parsed = parseSweepHttpRequest("execute", {
      ...baseSweepRequest,
      waitForMfa: true,
      previewIntentToken: "preview-token-123456",
      consent: "EXECUTE_REAL_SWAPS",
    });

    expect(parsed.previewIntentToken).toBe("preview-token-123456");
  });

  it("accepts execute bodies with explicit consent", () => {
    const parsed = parseSweepHttpRequest("execute", {
      ...baseSweepRequest,
      waitForMfa: true,
      consent: "EXECUTE_REAL_SWAPS",
    });

    expect(parsed.mode).toBe("execute");
    expect(parsed.waitForMfa).toBe(true);
    expect(parsed.executionConsent).toBe(true);
  });

  it("rejects malformed decimal fields", () => {
    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        maxDustUsdPerToken: "5; rm",
      }),
    ).toThrow(/Invalid decimal/);
  });

  it("rejects excessively long decimal fields", () => {
    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        maxDustUsdPerToken: "1".repeat(129),
      }),
    ).toThrow(/Invalid decimal/);
  });

  it.each([
    ["maxDustUsdPerToken", "1000.01"],
    ["maxGasAndFeesUsd", "25.01"],
    ["nativeGasReserveUsd", "25.01"],
    ["nativeMinBridgeUsd", "100.01"],
    ["destinationNativeTargetUsd", "100.01"],
  ] as const)("rejects HTTP/UI setting %s above the hard safety ceiling", (field, value) => {
    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        [field]: value,
      }),
    ).toThrow(SweepDustError);
  });

  it("rejects native sweep percent above 100", () => {
    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        nativeSweepPercent: "100.01",
      }),
    ).toThrow(/Invalid percent/);
  });

  it("rejects slippage percent above 10", () => {
    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        slippagePercent: "10.01",
      }),
    ).toThrow(/Invalid percent/);
  });

  it("rejects max slippage percent above 10", () => {
    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        maxSlippagePercent: "10.01",
      }),
    ).toThrow(/Invalid percent/);
  });

  it("rejects unsupported source and destination chains", () => {
    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        sourceChainIds: [999999],
      }),
    ).toThrow(/Unsupported chain/);

    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        destinationChainId: 999999,
      }),
    ).toThrow(/Unsupported chain/);
  });

  it("requires the destination symbol to match the destination chain native token", () => {
    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        destinationChainId: 137,
        destinationSymbol: "ETH",
      }),
    ).toThrow(/destinationSymbol/);

    expect(
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        destinationChainId: 137,
        destinationSymbol: "POL",
      }).settings.destinationSymbol,
    ).toBe("POL");
  });

  it("requires native destinationToken for single-destination sweeps", () => {
    const { destinationToken: _destinationToken, ...missingDestinationToken } = baseSweepRequest;
    try {
      parseSweepHttpRequest("preview", missingDestinationToken);
      throw new Error("Expected missing destinationToken to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(SweepDustError);
      expect((error as SweepDustError).details).toMatchObject({ field: "destinationToken" });
    }

    expect(parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      destinationToken: "native",
    }).settings.destinationToken).toBe("native");

    expect(() => parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      destinationToken: "0x0000000000000000000000000000000000000000",
    })).toThrow(/destinationToken/);
  });

  it("normalizes destination symbol casing before binding settings", () => {
    expect(
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        destinationChainId: "polygon-pos",
        destinationSymbol: "pol",
      }).settings.destinationSymbol,
    ).toBe("POL");
  });

  it("accepts all source chains and exclusions", () => {
    const allParsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      sourceChainIds: "all",
    });
    const excludedParsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      sourceChainIds: ["all", "!42161"],
    });

    expect(allParsed.settings.sourceChainIds).toEqual(SUPPORTED_CHAIN_IDS);
    expect(excludedParsed.settings.sourceChainIds).toEqual(SUPPORTED_CHAIN_IDS.filter((chainId) => chainId !== 42161));
  });

  it("requires an explicit source chain scope instead of scanning every network", () => {
    expect(() => parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      sourceChainIds: undefined,
    })).toThrow(/source chain scope/i);
  });

  it("accepts supported chain aliases for source and destination chains", () => {
    const parsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      sourceChainIds: ["ethereum", "bsc", "avalanche", "celo", "linea", "base"],
      destinationChainId: "polygon",
      destinationSymbol: "POL",
    });
    const excludedParsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      sourceChainIds: "all,!arbitrum",
      destinationChainId: "linea",
    });

    expect(parsed.settings.sourceChainIds).toEqual([1, 56, 43114, 42220, 59144, 8453]);
    expect(parsed.settings.destinationChainId).toBe(137);
    expect(excludedParsed.settings.sourceChainIds).toEqual(SUPPORTED_CHAIN_IDS.filter((chainId) => chainId !== 42161));
    expect(excludedParsed.settings.destinationChainId).toBe(59144);
  });

  it("accepts every execution-safe supported chain as an explicit destination", () => {
    for (const chain of SUPPORTED_CHAINS.filter((item) => item.executionSafe)) {
      const parsed = parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        sourceChainIds: "all",
        destinationChainId: String(chain.chainId),
        destinationSymbol: chain.nativeTokenSymbol,
      });

      expect(parsed.settings.sourceChainIds).toEqual(SUPPORTED_CHAIN_IDS);
      expect(parsed.settings.destinationChainId).toBe(chain.chainId);
      expect(parsed.settings.destinationSymbol).toBe(chain.nativeTokenSymbol);
    }
  });

  it("rejects source chain exclusions that remove every chain", () => {
    expect(() =>
      parseSweepHttpRequest("preview", {
        ...baseSweepRequest,
        sourceChainIds: ["all", ...SUPPORTED_CHAIN_IDS.map((chainId) => `!${chainId}`)],
      }),
    ).toThrow(/Invalid chain/);
  });

  it("rejects missing single-destination fields while defaulting ordinary numeric settings", () => {
    const requiredFields = [
      "destinationChainId",
      "destinationToken",
      "destinationSymbol",
    ] as const;

    for (const field of requiredFields) {
      const body = { ...baseSweepRequest };
      delete body[field];

      try {
        parseSweepHttpRequest("preview", body);
        throw new Error(`Expected missing ${field} to be rejected`);
      } catch (error) {
        expect(error).toBeInstanceOf(SweepDustError);
        expect((error as SweepDustError).details).toMatchObject({ field });
      }
    }

    const {
      minNetProfitUsd: _minNetProfitUsd,
      maxGasAndFeesUsd: _maxGasAndFeesUsd,
      ...withoutOrdinarySettings
    } = baseSweepRequest;
    expect(parseSweepHttpRequest("preview", withoutOrdinarySettings).settings).toMatchObject({
      minNetProfitUsd: "0",
      maxGasAndFeesUsd: "1",
    });
  });

  it("requires explicit sweep mode for HTTP Preview routes", () => {
    const { sweepMode: _sweepMode, ...withoutSweepMode } = baseSweepRequest;

    try {
      parseSweepHttpRequest("preview", withoutSweepMode);
      throw new Error("Expected missing sweepMode to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(SweepDustError);
      expect((error as SweepDustError).details).toMatchObject({ field: "sweepMode" });
    }

    expect(() => parseSweepHttpRequest("preflight", withoutSweepMode)).toThrow(/sweepMode is required/);
  });

  it("accepts maxFeePerOperationUsd as the public fee cap alias", () => {
    const {
      maxGasAndFeesUsd: _legacyFeeCap,
      ...request
    } = baseSweepRequest;

    expect(parseSweepHttpRequest("preview", {
      ...request,
      maxFeePerOperationUsd: "2.5",
    }).settings.maxGasAndFeesUsd).toBe("2.5");

    expect(() => parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      maxFeePerOperationUsd: "2.5",
      maxGasAndFeesUsd: "3",
    })).toThrow(/Fee cap fields must match/);
  });
});

describe("localApiTokenFromEnv", () => {
  it("uses a strong configured local API token instead of the generated fallback", () => {
    const configured = "configured-local-api-token-1234567890";

    expect(localApiTokenFromEnv({ SWEEP_DUST_API_TOKEN: configured }, "generated-token-1234567890")).toBe(
      configured,
    );
  });

  it("falls back to the generated per-process token when no local API token is configured", () => {
    expect(localApiTokenFromEnv({}, "generated-token-1234567890")).toBe("generated-token-1234567890");
  });

  it("rejects weak configured local API tokens", () => {
    expect(() => localApiTokenFromEnv({ SWEEP_DUST_API_TOKEN: "short-token" }, "generated-token-1234567890"))
      .toThrow("SWEEP_DUST_API_TOKEN must be at least 32 characters");
  });
});

describe("createJsonResponse", () => {
  it("serializes bigint values for HTTP responses", () => {
    expect(createJsonResponse({ amount: 123n }).body).toBe('{"amount":"123"}');
  });

  it("accepts a user-selected dust threshold above the UI default", () => {
    const parsed = parseSweepHttpRequest("preview", {
      ...baseSweepRequest,
      maxDustUsdPerToken: "200",
      maxTotalSweepUsd: "1000",
    });

    expect(parsed.settings).toMatchObject({
      maxDustUsdPerToken: "200",
      maxTotalSweepUsd: "10000",
    });
  });

  it("applies local browser hardening headers to JSON and HTML responses", () => {
    for (const response of [
      createJsonResponse({ ok: true }),
      createTextResponse("<!doctype html>", "text/html; charset=utf-8"),
    ]) {
      expect(response.headers).toMatchObject({
        "cache-control": "no-store",
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-resource-policy": "same-origin",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
      });
    }
  });
});

describe("assertJsonRequestHeaders", () => {
  it("accepts application/json with an optional charset and identity encoding", () => {
    expect(() => assertJsonRequestHeaders("application/json", undefined)).not.toThrow();
    expect(() => assertJsonRequestHeaders("Application/JSON; charset=utf-8", "identity")).not.toThrow();
  });

  it.each([undefined, "text/plain", "application/x-www-form-urlencoded"])(
    "rejects unsupported JSON content type %j",
    (contentType) => {
      expect(() => assertJsonRequestHeaders(contentType, undefined)).toThrow(/Content-Type application\/json/);
    },
  );

  it("rejects compressed request bodies", () => {
    expect(() => assertJsonRequestHeaders("application/json", "gzip")).toThrow(/Compressed JSON/);
  });
});

describe("readJsonBodyFromString", () => {
  it("rejects malformed JSON as an invariant failure", () => {
    expect(() => readJsonBodyFromString("{bad json")).toThrow(/Malformed JSON body/);
  });

  it("rejects oversized JSON bodies", () => {
    const body = JSON.stringify({ value: "x".repeat(65_536) });

    expect(() => readJsonBodyFromString(body)).toThrow(/JSON body is too large/);
  });
});

describe("assertJsonBodyContentLength", () => {
  it("accepts absent and bounded request lengths", () => {
    expect(() => assertJsonBodyContentLength(undefined)).not.toThrow();
    expect(() => assertJsonBodyContentLength("65536")).not.toThrow();
  });

  it.each(["-1", "1.5", "not-a-number", "9007199254740992"])(
    "rejects invalid request length %s",
    (value) => {
      expect(() => assertJsonBodyContentLength(value)).toThrow(/Invalid Content-Length header/);
    },
  );

  it("rejects oversized and duplicated request lengths before reading the stream", () => {
    expect(() => assertJsonBodyContentLength("65537")).toThrow(/JSON body is too large/);
    expect(() => assertJsonBodyContentLength(["1", "2"])).toThrow(/Invalid Content-Length header/);
  });
});

describe("handleHttpRequest", () => {
  beforeEach(() => {
    process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL = "1";
  });

  afterEach(() => {
    delete process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL;
  });

  it("returns the machine-readable API contract", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/contract",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    const contract = JSON.parse(response.body);
    expect(contract.schemas.sweepSettings.required).toContain("sourceChainIds");
    expect(contract.schemas.sweepSettings.required).not.toContain("maxTotalSweepUsd");
    const sourceChainStringPattern = contract.schemas.sweepSettings.properties.sourceChainIds.oneOf[0].items.oneOf[1].pattern;
    const sourceChainCommaStringPattern = contract.schemas.sweepSettings.properties.sourceChainIds.oneOf[1].pattern;
    const destinationChainStringPattern = contract.schemas.sweepSettings.properties.destinationChainId.oneOf[1].pattern;
    expect(new RegExp(sourceChainStringPattern).test("!OP Mainnet")).toBe(true);
    expect(new RegExp(sourceChainStringPattern).test("!Polygon PoS")).toBe(true);
    expect(new RegExp(sourceChainStringPattern).test("ethereum")).toBe(true);
    expect(new RegExp(sourceChainCommaStringPattern).test("all,!OP Mainnet,!Polygon PoS")).toBe(true);
    expect(new RegExp(sourceChainCommaStringPattern).test("all,ethereum")).toBe(true);
    expect(new RegExp(destinationChainStringPattern).test("Linea")).toBe(true);
    expect(new RegExp(destinationChainStringPattern).test("OP Mainnet")).toBe(true);
    expect(new RegExp(destinationChainStringPattern).test("ethereum")).toBe(true);
    const nativeSweepPercentPattern = contract.schemas.sweepSettings.properties.nativeSweepPercent.pattern;
    const slippagePercentPattern = contract.schemas.sweepSettings.properties.slippagePercent.pattern;
    const maxSlippagePercentPattern = contract.schemas.sweepSettings.properties.maxSlippagePercent.pattern;
    expect(new RegExp(nativeSweepPercentPattern).test("100")).toBe(true);
    expect(new RegExp(nativeSweepPercentPattern).test("100.01")).toBe(false);
    expect(new RegExp(slippagePercentPattern).test("10")).toBe(true);
    expect(new RegExp(slippagePercentPattern).test("5.01")).toBe(true);
    expect(new RegExp(slippagePercentPattern).test("10.01")).toBe(false);
    expect(new RegExp(maxSlippagePercentPattern).test("10")).toBe(true);
    expect(new RegExp(maxSlippagePercentPattern).test("5.01")).toBe(true);
    expect(new RegExp(maxSlippagePercentPattern).test("10.01")).toBe(false);
    expect(contract.schemas.sweepSettings.properties.riskMode).toEqual({
      enum: ["safe-only", "include-unknown"],
      description: expect.stringContaining("Unknown tokens remain fail-closed"),
    });
    for (const requestSchema of [
      "previewSweepRequest",
      "preflightSweepRequest",
      "skillSweepDustExecuteRequest",
      "submitJobRequest",
      "executeSweepRequest",
    ]) {
      expect(contract.schemas[requestSchema].unevaluatedProperties).toBe(false);
    }
    expect(contract.schemas.previewSweepRequest.allOf).toBeUndefined();
    expect(contract.schemas.previewSweepRequest.oneOf).toEqual([
      expect.objectContaining({
        type: "object",
        required: ["intent"],
        description: expect.stringContaining("one-phrase Preview input"),
      }),
      expect.objectContaining({
        allOf: [
          { $ref: "#/schemas/sweepSettings" },
          { not: { required: ["intent"] } },
        ],
        description: expect.stringContaining("Explicit operator Preview input"),
      }),
    ]);
    expect(contract.schemas.previewSweepRequest.optionalProperties.intent).toMatchObject({
      type: "string",
      maxLength: maxPreviewNaturalIntentLength,
    });
    expect(contract.schemas.submitJobRequest.properties.previewIntentToken.maxLength).toBe(4096);
    expect(contract.schemas.executeSweepRequest.properties.previewIntentToken.maxLength).toBe(4096);
    expect(contract.schemas.preflightSweepRequest.optionalProperties.previewIntentToken.maxLength).toBe(4096);
    expect(contract.endpoints.skillSweepDustPreview).toMatchObject({
      method: "POST",
      path: "/skills/sweep-dust/preview",
      requestSchema: "previewSweepRequest",
      responseSchema: "skillSweepDustPreviewResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
    });
    expect(contract.endpoints.skillSweepDustPreviewJobCreate).toMatchObject({
      method: "POST",
      path: "/skills/sweep-dust/preview-jobs",
      requestSchema: "previewSweepRequest",
      responseSchema: "previewJobAcceptedResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
    });
    expect(contract.endpoints.skillSweepDustPreviewJobGet).toMatchObject({
      method: "GET",
      path: "/skills/sweep-dust/preview-jobs/{previewJobId}",
      responseSchema: "previewJobPollResponse",
    });
    expect(contract.endpoints.skillSweepDustPreviewJobCancel).toMatchObject({
      method: "POST",
      path: "/skills/sweep-dust/preview-jobs/{previewJobId}/cancel",
      responseSchema: "previewJobAcceptedResponse",
    });
    expect(contract.schemas.previewJob.required).toEqual(["id", "status", "progress"]);
    expect(contract.schemas.previewJob.properties.failure).toEqual({
      $ref: "#/schemas/previewJobFailure",
    });
    expect(contract.schemas.previewJobPollResponse.properties.preview).toEqual({
      $ref: "#/schemas/sweepPreview",
    });
    expect(contract.endpoints.skillSweepDustExecute).toMatchObject({
      method: "POST",
      path: "/skills/sweep-dust/execute",
      requestSchema: "skillSweepDustExecuteRequest",
      responseSchema: "skillSweepDustExecuteResponse",
      requiresApiToken: true,
      requiresLocalOrigin: true,
      requiresPreviewIntent: true,
      requiresSingleUsePreviewIntent: true,
      requiresConsentObject: true,
    });
    expect(contract.schemas.skillSweepDustPreviewResponse.required).toEqual(expect.arrayContaining([
      "skill",
      "summary",
      "consent",
      "previewIntent",
    ]));
    expect(contract.schemas.skillSweepDustPreviewResponse.properties.inventoryParity).toEqual({
      $ref: "#/schemas/skillSweepDustInventoryParity",
    });
    expect(contract.schemas.skillSweepDustSummary.properties.scanCoverage).toEqual({
      $ref: "#/schemas/balanceScanCoverage",
    });
    expect(contract.schemas.sweepPreview.properties.scanCoverage).toEqual({
      $ref: "#/schemas/balanceScanCoverage",
    });
    expect(contract.schemas.balanceScanCoverage.required).toEqual([
      "requestedChainIds",
      "completedChainIds",
      "failedChainIds",
      "uncoveredChainIds",
      "complete",
    ]);
    expect(contract.schemas.skillSweepDustPreviewResponse.properties.previewIntent).toEqual({
      $ref: "#/schemas/skillSweepDustPreviewIntent",
    });
    expect(contract.schemas.skillSweepDustPreviewIntent.required).toEqual([
      "expiresAtUnixSeconds",
      "binding",
    ]);
    expect(contract.schemas.skillSweepDustPreviewIntent.properties.binding).toEqual({
      const: "local-encrypted-preview-session",
    });
    expect(contract.schemas.skillSweepDustPreviewIntent.properties).toHaveProperty("token");
    expect(contract.schemas.skillSweepDustPreviewIntent.properties).not.toHaveProperty("previewHash");
    expect(contract.schemas.skillSweepDustPreviewIntent.properties).not.toHaveProperty("tokenRegistryHash");
    expect(contract.schemas.skillSweepDustPreviewIntent.properties).not.toHaveProperty("settingsHash");
    expect(contract.schemas.skillSweepDustPreviewIntent.properties).not.toHaveProperty("serverInstanceId");
    expect(contract.schemas.previewSweepResponse.properties.inventoryParity).toEqual({
      $ref: "#/schemas/skillSweepDustInventoryParity",
    });
    expect(contract.schemas.skillSweepDustInventoryParity.properties.redacted.const).toBe(true);
    expect(contract.schemas.skillSweepDustInventoryParity.required).toEqual(expect.arrayContaining([
      "blockedReasonExplanations",
    ]));
    expect(contract.schemas.skillSweepDustInventoryParity.properties.inventoryCoverageExplanation).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["count", "explanation", "nextAction"],
    });
    expect(contract.schemas.skillSweepDustInventoryParity.required).toContain("inventoryCoverageExplanation");
    expect(contract.schemas.skillSweepDustInventoryParity.properties.blockedDiagnosticDetails).toEqual({
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: { type: "integer", minimum: 1 },
      },
    });
    expect(contract.schemas.skillSweepDustInventoryParity.properties.blockedReasonExplanations.items.required).toEqual([
      "group",
      "count",
      "explanation",
      "nextAction",
    ]);
    expect(contract.schemas.skillSweepDustInventoryParity.properties.blockedReasonGroups.required).toEqual(expect.arrayContaining([
      "unsafeGoPlus",
      "noLiquidityEvidence",
      "rawBalanceUnavailable",
      "noQuote",
      "policyOrCaps",
      "gasReserveProtected",
    ]));
    expect(contract.schemas.job.properties.chainExecutionCompletedCount).toEqual(expect.objectContaining({
      type: "integer",
      description: expect.stringContaining("Pending"),
    }));
    expect(contract.schemas.job.properties.chainExecutionRemainingCount).toEqual(expect.objectContaining({
      type: "integer",
      description: expect.stringContaining("Pending is not success"),
    }));
    expect(contract.schemas.job.required).toEqual(expect.arrayContaining([
      "chainExecutionTotalCount",
      "chainExecutionCompletedCount",
      "chainExecutionFailedCount",
      "chainExecutionRemainingCount",
    ]));
    expect(contract.schemas.job.properties.executionFailureCategory).toEqual(expect.objectContaining({
      enum: [...publicExecutionFailureCategories],
      description: expect.stringContaining("Raw execution errors"),
    }));
    expect(contract.schemas.skillSweepDustSummary.required).toEqual(expect.arrayContaining([
      "feeBreakdown",
      "cleanupCostUsd",
      "quotePlanReady",
      "executionAuthorityVerified",
      "submissionReady",
      "executionReady",
      "recommendedAction",
      "maxSlippagePercent",
      "quoteStrategy",
    ]));
    expect(contract.schemas.skillSweepDustSummary.properties.feeBreakdown).toEqual({
      "$ref": "#/schemas/sweepPreviewFeeBreakdown",
    });
    expect(contract.schemas.sweepPreview.additionalProperties).toBe(false);
    expect(contract.schemas.sweepPreview.properties.totals.required).toEqual(expect.arrayContaining([
      "estimatedFeesUsd",
      "feeBreakdown",
      "expectedNetUsd",
      "cleanupCostUsd",
    ]));
    expect(contract.schemas.sweepPreviewFeeBreakdown).toMatchObject({
      additionalProperties: false,
      properties: {
        reportingMode: { enum: ["agent_wallet_components", "agent_wallet_aggregate_only"] },
        sweepDustServiceFeeUsd: { const: "0" },
        metamaskServiceFeeUsd: { type: ["string", "null"] },
        networkAndBridgeFeesUsd: { type: ["string", "null"] },
      },
    });
    expect(contract.schemas.skillSweepDustSummary.properties.tokenRegistryHash).toBeUndefined();
    expect(contract.schemas.skillSweepDustSummary.properties.previewHash).toBeUndefined();
    expect(contract.schemas.skillSweepDustSummary.properties.expectedResult).toMatchObject({ type: "string" });
    expect(contract.schemas.skillSweepDustSummary.properties.recommendedAction).toMatchObject({ type: "string" });
    expect(contract.schemas.skillSweepDustSummary.properties.executionReady).toMatchObject({ type: "boolean" });
    expect(contract.schemas.skillSweepDustSummary.properties.executionReady).toMatchObject({ deprecated: true });
    expect(contract.schemas.skillSweepDustSummary.properties.quotePlanReady).toMatchObject({ type: "boolean" });
    expect(contract.schemas.skillSweepDustSummary.properties.executionAuthorityVerified).toEqual(expect.objectContaining({ const: false }));
    expect(contract.schemas.skillSweepDustSummary.properties.submissionReady).toEqual(expect.objectContaining({ const: false }));
    expect(contract.schemas.skillSweepDustSummary.properties.maxSlippagePercent).toEqual({ type: "string" });
    expect(contract.schemas.skillSweepDustSummary.required).toContain("sweepMode");
    expect(contract.schemas.skillSweepDustSummary.required).not.toContain("assetPreview");
    expect(contract.schemas.skillSweepDustSummary.required).not.toEqual(expect.arrayContaining([
      "destinationChainId",
      "destinationToken",
      "destinationSymbol",
      "slippagePercent",
    ]));
    expect(contract.schemas.skillSweepDustSummary.properties.sweepMode).toEqual({
      enum: ["single-destination", "per-chain-native"],
    });
    expect(contract.schemas.skillSweepDustSummary.properties.slippagePercent).toBeUndefined();
    expect(contract.schemas.skillSweepDustSummary.properties.assetPreview).toBeUndefined();
    expect(contract.schemas.skillSweepDustPreviewResponse.required).toContain("advanced");
    expect(contract.schemas.skillSweepDustPreviewResponse.properties.advanced).toEqual({
      "$ref": "#/schemas/skillSweepDustAdvanced",
    });
    expect(contract.schemas.skillSweepDustAdvanced).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining(["redacted", "assetPreview", "blockedReasonExplanations"]),
    });
    expect(contract.schemas.skillSweepDustAdvanced.properties.assetPreview).toEqual({
      "$ref": "#/schemas/skillSweepDustAssetPreview",
    });
    expect(contract.schemas.skillSweepDustAdvanced.properties.sourceNativeFallback).toEqual({
      "$ref": "#/schemas/skillSweepDustSourceNativeFallback",
    });
    expect(contract.schemas.skillSweepDustSourceNativeFallback).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining([
        "attemptedGroupCount",
        "acceptedGroupCount",
        "rejectionCodeCounts",
        "redacted",
      ]),
    });
    expect(contract.schemas.skillSweepDustAssetPreview).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining([
        "selectedAssetOmittedCount",
        "blockedAssetOmittedCount",
        "selectedAssets",
        "blockedAssets",
        "redacted",
      ]),
    });
    expect(contract.schemas.skillSweepDustAssetPreview.properties.selectedAssets).toMatchObject({
      maxItems: 512,
    });
    expect(contract.schemas.skillSweepDustAssetPreview.properties.blockedAssets).toMatchObject({
      maxItems: 512,
    });
    expect(contract.schemas.skillSweepDustSelectedAssetPreview).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining(["type", "sourceChainId", "estimatedFeeUsd", "admission"]),
      properties: expect.objectContaining({
        admission: { const: "AUTO_ELIGIBLE" },
      }),
    });
    expect(contract.schemas.previewTokenSelection.properties.tokens.items).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining(["id", "chainId", "assetKind", "tokenFingerprint", "admission", "selected"]),
      properties: expect.objectContaining({
        assetKind: { enum: ["erc20", "native"], description: expect.stringContaining("Native rows") },
        admission: { const: "AUTO_ELIGIBLE" },
      }),
    });
    expect(contract.schemas.skillSweepDustBlockedAssetPreview).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining(["chainId", "group", "reasonCode", "admission"]),
      properties: expect.objectContaining({
        admission: { enum: ["TECHNICALLY_UNAVAILABLE", "HARD_BLOCKED"] },
      }),
    });
    expect(contract.schemas.skillSweepDustSkipReasonCount.properties.diagnosticCode).toEqual({
      enum: [...skippedDiagnosticCodes],
    });
    expect(contract.schemas.skillSweepDustSummary.required).toEqual(expect.arrayContaining([
      "executionGroupCount",
      "expectedResult",
    ]));
    expect(contract.schemas.previewSweepResponse.required).toContain("previewSummary");
    expect(contract.schemas.previewSweepResponse.properties.previewSummary).toEqual({
      "$ref": "#/schemas/sweepPreviewSummary",
    });
    expect(contract.schemas.sweepPreviewSummary).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining([
        "sweepMode",
        "sourceChainIds",
        "cleanupCostUsd",
        "executableStepCount",
        "skippedCount",
        "expectedResult",
        "summaryLimit",
        "redacted",
      ]),
      properties: expect.objectContaining({
        redacted: { const: true },
        topSkipReasons: expect.objectContaining({ maxItems: 5 }),
        summaryLimit: expect.objectContaining({
          additionalProperties: false,
          required: ["includedStepCount", "includedSkippedAssetCount", "maxTopSkipReasons"],
          properties: expect.objectContaining({
            includedStepCount: { const: 0 },
            includedSkippedAssetCount: { const: 0 },
            maxTopSkipReasons: { const: 5 },
          }),
        }),
      }),
    });
    expect(contract.schemas.publicSweepExecutionOutcomeSummary).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining([
        "summaryLimit",
        "submittedAssets",
        "failedAssets",
        "skippedAssets",
        "outcomes",
      ]),
      properties: expect.objectContaining({
        submittedAssets: expect.objectContaining({ maxItems: 20 }),
        failedAssets: expect.objectContaining({ maxItems: 20 }),
        skippedAssets: expect.objectContaining({ maxItems: 20 }),
        outcomes: expect.objectContaining({ maxItems: 20 }),
        summaryLimit: expect.objectContaining({
          properties: expect.objectContaining({
            maxOutcomeRows: { const: 20 },
            includedOutcomeCount: { type: "integer", minimum: 0, maximum: 20 },
          }),
        }),
      }),
    });
    expect(contract.schemas.skillSweepDustSummary.required).not.toContain("batchCandidateGroupCount");
    expect(contract.schemas.skillSweepDustSummary.required).not.toContain("currentExecutionMode");
    expect(contract.schemas.skillSweepDustSummary.properties).not.toHaveProperty("batchCandidateGroupCount");
    expect(contract.schemas.skillSweepDustSummary.properties).not.toHaveProperty("currentExecutionMode");
    expect(contract.schemas.skillSweepDustSummary.properties.caps.required).toContain("selectedPreviewValueUsd");
    expect(contract.schemas.quoteProviderStatus.properties.capabilities.required).toEqual(expect.arrayContaining([
      "smarterSwapRouting",
      "gaslessSwap",
      "atomicMultiTokenBatch",
      "integratorServiceFee",
    ]));
    expect(contract.schemas.quoteProviderStatus.properties.capabilities.properties).toMatchObject({
      smarterSwapRouting: { const: false },
      gaslessSwap: { const: false },
      atomicMultiTokenBatch: { const: false },
      integratorServiceFee: { const: false },
    });
    expect(contract.schemas.quoteProviderStatus.required).toContain("capabilitySummary");
    expect(contract.schemas.quoteProviderStatus.properties.capabilitySummary).toMatchObject({
      additionalProperties: false,
      required: [
        "reviewedCliMajor",
        "quoteHandlesReady",
        "statusPollingReady",
        "sequentialFallback",
        "experimentalExecutionDisabled",
        "experimentalCapabilitiesAdvertised",
      ],
      properties: {
        sequentialFallback: { const: true },
        experimentalExecutionDisabled: { const: true },
        experimentalCapabilitiesAdvertised: { type: "boolean" },
      },
    });
    expect(contract.schemas.skillSweepDustConsent.required).toEqual(expect.arrayContaining([
      "maxSlippagePercent",
      "quoteStrategy",
      "maxFeePerOperationUsd",
      "executionProvider",
      "cleanupCostUsd",
    ]));
    expect(contract.schemas.skillSweepDustConsent.required).not.toContain("maxTotalSweepUsd");
    expect(contract.schemas.skillSweepDustConsent.required).not.toContain("serviceFee");
    expect(contract.schemas.skillSweepDustConsent.properties.maxSlippagePercent).toEqual({ type: "string" });
    expect(contract.schemas.skillSweepDustConsent.properties.quoteStrategy).toMatchObject({
      type: "array",
      uniqueItems: true,
    });
    expect(contract.schemas.skillSweepDustConsent.properties.executionBoundary.const).toBe("metamask-agent-wallet");
    expect(contract.schemas.skillSweepDustConsent.properties.executionProvider.const).toBe("metamask-agent-wallet");
    expect(contract.schemas.skillSweepDustConsent.properties).not.toHaveProperty("serviceFee");
    expect(contract.schemas.guardModePolicy.required).toEqual(expect.arrayContaining([
      "executionProvider",
      "serviceFee",
    ]));
    expect(contract.schemas.guardModePolicy.properties.executionProvider.const).toBe("metamask-agent-wallet");
    expect(contract.schemas.guardModePolicy.properties.serviceFee).toEqual({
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
    });
    expect(contract.schemas.skillSweepDustConsent.properties.requiredConsent.const).toBe("EXECUTE_REAL_SWAPS");
    expect(contract.schemas.skillSweepDustExecuteRequest.required).toEqual(expect.arrayContaining([
      "idempotencyKey",
      "previewIntentToken",
      "consent",
    ]));
    expect(contract.schemas.skillSweepDustExecuteRequest.properties.consent).toEqual({
      $ref: "#/schemas/skillSweepDustConsent",
    });
    expect(contract.schemas.skillSweepDustExecuteResponse.required).toEqual(expect.arrayContaining(["skill", "job", "execution"]));
    expect(contract.schemas.skillSweepDustExecuteResponse.properties.execution).toEqual({
      $ref: "#/schemas/skillSweepDustExecutionSubmission",
    });
    expect(contract.schemas.skillSweepDustExecutionSubmission.required).toEqual([
      "model",
      "scanConcurrency",
      "sweepMode",
      "sourceChainIds",
      "progressSurface",
      "completionSemantics",
      "nextAction",
    ]);
    expect(contract.schemas.skillSweepDustExecutionSubmission.properties.model.const).toBe("chain-by-chain");
    expect(contract.schemas.skillSweepDustExecutionSubmission.properties.scanConcurrency.const).toBe(1);
    expect(contract.schemas.skillSweepDustExecutionSubmission.properties.completionSemantics).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["pendingIsSuccess", "pendingStatuses", "terminalStatuses", "recoverySurface"],
      properties: {
        pendingIsSuccess: { const: false },
        pendingStatuses: { type: "array", items: { enum: ["queued", "running", "awaiting_mfa"] } },
        terminalStatuses: { type: "array", items: { enum: ["completed", "failed", "cancelled"] } },
        recoverySurface: { const: "job-diagnostics" },
      },
    });
    expect(contract.schemas.metamaskExtensionDustSweepIntent.required).toEqual(expect.arrayContaining([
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
    ]));
    expect(contract.schemas.metamaskExtensionDustSweepIntent).toMatchObject({
      deprecated: true,
      executionAuthority: false,
    });
    expect(contract.schemas.metamaskExtensionDustSweepIntent.description).toContain(
      "Breaking removal requires a separate explicit approval",
    );
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.action.const).toBe("metamask.extension.sweepDust");
    expect(contract.schemas.sweepSettings.properties.nativeGasFundingChainIds.description).toContain(
      "fund native gas top-ups",
    );
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.executionBoundary.const).toBe("metamask-agent-wallet");
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.policyScope).toEqual({
      $ref: "#/schemas/sweepPolicyScope",
    });
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.guardModePolicy).toEqual({
      $ref: "#/schemas/guardModePolicy",
    });
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.previewIntent).toEqual({
      $ref: "#/schemas/previewIntent",
    });
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.skippedDiagnosticCodes.items.enum).toEqual(
      expect.arrayContaining([
        "risk_not_executable",
        "balance_raw_unavailable",
        "balance_zero_raw",
        "policy_dust_min",
        "policy_dust_max",
        "policy_not_dust",
        "policy_zero_balance",
        "policy_native_reserve_protected",
        "policy_native_gas_top_up",
        "policy_native_gas_top_up_quote_unavailable",
        "policy_native_gas_top_up_funding_reserve",
        "policy_native_gas_top_up_sweep_cap",
        "policy_native_gas_top_up_fee_cap",
        "policy_native_gas_top_up_route_quality",
        "policy_native_gas_top_up_scope",
        "policy_route_quality",
        "no_quote_insufficient_native_gas",
        "no_quote_agent_wallet_unavailable",
        "no_quote_agent_wallet_timeout",
        "no_quote_agent_wallet_rate_limited",
        "no_quote_agent_wallet_cannot_sell",
        "no_quote_route_unsupported",
        "no_quote_liquidity_unavailable",
        "no_quote_agent_wallet_identity_unverified",
        "no_quote_agent_wallet_validation_failed",
        "no_quote_agent_wallet_security_warning",
        "no_quote_agent_wallet_quote_expired",
        "no_quote_agent_wallet_quote_handle_missing",
        "no_quote_agent_wallet_command_failed",
        "no_quote_agent_wallet_failed",
        "unsupported_destination_native",
      ]),
    );
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.nativeQuoteBinding.required).toEqual(
      expect.arrayContaining([
        "sourceSymbol",
        "destinationSymbol",
        "sourceChainId",
        "destinationChainId",
        "amount",
        "slippagePercent",
        "quoteStrategy",
      ]),
    );
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.nativeQuoteBinding.properties).toEqual(
      expect.objectContaining({
        destAssetAmountRaw: { type: "string", pattern: "^[1-9]\\d{0,77}$" },
        minDestAssetAmountRaw: { type: "string", pattern: "^[1-9]\\d{0,77}$" },
      }),
    );
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.nativeExecuteBinding.required).toEqual(
      expect.arrayContaining([
        "previewIntentHash",
        "tokenRegistryHash",
        "policyExpiresAtUnixSeconds",
        "sourceChainIds",
        "nativeGasReserveUsd",
        "maxGasAndFeesUsd",
        "slippagePercent",
        "maxSlippagePercent",
        "quoteStrategy",
      ]),
    );
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.nativeExecuteBinding.required).not.toEqual(
      expect.arrayContaining(["destinationChainId", "destinationToken", "destinationAsset", "destinationSymbol"]),
    );
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.nativeExecuteBinding.allOf).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          if: expect.objectContaining({
            properties: { sweepMode: { const: "single-destination" } },
          }),
          then: expect.objectContaining({
            required: expect.arrayContaining(["destinationChainId", "destinationToken", "destinationAsset", "destinationSymbol"]),
          }),
        }),
        expect.objectContaining({
          if: expect.objectContaining({
            properties: { sweepMode: { const: "per-chain-native" } },
          }),
          then: expect.objectContaining({
            not: expect.objectContaining({
              anyOf: expect.arrayContaining([
                { required: ["destinationChainId"] },
                { required: ["destinationToken"] },
                { required: ["destinationAsset"] },
                { required: ["destinationSymbol"] },
              ]),
            }),
          }),
        }),
      ]),
    );
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.backgroundExecution).toMatchObject({
      type: "object",
      required: [
        "startMode",
        "chainExecutionStrategy",
        "scanConcurrency",
        "fullWalletPreScanRequired",
      ],
      properties: {
        startMode: { const: "after-agent-start" },
        chainExecutionStrategy: { const: "scan-quote-execute-one-chain-at-a-time" },
        scanConcurrency: { const: 1 },
        fullWalletPreScanRequired: { const: false },
      },
    });
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.hostExecutionProhibitions.required).toEqual(
      expect.arrayContaining([
        "localAppMustNotReceive",
        "hostMustNotExpose",
      ]),
    );
    expect(
      contract.schemas.metamaskExtensionDustSweepIntent.properties.hostExecutionProhibitions.properties
        .localAppMustNotReceive.items.enum,
    ).toEqual(expect.arrayContaining([
      "raw-calldata",
      "raw-transaction-request",
      "provider-request",
      "signing-method",
      "approval-payload",
      "third-party-router-payload",
      "quote-id-preview-data",
    ]));
    expect(
      contract.schemas.metamaskExtensionDustSweepIntent.properties.hostExecutionProhibitions.properties
        .hostMustNotExpose.items.enum,
    ).toEqual(expect.arrayContaining([
      "private-key-material",
      "mnemonic-material",
      "byok-secret",
      "raw-provider-diagnostics",
      "execution-provider-fallback",
    ]));
    expect(contract.schemas.sweepPreviewSkip.required).toEqual(expect.arrayContaining([
      "diagnosticCode",
    ]));
    expect(contract.schemas.sweepPreviewSkip.required).not.toContain("token");
    expect(contract.schemas.sweepPreviewSkip.properties).not.toHaveProperty("token");
    expect(contract.schemas.sweepPolicyScopeToken.required).toEqual(["chainId", "symbol", "maxUsdValue"]);
    expect(contract.schemas.sweepPolicyScopeToken.properties).not.toHaveProperty("token");
    expect(contract.schemas.guardModePolicy.properties.tokenRecipientAllowlistAddress).toEqual({
      const: "connected-wallet",
      description: expect.stringContaining("Redacted"),
    });
    expect(contract.schemas.sweepPreview.required).toContain("sourceAddressFingerprint");
    expect(contract.schemas.sweepPreview.properties.sourceAddressFingerprint).toMatchObject({
      type: "string",
      pattern: expect.stringContaining("unavailable"),
      description: expect.stringContaining("source wallet bound to this Preview"),
    });
    expect(contract.schemas.previewSweepResponse.properties.policy).toEqual({
      $ref: "#/schemas/publicSweepPolicy",
    });
    expect(contract.schemas.publicSweepPolicy.required).toEqual(expect.arrayContaining([
      "sweepMode",
      "sourceChainIds",
      "nativeGasFundingChainIds",
      "tokenPermissionCount",
      "maxGasAndFeesUsd",
      "minNetProfitUsd",
      "expiry",
    ]));
    expect(contract.schemas.publicSweepPolicy.required).not.toEqual(expect.arrayContaining([
      "destinationChainId",
      "destinationToken",
      "destinationAssetType",
      "destinationSymbol",
    ]));
    expect(contract.schemas.publicSweepPolicy.properties.destinationChainId.description).toContain(
      "omitted for per-chain-native",
    );
    expect(contract.schemas.publicSweepPolicy.properties.destinationToken).toEqual({
      const: "native",
      description: expect.stringContaining("omitted for per-chain-native"),
    });
    expect(contract.schemas.sweepPreviewSkip.properties.diagnosticCode.enum).toEqual([...skippedDiagnosticCodes]);
    expect(contract.schemas.metamaskExtensionDustSweepIntent.properties.mustRequireFreshApprovalWhen.items.enum).toEqual(
      expect.arrayContaining([
        "recipient-allowlist-changed",
        "token-registry-hash-changed",
        "skipped-diagnostic-code-changed",
        "max-executable-quote-delta-exceeded",
        "preview-hash-changed",
      ]),
    );
    expect(contract.schemas.doctorLiveReadinessSummary.required).toEqual(expect.arrayContaining([
      "nextAction",
    ]));
    expect(contract.schemas.doctorLiveReadinessSummary.properties.nextAction.enum).toEqual(expect.arrayContaining([
      "ready",
      "fix-invalid-guards",
      "harden-storage",
      "install-reviewed-agent-wallet-cli",
      "refresh-agent-wallet-session",
      "set-live-guards",
    ]));
    expect(contract.schemas.doctorLiveReadinessSummary.properties).not.toHaveProperty("testPrivateKeyConfigured");
    expect(contract.schemas.doctorLiveReadinessSummary.properties).not.toHaveProperty("testPrivateKeyEnvPresent");
    expect(contract.schemas.doctorLiveReadinessSummary.properties).not.toHaveProperty("testPrivateKeyDotenvConfigured");
    expect(contract.schemas.executeSweepResponse.description).toContain("excludes wallet and token addresses");
    expect(contract.schemas.previewSweepResponse.description).toContain("excludes wallet and token addresses");
    expect(contract.schemas.publicSweepExecutionResult.properties).toMatchObject({
      completionEvidence: {
        enum: ["none", "agent_wallet_terminal", "transaction_hash_observed", "user_operation_hash_observed"],
      },
      independentFinalityVerified: { const: false },
      executionStateUncertain: { type: "boolean" },
      executionGroupTotalCount: { type: "integer", minimum: 0 },
      executionGroupCompletedCount: { type: "integer", minimum: 0 },
      executionGroupFailedCount: { type: "integer", minimum: 0 },
      executionGroupRemainingCount: { type: "integer", minimum: 0 },
      outcomeSummary: { $ref: "#/schemas/publicSweepExecutionOutcomeSummary" },
      needsAttention: { type: "boolean" },
      recoveryAction: { enum: ["inspect_audit"] },
      recoveryHint: { type: "string" },
    });
    expect(contract.schemas.publicSweepExecutionOutcomeSummary.properties).toMatchObject({
      receivedAssets: { type: "array", items: { $ref: "#/schemas/publicSweepReceivedAsset" } },
      estimatedFeeUsdByChain: { type: "array", items: { $ref: "#/schemas/publicSweepFeeByChain" } },
      outcomeCountsByChain: { type: "array", items: { $ref: "#/schemas/publicSweepOutcomeCountsByChain" } },
      failedAssets: { type: "array", items: { $ref: "#/schemas/publicSweepSkippedAsset" } },
      skippedAssets: { type: "array", items: { $ref: "#/schemas/publicSweepSkippedAsset" } },
      outcomes: { type: "array", items: { $ref: "#/schemas/publicSweepAssetExecutionOutcome" } },
    });
    expect(contract.schemas.publicSweepSkippedAsset.properties.reason.description).toContain(
      "raw provider diagnostics are never exposed",
    );
    expect(contract.schemas.publicSweepSkippedAsset.properties.reasonCode).toEqual({
      enum: [...publicAssetOutcomeReasonCodes],
    });
    expect(contract.schemas.publicSweepAssetExecutionOutcome.properties.reason.description).toContain(
      "raw provider diagnostics are never exposed",
    );
    expect(contract.schemas.publicSweepAssetExecutionOutcome.properties.reasonCode).toEqual({
      enum: [...publicAssetOutcomeReasonCodes],
    });
    expect(contract).toMatchObject({
      name: "Sweep Dust Agent Wallet API",
      endpoints: {
        previewSweep: {
          method: "POST",
          path: "/sweeps/preview",
          responseSchema: "previewSweepResponse",
        },
        preflightSweep: {
          method: "POST",
          path: "/sweeps/preflight",
          responseSchema: "sweepPreflightResponse",
          requiresApiToken: true,
          requiresLocalOrigin: true,
          description: expect.stringContaining("ready:false"),
        },
        executeSweep: {
          method: "POST",
          path: "/sweeps/execute",
          responseSchema: "executeSweepResponse",
          requiresConsent: "EXECUTE_REAL_SWAPS",
          requiresPreviewIntent: true,
          requiresSingleUsePreviewIntent: true,
          rejectsWhenActiveJobExists: true,
        },
        submitJob: {
          method: "POST",
          path: "/jobs",
          requiresConsent: "EXECUTE_REAL_SWAPS",
          requiresIdempotencyKey: true,
          requiresPreviewIntent: true,
          rejectsWhenActiveJobExists: true,
        },
        getJob: {
          method: "GET",
          path: "/jobs/{sweepId}",
          requiresApiToken: true,
          pathParamsSchema: "safeSweepId",
        },
        listJobs: {
          method: "GET",
          path: "/jobs",
          requiresApiToken: true,
        },
        getActiveJob: {
          method: "GET",
          path: "/jobs/active",
          requiresApiToken: true,
        },
        getJobDiagnostics: {
          method: "GET",
          path: "/jobs/{sweepId}/diagnostics",
          requiresApiToken: true,
          pathParamsSchema: "safeSweepId",
        },
        getAudit: {
          method: "GET",
          path: "/sweeps/{sweepId}/audit",
          requiresApiToken: true,
          pathParamsSchema: "safeSweepId",
        },
        registry: {
          method: "GET",
          path: "/registry",
          requiresApiToken: true,
        },
        agentWalletStatus: {
          method: "GET",
          path: "/agent-wallet/status",
          requiresApiToken: true,
          description: expect.stringContaining("SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS"),
        },
        quoteProvidersStatus: {
          method: "GET",
          path: "/quote-providers/status",
          requiresApiToken: true,
          requiresLocalOrigin: true,
        },
        metrics: {
          method: "GET",
          path: "/metrics",
          requiresApiToken: true,
          requiresLocalOrigin: true,
        },
        operationsSnapshot: {
          method: "GET",
          path: "/ops/snapshot",
          requiresApiToken: true,
          requiresLocalOrigin: true,
        },
        doctor: {
          method: "GET",
          path: "/doctor",
          requiresApiToken: true,
          requiresLocalOrigin: true,
        },
        recoverJob: {
          method: "POST",
          path: "/jobs/{sweepId}/recover",
          requiresApiToken: true,
          pathParamsSchema: "safeSweepId",
        },
        cancelStaleJob: {
          method: "POST",
          path: "/jobs/{sweepId}/cancel-stale",
          pathParamsSchema: "safeSweepId",
        },
      },
      errors: {
        AGENT_WALLET_UNAVAILABLE: expect.any(String),
        AGENT_WALLET_COMMAND_FAILED: expect.any(String),
        AGENT_WALLET_PARSE_FAILED: expect.any(String),
        ORIGIN_NOT_ALLOWED: expect.stringContaining("Host"),
        RATE_LIMITED: expect.stringContaining("SWEEP_DUST_PROTECTED_RATE_LIMIT_PER_MINUTE"),
        PREVIEW_INTENT_REPLAYED: expect.any(String),
      },
      schemas: {
        safeSweepId: {
          type: "string",
          pattern: "^[A-Za-z0-9._-]{1,96}$",
          maxLength: 96,
        },
        sweepSettings: {
          required: [
            "sweepMode",
            "sourceChainIds",
          ],
          properties: {
            sweepMode: {
              enum: ["single-destination", "per-chain-native"],
              description: expect.stringContaining("per-chain-native"),
            },
            sourceChainIds: {
              description: expect.stringContaining("This scope is required"),
              oneOf: expect.arrayContaining([
                expect.objectContaining({
                  type: "array",
                  items: {
                    oneOf: expect.arrayContaining([
                      { type: "integer", enum: SUPPORTED_CHAIN_IDS },
                expect.objectContaining({ type: "string" }),
                    ]),
                  },
                }),
                expect.objectContaining({ type: "string" }),
              ]),
            },
            destinationChainId: {
              description: expect.stringContaining("Required only when sweepMode is single-destination"),
              oneOf: expect.arrayContaining([
                { type: "integer", enum: SUPPORTED_CHAIN_IDS },
                expect.objectContaining({ type: "string" }),
              ]),
            },
            destinationToken: {
              const: "native",
              description: expect.stringContaining("native destination tokens only"),
            },
            destinationSymbol: {
              description: expect.stringContaining("Forbidden when sweepMode is per-chain-native"),
            },
            minDustUsdPerToken: {
              description: expect.stringContaining("Minimum USD value per token"),
            },
            maxTotalSweepUsd: {
              hardMaximumUsd: SWEEP_HTTP_USD_SAFETY_CEILINGS.maxTotalSweepUsd,
              description: expect.stringContaining("Deprecated compatibility input"),
            },
            maxGasAndFeesUsd: {
              hardMaximumUsd: SWEEP_HTTP_USD_SAFETY_CEILINGS.maxGasAndFeesUsd,
              description: expect.stringContaining("Backward-compatible alias"),
            },
            maxFeePerOperationUsd: {
              hardMaximumUsd: SWEEP_HTTP_USD_SAFETY_CEILINGS.maxGasAndFeesUsd,
              description: expect.stringContaining("Maximum fee budget for one executable"),
            },
            nativeGasReserveUsd: {
              hardMaximumUsd: SWEEP_HTTP_USD_SAFETY_CEILINGS.nativeGasReserveUsd,
            },
            nativeMinBridgeUsd: {
              hardMaximumUsd: SWEEP_HTTP_USD_SAFETY_CEILINGS.nativeMinBridgeUsd,
            },
            destinationNativeTargetUsd: {
              hardMaximumUsd: SWEEP_HTTP_USD_SAFETY_CEILINGS.destinationNativeTargetUsd,
            },
          },
        },
        sweepPreviewStep: {
          required: expect.arrayContaining(["provider"]),
          properties: {
            sourceChainId: {
              description: expect.stringContaining("native_bridge"),
            },
            destinationChainId: {
              description: expect.stringContaining("native_bridge"),
            },
            estimatedUsdValue: {
              description: expect.stringContaining("native_bridge"),
            },
            provider: {
              enum: ["metamask-agent-wallet"],
            },
          },
        },
        sweepPolicyScope: {
          required: expect.arrayContaining([
            "sweepMode",
            "sourceChainIds",
            "executableProvider",
            "allowedTokens",
          ]),
          properties: {
            sweepMode: {
              enum: ["single-destination", "per-chain-native"],
            },
            destinationChainId: {
              description: expect.stringContaining("Omitted for per-chain-native"),
            },
            destinationSymbol: {
              description: expect.stringContaining("Omitted for per-chain-native"),
            },
            executableProvider: {
              const: "metamask-agent-wallet",
            },
            allowedTokens: {
              description: expect.stringContaining("Raw token amounts are intentionally omitted"),
            },
          },
        },
        guardModePolicy: {
          required: expect.arrayContaining([
            "recommendedOutflowLimitUsd",
            "tokenRecipientAllowlistAddress",
            "policyTtlSeconds",
            "validUntilUnixSeconds",
            "executableProvider",
            "executionProvider",
            "serviceFee",
          ]),
          properties: {
            policyTtlSeconds: {
              description: expect.stringContaining("TTL"),
            },
            validUntilUnixSeconds: {
              description: expect.stringContaining("Unix"),
            },
            executableProvider: {
              const: "metamask-agent-wallet",
            },
          },
        },
        job: {
          additionalProperties: false,
          required: expect.arrayContaining([
            "completionEvidence",
            "independentFinalityVerified",
            "transactionHashCount",
            "quoteIdCount",
            "pollingIdCount",
            "errorCount",
            "hasTransactionHashes",
            "hasQuoteIds",
            "hasPollingIds",
            "chainExecutionTotalCount",
            "chainExecutionCompletedCount",
            "chainExecutionFailedCount",
            "chainExecutionRemainingCount",
          ]),
          properties: {
            transactionHashCount: { type: "integer" },
            outcomeSummary: { $ref: "#/schemas/publicSweepExecutionOutcomeSummary" },
            hasTransactionHashes: { type: "boolean" },
          },
        },
        jobDiagnostics: {
          additionalProperties: false,
          required: expect.arrayContaining([
            "quoteIdCount",
            "pollingIdCount",
            "errorCount",
            "hasQuoteIds",
            "hasPollingIds",
          ]),
        },
        executeSweepResponse: {
          required: expect.arrayContaining(["agentWallet", "executionResult"]),
        },
        publicAgentWalletReadiness: {
          additionalProperties: false,
          description: expect.stringContaining("Raw authStatus/initShow command output is never returned"),
          required: expect.arrayContaining([
            "authenticated",
            "walletMode",
            "tradingMode",
            "executionReady",
            "blockers",
          ]),
        },
        publicSweepExecutionResult: {
          additionalProperties: false,
          required: expect.arrayContaining([
            "completionEvidence",
            "independentFinalityVerified",
            "transactionHashCount",
            "userOperationHashCount",
            "quoteIdCount",
            "pollingIdCount",
            "errorCount",
          ]),
          properties: expect.objectContaining({
            outcomeSummary: { $ref: "#/schemas/publicSweepExecutionOutcomeSummary" },
          }),
        },
        publicSweepExecutionOutcomeSummary: {
          additionalProperties: false,
          required: expect.arrayContaining([
            "receivedAssets",
            "estimatedFeeUsdByChain",
            "outcomeCountsByChain",
            "failedAssets",
            "skippedAssets",
            "outcomes",
          ]),
        },
        auditResponse: {
          additionalProperties: false,
          properties: {
            sweepId: { $ref: "#/schemas/safeSweepId" },
            audit: {
              type: "array",
              items: { $ref: "#/schemas/publicAuditEvent" },
            },
          },
        },
        publicAuditEvent: {
          additionalProperties: false,
          required: ["sweepId", "phase", "message", "createdAtUnixSeconds", "metadata"],
          properties: {
            metadata: {
              additionalProperties: true,
              properties: {
                sourceChainId: { type: "integer" },
                targetChainId: { type: "integer" },
                attempt: { type: "integer", minimum: 0 },
                maxAttempts: { type: "integer", minimum: 0 },
                delayMs: { type: "integer", minimum: 0 },
                requiredUsdValue: { type: "string" },
                currentUsdValue: { type: "string" },
              },
            },
          },
        },
        safeJobSummary: {
          required: ["sweepId", "status", "updatedAtUnixSeconds"],
          additionalProperties: false,
          properties: {
            sweepId: { type: "string" },
            status: {
              enum: ["queued", "running", "awaiting_mfa", "completed", "failed", "cancelled"],
            },
            updatedAtUnixSeconds: { type: "integer" },
          },
        },
        previewSweepResponse: {
          required: expect.arrayContaining(["settings", "previewIntent"]),
          properties: {
            settings: { $ref: "#/schemas/sweepSettings" },
            previewIntent: { $ref: "#/schemas/previewIntent" },
          },
        },
        previewIntent: {
          required: expect.arrayContaining(["previewHash"]),
        },
        sweepPreflightResponse: {
          required: expect.arrayContaining(["ready", "tokenRegistryHash", "checks", "blockers", "warnings"]),
        },
        sweepPreflightCheck: {
          properties: {
            id: { enum: ["agent-wallet", "execution-authority", "storage", "token-registry", "quote-providers", "preview-intent", "active-job"] },
          },
        },
        agentWalletStatusResponse: {
          required: expect.arrayContaining([
            "walletConnected",
            "executionReady",
            "blockers",
            "generatedAtUnixSeconds",
            "durationMs",
          ]),
          properties: {
            walletConnected: { type: "boolean" },
            executionReady: { type: "boolean" },
            blockers: { type: "array" },
            generatedAtUnixSeconds: { type: "integer" },
            durationMs: { type: "integer" },
          },
        },
        metricsResponse: {
          required: ["generatedAtUnixSeconds", "jobs", "quoteProviders", "storage", "operations"],
          additionalProperties: false,
          properties: {
            storage: {
              properties: {
                kind: { enum: ["atomic-state", "jsonl", "sqlite"] },
              },
            },
            operations: {
              required: [
                "backupVerificationStatus",
                "backupAgeSeconds",
                "storageIntegrityStatus",
                "auditPressure",
                "queueDepth",
                "leaseLossCount",
                "unknownSubmissionCount",
              ],
              additionalProperties: false,
            },
          },
        },
        operationsSnapshotResponse: {
          required: ["generatedAtUnixSeconds", "activeJob", "metrics"],
          additionalProperties: false,
        },
        operationsActiveJobSnapshot: {
          required: ["present"],
          additionalProperties: false,
          properties: {
            recoveryAction: { enum: ["none", "wait", "approve_mfa", "inspect_audit"] },
          },
        },
        doctorResponse: {
          required: ["ok", "checks", "live"],
          additionalProperties: false,
          properties: {
            live: { $ref: "#/schemas/doctorLiveReadinessSummary" },
          },
        },
        doctorLiveReadinessSummary: {
          required: ["ready", "status", "nextAction", "missing", "empty", "invalid", "storageBlockerCount"],
          additionalProperties: false,
          properties: {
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
            },
            missing: { items: { type: "string" } },
            empty: { items: { type: "string" } },
            invalid: { items: { type: "string" } },
          },
        },
        doctorCheck: {
          required: ["id", "status", "message"],
          additionalProperties: false,
          properties: {
            status: { enum: ["pass", "warn", "block"] },
          },
        },
        registryResponse: {
          properties: {
            metadata: {
              required: ["source", "sha256", "tokenCount", "signature"],
              properties: {
                source: { enum: ["configured-file", "in-memory"] },
                signature: {
                  required: ["verified"],
                },
              },
            },
            riskSummary: {
              required: ["safe", "unknown", "suspicious", "spam", "unsellable", "executableByDefault", "blockedByDefault"],
            },
            tokens: {
              items: {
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
                  tokenFingerprint: { type: "string", pattern: "^[a-f0-9]{16}$" },
                },
              },
            },
          },
        },
      },
    });
    expect(contract.schemas.sweepPreviewStep.required).not.toContain("quoteId");
    expect(contract.schemas.sweepPreviewStep.properties).not.toHaveProperty("quoteId");
    expect(contract.schemas.sweepPipelineResult.required).not.toContain("plan");
    expect(contract.schemas.sweepPipelineResult.properties).not.toHaveProperty("plan");
  });

  it("returns the static frontend shell for GET /", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("Sweep Dust");
    expect(response.body).toContain('id="walletStatus"');
    expect(response.body).toContain('id="walletConnection"');
    expect(response.body).not.toContain('id="walletAddress"');
    expect(response.body).toContain('id="walletAuth"');
    expect(response.body).toContain('id="walletMode"');
    expect(response.body).toContain('id="tradingMode"');
    expect(response.body).toContain('id="walletReadiness"');
    expect(response.body).toContain('id="walletStatusError"');
    expect(response.body).toContain('id="walletStatusMeta"');
    expect(response.body).toContain('id="refreshWalletButton" type="button" disabled');
    expect(response.body).toContain("<h2>Sweep dust</h2>");
    expect(response.body).toContain('<ol class="flow-steps"');
    expect(response.body).toContain("<li>Choose intent</li>");
    expect(response.body).toContain("<li>Preview</li>");
    expect(response.body).toContain("<li>Sweep</li>");
    expect(response.body).toContain(`input name="intent" maxlength="${maxPreviewNaturalIntentLength}"`);
    expect(response.body).toContain("Swap dust to native tokens, or collect into a chosen chain");
    expect(response.body).toContain("native tokens");
    expect(response.body).toContain("collect into a chosen chain");
    expect(response.body).not.toContain("<li>Source chains</li>");
    expect(response.body).not.toContain("<li>Mode</li>");
    expect(response.body).not.toContain("<li>Settings</li>");
    expect(response.body).not.toContain("<li>Bounded approval</li>");
    expect(response.body).toContain("<summary>Advanced diagnostics</summary>");
    expect(response.body).toContain("<h2>Setup</h2>");
    expect(response.body).toContain('id="doctorOutput"');
    expect(response.body).toContain('id="opsOutput"');
    expect(response.body).toContain("Refresh Wallet");
    expect(response.body).toContain("/assets/app.js");
    expect(response.body).toContain('input name="sweepMode" type="radio" value="per-chain-native" checked');
    expect(response.body).toContain('input name="sweepMode" type="radio" value="single-destination"');
    expect(response.body).toContain("Keep on each chain");
    expect(response.body).toContain("Collect to one chain");
    expect(response.body).toContain('input name="sourceChainIds" type="checkbox"');
    expect(response.body).toContain('id="allSourceChains" type="checkbox"');
    expect(response.body).toContain("All supported");
    expect(response.body).toContain("Max token value USD");
    expect(response.body).toContain("Max fee per operation USD");
    expect(response.body).toContain('input name="nativeGasFundingChainIds" type="checkbox"');
    expect(response.body).toContain("Gas funding chains");
    expect(response.body).not.toContain("Gas reserve chains");
    expect(response.body).toContain('id="sourceChainCoverageNote"');
    expect(response.body).toContain('id="fundingChainCoverageNote"');
    expect(response.body).toContain("extra read-only token scan");
    expect(response.body).not.toContain("external discovery provider");
    const sourceChainsHtml = response.body.slice(
      response.body.indexOf('<legend>Source chains</legend>'),
      response.body.indexOf('<div class="chain-coverage-note" id="sourceChainCoverageNote"'),
    );
    expect(response.body.indexOf('<legend>Source chains</legend>')).toBeLessThan(
      response.body.indexOf('<select name="destinationChainId"'),
    );
    expect(response.body.indexOf('<select name="destinationChainId"')).toBeLessThan(
      response.body.indexOf('<input name="nativeGasFundingChainIds" type="checkbox"'),
    );
    const selectedSourceChainIds = [...sourceChainsHtml.matchAll(/<input name="sourceChainIds"[^>]*value="(\d+)"[^>]*checked>/g)]
      .map((match) => Number(match[1]));
    expect(selectedSourceChainIds).toEqual([]);
    expect(response.body).toContain('<input name="sourceChainIds" type="checkbox" value="1" data-balance-discovery="agent-wallet">');
    expect(response.body).toContain('<input name="sourceChainIds" type="checkbox" value="59144" data-balance-discovery="agent-wallet">');
    expect(response.body).toContain('<input name="sourceChainIds" type="checkbox" value="42161" data-balance-discovery="agent-wallet">');
    expect(response.body).toContain('<input name="sourceChainIds" type="checkbox" value="8453" data-balance-discovery="agent-wallet">');
    expect(response.body).toContain('<input name="sourceChainIds" type="checkbox" value="10" data-balance-discovery="agent-wallet">');
    expect(response.body).toContain('<input name="sourceChainIds" type="checkbox" value="137" data-balance-discovery="agent-wallet">');
    expect(response.body).toContain('<input name="sourceChainIds" type="checkbox" value="56" data-balance-discovery="agent-wallet">');
    expect(response.body).toContain('select name="destinationChainId"');
    expect(response.body).toContain('<option value="" selected>Select destination chain</option>');
    const destinationSelectHtml = response.body.slice(
      response.body.indexOf('<select name="destinationChainId"'),
      response.body.indexOf('<select name="destinationSymbol"'),
    );
    const destinationOptionChainIds = [...destinationSelectHtml.matchAll(/<option value="(\d+)"/g)]
      .map((match) => Number(match[1]));
    expect(destinationOptionChainIds).toEqual(SUPPORTED_CHAIN_IDS);
    expect(destinationSelectHtml).not.toMatch(/<option value="\d+" selected>/);
    expect(response.body).toContain('<option value="POL">POL</option>');
    expect(response.body).toContain('<option value="BNB">BNB</option>');
    expect(response.body).toContain('<option value="AVAX">AVAX</option>');
    expect(response.body).toContain('<option value="CELO">CELO</option>');
    expect(response.body).toContain('id="previewButton" type="button" disabled');
    expect(response.body).toContain('id="sweepButton" class="primary" type="button" disabled');
    expect(response.body).toContain(">Sweep dust</button>");
    expect(response.body).not.toContain('name="adaptiveTokenAdmission"');
    expect(response.body).toContain("Off keeps Preview in safe-only mode and sends no candidate token addresses to external token services.");
    expect(response.body).toContain("the next Preview may send only the chain id and candidate token address");
    expect(response.body).toContain("This one-request permission resets after Preview starts and never authorizes a swap.");
    expect(response.body).not.toContain('name="compareProviders"');
    expect(response.body).toContain("No sweep started.");
    expect(response.body).not.toContain("You can reopen the browser later");
    expect(response.body).toContain('id="jobState" aria-live="polite"');
    expect(response.body).toContain('id="jobOutput" class="empty-state" aria-live="polite"');
    expect(response.body).toContain('id="healthStatus" role="status" aria-live="polite"');
    expect(response.body).toContain('id="previewState" aria-live="polite"');
    expect(response.body).toContain('id="previewOutput" class="empty-state" aria-live="polite"');
    expect(response.body).toContain("skipped routes");
    expect(response.body).not.toContain("blocked routes");
    expect(response.body).not.toContain("ui-token");
    expect(response.body).not.toContain("var(--border)");
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("keeps curation terminology out of the main user-facing sweep UI", async () => {
    const shell = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });
    const app = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });

    expect(shell.statusCode).toBe(200);
    expect(app.statusCode).toBe(200);
    expect(`${shell.body}\n${app.body}`).not.toMatch(/\bcurat(?:ion|ed)\b/i);
  });

  it("keeps the main Sweep dust UI flow generic and destination-explicit", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });

    expect(response.statusCode).toBe(200);
    const flowSection = response.body.slice(
      response.body.indexOf('<form id="sweepForm"'),
      response.body.indexOf('<details class="advanced-options">'),
    );
    const expectedOrder = [
      "<h2>Sweep dust</h2>",
      "<li>Choose intent</li>",
      "<li>Preview</li>",
      "<li>Sweep</li>",
      'input name="sweepMode" type="radio" value="per-chain-native" checked',
      'input name="sweepMode" type="radio" value="single-destination"',
      'input name="sourceChainIds" type="checkbox"',
      'select name="destinationChainId"',
      '<option value="" selected>Select destination chain</option>',
      'name="externalTokenEvidenceConsent" type="checkbox"',
      'class="split primary-settings"',
      'name="maxDustUsdPerToken" value="100"',
      'name="maxSlippagePercent" value="0.5"',
      'name="maxFeePerOperationUsd" value="1"',
      'name="allowUneconomicSwaps" type="checkbox" checked',
      'id="previewButton" type="button" disabled',
      'id="sweepButton" class="primary" type="button" disabled',
    ];
    let lastIndex = -1;
    for (const marker of expectedOrder) {
      const index = flowSection.indexOf(marker);
      expect(index).toBeGreaterThan(lastIndex);
      lastIndex = index;
    }
    const selectedSourceChainIds = [...flowSection.matchAll(/<input name="sourceChainIds"[^>]*value="(\d+)"[^>]*checked>/g)]
      .map((match) => Number(match[1]));
    expect(selectedSourceChainIds).toEqual([]);
    const primarySettings = flowSection.slice(
      flowSection.indexOf('class="split primary-settings"'),
      flowSection.indexOf('<div class="actions">'),
    );
    expect(primarySettings).not.toContain('name="minDustUsdPerToken"');
    expect(primarySettings).not.toContain('name="maxTotalSweepUsd"');
    expect(primarySettings).not.toContain('name="nativeGasReserveUsd"');
    expect(primarySettings).not.toContain('name="slippagePercent"');
    expect(flowSection).not.toContain('name="maxTotalSweepUsd"');
    expect(flowSection).toContain('input name="nativeGasReserveUsd" type="hidden" value="0.50"');
    expect(flowSection).not.toMatch(/(?:Linea|Base).*(?:route|preset|default)/i);
    expect(flowSection).not.toContain("collect into Linea ETH");
    expect(flowSection).not.toMatch(/<option value="\d+" selected>Select destination chain/);
    const appJs = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });
    expect(appJs.body).toContain('allowUneconomicSwaps: data.get("allowUneconomicSwaps") === "on"');
    expect(appJs.body).toContain('const externalTokenEvidenceConsent = forPreview && externalTokenEvidenceConsentGranted();');
    expect(appJs.body).toContain('confirmedPreviewSettings?.riskMode === "include-unknown" ? "include-unknown" : "safe-only";');
    expect(appJs.body).toContain("riskMode,");
    expect(appJs.body).not.toContain("requireExternalTokenEvidenceConsent");
    expect(appJs.body).not.toContain("Allow read-only portfolio and token safety checks before Preview.");
    expect(appJs.body).not.toContain('externalTokenEvidenceConsent: true');
    expect(appJs.body.match(/externalTokenEvidenceConsentInput\.checked = false;/g)).toHaveLength(2);
    expect(appJs.body).toContain('formPayload("preview", true, true)');
    expect(appJs.body).toContain('formPayload("preflight", false, false)');
    expect(appJs.body).toContain('formPayload("execute", false, false)');
    expect(appJs.body).toContain('window.addEventListener("pagehide"');
  });

  it("keeps the mobile sweep flow layout aligned with the three-step user journey", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/styles.css",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("grid-template-columns: repeat(3, minmax(64px, 1fr));");
    expect(response.body).not.toContain("grid-template-columns: repeat(5, minmax(44px, 1fr));");
  });

  it("returns no-store and browser hardening headers for the token-bearing frontend shell", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });

    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  });

  it("returns a strict CSP for the token-bearing frontend shell", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });

    expect(response.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(response.headers["content-security-policy"]).toContain("style-src 'self'");
    expect(response.headers["content-security-policy"]).toContain("connect-src 'self'");
    expect(response.headers["content-security-policy"]).toContain("img-src 'none'");
    expect(response.headers["content-security-policy"]).toContain("font-src 'none'");
    expect(response.headers["content-security-policy"]).toContain("worker-src 'none'");
  });

  it.each([
    ["/health", "application/json"],
    ["/contract", "application/json"],
    ["/assets/app.js", "text/javascript"],
    ["/assets/styles.css", "text/css"],
  ] as const)("returns nosniff for %s responses", async (path, contentType) => {
    const response = await handleHttpRequest({
      method: "GET",
      path,
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain(contentType);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("returns frontend JavaScript that submits preview intent tokens", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/javascript");
    expect(response.body).toContain("previewIntentToken");
    expect(response.body).toContain("newAttemptIdempotencyKey");
    expect(response.body).toContain('credentials: "same-origin"');
    expect(response.body).not.toContain("X-Sweep-Dust-Token");
  });

  it("returns frontend JavaScript that clears stale preview intent tokens after replay rejection", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('"PREVIEW_INTENT_REPLAYED"');
    expect(response.body).toContain("clearExecutablePreview");
    expect(response.body).toContain("Run Preview again");
  });

  it("returns frontend JavaScript that disables execution when preview intents expire or become invalid", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("previewIntentExpiresAtUnixSeconds");
    expect(response.body).toContain("previewIntentExpiryTimer");
    expect(response.body).toContain("schedulePreviewIntentExpiry");
    expect(response.body).toContain("previewIntentExpired()");
    expect(response.body).toContain('"PREVIEW_INTENT_EXPIRED"');
    expect(response.body).toContain('"PREVIEW_INTENT_INVALID"');
  });

  it("returns frontend JavaScript that runs preflight before submitting real jobs", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('postJson("/sweeps/preflight"');
    expect(response.body).toContain("renderPreflight");
    expect(response.body).toContain("Preflight blocked");
    expect(response.body).toContain("Checking preflight");
    expect(response.body).toContain("Submitting job");
    expect(response.body).toContain("handleAgentWalletPreflightBlock");
    expect(response.body).toContain('postJson("/jobs"');
  });

  it("keeps Preview token refinement out of preflight and execute payloads", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('formPayload("preview", true, true)');
    expect(response.body).toContain('formPayload("preflight", false, false)');
    expect(response.body).toContain('formPayload("execute", false, false)');
    expect(response.body).toContain("if (includeTokenSelection && previewTokenSelection)");
  });

  it("freezes sweep settings after capturing each request payload", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("setSweepControlsDisabled(isBusy)");
    expect(response.body).toContain('form.setAttribute("aria-busy", isBusy ? "true" : "false")');
    expect(response.body.indexOf('const previewPayload = formPayload("preview", true, true)'))
      .toBeLessThan(response.body.indexOf("setBusy(true)", response.body.indexOf("async function previewSweep")));
    expect(response.body.indexOf('const executeBody = formPayload("execute", false, false)'))
      .toBeLessThan(response.body.indexOf("setBusy(true)", response.body.indexOf("async function submitJob")));
  });

  it("keeps preflight binding hashes out of the user interface", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("Preflight registry");
    expect(response.body).not.toContain("check.previewHash.slice(0, 12)");
    expect(response.body).not.toContain("check.tokenRegistryHash.slice(0, 12)");
  });

  it("keeps the Guard Mode recipient binding out of the main UI", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("tokenRecipientAllowlistAddress");
  });

  it("keeps Guard Mode policy controls out of the BYOK Preview UI", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("Wallet confirmation window");
    expect(response.body).not.toContain("policyTtlSeconds");
    expect(response.body).not.toContain("validUntilUnixSeconds");
  });

  it("returns frontend JavaScript that keeps Preview and execution MetaMask-only", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("MetaMask Agent Wallet quote handle boundary");
    expect(response.body).not.toContain("renderQuoteAlternatives");
    expect(response.body).not.toContain("renderComparisonSummary");
    expect(response.body).not.toContain("step.quoteOnly");
    expect(response.body).not.toContain("compareProviders");
    expect(response.body).toContain("Transactions");
    expect(response.body).toContain("formatList");
    expect(response.body).toContain("hasExecutablePreview");
  });

  it("renders the bounded native gas top-up calculation in Preview", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.body).toContain("nativeGasTopUp");
    expect(response.body).toContain("reserveShortfallUsd");
    expect(response.body).toContain("safetyBufferBps");
    expect(response.body).toContain("countsTowardTotalUsd");
    expect(response.body).toMatch(/buffered top-up/iu);
  });

  it("clears in-memory Preview consent state when the page is discarded", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('window.addEventListener("pagehide"');
    expect(response.body).toContain("cancelActivePreviewJobOnPageHide()");
    expect(response.body).toContain("keepalive: true");
    expect(response.body).toContain('clearExecutablePreview("Closed")');
    expect(response.body).not.toContain("localStorage");
    expect(response.body).not.toContain("sessionStorage");
  });
  it("uses the read-only Preview job polling surface for visible progress", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.body).toContain('"/skills/sweep-dust/preview-jobs"');
    expect(response.body).toContain("pollPreviewJob");
    expect(response.body).toContain('replaceAll("_", " ")');
    expect(response.body).toContain("totalCandidateCount");
    expect(response.body).toContain('"/cancel"');
    expect(response.body).toContain("305000");
    expect(response.body).toContain('result.previewJob?.status === "cancelled"');
    expect(response.body).toContain("result.previewJob?.failure");
    expect(response.body).toContain("error.details = failure");
    expect(response.body).toContain("consecutivePollFailures >= 3");
    expect(response.body).not.toContain("autoMaxTotalSweepUsd: true");
    expect(response.body).toContain("autoNativeGasReserveUsd: true");
    expect(response.body).toContain("applyAutomaticPreviewSettings(result.settings)");
    expect(response.body).toContain("settings.sourceChainIds");
    expect(response.body).toContain("settings.destinationChainId");
    expect(response.body).toContain("settings.maxFeePerOperationUsd || settings.maxGasAndFeesUsd");
  });
  it("bounds ordinary frontend API requests when the local connection stalls", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.body).toContain("const clientRequestTimeoutMs = 20000");
    expect(response.body).toContain("async function boundedJsonFetch");
    expect(response.body).toContain("controller.abort()");
    expect(response.body).toContain("Local request timed out. Check Sweep Dust and retry.");
    expect(response.body).toContain("window.clearTimeout(timeout)");
  });
  it("serializes execution status polling and ignores stale job responses", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.body).toContain("let jobPollBusy = false");
    expect(response.body).toContain("if (!activeJobId || jobPollBusy) return");
    expect(response.body).toContain("const polledJobId = activeJobId");
    expect(response.body).toContain("if (activeJobId !== polledJobId)");
    expect(response.body).toContain("jobPollBusy = false");
  });
  it("returns frontend JavaScript that keeps destination asset aligned with the destination chain", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("nativeSymbolByDestinationChain");
    expect(response.body).toContain("syncDestinationSymbol");
    expect(response.body).toContain('"137":"POL"');
    expect(response.body).toContain('"56":"BNB"');
    expect(response.body).toContain('"43114":"AVAX"');
    expect(response.body).toContain('"42220":"CELO"');
  });

  it("returns frontend JavaScript that requires explicit sweep chain selections", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.body).toContain("hasRequiredSweepSelections");
    expect(response.body).toContain("hasNaturalPreviewIntent");
    expect(response.body).toContain('const describeMode = selectedIntentMode() === "describe"');
    expect(response.body).toContain("const hasNaturalIntent = describeMode && hasNaturalPreviewIntent()");
    expect(response.body).toContain("const hasSourceChain = describeMode");
    expect(response.body).toContain("const hasDestination = describeMode");
    expect(response.body).toContain('const naturalIntent = describeMode ? String(data.get("intent") || "").trim() : "";');
    expect(response.body).toContain("if (forPreview && describeMode)");
    expect(response.body).toContain("intent: naturalIntent");
    expect(response.body).toContain("Select a destination chain before preview.");
    expect(response.body).toContain("Select at least one source chain before preview.");
    expect(response.body).toContain("syncAllSourceChains");
    expect(response.body).toContain("allSourceChainsInput.indeterminate");
    expect(response.body).toContain('input[name="sourceChainIds"]');
  });

  it("returns frontend JavaScript that keeps skipped items within the MetaMask-only boundary", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("renderSkippedDiagnosticHint(item)");
    expect(response.body).not.toContain("item.alternatives");
    expect(response.body).not.toContain("renderQuoteAlternatives");
  });

  it("returns frontend JavaScript that relies on same-origin HttpOnly authentication", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('const status = await getJson("/agent-wallet/status");');
    expect(response.body).toContain('getJson("/doctor")');
    expect(response.body).toContain('getJson("/ops/snapshot")');
    expect(response.body).toContain("walletReadiness");
    expect(response.body).toContain("executionReady");
    expect(response.body).toContain("status.blockers");
    expect(response.body).toContain('credentials: "same-origin"');
    expect(response.body).not.toContain("X-Sweep-Dust-Token");
  });

  it("returns quote provider status without leaking API keys", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/quote-providers/status",
      body: undefined,
      headers: { "x-sweep-dust-token": "local-token" },
      tokenRegistry: [],
      apiToken: "local-token",
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_COMPARE_PROVIDERS: "relay,jumper,bungee",
        RELAY_API_KEY: "relay-secret",
        LIFI_API_KEY: "lifi-secret",
        SOCKET_API_KEY: "socket-secret",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      providers: [
        { provider: "metamask-agent-wallet", executionMode: "quote-only" },
      ],
    });
    expect(response.body).not.toContain("secret");
  });

  it("returns safe aggregate metrics without leaking job internals", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "sweep-secret-id",
      mode: "execute",
      idempotencyKey: "button-secret-key",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-secret-id", {
      status: "awaiting_mfa",
      quoteIds: ["quote-secret"],
      pollingIds: ["poll-secret"],
      transactionHashes: ["0x" + "1".repeat(64) as `0x${string}`],
      errors: ["internal-secret-error"],
    });
    const listSpy = vi.spyOn(jobStore, "list").mockImplementation(() => {
      throw new Error("metrics must not read job payload history");
    });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/metrics",
      body: undefined,
      tokenRegistry: [],
      apiToken: "local-token",
      headers: { "x-sweep-dust-token": "local-token" },
      jobStore,
      env: {
        RELAY_API_KEY: "relay-secret",
        LIFI_API_KEY: "lifi-secret",
      },
      storageCapacityReport: {
        status: "pass",
        minimumFreeBytes: 128 * 1024 * 1024,
        availableBytes: 256 * 1024 * 1024,
      },
      nowUnixSeconds: 2_000,
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      generatedAtUnixSeconds: 2_000,
      jobs: {
        total: 1,
        active: 1,
        byStatus: {
          awaiting_mfa: 1,
        },
      },
      quoteProviders: {
        total: 1,
        enabled: expect.any(Number),
        configured: expect.any(Number),
      },
      storage: {
        kind: "atomic-state",
        capacityStatus: "pass",
        minimumFreeMiB: 128,
      },
      operations: {
        backupVerificationStatus: "unavailable",
        backupAgeSeconds: null,
        storageIntegrityStatus: "unavailable",
        auditPressure: "unavailable",
        queueDepth: 0,
        leaseLossCount: 0,
        unknownSubmissionCount: 0,
      },
    });
    expect(response.body).not.toContain("sweep-secret-id");
    expect(response.body).not.toContain("button-secret-key");
    expect(response.body).not.toContain("quote-secret");
    expect(response.body).not.toContain("poll-secret");
    expect(response.body).not.toContain("internal-secret-error");
    expect(response.body).not.toContain("relay-secret");
    expect(response.body).not.toContain("lifi-secret");
    expect(listSpy).not.toHaveBeenCalled();
  });

  it("returns only normalized aggregate operational health metrics", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/metrics",
      body: undefined,
      tokenRegistry: [],
      apiToken: "local-token",
      headers: { "x-sweep-dust-token": "local-token" },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      operationalMetrics: {
        backupVerificationStatus: "pass",
        backupAgeSeconds: 900,
        storageIntegrityStatus: "pass",
        auditPressure: "medium",
        queueDepth: 3,
        leaseLossCount: 1,
        unknownSubmissionCount: 2,
      },
      nowUnixSeconds: 2_200,
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).operations).toEqual({
      backupVerificationStatus: "pass",
      backupAgeSeconds: 900,
      storageIntegrityStatus: "pass",
      auditPressure: "medium",
      queueDepth: 3,
      leaseLossCount: 1,
      unknownSubmissionCount: 2,
    });
    expect(response.body).not.toContain("path");
    expect(response.body).not.toContain("sweepId");
    expect(response.body).not.toContain("quoteId");
    expect(response.body).not.toContain("hash");
  });

  it("derives only the age and state of the last durable verified SQLite backup", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-http-backup-receipt-"));
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      SWEEP_DUST_STATE_PATH: join(dir, "state.json"),
      SWEEP_DUST_JOB_LOG_PATH: join(dir, "jobs.jsonl"),
      SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
      SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
    };
    const paths = {
      statePath: env.SWEEP_DUST_STATE_PATH,
      jobLogPath: env.SWEEP_DUST_JOB_LOG_PATH,
      auditLogPath: env.SWEEP_DUST_AUDIT_LOG_PATH,
      sqlitePath: env.SWEEP_DUST_SQLITE_PATH,
    };
    createPersistentJobStore(paths, env).close?.();
    const backupPath = join(dir, "backups", "reviewed.sqlite");
    await createVerifiedSqliteBackup(
      env.SWEEP_DUST_SQLITE_PATH,
      backupPath,
      { encryptionKey: env.SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY },
    );
    const nowUnixSeconds = Math.floor(Date.now() / 1_000) + 900;
    const jobStore = createPersistentJobStore(paths, env);
    const response = await handleHttpRequest({
      method: "GET",
      path: "/metrics",
      body: undefined,
      tokenRegistry: [],
      apiToken: "local-token",
      headers: { "x-sweep-dust-token": "local-token" },
      jobStore,
      env,
      nowUnixSeconds,
    });
    jobStore.close?.();

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).operations).toMatchObject({
      backupVerificationStatus: "pass",
      backupAgeSeconds: expect.any(Number),
    });
    expect(response.body).not.toContain(backupPath);
    expect(response.body).not.toContain("reviewed.sqlite");
    expect(response.body).not.toContain("digest");
  });

  it("derives unknown-submission and corrupt SQLite integrity without exposing their source", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "sweep-hidden-unknown",
      mode: "execute",
      idempotencyKey: "hidden-key",
      previewIntentHash: "c".repeat(64),
      tokenRegistryHash: "d".repeat(64),
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-hidden-unknown", {
      status: "running",
      errors: ["submission_state_unknown"],
    });
    const dir = mkdtempSync(join(tmpdir(), "sweep-http-metrics-integrity-"));
    const sqlitePath = join(dir, "state.sqlite");
    writeFileSync(sqlitePath, "not a sqlite database", "utf8");

    const response = await handleHttpRequest({
      method: "GET",
      path: "/metrics",
      body: undefined,
      tokenRegistry: [],
      apiToken: "local-token",
      headers: { "x-sweep-dust-token": "local-token" },
      jobStore,
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_SQLITE_PATH: sqlitePath,
      },
      nowUnixSeconds: 2_300,
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).operations).toMatchObject({
      storageIntegrityStatus: "fail",
      unknownSubmissionCount: 1,
    });
    expect(response.body).not.toContain("sweep-hidden-unknown");
    expect(response.body).not.toContain("submission_state_unknown");
    expect(response.body).not.toContain(sqlitePath);
  });

  it("counts each observed execution lease loss once without exposing its job", async () => {
    class LeaseLossStore extends InMemorySweepJobStore {
      override renewExecutionLease(): boolean {
        return false;
      }
    }
    const baseline = sweepJobExecutionLeaseLossCount();
    const jobStore = new LeaseLossStore(() => 1_000);
    jobStore.create({
      sweepId: "sweep-hidden-lease-loss",
      mode: "execute",
      userAccount: syntheticByokAddress,
      sourceChainIds: [59144],
    });
    const lease = acquireSweepJobExecutionLease({
      jobStore,
      sweepId: "sweep-hidden-lease-loss",
      purpose: "execution",
      currentUnixSeconds: () => 1_000,
    });

    expect(() => lease.assertOwned()).toThrow("execution lease was lost");
    expect(() => lease.assertOwned()).toThrow("execution lease was lost");
    expect(sweepJobExecutionLeaseLossCount()).toBe(baseline + 1);

    const response = await handleHttpRequest({
      method: "GET",
      path: "/metrics",
      body: undefined,
      tokenRegistry: [],
      apiToken: "local-token",
      headers: { "x-sweep-dust-token": "local-token" },
      jobStore,
      nowUnixSeconds: 1_001,
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).operations.leaseLossCount).toBe(baseline + 1);
    expect(response.body).not.toContain("sweep-hidden-lease-loss");
    expect(response.body).not.toContain("execution_lease_lost");
  });

  it("reports only bounded audit pressure for the active job", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "sweep-hidden-audit-pressure",
      mode: "execute",
      userAccount: syntheticByokAddress,
      sourceChainIds: [59144],
    });
    const events = Array.from({ length: 2_048 }, (_, index) => ({
      id: `sweep-hidden-audit-pressure-${index + 1}`,
      timestampUnixSeconds: 1_000,
      sweepId: "sweep-hidden-audit-pressure",
      type: "executing" as const,
      userVisibleMessage: "hidden audit detail",
      metadata: { hiddenDiagnostic: "hidden-audit-metadata" },
    }));
    const response = await handleHttpRequest({
      method: "GET",
      path: "/metrics",
      body: undefined,
      tokenRegistry: [],
      apiToken: "local-token",
      headers: { "x-sweep-dust-token": "local-token" },
      jobStore,
      statusStore: {
        addEvent: () => { throw new Error("not used"); },
        events: () => events,
      },
      nowUnixSeconds: 1_001,
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).operations.auditPressure).toBe("medium");
    expect(response.body).not.toContain("sweep-hidden-audit-pressure");
    expect(response.body).not.toContain("hidden audit detail");
    expect(response.body).not.toContain("hidden-audit-metadata");
  });

  it("returns SQLite storage kind in safe metrics when configured", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/metrics",
      body: undefined,
      tokenRegistry: [],
      apiToken: "local-token",
      headers: { "x-sweep-dust-token": "local-token" },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
      },
      storageCapacityReport: {
        status: "pass",
        minimumFreeBytes: 128 * 1024 * 1024,
        availableBytes: 256 * 1024 * 1024,
      },
      nowUnixSeconds: 2_100,
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      generatedAtUnixSeconds: 2_100,
      storage: {
        kind: "sqlite",
        capacityStatus: "pass",
        minimumFreeMiB: 128,
      },
    });
  });

  it("returns a safe operations snapshot without leaking active job identifiers", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "sweep-secret-id",
      mode: "execute",
      idempotencyKey: "button-secret-key",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-secret-id", {
      status: "awaiting_mfa",
      quoteIds: ["quote-secret"],
      pollingIds: ["poll-secret"],
      transactionHashes: ["0x" + "1".repeat(64) as `0x${string}`],
      errors: ["internal-secret-error"],
    });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/ops/snapshot",
      body: undefined,
      tokenRegistry: [],
      apiToken: "local-token",
      headers: { "x-sweep-dust-token": "local-token" },
      jobStore,
      env: {
        SWEEP_DUST_COMPARE_PROVIDERS: "relay",
        RELAY_API_KEY: "relay-secret",
      },
      nowUnixSeconds: 2_000,
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      generatedAtUnixSeconds: 2_000,
      activeJob: {
        present: true,
        status: "awaiting_mfa",
        ageSeconds: 1_000,
        secondsSinceUpdate: 1_000,
        needsAttention: true,
        recoveryAction: "approve_mfa",
        hasQuoteIds: true,
        hasPollingIds: true,
        errorCount: 1,
      },
      metrics: {
        jobs: {
          total: 1,
          active: 1,
        },
      },
    });
    expect(response.body).not.toContain("sweep-secret-id");
    expect(response.body).not.toContain("button-secret-key");
    expect(response.body).not.toContain("quote-secret");
    expect(response.body).not.toContain("poll-secret");
    expect(response.body).not.toContain("internal-secret-error");
    expect(response.body).not.toContain("relay-secret");
    expect(response.body).not.toContain("0xee6168555e90c11d3db3033cfe31b8ed76b88354");
  });

  it("returns redacted local doctor setup status without leaking secret env values", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/doctor",
      body: undefined,
      tokenRegistry: [],
      apiToken: "local-token",
      headers: { "x-sweep-dust-token": "local-token" },
      env: {
        MM_CLI_PATH: "C:\\secret\\mm.cmd",
        MM_HOME: "C:\\secret\\.mm-home",
        SWEEP_DUST_TOKEN_REGISTRY_PATH: "config/token-registry.json",
        SWEEP_DUST_PREVIEW_INTENT_SECRET: "preview-secret",
        RELAY_API_KEY: "relay-secret",
      },
      doctorCommandRunner: {
        run: async (_command, args) => {
          if (args.length === 1 && args[0] === "--version") {
            return {
              stdout: "@metamask/agent-wallet/6.0.0 win32-x64 node-v24.5.0\n",
              stderr: "",
              exitCode: 0,
            };
          }
          if (args.includes("--help")) {
            return doctorV6CapabilityHelp(args);
          }
          if (args[0] === "auth") {
            return {
              stdout: "authenticated: true\nprivateDiagnostic: cli-secret\n",
              stderr: "",
              exitCode: 0,
            };
          }
          if (args[0] === "init") {
            return {
              stdout: "walletMode: server-wallet\ntradingMode: guard\nprivateDiagnostic: cli-secret\n",
              stderr: "",
              exitCode: 0,
            };
          }
          return {
            stdout: "address: 0x1111111111111111111111111111111111111111\nprivateDiagnostic: cli-secret\n",
            stderr: "",
            exitCode: 0,
          };
        },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ok: expect.any(Boolean),
      checks: expect.arrayContaining([
        expect.objectContaining({ id: "mm-cli-path" }),
        expect.objectContaining({ id: "mm-home" }),
        expect.objectContaining({ id: "agent-wallet-cli-health", status: "block" }),
        expect.objectContaining({ id: "token-registry" }),
        expect.objectContaining({ id: "storage" }),
        expect.objectContaining({ id: "preview-intent-secret" }),
      ]),
    });
    expect(response.body).not.toContain("preview-secret");
    expect(response.body).not.toContain("relay-secret");
    expect(response.body).not.toContain("C:\\secret");
    expect(response.body).not.toContain("cli-secret");
  });

  it("requires API token for quote provider status", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/quote-providers/status",
      body: undefined,
      headers: {},
      tokenRegistry: [],
      apiToken: "local-token",
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({ code: "API_TOKEN_INVALID" });
  });

  it("returns frontend JavaScript that clearly renders Agent Wallet status errors", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('const walletStatusError = document.querySelector("#walletStatusError");');
    expect(response.body).toContain('const walletStatusMeta = document.querySelector("#walletStatusMeta");');
    expect(response.body).toContain('const quoteProvidersOutput = document.querySelector("#quoteProvidersOutput");');
    expect(response.body).toContain('const doctorOutput = document.querySelector("#doctorOutput");');
    expect(response.body).toContain("Agent Wallet is not ready");
    expect(response.body).toContain("formatAgentWalletStatusError");
    expect(response.body).toContain("agentWalletExecutionReady");
    expect(response.body).toContain("previewButton.disabled = requestBusy || !formReady");
    expect(response.body).toContain(
      "sweepButton.disabled = requestBusy || !agentWalletExecutionReady || !hasExecutablePreview || !formReady",
    );
    expect(response.body).not.toContain("Preview requires MetaMask Agent Wallet readiness");
    expect(response.body).toContain("MetaMask Agent Wallet is unavailable");
    expect(response.body).toContain("agent_wallet_unavailable");
    expect(response.body).toContain("Open Setup Doctor");
    expect(response.body).toContain("single next safe local remediation");
    expect(response.body).toContain("independently signed reviewed Agent Wallet bundle");
    expect(response.body).toContain("isolated existing-wallet BYOK profile locally");
    expect(response.body).toContain("never enter it in this browser");
    expect(response.body).not.toContain("Guard Mode");
    expect(response.body).toContain("then click Refresh Wallet.");
    expect(response.body).toContain('const refreshWalletButton = document.querySelector("#refreshWalletButton");');
    expect(response.body).toContain('refreshWalletButton.addEventListener("click"');
    expect(response.body).toContain("walletStatusBusy");
    expect(response.body).toContain("renderAgentWalletStatusMeta");
    expect(response.body).not.toContain("refresh this page");
    expect(response.body).not.toContain('walletStatusError.textContent = `Agent Wallet status error: ${');
  });

  it("renders only the Preview-bound shortened source wallet fingerprint", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("function shortDisplayAddress(value)");
    expect(response.body).toContain('["Source wallet", preview.sourceAddressFingerprint || "unavailable"]');
    expect(response.body).not.toContain('["User",');
    expect(response.body).not.toContain('["Recipient",');
  });

  it("keeps redacted audit metadata out of the technical detail block", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('value !== "[redacted]"');
    expect(response.body).toContain("sensitive request detail");
  });

  it("returns frontend CSS that prevents mobile horizontal overflow", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/styles.css",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("overflow-x: hidden");
    expect(response.body).toContain("max-width: 100%");
    expect(response.body).toContain("min-width: 0");
    expect(response.body).toContain("overflow-wrap: anywhere");
    expect(response.body).toContain("word-break: break-word");
    expect(response.body).toContain("button:focus-visible");
    expect(response.body).toContain("summary:focus-visible");
    expect(response.body).toContain("outline-offset: 2px");
    expect(response.body).toContain("--bg: #f4f6f8");
    expect(response.body).toContain("--brand: #f6851b");
    expect(response.body).not.toContain("font-size: clamp(");
    expect(response.body).not.toContain("#fffaf4");
  });

  it("returns frontend shell and JavaScript for quote provider visibility", async () => {
    const html = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });
    const js = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(html.body).toContain('id="quoteProvidersOutput"');
    expect(js.body).toContain("refreshQuoteProvidersStatus");
    expect(js.body).toContain('/quote-providers/status');
    expect(js.body).toContain('provider.executionMode === "quote-only" ? "quote-only" : "unavailable"');
    expect(js.body).toContain("providerCapabilitySummary");
    expect(js.body).toContain("quote handles ready");
    expect(js.body).toContain("experimental capabilities advertised");
    expect(js.body).not.toContain("batch off");
    expect(js.body).not.toContain("service fee off");
    expect(js.body).not.toContain("· executable ·");
  });

  it("keeps the single MetaMask provider status out of the sweep form", async () => {
    const html = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });
    const js = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(html.statusCode).toBe(200);
    expect(html.body).toContain('id="quoteProvidersOutput"');
    expect(html.body).not.toContain('name="compareProviders"');
    expect(js.body).toContain("refreshQuoteProvidersStatus");
    expect(js.body).toContain("MetaMask provider enabled");
    expect(js.body).not.toContain('provider.baseUrl');
    expect(js.body).not.toContain("syncCompareProviderControls");
  });

  it("keeps natural-intent Preview compatible with changed ordinary settings", async () => {
    const js = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(js.body).toContain("applyChangedOrdinaryIntentSettings(payload, data);");
    expect(js.body).toContain('maxDustUsdPerToken: "100"');
    expect(js.body).toContain('maxFeePerOperationUsd: "1"');
    expect(js.body).toContain('maxSlippagePercent: "0.5"');
    expect(js.body).not.toContain('payload.slippagePercent = value;');
    expect(js.body).not.toContain('payload.sweepMode = selectedSweepMode();');
    expect(js.body).not.toContain('payload.destinationChainId = Number(data.get("destinationChainId"));');
  });

  it("returns frontend shell and JavaScript for token registry visibility", async () => {
    const html = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });
    const js = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(html.body).toContain("<h2>Token safety</h2>");
    expect(html.body).toContain("<summary>Advanced diagnostics</summary>");
    expect(html.body).toContain('id="registryOutput"');
    expect(js.body).toContain("refreshTokenRegistryStatus");
    expect(js.body).toContain('getJson("/registry")');
    expect(js.body).toContain("tokenCount");
    expect(js.body).toContain("Signature");
    expect(js.body).not.toContain("metadata.sha256");
    expect(js.body).not.toContain("registrySha256");
    expect(js.body).not.toContain("publicKeyFingerprint");
  });

  it("returns frontend shell and JavaScript for setup doctor visibility", async () => {
    const html = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });
    const js = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(html.body).toContain("<h2>Setup</h2>");
    expect(html.body).toContain("<summary>Advanced diagnostics</summary>");
    expect(html.body).toContain('id="doctorOutput"');
    expect(js.body).toContain("refreshDoctorStatus");
    expect(js.body).toContain('getJson("/doctor")');
    expect(js.body).toContain("renderDoctorStatus");
    expect(js.body).toContain("renderDoctorLiveSummary");
    expect(js.body).toContain("renderSafeDoctorDetails");
    expect(js.body).toContain("renderDoctorStorageHardening");
    expect(js.body).toContain("Operator diagnostics");
    expect(js.body).toContain("Operator canary readiness");
    expect(js.body).not.toContain("Fingerprint slot");
    expect(js.body).toContain("Regular Preview does not request a wallet address or operator .env values.");
    expect(js.body).not.toContain("expected wallet");
    expect(js.body).toContain("Safe artifact states only; file contents are not read or shown.");
    expect(js.body).toContain("SQLite WAL");
    expect(js.body).toContain("Legacy audit");
  });

  it("returns frontend JavaScript that omits token registry hashes from job details", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Token registry");
    expect(response.body).not.toContain("job.tokenRegistryHash");
  });

  it("returns frontend JavaScript that renders token registry risk metadata", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Risk summary");
    expect(response.body).toContain("token.riskLevel");
    expect(response.body).toContain("token.executableByDefault");
    expect(response.body).toContain("token.tokenFingerprint");
    expect(response.body).toContain("Token, chain, or fingerprint");
    expect(response.body).not.toContain("ID \\${escapeHtml");
  });

  it("returns frontend JavaScript that renders active-job conflict summaries separately from full jobs", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("renderJobSummary(error.details.activeJob");
    expect(response.body).not.toContain("renderJob(error.details.activeJob");
    expect(response.body).toContain("function renderJobSummary(job, options = {})");
    expect(response.body).toContain('["Updated", formatUnixDateTime(job.updatedAtUnixSeconds)]');
    expect(response.body).toContain("renderExecutionOutcomeSummary(job.outcomeSummary)");
  });

  it("keeps internal binding hashes out of the ordinary Preview", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("Reviewed registry");
    expect(response.body).not.toContain("previewIntent?.tokenRegistryHash");
    const renderPreviewStart = response.body.indexOf("function renderPreview(");
    const renderPreviewEnd = response.body.indexOf("function skippedAssetStatusLabel", renderPreviewStart);
    expect(renderPreviewStart).toBeGreaterThanOrEqual(0);
    expect(renderPreviewEnd).toBeGreaterThan(renderPreviewStart);
    const renderPreviewSource = response.body.slice(renderPreviewStart, renderPreviewEnd);
    expect(renderPreviewSource).not.toContain("previewIntent.token");
    expect(renderPreviewSource).not.toContain("previewIntentToken");
    expect(renderPreviewSource).not.toContain("previewHash");
    expect(renderPreviewSource).not.toContain("tokenRegistryHash");
    expect(renderPreviewSource).not.toContain("settingsHash");
    expect(renderPreviewSource).not.toContain("serverInstanceId");
  });

  it("returns frontend JavaScript that renders the complete bounded Preview batch", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Source chains");
    expect(response.body).toContain("Reviewed route scope");
    expect(response.body).toContain("Token scope");
    expect(response.body).toContain("formatPolicyTokenScope");
    expect(response.body).not.toContain("Wallet confirmation limit");
    expect(response.body).not.toContain("Wallet confirmation window");
    expect(response.body).not.toContain("Policy sources");
    expect(response.body).not.toContain("Policy destination");
    expect(response.body).not.toContain("Policy tokens");
    expect(response.body).not.toContain("Policy or caps");
    expect(response.body).not.toContain("bounded policy rule");
    expect(response.body).not.toContain("new bounded policy");
    expect(response.body).toContain("Route or limit blocked");
    expect(response.body).toContain("Cannot sell right now");
    expect(response.body).toContain("Gas kept on chain");
    expect(response.body).not.toContain("Gas reserve protected");
    expect(response.body).toContain("Selected assets value");
    expect(response.body).toContain("Max fee per operation");
    expect(response.body).toContain("Operations ready");
    expect(response.body).toContain("Skipped");
    expect(response.body).toContain("Estimated route fees");
    expect(response.body).toContain("Expected net");
    expect(response.body).toContain("Max slippage");
    expect(response.body).toContain("Gas kept on each chain");
    expect(response.body).toContain("Min native bridge");
    expect(response.body).toContain("Destination native target");
    expect(response.body).toContain("Native sweep percent");
    expect(response.body).not.toContain("Max route delta");
    expect(response.body).not.toContain("settings?.maxTotalSweepUsd");
    expect(response.body).toContain("settings?.slippagePercent");
    expect(response.body).toContain("settings?.nativeGasReserveUsd");
    expect(response.body).toContain("renderScanCoverage(preview.scanCoverage)");
    expect(response.body).toContain("renderInventoryParity(inventoryParity)");
    expect(response.body).toContain('<summary>Route details</summary>');
    expect(response.body).toContain("preview.steps.map((step) =>");
    expect(response.body).toContain("preview.skipped.map((item) =>");
    expect(response.body).not.toContain("previewDetailRowLimit");
    expect(response.body).not.toContain("more route detail(s) hidden");
    expect(response.body).not.toContain("Use Advanced/operator output for the full per-asset route list.");
    expect(response.body).toContain('coverage.complete === true');
    expect(response.body).toContain("Source network scan incomplete");
    expect(response.body).toContain("could not provide a complete ERC-20 inventory");
    expect(response.body).toContain("Remove those networks from the source selection");
  });

  it("returns frontend JavaScript that renders policy chain ids as network labels", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("const chainNamesById =");
    expect(response.body).toContain("function chainLabel(chainId)");
    expect(response.body).toContain("formatChainList(preview.policyScope?.sourceChainIds)");
    expect(response.body).toContain("formatChainList(preview.policyScope?.nativeGasFundingChainIds");
    expect(response.body).toContain("formatPreviewDestination(preview, sweepMode)");
    expect(response.body).toContain("chainLabel(preview.destination.chainId)");
    expect(response.body).toContain("formatApprovalDestinationScope(preview.policyScope, sweepMode)");
    expect(response.body).toContain("chainLabel(policyScope.destinationChainId)");
    expect(response.body).toContain("route ${chainLabel(step.sourceChainId)} -> ${chainLabel(step.destinationChainId)}");
    expect(response.body).toContain("${token.symbol || \"token\"} on ${chainLabel(token.chainId)}");
  });

  it("returns frontend JavaScript that explains policy refresh, top-ups, and skipped routes in previews", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("renderStepExplanation");
    expect(response.body).toContain("renderSkippedReasonHint");
    expect(response.body).toContain("renderSkippedDiagnosticHint");
    expect(response.body).toContain("renderSkippedOperatorAction");
    expect(response.body).toContain("skippedAssetStatusLabel");
    expect(response.body).toContain("not executable");
    expect(response.body).toContain("renderBlockedReasonSummary");
    expect(response.body).toContain("renderRiskNotExecutableHint");
    expect(response.body).toContain("Skipped reason summary");
    expect(response.body).toContain("Action:");
    expect(response.body).toContain("could not prove a safe price for this route fee");
    expect(response.body).toContain("Wait for a priceable fee quote");
    expect(response.body).not.toContain("native network fee amount that Sweep Dust could not validate as a bounded decimal");
    expect(response.body).toContain("skipped categories");
    expect(response.body).not.toContain("Skipped diagnostic summary");
    expect(response.body).not.toContain("Diagnostic:");
    expect(response.body).not.toContain("Recommended action:");
    expect(response.body).toContain("policy_native_gas_top_up");
    expect(response.body).toContain("policy_native_gas_top_up_quote_unavailable");
    expect(response.body).toContain("policy_native_gas_top_up_funding_reserve");
    expect(response.body).toContain("policy_native_gas_top_up_sweep_cap");
    expect(response.body).toContain("policy_native_gas_top_up_fee_cap");
    expect(response.body).toContain("policy_native_gas_top_up_route_quality");
    expect(response.body).toContain("policy_native_gas_top_up_scope");
    expect(response.body).toContain("policy_scope");
    expect(response.body).toContain("policy_other");
    expect(response.body).toContain("not_profitable");
    expect(response.body).toContain("execution");
    expect(response.body).toContain("unsupported");
    expect(response.body).toContain("no_quote_insufficient_native_gas");
    expect(response.body).toContain("risk_not_executable");
    expect(response.body).toContain("Preview ready");
    expect(response.body).toContain("Gas top-up funds");
    expect(response.body).toContain("gas kept target");
    expect(response.body).toContain("does not increase dust gross value or expected destination dust output");
    expect(response.body).toContain("Fund native gas");
    expect(response.body).toContain("safety scope");
    expect(response.body).toContain("operation failed or expired");
    expect(response.body).toContain("unsupported by this reference build");
    expect(response.body).not.toContain("quote-only diagnostics");
    expect(response.body).toContain("MetaMask executable quote");
    expect(response.body).toContain("token registry or safety rules");
    expect(response.body).toContain("supply-changing token behavior");
    expect(response.body).toContain("owner can mint or mutate supply");
    expect(response.body).toContain("rebasing balances can change after Preview");
    expect(response.body).not.toContain("diagnostic category");
    expect(response.body).toContain("Gas kept on each chain");
    expect(response.body).toContain("Preview expires");
    expect(response.body).toContain("Technical details");
    expect(response.body).toContain("Review token safety");
    expect(response.body).toContain("Plan bounded native gas top-up inside selected route");
    expect(response.body).toContain("Adjust maximum fee");
    expect(response.body).toContain("maximum fee per operation");
    expect(response.body).toContain("The route would exceed the maximum fee per operation");
    expect(response.body).toContain("The selected assets changed after this Preview");
    expect(response.body).toContain("Run fresh Preview for selected chains and allowlists");
    expect(response.body).toContain("Wait or retry quote");
    expect(response.body).toContain("Inspect execution state");
    expect(response.body).toContain("selected destination");
    expect(response.body).toContain("Try another destination in Preview or leave dust untouched");
  });

  it("returns frontend JavaScript that explains native gas top-up route economics with chain labels", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("renderStepExplanation(step, settings)");
    expect(response.body).toContain("function renderGasTopUpExplanation(step, settings)");
    expect(response.body).toContain("funds ${chainLabel(step.destinationChainId)} from ${chainLabel(step.sourceChainId)}");
    expect(response.body).toContain("gas kept target ${settings?.nativeGasReserveUsd || \"reviewed\"} USD");
    expect(response.body).toContain("top-up value ${step.estimatedUsdValue} USD");
    expect(response.body).toContain("${step.estimatedFeesUsd} USD route fee");
    expect(response.body).toContain("is bound to this Preview");
    expect(response.body).toContain("within the maximum fee per operation");
    expect(response.body).toContain("not checked against that limit");
    expect(response.body).not.toContain("not checked against that cap");
  });

  it("returns frontend JavaScript that keeps Preview read-only until submission", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("renderFreshApprovalNotice(preview, previewIntent, settings)");
    expect(response.body).toContain("Preview is read-only and never moves funds.");
    expect(response.body).toContain("One application confirmation covers this exact batch");
    expect(response.body).not.toContain("separate MetaMask confirmation");
    expect(response.body).toContain("<strong>Preview ready</strong>");
    expect(response.body).not.toContain("Safety binding");
    expect(response.body).not.toContain("Preview hash");
    expect(response.body).not.toContain("Reviewed registry");
    expect(response.body).not.toContain("preview.guardModePolicy.executableProvider");
    expect(response.body).not.toContain("preview.guardModePolicy.maxExecutableQuoteDeltaBps");
    expect(response.body).not.toContain("preview.guardModePolicy.quoteOnlyProviders");
  });

  it("requires one short user confirmation before submitting a fresh Preview", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });
    const shell = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("function confirmSweepSubmission()");
    expect(response.body).toContain("sweepConsentDialog.showModal()");
    expect(response.body).toContain("if (!await confirmSweepSubmission())");
    expect(response.body).toContain('["Operations", safeCount(preview.steps?.length)]');
    expect(response.body).toContain('["Maximum total outflow", formatPreviewMaximumTotalOutflow(preview)]');
    expect(response.body).toContain('["Estimated route fees", routeFees + " USD"]');
    expect(response.body).not.toContain("window.confirm(");
    expect(shell.body).toContain('id="sweepConsentDialog"');
    expect(shell.body).toContain("Confirm this exact Preview");
    expect(shell.body).toContain("This one confirmation applies only to the current immutable Preview.");
    expect(response.body).not.toContain("MetaMask will ask for a separate confirmation.");
    expect(response.body).not.toContain("previewHash.slice");
    expect(response.body).not.toContain("tokenRegistryHash.slice");
  });

  it("keeps the MFA wait setting out of read-only Preview requests", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('payload.waitForMfa = data.get("waitForMfa") === "on";');
    expect(response.body.indexOf('payload.waitForMfa = data.get("waitForMfa") === "on";'))
      .toBeGreaterThan(response.body.indexOf('if (forExecute) {'));
  });

  it("keeps technical execution-boundary prose out of the main Preview", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("Extension approval surface");
    expect(response.body).not.toContain("Review before one approval");
    expect(response.body).toContain("renderFreshApprovalNotice");
  });

  it.each([
    "/browser-wallet/selection",
    "/browser-wallet/selection/clear",
  ])("does not expose the removed browser-wallet endpoint %s", async (path) => {
    const response = await handleHttpRequest({
      method: "POST",
      path,
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body)).toEqual({ ok: false, error: "not_found", code: "NOT_FOUND" });
  });

  it("renders scalable token selection with search, bulk toggle, and update state", async () => {
    const js = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });
    const css = await handleHttpRequest({
      method: "GET",
      path: "/assets/styles.css",
      body: undefined,
      tokenRegistry: [],
    });

    expect(js.statusCode).toBe(200);
    expect(js.body).toContain("data-preview-token-filter");
    expect(js.body).toContain("data-preview-token-selection-all");
    expect(js.body).toContain("data-preview-token-count");
    expect(js.body).toContain("Select visible");
    expect(js.body).toContain("function tokenAdmissionStatus");
    expect(js.body).toContain('token?.admission === "HARD_BLOCKED"');
    expect(js.body).toContain('return "unavailable"');
    const tokenSelectionRenderer = js.body.slice(
      js.body.indexOf("function renderTokenSelection"),
      js.body.indexOf("function tokenAdmissionStatus"),
    );
    expect(tokenSelectionRenderer).toContain("tokenFingerprint");
    expect(tokenSelectionRenderer).toContain("tokenSelectionPageSize");
    expect(js.body).toContain("Select visible");
    expect(js.body).toContain("Select all batch");
    expect(js.body).toContain("function skippedAssetStatusLabel");
    expect(js.body).toContain('? "blocked" : "unavailable"');
    expect(js.body).toContain("' - ' + escapeHtml(assetKind) + ' - ' + escapeHtml(status)");
    expect(js.body).toContain("applyPreviewTokenFilter");
    expect(js.body).toContain('previewButton.textContent = previewTokenSelection ? "Update Preview" : "Preview"');
    expect(js.body).toContain('clearExecutablePreview("Selection changed - update Preview")');
    expect(css.body).toContain(".token-selection-toolbar");
    expect(css.body).toContain(".token-selection-row");
  });

  it("labels the max fee per operation and reports only available fee components", async () => {
    const js = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(js.statusCode).toBe(200);
    expect(js.body).toContain("Max fee per operation");
    expect(js.body).toContain("function formatMaxFeePerOperation");
    expect(js.body).toContain("settings?.maxFeePerOperationUsd || settings?.maxGasAndFeesUsd || \"unknown\"");
    expect(js.body).toContain("Agent Wallet aggregate");
    expect(js.body).toContain("MetaMask fee");
    expect(js.body).toContain("Gas / bridge fees");
    expect(js.body).toContain('["Sweep Dust service fee", formatSweepDustServiceFee(preview)]');
    expect(js.body).toContain('"Disabled (0 bps; 0 USD cap)"');
    expect(js.body).toContain('"Not safely disabled - do not execute"');
    expect(js.body).not.toContain("Provider: ${");
    expect(js.body).toContain("not separately reported by Agent Wallet");
    expect(js.body).toContain('<details class="preview-technical-details"><summary>Technical details</summary>');
    expect(js.body).not.toContain('["Reviewed registry"');
    expect(js.body).not.toContain('["Fee cap",');
  });

  it("returns frontend JavaScript that explains preflight blockers without raw diagnostics", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("renderPreflightBlockerHint");
    expect(response.body).toContain("Run storage:migrate");
    expect(response.body).toContain("Check encrypted BYOK Agent Wallet readiness");
    expect(response.body).toContain("Run Preview again to bind the current policy");
    expect(response.body).toContain("Recover or audit the active job");
  });

  it("returns frontend JavaScript that does not render executable quote ids in previews", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("step.quoteId");
    expect(response.body).not.toContain("Quote: ${escapeHtml(step.quoteId");
  });

  it("returns a frontend shell with the recent sweeps panel", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("<h2>Recent Sweeps</h2>");
    expect(response.body).toContain('id="recentSweepsState" aria-live="polite"');
    expect(response.body).toContain('id="recentSweepsOutput" class="empty-state" aria-live="polite"');
  });

  it("returns parseable frontend JavaScript for recent sweeps diagnostics and audit flows", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expectJavaScriptToParse(response.body);
    expect(response.body).toContain('getJson("/jobs")');
    expect(response.body).toContain('getJson("/jobs/active")');
    expect(response.body).toContain("/diagnostics");
    expect(response.body).toContain("/audit");
    expect(response.body).toContain("/cancel-stale");
    expect(response.body).toContain("Inspect Audit");
    expect(response.body).toContain("renderAuditMetadata");
    expect(response.body).toContain("Source chain");
    expect(response.body).toContain("Target chain");
    expect(response.body).toContain("Delay");
    expect(response.body).toContain("Required reserve");
    expect(response.body).toContain("Current reserve");
    expect(response.body).toContain("This does not request quotes, submit swaps, or execute new swaps.");
    expect(response.body).toContain("Cancel Local Stale Job");
    expect(response.body).toContain("Only cancels local stale job state after audit inspection.");
    expect(response.body).not.toContain('["Quotes", formatCount(job.quoteIdCount)]');
    expect(response.body).not.toContain('["Polling", formatCount(job.pollingIdCount)]');
    expect(response.body).toContain("hasQuoteIds");
    expect(response.body).toContain("hasPollingIds");
    expect(response.body).toContain('["Errors", formatCount(job.errorCount)]');
    expect(response.body).toContain("renderExecutionOutcomeSummary(job.outcomeSummary)");
    expect(response.body).toContain("formatOutcomeCount");
    expect(response.body).toContain("limitedOutcomeLines");
    expect(response.body).toContain("Execution outcome");
    expect(response.body).toContain("Submitted, not completed assets");
    expect(response.body).toContain("submitted/not completed");
    expect(response.body).toContain("Received:");
    expect(response.body).toContain("Estimated fees:");
    expect(response.body).toContain("Skipped:");
    expect(response.body).toContain("more hidden");
    expect(response.body).toContain("before batch confirmation");
    expect(response.body).toContain("Fee limit blocked");
    expect(response.body).toContain("Selected value changed");
    expect(response.body).toContain("Route safety blocked");
    expect(response.body).toContain("The selected assets changed after this Preview. Run Preview again before confirming swaps.");
    expect(response.body).not.toContain("Approval bounds blocked");
    expect(response.body).not.toContain("outside the selected Preview economics");
    expect(response.body).not.toContain("Targets:");
    expect(response.body).toContain('value >= 0 ? String(value) : "0"');
    expect(response.body).toContain("formatOutcomeReason(asset,");
    expect(response.body).toContain("isSafeOutcomeReasonText");
    expect(response.body).not.toContain('asset.reason || asset.reasonCode || "failed"');
    expect(response.body).not.toContain('asset.reason || asset.reasonCode || "skipped"');
    expect(response.body).toContain("quoteId|pollingId|private\\s*key");
    expect(response.body).toContain("Completion evidence");
    expect(response.body).toContain("Independent finality");
    expect(response.body).toContain("Agent Wallet terminal status");
    expect(response.body).toContain('aria-current="true"');
    expect(response.body).not.toContain("formatCompareProviders");
    expect(response.body).not.toContain('["Account", job.userAccount]');
  });

  it.each([
    ["/", "GET"],
    ["/jobs", "GET"],
    ["/agent-wallet/status", "GET"],
    ["/sweeps/preview", "POST"],
  ] as const)("rejects %s requests with a non-local Host header", async (path, method) => {
    const response = await handleHttpRequest({
      method,
      path,
      body: method === "POST" ? sweepBody() : undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        host: "evil.example",
        "x-sweep-dust-token": "server-token",
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
      runSweepPipeline: async () => fakeSweepPipelineResult(),
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "ORIGIN_NOT_ALLOWED",
    });
  });

  it.each([
    "attacker@127.0.0.1:8787",
    "localhost:8787/unexpected-path",
    "localhost:8787?unexpected=query",
    "localhost:8787#unexpected-fragment",
    " localhost:8787",
  ])("rejects malformed local-looking Host header %s", async (host) => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: { host },
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({ code: "ORIGIN_NOT_ALLOWED" });
  });

  it("allows browser requests with a local Host header", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        host: "localhost:8787",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Sweep Dust");
  });

  it.each([
    ["/jobs/" + "x".repeat(200), "GET"],
    ["/jobs/bad%2Fid/diagnostics", "GET"],
    ["/jobs/bad%2Fid/recover", "POST"],
    ["/jobs/bad%2Fid/cancel-stale", "POST"],
    ["/sweeps/bad%2Fid/audit", "GET"],
  ] as const)("rejects unsafe sweep id route params for %s", async (path, method) => {
    const response = await handleHttpRequest({
      method,
      path,
      body: method === "POST" ? {} : undefined,
      tokenRegistry: [],
      jobStore: new InMemorySweepJobStore(),
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "INVARIANT_FAILED",
      field: "sweepId",
    });
  });

  it("rejects POST requests with a missing API token when token enforcement is configured", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      runSweepPipeline: async () => fakeSweepPipelineResult(),
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "API_TOKEN_INVALID",
    });
  });

  it("accepts POST requests with the configured API token", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
      runSweepPipeline: async () => fakeSweepPipelineResult(),
    });

    expect(response.statusCode).toBe(200);
  });

  it("rejects the legacy API token cookie", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        cookie: "sweep_dust_api_token=server-token",
        origin: "http://127.0.0.1:8787",
      },
      runSweepPipeline: async () => fakeSweepPipelineResult(),
    });

    expect(response.statusCode).toBe(403);
  });

  it("exchanges a single-use bootstrap for a distinct UI session cookie", async () => {
    const bootstrapToken = "b".repeat(43);
    const runtimeState = createHttpRuntimeState({}, {
      uiBootstrapToken: bootstrapToken,
      nowUnixSeconds: 1_000,
    });
    const bootstrap = await handleHttpRequest({
      method: "GET",
      path: "/bootstrap",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      uiBootstrapToken: bootstrapToken,
      runtimeState,
      nowUnixSeconds: 1_001,
    });

    expect(bootstrap.statusCode).toBe(303);
    expect(bootstrap.headers["location"]).toBe("/");
    expect(bootstrap.headers["set-cookie"]).toMatch(/^sweep_dust_ui_session=[A-Za-z0-9_-]{43};/);
    expect(bootstrap.headers["set-cookie"]).toContain("HttpOnly");
    expect(bootstrap.headers["set-cookie"]).toContain("SameSite=Strict");
    expect(bootstrap.headers["set-cookie"]).not.toContain("server-token");
    expect(bootstrap.body).not.toContain(bootstrapToken);

    const sessionCookie = bootstrap.headers["set-cookie"]!.split(";", 1)[0];
    const authenticated = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        cookie: sessionCookie,
        host: "127.0.0.1:8787",
        origin: "http://127.0.0.1:8787",
      },
      runtimeState,
      nowUnixSeconds: 1_001,
      runSweepPipeline: async () => fakeSweepPipelineResult(),
    });
    expect(authenticated.statusCode).toBe(200);

    const replay = await handleHttpRequest({
      method: "GET",
      path: "/bootstrap",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      uiBootstrapToken: bootstrapToken,
      runtimeState,
      nowUnixSeconds: 1_002,
    });
    expect(replay.statusCode).toBe(403);
  });

  it("rejects an expired UI bootstrap", async () => {
    const bootstrapToken = "c".repeat(43);
    const runtimeState = createHttpRuntimeState({}, {
      uiBootstrapToken: bootstrapToken,
      nowUnixSeconds: 1_000,
    });
    const response = await handleHttpRequest({
      method: "GET",
      path: "/bootstrap",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      uiBootstrapToken: bootstrapToken,
      runtimeState,
      nowUnixSeconds: 1_301,
    });

    expect(response.statusCode).toBe(403);
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("rejects cookie-authenticated POST requests without an exact local Origin and Host before side effects", async () => {
    const bootstrapToken = "d".repeat(43);
    const runtimeState = createHttpRuntimeState({}, {
      uiBootstrapToken: bootstrapToken,
      nowUnixSeconds: 1_000,
    });
    const bootstrap = await handleHttpRequest({
      method: "GET",
      path: "/bootstrap",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      uiBootstrapToken: bootstrapToken,
      runtimeState,
      nowUnixSeconds: 1_001,
    });
    const sessionCookie = bootstrap.headers["set-cookie"]!.split(";", 1)[0];
    let pipelineCalls = 0;

    for (const headers of [
      { cookie: sessionCookie },
      { cookie: sessionCookie, host: "127.0.0.1:8787" },
      { cookie: sessionCookie, origin: "http://127.0.0.1:8787" },
      {
        cookie: sessionCookie,
        host: "127.0.0.1:8787",
        origin: "http://localhost:8787",
      },
    ]) {
      const response = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/preview",
        body: sweepBody(),
        tokenRegistry: [],
        apiToken: "server-token",
        headers,
        runtimeState,
        nowUnixSeconds: 1_002,
        runSweepPipeline: async () => {
          pipelineCalls += 1;
          return fakeSweepPipelineResult();
        },
      });

      expect(response.statusCode).toBe(403);
      expect(JSON.parse(response.body)).toMatchObject({ code: "ORIGIN_NOT_ALLOWED" });
    }

    expect(pipelineCalls).toBe(0);
  });

  it("enforces an idle expiry that is refreshed only by an accepted UI session", async () => {
    const bootstrapToken = "e".repeat(43);
    const runtimeState = createHttpRuntimeState({}, {
      uiBootstrapToken: bootstrapToken,
      nowUnixSeconds: 1_000,
    });
    const bootstrap = await handleHttpRequest({
      method: "GET",
      path: "/bootstrap",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      uiBootstrapToken: bootstrapToken,
      runtimeState,
      nowUnixSeconds: 1_001,
    });
    let sessionCookie = bootstrap.headers["set-cookie"]!.split(";", 1)[0];
    let pipelineCalls = 0;
    const accepted = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        cookie: sessionCookie,
        host: "127.0.0.1:8787",
        origin: "http://127.0.0.1:8787",
      },
      runtimeState,
      nowUnixSeconds: 1_800,
      runSweepPipeline: async () => {
        pipelineCalls += 1;
        return fakeSweepPipelineResult();
      },
    });
    expect(accepted.statusCode).toBe(200);
    sessionCookie = accepted.headers["set-cookie"]!.split(";", 1)[0];

    const expired = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        cookie: sessionCookie,
        host: "127.0.0.1:8787",
        origin: "http://127.0.0.1:8787",
      },
      runtimeState,
      nowUnixSeconds: 2_700,
      runSweepPipeline: async () => {
        pipelineCalls += 1;
        return fakeSweepPipelineResult();
      },
    });

    expect(expired.statusCode).toBe(403);
    expect(JSON.parse(expired.body)).toMatchObject({ code: "API_TOKEN_INVALID" });
    expect(pipelineCalls).toBe(1);
  });

  it("rotates a UI session deterministically on the first authenticated POST after the rotation boundary", async () => {
    const bootstrapToken = "h".repeat(43);
    const runtimeState = createHttpRuntimeState({}, {
      uiBootstrapToken: bootstrapToken,
      nowUnixSeconds: 1_000,
    });
    const bootstrap = await handleHttpRequest({
      method: "GET",
      path: "/bootstrap",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      uiBootstrapToken: bootstrapToken,
      runtimeState,
      nowUnixSeconds: 1_001,
    });
    const originalCookie = bootstrap.headers["set-cookie"]!.split(";", 1)[0]!;
    const request = (nowUnixSeconds: number, cookie: string) => handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        cookie,
        host: "127.0.0.1:8787",
        origin: "http://127.0.0.1:8787",
      },
      runtimeState,
      nowUnixSeconds,
      runSweepPipeline: async () => fakeSweepPipelineResult(),
    });

    const beforeBoundary = await request(1_300, originalCookie);
    expect(beforeBoundary.statusCode).toBe(200);
    expect(beforeBoundary.headers["set-cookie"]).toBeUndefined();

    const atBoundary = await request(1_301, originalCookie);
    expect(atBoundary.statusCode).toBe(200);
    const rotatedCookie = atBoundary.headers["set-cookie"]!.split(";", 1)[0]!;
    expect(rotatedCookie).not.toBe(originalCookie);

    const rejectedPriorCookie = await request(1_302, originalCookie);
    expect(rejectedPriorCookie.statusCode).toBe(403);
    const acceptedRotatedCookie = await request(1_302, rotatedCookie);
    expect(acceptedRotatedCookie.statusCode).toBe(200);
  });

  it("rotates and logs out a UI session while rejecting every prior cookie", async () => {
    const bootstrapToken = "f".repeat(43);
    const runtimeState = createHttpRuntimeState({}, {
      uiBootstrapToken: bootstrapToken,
      nowUnixSeconds: 1_000,
    });
    const bootstrap = await handleHttpRequest({
      method: "GET",
      path: "/bootstrap",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      uiBootstrapToken: bootstrapToken,
      runtimeState,
      nowUnixSeconds: 1_001,
    });
    const originalCookie = bootstrap.headers["set-cookie"]!.split(";", 1)[0];
    const browserHeaders = {
      cookie: originalCookie,
      host: "127.0.0.1:8787",
      origin: "http://127.0.0.1:8787",
    };

    const rotated = await handleHttpRequest({
      method: "POST",
      path: "/ui/session/rotate",
      body: {},
      tokenRegistry: [],
      apiToken: "server-token",
      headers: browserHeaders,
      runtimeState,
      nowUnixSeconds: 1_002,
    });
    expect(rotated.statusCode).toBe(200);
    const rotatedCookie = rotated.headers["set-cookie"]!.split(";", 1)[0];
    expect(rotatedCookie).not.toBe(originalCookie);
    expect(rotated.headers["set-cookie"]).toContain("HttpOnly");
    expect(rotated.headers["set-cookie"]).toContain("SameSite=Strict");

    let pipelineCalls = 0;
    const rejectedPriorCookie = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: browserHeaders,
      runtimeState,
      nowUnixSeconds: 1_003,
      runSweepPipeline: async () => {
        pipelineCalls += 1;
        return fakeSweepPipelineResult();
      },
    });
    expect(rejectedPriorCookie.statusCode).toBe(403);

    const logout = await handleHttpRequest({
      method: "POST",
      path: "/ui/session/logout",
      body: {},
      tokenRegistry: [],
      apiToken: "server-token",
      headers: { ...browserHeaders, cookie: rotatedCookie },
      runtimeState,
      nowUnixSeconds: 1_004,
    });
    expect(logout.statusCode).toBe(200);
    expect(logout.headers["set-cookie"]).toContain("sweep_dust_ui_session=");
    expect(logout.headers["set-cookie"]).toContain("Max-Age=0");

    const rejectedLoggedOutCookie = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: { ...browserHeaders, cookie: rotatedCookie },
      runtimeState,
      nowUnixSeconds: 1_005,
      runSweepPipeline: async () => {
        pipelineCalls += 1;
        return fakeSweepPipelineResult();
      },
    });
    expect(rejectedLoggedOutCookie.statusCode).toBe(403);
    expect(pipelineCalls).toBe(0);
  });

  it("keeps the absolute UI session deadline across activity and rotation", async () => {
    const bootstrapToken = "g".repeat(43);
    const runtimeState = createHttpRuntimeState({}, {
      uiBootstrapToken: bootstrapToken,
      nowUnixSeconds: 1_000,
    });
    const bootstrap = await handleHttpRequest({
      method: "GET",
      path: "/bootstrap",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      uiBootstrapToken: bootstrapToken,
      runtimeState,
      nowUnixSeconds: 1_001,
    });
    let sessionCookie = bootstrap.headers["set-cookie"]!.split(";", 1)[0];
    let pipelineCalls = 0;

    for (let nowUnixSeconds = 1_800; nowUnixSeconds <= 29_000; nowUnixSeconds += 800) {
      const active = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/preview",
        body: sweepBody(),
        tokenRegistry: [],
        apiToken: "server-token",
        headers: {
          cookie: sessionCookie,
          host: "127.0.0.1:8787",
          origin: "http://127.0.0.1:8787",
        },
        runtimeState,
        nowUnixSeconds,
        runSweepPipeline: async () => {
          pipelineCalls += 1;
          return fakeSweepPipelineResult();
        },
      });
      expect(active.statusCode).toBe(200);
      if (active.headers["set-cookie"]) {
        sessionCookie = active.headers["set-cookie"].split(";", 1)[0];
      }
    }

    const rotated = await handleHttpRequest({
      method: "POST",
      path: "/ui/session/rotate",
      body: {},
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        cookie: sessionCookie,
        host: "127.0.0.1:8787",
        origin: "http://127.0.0.1:8787",
      },
      runtimeState,
      nowUnixSeconds: 29_800,
    });
    expect(rotated.statusCode).toBe(200);
    sessionCookie = rotated.headers["set-cookie"]!.split(";", 1)[0];

    const expired = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        cookie: sessionCookie,
        host: "127.0.0.1:8787",
        origin: "http://127.0.0.1:8787",
      },
      runtimeState,
      nowUnixSeconds: 29_801,
      runSweepPipeline: async () => {
        pipelineCalls += 1;
        return fakeSweepPipelineResult();
      },
    });

    expect(expired.statusCode).toBe(403);
    expect(JSON.parse(expired.body)).toMatchObject({ code: "API_TOKEN_INVALID" });
    expect(pipelineCalls).toBe(35);
  });

  it("keeps the test-wallet fingerprint slot out of product preview requests", async () => {
    let capturedInput: ParsedSweepHttpRequest | undefined;
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: {
        ...sweepBody(),
        sourceChainIds: "all",
        destinationChainId: "polygon",
        destinationSymbol: "POL",
      },
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
      env: {
        SWEEP_DUST_TEST_WALLET_PRIVATE_KEY: "not-a-real-private-key",
      },
      runSweepPipeline: async (input) => {
        capturedInput = input;
        return fakeSweepPipelineResult();
      },
    });

    expect(response.statusCode).toBe(200);
    expect(capturedInput).toMatchObject({
      settings: {
        sourceChainIds: SUPPORTED_CHAIN_IDS,
        destinationChainId: 137,
        destinationSymbol: "POL",
      },
    });
    expect(JSON.stringify(capturedInput)).not.toContain("SWEEP_DUST_TEST_WALLET_PRIVATE_KEY");
    expect(response.body).not.toContain("not-a-real-private-key");
  });

  it.each([
    "https://evil.example",
    "http://evil.local",
  ])("rejects POST requests with cross-site Origin %s", async (origin) => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        origin,
        "x-sweep-dust-token": "server-token",
      },
      runSweepPipeline: async () => {
        throw new Error("cross-site origin should be rejected before the pipeline runs");
      },
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "ORIGIN_NOT_ALLOWED",
    });
  });

  it.each([
    ["http://127.0.0.1:9999", "127.0.0.1:8787"],
    ["http://localhost:8787", "127.0.0.1:8787"],
  ])("rejects local browser Origin %s when it does not exactly match API Host %s", async (origin, host) => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        host,
        origin,
        "x-sweep-dust-token": "server-token",
      },
      runSweepPipeline: async () => {
        throw new Error("cross-port local origin should be rejected before the pipeline runs");
      },
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({ code: "ORIGIN_NOT_ALLOWED" });
  });

  it("accepts a browser Origin that exactly matches the local API Host", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        host: "127.0.0.1:8787",
        origin: "http://127.0.0.1:8787",
        "x-sweep-dust-token": "server-token",
      },
      runSweepPipeline: async () => fakeSweepPipelineResult(),
    });

    expect(response.statusCode).toBe(200);
  });

  it.each([
    "http://127.0.0.1:8787",
    "http://localhost:8787",
    "http://[::1]:8787",
    "http://127.0.0.1",
  ])("accepts POST requests with local Origin %s", async (origin) => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        origin,
        "x-sweep-dust-token": "server-token",
      },
      runSweepPipeline: async () => fakeSweepPipelineResult(),
    });

    expect(response.statusCode).toBe(200);
  });

  it("allows POST requests without Origin for CLI and tests", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
      runSweepPipeline: async () => fakeSweepPipelineResult(),
    });

    expect(response.statusCode).toBe(200);
  });

  it.each([
    "/jobs",
    "/jobs/active",
    "/jobs/sensitive-sweep",
    "/jobs/sensitive-sweep/diagnostics",
    "/sweeps/sensitive-sweep/audit",
    "/agent-wallet/status",
    "/quote-providers/status",
    "/metrics",
    "/ops/snapshot",
    "/doctor",
    "/registry",
  ])("rejects sensitive GET %s with a missing API token when token enforcement is configured", async (path) => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "sensitive-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    const response = await handleHttpRequest({
      method: "GET",
      path,
      body: undefined,
      tokenRegistry: [],
      jobStore,
      apiToken: "server-token",
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "API_TOKEN_INVALID",
    });
  });

  it("rejects sensitive GET requests with a cross-site Origin", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/registry",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        origin: "https://evil.example",
        "x-sweep-dust-token": "server-token",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "ORIGIN_NOT_ALLOWED",
    });
  });

  it("accepts sensitive GET requests with a local Origin", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/registry",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        origin: "http://localhost:8787",
        "x-sweep-dust-token": "server-token",
      },
    });

    expect(response.statusCode).toBe(200);
  });

  it.each([
    ["/", "text/html"],
    ["/health", "application/json"],
    ["/contract", "application/json"],
    ["/assets/app.js", "text/javascript"],
    ["/assets/styles.css", "text/css"],
    ["/favicon.ico", "image/svg+xml"],
  ])("keeps public GET %s available without a token when token enforcement is configured", async (path, contentType) => {
    const response = await handleHttpRequest({
      method: "GET",
      path,
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        origin: "https://evil.example",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain(contentType);
  });

  it("returns a favicon without a browser console 404", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/favicon.ico",
      body: undefined,
      tokenRegistry: [],
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("image/svg+xml");
  });

  it("returns read-only server-wallet status but blocks Sweep Dust execution", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      nowUnixSeconds: 1_234,
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      walletConnected: true,
      authenticated: true,
      walletMode: "server-wallet",
      tradingMode: "guard",
      activeAddressFingerprint: "0xee61…8354",
      mnemonicEncrypted: false,
      runtimeUnlockConfigured: false,
      executionBoundary: "existing-wallet-local-bounded",
      executionReady: false,
      blockers: [
        "Sweep Dust requires the existing BYOK wallet that owns the assets.",
        "Sweep Dust execution requires an encrypted BYOK mnemonic",
        "Encrypted BYOK runtime unlock is required for execution",
        "Existing-wallet local execution requires an explicit local BYOK risk acknowledgment",
      ],
      generatedAtUnixSeconds: 1_234,
      durationMs: expect.any(Number),
    });
    expect(JSON.parse(response.body)).not.toHaveProperty("raw");
    expect(JSON.parse(response.body)).not.toHaveProperty("walletAddress");
  });

  it("returns only a shortened active address and BYOK unlock metadata", async () => {
    const address = syntheticByokAddress;
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      env: {
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        SWEEP_DUST_EXPECTED_BYOK_ADDRESS: address,
        MM_PASSWORD: "runtime-password-must-not-appear",
      },
      agentWallet: {
        walletAddress: async () => address,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
      },
    });

    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      walletMode: "byok",
      activeAddressFingerprint: "0x1234…5678",
      mnemonicEncrypted: true,
      runtimeUnlockConfigured: true,
      executionReady: false,
      blockers: [agentWalletExecutionAuthorityBlocker],
    });
    expect(response.body).not.toContain(address);
    expect(response.body).not.toContain("runtime-password-must-not-appear");
  });

  it("blocks an unencrypted BYOK wallet even when every other local execute guard is ready", async () => {
    const address = syntheticByokAddress;
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      env: {
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        SWEEP_DUST_EXPECTED_BYOK_ADDRESS: address,
        MM_PASSWORD: "runtime-password-must-not-appear",
      },
      agentWallet: {
        walletAddress: async () => address,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: false\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      walletMode: "byok",
      activeAddressFingerprint: "0x1234…5678",
      mnemonicEncrypted: false,
      runtimeUnlockConfigured: true,
      executionBoundary: "existing-wallet-local-bounded",
      executionReady: false,
      blockers: ["Sweep Dust execution requires an encrypted BYOK mnemonic"],
    });
    expect(response.body).not.toContain(address);
    expect(response.body).not.toContain("runtime-password-must-not-appear");
  });

  it("blocks UI execution when the expected BYOK address does not match", async () => {
    const activeAddress = syntheticByokAddress;
    const expectedAddress = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress;
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      env: {
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        SWEEP_DUST_EXPECTED_BYOK_ADDRESS: expectedAddress,
        MM_PASSWORD: "runtime-password-must-not-appear",
      },
      agentWallet: {
        walletAddress: async () => activeAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      walletMode: "byok",
      activeAddressFingerprint: "0x1234…5678",
      executionReady: false,
      blockers: ["Expected BYOK address does not match the active Agent Wallet."],
    });
    expect(response.body).not.toContain(activeAddress);
    expect(response.body).not.toContain(expectedAddress);
    expect(response.body).not.toContain("runtime-password-must-not-appear");
  });

  it("does not let an empty preferred assertion hide a legacy expected-address mismatch", async () => {
    const activeAddress = syntheticByokAddress;
    const legacyExpectedAddress = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress;
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      env: {
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        SWEEP_DUST_EXPECTED_BYOK_ADDRESS: "",
        SWEEP_DUST_USER_ACCOUNT: legacyExpectedAddress,
        MM_PASSWORD: "runtime-password-must-not-appear",
      },
      agentWallet: {
        walletAddress: async () => activeAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      executionReady: false,
      blockers: ["Expected BYOK address does not match the active Agent Wallet."],
    });
    expect(response.body).not.toContain(activeAddress);
    expect(response.body).not.toContain(legacyExpectedAddress);
    expect(response.body).not.toContain("runtime-password-must-not-appear");
  });

  it("redacts unsafe Agent Wallet status mode fields", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet wallet-secret\ntradingMode: guard wallet-secret\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      walletMode: "unknown",
      tradingMode: "unknown",
      executionReady: false,
    });
    expect(response.body).not.toContain("wallet-secret");
  });

  it("returns Agent Wallet execution readiness blockers", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: false\n",
        initShow: async () => "walletMode: eoa\ntradingMode: manual\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      authenticated: false,
      walletMode: "eoa",
      tradingMode: "manual",
      executionReady: false,
      blockers: [
        "Agent Wallet is not authenticated",
        "Wallet mode must be byok for existing-wallet local execution",
        "Sweep Dust execution requires an encrypted BYOK mnemonic",
        "Encrypted BYOK runtime unlock is required for execution",
        "Existing-wallet local execution requires an explicit local BYOK risk acknowledgment",
      ],
    });
  });

  it("treats AUTHENTICATED auth status output as authenticated", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "status: AUTHENTICATED\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      authenticated: true,
      walletMode: "server-wallet",
      tradingMode: "guard",
      executionReady: false,
      blockers: expect.arrayContaining([
        "Sweep Dust requires the existing BYOK wallet that owns the assets.",
      ]),
    });
  });

  it("reads Agent Wallet status sequentially to avoid CLI session contention", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      agentWallet: contentionSensitiveAgentWallet(),
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      walletConnected: true,
      authenticated: true,
      walletMode: "server-wallet",
      tradingMode: "guard",
      executionReady: false,
      blockers: expect.arrayContaining([
        "Sweep Dust requires the existing BYOK wallet that owns the assets.",
      ]),
    });
  });

  it("returns a passing sweep preflight when wallet, preview intent, and job lock are ready", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("a".repeat(64), registryHash),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: true },
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      env: {
        ...sqliteExecutionEnv,
        SWEEP_DUST_COMPARE_PROVIDERS: "relay,jumper,bungee",
        RELAY_API_KEY: "relay-secret",
        LIFI_API_KEY: "lifi-secret",
        SOCKET_API_KEY: "socket-secret",
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      tokenRegistryHash: registryHash,
      blockers: [agentWalletExecutionAuthorityBlocker],
      quoteProviders: expect.arrayContaining([
        expect.objectContaining({ provider: "metamask-agent-wallet", executionMode: "quote-only" }),
      ]),
      checks: expect.arrayContaining([
        expect.objectContaining({ id: "agent-wallet", status: "pass" }),
        expect.objectContaining({ id: "storage", status: "pass" }),
        expect.objectContaining({ id: "preview-intent", status: "pass", previewHash: "a".repeat(64), tokenRegistryHash: registryHash }),
        expect.objectContaining({ id: "quote-providers", status: "pass" }),
        expect.objectContaining({ id: "active-job", status: "pass" }),
      ]),
    });
    expect(response.body).not.toContain("secret");
  });

  it("blocks sweep preflight when strict mode requires a verified signed token registry", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("a".repeat(64), registryHash),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      env: {
        ...sqliteExecutionEnv,
        SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "true",
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      blockers: ["Real execution requires a verified signed token registry"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "token-registry",
          status: "block",
          message: "Real execution requires a verified signed token registry",
        }),
      ]),
    });
  });

  it("returns sweep preflight blockers before a real job is submitted", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "active-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("active-sweep", { status: "awaiting_mfa" });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: sweepBody(),
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: false\n",
        initShow: async () => "walletMode: eoa\ntradingMode: manual\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      generatedAtUnixSeconds: 1100,
      durationMs: expect.any(Number),
      activeJobDiagnostics: {
        sweepId: "active-sweep",
        status: "awaiting_mfa",
        needsAttention: true,
        recoveryAction: "approve_mfa",
        recoveryHint: expect.stringContaining("No worker for this job is active"),
      },
      blockers: expect.arrayContaining([
        "Agent Wallet is not authenticated",
        "Preview intent token is missing",
        "A sweep job is already active",
      ]),
      checks: expect.arrayContaining([
        expect.objectContaining({ id: "agent-wallet", status: "block" }),
        expect.objectContaining({ id: "preview-intent", status: "block" }),
        expect.objectContaining({
          id: "active-job",
          status: "block",
          activeSweepId: "active-sweep",
          recoveryAction: "approve_mfa",
          recoveryHint: expect.stringContaining("No worker for this job is active"),
        }),
      ]),
    });
  });

  it("blocks sweep preflight when storage kind is unsupported", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("a".repeat(64), registryHash),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: true },
      },
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      env: {
        SWEEP_DUST_STORAGE_KIND: "postgres",
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      blockers: ["Unsupported SWEEP_DUST_STORAGE_KIND: postgres"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "block",
          message: "Unsupported SWEEP_DUST_STORAGE_KIND: postgres",
        }),
      ]),
    });
  });

  it("blocks sweep preflight when local state encryption key is too weak", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("a".repeat(64), registryHash),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: true },
      },
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      env: {
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "short",
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      blockers: ["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "block",
          message: "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters",
        }),
      ]),
    });
    expect(response.body).not.toContain("short");
  });

  it("blocks sweep preflight when real execution storage is not SQLite", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("a".repeat(64), registryHash),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: true },
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      env: {
        SWEEP_DUST_STORAGE_KIND: "atomic-state",
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      blockers: ["Real execution requires SWEEP_DUST_STORAGE_KIND=sqlite"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "block",
          message: "Real execution requires SQLite storage",
        }),
      ]),
    });
  });

  it("blocks sweep preflight when SQLite storage has plaintext local artifacts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-http-storage-hardening-"));
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    writeFileSync(join(dir, "jobs.jsonl"), `${JSON.stringify({ sweepId: "legacy-job" })}\n`, "utf8");

    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("a".repeat(64), registryHash),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: true },
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_STATE_PATH: join(dir, "state.json"),
        SWEEP_DUST_JOB_LOG_PATH: join(dir, "jobs.jsonl"),
        SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
        SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      blockers: ["Real execution requires migrating plaintext storage artifacts with storage:migrate"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "block",
          message: "Real execution requires hardened local storage",
        }),
      ]),
    });
  });

  it("blocks sweep preflight when preview intent belongs to another server instance", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken(
          "a".repeat(64),
          registryHash,
          "11111111-1111-4111-8111-111111111111",
        ),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: true },
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "preview-intent",
          status: "block",
          message: "Preview intent does not match this server process",
        }),
      ]),
    });
  });

  it("returns a passing storage preflight when SQLite storage is configured", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("a".repeat(64), registryHash),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: true },
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      env: {
        ...sqliteExecutionEnv,
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "pass",
          message: "Using hardened SQLite storage",
        }),
      ]),
    });
  });

  it("blocks sweep preflight when the SQLite volume is below the execution reserve", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("a".repeat(64), registryHash),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: true },
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      env: {
        ...sqliteExecutionEnv,
      },
      storageCapacityReport: {
        status: "block",
        minimumFreeBytes: minimumFreeStorageBytesForExecution,
        availableBytes: minimumFreeStorageBytesForExecution - 1,
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      blockers: ["Real execution requires at least 128 MiB of free local storage"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "block",
        }),
      ]),
    });
  });

  it("ignores removed comparison provider environment configuration", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("a".repeat(64), registryHash),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: true },
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_150,
      env: {
        ...sqliteExecutionEnv,
        SWEEP_DUST_COMPARE_PROVIDERS: "relay",
        RELAY_API_BASE_URL: "https://relay-secret@relay.example",
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      blockers: [agentWalletExecutionAuthorityBlocker],
      quoteProviders: expect.arrayContaining([
        expect.objectContaining({
          provider: "metamask-agent-wallet",
          enabled: true,
          configured: true,
        }),
      ]),
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "quote-providers",
          status: "pass",
        }),
      ]),
    });
    expect(response.body).not.toContain("relay-secret");
  });

  it("ignores removed provider environment configuration", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("a".repeat(64), registryHash, undefined, {
          ...sweepBody(),
          maxTotalSweepUsd: "10000",
        }),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: true },
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_155,
      env: {
        ...sqliteExecutionEnv,
        SWEEP_DUST_COMPARE_PROVIDERS: "relay",
        RELAY_API_BASE_URL: "https://relay-secret@relay.example",
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      blockers: [agentWalletExecutionAuthorityBlocker],
      quoteProviders: expect.arrayContaining([
        expect.objectContaining({
          provider: "metamask-agent-wallet",
          enabled: true,
          configured: true,
        }),
      ]),
    });
    expect(response.body).not.toContain("relay-secret");
  });

  it("returns a blocked preflight instead of leaking Agent Wallet status command failures", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken: createPreviewToken("b".repeat(64)),
      },
      tokenRegistry: [],
      jobStore: new InMemorySweepJobStore(() => 1_000),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      agentWallet: {
        walletAddress: async () => {
          throw new Error("AUTH_ERROR fetch failed private key hunter2");
        },
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      blockers: expect.arrayContaining(["Agent Wallet status is unavailable"]),
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "agent-wallet",
          status: "block",
          message: "Agent Wallet status is unavailable",
        }),
      ]),
    });
    expect(response.body).not.toContain("hunter2");
    expect(response.body).not.toContain("private key");
  });

  it("returns a blocked preflight quickly when the Agent Wallet status check is slow", async () => {
    vi.useFakeTimers();
    try {
      const walletAddressStarted = vi.fn();
      let observedSignal: AbortSignal | undefined;
      const responsePromise = handleHttpRequest({
        method: "POST",
        path: "/sweeps/preflight",
        body: {
          ...sweepBody(),
          previewIntentToken: createPreviewToken("d".repeat(64)),
        },
        tokenRegistry: [],
        jobStore: new InMemorySweepJobStore(() => 1_000),
        previewIntentSecret: "test-secret",
        nowUnixSeconds: 1_100,
        env: {
          SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS: "5",
        },
        agentWallet: {
          walletAddress: async (options) => {
            observedSignal = options?.signal;
            walletAddressStarted();
            return await new Promise<HexAddress>(() => {});
          },
          authStatus: async () => "authenticated: true\n",
          initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
        },
      });
      await vi.advanceTimersByTimeAsync(5);
      const response = await responsePromise;
      const body = JSON.parse(response.body);

      expect(walletAddressStarted).toHaveBeenCalledTimes(1);
      expect(observedSignal?.aborted).toBe(true);
      expect(body.durationMs).toBeLessThanOrEqual(5);
      expect(response.statusCode).toBe(200);
      expect(body).toMatchObject({
        ready: false,
        blockers: expect.arrayContaining(["Agent Wallet status is unavailable"]),
        checks: expect.arrayContaining([
          expect.objectContaining({
            id: "agent-wallet",
            status: "block",
            message: "Agent Wallet status is unavailable",
          }),
        ]),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks sweep preflight when the preview intent token was already consumed", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const previewIntentToken = createPreviewToken("c".repeat(64));
    jobStore.create({
      sweepId: "completed-sweep",
      mode: "execute",
      previewIntentHash: previewIntentTokenHash(previewIntentToken),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("completed-sweep", { status: "completed" });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preflight",
      body: {
        ...sweepBody(),
        previewIntentToken,
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      ready: false,
      blockers: expect.arrayContaining([
        "Preview intent token was already used",
      ]),
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "preview-intent",
          status: "block",
          activeSweepId: "completed-sweep",
        }),
      ]),
    });
  });

  it("returns a safe blocked Agent Wallet status without leaking raw CLI details", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      agentWallet: {
        walletAddress: async () => {
          throw new SweepDustError("Agent Wallet parse failed", "AGENT_WALLET_PARSE_FAILED", {
            stdout: "mnemonic alpha beta gamma password hunter2",
          });
        },
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      walletConnected: false,
      authenticated: false,
      walletMode: "unknown",
      tradingMode: "unknown",
      executionReady: false,
      blockers: ["Agent Wallet status is unavailable"],
      generatedAtUnixSeconds: expect.any(Number),
      durationMs: expect.any(Number),
    });
    expect(body).not.toHaveProperty("stdout");
    expect(body).not.toHaveProperty("code");
    expect(response.body).not.toContain("mnemonic");
    expect(response.body).not.toContain("hunter2");
  });

  it("returns a safe blocked Agent Wallet status when the CLI status check is slow", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      env: {
        SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS: "5",
      },
      nowMilliseconds: () => 1_500_000,
      timeoutRunner: immediateTimeoutRunner,
      agentWallet: {
        walletAddress: async (options) => {
          return await new Promise<HexAddress>((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        },
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.durationMs).toBe(0);
    expect(body).toMatchObject({
      walletConnected: false,
      authenticated: false,
      walletMode: "unknown",
      tradingMode: "unknown",
      executionReady: false,
      blockers: ["Agent Wallet status is unavailable"],
      generatedAtUnixSeconds: expect.any(Number),
      durationMs: expect.any(Number),
    });
  });

  it("falls back to the default Agent Wallet status timeout for invalid timeout env values", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      nowUnixSeconds: 1_500,
      env: {
        SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS: "0",
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      walletConnected: true,
      executionReady: false,
      generatedAtUnixSeconds: 1_500,
      durationMs: expect.any(Number),
    });
  });

  it("redacts raw command output from POST route errors", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      runSweepPipeline: async () => {
        throw new SweepDustError("Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
          stderr: "private key hunter2",
          stdout: "wallet debug output",
          field: "agentWallet",
        });
      },
    });

    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      code: "AGENT_WALLET_COMMAND_FAILED",
      field: "agentWallet",
    });
    expect(body).not.toHaveProperty("stderr");
    expect(body).not.toHaveProperty("stdout");
    expect(response.body).not.toContain("hunter2");
    expect(response.body).not.toContain("wallet debug output");
  });

  it("bounds cyclic and oversized POST route error details", async () => {
    const details: Record<string, unknown> = {
      field: "agentWallet",
      message: "x".repeat(5_000),
    };
    details["self"] = details;
    for (let index = 0; index < 80; index += 1) {
      details[`extra${index}`] = index;
    }

    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      runSweepPipeline: async () => {
        throw new SweepDustError("Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", details);
      },
    });

    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      code: "AGENT_WALLET_COMMAND_FAILED",
      field: "agentWallet",
      self: "[circular]",
      _truncated: expect.stringContaining("50 of 83"),
    });
    expect(body.message).toContain("...[truncated]");
    expect(response.body.length).toBeLessThan(5_000);
  });

  it("redacts secret-like error details from POST route errors", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      runSweepPipeline: async () => {
        throw new SweepDustError("Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
          apiKey: "api-key-secret",
          private_key: "private-key-secret",
          accessToken: "access-token-secret",
          authorization: "Bearer auth-secret",
          nested: {
            seed_phrase: "seed phrase secret",
            safeId: "safe-id",
          },
          field: "agentWallet",
        });
      },
    });

    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      code: "AGENT_WALLET_COMMAND_FAILED",
      field: "agentWallet",
      nested: {
        safeId: "safe-id",
      },
    });
    expect(body).not.toHaveProperty("apiKey");
    expect(body).not.toHaveProperty("private_key");
    expect(body).not.toHaveProperty("accessToken");
    expect(body).not.toHaveProperty("authorization");
    expect(body.nested).not.toHaveProperty("seed_phrase");
    expect(response.body).not.toContain("api-key-secret");
    expect(response.body).not.toContain("private-key-secret");
    expect(response.body).not.toContain("access-token-secret");
    expect(response.body).not.toContain("auth-secret");
    expect(response.body).not.toContain("seed phrase secret");
  });

  it("redacts positional secret values after CLI flags in POST route error details", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      runSweepPipeline: async () => {
        throw new SweepDustError("Provider command failed", "AGENT_WALLET_COMMAND_FAILED", {
          field: "agentWallet",
          args: ["quote", "--api-key", "plain-provider-token", "--chain", "59144"],
        });
      },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "AGENT_WALLET_COMMAND_FAILED",
      field: "agentWallet",
      args: ["quote", "[redacted]", "[redacted]", "--chain", "59144"],
    });
    expect(response.body).not.toContain("plain-provider-token");
  });

  it("redacts wallet execution identifiers from POST route error details", async () => {
    const txHash = `0x${"a".repeat(64)}`;
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      runSweepPipeline: async () => {
        throw new SweepDustError("Agent Wallet recovery failed", "AGENT_WALLET_COMMAND_FAILED", {
          field: "agentWallet",
          quoteId: "quote-secret",
          pollingIds: ["poll-secret"],
          nested: {
            transactionHash: txHash,
            safeHint: "retry recovery",
          },
        });
      },
    });

    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      code: "AGENT_WALLET_COMMAND_FAILED",
      field: "agentWallet",
      nested: {
        safeHint: "retry recovery",
      },
    });
    expect(body).not.toHaveProperty("quoteId");
    expect(body).not.toHaveProperty("pollingIds");
    expect(body.nested).not.toHaveProperty("transactionHash");
    expect(response.body).not.toContain("quote-secret");
    expect(response.body).not.toContain("poll-secret");
    expect(response.body).not.toContain(txHash);
  });

  it("redacts credential-shaped POST route error messages", async () => {
    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.signature";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      runSweepPipeline: async () => {
        throw new Error(
          `provider failed with ${["s", "k", "_test_", "1234567890abcdef"].join("")} ${jwt} 0x${"b".repeat(64)}`,
        );
      },
    });

    expect(response.statusCode).toBe(500);
    const body = JSON.parse(response.body);
    expect(body).toEqual({
      ok: false,
      error: "Internal error with sensitive details redacted",
      code: "INTERNAL_ERROR",
    });
    expect(response.body).not.toContain("sk_test");
    expect(response.body).not.toContain("eyJhbGci");
    expect(response.body).not.toContain("bbbbbbbb");
  });

  it("redacts secret-like text from POST route error messages", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      runSweepPipeline: async () => {
        throw new SweepDustError(
          "Agent Wallet command failed: private key hunter2 apiKey api-secret",
          "AGENT_WALLET_COMMAND_FAILED",
          { field: "agentWallet" },
        );
      },
    });

    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      code: "AGENT_WALLET_COMMAND_FAILED",
      field: "agentWallet",
    });
    expect(response.body).not.toContain("hunter2");
    expect(response.body).not.toContain("api-secret");
    expect(response.body).not.toContain("private key");
  });

  it("redacts secret-like string values from otherwise safe error details", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      runSweepPipeline: async () => {
        throw new SweepDustError("Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
          field: "agentWallet",
          reason: "CLI returned mnemonic alpha beta gamma password hunter2",
          nested: {
            hint: "safe hint",
            rawReason: "private key nested-secret",
          },
        });
      },
    });

    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      code: "AGENT_WALLET_COMMAND_FAILED",
      field: "agentWallet",
      reason: "[redacted]",
      nested: {
        hint: "safe hint",
        rawReason: "[redacted]",
      },
    });
    expect(response.body).not.toContain("hunter2");
    expect(response.body).not.toContain("alpha beta gamma");
    expect(response.body).not.toContain("nested-secret");
  });

  it("redacts public key material from POST route error details while keeping fingerprints", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      runSweepPipeline: async () => {
        throw new SweepDustError("Token registry verification failed", "INVARIANT_FAILED", {
          publicKey: "-----BEGIN PUBLIC KEY-----\npublic-key-material\n-----END PUBLIC KEY-----",
          keyPem: "-----BEGIN PUBLIC KEY-----\nkey-pem-material\n-----END PUBLIC KEY-----",
          publicKeyFingerprint: "sha256:abc123",
        });
      },
    });

    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      code: "INVARIANT_FAILED",
      publicKeyFingerprint: "sha256:abc123",
    });
    expect(body).not.toHaveProperty("publicKey");
    expect(body).not.toHaveProperty("keyPem");
    expect(response.body).not.toContain("public-key-material");
    expect(response.body).not.toContain("key-pem-material");
  });

  it("attaches a signed preview intent to preview responses", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53",
        tokenCount: 0,
        signature: { verified: false },
      },
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      runSweepPipeline: async () => fakeSweepPipelineResult(),
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      previewIntent: {
        token: expect.any(String),
        settingsHash: expect.any(String),
        previewHash: expect.any(String),
        tokenRegistryHash: "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53",
        executionPlanHash: expect.any(String),
        expiresAtUnixSeconds: 1_900,
      },
    });
  });

  it("starts and polls a read-only Preview job with bounded progress", async () => {
    let complete!: (result: SweepPipelineResult) => void;
    let reportProgress!: (progress: SweepPreviewProgress) => void;
    const delayedResult = new Promise<SweepPipelineResult>((resolve) => {
      complete = resolve;
    });
    const start = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/preview-jobs",
      body: sweepBody(),
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      runSweepPipeline: async (_parsed, _registry, _jobStore, onPreviewProgress) => {
        reportProgress = onPreviewProgress!;
        return delayedResult;
      },
    });

    expect(start.statusCode).toBe(202);
    const previewJobId = JSON.parse(start.body).previewJob.id;
    expect(previewJobId).toEqual(expect.any(String));
    expect(start.body).not.toContain("quote-");
    expect(start.body).not.toMatch(/0x[0-9a-f]{40}/i);

    reportProgress({
      stage: "inventory",
      totalSourceChainCount: 3,
      completedSourceChainCount: 1,
      completedSourceChainIds: [59144],
      failedSourceChainIds: [42161],
      uncoveredSourceChainIds: [43114],
    });
    const pending = await handleHttpRequest({
      method: "GET",
      path: `/skills/sweep-dust/preview-jobs/${previewJobId}`,
      body: {},
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
    });
    expect(pending.statusCode).toBe(200);
    expect(JSON.parse(pending.body)).toMatchObject({
      previewJob: {
        id: previewJobId,
        status: "running",
        progress: {
          stage: "inventory",
          totalSourceChainCount: 3,
          completedSourceChainCount: 1,
          completedSourceChainIds: [59144],
          failedSourceChainIds: [42161],
          uncoveredSourceChainIds: [43114],
        },
      },
    });
    expect(pending.body).not.toContain("quote-");
    expect(pending.body).not.toMatch(/0x[0-9a-f]{40}/i);

    complete(fakeSweepPipelineResult());
    await new Promise<void>((resolve) => setImmediate(resolve));

    const completed = await handleHttpRequest({
      method: "GET",
      path: `/skills/sweep-dust/preview-jobs/${previewJobId}`,
      body: {},
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
    });
    expect(completed.statusCode).toBe(200);
    expect(JSON.parse(completed.body)).toMatchObject({
      previewJob: { id: previewJobId, status: "completed" },
      previewIntent: { token: expect.any(String) },
    });
    expect(completed.body).not.toContain("quote-secret");
    expect(completed.body).not.toContain('"quoteId"');

    const expired = await handleHttpRequest({
      method: "GET",
      path: `/skills/sweep-dust/preview-jobs/${previewJobId}`,
      body: {},
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_901,
    });
    expect(expired.statusCode).toBe(400);
    expect(JSON.parse(expired.body)).toMatchObject({
      code: "INVARIANT_FAILED",
      error: "Preview job was not found",
    });
  });

  it("shares the Preview concurrency limit across synchronous and background endpoints", async () => {
    let complete!: (result: SweepPipelineResult) => void;
    const delayedResult = new Promise<SweepPipelineResult>((resolve) => {
      complete = resolve;
    });
    const runSweepPipeline = vi.fn(async () => delayedResult);
    const baseContext = {
      method: "POST" as const,
      body: sweepBody(),
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      runSweepPipeline,
    };

    const first = handleHttpRequest({ ...baseContext, path: "/skills/sweep-dust/preview" });
    const second = handleHttpRequest({ ...baseContext, path: "/sweeps/preview" });
    expect(runSweepPipeline).toHaveBeenCalledTimes(2);

    const rejected = await handleHttpRequest({
      ...baseContext,
      path: "/skills/sweep-dust/preview-jobs",
    });
    expect(rejected.statusCode).toBe(429);
    expect(JSON.parse(rejected.body)).toMatchObject({
      code: "RATE_LIMITED",
      maxActivePreviewJobs: 2,
    });
    expect(runSweepPipeline).toHaveBeenCalledTimes(2);

    complete(fakeSweepPipelineResult());
    await Promise.all([first, second]);
  });

  it("isolates Preview jobs, concurrency slots, and intent bindings between server runtimes", async () => {
    let complete!: (result: SweepPipelineResult) => void;
    const delayedResult = new Promise<SweepPipelineResult>((resolve) => {
      complete = resolve;
    });
    const runtimeA = createHttpRuntimeState({});
    const runtimeB = createHttpRuntimeState({});
    const baseContext = {
      method: "POST" as const,
      path: "/skills/sweep-dust/preview-jobs",
      body: sweepBody(),
      tokenRegistry: [],
      nowUnixSeconds: 1_000,
      runSweepPipeline: async () => delayedResult,
    };

    const firstA = await handleHttpRequest({ ...baseContext, runtimeState: runtimeA });
    const secondA = await handleHttpRequest({ ...baseContext, runtimeState: runtimeA });
    const rejectedA = await handleHttpRequest({ ...baseContext, runtimeState: runtimeA });
    const firstB = await handleHttpRequest({ ...baseContext, runtimeState: runtimeB });

    expect(firstA.statusCode).toBe(202);
    expect(secondA.statusCode).toBe(202);
    expect(rejectedA.statusCode).toBe(429);
    expect(firstB.statusCode).toBe(202);
    expect(runtimeA.previewIntentServerInstanceId).not.toBe(runtimeB.previewIntentServerInstanceId);

    const firstAId = JSON.parse(firstA.body).previewJob.id;
    const foreignPoll = await handleHttpRequest({
      method: "GET",
      path: `/skills/sweep-dust/preview-jobs/${firstAId}`,
      body: {},
      tokenRegistry: [],
      nowUnixSeconds: 1_000,
      runtimeState: runtimeB,
    });
    expect(foreignPoll.statusCode).toBe(400);
    expect(JSON.parse(foreignPoll.body)).toMatchObject({ error: "Preview job was not found" });

    complete(fakeSweepPipelineResult());
    await new Promise<void>((resolve) => setImmediate(resolve));
  });

  it("aborts and drains synchronous Preview work before closing its runtime", async () => {
    const runtimeState = createHttpRuntimeState({});
    let receivedSignal: AbortSignal | undefined;
    const request = handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/preview",
      body: sweepBody(),
      tokenRegistry: [],
      nowUnixSeconds: 1_000,
      runtimeState,
      runSweepPipeline: async (_parsed, _registry, _jobStore, _progress, abortSignal) => {
        receivedSignal = abortSignal;
        return new Promise<SweepPipelineResult>((_resolve, reject) => {
          abortSignal?.addEventListener("abort", () => reject(new Error("runtime closed")), { once: true });
        });
      },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    await closeHttpRuntimeState(runtimeState);
    const response = await request;

    expect(receivedSignal?.aborted).toBe(true);
    expect(response.statusCode).toBe(500);
    expect(runtimeState.activeSynchronousPreviewOperations).toBe(0);
    expect(runtimeState.synchronousPreviewAbortControllers.size).toBe(0);
    expect(runtimeState.synchronousPreviewCompletions.size).toBe(0);
  });

  it("drains only background execute work owned by the closing runtime", async () => {
    const runtimeA = createHttpRuntimeState({});
    const runtimeB = createHttpRuntimeState({});
    let finishA!: () => void;
    const taskA = new Promise<void>((resolve) => {
      finishA = resolve;
    });
    const taskB = new Promise<void>(() => undefined);
    runtimeA.backgroundSweepJobCompletions.add(taskA);
    runtimeB.backgroundSweepJobCompletions.add(taskB);

    let closedA = false;
    const closingA = closeHttpRuntimeState(runtimeA).then(() => {
      closedA = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(closedA).toBe(false);

    runtimeA.backgroundSweepJobCompletions.delete(taskA);
    finishA();
    await closingA;

    expect(closedA).toBe(true);
    expect(runtimeB.backgroundSweepJobCompletions.has(taskB)).toBe(true);
  });

  it("returns a sanitized machine-readable failure for an async Preview job", async () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzZWNyZXQifQ.signature";
    const start = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/preview-jobs",
      body: sweepBody(),
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      runSweepPipeline: async () => {
        throw new SweepDustError(`Agent Wallet quote failed ${jwt}`, "AGENT_WALLET_COMMAND_FAILED", {
          stage: "quoting",
          quoteId: "private-quote-id",
        });
      },
    });
    const previewJobId = JSON.parse(start.body).previewJob.id;
    await new Promise<void>((resolve) => setImmediate(resolve));

    const failed = await handleHttpRequest({
      method: "GET",
      path: `/skills/sweep-dust/preview-jobs/${previewJobId}`,
      body: {},
      tokenRegistry: [],
      nowUnixSeconds: 1_000,
    });
    const body = JSON.parse(failed.body);
    expect(body).toMatchObject({
      previewJob: {
        id: previewJobId,
        status: "failed",
        progress: { stage: "complete" },
        failure: {
          ok: false,
          code: "AGENT_WALLET_COMMAND_FAILED",
          stage: "quoting",
        },
      },
    });
    expect(failed.body).not.toContain(jwt);
    expect(failed.body).not.toContain("private-quote-id");
  });

  it("fails and aborts a Preview job that exceeds its server-side deadline", async () => {
    let receivedSignal: AbortSignal | undefined;
    let fireDeadline!: () => void;
    const timerHandle = { test: "preview-deadline" } as unknown as ReturnType<typeof setTimeout>;
    const clearedTimers: Array<ReturnType<typeof setTimeout>> = [];
    let complete!: (result: SweepPipelineResult) => void;
    const delayedResult = new Promise<SweepPipelineResult>((resolve) => {
      complete = resolve;
    });
    const start = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/preview-jobs",
      body: sweepBody(),
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      previewJobTimeoutMs: 5,
      previewJobSetTimeout: (callback, delayMs) => {
        expect(delayMs).toBe(5);
        fireDeadline = callback;
        return timerHandle;
      },
      previewJobClearTimeout: (timer) => {
        clearedTimers.push(timer);
      },
      runSweepPipeline: async (_parsed, _registry, _jobStore, _progress, abortSignal) => {
        receivedSignal = abortSignal;
        return delayedResult;
      },
    });
    const previewJobId = JSON.parse(start.body).previewJob.id;
    fireDeadline();

    const failed = await handleHttpRequest({
      method: "GET",
      path: `/skills/sweep-dust/preview-jobs/${previewJobId}`,
      body: {},
      tokenRegistry: [],
      nowUnixSeconds: 1_000,
    });

    expect(receivedSignal?.aborted).toBe(true);
    expect(clearedTimers).toEqual([]);
    expect(JSON.parse(failed.body)).toMatchObject({
      previewJob: {
        id: previewJobId,
        status: "failed",
        progress: { stage: "complete" },
        failure: { reasonCode: "preview_job_timeout" },
      },
    });
    complete(fakeSweepPipelineResult());
    await new Promise<void>((resolve) => setImmediate(resolve));
  });

  it("aborts a synchronous Preview at its deadline and keeps its slot until the runner settles", async () => {
    let receivedSignal: AbortSignal | undefined;
    let complete!: (result: SweepPipelineResult) => void;
    const delayedResult = new Promise<SweepPipelineResult>((resolve) => {
      complete = resolve;
    });
    const runSweepPipeline: NonNullable<HttpRequestContext["runSweepPipeline"]> = vi.fn(async (...args) => {
      receivedSignal = args[4];
      return delayedResult;
    });
    const baseContext = {
      method: "POST" as const,
      body: sweepBody(),
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      previewJobTimeoutMs: 5,
      runSweepPipeline,
    };

    const timedOut = await handleHttpRequest({ ...baseContext, path: "/skills/sweep-dust/preview" });
    expect(timedOut.statusCode).toBe(400);
    expect(receivedSignal?.aborted).toBe(true);
    expect(JSON.parse(timedOut.body)).toMatchObject({ reasonCode: "preview_sync_timeout" });

    const second = await handleHttpRequest({ ...baseContext, path: "/skills/sweep-dust/preview-jobs" });
    expect(second.statusCode).toBe(202);
    const rejected = await handleHttpRequest({ ...baseContext, path: "/sweeps/preview" });
    expect(rejected.statusCode).toBe(429);
    expect(JSON.parse(rejected.body)).toMatchObject({ code: "RATE_LIMITED", maxActivePreviewJobs: 2 });

    complete(fakeSweepPipelineResult());
    await new Promise<void>((resolve) => setImmediate(resolve));
  });

  it("cancels a read-only Preview job and ignores a late result", async () => {
    let receivedSignal: AbortSignal | undefined;
    let complete!: (result: SweepPipelineResult) => void;
    const delayedResult = new Promise<SweepPipelineResult>((resolve) => {
      complete = resolve;
    });
    const start = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/preview-jobs",
      body: sweepBody(),
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      runSweepPipeline: async (_parsed, _registry, _jobStore, _progress, abortSignal) => {
        receivedSignal = abortSignal;
        return delayedResult;
      },
    });
    const previewJobId = JSON.parse(start.body).previewJob.id;

    const cancelled = await handleHttpRequest({
      method: "POST",
      path: `/skills/sweep-dust/preview-jobs/${previewJobId}/cancel`,
      body: {},
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
    });
    expect(cancelled.statusCode).toBe(200);
    expect(JSON.parse(cancelled.body)).toMatchObject({
      previewJob: { id: previewJobId, status: "cancelled" },
    });
    expect(receivedSignal?.aborted).toBe(true);

    complete(fakeSweepPipelineResult());
    await new Promise<void>((resolve) => setImmediate(resolve));

    const afterLateResult = await handleHttpRequest({
      method: "GET",
      path: `/skills/sweep-dust/preview-jobs/${previewJobId}`,
      body: {},
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
    });
    expect(JSON.parse(afterLateResult.body)).toMatchObject({
      previewJob: { id: previewJobId, status: "cancelled" },
    });
    expect(afterLateResult.body).not.toContain("previewIntent");
  });
  it("returns a Skill-friendly sweep dust preview summary and consent contract", async () => {
    const base = fakeSweepPipelineResult();
    const response = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/preview",
      body: {
        ...sweepBody(),
        sourceChainIds: [59144, 8453],
        destinationChainId: 10,
        destinationSymbol: "ETH",
        nativeGasReserveUsd: "0.75",
        slippagePercent: "0.4",
        maxTotalSweepUsd: "12",
        maxDustUsdPerToken: "4",
        riskMode: "include-unknown",
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53",
        tokenCount: 0,
        signature: { verified: false },
      },
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      runSweepPipeline: async () => ({
        ...base,
        inventoryStats: {
          agentWalletInventoryCount: 4,
          agentWalletErc20Count: 3,
          agentWalletNativeCount: 1,
        },
        preview: {
          ...base.preview,
          destination: { chainId: 10, symbol: "ETH" },
          policyScope: {
            ...base.preview.policyScope,
            sourceChainIds: [59144, 8453],
            destinationChainId: 10,
          },
          totals: {
            ...base.preview.totals,
            grossUsd: "3.25",
            estimatedFeesUsd: "0.40",
            expectedNetUsd: "2.85",
          },
          steps: [
            {
              admission: "AUTO_ELIGIBLE",
              type: "swap",
              chainId: 59144,
              sellSymbol: "DUST",
              sellAmountHuman: "1",
              estimatedUsdValue: "1.25",
              buySymbol: "ETH",
              expectedBuyAmountRaw: "10",
              minBuyAmountRaw: "9",
              estimatedFeesUsd: "0.01",
              requiresApproval: false,
              quoteId: "skill-preview-quote-secret",
              provider: "metamask-agent-wallet",
              raw: "raw skill-preview-quote-secret",
            },
          ],
          skipped: [
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000aa",
              symbol: "SCAM",
              code: "risk",
              reason: "GoPlus blacklist risk",
              diagnosticCode: "risk_not_executable",
              admission: "HARD_BLOCKED",
            },
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000bb",
              symbol: "RAW",
              code: "policy",
              reason: "Token raw balance is unavailable after read-only balance resolution",
              diagnosticCode: "balance_raw_unavailable",
              admission: "TECHNICALLY_UNAVAILABLE",
            },
          ],
        },
      }),
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      skill: {
        name: "sweep-dust",
        executionBoundary: "metamask-agent-wallet",
        executionMode: "quote-only",
        reviewedCliVersion: REVIEWED_AGENT_WALLET_CLI_VERSION,
        flow: ["inventory_scan", "preview", "bounded_consent", "chain_by_chain_execution"],
      },
      summary: {
        destinationChainId: 10,
        destinationSymbol: "ETH",
        sourceChainIds: [59144, 8453],
        totalDustUsd: "3.25",
        estimatedFeesUsd: "0.40",
        expectedNetUsd: "2.85",
        executableStepCount: 1,
        operationCount: 1,
        quotePlanReady: true,
        executionAuthorityVerified: false,
        submissionReady: false,
        executionReady: true,
        expectedResult: "A complete quoted plan is available for review, but no swaps can be submitted from this quote-only build.",
        recommendedAction: "Review this complete quoted plan. Submission is disabled in the current quote-only build until an independently verified Agent Wallet execution authority is installed.",
        blockedCount: 2,
        skippedCount: 2,
        skippedGroups: 2,
        fees: {
          estimatedTotalUsd: "0.40",
          maxAllowedPerOperationUsd: "3",
          sweepDustServiceFeeUsd: "0",
          metamaskServiceFeeUsd: null,
          networkAndBridgeFeesUsd: null,
        },
        topSkipReasons: [
          { diagnosticCode: "risk_not_executable", count: 1 },
          { diagnosticCode: "balance_raw_unavailable", count: 1 },
        ],
        maxSlippagePercent: "5",
        quoteStrategy: [],
      },
      advanced: {
        redacted: true,
        assetPreview: {
          selectedAssetCount: 1,
          blockedAssetCount: 2,
          redacted: true,
        },
        blockedReasonExplanations: expect.arrayContaining([
          expect.objectContaining({ group: "unsafeGoPlus", count: 1 }),
          expect.objectContaining({ group: "rawBalanceUnavailable", count: 1 }),
        ]),
      },
      inventoryParity: {
        agentWalletInventoryCount: 4,
        agentWalletErc20Count: 3,
        agentWalletNativeCount: 1,
        previewBalanceCount: expect.any(Number),
        previewExecutableStepCount: 1,
        previewBlockedCount: 2,
        blockedReasonGroups: {
          unsafeGoPlus: 1,
          rawBalanceUnavailable: 1,
        },
        blockedDiagnosticDetails: {
          rawBalanceUnavailable: {
            readOnlyRawBalanceUnavailable: 1,
          },
        },
        redacted: true,
      },
      consent: {
        action: "SWEEP_DUST",
        executionBoundary: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        sourceChainIds: [59144, 8453],
        destinationChainId: 10,
        destinationSymbol: "ETH",
        maxDustUsdPerToken: "4",
        maxSlippagePercent: "5",
        quoteStrategy: [],
        nativeGasReserveUsd: "0.75",
        adaptiveMode: "include-unknown",
        requiredConsent: "EXECUTE_REAL_SWAPS",
      },
      previewIntent: {
        token: expect.any(String),
        expiresAtUnixSeconds: 1_900,
        binding: "local-encrypted-preview-session",
      },
    });
    const previewIntentToken = body.previewIntent.token as string;
    expect(previewIntentToken).toMatch(/^preview_[A-Za-z0-9_-]{43}$/u);
    expect(previewIntentToken).not.toContain(".");
    expect(body.consent).toHaveProperty("maxTotalSweepUsd", "10000");
    expect(body.consent).not.toHaveProperty("previewHash");
    expect(body.consent).not.toHaveProperty("tokenRegistryHash");
    const skillSchema = apiContract.schemas.skillSweepDustDescriptor;
    expect(Object.keys(body.skill).every((field) => field in skillSchema.properties)).toBe(true);
    expect(skillSchema.required.every((field: string) => field in body.skill)).toBe(true);
    expect(Object.keys(skillSchema.properties).sort()).toEqual([
      "executionBoundary",
      "executionMode",
      "flow",
      "name",
      "reviewedCliVersion",
      "version",
    ]);
    expect(body.summary).not.toHaveProperty("assetPreview");
    expect(body.summary).not.toHaveProperty("blockedDiagnosticDetails");
    expect(body.summary).not.toHaveProperty("blockedReasonExplanations");
    expect(body.summary).not.toHaveProperty("previewHash");
    expect(body.summary).not.toHaveProperty("tokenRegistryHash");
    expect(body.summary).not.toHaveProperty("slippagePercent");
    const summarySchema = apiContract.schemas.skillSweepDustSummary;
    expect(Object.keys(body.summary).every((field) => field in summarySchema.properties)).toBe(true);
    expect(summarySchema.required.every((field: string) => field in body.summary)).toBe(true);
    expect(Object.keys(summarySchema.properties).sort()).toEqual([
      "blockedCount",
      "blockedReasonGroups",
      "caps",
      "destinationChainId",
      "destinationSymbol",
      "destinationToken",
      "estimatedFeesUsd",
      "executableStepCount",
      "executionAuthorityVerified",
      "executionGroupCount",
      "executionReady",
      "cleanupCostUsd",
      "expectedCleanupCostUsd",
      "expectedNetUsd",
      "expectedResult",
      "feeBreakdown",
      "fees",
      "maxSlippagePercent",
      "maxTotalOutflowUsd",
      "nativeGasReserveUsd",
      "operationCount",
      "quotePlanReady",
      "quoteStrategy",
      "recommendedAction",
      "scanCoverage",
      "serviceFeeStatus",
      "skippedByCategory",
      "skippedCount",
      "skippedGroups",
      "sourceAddressFingerprint",
      "sourceChainIds",
      "submissionReady",
      "sweepMode",
      "topSkipReasons",
      "totalDustUsd",
    ].sort());
    const assetPreview = body.advanced.assetPreview as Record<string, unknown>;
    const selectedAsset = (assetPreview.selectedAssets as Array<Record<string, unknown>>)[0]!;
    const blockedAsset = (assetPreview.blockedAssets as Array<Record<string, unknown>>)[0]!;
    const selectedAssetSchema = apiContract.schemas.skillSweepDustSelectedAssetPreview;
    const blockedAssetSchema = apiContract.schemas.skillSweepDustBlockedAssetPreview;
    expect(Object.keys(selectedAsset).every((field) => field in selectedAssetSchema.properties)).toBe(true);
    expect(selectedAssetSchema.required.every((field: string) => field in selectedAsset)).toBe(true);
    expect(Object.keys(selectedAssetSchema.properties).sort()).toEqual([
      "admission",
      "buySymbol",
      "destinationChainId",
      "estimatedFeeUsd",
      "estimatedUsdValue",
      "expectedReceiveAmountRaw",
      "gasPayment",
      "maxSlippagePercent",
      "minimumReceiveAmountRaw",
      "provider",
      "requiresApproval",
      "route",
      "routeRole",
      "routeSelection",
      "sellAmountHuman",
      "sellSymbol",
      "slippagePercent",
      "sourceChainId",
      "tokenFingerprint",
      "type",
    ].sort());
    expect(Object.keys(blockedAsset).every((field) => field in blockedAssetSchema.properties)).toBe(true);
    expect(blockedAssetSchema.required.every((field: string) => field in blockedAsset)).toBe(true);
    expect(Object.keys(blockedAssetSchema.properties).sort()).toEqual([
      "admission",
      "chainId",
      "group",
      "reason",
      "reasonCode",
    ].sort());
    expect(JSON.stringify({ summary: body.summary, assetPreview })).not.toMatch(
      /quoteId|pollingId|calldata|0x[0-9a-fA-F]{40}/u,
    );
    expect(body.consent).not.toHaveProperty("slippagePercent");
    expect(body.previewIntent).not.toHaveProperty("settingsHash");
    expect(body.previewIntent).not.toHaveProperty("previewHash");
    expect(body.previewIntent).not.toHaveProperty("tokenRegistryHash");
    expect(body.previewIntent).not.toHaveProperty("serverInstanceId");
    expect(response.body).not.toMatch(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{43}/u);
    expect(response.body).not.toContain("settingsHash");
    expect(response.body).not.toContain("serverInstanceId");
    expect(body).not.toHaveProperty("plan");
    expect(response.body).not.toContain("skill-preview-quote-secret");
    expect(response.body).not.toContain("raw skill-preview");
  });
  it("returns public preview responses without wallet quote identifiers or the internal plan", async () => {
    const base = fakeSweepPipelineResult();
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/preview",
      body: sweepBody(),
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      runSweepPipeline: async () => ({
        ...base,
        inventoryStats: {
          agentWalletInventoryCount: 5,
          agentWalletErc20Count: 4,
          agentWalletNativeCount: 1,
        },
        preview: {
          ...base.preview,
          steps: [
            {
              admission: "AUTO_ELIGIBLE",
              type: "swap",
              chainId: 59144,
              sellSymbol: "DUST",
              sellAmountHuman: "1",
              estimatedUsdValue: "1",
              buySymbol: "ETH",
              expectedBuyAmountRaw: "10",
              minBuyAmountRaw: "9",
              estimatedFeesUsd: "0.01",
              requiresApproval: false,
              quoteId: "preview-quote-secret",
              provider: "metamask-agent-wallet",
              raw: "raw preview-quote-secret",
            },
          ],
          skipped: [
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000aa",
              symbol: "SCAM",
              code: "risk",
              reason: "GoPlus blacklist risk",
              diagnosticCode: "risk_not_executable",
              admission: "HARD_BLOCKED",
            },
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000bb",
              symbol: "RAW",
              code: "policy",
              reason: "Token raw balance is unavailable after read-only balance resolution",
              diagnosticCode: "balance_raw_unavailable",
              admission: "TECHNICALLY_UNAVAILABLE",
            },
          ],
        },
        plan: {
          ...base.plan,
          steps: [
            {
              quote: {
                agentWalletQuoteId: "preview-quote-secret",
                raw: "raw preview-quote-secret",
              },
            } as never,
          ],
        },
      }),
    });

    const body = JSON.parse(response.body);
    expect(response.statusCode).toBe(200);
    expect(body).not.toHaveProperty("plan");
    expect(body).not.toHaveProperty("inventoryStats");
    expect(body.inventoryParity).toMatchObject({
      agentWalletInventoryCount: 5,
      agentWalletErc20Count: 4,
      agentWalletNativeCount: 1,
      previewBlockedCount: 2,
      inventoryCoverageDelta: expect.any(Number),
      blockedReasonGroups: {
        unsafeGoPlus: 1,
        rawBalanceUnavailable: 1,
      },
      redacted: true,
    });
    expect(JSON.stringify(body.inventoryParity)).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(JSON.stringify(body.inventoryParity)).not.toContain("SCAM");
    expect(body.settings).toMatchObject({
      maxGasAndFeesUsd: "3",
      nativeGasReserveUsd: "0.50",
      nativeMinBridgeUsd: "0",
      destinationNativeTargetUsd: "0",
      nativeSweepPercent: "100",
    });
    expect(body.preview.steps[0]).not.toHaveProperty("quoteId");
    expect(body.preview.steps[0]).not.toHaveProperty("raw");
    expect(body.previewIntent).toMatchObject({
      token: expect.any(String),
      previewHash: expect.any(String),
    });
    expect(response.body).not.toContain("preview-quote-secret");
    expect(response.body).not.toContain("0xee6168555e90c11d3db3033cfe31b8ed76b88354");
    expect(response.body).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(response.body).not.toContain("0x00000000000000000000000000000000000000bb");
  });


  it("returns frontend JavaScript that renders redacted inventory parity in preview", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/assets/app.js",
      body: undefined,
      tokenRegistry: [],
      apiToken: "ui-token",
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Inventory coverage");
    expect(response.body).toContain("Assets from Agent Wallet");
    expect(response.body).toContain("Unsafe token risk");
    expect(response.body).toContain("Liquidity evidence missing");
    expect(response.body).toContain("Exact amount unavailable");
    expect(response.body).toContain("Exact amount not verified");
    expect(response.body).toContain("Token unit data unavailable");
    expect(response.body).toContain("Exact amount check unavailable");
    expect(response.body).toContain("Token metadata check unavailable");
    expect(response.body).toContain("Displayed amount rounds to zero");
    expect(response.body).toContain("the exact spendable amount could not be verified");
    expect(response.body).not.toContain("balanceOf unavailable");
    expect(response.body).not.toContain("raw units");
    expect(response.body).toContain("Agent Wallet quote failed");
    expect(response.body).toContain("Grouped by source network");
    expect(response.body).toContain("token swaps are queued on this network");
    expect(response.body).toContain('<summary>Technical details</summary>${renderInventoryParity(inventoryParity)}');
    expect(response.body).not.toContain("future Agent Wallet batch support");
    expect(response.body).not.toContain("execute sequentially today");
  });

  it("uses the request env consistently for Agent Wallet execution readiness", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/agent-wallet/status",
      body: undefined,
      tokenRegistry: [],
      env: {
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        MM_PASSWORD: "local-byok-password",
      },
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: byok\ntradingMode: manual\nmnemonicEncrypted: true\n",
      },
    });

    expect(JSON.parse(response.body)).toMatchObject({
      executionBoundary: "existing-wallet-local-bounded",
      executionReady: false,
      blockers: [agentWalletExecutionAuthorityBlocker],
    });
  });
  it("returns the configured token registry for GET /registry", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/registry",
      body: undefined,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated Linea token"],
          executableByDefault: true,
        },
        {
          chainId: 42161,
          token: "0x0000000000000000000000000000000000000002",
          symbol: "SPAM",
          decimals: 18,
          riskLevel: "spam",
          riskReasons: ["Curated blocked token"],
          executableByDefault: false,
        },
      ],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53",
        tokenCount: 2,
        signature: { verified: false },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      metadata: {
        source: "configured-file",
        sha256: "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53",
        tokenCount: 2,
        signature: { verified: false },
      },
      riskSummary: {
        safe: 1,
        unknown: 0,
        suspicious: 0,
        spam: 1,
        unsellable: 0,
        executableByDefault: 1,
        blockedByDefault: 1,
      },
      tokens: [
        {
          chainId: 59144,
          tokenFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          riskReasonCount: 1,
          executableByDefault: true,
        },
        {
          chainId: 42161,
          tokenFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
          symbol: "SPAM",
          decimals: 18,
          riskLevel: "spam",
          riskReasonCount: 1,
          executableByDefault: false,
        },
      ],
    });
    expect(response.body).not.toContain("0x1789e0043623282d5dcc7f213d703c6d8bafbb04");
    expect(response.body).not.toContain("0x0000000000000000000000000000000000000002");
    expect(response.body).not.toContain("config/token-registry.json");
    expect(response.body).not.toContain("Curated Linea token");
  });

  it("returns sanitized audit events without exposing wallet execution identifiers or raw output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-http-audit-"));
    const statePath = join(dir, "state.json");
    writeLocalStateAtomic(statePath, {
      version: 1,
      jobs: [],
      audit: [
        {
          id: "sweep-1-1",
          timestampUnixSeconds: 1_000,
          sweepId: "sweep-1",
          type: "awaiting_mfa",
          userVisibleMessage: "MetaMask Guard Mode approval is pending.",
          metadata: {
            quoteId: "quote-secret-id",
            pollingId: "55d53678-6899-422f-9993-8a201b775fc3",
            transactionHash: "0x" + "a".repeat(64),
            walletAddress: "0x1111111111111111111111111111111111111111",
            tokenAddress: "0x2222222222222222222222222222222222222222",
            stdout: "raw output with seed phrase",
            error: "agent_wallet_execution_failed",
          },
        },
      ],
    });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/sweeps/sweep-1/audit",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
      env: {
        SWEEP_DUST_STATE_PATH: statePath,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      sweepId: "sweep-1",
      audit: [
        {
          id: "sweep-1-1",
          timestampUnixSeconds: 1_000,
          sweepId: "sweep-1",
          type: "awaiting_mfa",
          userVisibleMessage: "MetaMask Guard Mode approval is pending.",
          metadata: {
            quoteId: "[redacted]",
            pollingId: "[redacted]",
            transactionHash: "[redacted]",
            walletAddress: "[redacted]",
            tokenAddress: "[redacted]",
            stdout: "[redacted]",
            error: "agent_wallet_execution_failed",
          },
        },
      ],
    });
    expect(response.body).not.toContain("quote-secret-id");
    expect(response.body).not.toContain("55d53678");
    expect(response.body).not.toContain("seed phrase");
    expect(response.body).not.toContain("aaaaaaaaaaaaaaaa");
    expect(response.body).not.toContain("1111111111111111111111111111111111111111");
    expect(response.body).not.toContain("2222222222222222222222222222222222222222");
  });

  it("preserves safe native gas readiness audit metadata while redacting unsafe fields", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-http-audit-readiness-"));
    const statePath = join(dir, "state.json");
    writeLocalStateAtomic(statePath, {
      version: 1,
      jobs: [],
      audit: [
        {
          id: "sweep-1-1",
          timestampUnixSeconds: 1_000,
          sweepId: "sweep-1",
          type: "executing",
          userVisibleMessage: "Waiting for native gas top-up on the target chain",
          metadata: {
            sourceChainId: 59144,
            targetChainId: 42161,
            attempt: 2,
            maxAttempts: 30,
            delayMs: 10_000,
            requiredUsdValue: "0.50",
            currentUsdValue: "0.45",
            quoteId: "quote-secret-id",
            pollingId: "55d53678-6899-422f-9993-8a201b775fc3",
            transactionHash: "0x" + "a".repeat(64),
            raw: "raw output with mnemonic",
          },
        },
      ],
    });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/sweeps/sweep-1/audit",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
      env: {
        SWEEP_DUST_STATE_PATH: statePath,
      },
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.audit[0].metadata).toMatchObject({
      sourceChainId: 59144,
      targetChainId: 42161,
      attempt: 2,
      maxAttempts: 30,
      delayMs: 10_000,
      requiredUsdValue: "0.50",
      currentUsdValue: "0.45",
      quoteId: "[redacted]",
      pollingId: "[redacted]",
      transactionHash: "[redacted]",
      raw: "[redacted]",
    });
    expect(response.body).not.toContain("quote-secret-id");
    expect(response.body).not.toContain("55d53678");
    expect(response.body).not.toContain("mnemonic");
    expect(response.body).not.toContain("aaaaaaaaaaaaaaaa");
  });

  it("drops unexpected top-level audit event fields before returning public audit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-http-audit-top-level-"));
    const statePath = join(dir, "state.json");
    writeLocalStateAtomic(statePath, {
      version: 1,
      jobs: [],
      audit: [
        {
          id: "sweep-1-1",
          timestampUnixSeconds: 1_000,
          sweepId: "sweep-1",
          type: "failed",
          userVisibleMessage: "Provider failed.",
          metadata: {},
          walletAddress: "0x1111111111111111111111111111111111111111",
        } as never,
      ],
    });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/sweeps/sweep-1/audit",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
      env: {
        SWEEP_DUST_STATE_PATH: statePath,
      },
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.audit[0]).toEqual({
      id: "sweep-1-1",
      timestampUnixSeconds: 1_000,
      sweepId: "sweep-1",
      type: "failed",
      userVisibleMessage: "Provider failed.",
      metadata: {},
    });
    expect(response.body).not.toContain("0x1111111111111111111111111111111111111111");
  });

  it("redacts unsafe audit user-visible messages", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-http-audit-message-"));
    const statePath = join(dir, "state.json");
    writeLocalStateAtomic(statePath, {
      version: 1,
      jobs: [],
      audit: [
        {
          id: "sweep-1-1",
          timestampUnixSeconds: 1_000,
          sweepId: "sweep-1",
          type: "executing",
          userVisibleMessage: "Executing swap quote quote-secret-id",
          metadata: {},
        },
        {
          id: "sweep-1-2",
          timestampUnixSeconds: 1_001,
          sweepId: "sweep-1",
          type: "awaiting_mfa",
          userVisibleMessage: "Awaiting MFA approval: Approve 1 LINEA for swap on Linea",
          metadata: {},
        },
        {
          id: "sweep-1-3",
          timestampUnixSeconds: 1_002,
          sweepId: "sweep-1",
          type: "failed",
          userVisibleMessage: "Wallet 0x3333333333333333333333333333333333333333 was rejected",
          metadata: {},
        },
      ],
    });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/sweeps/sweep-1/audit",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
      env: {
        SWEEP_DUST_STATE_PATH: statePath,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      audit: [
        {
          userVisibleMessage: "[redacted]",
        },
        {
          userVisibleMessage: "Awaiting MFA approval: Approve 1 LINEA for swap on Linea",
        },
        {
          userVisibleMessage: "[redacted]",
        },
      ],
    });
    expect(response.body).not.toContain("quote-secret-id");
    expect(response.body).not.toContain("3333333333333333333333333333333333333333");
  });

  it("redacts nested audit metadata that contains key material or credential-shaped values", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-http-audit-"));
    const statePath = join(dir, "state.json");
    writeLocalStateAtomic(statePath, {
      version: 1,
      jobs: [],
      audit: [
        {
          id: "sweep-1-1",
          timestampUnixSeconds: 1_000,
          sweepId: "sweep-1",
          type: "failed",
          userVisibleMessage: "Provider failed.",
          metadata: {
            diagnostics: {
              agentWalletQuoteIds: ["quote-secret-id"],
              publicKeyPem: "-----BEGIN PUBLIC KEY-----\npublic-key-material\n-----END PUBLIC KEY-----",
              privateKeyPath: "C:\\secure\\registry-ed25519-private.pem",
              args: ["quote", "--api-key", "plain-provider-token"],
              headers: {
                authorization: "Bearer bearer-token-secret",
              },
              safeCount: 2,
            },
          },
        },
      ],
    });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/sweeps/sweep-1/audit",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
      env: {
        SWEEP_DUST_STATE_PATH: statePath,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      audit: [
        {
          metadata: {
            diagnostics: {
              agentWalletQuoteIds: ["[redacted]"],
              publicKeyPem: "[redacted]",
              privateKeyPath: "[redacted]",
              args: ["quote", "[redacted]", "[redacted]"],
              headers: {
                authorization: "[redacted]",
              },
              safeCount: 2,
            },
          },
        },
      ],
    });
    expect(response.body).not.toContain("public-key-material");
    expect(response.body).not.toContain("quote-secret-id");
    expect(response.body).not.toContain("registry-ed25519-private");
    expect(response.body).not.toContain("plain-provider-token");
    expect(response.body).not.toContain("bearer-token-secret");
  });

  it("bounds public audit metadata strings, arrays, objects, and nesting depth", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-http-audit-bounds-"));
    const statePath = join(dir, "state.json");
    writeLocalStateAtomic(statePath, {
      version: 1,
      jobs: [],
      audit: [
        {
          id: "sweep-1-1",
          timestampUnixSeconds: 1_000,
          sweepId: "sweep-1",
          type: "failed",
          userVisibleMessage: "Provider failed.",
          metadata: {
            longNote: "x".repeat(700),
            manyItems: Array.from({ length: 25 }, (_, index) => `item-${index}`),
            deep: { a: { b: { c: { d: { e: "too-deep" } } } } },
            ...Object.fromEntries(Array.from({ length: 55 }, (_, index) => [`field${index}`, index])),
          },
        },
      ],
    });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/sweeps/sweep-1/audit",
      body: undefined,
      tokenRegistry: [],
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
      env: {
        SWEEP_DUST_STATE_PATH: statePath,
      },
    });

    expect(response.statusCode).toBe(200);
    const metadata = JSON.parse(response.body).audit[0].metadata;
    expect(metadata.longNote).toBe(`${"x".repeat(512)}...[truncated]`);
    expect(metadata.manyItems).toHaveLength(21);
    expect(metadata.manyItems.at(-1)).toBe("[truncated]");
    expect(metadata.deep.a.b.c.d).toBe("[truncated]");
    expect(metadata._truncated).toBe("50 of 58 metadata fields shown");
    expect(response.body.length).toBeLessThan(4_000);
  });

  it("returns tracked jobs and individual job status", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      assetOutcomes: [
        {
          status: "completed",
          chainId: 59144,
          symbol: "DUST",
          stepType: "swap",
          targetChainId: 59144,
          targetSymbol: "ETH",
          estimatedUsdValue: "1",
          estimatedFeesUsd: "0.01",
        },
        {
          status: "skipped",
          chainId: 59144,
          symbol: "SCAM",
          reasonCode: "risk_not_executable",
          reason: "raw provider request quoteId quote-secret private key hunter2",
        },
      ],
    });

    const listResponse = await handleHttpRequest({
      method: "GET",
      path: "/jobs",
      body: undefined,
      tokenRegistry: [],
      jobStore,
    });
    const getResponse = await handleHttpRequest({
      method: "GET",
      path: "/jobs/sweep-1",
      body: undefined,
      tokenRegistry: [],
      jobStore,
    });

    expect(JSON.parse(listResponse.body).jobs).toEqual([
      expect.objectContaining({
        sweepId: "sweep-1",
        transactionHashCount: 1,
        hasTransactionHashes: true,
        outcomeSummary: expect.objectContaining({
          completedAssetCount: 1,
          skippedAssetCount: 1,
          receivedAssets: [
            expect.objectContaining({ chainId: 59144, symbol: "ETH", completedOperationCount: 1 }),
          ],
          estimatedFeeUsdByChain: [{ chainId: 59144, estimatedFeesUsd: "0.01" }],
          outcomeCountsByChain: [
            expect.objectContaining({
              chainId: 59144,
              completedAssetCount: 1,
              skippedAssetCount: 1,
            }),
          ],
        }),
      }),
    ]);
    const jobBody = JSON.parse(getResponse.body).job;
    expect(jobBody).toMatchObject({
      sweepId: "sweep-1",
      status: "queued",
      transactionHashCount: 1,
      hasTransactionHashes: true,
      outcomeSummary: expect.objectContaining({
        assetOutcomeCount: 2,
        skippedAssets: [
          expect.objectContaining({ chainId: 59144, symbol: "SCAM", reasonCode: "risk_not_executable" }),
        ],
      }),
    });
    expect(jobBody).not.toHaveProperty("userAccount");
    expect(jobBody).not.toHaveProperty("sourceChainIds");
    expect(jobBody).not.toHaveProperty("destinationChainId");
    expect(jobBody).not.toHaveProperty("destinationSymbol");
    expect(jobBody).not.toHaveProperty("compareProviders");
    expect(jobBody).not.toHaveProperty("tokenRegistryHash");
    expect(jobBody).not.toHaveProperty("quoteIds");
    expect(jobBody).not.toHaveProperty("pollingIds");
    expect(jobBody).not.toHaveProperty("transactionHashes");
    expect(JSON.stringify(jobBody)).not.toContain("0xaaaaaaaa");
    expect(JSON.stringify(jobBody)).not.toContain("quote-secret");
    expect(JSON.stringify(jobBody)).not.toContain("hunter2");
    expect(JSON.stringify(jobBody)).not.toContain("raw provider request");
  });

  it("keeps public job outcome non-terminal when a submitted asset has hash evidence", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "pending-sweep",
      mode: "execute",
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      sourceChainIds: [42161],
    });
    jobStore.update("pending-sweep", {
      status: "running",
      transactionHashes: ["0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
      quoteIds: ["quote-secret"],
      pollingIds: ["poll-secret"],
      assetOutcomes: [
        {
          status: "submitted",
          chainId: 42161,
          symbol: "DUST",
          stepType: "swap",
          targetChainId: 42161,
          targetSymbol: "ETH",
          estimatedUsdValue: "1",
          estimatedFeesUsd: "0.02",
          reasonCode: "broadcasted",
          reason: "raw provider stdout quoteId quote-secret pollingId poll-secret calldata 0xdeadbeef",
        },
      ],
      chainExecutionTotalCount: 1,
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 1,
    });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/jobs/pending-sweep",
      body: undefined,
      tokenRegistry: [],
      jobStore,
    });

    const jobBody = JSON.parse(response.body).job;
    expect(response.statusCode).toBe(200);
    expect(jobBody).toMatchObject({
      status: "running",
      completionEvidence: "transaction_hash_observed",
      independentFinalityVerified: false,
      transactionHashCount: 1,
      quoteIdCount: 1,
      pollingIdCount: 1,
      chainExecutionCompletedCount: 0,
      chainExecutionRemainingCount: 1,
      outcomeSummary: expect.objectContaining({
        completedAssetCount: 0,
        submittedAssetCount: 1,
        receivedAssets: [],
        submittedAssets: [
          expect.objectContaining({
            chainId: 42161,
            symbol: "DUST",
            reasonCode: "broadcasted",
            reason: "MetaMask Agent Wallet submitted this operation, but it is not completed yet.",
          }),
        ],
        outcomeCountsByChain: [
          expect.objectContaining({
            chainId: 42161,
            completedAssetCount: 0,
            submittedAssetCount: 1,
          }),
        ],
      }),
    });
    const serialized = JSON.stringify(jobBody);
    expect(serialized).not.toContain("0xbbbbbb");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("poll-secret");
    expect(serialized).not.toContain("calldata");
    expect(serialized).not.toContain("0xdeadbeef");
  });

  it.each(publicExecutionFailureCategories)("keeps safe public job failure category %s without raw errors", async (category) => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "failed-sweep",
      mode: "execute",
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("failed-sweep", {
      status: "failed",
      errors: [
        category,
        "stderr quoteId quote-secret pollingId poll-secret calldata 0xdeadbeef private key hunter2",
      ],
    });

    const listResponse = await handleHttpRequest({
      method: "GET",
      path: "/jobs",
      body: undefined,
      tokenRegistry: [],
      jobStore,
    });
    const getResponse = await handleHttpRequest({
      method: "GET",
      path: "/jobs/failed-sweep",
      body: undefined,
      tokenRegistry: [],
      jobStore,
    });

    const listBody = JSON.parse(listResponse.body).jobs[0];
    const jobBody = JSON.parse(getResponse.body).job;
    const serialized = `${listResponse.body}\n${getResponse.body}`;

    expect(listBody).toMatchObject({
      status: "failed",
      errorCount: 2,
      executionFailureCategory: category,
    });
    expect(jobBody).toMatchObject({
      status: "failed",
      errorCount: 2,
      executionFailureCategory: category,
    });
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("poll-secret");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("stderr");
    expect(jobBody).not.toHaveProperty("errors");
  });

  it("returns the active job for GET /jobs/active", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "active-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("active-sweep", { status: "awaiting_mfa" });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/jobs/active",
      body: undefined,
      tokenRegistry: [],
      jobStore,
    });

    expect(response.statusCode).toBe(200);
    const activeBody = JSON.parse(response.body);
    expect(activeBody).toMatchObject({
      job: {
        sweepId: "active-sweep",
        status: "awaiting_mfa",
      },
      diagnostics: {
        isActive: true,
        taskActiveHere: false,
        needsAttention: true,
        recoveryAction: "approve_mfa",
      },
    });
    expect(activeBody.job).not.toHaveProperty("quoteIds");
    expect(activeBody.job).not.toHaveProperty("pollingIds");
    expect(activeBody.job).not.toHaveProperty("transactionHashes");
    expect(activeBody.diagnostics).not.toHaveProperty("quoteIds");
    expect(activeBody.diagnostics).not.toHaveProperty("pollingIds");
    expect(activeBody.diagnostics).not.toHaveProperty("errors");
  });

  it("returns null active job when no job is active", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "completed-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("completed-sweep", { status: "completed" });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/jobs/active",
      body: undefined,
      tokenRegistry: [],
      jobStore,
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ job: null, diagnostics: null });
  });

  it("immediately reports a persisted job without a worker after backend restart", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "stale-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("stale-sweep", { status: "running" });

    const response = await handleHttpRequest({
      method: "GET",
      path: "/jobs/stale-sweep/diagnostics",
      body: undefined,
      tokenRegistry: [],
      jobStore,
      nowUnixSeconds: 101,
    });

    expect(response.statusCode).toBe(200);
    const diagnosticsBody = JSON.parse(response.body);
    expect(diagnosticsBody).toMatchObject({
      job: {
        sweepId: "stale-sweep",
        status: "running",
      },
      diagnostics: {
        taskActiveHere: false,
        secondsSinceUpdate: 1,
        needsAttention: true,
        recoveryAction: "inspect_audit",
        recoveryHint: expect.stringContaining("status-only recovery"),
      },
    });
    expect(diagnosticsBody.job).not.toHaveProperty("quoteIds");
    expect(diagnosticsBody.job).not.toHaveProperty("pollingIds");
    expect(diagnosticsBody.job).not.toHaveProperty("transactionHashes");
    expect(diagnosticsBody.diagnostics).not.toHaveProperty("quoteIds");
    expect(diagnosticsBody.diagnostics).not.toHaveProperty("pollingIds");
    expect(diagnosticsBody.diagnostics).not.toHaveProperty("errors");
  });

  it("submits recovery for a job with persisted polling ids", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "recoverable-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("recoverable-sweep", {
      status: "awaiting_mfa",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });
    const recoveries: SweepJobRecoveryInput[] = [];

    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs/recoverable-sweep/recover",
      body: {},
      tokenRegistry: [],
      jobStore,
      recoverSweepJob: (input) => {
        recoveries.push(input);
        const job = jobStore.get(input.sweepId);
        if (!job) {
          throw new Error("expected recovery job to exist");
        }
        return {
          job,
          diagnostics: {
            sweepId: input.sweepId,
            status: "awaiting_mfa",
            isActive: true,
            isTerminal: false,
            ageSeconds: 0,
            secondsSinceUpdate: 0,
            needsAttention: true,
            recoveryAction: "approve_mfa",
            recoveryHint: "Approve the pending MetaMask Guard Mode request.",
            beforeSubmitCheckpointCount: 0,
            submittedCheckpointCount: 0,
            legacyCheckpointCount: 0,
            hasAmbiguousSubmissionCheckpoint: false,
            quoteIds: ["quote-1"],
            pollingIds: ["poll-1"],
            errors: [],
          },
          scheduled: true,
        };
      },
    });

    expect(response.statusCode).toBe(202);
    const recoveryBody = JSON.parse(response.body);
    expect(recoveryBody).toMatchObject({
      scheduled: true,
      job: {
        sweepId: "recoverable-sweep",
        status: "awaiting_mfa",
      },
      diagnostics: {
        recoveryAction: "approve_mfa",
      },
    });
    expect(recoveryBody.job).not.toHaveProperty("quoteIds");
    expect(recoveryBody.job).not.toHaveProperty("pollingIds");
    expect(recoveryBody.diagnostics).not.toHaveProperty("quoteIds");
    expect(recoveryBody.diagnostics).not.toHaveProperty("pollingIds");
    expect(recoveries).toHaveLength(1);
  });

  it("does not schedule recovery for terminal jobs", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "completed-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("completed-sweep", { status: "completed" });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs/completed-sweep/recover",
      body: {},
      tokenRegistry: [],
      jobStore,
      recoverSweepJob: () => {
        throw new Error("terminal recovery should be handled without scheduling");
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      scheduled: false,
      job: {
        sweepId: "completed-sweep",
        status: "completed",
      },
      diagnostics: {
        recoveryAction: "none",
      },
    });
  });

  it("does not schedule recovery for terminal native gas top-up readiness failures", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "top-up-wait-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [42161],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("top-up-wait-sweep", {
      status: "failed",
      errors: ["native_gas_top_up_not_ready"],
    });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs/top-up-wait-sweep/recover",
      body: {},
      tokenRegistry: [],
      jobStore,
      recoverSweepJob: () => {
        throw new Error("native gas readiness failures are not MFA recovery jobs");
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      scheduled: false,
      job: {
        sweepId: "top-up-wait-sweep",
        status: "failed",
        errorCount: 1,
      },
      diagnostics: {
        isTerminal: true,
        needsAttention: true,
        recoveryAction: "inspect_audit",
        recoveryHint: expect.stringContaining("wait for the bridged native gas to arrive"),
        errorCount: 1,
      },
    });
  });

  it("rejects recovery when an active job has no persisted polling ids", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "unsafe-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("unsafe-sweep", { status: "running" });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs/unsafe-sweep/recover",
      body: {},
      tokenRegistry: [],
      jobStore,
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "RECOVERY_NOT_POSSIBLE",
      diagnostics: {
        sweepId: "unsafe-sweep",
        recoveryAction: "inspect_audit",
      },
    });
  });

  it("cancels a stale queued job with no persisted polling ids", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "stale-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs/stale-sweep/cancel-stale",
      body: { reason: "operator_unblocked_stale_job" },
      tokenRegistry: [],
      jobStore,
      nowUnixSeconds: 521,
    });

    expect(response.statusCode).toBe(200);
    const cancelBody = JSON.parse(response.body);
    expect(cancelBody).toMatchObject({
      cancelled: true,
      job: {
        sweepId: "stale-sweep",
        status: "cancelled",
      },
      diagnostics: {
        isTerminal: true,
        recoveryAction: "none",
      },
    });
    expect(cancelBody.job).not.toHaveProperty("quoteIds");
    expect(cancelBody.job).not.toHaveProperty("pollingIds");
    expect(cancelBody.diagnostics).not.toHaveProperty("quoteIds");
    expect(cancelBody.diagnostics).not.toHaveProperty("pollingIds");
  });

  it("cancels a stale running job with no submission evidence", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "stale-running-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("stale-running-sweep", { status: "running" });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs/stale-running-sweep/cancel-stale",
      body: {},
      tokenRegistry: [],
      jobStore,
      nowUnixSeconds: 521,
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      cancelled: true,
      job: { status: "cancelled" },
    });
  });

  it("rejects stale cancellation reasons longer than the public contract maximum", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "stale-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("stale-sweep", { status: "running" });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs/stale-sweep/cancel-stale",
      body: { reason: "x".repeat(257) },
      tokenRegistry: [],
      jobStore,
      apiToken: "server-token",
      headers: {
        "x-sweep-dust-token": "server-token",
      },
      nowUnixSeconds: 1_401,
      env: sqliteExecutionEnv,
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "INVARIANT_FAILED",
      field: "reason",
    });
    expect(jobStore.get("stale-sweep")).toMatchObject({ status: "running" });
  });

  it("rejects stale cancellation when the active job has polling ids", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "recoverable-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("recoverable-sweep", {
      status: "awaiting_mfa",
      pollingIds: ["poll-1"],
    });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs/recoverable-sweep/cancel-stale",
      body: {},
      tokenRegistry: [],
      jobStore,
      nowUnixSeconds: 521,
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "STALE_JOB_CANCEL_NOT_ALLOWED",
    });
  });

  it("returns 404 for unknown jobs", async () => {
    const response = await handleHttpRequest({
      method: "GET",
      path: "/jobs/missing",
      body: undefined,
      tokenRegistry: [],
      jobStore: new InMemorySweepJobStore(() => 100),
    });

    expect(response.statusCode).toBe(404);
  });

  it("blocks execution when the server no longer retains the reviewed preview", async () => {
    const registryHash = "d".repeat(64);
    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        idempotencyKey: "missing-retained-preview",
        previewIntentToken: createPreviewToken("f".repeat(64), registryHash),
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore: new InMemorySweepJobStore(() => 100),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      check: "retainedPreview",
    });
  });
  it("binds execution jobs to the server-retained reviewed preview", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const registryHash = "d".repeat(64);
    const previewResult = fakeSweepPipelineResult();
    const preview = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/preview",
      body: sweepBody(),
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: false },
      },
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      runSweepPipeline: async () => previewResult,
    });
    const previewIntentToken = JSON.parse(preview.body).previewIntent.token as string;

    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        waitForMfa: true,
        idempotencyKey: "retained-preview-job",
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: (input) => {
        submitted.push(input);
        return jobStore.create({
          sweepId: input.sweepId,
          mode: "execute",
          userAccount: "pending",
          sourceChainIds: input.settings.sourceChainIds,
          ...singleDestinationJobFields(input.settings),
        });
      },
    });

    expect(response.statusCode, response.body).toBe(202);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.reviewedPlan).toBe(previewResult.plan);
    expect(submitted[0]?.reviewedPreview).toBe(previewResult.preview);
    expect(submitted[0]?.settings.maxTotalSweepUsd).toBe("10000");
    expect(response.body).not.toContain("reviewedPlan");
  });
  it("runs synchronous execute from only the retained preview token and consent", async () => {
    const runtimeState = createHttpRuntimeState({});
    const jobStore = new InMemorySweepJobStore(() => 100);
    const registryHash = "d".repeat(64);
    const previewResult = fakeSweepPipelineResult();
    try {
      const preview = await handleHttpRequest({
        method: "POST",
        path: "/skills/sweep-dust/preview",
        body: {
          ...sweepBody(),
          allowUneconomicSwaps: false,
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        runSweepPipeline: async () => previewResult,
      });
      const previewIntentToken = JSON.parse(preview.body).previewIntent.token as string;
      const seenSettings: SweepPipelineSettings[] = [];
      let competingLeaseBlocked = false;

      const response = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/execute",
        body: {
          waitForMfa: true,
          previewIntentToken,
          consent: "EXECUTE_REAL_SWAPS",
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        jobStore,
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        env: sqliteExecutionEnv,
        runSweepPipeline: async (input, _registry, leasedJobStore, _progress, _abortSignal, executionLease) => {
          seenSettings.push(input.settings);
          const activeJob = jobStore.findActive();
          expect(activeJob).toBeDefined();
          expect(executionLease).toBeDefined();
          expect(leasedJobStore).not.toBe(jobStore);
          competingLeaseBlocked = jobStore.acquireExecutionLease?.({
            sweepId: activeJob!.sweepId,
            ownerToken: "z".repeat(43),
            nowUnixSeconds: 1_001,
            ttlSeconds: 30,
          }) === false;
          return {
            ...fakeSweepPipelineResult(),
            mode: "execute" as const,
            execute: true,
          };
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(seenSettings).toHaveLength(1);
      expect(competingLeaseBlocked).toBe(true);
      expect(seenSettings[0]).toMatchObject({
        sourceChainIds: [59144],
        destinationChainId: 59144,
        destinationToken: "native",
        destinationSymbol: "ETH",
        maxTotalSweepUsd: "10000",
        allowUneconomicSwaps: false,
      });
    } finally {
      await closeHttpRuntimeState(runtimeState);
    }
  });

  it("rejects retained quote-handle drift before synchronous execute", async () => {
    const runtimeState = createHttpRuntimeState({});
    const jobStore = new InMemorySweepJobStore(() => 100);
    const registryHash = "d".repeat(64);
    const previewResult = selectableSweepPipelineResult();
    const runExecute = vi.fn(async () => ({
      ...fakeSweepPipelineResult(),
      mode: "execute" as const,
      execute: true,
    }));
    try {
      const preview = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/preview",
        body: sweepBody(),
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        runSweepPipeline: async () => previewResult,
      });
      expect(preview.statusCode, preview.body).toBe(200);
      const previewIntentToken = JSON.parse(preview.body).previewIntent.token as string;
      const retained = runtimeState.retainedPreviews.get(previewIntentTokenHash(previewIntentToken));
      expect(retained).toBeDefined();
      const step = retained!.plan.steps[0];
      if (!step) {
        throw new Error("expected a retained quote step");
      }
      step.quote.agentWalletQuoteId = "tampered-retained-quote-id";

      const response = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/execute",
        body: {
          waitForMfa: true,
          previewIntentToken,
          consent: "EXECUTE_REAL_SWAPS",
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        jobStore,
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        env: sqliteExecutionEnv,
        runSweepPipeline: runExecute,
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(JSON.parse(response.body)).toMatchObject({
        code: "PREVIEW_INTENT_INVALID",
        check: "executionPlanHash",
      });
      expect(runExecute).not.toHaveBeenCalled();
      expect(jobStore.list()).toHaveLength(0);
    } finally {
      await closeHttpRuntimeState(runtimeState);
    }
  });

  it("rejects retained execute settings without explicit sweep mode before job submission", async () => {
    const runtimeState = createHttpRuntimeState({});
    const jobStore = new InMemorySweepJobStore(() => 100);
    const registryHash = "d".repeat(64);
    const retainedPlan = fakeSweepPipelineResult().plan;
    const previewIntent = createPreviewIntent({
      settings: { ...sweepBody(), maxTotalSweepUsd: "10000" },
      previewHash: "e".repeat(64),
      tokenRegistryHash: registryHash,
      executionPlanHash: httpExecutionPlanHashForTest(retainedPlan, "test-secret"),
      nowUnixSeconds: 1_000,
      secret: "test-secret",
      serverInstanceId: processPreviewIntentServerInstanceId,
    });
    const previewIntentToken = previewIntent.token;
    const { sweepMode: _sweepMode, ...settingsWithoutMode } = sweepBody();
    runtimeState.retainedPreviews.set(previewIntentTokenHash(previewIntentToken), {
      previewIntent,
      plan: retainedPlan,
      preview: fakeSweepPipelineResult().preview,
      settings: settingsWithoutMode,
      tokenRegistryHash: registryHash,
      expiresAtUnixSeconds: 1_900,
    });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
        idempotencyKey: "retained-missing-mode",
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      runtimeState,
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: () => {
        throw new Error("malformed retained settings must not submit a job");
      },
    });

    expect(response.statusCode, response.body).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "INVARIANT_FAILED",
      field: "sweepMode",
    });
    expect(jobStore.list()).toHaveLength(0);
    await closeHttpRuntimeState(runtimeState);
  });

  it("runs retained per-chain-native execute without hidden destination settings", async () => {
    const runtimeState = createHttpRuntimeState({});
    const jobStore = new InMemorySweepJobStore(() => 100);
    const registryHash = "d".repeat(64);
    const perChainBody: SweepPipelineSettings = {
      sourceChainIds: [59144],
      sweepMode: "per-chain-native",
      minDustUsdPerToken: "0",
      maxDustUsdPerToken: "5",
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "20",
      maxGasAndFeesUsd: "3",
      slippagePercent: "5",
      maxSlippagePercent: "5",
    };
    const retainedPlan = fakeSweepPipelineResult().plan;
    const previewIntent = createPreviewIntent({
      settings: perChainBody,
      previewHash: "f".repeat(64),
      tokenRegistryHash: registryHash,
      executionPlanHash: httpExecutionPlanHashForTest(retainedPlan, "test-secret"),
      nowUnixSeconds: 1_000,
      secret: "test-secret",
      serverInstanceId: runtimeState.previewIntentServerInstanceId,
    });
    const previewIntentToken = previewIntent.token;
    runtimeState.retainedPreviews.set(previewIntentTokenHash(previewIntentToken), {
      previewIntent,
      plan: retainedPlan,
      preview: fakeSweepPipelineResult().preview,
      settings: perChainBody,
      tokenRegistryHash: registryHash,
      expiresAtUnixSeconds: 1_900,
    });
    try {
      const seenSettings: SweepPipelineSettings[] = [];

      const response = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/execute",
        body: {
          waitForMfa: true,
          previewIntentToken,
          consent: "EXECUTE_REAL_SWAPS",
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        jobStore,
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        env: sqliteExecutionEnv,
        runSweepPipeline: async (input) => {
          seenSettings.push(input.settings);
          return {
            ...fakeSweepPipelineResult(),
            mode: "execute" as const,
            execute: true,
          };
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(seenSettings).toHaveLength(1);
      expect(seenSettings[0]).toMatchObject({
        sourceChainIds: [59144],
        sweepMode: "per-chain-native",
        maxTotalSweepUsd: "10000",
      });
      expect(seenSettings[0]?.destinationChainId).toBeUndefined();
      expect(seenSettings[0]?.destinationToken).toBeUndefined();
      expect(seenSettings[0]?.destinationSymbol).toBeUndefined();
    } finally {
      await closeHttpRuntimeState(runtimeState);
    }
  });
  it("rejects reused Preview token selection ids when the route scope changes", async () => {
    const runtimeState = createHttpRuntimeState({});
    const registryHash = "d".repeat(64);
    try {
      const preview = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/preview",
        body: sweepBody(),
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        runSweepPipeline: async () => selectableSweepPipelineResult(),
      });
      const previewBody = JSON.parse(preview.body) as {
        tokenSelection: { selectionContextId: string; tokens: Array<{ id: string; admission: string }> };
      };
      expect(previewBody.tokenSelection.tokens[0]).toMatchObject({
        admission: "AUTO_ELIGIBLE",
      });

      const response = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/preview",
        body: {
          ...sweepBody(),
          destinationChainId: 8453,
          destinationSymbol: "ETH",
          previewTokenSelectionContextId: previewBody.tokenSelection.selectionContextId,
          selectedPreviewTokenIds: [previewBody.tokenSelection.tokens[0]!.id],
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_001,
        runSweepPipeline: async () => {
          throw new Error("selection scope mismatch must stop before quote planning");
        },
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(JSON.parse(response.body)).toMatchObject({
        code: "PREVIEW_INTENT_INVALID",
      });
    } finally {
      await closeHttpRuntimeState(runtimeState);
    }
  });
  it("omits empty Preview token selection so the UI can rerun Preview", async () => {
    const runtimeState = createHttpRuntimeState({});
    const registryHash = "d".repeat(64);
    try {
      const preview = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/preview",
        body: sweepBody(),
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        runSweepPipeline: async () => fakeSweepPipelineResult(),
      });
      const previewBody = JSON.parse(preview.body) as Record<string, unknown>;

      expect(preview.statusCode, preview.body).toBe(200);
      expect(previewBody).not.toHaveProperty("tokenSelection");
    } finally {
      await closeHttpRuntimeState(runtimeState);
    }
  });
  it("creates a fresh Preview binding after applying a token selection", async () => {
    const runtimeState = createHttpRuntimeState({});
    const registryHash = "d".repeat(64);
    const seenSettings: SweepPipelineSettings[] = [];
    try {
      const preview = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/preview",
        body: sweepBody(),
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        runSweepPipeline: async () => selectableSweepPipelineResult(),
      });
      const previewBody = JSON.parse(preview.body) as {
        previewIntent: { token: string; settingsHash: string };
        tokenSelection: { selectionContextId: string; tokens: Array<{ id: string; admission: string }> };
      };

      const followUpPreview = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/preview",
        body: {
          ...sweepBody(),
          previewTokenSelectionContextId: previewBody.tokenSelection.selectionContextId,
          selectedPreviewTokenIds: [previewBody.tokenSelection.tokens[0]!.id],
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_001,
        runSweepPipeline: async (input) => {
          seenSettings.push(input.settings);
          return selectableSweepPipelineResult();
        },
      });
      const followUpBody = JSON.parse(followUpPreview.body) as {
        previewIntent: { token: string; settingsHash: string };
      };

      expect(followUpPreview.statusCode, followUpPreview.body).toBe(200);
      expect(seenSettings).toHaveLength(1);
      expect(seenSettings[0]?.includeTokens).toHaveLength(1);
      expect(seenSettings[0]?.includeTokens?.[0]?.chainId).toBe(59144);
      expect(seenSettings[0]?.includeTokens?.[0]?.token.toLowerCase())
        .toBe("0x1789e0043623282d5dcc7f213d703c6d8bafbb04");
      expect(followUpBody.previewIntent.token).not.toBe(previewBody.previewIntent.token);
      expect(followUpBody.previewIntent.settingsHash).not.toBe(previewBody.previewIntent.settingsHash);
      expect(runtimeState.retainedPreviews.has(previewIntentTokenHash(previewBody.previewIntent.token))).toBe(false);
      expect(runtimeState.retainedPreviews.has(previewIntentTokenHash(followUpBody.previewIntent.token))).toBe(true);

      const staleExecute = await handleHttpRequest({
        method: "POST",
        path: "/jobs",
        body: {
          ...sweepBody(),
          waitForMfa: true,
          idempotencyKey: "stale-token-selection-preview",
          previewIntentToken: previewBody.previewIntent.token,
          consent: "EXECUTE_REAL_SWAPS",
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        jobStore: new InMemorySweepJobStore(() => 100),
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_002,
        env: sqliteExecutionEnv,
      });

      expect(staleExecute.statusCode, staleExecute.body).toBe(400);
      expect(JSON.parse(staleExecute.body)).toMatchObject({
        code: "PREVIEW_INTENT_INVALID",
        check: "executionPlanHash",
      });
    } finally {
      await closeHttpRuntimeState(runtimeState);
    }
  });
  it("lets users refine native bridge candidates with opaque selection ids", async () => {
    const runtimeState = createHttpRuntimeState({});
    const registryHash = "d".repeat(64);
    const seenSettings: SweepPipelineSettings[] = [];
    try {
      const preview = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/preview",
        body: sweepBody(),
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        runSweepPipeline: async () => selectableNativeBridgeSweepPipelineResult(),
      });
      const previewBody = JSON.parse(preview.body) as {
        tokenSelection: { selectionContextId: string; tokens: Array<{ id: string; assetKind: string; symbol: string; admission: string }> };
      };

      expect(preview.statusCode, preview.body).toBe(200);
      expect(previewBody.tokenSelection.tokens[0]).toMatchObject({
        assetKind: "native",
        symbol: "ETH",
        admission: "AUTO_ELIGIBLE",
      });
      expect(JSON.stringify(previewBody)).not.toContain("0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");

      const followUpPreview = await handleHttpRequest({
        method: "POST",
        path: "/sweeps/preview",
        body: {
          ...sweepBody(),
          previewTokenSelectionContextId: previewBody.tokenSelection.selectionContextId,
          selectedPreviewTokenIds: [previewBody.tokenSelection.tokens[0]!.id],
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_001,
        runSweepPipeline: async (input) => {
          seenSettings.push(input.settings);
          return selectableNativeBridgeSweepPipelineResult();
        },
      });

      expect(followUpPreview.statusCode, followUpPreview.body).toBe(200);
      expect(followUpPreview.body).not.toContain("0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
      expect(seenSettings[0]?.includeTokens).toEqual([{
        chainId: 59144,
        token: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      }]);
    } finally {
      await closeHttpRuntimeState(runtimeState);
    }
  });
  it("submits Skill sweep dust execute jobs through the existing background runner", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const reviewedPreviewHash = "c".repeat(64);
    const registryHash = "d".repeat(64);
    const response = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/execute",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        idempotencyKey: "skill-run-1",
        previewIntentToken: createPreviewToken(reviewedPreviewHash, registryHash),
        consent: skillSweepDustConsent(registryHash, reviewedPreviewHash),
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: (input) => {
        submitted.push(input);
        return jobStore.create({
          sweepId: input.sweepId,
          mode: "execute",
          ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
          ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
          ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
          userAccount: "pending",
          sourceChainIds: input.settings.sourceChainIds,
          ...singleDestinationJobFields(input.settings),
        });
      },
    });

    expect(response.statusCode, response.body).toBe(202);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({
      skill: {
        name: "sweep-dust",
        executionBoundary: "metamask-agent-wallet",
      },
      job: {
        status: "queued",
        hasQuoteIds: false,
        hasPollingIds: false,
        chainExecutionTotalCount: 1,
        chainExecutionCompletedCount: 0,
        chainExecutionFailedCount: 0,
        chainExecutionRemainingCount: 1,
      },
      execution: {
        model: "chain-by-chain",
        scanConcurrency: 1,
        sourceChainIds: [59144],
        sweepMode: "single-destination",
        destinationChainId: 59144,
        destinationToken: "native",
        destinationSymbol: "ETH",
        progressSurface: "job",
        nextAction: "Track the returned job; the background runner processes one source chain at a time through MetaMask Agent Wallet.",
      },
    });
    expect(body.job).not.toHaveProperty("previewIntentHash");
    expect(body.job).not.toHaveProperty("tokenRegistryHash");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      idempotencyKey: "skill-run-1",
      expectedPreviewHash: reviewedPreviewHash,
      previewIntentHash: previewIntentTokenHash(createPreviewToken(reviewedPreviewHash, registryHash)),
      tokenRegistryHash: registryHash,
    });
  });

  it("submits Skill sweep dust execute from only retained preview settings and consent", async () => {
    const runtimeState = createHttpRuntimeState({});
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const registryHash = "d".repeat(64);
    const previewResult = fakeSweepPipelineResult();
    try {
      const preview = await handleHttpRequest({
        method: "POST",
        path: "/skills/sweep-dust/preview",
        body: sweepBody(),
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        runSweepPipeline: async () => previewResult,
      });
      const previewBody = JSON.parse(preview.body);
      const previewIntentToken = previewBody.previewIntent.token as string;
      const reviewedPreviewHash = previewBody.previewIntent.previewHash as string;

      const tampered = await handleHttpRequest({
        method: "POST",
        path: "/skills/sweep-dust/execute",
        body: {
          ...sweepBody(),
          maxGasAndFeesUsd: "2",
          waitForMfa: true,
          idempotencyKey: "skill-run-retained-tampered",
          previewIntentToken,
          consent: skillSweepDustConsent(registryHash, reviewedPreviewHash),
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        jobStore,
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        env: sqliteExecutionEnv,
        submitSweepJob: () => {
          throw new Error("tampered retained Preview settings must not submit a job");
        },
      });

      expect(tampered.statusCode, tampered.body).toBe(400);
      expect(JSON.parse(tampered.body)).toMatchObject({
        code: "PREVIEW_INTENT_INVALID",
      });
      expect(submitted).toHaveLength(0);

      const response = await handleHttpRequest({
        method: "POST",
        path: "/skills/sweep-dust/execute",
        body: {
          waitForMfa: true,
          idempotencyKey: "skill-run-retained-1",
          previewIntentToken,
          consent: skillSweepDustConsent(registryHash, reviewedPreviewHash),
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        jobStore,
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        env: sqliteExecutionEnv,
        submitSweepJob: (input) => {
          submitted.push(input);
          return jobStore.create({
            sweepId: input.sweepId,
            mode: "execute",
            ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
            ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
            ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
            userAccount: "pending",
            sourceChainIds: input.settings.sourceChainIds,
            ...singleDestinationJobFields(input.settings),
          });
        },
      });

      expect(response.statusCode, response.body).toBe(202);
      expect(submitted).toHaveLength(1);
      expect(submitted[0]?.settings).toMatchObject({
        sweepMode: "single-destination",
        sourceChainIds: [59144],
        destinationChainId: 59144,
        destinationToken: "native",
        destinationSymbol: "ETH",
        maxTotalSweepUsd: "10000",
      });
    } finally {
      await closeHttpRuntimeState(runtimeState);
    }
  });

  it("rejects stale Skill preview token after token selection creates a fresh Preview", async () => {
    const runtimeState = createHttpRuntimeState({});
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const registryHash = "d".repeat(64);
    try {
      const preview = await handleHttpRequest({
        method: "POST",
        path: "/skills/sweep-dust/preview",
        body: sweepBody(),
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_000,
        runSweepPipeline: async () => selectableSweepPipelineResult(),
      });
      const previewBody = JSON.parse(preview.body) as {
        previewIntent: { token: string; previewHash: string };
        tokenSelection: { selectionContextId: string; tokens: Array<{ id: string }> };
      };

      const followUpPreview = await handleHttpRequest({
        method: "POST",
        path: "/skills/sweep-dust/preview",
        body: {
          ...sweepBody(),
          previewTokenSelectionContextId: previewBody.tokenSelection.selectionContextId,
          selectedPreviewTokenIds: [previewBody.tokenSelection.tokens[0]!.id],
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_001,
        runSweepPipeline: async () => selectableSweepPipelineResult(),
      });

      expect(followUpPreview.statusCode, followUpPreview.body).toBe(200);
      expect(runtimeState.retainedPreviews.has(previewIntentTokenHash(previewBody.previewIntent.token))).toBe(false);

      const staleExecute = await handleHttpRequest({
        method: "POST",
        path: "/skills/sweep-dust/execute",
        body: {
          waitForMfa: true,
          idempotencyKey: "stale-skill-selection-preview",
          previewIntentToken: previewBody.previewIntent.token,
          consent: skillSweepDustConsent(registryHash, previewBody.previewIntent.previewHash),
        },
        tokenRegistry: [],
        tokenRegistryMetadata: {
          sourcePath: "config/token-registry.json",
          sha256: registryHash,
          tokenCount: 0,
          signature: { verified: false },
        },
        jobStore,
        previewIntentSecret: "test-secret",
        runtimeState,
        nowUnixSeconds: 1_002,
        env: sqliteExecutionEnv,
        submitSweepJob: (input) => {
          submitted.push(input);
          throw new Error("stale Skill preview token must stop before submit");
        },
      });

      expect(staleExecute.statusCode, staleExecute.body).toBe(400);
      expect(JSON.parse(staleExecute.body)).toMatchObject({
        code: "PREVIEW_INTENT_INVALID",
        check: "retainedPreview",
      });
      expect(staleExecute.body).not.toContain(previewBody.previewIntent.token);
      expect(staleExecute.body).not.toContain(previewBody.previewIntent.previewHash);
      expect(submitted).toHaveLength(0);
    } finally {
      await closeHttpRuntimeState(runtimeState);
    }
  });

  it("rejects Skill sweep dust execute when an idempotency key is reused with a different preview intent", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const firstPreviewIntentToken = createPreviewToken("a".repeat(64), "d".repeat(64));
    const secondPreviewIntentToken = createPreviewToken("b".repeat(64), "d".repeat(64));
    jobStore.create({
      sweepId: "existing-skill-sweep",
      mode: "execute",
      idempotencyKey: "skill-run-duplicate",
      previewIntentHash: previewIntentTokenHash(firstPreviewIntentToken),
      tokenRegistryHash: "d".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("existing-skill-sweep", {
      status: "running",
      quoteIds: ["quote-secret-1"],
      pollingIds: ["poll-secret-1"],
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      errors: ["internal-secret-error"],
    });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/execute",
      body: {
        ...sweepBody(),
        idempotencyKey: "skill-run-duplicate",
        previewIntentToken: secondPreviewIntentToken,
        consent: {
          action: "SWEEP_DUST",
          executionBoundary: "metamask-agent-wallet",
          executionProvider: "metamask-agent-wallet",
          sweepMode: "single-destination",
          sourceChainIds: [59144],
          destinationChainId: 59144,
          destinationToken: "native",
          destinationSymbol: "ETH",
          maxTotalSweepUsd: "10000",
          maxDustUsdPerToken: "5",
          maxFeePerOperationUsd: "3",
          allowUneconomicSwaps: true,
          slippagePercent: "5",
          maxSlippagePercent: "5",
          quoteStrategy: [],
          nativeGasReserveUsd: "0.50",
          adaptiveMode: "safe-only",
          cleanupCostUsd: "0",
          requiredConsent: "EXECUTE_REAL_SWAPS",
        },
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: "d".repeat(64),
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: (input) => {
        submitted.push(input);
        throw new Error("must not submit conflicting idempotency key");
      },
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "IDEMPOTENCY_KEY_CONFLICT",
      existingJob: {
        sweepId: "existing-skill-sweep",
        status: "running",
      },
    });
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("idempotencyKey");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("previewIntentHash");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("tokenRegistryHash");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("quoteIds");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("pollingIds");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("transactionHashes");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("errors");
    expect(response.body).not.toContain("skill-run-duplicate");
    expect(response.body).not.toContain(previewIntentTokenHash(firstPreviewIntentToken));
    expect(response.body).not.toContain(previewIntentTokenHash(secondPreviewIntentToken));
    expect(response.body).not.toContain("quote-secret-1");
    expect(response.body).not.toContain("poll-secret-1");
    expect(submitted).toHaveLength(0);
  });
  it("rejects Skill sweep dust execute when consent does not match the submitted route", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const reviewedPreviewHash = "c".repeat(64);
    const registryHash = "d".repeat(64);
    const response = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/execute",
      body: {
        ...sweepBody(),
        idempotencyKey: "skill-run-2",
        previewIntentToken: createPreviewToken(reviewedPreviewHash, registryHash),
        consent: {
          action: "SWEEP_DUST",
          executionBoundary: "metamask-agent-wallet",
          executionProvider: "metamask-agent-wallet",
          sweepMode: "single-destination",
          sourceChainIds: [59144],
          destinationChainId: 10,
          destinationToken: "native",
          destinationSymbol: "ETH",
          maxTotalSweepUsd: "20",
          maxDustUsdPerToken: "5",
          maxGasAndFeesUsd: "3",
          slippagePercent: "0.5",
          maxSlippagePercent: "0.5",
          quoteStrategy: [],
          nativeGasReserveUsd: "0.50",
          adaptiveMode: "safe-only",
          requiredConsent: "EXECUTE_REAL_SWAPS",
        },
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: (input) => {
        submitted.push(input);
        throw new Error("must not submit mismatched Skill consent");
      },
    });

    expect(response.statusCode).toBe(400);
    const responseBody = JSON.parse(response.body) as Record<string, unknown>;
    expect(responseBody).toMatchObject({
      code: "INVARIANT_FAILED",
      field: "consent.destinationChainId",
    });
    expect(responseBody).not.toHaveProperty("expected");
    expect(responseBody).not.toHaveProperty("received");
    expect(submitted).toHaveLength(0);
    expect(jobStore.list()).toHaveLength(0);
  });
  it.each([
    ["execution provider", { executionProvider: "external-router" }],
    ["service fee", { serviceFee: { enabled: true, bps: "25", recipient: "0x1111111111111111111111111111111111", capUsd: "1" } }],
    ["source scope", { sourceChainIds: [59144, 8453] }],
    ["fee cap", { maxGasAndFeesUsd: "4" }],
    ["slippage", { slippagePercent: "0.6" }],
    ["max slippage", { maxSlippagePercent: "0.6" }],
    ["quote strategy", { quoteStrategy: ["cost", "speed"] }],
    ["native reserve", { nativeGasReserveUsd: "0.75" }],
    ["registry hash", { tokenRegistryHash: "f".repeat(64) }],
    ["preview hash", { previewHash: "e".repeat(64) }],
    ["required consent", { requiredConsent: "PREVIEW_ONLY" }],
    ["raw provider request", { providerRequest: { method: "eth_sendTransaction" } }],  ])("does not submit a Skill job when consent drifts in %s", async (_label, override) => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const reviewedPreviewHash = "c".repeat(64);
    const registryHash = "d".repeat(64);
    const response = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/execute",
      body: {
        ...sweepBody(),
        idempotencyKey: "skill-run-negative-drift",
        previewIntentToken: createPreviewToken(reviewedPreviewHash, registryHash),
        consent: {
          action: "SWEEP_DUST",
          executionBoundary: "metamask-agent-wallet",
          executionProvider: "metamask-agent-wallet",
          sweepMode: "single-destination",
          sourceChainIds: [59144],
          destinationChainId: 59144,
          destinationToken: "native",
          destinationSymbol: "ETH",
          maxTotalSweepUsd: "20",
          maxDustUsdPerToken: "5",
          maxGasAndFeesUsd: "3",
          slippagePercent: "0.5",
          maxSlippagePercent: "0.5",
          quoteStrategy: [],
          nativeGasReserveUsd: "0.50",
          adaptiveMode: "safe-only",
          requiredConsent: "EXECUTE_REAL_SWAPS",
          ...override,
        },
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: (input) => {
        submitted.push(input);
        throw new Error("drifted consent must not submit");
      },
    });

    expect(response.statusCode, response.body).toBe(400);
    expect(submitted).toEqual([]);
    expect(jobStore.list()).toEqual([]);
  });
  it("rejects Skill sweep dust execute when consent contains unbound extra fields", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const reviewedPreviewHash = "c".repeat(64);
    const registryHash = "d".repeat(64);
    const unknownConsentField = "private-unreviewed-consent-field";
    const unknownConsentValue = "private-unreviewed-consent-value";
    const response = await handleHttpRequest({
      method: "POST",
      path: "/skills/sweep-dust/execute",
      body: {
        ...sweepBody(),
        idempotencyKey: "skill-run-extra-consent",
        previewIntentToken: createPreviewToken(reviewedPreviewHash, registryHash),
        consent: {
          action: "SWEEP_DUST",
          executionBoundary: "metamask-agent-wallet",
          executionProvider: "metamask-agent-wallet",
          sweepMode: "single-destination",
          sourceChainIds: [59144],
          destinationChainId: 59144,
          destinationToken: "native",
          destinationSymbol: "ETH",
          maxTotalSweepUsd: "20",
          maxDustUsdPerToken: "5",
          maxGasAndFeesUsd: "3",
          slippagePercent: "0.5",
          maxSlippagePercent: "0.5",
          quoteStrategy: [],
          nativeGasReserveUsd: "0.50",
          adaptiveMode: "safe-only",
          requiredConsent: "EXECUTE_REAL_SWAPS",
          [unknownConsentField]: unknownConsentValue,
        },
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: (input) => {
        submitted.push(input);
        throw new Error("must not submit consent with extra fields");
      },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "INVARIANT_FAILED",
      unknownFieldCount: 1,
    });
    expect(response.body).not.toContain(unknownConsentField);
    expect(response.body).not.toContain(unknownConsentValue);
    expect(submitted).toHaveLength(0);
    expect(jobStore.list()).toHaveLength(0);
  });

  it("submits background execute jobs without waiting for completion", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const previewIntentToken = createPreviewToken();
    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        idempotencyKey: "button-click-1",
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: "d".repeat(64),
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: (input) => {
        submitted.push(input);
        return jobStore.create({
          sweepId: input.sweepId,
          mode: "execute",
          ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
          ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
          userAccount: "pending",
          sourceChainIds: input.settings.sourceChainIds,
          ...singleDestinationJobFields(input.settings),
        });
      },
    });

    expect(response.statusCode).toBe(202);
    const submittedJobBody = JSON.parse(response.body).job;
    expect(submittedJobBody).toMatchObject({
      sweepId: expect.stringMatching(
        /^sweep-[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
      status: "queued",
    });
    expect(submittedJobBody).not.toHaveProperty("tokenRegistryHash");
    expect(submittedJobBody).not.toHaveProperty("userAccount");
    expect(submittedJobBody).not.toHaveProperty("idempotencyKey");
    expect(submittedJobBody).not.toHaveProperty("previewIntentHash");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.idempotencyKey).toBe("button-click-1");
  });

  it("returns the existing background job on exact repeat submit without scheduling another runner", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const previewIntentToken = createPreviewToken("f".repeat(64), "d".repeat(64));
    const request = {
      ...sweepBody(),
      waitForMfa: true,
      idempotencyKey: "button-click-repeat",
      previewIntentToken,
      consent: "EXECUTE_REAL_SWAPS",
    };
    const context = {
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: "d".repeat(64),
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: (input: SweepJobRunnerInput) => {
        submitted.push(input);
        return jobStore.create({
          sweepId: input.sweepId,
          mode: "execute",
          ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
          ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
          ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
          userAccount: "pending",
          sourceChainIds: input.settings.sourceChainIds,
          ...singleDestinationJobFields(input.settings),
        });
      },
    };

    const first = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: request,
      ...context,
    });
    const second = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: request,
      ...context,
    });

    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(202);
    expect(submitted).toHaveLength(1);
    expect(JSON.parse(second.body).job.sweepId).toBe(JSON.parse(first.body).job.sweepId);
    expect(JSON.parse(second.body).job).not.toHaveProperty("idempotencyKey");
    expect(JSON.parse(second.body).job).not.toHaveProperty("previewIntentHash");
    expect(JSON.parse(second.body).job).not.toHaveProperty("tokenRegistryHash");
  });

  it("passes reviewed preview hash to background execute jobs", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const reviewedPreviewHash = "f".repeat(64);
    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        idempotencyKey: "button-click-1",
        previewIntentToken: createPreviewToken(reviewedPreviewHash),
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: (input) => {
        submitted.push(input);
        return jobStore.create({
          sweepId: input.sweepId,
          mode: "execute",
          ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
          userAccount: "pending",
          sourceChainIds: input.settings.sourceChainIds,
          ...singleDestinationJobFields(input.settings),
        });
      },
    });

    expect(response.statusCode).toBe(202);
    expect(submitted[0]).toMatchObject({
      expectedPreviewHash: reviewedPreviewHash,
      previewIntentHash: previewIntentTokenHash(createPreviewToken(reviewedPreviewHash)),
    });
  });

  it("rejects background jobs when the reviewed token registry hash changed", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        idempotencyKey: "button-click-1",
        previewIntentToken: createPreviewToken(undefined, "a".repeat(64)),
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: "b".repeat(64),
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      env: sqliteExecutionEnv,
      submitSweepJob: (input) => {
        submitted.push(input);
        return jobStore.create({
          sweepId: input.sweepId,
          mode: "execute",
          userAccount: "pending",
          sourceChainIds: input.settings.sourceChainIds,
          ...singleDestinationJobFields(input.settings),
        });
      },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
    });
    expect(submitted).toHaveLength(0);
    expect(jobStore.list()).toHaveLength(0);
  });

  it("rejects background jobs when the preview intent has no reviewed preview hash", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        idempotencyKey: "button-click-1",
        previewIntentToken: createPreviewTokenWithoutPreviewHash(),
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_100,
      env: sqliteExecutionEnv,
      submitSweepJob: () => {
        throw new Error("must not submit");
      },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
    });
    expect(jobStore.list()).toHaveLength(0);
  });

  it("deduplicates background jobs by idempotency key", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const body = {
      ...sweepBody(),
      waitForMfa: true,
      idempotencyKey: "button-click-1",
      previewIntentToken: createPreviewToken(),
      consent: "EXECUTE_REAL_SWAPS",
    };
    const submitSweepJob = (input: SweepJobRunnerInput) => {
      submitted.push(input);
      return jobStore.create({
        sweepId: input.sweepId,
        mode: "execute",
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
        userAccount: "pending",
        sourceChainIds: input.settings.sourceChainIds,
        ...singleDestinationJobFields(input.settings),
      });
    };

    const first = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body,
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob,
    });
    const firstJob = JSON.parse(first.body).job;
    jobStore.update(firstJob.sweepId, {
      status: "completed",
      tokenRegistryHash: "f".repeat(64),
      quoteIds: ["quote-secret-1"],
      pollingIds: ["poll-secret-1"],
      transactionHashes: [("0x" + "1".repeat(64)) as `0x${string}`],
      errors: ["internal-error-detail"],
    });

    const second = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body,
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob,
    });
    const secondJob = JSON.parse(second.body).job;

    expect(secondJob).toMatchObject({
      sweepId: firstJob.sweepId,
      status: "completed",
      quoteIdCount: 1,
      pollingIdCount: 1,
      transactionHashCount: 1,
      errorCount: 1,
    });
    expect(secondJob).not.toHaveProperty("idempotencyKey");
    expect(secondJob).not.toHaveProperty("previewIntentHash");
    expect(secondJob).not.toHaveProperty("tokenRegistryHash");
    expect(secondJob).not.toHaveProperty("quoteIds");
    expect(secondJob).not.toHaveProperty("pollingIds");
    expect(secondJob).not.toHaveProperty("transactionHashes");
    expect(secondJob).not.toHaveProperty("errors");
    expect(second.body).not.toContain("button-click-1");
    expect(second.body).not.toContain(previewIntentTokenHash(body.previewIntentToken));
    expect(second.body).not.toContain("quote-secret-1");
    expect(second.body).not.toContain("poll-secret-1");
    expect(second.body).not.toContain("internal-error-detail");
    expect(submitted).toHaveLength(1);
    expect(jobStore.list()).toHaveLength(1);
  });

  it("deduplicates repeated background submit while the existing job is awaiting MFA", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const body = {
      ...sweepBody(),
      waitForMfa: true,
      idempotencyKey: "button-click-awaiting-mfa",
      previewIntentToken: createPreviewToken(),
      consent: "EXECUTE_REAL_SWAPS",
    };
    const submitSweepJob = (input: SweepJobRunnerInput) => {
      submitted.push(input);
      return jobStore.create({
        sweepId: input.sweepId,
        mode: "execute",
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
        userAccount: "pending",
        sourceChainIds: input.settings.sourceChainIds,
        ...singleDestinationJobFields(input.settings),
      });
    };

    const first = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body,
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob,
    });
    const firstJob = JSON.parse(first.body).job;
    jobStore.update(firstJob.sweepId, {
      status: "awaiting_mfa",
      tokenRegistryHash: "f".repeat(64),
      quoteIds: ["quote-secret-awaiting"],
      pollingIds: ["poll-secret-awaiting"],
      transactionHashes: [],
      errors: ["internal-awaiting-detail"],
    });

    const second = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body,
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob,
    });
    const secondJob = JSON.parse(second.body).job;

    expect(secondJob).toMatchObject({
      sweepId: firstJob.sweepId,
      status: "awaiting_mfa",
      quoteIdCount: 1,
      pollingIdCount: 1,
      transactionHashCount: 0,
      errorCount: 1,
    });
    expect(secondJob).not.toHaveProperty("idempotencyKey");
    expect(secondJob).not.toHaveProperty("previewIntentHash");
    expect(secondJob).not.toHaveProperty("tokenRegistryHash");
    expect(secondJob).not.toHaveProperty("quoteIds");
    expect(secondJob).not.toHaveProperty("pollingIds");
    expect(secondJob).not.toHaveProperty("transactionHashes");
    expect(secondJob).not.toHaveProperty("errors");
    expect(second.body).not.toContain("button-click-awaiting-mfa");
    expect(second.body).not.toContain(previewIntentTokenHash(body.previewIntentToken));
    expect(second.body).not.toContain("quote-secret-awaiting");
    expect(second.body).not.toContain("poll-secret-awaiting");
    expect(second.body).not.toContain("internal-awaiting-detail");
    expect(submitted).toHaveLength(1);
    expect(jobStore.list()).toHaveLength(1);
  });

  it("rejects reusing a preview intent token for a new background job", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const submitted: SweepJobRunnerInput[] = [];
    const previewIntentToken = createPreviewToken();
    const submitSweepJob = (input: SweepJobRunnerInput) => {
      submitted.push(input);
      return jobStore.create({
        sweepId: input.sweepId,
        mode: "execute",
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
        userAccount: "pending",
        sourceChainIds: input.settings.sourceChainIds,
        ...singleDestinationJobFields(input.settings),
      });
    };

    const first = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        idempotencyKey: "button-click-1",
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob,
    });
    const firstJob = JSON.parse(first.body).job;
    jobStore.update(firstJob.sweepId, {
      status: "completed",
      tokenRegistryHash: "f".repeat(64),
      quoteIds: ["quote-secret-1"],
      pollingIds: ["poll-secret-1"],
      transactionHashes: [("0x" + "1".repeat(64)) as `0x${string}`],
      errors: ["internal-error-detail"],
    });

    const second = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        idempotencyKey: "button-click-2",
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob,
    });

    expect(second.statusCode).toBe(409);
    expect(JSON.parse(second.body)).toMatchObject({
      code: "PREVIEW_INTENT_REPLAYED",
      existingJob: {
        sweepId: firstJob.sweepId,
        status: "completed",
      },
    });
    expect(JSON.parse(second.body).existingJob).not.toHaveProperty("idempotencyKey");
    expect(JSON.parse(second.body).existingJob).not.toHaveProperty("previewIntentHash");
    expect(JSON.parse(second.body).existingJob).not.toHaveProperty("tokenRegistryHash");
    expect(JSON.parse(second.body).existingJob).not.toHaveProperty("quoteIds");
    expect(JSON.parse(second.body).existingJob).not.toHaveProperty("pollingIds");
    expect(JSON.parse(second.body).existingJob).not.toHaveProperty("transactionHashes");
    expect(JSON.parse(second.body).existingJob).not.toHaveProperty("errors");
    expect(second.body).not.toContain("button-click-1");
    expect(second.body).not.toContain(previewIntentTokenHash(previewIntentToken));
    expect(second.body).not.toContain("quote-secret-1");
    expect(second.body).not.toContain("poll-secret-1");
    expect(submitted).toHaveLength(1);
  });

  it("rejects a second background job while another one is active", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "active-sweep",
      mode: "execute",
      idempotencyKey: "first-click-1",
      userAccount: "pending",
      sourceChainIds: [59144, 42161],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("active-sweep", { status: "running" });
    jobStore.update("active-sweep", {
      tokenRegistryHash: "e".repeat(64),
      quoteIds: ["active-quote-secret"],
      pollingIds: ["active-poll-secret"],
      transactionHashes: [("0x" + "2".repeat(64)) as `0x${string}`],
      errors: ["active-internal-error"],
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 1,
    });
    const submitted: SweepJobRunnerInput[] = [];

    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        idempotencyKey: "second-click-1",
        previewIntentToken: createPreviewToken(),
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      submitSweepJob: (input) => {
        submitted.push(input);
        throw new Error("should not submit when active job exists");
      },
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "ACTIVE_JOB_EXISTS",
      activeJob: {
        sweepId: "active-sweep",
        status: "running",
        chainExecutionTotalCount: 2,
        chainExecutionCompletedCount: 1,
        chainExecutionFailedCount: 0,
        chainExecutionRemainingCount: 1,
      },
    });
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("idempotencyKey");
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("tokenRegistryHash");
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("quoteIds");
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("pollingIds");
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("transactionHashes");
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("errors");
    expect(response.body).not.toContain("first-click-1");
    expect(response.body).not.toContain("active-quote-secret");
    expect(response.body).not.toContain("active-poll-secret");
    expect(submitted).toHaveLength(0);
  });

  it("requires an idempotency key for background execute jobs", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        previewIntentToken: createPreviewToken(),
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore: new InMemorySweepJobStore(() => 100),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "INVARIANT_FAILED",
    });
  });

  it("rejects malformed idempotency keys for background execute jobs", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        idempotencyKey: "bad key; retry",
        previewIntentToken: createPreviewToken(),
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore: new InMemorySweepJobStore(() => 100),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "INVARIANT_FAILED",
    });
  });

  it("requires a preview intent token for background execute jobs", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        waitForMfa: true,
        idempotencyKey: "button-click-1",
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore: new InMemorySweepJobStore(() => 100),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "PREVIEW_INTENT_REQUIRED",
    });
  });

  it("rejects preview intent tokens that do not match submitted settings", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/jobs",
      body: {
        ...sweepBody(),
        maxTotalSweepUsd: "21",
        waitForMfa: true,
        idempotencyKey: "button-click-1",
        previewIntentToken: createPreviewToken(),
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore: new InMemorySweepJobStore(() => 100),
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
    });
  });

  it("requires a preview intent token for synchronous execute requests", async () => {
    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/execute",
      body: {
        ...sweepBody(),
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      runSweepPipeline: async () => {
        throw new Error("execute should not run without preview token");
      },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "PREVIEW_INTENT_REQUIRED",
    });
  });

  it("rejects reused preview intent tokens for synchronous execute requests", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const previewIntentToken = createPreviewToken();
    jobStore.create({
      sweepId: "already-used-preview",
      mode: "execute",
      previewIntentHash: previewIntentTokenHash(previewIntentToken),
      tokenRegistryHash: "d".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("already-used-preview", {
      quoteIds: ["sync-quote-secret"],
      pollingIds: ["sync-poll-secret"],
      transactionHashes: [("0x" + "3".repeat(64)) as `0x${string}`],
      errors: ["sync-internal-error"],
    });
    jobStore.update("already-used-preview", { status: "completed" });

    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/execute",
      body: {
        ...sweepBody(),
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      runSweepPipeline: async () => {
        throw new Error("execute should not run with a replayed preview intent");
      },
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "PREVIEW_INTENT_REPLAYED",
      existingJob: {
        sweepId: "already-used-preview",
        status: "completed",
      },
    });
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("previewIntentHash");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("tokenRegistryHash");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("quoteIds");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("pollingIds");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("transactionHashes");
    expect(JSON.parse(response.body).existingJob).not.toHaveProperty("errors");
    expect(response.body).not.toContain(previewIntentTokenHash(previewIntentToken));
    expect(response.body).not.toContain("sync-quote-secret");
    expect(response.body).not.toContain("sync-poll-secret");
  });

  it("rejects synchronous execute requests while another sweep job is active", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    jobStore.create({
      sweepId: "active-sweep",
      mode: "execute",
      idempotencyKey: "button-click-1",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("active-sweep", { status: "awaiting_mfa" });
    jobStore.update("active-sweep", {
      tokenRegistryHash: "c".repeat(64),
      quoteIds: ["sync-active-quote-secret"],
      pollingIds: ["sync-active-poll-secret"],
      transactionHashes: [("0x" + "4".repeat(64)) as `0x${string}`],
      errors: ["sync-active-internal-error"],
    });
    const previewIntentToken = createPreviewToken();

    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/execute",
      body: {
        ...sweepBody(),
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      runSweepPipeline: async () => {
        throw new Error("execute should not run while an active job exists");
      },
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "ACTIVE_JOB_EXISTS",
      activeJob: {
        sweepId: "active-sweep",
        status: "awaiting_mfa",
      },
    });
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("idempotencyKey");
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("tokenRegistryHash");
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("quoteIds");
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("pollingIds");
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("transactionHashes");
    expect(JSON.parse(response.body).activeJob).not.toHaveProperty("errors");
    expect(response.body).not.toContain("button-click-1");
    expect(response.body).not.toContain("sync-active-quote-secret");
    expect(response.body).not.toContain("sync-active-poll-secret");
    expect(jobStore.findByPreviewIntentHash(previewIntentTokenHash(previewIntentToken))).toBeUndefined();
  });

  it("reserves preview intent tokens before awaiting synchronous execute runners", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const previewIntentToken = createPreviewToken();
    let runnerCalls = 0;
    let releaseRunner!: () => void;
    let markRunnerStarted!: () => void;
    const runnerStarted = new Promise<void>((resolve) => {
      markRunnerStarted = resolve;
    });
    const blockedRunner = new Promise<void>((resolve) => {
      releaseRunner = resolve;
    });

    const first = handleHttpRequest({
      method: "POST",
      path: "/sweeps/execute",
      body: {
        ...sweepBody(),
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      runSweepPipeline: async () => {
        runnerCalls += 1;
        markRunnerStarted();
        await blockedRunner;
        return {
          ...fakeSweepPipelineResult(),
          mode: "execute" as const,
          execute: true,
        };
      },
    });
    await runnerStarted;

    const second = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/execute",
      body: {
        ...sweepBody(),
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      runSweepPipeline: async () => {
        throw new Error("second execute should be rejected before runner starts");
      },
    });

    releaseRunner();
    const firstResponse = await first;

    expect(firstResponse.statusCode).toBe(200);
    expect(second.statusCode).toBe(409);
    expect(JSON.parse(second.body)).toMatchObject({
      code: "PREVIEW_INTENT_REPLAYED",
    });
    expect(jobStore.findByPreviewIntentHash(previewIntentTokenHash(previewIntentToken))).toMatchObject({
      status: "queued",
    });
    expect(runnerCalls).toBe(1);
  });

  it("rejects a synchronous execute race when atomic reservation reports a duplicate", async () => {
    const baseStore = new InMemorySweepJobStore(() => 100);
    const previewIntentToken = createPreviewToken();
    const previewIntentHash = previewIntentTokenHash(previewIntentToken);
    baseStore.reserveExecution({
      sweepId: "race-winner",
      mode: "execute",
      previewIntentHash,
      tokenRegistryHash: "d".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    const racingStore: SweepJobStore = {
      create: (input) => baseStore.create(input),
      reserveExecution: () => ({ job: baseStore.get("race-winner")!, duplicate: true }),
      update: (sweepId, patch) => baseStore.update(sweepId, patch),
      get: (sweepId) => baseStore.get(sweepId),
      findByIdempotencyKey: (key) => baseStore.findByIdempotencyKey(key),
      findByPreviewIntentHash: () => undefined,
      findActive: () => undefined,
      list: () => baseStore.list(),
      summary: () => baseStore.summary(),
    };
    let runnerCalls = 0;

    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/execute",
      body: {
        ...sweepBody(),
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore: racingStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      runSweepPipeline: async () => {
        runnerCalls += 1;
        throw new Error("duplicate reservation must not execute");
      },
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "PREVIEW_INTENT_REPLAYED",
      existingJob: { sweepId: "race-winner", status: "queued" },
    });
    expect(runnerCalls).toBe(0);
  });

  it("returns a public synchronous execute result without wallet execution identifiers", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const previewIntentToken = createPreviewToken();

    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/execute",
      body: {
        ...sweepBody(),
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      runSweepPipeline: async () => ({
        ...fakeSweepPipelineResult(),
        mode: "execute" as const,
        execute: true,
        preview: {
          ...fakeSweepPipelineResult().preview,
          steps: [
            {
              admission: "AUTO_ELIGIBLE",
              type: "swap",
              chainId: 59144,
              sellSymbol: "DUST",
              sellAmountHuman: "1",
              estimatedUsdValue: "1",
              buySymbol: "ETH",
              expectedBuyAmountRaw: "10",
              minBuyAmountRaw: "9",
              estimatedFeesUsd: "0.01",
              requiresApproval: false,
              quoteId: "sync-quote-secret",
              provider: "metamask-agent-wallet",
              raw: "raw sync-quote-secret",
            },
          ],
        },
        executionResult: {
          status: "completed",
          transactionHashes: [("0x" + "5".repeat(64)) as `0x${string}`],
          userOperationHashes: [],
          agentWalletQuoteIds: ["sync-quote-secret"],
          pollingIds: ["sync-poll-secret"],
          finalDestinationAmountRaw: 10n,
          assetOutcomes: [
            {
              status: "completed",
              chainId: 59144,
              symbol: "DUST",
              stepType: "swap",
              targetChainId: 59144,
              targetSymbol: "ETH",
              estimatedUsdValue: "1",
              estimatedFeesUsd: "0.01",
            },
            {
              status: "failed",
              chainId: 59144,
              symbol: "FAIL",
              reasonCode: "agent_wallet_execution_failed",
              reason: "stderr quoteId sync-quote-secret private key hunter2",
            },
            {
              status: "skipped",
              chainId: 59144,
              symbol: "SKIP",
              reasonCode: "no_quote_unavailable",
              reason: "provider request calldata 0x1234 pollingId sync-poll-secret",
            },
          ],
          skipped: [],
          errors: ["provider-secret-error"],
        },
        audit: [],
        authStatus: "authenticated: true\nprivateKey: wallet-secret\n",
        initShow: "walletMode: server-wallet\ntradingMode: guard\nseedPhrase: wallet-secret\n",
      }),
    });

    const body = JSON.parse(response.body);
    expect(response.statusCode).toBe(200);
    expect(body.executionResult).toMatchObject({
      status: "completed",
      transactionHashCount: 1,
      quoteIdCount: 1,
      pollingIdCount: 1,
      errorCount: 1,
      hasTransactionHashes: true,
      hasQuoteIds: true,
      hasPollingIds: true,
      finalDestinationAmountObserved: true,
          outcomeSummary: expect.objectContaining({
            completedAssetCount: 1,
            failedAssetCount: 1,
            skippedAssetCount: 1,
            receivedAssets: [
              expect.objectContaining({
                chainId: 59144,
            symbol: "ETH",
            amountEvidence: "agent_wallet_terminal",
          }),
        ],
        outcomeCountsByChain: [
          expect.objectContaining({
            chainId: 59144,
            completedAssetCount: 1,
          }),
        ],
      }),
    });
    expect(body.executionResult.outcomeSummary.failedAssets).toEqual([
      expect.objectContaining({
        chainId: 59144,
        symbol: "FAIL",
        reason: "MetaMask Agent Wallet did not complete this operation.",
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain("finalDestinationAmountRaw");
    expect(body.executionResult.outcomeSummary.skippedAssets).toEqual([
      expect.objectContaining({
        chainId: 59144,
        symbol: "SKIP",
        reason: "MetaMask Agent Wallet could not return an executable quote for this asset.",
      }),
    ]);
    expect(body.executionResult).not.toHaveProperty("transactionHashes");
    expect(body.executionResult).not.toHaveProperty("agentWalletQuoteIds");
    expect(body.executionResult).not.toHaveProperty("pollingIds");
    expect(body.executionResult).not.toHaveProperty("errors");
    expect(body).not.toHaveProperty("authStatus");
    expect(body).not.toHaveProperty("initShow");
    expect(body.agentWallet).toMatchObject({
      authenticated: true,
      walletMode: "server-wallet",
      tradingMode: "guard",
      executionReady: true,
    });
    expect(response.body).not.toContain("sync-quote-secret");
    expect(response.body).not.toContain("sync-poll-secret");
    expect(response.body).not.toContain("provider-secret-error");
    expect(response.body).not.toContain("0x55555555");
    expect(response.body).not.toContain("wallet-secret");
    expect(response.body).not.toContain("hunter2");
    expect(response.body).not.toContain("stderr");
    expect(response.body).not.toContain("provider request");
    expect(response.body).not.toContain("calldata");
    expect(response.body).not.toContain("privateKey");
    expect(response.body).not.toContain("seedPhrase");
  });

  it("passes the active token registry hash to synchronous execute runners", async () => {
    const registryHash = "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53";
    const jobStore = new InMemorySweepJobStore(() => 100);
    const previewIntentToken = createPreviewToken("e".repeat(64), registryHash);
    let receivedTokenRegistryHash = "";

    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/execute",
      body: {
        ...sweepBody(),
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      tokenRegistryMetadata: {
        sourcePath: "config/token-registry.json",
        sha256: registryHash,
        tokenCount: 0,
        signature: { verified: false },
      },
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      runSweepPipeline: async (parsed) => {
        receivedTokenRegistryHash = parsed.tokenRegistryHash ?? "";
        return {
          ...fakeSweepPipelineResult(),
          mode: "execute" as const,
          execute: true,
        };
      },
    });

    expect(response.statusCode).toBe(200);
    expect(receivedTokenRegistryHash).toBe(registryHash);
    expect(jobStore.findByPreviewIntentHash(previewIntentTokenHash(previewIntentToken))).toMatchObject({
      tokenRegistryHash: registryHash,
    });
  });

  it("marks reserved synchronous execute jobs failed when the runner rejects", async () => {
    const jobStore = new InMemorySweepJobStore(() => 100);
    const previewIntentToken = createPreviewToken();

    const response = await handleHttpRequest({
      method: "POST",
      path: "/sweeps/execute",
      body: {
        ...sweepBody(),
        previewIntentToken,
        consent: "EXECUTE_REAL_SWAPS",
      },
      tokenRegistry: [],
      jobStore,
      previewIntentSecret: "test-secret",
      nowUnixSeconds: 1_000,
      env: sqliteExecutionEnv,
      runSweepPipeline: async () => {
        throw new SweepDustError(
          "MetaMask Agent Wallet is not ready for automated execution",
          "AGENT_WALLET_NOT_READY",
        );
      },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
    });
    expect(jobStore.findByPreviewIntentHash(previewIntentTokenHash(previewIntentToken))).toMatchObject({
      status: "failed",
      errors: ["AGENT_WALLET_NOT_READY"],
    });
  });
});

function sweepBody(): SweepPipelineSettings {
  return {
    sweepMode: "single-destination",
    sourceChainIds: [59144],
    destinationChainId: 59144,
    destinationToken: "native",
    destinationSymbol: "ETH",
    minDustUsdPerToken: "0",
    maxDustUsdPerToken: "5",
    minNetProfitUsd: "0",
    maxTotalSweepUsd: "10000",
    maxGasAndFeesUsd: "3",
    allowUneconomicSwaps: true,
    slippagePercent: "5",
    maxSlippagePercent: "5",
  };
}

function skillSweepDustConsent(_registryHash: string, _previewHash: string): Record<string, unknown> {
  return {
    action: "SWEEP_DUST",
    executionBoundary: "metamask-agent-wallet",
    executionProvider: "metamask-agent-wallet",
    sweepMode: "single-destination",
    sourceChainIds: [59144],
    destinationChainId: 59144,
    destinationToken: "native",
    destinationSymbol: "ETH",
    maxTotalSweepUsd: "10000",
    maxDustUsdPerToken: "5",
    maxFeePerOperationUsd: "3",
    allowUneconomicSwaps: true,
    slippagePercent: "5",
    maxSlippagePercent: "5",
    quoteStrategy: [],
    nativeGasReserveUsd: "0.50",
    adaptiveMode: "safe-only",
    cleanupCostUsd: "0",
    requiredConsent: "EXECUTE_REAL_SWAPS",
  };
}

function createPreviewToken(
  previewHash = "e".repeat(64),
  tokenRegistryHash?: string,
  serverInstanceId = processPreviewIntentServerInstanceId,
  settings = { ...sweepBody(), maxTotalSweepUsd: "10000" },
): string {
  return createPreviewIntent({
    settings,
    previewHash,
    ...(tokenRegistryHash ? { tokenRegistryHash } : {}),
    nowUnixSeconds: 1_000,
    secret: "test-secret",
    serverInstanceId,
  }).token;
}

function createPreviewTokenWithoutPreviewHash(): string {
  return createPreviewIntent({
    settings: { ...sweepBody(), maxTotalSweepUsd: "10000" },
    nowUnixSeconds: 1_000,
    secret: "test-secret",
    serverInstanceId: processPreviewIntentServerInstanceId,
  }).token;
}

function contentionSensitiveAgentWallet() {
  let inFlight = 0;
  const run = async <T>(value: T): Promise<T> => {
    if (inFlight > 0) {
      throw new Error("concurrent mm command");
    }
    inFlight += 1;
    await Promise.resolve();
    inFlight -= 1;
    return value;
  };
  return {
    walletAddress: async () => run("0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress),
    authStatus: async () => run("authenticated: true\n"),
    initShow: async () => run("walletMode: server-wallet\ntradingMode: guard\n"),
  };
}

function expectJavaScriptToParse(source: string): void {
  expect(() => new Function(source)).not.toThrow();
}

function fakeSweepPipelineResult(): SweepPipelineResult {
  const user = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress;
  return {
    mode: "quote" as const,
    execute: false,
    preview: {
      userAccount: user,
      destination: { chainId: 59144, symbol: "ETH" },
      policyScope: {
        sweepMode: "single-destination",
        sourceChainIds: [59144],
        nativeGasFundingChainIds: [59144],
        destinationChainId: 59144,
        destinationSymbol: "ETH",
        executableProvider: "metamask-agent-wallet",
        quoteStrategy: [],
        allowedTokens: [],
      },
      guardModePolicy: {
        recommendedOutflowLimitUsd: "23",
        tokenRecipientAllowlistAddress: user,
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set Guard Mode outflow limit.",
      },
      totals: {
        grossUsd: "0",
        estimatedFeesUsd: "0",
        feeBreakdown: {
          reportingMode: "agent_wallet_aggregate_only",
          aggregateRouteFeesUsd: "0",
          sweepDustServiceFeeUsd: "0",
          metamaskServiceFeeUsd: null,
          networkAndBridgeFeesUsd: null,
        },
        expectedNetUsd: "0",
        expectedCleanupCostUsd: "0",
        expectedDestinationAmountRaw: "0",
        minDestinationAmountRaw: "0",
      },
      steps: [],
      skipped: [],
    },
    policy: {
      sweepMode: "single-destination",
      userAccount: user,
      recipient: user,
      sourceChainIds: [59144],
      nativeGasFundingChainIds: [59144],
      destinationChainId: 59144,
      destinationAsset: "native" as const,
      destinationSymbol: "ETH",
      tokenPermissions: [],
      routerPermissions: [],
      bridgePermissions: [],
      maxTotalSweepUsd: "20",
      maxGasAndFeesUsd: "3",
      minNetProfitUsd: "0",
      expiry: {
        validAfterUnixSeconds: 1_000,
        validUntilUnixSeconds: 4_600,
        maxExecutions: 1,
      },
    },
    balances: [],
    plan: {
      policy: {
        sweepMode: "single-destination",
        userAccount: user,
        recipient: user,
        sourceChainIds: [59144],
        nativeGasFundingChainIds: [59144],
        destinationChainId: 59144,
        destinationAsset: "native" as const,
        destinationSymbol: "ETH",
        tokenPermissions: [],
        routerPermissions: [],
        bridgePermissions: [],
        maxTotalSweepUsd: "20",
        maxGasAndFeesUsd: "3",
        minNetProfitUsd: "0",
        expiry: {
          validAfterUnixSeconds: 1_000,
          validUntilUnixSeconds: 4_600,
          maxExecutions: 1,
        },
      },
      steps: [],
      skipped: [],
      expectedDestinationAmountRaw: 0n,
      expectedNetProfitUsd: "0",
    },
  };
}

function selectableSweepPipelineResult(): SweepPipelineResult {
  const base = fakeSweepPipelineResult();
  const token = "0x1789E0043623282D5DCC7F213D703C6D8BAfBB04" as HexAddress;
  const balance = {
    chainId: 59144,
    token,
    symbol: "DUST",
    decimals: 6,
    balanceRaw: 1_000_000n,
    humanAmount: "1",
    usdValue: "1",
    isDust: true,
  };
  return {
    ...base,
    balances: [balance],
    plan: {
      ...base.plan,
      steps: [{
        type: "swap",
        chainId: 59144,
        balance,
        quote: {
          provider: "metamask-agent-wallet",
          chainId: 59144,
          sellToken: token,
          sellSymbol: "DUST",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: 1_000_000n,
          sellAmountHuman: "1",
          minBuyAmountRaw: 9n,
          estimatedFeesUsd: "0.01",
          valueRaw: 10n,
          estimatedGasRaw: 21_000n,
          expiresAtUnixSeconds: 1_600,
          agentWalletQuoteId: "selection-test-private-quote",
          raw: "private selection quote",
        },
      }],
    },
  };
}

function selectableNativeBridgeSweepPipelineResult(): SweepPipelineResult {
  const base = fakeSweepPipelineResult();
  return {
    ...base,
    plan: {
      ...base.plan,
      steps: [{
        type: "native_bridge",
        sourceChainId: 59144,
        destinationChainId: 8453,
        fromSymbol: "ETH",
        toSymbol: "ETH",
        amountHuman: "0.01",
        estimatedUsdValue: "20",
        quote: {
          provider: "metamask-agent-wallet",
          chainId: 59144,
          sellToken: "native",
          sellSymbol: "ETH",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: 10_000_000_000_000_000n,
          sellAmountHuman: "0.01",
          minBuyAmountRaw: 9_000_000_000_000_000n,
          estimatedFeesUsd: "0.05",
          valueRaw: 9_500_000_000_000_000n,
          estimatedGasRaw: 21_000n,
          expiresAtUnixSeconds: 1_600,
          agentWalletQuoteId: "native-selection-private-quote",
          raw: "private native selection quote",
        },
      }],
    },
  };
}

function doctorV6CapabilityHelp(args: string[]): { stdout: string; stderr: string; exitCode: number } {
  const command = args.filter((arg) => arg !== "--help").join(" ");
  const definitions: Record<string, { usage: string; flags: string[] }> = {
    "swap execute": {
      usage: "mm swap execute --quote-id <id> [--wallet-timeout <seconds>]",
      flags: ["--quote-id", "--wallet-timeout"],
    },
    "wallet requests watch": {
      usage: "mm wallet requests watch <polling-id> [--wallet-timeout <seconds>]",
      flags: ["--wallet-timeout"],
    },
    "swap status": {
      usage: "mm swap status --quote-id <id>",
      flags: ["--quote-id"],
    },
    "swap quote": {
      usage: "mm swap quote --from <token> --to <token> --amount <amount> --from-chain-id <chain-id> "
        + "[--to-chain-id <chain-id>] [--slippage <percent>] [--strategy <strategy>] [--all-quotes]",
      flags: [
        "--from",
        "--to",
        "--amount",
        "--from-chain-id",
        "--to-chain-id",
        "--slippage",
        "--strategy",
        "--all-quotes",
      ],
    },
    transfer: {
      usage: "mm transfer --to <address> --amount <value> --chain-id <id> --token <asset> "
        + "[--wallet-timeout <seconds>]",
      flags: ["--to", "--amount", "--chain-id", "--token", "--wallet-timeout"],
    },
  };
  const definition = definitions[command];
  if (!definition) {
    return { stdout: "", stderr: "unexpected capability command", exitCode: 1 };
  }
  return {
    stdout: JSON.stringify({
      ok: true,
      data: {
        command: {
          id: command,
          usage: definition.usage,
          flags: definition.flags.map((long) => ({ long })),
        },
        globalFlags: [{ long: "--toon" }],
      },
    }),
    stderr: "",
    exitCode: 0,
  };
}
