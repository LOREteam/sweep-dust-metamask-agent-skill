import { describe, expect, it } from "vitest";

import {
  publicAgentWalletReadiness,
  formatPublicSweepPipelineSummaryOnly,
  publicExecutionOutcomeSummary,
  publicSweepPipelineResult,
  publicSweepExecutionPreview,
  publicSweepPreviewSummary,
  publicSweepExecutionResult,
  publicExecutionEvidence,
} from "../src/output/executionPresenter.js";
import type { SweepExecutionResult } from "../src/domain/types.js";
import type { SweepPreview } from "../src/output/sweepPresenter.js";

describe("formatPublicSweepPipelineSummaryOnly", () => {
  it("keeps ordinary CLI Preview aggregate-only", () => {
    const output = formatPublicSweepPipelineSummaryOnly({
      previewSummary: {
        sweepMode: "single-destination",
        destination: { chainId: 59144, token: "native", symbol: "ETH" },
        sourceChainIds: [8453],
        totalDustUsd: "1",
        estimatedFeesUsd: "0.02",
        expectedNetUsd: "0.98",
        cleanupCostUsd: "0",
        expectedResult: "Expected destination effect.",
        executableStepCount: 1,
        skippedCount: 4,
        executionGroupCount: 1,
        topSkipReasons: [{ diagnosticCode: "policy", count: 4 }],
        summaryLimit: { includedStepCount: 0, includedSkippedAssetCount: 0, maxTopSkipReasons: 5 },
        redacted: true,
      },
      preview: {
        totals: { feeBreakdown: aggregateFeeBreakdown("0.02") },
      },
      balances: [{ token: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }],
    } as never);

    expect(output).toEqual({
      mode: "preview",
      sweepMode: "single-destination",
      destination: "ETH on selected destination chain",
      executableOperations: 1,
      skippedGroups: 1,
      fees: { estimatedTotalUsd: "0.02", serviceFeeUsd: "0" },
      expectedResult: "Expected destination effect.",
    });
    expect(JSON.stringify(output)).not.toContain("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  });
});

function aggregateFeeBreakdown(aggregateRouteFeesUsd: string): SweepPreview["totals"]["feeBreakdown"] {
  return {
    reportingMode: "agent_wallet_aggregate_only",
    aggregateRouteFeesUsd,
    sweepDustServiceFeeUsd: "0",
    metamaskServiceFeeUsd: null,
    networkAndBridgeFeesUsd: null,
  };
}

describe("executionPresenter", () => {
  it("does not treat pending Agent Wallet identifiers as completion evidence", () => {
    const result: SweepExecutionResult = {
      status: "partially_completed",
      transactionHashes: [],
      userOperationHashes: [],
      agentWalletQuoteIds: ["quote-secret"],
      pollingIds: ["poll-secret"],
      skipped: [],
      errors: [],
      executionStateUncertain: true,
    };

    expect(publicSweepExecutionResult(result)).toMatchObject({
      status: "partially_completed",
      completionEvidence: "none",
      independentFinalityVerified: false,
      quoteIdCount: 1,
      pollingIdCount: 1,
      hasQuoteIds: true,
      hasPollingIds: true,
      executionStateUncertain: true,
    });
    expect(publicExecutionEvidence("completed", 0)).toEqual({
      completionEvidence: "agent_wallet_terminal",
      independentFinalityVerified: false,
    });
    expect(publicExecutionEvidence("completed", 1)).toEqual({
      completionEvidence: "transaction_hash_observed",
      independentFinalityVerified: false,
    });
  });

  it("treats observed user operation hashes as non-finality evidence only", () => {
    const result: SweepExecutionResult = {
      status: "partially_completed",
      transactionHashes: [],
      userOperationHashes: [("0x" + "1".repeat(64)) as `0x${string}`],
      agentWalletQuoteIds: ["quote-secret"],
      pollingIds: ["poll-secret"],
      skipped: [],
      errors: [],
      executionStateUncertain: true,
    };

    const publicResult = publicSweepExecutionResult(result);

    expect(publicResult).toMatchObject({
      status: "partially_completed",
      completionEvidence: "user_operation_hash_observed",
      independentFinalityVerified: false,
      userOperationHashCount: 1,
      hasUserOperationHashes: true,
      executionStateUncertain: true,
    });
    expect(publicResult.completionEvidence).not.toBe("agent_wallet_terminal");
    expect(JSON.stringify(publicResult)).not.toContain("quote-secret");
    expect(JSON.stringify(publicResult)).not.toContain("poll-secret");
  });

  it("summarizes Agent Wallet readiness without returning raw diagnostics", () => {
    const summary = publicAgentWalletReadiness({
      authStatus: "authenticated: true\nprivateKey: wallet-secret\n",
      initShow: "walletMode: server-wallet\ntradingMode: guard\nseedPhrase: wallet-secret\n",
    });
    const serialized = JSON.stringify(summary);

    expect(summary).toEqual({
      authenticated: true,
      walletMode: "server-wallet",
      tradingMode: "guard",
      mnemonicEncrypted: false,
      runtimeUnlockConfigured: false,
      executionBoundary: "guard-mode",
      executionReady: true,
      blockers: [],
    });
    expect(serialized).not.toContain("wallet-secret");
    expect(serialized).not.toContain("privateKey");
    expect(serialized).not.toContain("seedPhrase");
  });

  it("summarizes reviewed data-wrapped readiness without nested diagnostics", () => {
    const summary = publicAgentWalletReadiness({
      authStatus: "ok: true\ndata:\n  authenticated: true\n  summary:\n    signedInAs: private-user\n",
      initShow: "ok: true\ndata:\n  walletMode: server-wallet\n  tradingMode: guard\n",
    });

    expect(summary).toEqual({
      authenticated: true,
      walletMode: "server-wallet",
      tradingMode: "guard",
      mnemonicEncrypted: false,
      runtimeUnlockConfigured: false,
      executionBoundary: "guard-mode",
      executionReady: true,
      blockers: [],
    });
    expect(JSON.stringify(summary)).not.toContain("private-user");
  });

  it("fails readiness closed when critical Agent Wallet fields are duplicated", () => {
    expect(publicAgentWalletReadiness({
      authStatus: "authenticated: false\nauthenticated: true\n",
      initShow: "walletMode: byok\nwalletMode: server-wallet\ntradingMode: guard\n",
    })).toMatchObject({
      authenticated: false,
      walletMode: "unknown",
      tradingMode: "unknown",
      executionReady: false,
    });
  });

  it("reports encrypted BYOK readiness without exposing the runtime password", () => {
    const summary = publicAgentWalletReadiness({
      authStatus: "authenticated: true\n",
      initShow: "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
      env: {
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        MM_PASSWORD: "runtime-password-must-not-appear",
      },
    });

    expect(summary).toMatchObject({
      walletMode: "byok",
      mnemonicEncrypted: true,
      runtimeUnlockConfigured: true,
      executionReady: true,
    });
    expect(JSON.stringify(summary)).not.toContain("runtime-password-must-not-appear");
  });

  it("summarizes execution results without wallet execution identifiers", () => {
    const result: SweepExecutionResult = {
      status: "partially_completed",
      transactionHashes: [("0x" + "1".repeat(64)) as `0x${string}`],
      userOperationHashes: [("0x" + "2".repeat(64)) as `0x${string}`],
      agentWalletQuoteIds: ["quote-secret"],
      pollingIds: ["poll-secret"],
      finalDestinationAmountRaw: 123n,
      assetOutcomes: [
        {
          status: "completed",
          chainId: 59144,
          symbol: "DUST",
          stepType: "swap",
          targetChainId: 59144,
          targetSymbol: "ETH",
          estimatedUsdValue: "1.25",
          estimatedFeesUsd: "0.02",
        },
        {
          status: "failed",
          chainId: 8453,
          symbol: "MEME",
          stepType: "bridge",
          targetChainId: 59144,
          targetSymbol: "ETH",
          estimatedUsdValue: "2",
          estimatedFeesUsd: "0.03",
          reasonCode: "agent_wallet_execution_failed",
        },
        {
          status: "submitted",
          chainId: 8453,
          symbol: "WAIT",
          stepType: "swap",
          targetChainId: 8453,
          targetSymbol: "ETH",
          estimatedUsdValue: "0.75",
          estimatedFeesUsd: "0.01",
          reasonCode: "awaiting_mfa",
          reason: "awaiting_mfa raw pollingId poll-secret quoteId quote-secret",
        },
        {
          status: "skipped",
          chainId: 1,
          symbol: "SCAM",
          reasonCode: "unsafe_token",
          reason: "privateKey quote-secret raw secret",
        },
      ],
      skipped: [
        {
          chainId: 59144,
          token: "0x0000000000000000000000000000000000000001",
          symbol: "DUST",
          code: "policy",
          reason: "skipped",
        },
      ],
      errors: ["provider-secret-error"],
      executionStateUncertain: false,
      executionGroupTotalCount: 2,
      executionGroupCompletedCount: 1,
      executionGroupFailedCount: 1,
      executionGroupRemainingCount: 0,
    };

    const publicResult = publicSweepExecutionResult(result);
    const serialized = JSON.stringify(publicResult, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    );

    expect(publicResult).toMatchObject({
      status: "partially_completed",
      completionEvidence: "transaction_hash_observed",
      independentFinalityVerified: false,
      transactionHashCount: 1,
      userOperationHashCount: 1,
      quoteIdCount: 1,
      pollingIdCount: 1,
      skippedCount: 1,
      errorCount: 1,
      hasTransactionHashes: true,
      hasUserOperationHashes: true,
      hasQuoteIds: true,
      hasPollingIds: true,
      executionStateUncertain: false,
      executionGroupTotalCount: 2,
      executionGroupCompletedCount: 1,
      executionGroupFailedCount: 1,
      executionGroupRemainingCount: 0,
      finalDestinationAmountObserved: true,
      outcomeSummary: {
        assetOutcomeCount: 4,
        completedAssetCount: 1,
        submittedAssetCount: 1,
        failedAssetCount: 1,
        skippedAssetCount: 1,
        summaryLimit: {
          maxOutcomeRows: 20,
          includedOutcomeCount: 4,
          outcomeOmittedCount: 0,
          submittedAssetOmittedCount: 0,
          failedAssetOmittedCount: 0,
          skippedAssetOmittedCount: 0,
        },
        receivedAssets: [
          {
            chainId: 59144,
            symbol: "ETH",
            completedOperationCount: 1,
            estimatedSourceUsd: "1.25",
            amountEvidence: "agent_wallet_terminal",
          },
        ],
        estimatedFeeUsdByChain: [
          { chainId: 8453, estimatedFeesUsd: "0.04" },
          { chainId: 59144, estimatedFeesUsd: "0.02" },
        ],
        outcomeCountsByChain: [
          {
            chainId: 1,
            completedAssetCount: 0,
            submittedAssetCount: 0,
            failedAssetCount: 0,
            skippedAssetCount: 1,
          },
          {
            chainId: 8453,
            completedAssetCount: 0,
            submittedAssetCount: 1,
            failedAssetCount: 1,
            skippedAssetCount: 0,
          },
          {
            chainId: 59144,
            completedAssetCount: 1,
            submittedAssetCount: 0,
            failedAssetCount: 0,
            skippedAssetCount: 0,
          },
        ],
        submittedAssets: [
          {
            chainId: 8453,
            symbol: "WAIT",
            reasonCode: "awaiting_mfa",
            reason: "MetaMask is waiting for MFA approval; this operation is not completed yet.",
          },
        ],
        failedAssets: [
          {
            chainId: 8453,
            symbol: "MEME",
            reasonCode: "agent_wallet_execution_failed",
          },
        ],
        skippedAssets: [
          {
            chainId: 1,
            symbol: "SCAM",
            reasonCode: "unsafe_token",
          },
        ],
        outcomes: [
          expect.objectContaining({
            status: "completed",
            chainId: 59144,
            symbol: "DUST",
            targetChainId: 59144,
            targetSymbol: "ETH",
          }),
          expect.objectContaining({
            status: "failed",
            chainId: 8453,
            symbol: "MEME",
            reasonCode: "agent_wallet_execution_failed",
          }),
          expect.objectContaining({
            status: "submitted",
            chainId: 8453,
            symbol: "WAIT",
            reasonCode: "awaiting_mfa",
          }),
          expect.objectContaining({
            status: "skipped",
            chainId: 1,
            symbol: "SCAM",
            reasonCode: "unsafe_token",
          }),
        ],
      },
    });
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("poll-secret");
    expect(serialized).not.toContain("provider-secret-error");
    expect(publicResult.outcomeSummary?.receivedAssets).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ symbol: "WAIT" })]),
    );
    expect(publicResult.outcomeSummary?.receivedAssets).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ symbol: "MEME" })]),
    );
    expect(serialized).not.toContain("0x11111111");
    expect(serialized).not.toContain("privateKey");
    expect(serialized).not.toContain("raw secret");
    expect(serialized).not.toContain("123");
  });

  it("bounds large public execution outcome samples while preserving aggregate counts", () => {
    const outcomes = Array.from({ length: 65 }, (_, index) => ({
      status: index % 3 === 0 ? "submitted" as const : index % 3 === 1 ? "failed" as const : "skipped" as const,
      chainId: 59144,
      symbol: `TOK${index}`,
      stepType: "swap" as const,
      targetChainId: 59144,
      targetSymbol: "ETH",
      estimatedUsdValue: "1",
      estimatedFeesUsd: "0.01",
      reasonCode: index % 3 === 0 ? "pending" : index % 3 === 1 ? "agent_wallet_execution_failed" : "risk_not_executable",
      reason: `raw quoteId quote-secret-${index} pollingId poll-secret-${index}`,
    }));

    const summary = publicExecutionOutcomeSummary(outcomes);
    const serialized = JSON.stringify(summary);

    expect(summary).toMatchObject({
      assetOutcomeCount: 65,
      submittedAssetCount: 22,
      failedAssetCount: 22,
      skippedAssetCount: 21,
      summaryLimit: {
        maxOutcomeRows: 20,
        includedOutcomeCount: 20,
        outcomeOmittedCount: 45,
        submittedAssetOmittedCount: 2,
        failedAssetOmittedCount: 2,
        skippedAssetOmittedCount: 1,
      },
    });
    expect(summary.outcomes).toHaveLength(20);
    expect(summary.submittedAssets).toHaveLength(20);
    expect(summary.failedAssets).toHaveLength(20);
    expect(summary.skippedAssets).toHaveLength(20);
    expect(serialized).not.toContain("TOK64");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("poll-secret");
    expect(serialized).not.toContain("raw quoteId");
  });

  it("replaces technical asset outcome reasons with user-facing text", () => {
    const summary = publicExecutionOutcomeSummary([
      {
        status: "failed",
        chainId: 8453,
        symbol: "DUST",
        reasonCode: "raw_balance_changed",
        reason: "Token raw balance changed after balanceOf check quoteId=quote-secret",
      },
      {
        status: "failed",
        chainId: 59144,
        symbol: "MEME",
        reasonCode: "agent_wallet_execution_failed",
        reason: "stderr provider request failed with quote-secret",
      },
      {
        status: "skipped",
        chainId: 1,
        symbol: "SCAM",
        reasonCode: "risk_not_executable",
        reason: "privateKey raw diagnostic should not leak",
      },
      {
        status: "skipped",
        chainId: 42161,
        symbol: "OLD",
        reason: "balanceOf unavailable after read-only RPC",
      },
    ]);
    const serialized = JSON.stringify(summary);

    expect(summary.failedAssets).toEqual([
      {
        chainId: 8453,
        symbol: "DUST",
        reasonCode: "raw_balance_changed",
        reason: "Wallet balance changed after Preview. Run a fresh Preview before retrying.",
      },
      {
        chainId: 59144,
        symbol: "MEME",
        reasonCode: "agent_wallet_execution_failed",
        reason: "MetaMask Agent Wallet did not complete this operation.",
      },
    ]);
    expect(summary.skippedAssets).toEqual([
      {
        chainId: 1,
        symbol: "SCAM",
        reasonCode: "risk_not_executable",
        reason: "Token safety checks marked this asset unsafe for execution.",
      },
      {
        chainId: 42161,
        symbol: "OLD",
        reasonCode: "skipped",
      },
    ]);
    expect(serialized).not.toContain("raw balance");
    expect(serialized).not.toContain("balanceOf");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("privateKey");
    expect(serialized).not.toContain("stderr");
    expect(serialized).not.toContain("provider request");
  });

  it("does not expose unknown raw asset outcome reason codes", () => {
    const summary = publicExecutionOutcomeSummary([
      {
        status: "failed",
        chainId: 8453,
        symbol: "DUST",
        reasonCode: "raw quoteId quote-secret calldata 0xdeadbeef private key hunter2",
        reason: "stderr quoteId quote-secret calldata 0xdeadbeef private key hunter2",
      },
      {
        status: "submitted",
        chainId: 59144,
        symbol: "WAIT",
        reasonCode: "raw pollingId poll-secret quoteId quote-secret",
        reason: "stdout pollingId poll-secret quoteId quote-secret",
      },
      {
        status: "completed",
        chainId: 42161,
        symbol: "DONE",
        reasonCode: "raw calldata 0xdeadbeef private key hunter2",
        reason: "stdout calldata 0xdeadbeef private key hunter2",
      },
      {
        status: "skipped",
        chainId: 1,
        symbol: "SAFE",
        reasonCode: "no_quote_route_unsupported",
        reason: "quoteId quote-secret route unsupported",
      },
    ]);
    const serialized = JSON.stringify(summary);

    expect(summary.failedAssets[0]).toEqual({
      chainId: 8453,
      symbol: "DUST",
      reasonCode: "failed",
    });
    expect(summary.submittedAssets[0]).toEqual({
      chainId: 59144,
      symbol: "WAIT",
      reasonCode: "submitted",
    });
    expect(summary.outcomes.find((outcome) => outcome.symbol === "DONE")).toEqual({
      status: "completed",
      chainId: 42161,
      symbol: "DONE",
    });
    expect(summary.outcomes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        status: "skipped",
        chainId: 1,
        symbol: "SAFE",
        reasonCode: "no_quote_route_unsupported",
        reason: "MetaMask Agent Wallet could not return an executable quote for this asset.",
      }),
    ]));
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("poll-secret");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("private key");
    expect(serialized).not.toContain("raw quoteId");
    expect(serialized).not.toContain("raw calldata");
  });

  it("maps destination reconciliation failures to bounded user-facing reasons", () => {
    const summary = publicExecutionOutcomeSummary([
      {
        status: "failed",
        chainId: 42161,
        symbol: "ARB",
        reasonCode: "destination_balance_baseline_unavailable",
        reason: "raw destination provider request quoteId quote-secret",
      },
      {
        status: "failed",
        chainId: 8453,
        symbol: "USDC",
        reasonCode: "post_execution_destination_balance_unavailable",
        reason: "raw destination balance pollingId poll-secret",
      },
      {
        status: "failed",
        chainId: 59144,
        symbol: "DUST",
        reasonCode: "post_execution_destination_balance_not_increased",
        reason: "raw balance unchanged calldata 0xdeadbeef",
      },
    ]);
    const serialized = JSON.stringify(summary);

    expect(summary.failedAssets).toEqual([
      {
        chainId: 42161,
        symbol: "ARB",
        reasonCode: "destination_balance_precheck_unavailable",
        reason: "The destination balance could not be checked before submission. No operation was submitted.",
      },
      {
        chainId: 8453,
        symbol: "USDC",
        reasonCode: "destination_balance_verification_unavailable",
        reason: "MetaMask reported completion, but the destination balance could not be checked. Check status again; do not resubmit yet.",
      },
      {
        chainId: 59144,
        symbol: "DUST",
        reasonCode: "destination_funds_not_confirmed",
        reason: "MetaMask reported completion, but destination funds were not confirmed. Check status again; do not resubmit yet.",
      },
    ]);
    expect(serialized).not.toContain("destination_balance_baseline_unavailable");
    expect(serialized).not.toContain("post_execution_destination_balance");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("poll-secret");
    expect(serialized).not.toContain("0xdeadbeef");
  });

  it("redacts unsafe asset outcome symbols and decimal fields from public summaries", () => {
    const summary = publicExecutionOutcomeSummary([
      {
        status: "completed",
        chainId: 59144,
        symbol: "0x1111111111111111111111111111111111111111",
        targetSymbol: "quoteId-secret",
        estimatedUsdValue: "raw balance 1 quoteId quote-secret",
        estimatedFeesUsd: "0xdeadbeef",
      },
      {
        status: "failed",
        chainId: 8453,
        symbol: "SAFE",
        targetSymbol: "ETH",
        estimatedUsdValue: "1.25",
        estimatedFeesUsd: "0.02",
      },
    ]);
    const serialized = JSON.stringify(summary);

    expect(serialized).not.toContain("0x1111111111111111111111111111111111111111");
    expect(serialized).not.toContain("quoteId-secret");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(summary.outcomes[0]).toMatchObject({
      status: "completed",
      symbol: "UNKNOWN",
      targetSymbol: "UNKNOWN",
    });
    expect(summary.outcomes[0]).not.toHaveProperty("estimatedUsdValue");
    expect(summary.outcomes[0]).not.toHaveProperty("estimatedFeesUsd");
    expect(summary.receivedAssets).toEqual([
      {
        chainId: 59144,
        symbol: "UNKNOWN",
        completedOperationCount: 1,
        estimatedSourceUsd: "0",
        amountEvidence: "agent_wallet_terminal",
      },
    ]);
    expect(summary.estimatedFeeUsdByChain).toEqual([
      { chainId: 8453, estimatedFeesUsd: "0.02" },
    ]);
  });

  it("surfaces native gas top-up readiness guidance without treating partial state as terminal evidence", () => {
    const result: SweepExecutionResult = {
      status: "partially_completed",
      transactionHashes: [],
      userOperationHashes: [],
      agentWalletQuoteIds: [],
      pollingIds: [],
      skipped: [],
      errors: ["native_gas_top_up_not_ready", "provider-secret-error"],
    };

    const publicResult = publicSweepExecutionResult(result);
    const serialized = JSON.stringify(publicResult);

    expect(publicResult).toMatchObject({
      completionEvidence: "none",
      independentFinalityVerified: false,
      errorCount: 2,
      needsAttention: true,
      recoveryAction: "inspect_audit",
      recoveryHint:
        "Native gas top-up was submitted, but the target-chain reserve was not visible yet. Inspect the audit log, wait for the bridged native gas to arrive, rerun Preview, then start a new sweep job.",
    });
    expect(serialized).not.toContain("native_gas_top_up_not_ready");
    expect(serialized).not.toContain("provider-secret-error");
  });

  it("does not report terminal evidence for partial pending results without hashes", () => {
    const publicResult = publicSweepExecutionResult({
      status: "partially_completed",
      transactionHashes: [],
      userOperationHashes: [],
      agentWalletQuoteIds: ["quote-secret"],
      pollingIds: ["poll-secret"],
      skipped: [],
      errors: [],
      assetOutcomes: [{
        status: "submitted",
        chainId: 8453,
        symbol: "DUST",
        stepType: "swap",
        targetChainId: 8453,
        targetSymbol: "ETH",
        estimatedUsdValue: "1",
        estimatedFeesUsd: "0.01",
      }],
    });

    expect(publicResult).toMatchObject({
      status: "partially_completed",
      completionEvidence: "none",
      independentFinalityVerified: false,
      transactionHashCount: 0,
      pollingIdCount: 1,
      outcomeSummary: expect.objectContaining({
        completedAssetCount: 0,
        submittedAssetCount: 1,
        submittedAssets: [
          {
            chainId: 8453,
            symbol: "DUST",
            reasonCode: "submitted",
          },
        ],
      }),
    });
  });

  it.each(["pending", "broadcasted"] as const)(
    "summarizes submitted %s outcomes as not completed without raw reason leakage",
    (reasonCode) => {
      const publicResult = publicSweepExecutionResult({
        status: "partially_completed",
        transactionHashes: [],
        userOperationHashes: [],
        agentWalletQuoteIds: ["quote-secret"],
        pollingIds: ["poll-secret"],
        skipped: [],
        errors: [],
        assetOutcomes: [{
          status: "submitted",
          chainId: 8453,
          symbol: "DUST",
          stepType: "swap",
          targetChainId: 8453,
          targetSymbol: "ETH",
          estimatedUsdValue: "1",
          estimatedFeesUsd: "0.01",
          reasonCode,
          reason: `stdout quoteId quote-secret pollingId poll-secret ${reasonCode}`,
        }],
      });
      const serialized = JSON.stringify(publicResult);

      expect(publicResult).toMatchObject({
        completionEvidence: "none",
        outcomeSummary: expect.objectContaining({
          completedAssetCount: 0,
          submittedAssetCount: 1,
          receivedAssets: [],
          submittedAssets: [
            {
              chainId: 8453,
              symbol: "DUST",
              reasonCode,
              reason: "MetaMask Agent Wallet submitted this operation, but it is not completed yet.",
            },
          ],
        }),
      });
      expect(serialized).not.toContain("quote-secret");
      expect(serialized).not.toContain("poll-secret");
      expect(serialized).not.toContain("stdout");
    },
  );

  it("keeps asset-level pending state visible even when hash evidence exists", () => {
    const publicResult = publicSweepExecutionResult({
      status: "partially_completed",
      transactionHashes: [("0x" + "1".repeat(64)) as `0x${string}`],
      userOperationHashes: [],
      agentWalletQuoteIds: ["quote-secret"],
      pollingIds: ["poll-secret"],
      skipped: [],
      errors: [],
      assetOutcomes: [{
        status: "submitted",
        chainId: 8453,
        symbol: "DUST",
        stepType: "swap",
        targetChainId: 8453,
        targetSymbol: "ETH",
        estimatedUsdValue: "1",
        estimatedFeesUsd: "0.01",
        reasonCode: "pending",
        reason: "raw tx 0x1111111111111111111111111111111111111111111111111111111111111111 quoteId quote-secret",
      }],
    });
    const serialized = JSON.stringify(publicResult);

    expect(publicResult).toMatchObject({
      status: "partially_completed",
      completionEvidence: "transaction_hash_observed",
      independentFinalityVerified: false,
      transactionHashCount: 1,
      outcomeSummary: expect.objectContaining({
        completedAssetCount: 0,
        submittedAssetCount: 1,
        receivedAssets: [],
        outcomeCountsByChain: [
          {
            chainId: 8453,
            completedAssetCount: 0,
            submittedAssetCount: 1,
            failedAssetCount: 0,
            skippedAssetCount: 0,
          },
        ],
        submittedAssets: [
          {
            chainId: 8453,
            symbol: "DUST",
            reasonCode: "pending",
            reason: "MetaMask Agent Wallet submitted this operation, but it is not completed yet.",
          },
        ],
      }),
    });
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("poll-secret");
    expect(serialized).not.toContain("0x111111");
  });

  it("reports no completion evidence for a failed result without chain identifiers", () => {
    const publicResult = publicSweepExecutionResult({
      status: "failed",
      transactionHashes: [],
      userOperationHashes: [],
      agentWalletQuoteIds: [],
      pollingIds: [],
      skipped: [],
      errors: ["agent_wallet_execution_failed"],
    });

    expect(publicResult).toMatchObject({
      completionEvidence: "none",
      independentFinalityVerified: false,
    });
  });

  it("removes quote handles and raw route ids from execute previews", () => {
    const preview: SweepPreview = {
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      destination: { chainId: 59144, symbol: "ETH" },
      policyScope: {
        sweepMode: "single-destination",
        sourceChainIds: [59144],
        nativeGasFundingChainIds: [59144],
        destinationChainId: 59144,
        destinationToken: "native",
        destinationSymbol: "ETH",
        executableProvider: "metamask-agent-wallet",
        quoteStrategy: [],
        allowedTokens: [],
      },
      guardModePolicy: {
        recommendedOutflowLimitUsd: "10",
        tokenRecipientAllowlistAddress: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set Guard Mode policy.",
      },
      totals: {
        grossUsd: "1",
        estimatedFeesUsd: "0.01",
        feeBreakdown: aggregateFeeBreakdown("0.01"),
        expectedNetUsd: "0.99",
        expectedCleanupCostUsd: "0",
        expectedDestinationAmountRaw: "10",
        minDestinationAmountRaw: "9",
      },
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
          quoteId: "quote-secret",
          provider: "metamask-agent-wallet",
          raw: "raw quote-secret",
        },
      ],
      skipped: [],
    };

    const publicPreview = publicSweepExecutionPreview(preview);
    const serialized = JSON.stringify(publicPreview);

    expect(publicPreview).toMatchObject({
      userAccount: "connected-wallet",
      sourceAddressFingerprint: "0xee61…8354",
    });
    expect(publicPreview.steps[0]).not.toHaveProperty("quoteId");
    expect(publicPreview.steps[0]).not.toHaveProperty("raw");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain(preview.userAccount);
  });

  it("keeps public Preview summaries bounded for wallets with many tokens", () => {
    const makeAddress = (index: number): `0x${string}` =>
      `0x${index.toString(16).padStart(40, "0")}`;
    const preview: SweepPreview = {
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      destination: { chainId: 59144, symbol: "ETH" },
      policyScope: {
        sweepMode: "single-destination",
        sourceChainIds: [59144, 8453, 42161],
        nativeGasFundingChainIds: [59144, 8453, 42161],
        destinationChainId: 59144,
        destinationToken: "native",
        destinationSymbol: "ETH",
        executableProvider: "metamask-agent-wallet",
        quoteStrategy: [],
        allowedTokens: Array.from({ length: 60 }, (_item, index) => ({
          chainId: 59144,
          token: makeAddress(index + 1),
          symbol: `DUST${index}`,
          maxUsdValue: "1",
        })),
      },
      guardModePolicy: {
        recommendedOutflowLimitUsd: "60",
        tokenRecipientAllowlistAddress: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set Guard Mode policy.",
      },
      totals: {
        grossUsd: "55",
        estimatedFeesUsd: "0.55",
        feeBreakdown: aggregateFeeBreakdown("0.55"),
        expectedNetUsd: "54.45",
        expectedCleanupCostUsd: "0",
        expectedDestinationAmountRaw: "550",
        minDestinationAmountRaw: "500",
      },
      executionGroups: [{
        id: "group-1",
        sourceChainId: 59144,
        destinationChainId: 59144,
        stepIndexes: Array.from({ length: 55 }, (_item, index) => index),
        stepCount: 55,
        tokenStepCount: 55,
        gasTopUpStepCount: 0,
        nativeBridgeStepCount: 0,
        batchCandidateStepCount: 55,
        batchStatus: "ready_when_supported",
        currentExecutionMode: "sequential",
      }],
      steps: Array.from({ length: 55 }, (_item, index) => ({
        admission: "AUTO_ELIGIBLE" as const,
        type: "swap" as const,
        chainId: 59144,
        sellSymbol: `DUST${index}`,
        sellAmountHuman: "1",
        estimatedUsdValue: "1",
        buySymbol: "ETH",
        expectedBuyAmountRaw: "10",
        minBuyAmountRaw: "9",
        estimatedFeesUsd: "0.01",
        requiresApproval: false,
        quoteId: `quote-secret-${index}`,
        provider: "metamask-agent-wallet" as const,
        raw: `raw calldata quote-secret-${index} ${makeAddress(index + 1)}`,
      })),
      skipped: Array.from({ length: 55 }, (_item, index) => ({
        chainId: index % 2 === 0 ? 8453 : 42161,
        token: makeAddress(index + 101),
        symbol: `BLOCK${index}`,
        code: index % 2 === 0 ? "no_quote" as const : "policy" as const,
        diagnosticCode: index % 2 === 0 ? "no_quote_agent_wallet_quote_expired" as const : "policy_fee_cap" as const,
        admission: "TECHNICALLY_UNAVAILABLE" as const,
        reason: `raw diagnostic quote-secret-${index} calldata ${makeAddress(index + 101)}`,
      })),
    };

    const summary = publicSweepPreviewSummary(preview);
    const serialized = JSON.stringify(summary);

    expect(summary).toMatchObject({
      sweepMode: "single-destination",
      destination: { chainId: 59144, token: "native", symbol: "ETH" },
      executableStepCount: 55,
      skippedCount: 55,
      executionGroupCount: 1,
      cleanupCostUsd: "0",
      summaryLimit: {
        includedStepCount: 0,
        includedSkippedAssetCount: 0,
        maxTopSkipReasons: 5,
      },
      redacted: true,
    });
    expect(summary.topSkipReasons).toEqual([
      { diagnosticCode: "no_quote_agent_wallet_quote_expired", count: 28 },
      { diagnosticCode: "policy_fee_cap", count: 27 },
    ]);
    expect(serialized.length).toBeLessThan(900);
    expect(serialized).toContain("\"summaryLimit\"");
    expect(summary).not.toHaveProperty("steps");
    expect(summary).not.toHaveProperty("skipped");
    expect(summary).not.toHaveProperty("policyScope");
    expect(summary).not.toHaveProperty("userAccount");
    expect(summary).not.toHaveProperty("sourceAddressFingerprint");
    expect(summary).not.toHaveProperty("previewHash");
    expect(summary).not.toHaveProperty("tokenRegistryHash");
    expect(summary).not.toHaveProperty("serviceFee");
    expect(summary).not.toHaveProperty("env");
    expect(summary).not.toHaveProperty("MM_HOME");
    expect(summary).not.toHaveProperty("MM_CLI_PATH");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("calldata");
    expect(serialized).not.toContain("previewHash");
    expect(serialized).not.toContain("tokenRegistryHash");
    expect(serialized).not.toContain("MM_HOME");
    expect(serialized).not.toContain("MM_CLI_PATH");
    expect(serialized).not.toContain("0xee6168555e90c11d3db3033cfe31b8ed76b88354");
    expect(serialized).not.toContain("0xee61…8354");
    expect(serialized).not.toContain(makeAddress(1));
    expect(serialized).not.toContain(makeAddress(101));
  });

  it("preserves skipped diagnostic codes while redacting wallet identifiers", () => {
    const preview: SweepPreview = {
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      destination: { chainId: 59144, symbol: "ETH" },
      policyScope: {
        sweepMode: "single-destination",
        sourceChainIds: [59144],
        nativeGasFundingChainIds: [59144],
        destinationChainId: 59144,
        destinationToken: "native",
        destinationSymbol: "ETH",
        executableProvider: "metamask-agent-wallet",
        quoteStrategy: [],
        allowedTokens: [],
      },
      guardModePolicy: {
        recommendedOutflowLimitUsd: "10",
        tokenRecipientAllowlistAddress: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set Guard Mode policy.",
      },
      totals: {
        grossUsd: "1",
        estimatedFeesUsd: "0.01",
        feeBreakdown: aggregateFeeBreakdown("0.01"),
        expectedNetUsd: "0.99",
        expectedCleanupCostUsd: "0",
        expectedDestinationAmountRaw: "10",
        minDestinationAmountRaw: "9",
      },
      steps: [],
      skipped: [
        {
          chainId: 59144,
          token: "0x0000000000000000000000000000000000000001",
          symbol: "DUST",
          code: "policy",
          diagnosticCode: "policy_fee_cap",
          admission: "TECHNICALLY_UNAVAILABLE",
          reason: "Adding 0.01 USD fees would exceed the fee cap",
        },
      ],
    };

    const publicPreview = publicSweepExecutionPreview(preview);
    const serialized = JSON.stringify(publicPreview);

    expect(publicPreview.skipped[0]).toMatchObject({
      code: "policy",
      diagnosticCode: "policy_fee_cap",
      tokenFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
    });
    expect(publicPreview.skipped[0]).not.toHaveProperty("token");
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000001");
    expect(serialized).not.toContain("0xee6168555e90c11d3db3033cfe31b8ed76b88354");
  });

  it("replaces technical skipped reasons with user-facing public text", () => {
    const preview: SweepPreview = {
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      destination: { chainId: 8453, symbol: "ETH" },
      policyScope: {
        sweepMode: "per-chain-native",
        sourceChainIds: [8453],
        nativeGasFundingChainIds: [8453],
        executableProvider: "metamask-agent-wallet",
        quoteStrategy: [],
        allowedTokens: [],
      },
      guardModePolicy: {
        recommendedOutflowLimitUsd: "10",
        tokenRecipientAllowlistAddress: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set Guard Mode policy.",
      },
      totals: {
        grossUsd: "1",
        estimatedFeesUsd: "0.01",
        feeBreakdown: aggregateFeeBreakdown("0.01"),
        expectedNetUsd: "0.99",
        expectedCleanupCostUsd: "0",
        expectedDestinationAmountRaw: "10",
        minDestinationAmountRaw: "9",
      },
      steps: [],
      skipped: [
        {
          chainId: 42161,
          token: "0x0000000000000000000000000000000000000001",
          symbol: "USDC",
          code: "unsupported",
          diagnosticCode: "balance_raw_unavailable",
          admission: "TECHNICALLY_UNAVAILABLE",
          reason: "Token raw balance is unavailable after read-only balance resolution: balanceOf unavailable",
        },
        {
          chainId: 8453,
          token: "0x0000000000000000000000000000000000000002",
          symbol: "WARN",
          code: "no_quote",
          diagnosticCode: "no_quote_agent_wallet_security_warning",
          admission: "HARD_BLOCKED",
          reason: "MetaMask Agent Wallet critical security warning for 0x0000000000000000000000000000000000000002 with privateKey quote-secret",
        },
      ],
    };

    const publicPreview = publicSweepExecutionPreview(preview);
    const serialized = JSON.stringify(publicPreview);

    expect(publicPreview.skipped[0]).toMatchObject({
      diagnosticCode: "balance_raw_unavailable",
      reason: "Agent Wallet found this asset, but the exact spendable amount could not be verified.",
    });
    expect(publicPreview.skipped[1]).toMatchObject({
      diagnosticCode: "no_quote_agent_wallet_security_warning",
      reason: "MetaMask Agent Wallet returned a critical security warning for this route.",
    });
    expect(serialized).not.toContain("raw balance");
    expect(serialized).not.toContain("balanceOf");
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000001");
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000002");
    expect(serialized).not.toContain("privateKey");
    expect(serialized).not.toContain("quote-secret");
  });

  it("removes internal plans, quote ids, and raw quote output from pipeline results", () => {
    const result = {
      mode: "quote",
      execute: false,
      preview: {
        userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        destination: { chainId: 59144, symbol: "ETH" },
        policyScope: {
          sweepMode: "single-destination",
          sourceChainIds: [59144],
          nativeGasFundingChainIds: [59144],
          destinationChainId: 59144,
          destinationToken: "native",
          destinationSymbol: "ETH",
          executableProvider: "metamask-agent-wallet",
          quoteStrategy: [],
          allowedTokens: [{
            chainId: 59144,
            token: "0x0000000000000000000000000000000000000001",
            symbol: "DUST",
            maxUsdValue: "1",
          }],
        },
        guardModePolicy: {
          recommendedOutflowLimitUsd: "10",
          tokenRecipientAllowlistAddress: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
          policyTtlSeconds: 3_600,
          validUntilUnixSeconds: 4_600,
          executableProvider: "metamask-agent-wallet",
          executionProvider: "metamask-agent-wallet",
          serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
          message: "Set Guard Mode policy.",
        },
        totals: {
          grossUsd: "1",
          estimatedFeesUsd: "0.01",
          feeBreakdown: aggregateFeeBreakdown("0.01"),
          expectedNetUsd: "0.99",
          expectedDestinationAmountRaw: "10",
          minDestinationAmountRaw: "9",
        },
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
            quoteId: "quote-secret",
            provider: "metamask-agent-wallet",
            raw: "raw quote-secret",
          },
        ],
        skipped: [{
          chainId: 59144,
          token: "0x0000000000000000000000000000000000000001",
          symbol: "DUST",
          code: "policy",
          diagnosticCode: "policy_token_scope",
          admission: "TECHNICALLY_UNAVAILABLE",
          reason: "blocked",
        }],
      },
      policy: {
        sweepMode: "single-destination",
        userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        recipient: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        sourceChainIds: [59144],
        nativeGasFundingChainIds: [59144],
        destinationChainId: 59144,
        destinationAsset: "native",
        destinationSymbol: "ETH",
        tokenPermissions: [{
          chainId: 59144,
          token: "0x0000000000000000000000000000000000000001",
          symbol: "DUST",
          maxAmountRaw: 1n,
          maxUsdValue: "1",
        }],
        routerPermissions: [],
        bridgePermissions: [],
        maxTotalSweepUsd: "10",
        maxGasAndFeesUsd: "1",
        minNetProfitUsd: "0",
        expiry: {
          validAfterUnixSeconds: 1_000,
          validUntilUnixSeconds: 4_600,
          maxExecutions: 1,
        },
      },
      balances: [{
        chainId: 59144,
        token: "0x0000000000000000000000000000000000000001",
        symbol: "DUST",
        decimals: 18,
        rawBalance: 1n,
        humanAmount: "0.000000000000000001",
        usdValue: "1",
        isDust: true,
      }],
      nativeBalances: [{
        chainId: 59144,
        symbol: "ETH",
        amount: "0.1",
        amountRaw: 100000000000000000n,
        usdValue: "100",
        assetId: "eip155:59144/slip44:60",
      }],
      plan: {
        steps: [{ quote: { agentWalletQuoteId: "quote-secret", raw: "raw quote-secret" } }],
      },
      job: {
        sweepId: "sweep-public-job",
        status: "awaiting_mfa",
        quoteIds: ["job-quote-secret"],
        pollingIds: ["job-poll-secret"],
        transactionHashes: [],
        errors: ["job-provider-secret-error"],
      },
    };

    const publicResult = publicSweepPipelineResult(result as never);
    const serialized = JSON.stringify(publicResult);

    expect(publicResult).not.toHaveProperty("plan");
    expect(publicResult.previewSummary).toMatchObject({
      sweepMode: "single-destination",
      destination: { chainId: 59144, token: "native", symbol: "ETH" },
      executableStepCount: 1,
      skippedCount: 1,
      redacted: true,
    });
    expect(publicResult.previewSummary).not.toHaveProperty("steps");
    expect(publicResult.previewSummary).not.toHaveProperty("skipped");
    expect(publicResult.preview.steps[0]).not.toHaveProperty("quoteId");
    expect(publicResult.preview.steps[0]).not.toHaveProperty("raw");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("job-quote-secret");
    expect(serialized).not.toContain("job-poll-secret");
    expect(serialized).not.toContain("job-provider-secret-error");
    expect(serialized).not.toContain("raw quote-secret");
    expect(serialized).not.toContain("0xee6168555e90c11d3db3033cfe31b8ed76b88354");
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000001");
    expect(serialized).not.toContain("eip155:59144/slip44:60");
    expect(publicResult.policy).toMatchObject({
      destinationToken: "native",
      destinationAssetType: "native",
      tokenPermissionCount: 1,
      selectedPreviewValueUsd: "10",
      maxFeePerOperationUsd: "1",
    });
    expect(publicResult.policy).not.toHaveProperty("maxTotalSweepUsd");
    expect(publicResult.policy).not.toHaveProperty("maxGasAndFeesUsd");
    expect(publicResult.balances[0]).not.toHaveProperty("token");
    expect(publicResult.balances[0]).not.toHaveProperty("rawBalance");
    expect(publicResult.nativeBalances?.[0]).not.toHaveProperty("amountRaw");
    expect(publicResult.job).toMatchObject({
      sweepId: "sweep-public-job",
      status: "awaiting_mfa",
      completionEvidence: "none",
      independentFinalityVerified: false,
      quoteIdCount: 1,
      pollingIdCount: 1,
      transactionHashCount: 0,
      errorCount: 1,
    });
    expect(publicResult.job).not.toHaveProperty("quoteIds");
    expect(publicResult.job).not.toHaveProperty("pollingIds");
    expect(publicResult.job).not.toHaveProperty("errors");
  });

  it("omits destination fields from per-chain native public policy", () => {
    const result = {
      mode: "quote",
      execute: false,
      preview: {
        userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        policyScope: {
          sweepMode: "per-chain-native",
          sourceChainIds: [8453, 59144],
          nativeGasFundingChainIds: [8453, 59144],
          executableProvider: "metamask-agent-wallet",
          quoteStrategy: [],
          allowedTokens: [],
        },
        guardModePolicy: {
          recommendedOutflowLimitUsd: "10",
          tokenRecipientAllowlistAddress: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
          policyTtlSeconds: 3_600,
          validUntilUnixSeconds: 4_600,
          executableProvider: "metamask-agent-wallet",
          executionProvider: "metamask-agent-wallet",
          serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
          message: "Set Guard Mode policy.",
        },
        totals: {
          grossUsd: "0",
          estimatedFeesUsd: "0",
          expectedNetUsd: "0",
          expectedDestinationAmountRaw: "0",
          minDestinationAmountRaw: "0",
        },
        steps: [],
        skipped: [],
      },
      policy: {
        userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        recipient: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        sweepMode: "per-chain-native",
        sourceChainIds: [8453, 59144],
        nativeGasFundingChainIds: [8453, 59144],
        tokenPermissions: [],
        routerPermissions: [],
        bridgePermissions: [],
        maxTotalSweepUsd: "10",
        maxGasAndFeesUsd: "1",
        minNetProfitUsd: "0",
        expiry: {
          validAfterUnixSeconds: 1_000,
          validUntilUnixSeconds: 4_600,
          maxExecutions: 1,
        },
      },
      balances: [],
    };

    const publicResult = publicSweepPipelineResult(result as never);

    expect(publicResult.policy).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: [8453, 59144],
      nativeGasFundingChainIds: [8453, 59144],
      selectedPreviewValueUsd: "10",
      maxFeePerOperationUsd: "1",
    });
    expect(publicResult.policy).not.toHaveProperty("maxTotalSweepUsd");
    expect(publicResult.policy).not.toHaveProperty("maxGasAndFeesUsd");
    expect(publicResult.policy).not.toHaveProperty("destinationChainId");
    expect(publicResult.policy).not.toHaveProperty("destinationToken");
    expect(publicResult.policy).not.toHaveProperty("destinationAssetType");
    expect(publicResult.policy).not.toHaveProperty("destinationSymbol");
    expect(JSON.stringify(publicResult)).not.toContain("destinationSymbol");
  });

  it("preserves ERC-20 destinationToken in publicSweepPreviewSummary and publicSweepPolicy", () => {
    const erc20Destination = "0x1789e0043623282d5dcc7f213d703c6d8bafbb04" as const;
    const result = {
      mode: "quote",
      execute: false,
      preview: {
        userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        destination: { chainId: 59144, symbol: "LINEA" },
        policyScope: {
          sweepMode: "single-destination",
          sourceChainIds: [8453, 59144],
          nativeGasFundingChainIds: [8453, 59144],
          destinationChainId: 59144,
          destinationToken: erc20Destination,
          destinationSymbol: "LINEA",
          executableProvider: "metamask-agent-wallet",
          quoteStrategy: [],
          allowedTokens: [],
        },
        guardModePolicy: {
          recommendedOutflowLimitUsd: "10",
          tokenRecipientAllowlistAddress: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
          policyTtlSeconds: 3_600,
          validUntilUnixSeconds: 4_600,
          executableProvider: "metamask-agent-wallet",
          executionProvider: "metamask-agent-wallet",
          serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
          message: "Set Guard Mode policy.",
        },
        totals: {
          grossUsd: "1",
          estimatedFeesUsd: "0.02",
          feeBreakdown: aggregateFeeBreakdown("0.02"),
          expectedNetUsd: "0.98",
          expectedCleanupCostUsd: "0",
          expectedDestinationAmountRaw: "100",
          minDestinationAmountRaw: "99",
        },
        steps: [],
        skipped: [],
      },
      policy: {
        userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        recipient: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        sweepMode: "single-destination",
        sourceChainIds: [8453, 59144],
        nativeGasFundingChainIds: [8453, 59144],
        destinationChainId: 59144,
        destinationAsset: erc20Destination,
        destinationSymbol: "LINEA",
        tokenPermissions: [],
        routerPermissions: [],
        bridgePermissions: [],
        maxTotalSweepUsd: "10",
        maxGasAndFeesUsd: "1",
        minNetProfitUsd: "0",
        expiry: {
          validAfterUnixSeconds: 1_000,
          validUntilUnixSeconds: 4_600,
          maxExecutions: 1,
        },
      },
      balances: [],
    };

    const publicResult = publicSweepPipelineResult(result as never);
    expect(publicResult.previewSummary.destination).toEqual({
      chainId: 59144,
      token: erc20Destination,
      symbol: "LINEA",
    });
    expect(publicResult.policy).toMatchObject({
      destinationChainId: 59144,
      destinationToken: erc20Destination,
      destinationAssetType: "erc20",
      destinationSymbol: "LINEA",
    });

    const previewWithoutDestinationToken = {
      ...result.preview,
      policyScope: {
        ...result.preview.policyScope,
        destinationToken: undefined,
      },
    };
    expect(publicSweepPreviewSummary(previewWithoutDestinationToken as never).destination).toEqual({
      chainId: 59144,
      token: "native",
      symbol: "LINEA",
    });
  });
});
