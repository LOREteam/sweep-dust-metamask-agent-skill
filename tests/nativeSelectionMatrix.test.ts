import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { AgentWalletLiveGateway, QuoteSwapInput } from "../src/agentWallet/gateway.js";
import { SUPPORTED_CHAINS } from "../src/config/chains.js";
import { NATIVE_TOKEN_FILTER_ADDRESS } from "../src/config/tokenFilters.js";
import { loadTokenRegistryWithMetadata } from "../src/config/tokenRegistry.js";
import type { AgentWalletQuote } from "../src/domain/types.js";
import type { BalanceScanner } from "../src/scanner/scanner.js";
import { LocalPreviewSessionStore } from "../src/skills/localPreviewSessionStore.js";
import { runSkillRuntimePreview } from "../src/skills/skillRuntimeCli.js";

const temporaryDirectories: string[] = [];
const runtimeBindingHash = "9".repeat(64);

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("native asset selection matrix", () => {
  it.each(SUPPORTED_CHAINS.flatMap((source) =>
    SUPPORTED_CHAINS.map((destination) => [source, destination] as const)
  ))("binds native selection from %s to %s", async (source, destination) => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-native-matrix-"));
    temporaryDirectories.push(directory);
    const sessionStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-native-selection-encryption-key",
      runtimeBindingHash,
    });
    let quoteCalls = 0;
    const scanner: BalanceScanner = {
      scan: async () => [],
      scanNativeBalances: async () => [{
        chainId: source.chainId,
        symbol: source.nativeTokenSymbol,
        amount: "1",
        usdValue: "1",
        assetId: `eip155:${source.chainId}/slip44:${source.nativeTokenSlip44}`,
      }],
    };

    const response = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", String(source.chainId),
      "--destination-chain", String(destination.chainId),
      "--destination-symbol", destination.nativeTokenSymbol,
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-native-selection-preview-secret" },
      nowUnixSeconds: 1_000,
      agentWallet: nativeQuoteAgentWallet(() => { quoteCalls += 1; }),
      scanner,
      tokenRegistry: signedRegistry(),
      sessionStore,
    });
    const assets = response["assets"] as {
      totalCount: number;
      groups: Array<{ chainId: number; assets: Array<{
        selectionId: string;
        assetType: string;
        symbol: string;
        status: string;
      }> }>;
    };
    const asset = assets.groups.find((group) => group.chainId === source.chainId)?.assets[0];
    expect(assets.totalCount).toBe(1);
    expect(asset).toEqual(expect.objectContaining({
      selectionId: expect.stringMatching(/^asset_[A-Za-z0-9_-]{24}$/u),
      assetType: "native",
      symbol: source.nativeTokenSymbol,
      status: source.chainId === destination.chainId ? "blocked" : "executable",
    }));
    expect(quoteCalls).toBe(source.chainId === destination.chainId ? 0 : 2);
    expect(JSON.stringify(response)).not.toContain("private-native-quote-handle");

    const previewIntentToken = sessionStore.singlePendingConsentToken(1_001);
    const retained = sessionStore.read(previewIntentToken, 1_001);
    expect(retained.assetSelection).toContainEqual(expect.objectContaining({
      kind: "native",
      chainId: source.chainId,
      token: NATIVE_TOKEN_FILTER_ADDRESS,
    }));
  });
});

function nativeQuoteAgentWallet(onQuote: () => void): AgentWalletLiveGateway {
  return {
    assertExecutionCapability: async () => undefined,
    walletAddress: async () => "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    authStatus: async () => "status: AUTHENTICATED\n",
    initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
    walletBalance: async () => "",
    quoteSwap: async (input: QuoteSwapInput): Promise<AgentWalletQuote> => {
      onQuote();
      return {
        quoteId: "private-native-quote-handle",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        slippagePercent: input.slippagePercent,
        expectedOutputAmount: "0.1",
        destAssetAmountRaw: "100000000000000000",
        minDestAssetAmountRaw: "99500000000000000",
        estimatedFeesUsd: "0.01",
        raw: "destAssetAmount: 100000000000000000\nminDestAssetAmount: 99500000000000000\nusd: \"0.01\"\n",
      };
    },
    executeQuote: async () => {
      throw new Error("execute must not run during Preview");
    },
    watchRequest: async () => {
      throw new Error("watch must not run during Preview");
    },
    swapStatus: async () => "status: PENDING\n",
  };
}

function signedRegistry() {
  const loaded = loadTokenRegistryWithMetadata(join(process.cwd(), "config", "token-registry.json"));
  return {
    ...loaded,
    metadata: {
      ...loaded.metadata,
      signature: {
        verified: true,
        alg: "ed25519" as const,
        registrySha256: loaded.metadata.sha256,
      },
    },
  };
}
