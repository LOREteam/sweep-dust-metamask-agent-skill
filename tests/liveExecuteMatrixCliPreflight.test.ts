import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { safeTestEnv } from "./helpers/safeTestEnv.js";

const repositoryRoot = process.cwd();
const safeCliCwd = mkdtempSync(join(tmpdir(), "sweep-live-execute-preflight-"));
const tsxCliPath = resolve(repositoryRoot, "node_modules/tsx/dist/cli.mjs");
const liveExecuteCliPath = resolve(repositoryRoot, "src/liveExecuteMatrix.ts");

describe("live execute CLI preflight", () => {
  it.each(["--help", "-h"])(
    "prints help for %s without creating an Agent Wallet adapter or entering the execute harness",
    (helpFlag) => {
      const result = spawnSync(process.execPath, [
        tsxCliPath,
        liveExecuteCliPath,
        helpFlag,
      ], {
        cwd: safeCliCwd,
        env: safeTestEnv({
          MM_CLI_PATH: "C:\\definitely-missing\\mm.cmd",
          SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
        }),
        encoding: "utf8",
        timeout: 5_000,
      });

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("Usage: npm.cmd run e2e:live-execute");
      expect(result.stdout).toContain("--preflight-only");
      expect(result.stdout).toContain("--summary-only");
      expect(result.stdout).not.toContain("live-execute-preflight");
      expect(result.stdout).not.toContain("EXECUTE_REAL_SWAPS");
    },
  );

  it("reports live-execute readiness without invoking the execute harness", () => {
    const result = spawnSync(process.execPath, [
      tsxCliPath,
      liveExecuteCliPath,
      "--preflight-only",
    ], {
      cwd: safeCliCwd,
      env: safeTestEnv({
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "DO_NOT_EXECUTE",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "8453,59144",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "a".repeat(64),
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "b".repeat(64),
        SWEEP_DUST_LIVE_EXECUTE_MIN_DUST_USD: "0.1",
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "25",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
        SWEEP_DUST_LIVE_EXECUTE_MAX_OPERATION_COUNT: "1",
        SWEEP_DUST_LIVE_EXECUTE_NATIVE_GAS_RESERVE_USD: "1",
        SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD: "0",
        SWEEP_DUST_RISK_MODE: "include-unknown",
        SWEEP_DUST_ALLOW_UNECONOMIC_SWAPS: "true",
        MM_CLI_PATH: "C:\\definitely-missing\\mm.cmd",
      }),
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    const body = JSON.parse(result.stdout);
    expect(body).toMatchObject({
      ok: false,
      mode: "live-execute-preflight",
      execute: false,
      route: {
        sourceChainIds: [8453, 59144],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
      },
      caps: {
        minDustUsd: "0.1",
        maxDustUsd: "25",
        maxFeePerOperationUsd: "1",
        maxOperationCount: "1",
        nativeReserveUsd: "1",
        minNetUsd: "0",
        riskMode: "include-unknown",
        allowUneconomicSwaps: "true",
      },
      hashes: {
        previewHash: "a".repeat(64),
        tokenRegistryHash: "b".repeat(64),
      },
      live: expect.objectContaining({
        ready: false,
      }),
    });
    expect(JSON.stringify(body)).not.toContain("DO_NOT_EXECUTE");
  });

  it("reports compact live-execute preflight without internal binding hashes", () => {
    const result = spawnSync(process.execPath, [
      tsxCliPath,
      liveExecuteCliPath,
      "--preflight-only",
      "--summary-only",
    ], {
      cwd: safeCliCwd,
      env: safeTestEnv({
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "DO_NOT_EXECUTE",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "8453,59144",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "59144",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "a".repeat(64),
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "b".repeat(64),
        SWEEP_DUST_LIVE_EXECUTE_MIN_DUST_USD: "0.1",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
        MM_CLI_PATH: "C:\\definitely-missing\\mm.cmd",
      }),
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    const body = JSON.parse(result.stdout);
    expect(body).toMatchObject({
      ok: false,
      mode: "live-execute-preflight",
      execute: false,
      route: {
        sweepMode: "single-destination",
        sourceChainCount: 2,
        destinationChainId: 59144,
        destinationSymbol: "ETH",
      },
      capCount: expect.any(Number),
      bindingChecks: {
        previewHashPresent: true,
        tokenRegistryHashPresent: true,
      },
      live: expect.objectContaining({
        ready: false,
        checkStatus: expect.any(String),
      }),
    });
    const serialized = JSON.stringify(body);
    expect(body.capCount).toBeGreaterThanOrEqual(2);
    expect(serialized).not.toContain("previewHash\":\"");
    expect(serialized).not.toContain("tokenRegistryHash\":\"");
    expect(serialized).not.toContain("a".repeat(64));
    expect(serialized).not.toContain("b".repeat(64));
    expect(serialized).not.toContain("DO_NOT_EXECUTE");
    expect(serialized).not.toContain("sourceChainIds");
    expect(serialized).not.toContain("details");
  });

  it("guides missing compact bindings through the local session instead of env/hash entry", () => {
    const result = spawnSync(process.execPath, [
      tsxCliPath,
      liveExecuteCliPath,
      "--preflight-only",
      "--summary-only",
    ], {
      cwd: safeCliCwd,
      env: safeTestEnv({
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "DO_NOT_EXECUTE",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "42161",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
        MM_CLI_PATH: "C:\\definitely-missing\\mm.cmd",
      }),
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    const body = JSON.parse(result.stdout);
    expect(body).toMatchObject({
      ok: false,
      execute: false,
      bindingChecks: {
        previewHashPresent: false,
        tokenRegistryHashPresent: false,
      },
      recommendedAction: "Create a fresh Preview in the local Skill/UI session, then approve that exact Preview before execute.",
    });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("previewHash\":\"");
    expect(serialized).not.toContain("tokenRegistryHash\":\"");
    expect(serialized).not.toContain("SWEEP_DUST_");
    expect(serialized).not.toContain(".env");
    expect(serialized).not.toContain("DO_NOT_EXECUTE");
  });

  it("reports per-chain-native preflight route without destination fields", () => {
    const result = spawnSync(process.execPath, [
      tsxCliPath,
      liveExecuteCliPath,
      "--preflight-only",
    ], {
      cwd: safeCliCwd,
      env: safeTestEnv({
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "DO_NOT_EXECUTE",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "8453,59144",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "a".repeat(64),
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "b".repeat(64),
        SWEEP_DUST_LIVE_EXECUTE_MIN_DUST_USD: "0.1",
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "25",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
        SWEEP_DUST_LIVE_EXECUTE_NATIVE_GAS_RESERVE_USD: "1",
        SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD: "0",
        SWEEP_DUST_RISK_MODE: "include-unknown",
        MM_CLI_PATH: "C:\\definitely-missing\\mm.cmd",
      }),
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    const body = JSON.parse(result.stdout);
    expect(body.route).toEqual({
      sweepMode: "per-chain-native",
      sourceChainIds: [8453, 59144],
    });
    expect(JSON.stringify(body.route)).not.toContain("destinationChainId");
    expect(JSON.stringify(body.route)).not.toContain("destinationSymbol");
    expect(JSON.stringify(body)).not.toContain("DO_NOT_EXECUTE");
  });
});
