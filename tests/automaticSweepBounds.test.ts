import { describe, expect, it, vi } from "vitest";

import type { AgentWalletHost } from "../src/agentWallet/gateway.js";
import type { DustBalance, HexAddress, NativeBalance } from "../src/domain/types.js";
import type { BalanceScanner } from "../src/scanner/scanner.js";
import {
  cacheAgentWalletAddress,
  deriveAutomaticSweepBounds,
} from "../src/service/automaticSweepBounds.js";
import type { SweepPipelineSettings } from "../src/service/sweepPipeline.js";

const account = "0x1111111111111111111111111111111111111111" as HexAddress;
const token = "0x2222222222222222222222222222222222222222" as HexAddress;

describe("automatic sweep bounds", () => {
  it("derives native reserve from one atomic inventory and reuses its immutable snapshot", async () => {
    const walletAddress = vi.fn(async () => account);
    const agentWallet = cacheAgentWalletAddress(mockAgentWallet(walletAddress));
    const scanSnapshot = vi.fn(async () => ({
      balances: [dustBalance()],
      scanCoverage: {
        requestedChainIds: [8453],
        completedChainIds: [8453],
        failedChainIds: [],
        uncoveredChainIds: [],
        complete: true,
      },
      inventoryStats: {
        agentWalletInventoryCount: 2,
        agentWalletErc20Count: 1,
        agentWalletNativeCount: 1,
      },
    }));
    const scanNativeBalances = vi.fn(async (): Promise<NativeBalance[]> => [{
      chainId: 8453,
      symbol: "ETH",
      amount: "0.0003",
      usdValue: "0.50",
      assetId: "eip155:8453/slip44:60",
      amountRaw: "300000000000000",
    }]);
    const scanner: BalanceScanner = {
      scan: async () => {
        throw new Error("legacy scan must not run when an atomic snapshot is available");
      },
      scanSnapshot,
      scanNativeBalances,
    };

    const result = await deriveAutomaticSweepBounds({
      settings: sweepSettings(),
      scanner,
      agentWallet,
      env: {},
      autoMaxTotalSweepUsd: true,
      autoNativeGasReserveUsd: true,
    });

    expect(result.settings).toMatchObject({
      maxTotalSweepUsd: "1.2625",
      nativeGasReserveUsd: "0.1",
    });
    expect(result.publicSelectedPreviewValueDerivation).toEqual({
      mode: "internal",
      selectedTokenUsd: "1.25",
      nativeRouteAllowanceUsd: "0",
      roundingMarginUsd: "0.0125",
      valueUsd: "1.2625",
    });
    expect(scanSnapshot).toHaveBeenCalledTimes(1);
    expect(scanNativeBalances).toHaveBeenCalledTimes(1);

    const first = await result.scanner.scanSnapshot!(account, [8453], "25");
    first.balances.length = 0;
    first.scanCoverage!.completedChainIds.length = 0;
    const second = await result.scanner.scanSnapshot!(account, [8453], "25");
    expect(second.balances).toHaveLength(1);
    expect(second.scanCoverage?.completedChainIds).toEqual([8453]);
    expect(second.inventoryStats?.agentWalletInventoryCount).toBe(2);
    expect(scanSnapshot).toHaveBeenCalledTimes(1);

    await agentWallet.walletAddress();
    expect(walletAddress).toHaveBeenCalledTimes(1);
  });

  it("reports selected Preview value while deriving only the native reserve", async () => {
    const result = await deriveAutomaticSweepBounds({
      settings: sweepSettings(),
      scanner: staticScanner(),
      agentWallet: cacheAgentWalletAddress(mockAgentWallet(vi.fn(async () => account))),
      env: {},
      autoMaxTotalSweepUsd: false,
      autoNativeGasReserveUsd: true,
    });

    expect(result.settings.maxTotalSweepUsd).toBe("1.515");
    expect(result.publicSelectedPreviewValueDerivation).toEqual({
      mode: "internal",
      selectedTokenUsd: "1.25",
      nativeRouteAllowanceUsd: "0.25",
      roundingMarginUsd: "0.015",
      valueUsd: "1.515",
    });
    expect(result.settings.nativeGasReserveUsd).toBe("0.1");
  });

  it("reports selected dust economics without exposing an automatic total cap", async () => {
    const result = await deriveAutomaticSweepBounds({
      settings: sweepSettings(),
      scanner: staticScanner(),
      agentWallet: cacheAgentWalletAddress(mockAgentWallet(vi.fn(async () => account))),
      env: {},
      autoMaxTotalSweepUsd: true,
      autoNativeGasReserveUsd: true,
    });

    expect(result.settings).toMatchObject({
      nativeGasReserveUsd: "0.1",
      maxTotalSweepUsd: "1.515",
    });
    expect(result.publicSelectedPreviewValueDerivation).toEqual({
      mode: "internal",
      selectedTokenUsd: "1.25",
      nativeRouteAllowanceUsd: "0.25",
      roundingMarginUsd: "0.015",
      valueUsd: "1.515",
    });
  });

  it("does not multiply the post-execution reserve by the current wallet operation count", async () => {
    const balances = Array.from({ length: 100 }, () => dustBalance());
    const result = await deriveAutomaticSweepBounds({
      settings: sweepSettings(),
      scanner: {
        scan: async () => balances,
        scanSnapshot: async () => ({ balances }),
        scanNativeBalances: async () => [],
      },
      agentWallet: cacheAgentWalletAddress(mockAgentWallet(vi.fn(async () => account))),
      env: {},
      autoMaxTotalSweepUsd: false,
      autoNativeGasReserveUsd: true,
    });

    expect(result.settings.nativeGasReserveUsd).toBe("0.1");
    expect(result.publicNativeReserveDerivation).toEqual({
      mode: "auto",
      maxOperationsOnOneSourceChain: 100,
      feeCapPerOperationUsd: "0.1",
      safetyBufferPercent: "0",
      floorUsd: "0.10",
      valueUsd: "0.1",
    });
  });

  it("fails before reading the wallet when Preview is already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const walletAddress = vi.fn(async () => account);

    await expect(deriveAutomaticSweepBounds({
      settings: sweepSettings(),
      scanner: staticScanner(),
      agentWallet: mockAgentWallet(walletAddress),
      env: {},
      autoMaxTotalSweepUsd: true,
      autoNativeGasReserveUsd: true,
      abortSignal: controller.signal,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "preview_cancelled" },
    });
    expect(walletAddress).not.toHaveBeenCalled();
  });

  it("reuses cached balances and nativeBalances in scanInventory, isolates mutations, and forwards tokenBalanceRaw", async () => {
    const nativeBalances: NativeBalance[] = [
      {
        chainId: 8453,
        symbol: "ETH",
        amount: "0.0003",
        usdValue: "0.50",
        assetId: "eip155:8453/slip44:60",
        nativePriceUsd: "1500",
      },
      {
        chainId: 59144,
        symbol: "ETH",
        amount: "0.0002",
        usdValue: "0.30",
        assetId: "eip155:59144/slip44:60",
        nativePriceUsd: "1500",
      },
    ];
    const scanInventory = vi.fn(async () => ({
      balances: [dustBalance()],
      nativeBalances,
      scanCoverage: {
        requestedChainIds: [8453],
        completedChainIds: [8453],
        failedChainIds: [],
        uncoveredChainIds: [],
        complete: true,
      },
      inventoryStats: {
        agentWalletInventoryCount: 3,
        agentWalletErc20Count: 1,
        agentWalletNativeCount: 2,
      },
    }));
    const tokenBalanceRaw = vi.fn(async () => 42n);
    const scanner: BalanceScanner = {
      scan: async () => {
        throw new Error("legacy scan must not run");
      },
      scanInventory,
      tokenBalanceRaw,
    };

    const result = await deriveAutomaticSweepBounds({
      settings: {
        ...sweepSettings(),
        destinationChainId: 59144,
      },
      scanner,
      agentWallet: cacheAgentWalletAddress(mockAgentWallet(vi.fn(async () => account))),
      env: {},
      autoMaxTotalSweepUsd: true,
      autoNativeGasReserveUsd: true,
    });

    expect(scanInventory).toHaveBeenCalledTimes(1);
    expect(result.scanner.scanInventory).toBeTypeOf("function");

    const first = await result.scanner.scanInventory!(account, [8453], [59144], "25");
    expect(scanInventory).toHaveBeenCalledTimes(1);
    expect(first.balances).toHaveLength(1);
    expect(first.nativeBalances).toEqual([nativeBalances[1]]);
    first.nativeBalances![0]!.usdValue = "999";

    const second = await result.scanner.scanInventory!(account, [8453], [8453, 59144], "25");
    expect(scanInventory).toHaveBeenCalledTimes(1);
    expect(second.nativeBalances).toEqual(nativeBalances);

    await expect(result.scanner.tokenBalanceRaw!({ chainId: 8453, token, account })).resolves.toBe(42n);
    expect(tokenBalanceRaw).toHaveBeenCalledTimes(1);
  });
});

function sweepSettings(): SweepPipelineSettings {
  return {
    sourceChainIds: [8453],
    destinationChainId: 8453,
    destinationToken: "native",
    destinationSymbol: "ETH",
    minDustUsdPerToken: "0.05",
    maxDustUsdPerToken: "25",
    minNetProfitUsd: "0",
    maxTotalSweepUsd: "20",
    maxGasAndFeesUsd: "0.1",
    nativeGasReserveUsd: "0.50",
    nativeMinBridgeUsd: "0",
    destinationNativeTargetUsd: "0",
    nativeSweepPercent: "100",
    slippagePercent: "0.5",
    maxSlippagePercent: "5",
  };
}

function dustBalance(): DustBalance {
  return {
    chainId: 8453,
    token,
    symbol: "DUST",
    decimals: 18,
    balanceRaw: 1_000_000_000_000_000_000n,
    rawBalanceState: "resolved",
    executionEvidenceState: "verified",
    humanAmount: "1",
    usdValue: "1.25",
    isDust: true,
  };
}

function staticScanner(): BalanceScanner {
  return {
    scan: async () => [dustBalance()],
    scanSnapshot: async () => ({ balances: [dustBalance()] }),
    scanNativeBalances: async () => [],
  };
}

function mockAgentWallet(walletAddress: () => Promise<HexAddress>): AgentWalletHost {
  return {
    walletAddress,
    authStatus: async () => "authenticated",
    initShow: async () => "server-wallet",
    walletBalance: async () => "",
    quoteSwap: async () => {
      throw new Error("not used");
    },
    executeQuote: async () => {
      throw new Error("not used");
    },
    watchRequest: async () => {
      throw new Error("not used");
    },
    swapStatus: async () => "COMPLETED",
  };
}
