import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("safe preview summary script", () => {
  it.each([false, true])("sanitizes the child environment (progress timing: %s)", (progressTiming) => {
    const childScript = [
      "const forbidden = ['MM_PASSWORD', 'MM_MNEMONIC', 'SWEEP_DUST_API_TOKEN', 'SWEEP_DUST_GOPLUS_API_TOKEN', 'SWEEP_DUST_PREVIEW_INTENT_SECRET', 'UNRELATED_APP_SECRET'];",
      "console.error(JSON.stringify({ stage: 'inventory', completedSourceChainCount: 1, totalSourceChainCount: 1 }));",
      "console.log(JSON.stringify({",
      "  summary: {",
      "    sweepMode: process.env.SWEEP_DUST_RISK_MODE,",
      "    requestedChainCount: process.env.LANG === 'safe-preview-locale' ? 1 : 0,",
      "    completedChainCount: process.env.SWEEP_DUST_LIVE_READONLY_MAX_DUST_USD === '37' ? 1 : 0,",
      "    failedChainCount: forbidden.filter((key) => process.env[key] !== undefined).length,",
      "    uncoveredChainCount: process.env.UNRELATED_PREVIEW_SETTING === undefined ? 0 : 1,",
      "    executableStepCount: 0,",
      "    blockedCount: 0,",
      "    fees: { estimatedTotalUsd: '0', maxAllowedPerOperationUsd: '1', sweepDustServiceFeeUsd: '0' },",
      "  },",
      "  assets: { totalCount: process.env.MM_CLI_PATH === 'safe-mm-cli' ? 1 : 0, defaultSelectedCount: 0, groups: [] },",
      "}));",
    ].join("\n");
    const output = execFileSync(process.execPath, [
      "scripts/safe-preview-summary.mjs",
      ...(progressTiming ? ["--progress-timing"] : []),
      "--",
      process.execPath,
      "-e",
      childScript,
    ], {
      encoding: "utf8",
      env: safeTestEnv({
        LANG: "safe-preview-locale",
        MM_CLI_PATH: "safe-mm-cli",
        SWEEP_DUST_LIVE_READONLY_MAX_DUST_USD: "37",
        SWEEP_DUST_RISK_MODE: "safe-only",
        MM_PASSWORD: "wallet-password-must-not-reach-preview-child",
        MM_MNEMONIC: "wallet-mnemonic-must-not-reach-preview-child",
        SWEEP_DUST_API_TOKEN: "api-token-must-not-reach-preview-child",
        SWEEP_DUST_GOPLUS_API_TOKEN: "provider-token-must-not-reach-preview-child",
        SWEEP_DUST_PREVIEW_INTENT_SECRET: "preview-secret-must-not-reach-preview-child",
        UNRELATED_APP_SECRET: "unrelated-secret-must-not-reach-preview-child",
        UNRELATED_PREVIEW_SETTING: "unreviewed-setting-must-not-reach-preview-child",
      }),
    });
    const parsed = JSON.parse(output);

    expect(parsed).toMatchObject({
      sweepMode: "safe-only",
      requestedChainCount: 1,
      completedChainCount: 1,
      failedChainCount: 0,
      uncoveredChainCount: 0,
      assetTotalCount: 1,
    });
    if (progressTiming) {
      expect(parsed).toMatchObject({
        exitCode: 0,
        progressTiming: {
          inventory: {
            eventCount: 1,
            completedSourceChainCount: 1,
            totalSourceChainCount: 1,
          },
        },
      });
    }
  });

  it("prints aggregate counts without leaking raw preview identifiers", () => {
    const rawPreview = {
      summary: {
        sweepMode: "single-destination",
        destinationChainId: 8453,
        executableStepCount: 1,
        blockedCount: 1,
        fees: {
          estimatedTotalUsd: "0.12",
          maxAllowedPerOperationUsd: "1",
          sweepDustServiceFeeUsd: "0",
          rawProviderFee: "quote-secret",
        },
        expectedResult: "Executable dust will be consolidated without exposing quote-secret.",
        recommendedAction: "Review selected assets.",
        topSkipReasons: [{ diagnosticCode: "no_quote_route_unsupported", count: 1 }],
      },
      assets: {
        totalCount: 2,
        defaultSelectedCount: 1,
        groups: [
          {
            assets: [
              {
                status: "executable",
                selected: true,
                token: "0x00000000000000000000000000000000000000aa",
                quoteId: "quote-secret",
              },
              {
                status: "blocked",
                selected: false,
                token: "0x00000000000000000000000000000000000000bb",
                reason: "raw diagnostics that must stay private",
              },
            ],
          },
        ],
      },
    };
    const output = execFileSync(process.execPath, [
      "scripts/safe-preview-summary.mjs",
      "--",
      process.execPath,
      "-e",
      `console.log(${JSON.stringify(JSON.stringify(rawPreview))})`,
    ], { encoding: "utf8", env: safeTestEnv() });

    expect(JSON.parse(output)).toEqual({
      ok: true,
      sweepMode: "single-destination",
      hasDestinationChain: true,
      executableStepCount: 1,
      blockedCount: 1,
      blockedDiagnosticDetails: null,
      blockedReasonGroups: null,
      assetTotalCount: 2,
      defaultSelectedCount: 1,
      selectedExecutableCount: 1,
      selectedBlockedCount: 0,
      unselectedBlockedCount: 1,
      recommendedActionPresent: true,
      expectedResultPresent: true,
      estimatedFeeTotalUsd: "0.12",
      maxFeePerOperationUsd: "1",
      sweepDustServiceFeeUsd: "0",
      topSkipReasons: [{ diagnosticCode: "no_quote_route_unsupported", count: 1 }],
    });
    expect(output).not.toContain("quote-secret");
    expect(output).not.toContain("Executable dust");
    expect(output).not.toContain("rawProviderFee");
    expect(output).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(output).not.toContain("0x00000000000000000000000000000000000000bb");
    expect(output).not.toContain("raw diagnostics");
  });

  it("sanitizes blocked diagnostics and keeps large previews aggregate-only", () => {
    const output = execFileSync(process.execPath, [
      "scripts/safe-preview-summary.mjs",
      "--",
      process.execPath,
      "tests/fixtures/fake-large-unsafe-preview.mjs",
    ], { encoding: "utf8", env: safeTestEnv() });
    const parsed = JSON.parse(output);

    expect(parsed.assetTotalCount).toBe(60);
    expect(parsed.selectedExecutableCount).toBe(10);
    expect(parsed.selectedBlockedCount).toBe(20);
    expect(parsed.unselectedBlockedCount).toBe(20);
    expect(parsed.blockedDiagnosticDetails).toEqual({
      agentWalletQuoteParseShape: {
        "networkFee.object.keys.amount_symbol": 2,
        "unsafe-payload-key.object.keys.unsafe-payload-key": 1,
      },
      noQuote: {
        agentWalletNetworkFeeAmountValidationFailed: 2,
      },
    });
    expect(parsed.blockedReasonGroups).toEqual({ noQuote: 40 });
    expect(output.length).toBeLessThan(1800);
    expect(output).not.toContain("quote-secret");
    expect(output).not.toContain("tokenAddress");
    expect(output).not.toContain("calldata");
    expect(output).not.toContain("rawDiagnostics");
    expect(output).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(output).not.toContain("raw diagnostics");
  });
});
