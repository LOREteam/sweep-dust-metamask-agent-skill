import { describe, expect, it } from "vitest";

import { buildGuardModePolicyNotice } from "../src/guard/guardPolicy.js";
import type { HexAddress, UserSweepRequest } from "../src/domain/types.js";

const userAccount = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress;

describe("buildGuardModePolicyNotice", () => {
  it("recommends a 24h outflow limit based on sweep budget plus fees", () => {
    const notice = buildGuardModePolicyNotice(request({
      maxTotalSweepUsd: "20",
      maxGasAndFeesUsd: "3",
    }));

    expect(notice.recommendedOutflowLimitUsd).toBe("23");
    expect(notice.tokenRecipientAllowlistAddress).toBe(userAccount);
    expect(notice.policyTtlSeconds).toBe(7_200);
    expect(notice.validUntilUnixSeconds).toBe(9_000);
    expect(notice.executableProvider).toBe("metamask-agent-wallet");
    expect(notice.executionProvider).toBe("metamask-agent-wallet");
    expect(notice.serviceFee).toEqual({
      enabled: false,
      bps: "0",
      recipient: null,
      capUsd: "0",
    });
    expect(notice.message).toContain("24h Outflow Limit");
    expect(notice.message).toContain("23 USD");
    expect(notice.message).toContain("Add recipient to allowlist");
    expect(notice.message).toContain("TTL");
    expect(notice.message).toContain("MetaMask Agent Wallet is the only quote and execution provider");
    expect(notice.message).not.toMatch(/Relay|Jumper|Bungee/iu);
    expect(notice.message).toContain(userAccount);
  });

  it("preserves decimal precision when calculating the recommended limit", () => {
    const notice = buildGuardModePolicyNotice(request({
      maxTotalSweepUsd: "0.6261525",
      maxGasAndFeesUsd: "0.005511753062333719",
    }));

    expect(notice.recommendedOutflowLimitUsd).toBe("0.631664253062333719");
  });
});

function request(overrides: Partial<UserSweepRequest> = {}): UserSweepRequest {
  return {
    userAccount,
    sourceChainIds: [59144],
    destinationChainId: 59144,
    destinationAsset: "native",
    destinationSymbol: "ETH",
    maxDustUsdPerToken: "5",
    minNetProfitUsd: "0",
    maxTotalSweepUsd: "20",
    maxGasAndFeesUsd: "3",
    policyTtlSeconds: 7_200,
    expiryUnixSeconds: 9_000,
    bridgingAllowed: true,
    riskMode: "safe-only",
    ...overrides,
  };
}
