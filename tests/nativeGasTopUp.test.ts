import { describe, expect, it } from "vitest";

import type { NativeBalance } from "../src/domain/types.js";
import {
  buildNativeGasTopUpRequirement,
  chooseNativeGasTopUpRequirement,
  nativeAmountForUsd,
} from "../src/planner/nativeGasTopUp.js";

describe("native gas top-up planning", () => {
  it("calculates the native amount to bridge from a USD reserve shortfall", () => {
    expect(nativeAmountForUsd({
      usdNeeded: "0.50",
      referenceNativeAmount: "0.01",
      referenceUsdValue: "20",
    })).toBe("0.00025");
  });

  it("builds a top-up requirement when the source chain native gas is below reserve", () => {
    const requirement = buildNativeGasTopUpRequirement({
      targetChainId: 42161,
      fundingSourceChainId: 59144,
      reserveUsd: "0.50",
      nativeBalances: [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.01", usdValue: "20" }),
      ],
      nativeSymbolsByChainId: new Map([
        [42161, "ETH"],
        [59144, "ETH"],
      ]),
    });

    expect(requirement).toEqual({
      targetChainId: 42161,
      fundingSourceChainId: 59144,
      fromSymbol: "ETH",
      toSymbol: "ETH",
      currentUsdValue: "0",
      reserveUsd: "0.50",
      reserveShortfallUsd: "0.50",
      safetyBufferBps: 0,
      bridgeAmountHuman: "0.00025",
      bridgeUsdValue: "0.50",
    });
  });

  it("adds a safety buffer to the bridged top-up amount while preserving funding reserve", () => {
    const requirement = buildNativeGasTopUpRequirement({
      targetChainId: 42161,
      fundingSourceChainId: 59144,
      reserveUsd: "0.50",
      safetyBufferBps: 2500,
      nativeBalances: [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.01", usdValue: "20" }),
      ],
      nativeSymbolsByChainId: new Map([
        [42161, "ETH"],
        [59144, "ETH"],
      ]),
    });

    expect(requirement).toEqual(expect.objectContaining({
      bridgeUsdValue: "0.625",
      bridgeAmountHuman: "0.0003125",
    }));
  });

  it("allows cross-native top-up routes when funding and target native symbols differ", () => {
    expect(buildNativeGasTopUpRequirement({
      targetChainId: 137,
      fundingSourceChainId: 59144,
      reserveUsd: "0.50",
      nativeBalances: [
        nativeBalance({ chainId: 137, symbol: "POL", amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.01", usdValue: "20" }),
      ],
      nativeSymbolsByChainId: new Map([
        [137, "POL"],
        [59144, "ETH"],
      ]),
    })).toEqual(expect.objectContaining({
      fromSymbol: "ETH",
      toSymbol: "POL",
      bridgeAmountHuman: "0.00025",
      bridgeUsdValue: "0.50",
    }));
  });

  it("does not drain the funding source below its own native gas reserve", () => {
    expect(buildNativeGasTopUpRequirement({
      targetChainId: 42161,
      fundingSourceChainId: 59144,
      reserveUsd: "0.50",
      nativeBalances: [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.00045", usdValue: "0.90" }),
      ],
      nativeSymbolsByChainId: new Map([
        [42161, "ETH"],
        [59144, "ETH"],
      ]),
    })).toBeUndefined();
  });

  it("allows top-up when the funding source can keep its own native gas reserve", () => {
    expect(buildNativeGasTopUpRequirement({
      targetChainId: 42161,
      fundingSourceChainId: 59144,
      reserveUsd: "0.50",
      nativeBalances: [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.0005", usdValue: "1.00" }),
      ],
      nativeSymbolsByChainId: new Map([
        [42161, "ETH"],
        [59144, "ETH"],
      ]),
    })).toEqual(expect.objectContaining({
      bridgeUsdValue: "0.50",
      fundingSourceChainId: 59144,
    }));
  });

  it("prefers destination funding, then falls back to another funded native balance", () => {
    const requirement = chooseNativeGasTopUpRequirement({
      targetChainId: 42161,
      preferredFundingSourceChainId: 59144,
      candidateFundingSourceChainIds: [59144, 8453],
      reserveUsd: "0.50",
      nativeBalances: [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.00001", usdValue: "0.02" }),
        nativeBalance({ chainId: 8453, amount: "0.02", usdValue: "40" }),
      ],
      nativeSymbolsByChainId: new Map([
        [42161, "ETH"],
        [59144, "ETH"],
        [8453, "ETH"],
      ]),
    });

    expect(requirement).toEqual(expect.objectContaining({
      targetChainId: 42161,
      fundingSourceChainId: 8453,
      bridgeAmountHuman: "0.00025",
      bridgeUsdValue: "0.50",
    }));
  });
});

function nativeBalance(overrides: Partial<NativeBalance> = {}): NativeBalance {
  return {
    chainId: 59144,
    symbol: "ETH",
    amount: "0.01",
    usdValue: "20",
    assetId: "eip155:59144/slip44:60",
    ...overrides,
  };
}
