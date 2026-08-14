import { describe, expect, it } from "vitest";

import { buildCliInventoryParityReport } from "../src/cli/inventoryParity.js";
import type { SweepPipelineResult, SweepPipelineSettings } from "../src/service/sweepPipeline.js";

describe("buildCliInventoryParityReport", () => {
  it("returns redacted aggregate inventory parity for read-only demo output", () => {
    const result = {
      mode: "quote",
      execute: false,
      inventoryStats: {
        agentWalletInventoryCount: 4,
        agentWalletErc20Count: 3,
        agentWalletNativeCount: 1,
      },
      balances: [{}, {}],
      preview: {
        steps: [{}],
        skipped: [
          {
            chainId: 8453,
            token: "0x00000000000000000000000000000000000000aa",
            symbol: "SCAM",
            code: "risk",
            reason: "GoPlus blacklist risk with quoteId=q-secret pollingId=p-secret calldata=0xdeadbeef transactionHash=0x1111222233334444555566667777888899990000111122223333444455556666",
            diagnosticCode: "risk_not_executable",
            quoteId: "q-secret",
            pollingId: "p-secret",
            transactionHash: "0x1111222233334444555566667777888899990000111122223333444455556666",
            calldata: "0xdeadbeef",
            providerPayload: { route: "raw-provider-route" },
          },
          {
            chainId: 8453,
            token: "0x00000000000000000000000000000000000000bb",
            symbol: "RAW",
            code: "policy",
            reason: "Token raw balance is unavailable after read-only balance resolution",
            diagnosticCode: "balance_raw_unavailable",
          },
        ],
      },
    } as unknown as SweepPipelineResult;
    const settings = {
      sourceChainIds: [59144, 8453],
      destinationChainId: 10,
      destinationSymbol: "ETH",
    } as SweepPipelineSettings;

    const report = buildCliInventoryParityReport({ result, settings });

    expect(report).toMatchObject({
      mode: "inventory-parity",
      execute: false,
      sourceChainIds: [59144, 8453],
      destinationChainId: 10,
      destinationSymbol: "ETH",
      inventoryStatsAvailable: true,
      inventoryParity: {
        agentWalletInventoryCount: 4,
        agentWalletErc20Count: 3,
        agentWalletNativeCount: 1,
        previewBalanceCount: 2,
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
        blockedReasonExplanations: [
          expect.objectContaining({
            group: "unsafeGoPlus",
            count: 1,
            nextAction: expect.stringContaining("fresh preview"),
          }),
          expect.objectContaining({
            group: "rawBalanceUnavailable",
            count: 1,
            explanation: expect.stringContaining("exact spendable amount"),
          }),
        ],
        redacted: true,
      },
    });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(serialized).not.toContain("SCAM");
    expect(serialized).not.toContain("q-secret");
    expect(serialized).not.toContain("p-secret");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(serialized).not.toContain("0x1111222233334444555566667777888899990000111122223333444455556666");
    expect(serialized).not.toContain("raw-provider-route");
  });
});
