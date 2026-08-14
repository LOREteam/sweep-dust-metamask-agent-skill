import { describe, expect, it } from "vitest";

import type { HexAddress, SweepStep } from "../src/domain/types.js";
import {
  capturePostExecutionDestinationBalance,
  isPostExecutionDestinationBalanceCheck,
  isPostExecutionSourceBalanceCheck,
  postExecutionDestinationChainId,
  postExecutionSourceBalanceCheck,
  verifyPostExecutionDestinationBalance,
  verifyPostExecutionSourceBalance,
} from "../src/executor/postExecutionBalanceVerifier.js";

const account = "0x1111111111111111111111111111111111111111" as HexAddress;
const token = "0x2222222222222222222222222222222222222222" as HexAddress;

describe("post-execution source balance verification", () => {
  it("derives an exact persisted source binding only for ERC-20 source steps", () => {
    const step = {
      type: "swap",
      chainId: 8453,
      balance: { chainId: 8453, token, balanceRaw: 100n },
      quote: { sellAmountRaw: 100n },
    } as SweepStep;

    expect(postExecutionSourceBalanceCheck(step)).toEqual({
      chainId: 8453,
      token,
      beforeBalanceRaw: "100",
      sellAmountRaw: "100",
    });
    expect(postExecutionSourceBalanceCheck({ type: "native_bridge" } as SweepStep)).toBeUndefined();
  });

  it("accepts a delayed exact balance reduction within bounded retries", async () => {
    const observations = [100n, 0n];
    const sleeps: number[] = [];

    await expect(verifyPostExecutionSourceBalance({
      account,
      check: { chainId: 8453, token, beforeBalanceRaw: "100", sellAmountRaw: "100" },
      reader: { tokenBalanceRaw: async () => observations.shift() },
      options: {
        maxAttempts: 2,
        delayMs: 25,
        sleep: async (delayMs) => { sleeps.push(delayMs); },
      },
    })).resolves.toEqual({ status: "verified" });
    expect(sleeps).toEqual([25]);
  });

  it("keeps the scanner instance binding when reading the post-execution balance", async () => {
    const reader = {
      value: 0n,
      async tokenBalanceRaw() {
        return this.value;
      },
    };

    await expect(verifyPostExecutionSourceBalance({
      account,
      check: { chainId: 8453, token, beforeBalanceRaw: "100", sellAmountRaw: "100" },
      reader,
    })).resolves.toEqual({ status: "verified" });
  });

  it("distinguishes unavailable evidence from a balance that did not decrease", async () => {
    await expect(verifyPostExecutionSourceBalance({
      account,
      check: { chainId: 8453, token, beforeBalanceRaw: "100", sellAmountRaw: "100" },
    })).resolves.toEqual({ status: "unavailable", reason: "reader_unavailable" });

    await expect(verifyPostExecutionSourceBalance({
      account,
      check: { chainId: 8453, token, beforeBalanceRaw: "100", sellAmountRaw: "100" },
      reader: { tokenBalanceRaw: async () => 100n },
      options: { maxAttempts: 2 },
    })).resolves.toEqual({ status: "not_reduced", reason: "balance_not_reduced" });
  });

  it("rejects malformed or overdrawn persisted balance bindings", () => {
    expect(isPostExecutionSourceBalanceCheck({
      chainId: 8453,
      token,
      beforeBalanceRaw: "100",
      sellAmountRaw: "101",
    })).toBe(false);
    expect(isPostExecutionSourceBalanceCheck({
      chainId: 8453,
      token: "not-an-address",
      beforeBalanceRaw: "100",
      sellAmountRaw: "100",
    })).toBe(false);
  });
});

describe("post-execution destination balance verification", () => {
  const bridgeStep = {
    type: "bridge",
    sourceChainId: 8453,
    destinationChainId: 59144,
    quote: { buyToken: "native", minBuyAmountRaw: 2n },
  } as SweepStep;

  it("captures an exact native baseline only for cross-chain native output", async () => {
    await expect(capturePostExecutionDestinationBalance({
      account,
      step: bridgeStep,
      reader: {
        scanNativeBalances: async () => [{
          chainId: 59144,
          symbol: "ETH",
          amount: "0",
          amountRaw: "0",
          usdValue: "0",
          assetId: "eip155:59144/slip44:60",
        }],
      },
    })).resolves.toEqual({
      status: "captured",
      check: { chainId: 59144, beforeBalanceRaw: "0", minimumIncreaseRaw: "2" },
    });
    expect(postExecutionDestinationChainId(bridgeStep)).toBe(59144);
    expect(postExecutionDestinationChainId({
      ...bridgeStep,
      destinationChainId: 8453,
    } as SweepStep)).toBeUndefined();
    expect(postExecutionDestinationChainId({
      ...bridgeStep,
      quote: { buyToken: token },
    } as SweepStep)).toBeUndefined();
  });

  it("accepts a delayed strict native balance increase within bounded retries", async () => {
    const observations = ["11", "12"];
    const sleeps: number[] = [];

    await expect(verifyPostExecutionDestinationBalance({
      account,
      check: { chainId: 59144, beforeBalanceRaw: "10", minimumIncreaseRaw: "2" },
      reader: {
        scanNativeBalances: async () => [{
          chainId: 59144,
          symbol: "ETH",
          amount: "0",
          amountRaw: observations.shift()!,
          usdValue: "0",
          assetId: "eip155:59144/slip44:60",
        }],
      },
      options: {
        maxAttempts: 2,
        delayMs: 25,
        sleep: async (delayMs) => { sleeps.push(delayMs); },
      },
    })).resolves.toEqual({ status: "verified" });
    expect(sleeps).toEqual([25]);
  });

  it("distinguishes unavailable evidence from a destination balance that did not increase", async () => {
    await expect(verifyPostExecutionDestinationBalance({
      account,
      check: { chainId: 59144, beforeBalanceRaw: "10", minimumIncreaseRaw: "2" },
    })).resolves.toEqual({ status: "unavailable", reason: "reader_unavailable" });

    await expect(verifyPostExecutionDestinationBalance({
      account,
      check: { chainId: 59144, beforeBalanceRaw: "10", minimumIncreaseRaw: "2" },
      reader: {
        scanNativeBalances: async () => [{
          chainId: 59144,
          symbol: "ETH",
          amount: "0",
          amountRaw: "10",
          usdValue: "0",
          assetId: "eip155:59144/slip44:60",
        }],
      },
    })).resolves.toEqual({ status: "not_increased", reason: "balance_not_increased" });
  });

  it("rejects malformed persisted destination bindings", () => {
    expect(isPostExecutionDestinationBalanceCheck({
      chainId: 59144,
      beforeBalanceRaw: "0",
    })).toBe(true);
    expect(isPostExecutionDestinationBalanceCheck({
      chainId: 0,
      beforeBalanceRaw: "0",
    })).toBe(false);
    expect(isPostExecutionDestinationBalanceCheck({
      chainId: 59144,
      beforeBalanceRaw: "-1",
    })).toBe(false);
    expect(isPostExecutionDestinationBalanceCheck({
      chainId: 59144,
      beforeBalanceRaw: "0",
      minimumIncreaseRaw: "0",
    })).toBe(false);
  });

  it("does not verify a destination increase below the reviewed minimum", async () => {
    await expect(verifyPostExecutionDestinationBalance({
      account,
      check: { chainId: 59144, beforeBalanceRaw: "10", minimumIncreaseRaw: "2" },
      reader: {
        scanNativeBalances: async () => [{
          chainId: 59144,
          symbol: "ETH",
          amount: "0",
          amountRaw: "11",
          usdValue: "0",
          assetId: "eip155:59144/slip44:60",
        }],
      },
    })).resolves.toEqual({ status: "not_increased", reason: "balance_not_increased" });
  });

  it("fails closed when a legacy destination checkpoint lacks a minimum", async () => {
    await expect(verifyPostExecutionDestinationBalance({
      account,
      check: { chainId: 59144, beforeBalanceRaw: "10" },
    })).resolves.toEqual({ status: "unavailable", reason: "binding_unavailable" });
  });
});
