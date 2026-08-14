import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  formatLiveReadonlyPreviewBenchmarkSummary,
  formatLocalPreviewBenchmarkSummary,
  runLiveReadonlyPreviewBenchmark,
  runLocalPreviewBenchmark,
  summarizePreviewBenchmarkScenario,
} from "../src/cli/previewBenchmark.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("local Preview benchmark", () => {
  it.each([
    ["local", "--help"],
    ["local", "-h"],
    ["live-readonly", "--help"],
    ["live-readonly", "-h"],
  ] as const)("prints %s help for %s before provider or wallet access", (scope, helpFlag) => {
    const repositoryRoot = process.cwd();
    const safeCwd = mkdtempSync(join(tmpdir(), "sweep-preview-benchmark-help-"));
    const result = spawnSync(process.execPath, [
      resolve(repositoryRoot, "node_modules/tsx/dist/cli.mjs"),
      resolve(repositoryRoot, "src/previewBenchmark.ts"),
      ...(scope === "live-readonly" ? ["--live-readonly"] : []),
      helpFlag,
    ], {
      cwd: safeCwd,
      env: safeTestEnv({
        MM_CLI_PATH: "C:\\definitely-missing\\mm.cmd",
      }),
      encoding: "utf8",
      timeout: 5_000,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      `Usage: npm.cmd run preview:benchmark-${scope === "local" ? "local" : "live-readonly"}`,
    );
    expect(result.stdout).toContain("--summary-only");
    expect(result.stdout).not.toContain("\"scope\"");
    expect(result.stdout).not.toContain("walletDiagnostics");
  });

  it("computes nearest-rank P50/P95 and budget status deterministically", () => {
    expect(summarizePreviewBenchmarkScenario({
      assetCount: 10,
      durationsMs: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      executableCount: 10,
      blockedCount: 0,
      p95BudgetMs: 99,
    })).toEqual({
      assetCount: 10,
      sampleCount: 10,
      p50Ms: 50,
      p95Ms: 100,
      minMs: 10,
      maxMs: 100,
      executableCount: 10,
      blockedCount: 0,
      p95BudgetMs: 99,
      budgetStatus: "warn",
    });
  });

  it("runs full local Preview fixtures for 1, 10, and 50 assets without execution", async () => {
    const report = await runLocalPreviewBenchmark({
      assetCounts: [1, 10, 50],
      samples: 2,
      warmupSamples: 0,
    });

    expect(report).toMatchObject({
      ok: true,
      scope: "local-fixture",
      includesNetworkLatency: false,
      includesAgentWalletBackendLatency: false,
      scenarios: [
        { assetCount: 1, sampleCount: 2, executableCount: 1, blockedCount: 0 },
        { assetCount: 10, sampleCount: 2, executableCount: 10, blockedCount: 0 },
        { assetCount: 50, sampleCount: 2, executableCount: 50, blockedCount: 0 },
      ],
    });
    expect(JSON.stringify(report)).not.toContain("quoteId");
    expect(JSON.stringify(report)).not.toContain("0x");
  });

  it("formats local benchmark summary without verbose timing arrays or handles", async () => {
    const report = await runLocalPreviewBenchmark({
      assetCounts: [1, 10],
      samples: 2,
      warmupSamples: 0,
    });
    const summary = formatLocalPreviewBenchmarkSummary(report);

    expect(summary).toEqual({
      ok: true,
      scope: "local-fixture",
      execute: false,
      sampleCount: 2,
      warmupSamples: 0,
      allWithinBudget: true,
      scenarios: [
        expect.objectContaining({ assetCount: 1, budgetStatus: "pass", executableCount: 1 }),
        expect.objectContaining({ assetCount: 10, budgetStatus: "pass", executableCount: 10 }),
      ],
      redacted: true,
    });
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("minMs");
    expect(serialized).not.toContain("maxMs");
    expect(serialized).not.toContain("quote");
    expect(serialized).not.toContain("0x");
  });

  it("rejects missing timing samples", () => {
    expect(() => summarizePreviewBenchmarkScenario({
      assetCount: 1,
      durationsMs: [],
      executableCount: 1,
      blockedCount: 0,
      p95BudgetMs: 250,
    })).toThrow("durationsMs");
  });

  it("summarizes live-provider Preview latency without exposing wallet or quote data", async () => {
    const timestamps = [0, 100, 100, 300, 300, 600];
    let timestampIndex = 0;
    let calls = 0;
    const report = await runLiveReadonlyPreviewBenchmark({
      samples: 2,
      warmupSamples: 1,
      nowMilliseconds: () => timestamps[timestampIndex++]!,
      runSample: async () => {
        calls += 1;
        return {
          ok: true,
          generatedAtUnixSeconds: 1_000,
          walletDiagnostics: {
            activeAgentWalletReadOnlyConsent: true,
          },
          scenarios: [{
            id: "live-readonly-custom-route",
            status: calls === 2 ? "partial" : "pass",
            summary: {
              execute: false,
              supportedChainCount: 9,
              successfulChainCount: calls === 2 ? 8 : 9,
              balanceCount: calls,
              executableStepCount: calls - 1,
              previewHash: "secret-preview-hash",
              tokenRegistryHash: "secret-registry-hash",
              tokenSymbols: ["PRIVATE"],
              quoteId: "secret-quote-id",
            },
          }],
        };
      },
    });

    expect(report).toEqual({
      ok: false,
      scope: "live-readonly-provider",
      execute: false,
      includesNetworkLatency: true,
      includesAgentWalletBackendLatency: true,
      warmupSamples: 1,
      sampleCount: 2,
      p50Ms: 200,
      p95Ms: 300,
      minMs: 200,
      maxMs: 300,
      passCount: 1,
      partialCount: 1,
      failCount: 0,
      timeoutCount: 0,
      observed: {
        supportedChainCountMin: 9,
        supportedChainCountMax: 9,
        successfulChainCountMin: 8,
        successfulChainCountMax: 9,
        balanceCountMin: 2,
        balanceCountMax: 3,
        executableStepCountMin: 1,
        executableStepCountMax: 2,
      },
    });
    expect(JSON.stringify(report)).not.toContain("0x");
    expect(JSON.stringify(report)).not.toContain("Hash");
    expect(JSON.stringify(report)).not.toContain("quote");
    expect(calls).toBe(3);
  });

  it("formats live benchmark summary without wallet, quote, or registry internals", async () => {
    const report = await runLiveReadonlyPreviewBenchmark({
      samples: 1,
      warmupSamples: 0,
      nowMilliseconds: (() => {
        const values = [100, 250];
        return () => values.shift()!;
      })(),
      runSample: async () => ({
        ok: true,
        generatedAtUnixSeconds: 1_000,
        walletDiagnostics: {
          activeAgentWalletReadOnlyConsent: true,
        },
        scenarios: [{
          id: "live-readonly-custom-route",
          status: "pass",
          summary: {
            execute: false,
            supportedChainCount: 9,
            successfulChainCount: 9,
            balanceCount: 7,
            executableStepCount: 3,
            previewHash: "secret-preview-hash",
            tokenRegistryHash: "secret-registry-hash",
            quoteId: "secret-quote-id",
          },
        }],
      }),
    });
    const summary = formatLiveReadonlyPreviewBenchmarkSummary(report);

    expect(summary).toEqual({
      ok: true,
      scope: "live-readonly-provider",
      execute: false,
      sampleCount: 1,
      warmupSamples: 0,
      p50Ms: 150,
      p95Ms: 150,
      passCount: 1,
      partialCount: 0,
      failCount: 0,
      timeoutCount: 0,
      observed: {
        supportedChainCountMin: 9,
        supportedChainCountMax: 9,
        executableStepCountMin: 3,
        executableStepCountMax: 3,
      },
      redacted: true,
    });
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("0x");
    expect(serialized).not.toContain("Hash");
    expect(serialized).not.toContain("quote");
    expect(serialized).not.toContain("balanceCount");
  });

  it("rejects a live benchmark sample that is not read-only", async () => {
    await expect(runLiveReadonlyPreviewBenchmark({
      samples: 1,
      warmupSamples: 0,
      runSample: async () => ({
        ok: true,
        generatedAtUnixSeconds: 1_000,
        scenarios: [{
          id: "unsafe",
          status: "pass",
          summary: { execute: true },
        }],
      }),
    })).rejects.toThrow("read-only");
  });

  it("counts an early read-only provider failure without requiring unavailable counters", async () => {
    const report = await runLiveReadonlyPreviewBenchmark({
      samples: 1,
      warmupSamples: 0,
      nowMilliseconds: (() => {
        const values = [10, 25];
        return () => values.shift()!;
      })(),
      runSample: async () => ({
        ok: false,
        generatedAtUnixSeconds: 1_000,
        scenarios: [{
          id: "live-readonly-custom-route",
          status: "fail",
          summary: {
            execute: false,
            supportedChainCount: 1,
            code: "AGENT_WALLET_NOT_READY",
          },
        }],
      }),
    });

    expect(report).toMatchObject({
      ok: false,
      sampleCount: 1,
      failCount: 1,
      p50Ms: 15,
      observed: {
        supportedChainCountMin: 1,
        successfulChainCountMin: 0,
        balanceCountMin: 0,
        executableStepCountMin: 0,
      },
    });
    expect(JSON.stringify(report)).not.toContain("AGENT_WALLET_NOT_READY");
  });

  it("derives successful chains for a passing single-route summary that omits the counter", async () => {
    const report = await runLiveReadonlyPreviewBenchmark({
      samples: 1,
      warmupSamples: 0,
      runSample: async () => ({
        ok: true,
        generatedAtUnixSeconds: 1_000,
        scenarios: [{
          id: "live-readonly-custom-route",
          status: "pass",
          summary: {
            execute: false,
            supportedChainCount: 1,
            balanceCount: 6,
            executableStepCount: 0,
          },
        }],
      }),
    });

    expect(report.observed).toMatchObject({
      supportedChainCountMin: 1,
      successfulChainCountMin: 1,
      successfulChainCountMax: 1,
    });
  });
});
