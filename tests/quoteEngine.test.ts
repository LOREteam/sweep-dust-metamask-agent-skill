import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { AgentWalletAdapter } from "../src/agentWallet/agentWalletAdapter.js";
import { parseAgentWalletAllQuotesResponse } from "../src/agentWallet/allQuotesResponse.js";
import { classifyAgentWalletQuoteFailure } from "../src/agentWallet/failureClassifier.js";
import { SweepDustError } from "../src/domain/errors.js";
import type {
  AgentWalletQuote,
  DustBalance,
  HexAddress,
  SweepPolicy,
} from "../src/domain/types.js";
import { QuoteEngine } from "../src/quotes/quoteEngine.js";

const userAccount = "0x1111111111111111111111111111111111111111" as HexAddress;
const tokenA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as HexAddress;
const destinationToken = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress;

class FakeAgentWallet implements Pick<AgentWalletAdapter, "quoteSwap"> {
  readonly calls: Parameters<AgentWalletAdapter["quoteSwap"]>[0][] = [];

  constructor(private readonly quotes: Array<AgentWalletQuote | Error>) {}

  async quoteSwap(
    input: Parameters<AgentWalletAdapter["quoteSwap"]>[0],
  ): Promise<AgentWalletQuote> {
    this.calls.push(input);
    const quote = this.quotes.shift();
    if (!quote) {
      throw new Error("No fake quote configured");
    }
    if (quote instanceof Error) {
      throw quote;
    }
    return quote;
  }
}

describe("QuoteEngine", () => {
  it("calls quoteSwap with balance, policy, and configured slippage parameters", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        fromSymbol: "USDC",
        toSymbol: "ETH",
        amount: "2.5",
        fromChainId: 59144,
        toChainId: 8453,
        sourceUsdValue: "2.10",
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.75");
    const balance = dustBalance({ chainId: 59144, symbol: "USDC", humanAmount: "2.5" });
    const policy = sweepPolicy({
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });

    const quote = await engine.quote(balance, policy);

    expect(fake.calls).toEqual([
      {
        fromSymbol: "USDC",
        toSymbol: "ETH",
        fromAssetId: `eip155:59144/erc20:${tokenA}`,
        toAssetId: "eip155:8453/slip44:60",
        sourceUsdValue: "2.10",
        amount: "2.5",
        fromChainId: 59144,
        toChainId: 8453,
        slippagePercent: "0.75",
      },
    ]);
    expect(quote.expiresAtUnixSeconds).toBe(1_700_000_300);
    expect(quote.sourceUsdValue).toBe("2.10");
  });

  it("prefers a valid provider quote expiry over the local freshness deadline", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        fromSymbol: "USDC",
        toSymbol: "ETH",
        amount: "2.5",
        fromChainId: 59144,
        toChainId: 8453,
        providerExpiresAtUnixSeconds: 1_700_000_123,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.5");

    const quote = await engine.quote(
      dustBalance({ chainId: 59144, symbol: "USDC", humanAmount: "2.5" }),
      sweepPolicy({ destinationChainId: 8453, destinationSymbol: "ETH" }),
    );

    expect(quote.expiresAtUnixSeconds).toBe(1_700_000_123);
  });

  it.each([
    ["already expired", 1_699_999_999],
    ["too close to expiry for review", 1_700_000_059],
  ])("rejects a provider quote that is %s with a bounded fresh-Preview hint", async (_label, providerExpiry) => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({ providerExpiresAtUnixSeconds: providerExpiry }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    let failure: unknown;
    try {
      await engine.quote(dustBalance(), sweepPolicy());
    } catch (error) {
      failure = error;
    }

    expect(failure).toMatchObject({
      message: "MetaMask Agent Wallet quote expired or cannot provide the minimum review window",
      code: "AGENT_WALLET_PARSE_FAILED",
      details: {
        field: "providerQuoteExpiry",
        reason: "insufficient_review_window",
        recoveryAction: "retry_fresh_preview",
        minimumReviewWindowSeconds: 60,
      },
    });
    expect(classifyAgentWalletQuoteFailure(failure)).toBe("agent_wallet_quote_expired");
  });

  it("retains provider expiry exactly at the minimum review-window boundary", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({ providerExpiresAtUnixSeconds: 1_700_000_060 }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_999);

    const quote = await engine.quote(dustBalance(), sweepPolicy());

    expect(quote.expiresAtUnixSeconds).toBe(1_700_000_060);
  });

  it("forwards and retains the exact reviewed Agent Wallet quote strategy", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        fromSymbol: "USDC",
        toSymbol: "ETH",
        amount: "2.5",
        fromChainId: 59144,
        toChainId: 8453,
      }),
    ]);
    const strategy = ["output", "cost", "speed", "impact"] as const;
    const engine = new QuoteEngine(
      fake,
      () => 1_700_000_000_000,
      "0.5",
      "5",
      undefined,
      [...strategy],
    );

    const quote = await engine.quote(
      dustBalance({ chainId: 59144, symbol: "USDC", humanAmount: "2.5" }),
      sweepPolicy({ destinationChainId: 8453, destinationSymbol: "ETH" }),
    );

    expect(fake.calls[0]).toMatchObject({ quoteStrategy: [...strategy] });
    expect(quote.quoteStrategy).toEqual(strategy);
  });

  it("retains all-quotes selection binding from JSON selected-candidate output", async () => {
    const selection = {
      mode: "all-quotes" as const,
      candidateCount: 6,
      selectedIndex: 0 as const,
      candidateSetHash: "a".repeat(64),
      selectedRouteHash: "b".repeat(64),
      appliedStrategy: ["cost", "speed"] as const,
    };
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        fromSymbol: "USDC",
        toSymbol: "ETH",
        amount: "2.5",
        fromChainId: 59144,
        toChainId: 8453,
        destAssetAmountRaw: "1200000000000000",
        minDestAssetAmountRaw: "1194000000000000",
        estimatedFeesUsd: "0.02",
        selection: {
          ...selection,
          appliedStrategy: [...selection.appliedStrategy],
        },
        gasEconomics: {
          paymentMode: "native",
          gasSponsored: false,
          gasIncluded: false,
          gasIncluded7702: false,
          sourceAssetHash: "ef3676cd7c67da47ab39a6e175f65fa18d66576dded37988544a0d3b2d83af42",
          totalSourceAmountRaw: "2500000",
          swapSourceAmountRaw: "2500000",
          feeUsdCoverage: "network-fee-unpriced",
          serviceFeeUsd: "0.02",
          gaslessRelayFeeUsd: "0",
          networkFee: {
            amount: "0.0001",
            symbol: "ETH",
          },
        },
        raw: JSON.stringify({
          srcChainId: 59144,
          destChainId: 8453,
          srcAssetAmount: "2500000",
          destAssetAmount: "1200000000000000",
          minDestAssetAmount: "1194000000000000",
          srcAsset: { symbol: "USDC", decimals: 6 },
          destAsset: { symbol: "ETH", decimals: 18 },
          feeData: { metabridge: { usd: "0.02" } },
          gasSponsored: false,
          gasIncluded: false,
          gasIncluded7702: false,
          networkFee: { amount: "0.0001", symbol: "ETH" },
          slippage: 0.5,
          requiresApproval: true,
        }),
      }),
    ]);
    const engine = new QuoteEngine(
      fake,
      () => 1_700_000_000_000,
      "0.5",
      "5",
      undefined,
      [],
      [{
        chainId: 59144,
        symbol: "ETH",
        amount: "1",
        usdValue: "2000",
        assetId: "eip155:59144/slip44:60",
        amountRaw: "1000000000000000000",
      }],
    );

    const quote = await engine.quote(
      dustBalance({ chainId: 59144, symbol: "USDC", humanAmount: "2.5" }),
      sweepPolicy({ destinationChainId: 8453, destinationSymbol: "ETH" }),
    );

    expect(quote).toMatchObject({
      minBuyAmountRaw: 1194000000000000n,
      valueRaw: 1200000000000000n,
      estimatedFeesUsd: "0.22",
      requiresApproval: true,
      selection,
      gasEconomics: {
        paymentMode: "native",
        feeUsdCoverage: "complete",
        networkFee: {
          usd: "0.2",
        },
      },
    });
  });

  it("rejects a native-paid Agent Wallet quote when network fee USD cannot be priced", async () => {
    const selected = agentWalletQuote({
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 8453,
      destAssetAmountRaw: "1200000000000000",
      minDestAssetAmountRaw: "1194000000000000",
      estimatedFeesUsd: "0.02",
      selection: {
        mode: "all-quotes",
        candidateCount: 1,
        selectedIndex: 0,
        candidateSetHash: "a".repeat(64),
        selectedRouteHash: "b".repeat(64),
        appliedStrategy: ["cost", "speed"],
      },
      gasEconomics: {
        paymentMode: "native",
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        sourceAssetHash: "ef3676cd7c67da47ab39a6e175f65fa18d66576dded37988544a0d3b2d83af42",
        totalSourceAmountRaw: "2500000",
        swapSourceAmountRaw: "2500000",
        feeUsdCoverage: "network-fee-unpriced",
        serviceFeeUsd: "0.02",
        gaslessRelayFeeUsd: "0",
        networkFee: {
          amount: "0.0001",
          symbol: "ETH",
        },
      },
      raw: JSON.stringify({
        srcChainId: 59144,
        destChainId: 8453,
        srcAssetAmount: "2500000",
        destAssetAmount: "1200000000000000",
        minDestAssetAmount: "1194000000000000",
        srcAsset: { symbol: "USDC", decimals: 6 },
        destAsset: { symbol: "ETH", decimals: 18 },
        feeData: { metabridge: { usd: "0.02" } },
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        networkFee: { amount: "0.0001", symbol: "ETH" },
        slippage: 0.5,
      }),
    });

    await expect(new QuoteEngine(
      new FakeAgentWallet([selected]),
      undefined,
      "0.5",
      "5",
    ).quote(
      dustBalance({ chainId: 59144, symbol: "USDC", humanAmount: "2.5" }),
      sweepPolicy({ destinationChainId: 8453, destinationSymbol: "ETH" }),
    )).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "networkFee.usd" },
    });
  });

  it("prices native-paid Agent Wallet network fees from native price evidence when balance is zero", async () => {
    const selected = agentWalletQuote({
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 8453,
      destAssetAmountRaw: "1200000000000000",
      minDestAssetAmountRaw: "1194000000000000",
      estimatedFeesUsd: "0.02",
      selection: {
        mode: "all-quotes",
        candidateCount: 1,
        selectedIndex: 0,
        candidateSetHash: "a".repeat(64),
        selectedRouteHash: "b".repeat(64),
        appliedStrategy: ["cost", "speed"],
      },
      gasEconomics: {
        paymentMode: "native",
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        sourceAssetHash: "ef3676cd7c67da47ab39a6e175f65fa18d66576dded37988544a0d3b2d83af42",
        totalSourceAmountRaw: "2500000",
        swapSourceAmountRaw: "2500000",
        feeUsdCoverage: "network-fee-unpriced",
        serviceFeeUsd: "0.02",
        gaslessRelayFeeUsd: "0",
        networkFee: {
          amount: "0.0001",
          symbol: "ETH",
        },
      },
      raw: JSON.stringify({
        srcChainId: 59144,
        destChainId: 8453,
        srcAssetAmount: "2500000",
        destAssetAmount: "1200000000000000",
        minDestAssetAmount: "1194000000000000",
        srcAsset: { symbol: "USDC", decimals: 6 },
        destAsset: { symbol: "ETH", decimals: 18 },
        feeData: { metabridge: { usd: "0.02" } },
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        networkFee: { amount: "0.0001", symbol: "ETH" },
        slippage: 0.5,
      }),
    });
    const engine = new QuoteEngine(
      new FakeAgentWallet([selected]),
      () => 1_700_000_000_000,
      "0.5",
      "5",
      undefined,
      [],
      [{
        chainId: 59144,
        symbol: "ETH",
        amount: "0",
        usdValue: "0",
        assetId: "eip155:59144/slip44:60",
        amountRaw: "0",
        nativePriceUsd: "2000",
      }],
    );

    const quote = await engine.quote(
      dustBalance({ chainId: 59144, symbol: "USDC", humanAmount: "2.5" }),
      sweepPolicy({ destinationChainId: 8453, destinationSymbol: "ETH" }),
    );

    expect(quote.estimatedFeesUsd).toBe("0.22");
    expect(quote.gasEconomics?.networkFee?.usd).toBe("0.2");
  });

  it("prices same-chain source-native network fees from implied quote output when native price evidence is missing", async () => {
    const selected = agentWalletQuote({
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 59144,
      destAssetAmountRaw: "1200000000000000",
      minDestAssetAmountRaw: "1194000000000000",
      estimatedFeesUsd: "0.02",
      selection: {
        mode: "all-quotes",
        candidateCount: 1,
        selectedIndex: 0,
        candidateSetHash: "a".repeat(64),
        selectedRouteHash: "b".repeat(64),
        appliedStrategy: ["cost", "speed"],
      },
      gasEconomics: {
        paymentMode: "native",
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        sourceAssetHash: "ef3676cd7c67da47ab39a6e175f65fa18d66576dded37988544a0d3b2d83af42",
        totalSourceAmountRaw: "2500000",
        swapSourceAmountRaw: "2500000",
        feeUsdCoverage: "network-fee-unpriced",
        serviceFeeUsd: "0.02",
        gaslessRelayFeeUsd: "0",
        networkFee: {
          amount: "0.0001",
          symbol: "ETH",
        },
      },
      raw: JSON.stringify({
        srcChainId: 59144,
        destChainId: 59144,
        srcAssetAmount: "2500000",
        destAssetAmount: "1200000000000000",
        minDestAssetAmount: "1194000000000000",
        srcAsset: { symbol: "USDC", decimals: 6 },
        destAsset: { symbol: "ETH", decimals: 18 },
        feeData: { metabridge: { usd: "0.02" } },
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        networkFee: { amount: "0.0001", symbol: "ETH" },
        slippage: 0.5,
      }),
    });

    const quote = await new QuoteEngine(
      new FakeAgentWallet([selected]),
      () => 1_700_000_000_000,
      "0.5",
      "5",
    ).quoteToSourceNative(
      dustBalance({ chainId: 59144, symbol: "USDC", humanAmount: "2.5" }),
      "ETH",
    );

    expect(quote.estimatedFeesUsd).toBe("0.195");
    expect(quote.gasEconomics?.networkFee?.usd).toBe("0.175");
  });

  it("prices Polygon native-paid network fees when Agent Wallet returns the legacy MATIC fee symbol", async () => {
    const selected = agentWalletQuote({
      fromSymbol: "USDC",
      toSymbol: "POL",
      amount: "2.5",
      fromChainId: 137,
      toChainId: 137,
      destAssetAmountRaw: "1200000000000000000",
      minDestAssetAmountRaw: "1194000000000000000",
      estimatedFeesUsd: "0.02",
      selection: {
        mode: "all-quotes",
        candidateCount: 1,
        selectedIndex: 0,
        candidateSetHash: "a".repeat(64),
        selectedRouteHash: "b".repeat(64),
        appliedStrategy: ["cost", "speed"],
      },
      gasEconomics: {
        paymentMode: "native",
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        sourceAssetHash: "ef3676cd7c67da47ab39a6e175f65fa18d66576dded37988544a0d3b2d83af42",
        totalSourceAmountRaw: "2500000",
        swapSourceAmountRaw: "2500000",
        feeUsdCoverage: "network-fee-unpriced",
        serviceFeeUsd: "0.02",
        gaslessRelayFeeUsd: "0",
        networkFee: {
          amount: "0.0001",
          symbol: "MATIC",
        },
      },
      raw: JSON.stringify({
        srcChainId: 137,
        destChainId: 137,
        srcAssetAmount: "2500000",
        destAssetAmount: "1200000000000000000",
        minDestAssetAmount: "1194000000000000000",
        srcAsset: { symbol: "USDC", decimals: 6 },
        destAsset: { symbol: "POL", decimals: 18 },
        feeData: { metabridge: { usd: "0.02" } },
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        networkFee: { amount: "0.0001", symbol: "MATIC" },
        slippage: 0.5,
      }),
    });

    const quote = await new QuoteEngine(
      new FakeAgentWallet([selected]),
      () => 1_700_000_000_000,
      "0.5",
      "5",
    ).quoteToSourceNative(
      dustBalance({ chainId: 137, symbol: "USDC", humanAmount: "2.5" }),
      "POL",
    );

    expect(quote.estimatedFeesUsd).toBe("0.020175");
    expect(quote.gasEconomics?.networkFee).toMatchObject({
      symbol: "MATIC",
      usd: "0.000175",
    });
  });

  it("does not treat Polygon legacy fee symbols as native on unrelated chains", async () => {
    const selected = agentWalletQuote({
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 8453,
      toChainId: 8453,
      destAssetAmountRaw: "1200000000000000",
      minDestAssetAmountRaw: "1194000000000000",
      estimatedFeesUsd: "0.02",
      selection: {
        mode: "all-quotes",
        candidateCount: 1,
        selectedIndex: 0,
        candidateSetHash: "a".repeat(64),
        selectedRouteHash: "b".repeat(64),
        appliedStrategy: ["cost", "speed"],
      },
      gasEconomics: {
        paymentMode: "native",
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        sourceAssetHash: "ef3676cd7c67da47ab39a6e175f65fa18d66576dded37988544a0d3b2d83af42",
        totalSourceAmountRaw: "2500000",
        swapSourceAmountRaw: "2500000",
        feeUsdCoverage: "network-fee-unpriced",
        serviceFeeUsd: "0.02",
        gaslessRelayFeeUsd: "0",
        networkFee: {
          amount: "0.0001",
          symbol: "MATIC",
        },
      },
      raw: JSON.stringify({
        srcChainId: 8453,
        destChainId: 8453,
        srcAssetAmount: "2500000",
        destAssetAmount: "1200000000000000",
        minDestAssetAmount: "1194000000000000",
        srcAsset: { symbol: "USDC", decimals: 6 },
        destAsset: { symbol: "ETH", decimals: 18 },
        feeData: { metabridge: { usd: "0.02" } },
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        networkFee: { amount: "0.0001", symbol: "MATIC" },
        slippage: 0.5,
      }),
    });

    await expect(new QuoteEngine(
      new FakeAgentWallet([selected]),
      () => 1_700_000_000_000,
      "0.5",
      "5",
      undefined,
      [],
      [{
        chainId: 8453,
        symbol: "ETH",
        amount: "1",
        usdValue: "2000",
        assetId: "eip155:8453/slip44:60",
        amountRaw: "1000000000000000000",
      }],
    ).quoteToSourceNative(
      dustBalance({ chainId: 8453, symbol: "USDC", humanAmount: "2.5" }),
      "ETH",
    )).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "networkFee.symbol" },
    });
  });

  it("retains gasless fee-token economics while preserving the total reviewed source amount", async () => {
    const fake = new FakeAgentWallet([gaslessSelectedQuote()]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.5", "5");

    const quote = await engine.quote(
      dustBalance({
        chainId: 59144,
        symbol: "USDC",
        balanceRaw: 2_500_000n,
        humanAmount: "2.5",
      }),
      sweepPolicy({ destinationChainId: 8453, destinationSymbol: "ETH" }),
    );

    expect(quote.sellAmountRaw).toBe(2_500_000n);
    expect(quote.estimatedFeesUsd).toBe("0.032");
    expect(quote.gasEconomics).toMatchObject({
      paymentMode: "gasless-relay",
      totalSourceAmountRaw: "2500000",
      swapSourceAmountRaw: "2490000",
      feeToken: {
        symbol: "USDC",
        amount: "0.01",
        usd: "0.012",
      },
    });
  });

  it("rejects typed gasless economics that drift from the selected raw quote", async () => {
    const drifted = gaslessSelectedQuote();
    drifted.gasEconomics = {
      ...drifted.gasEconomics!,
      feeToken: {
        ...drifted.gasEconomics!.feeToken!,
        usd: "0.013",
      },
    };

    await expect(new QuoteEngine(new FakeAgentWallet([drifted]), undefined, "0.5", "5").quote(
      dustBalance({
        chainId: 59144,
        symbol: "USDC",
        balanceRaw: 2_500_000n,
        humanAmount: "2.5",
      }),
      sweepPolicy({ destinationChainId: 8453, destinationSymbol: "ETH" }),
    )).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "quoteGasEconomicsBinding" },
    });
  });

  it("requests a same-chain source-native quote for consolidation", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        fromSymbol: "USDC",
        toSymbol: "ETH",
        amount: "2.5",
        fromChainId: 10,
        toChainId: 10,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.5", "5");
    const quote = await engine.quoteToSourceNative(
      dustBalance({ chainId: 10, symbol: "USDC", humanAmount: "2.5" }),
      "ETH",
    );

    expect(fake.calls).toEqual([{
      fromSymbol: "USDC",
      toSymbol: "ETH",
      fromAssetId: `eip155:10/erc20:${tokenA}`,
      toAssetId: "eip155:10/slip44:60",
      sourceUsdValue: "2.10",
      amount: "2.5",
      fromChainId: 10,
      toChainId: 10,
      slippagePercent: "0.5",
    }]);
    expect(quote).toMatchObject({
      chainId: 10,
      buyToken: "native",
      buySymbol: "ETH",
    });
  });

  it("fails closed when executable output amounts and fee evidence are missing", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        quoteId: "quote-abc",
        fromSymbol: "DAI",
        toSymbol: "USDC",
        amount: "0.123456",
        fromChainId: 10,
        toChainId: 1,
        raw: "raw quote",
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_123_456);
    const balance = dustBalance({
      chainId: 10,
      token: tokenA,
      symbol: "DAI",
      balanceRaw: 123_456n,
      humanAmount: "0.123456",
    });
    const policy = sweepPolicy({
      destinationAsset: destinationToken,
      destinationSymbol: "USDC",
    });

    await expect(engine.quote(balance, policy)).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "destAssetAmount" },
    });
  });

  it("fails closed when MetaMask returns a critical security warning in JSON quote output", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        raw: JSON.stringify({
          srcChainId: 1,
          destChainId: 1,
          srcAssetAmount: "100",
          destAssetAmount: "2",
          minDestAssetAmount: "1",
          feeData: { gas: { usd: "0.01" } },
          securityWarnings: [{
            severity: "critical",
            code: "malicious-token",
          }],
        }),
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(engine.quote(dustBalance(), sweepPolicy())).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "securityWarning" },
    });
  });

  it("fails closed on boolean critical and failed-simulation JSON signals", async () => {
    for (const securityWarnings of [
      [{ critical: true }],
      [{ simulation: { success: false } }],
    ]) {
      const fake = new FakeAgentWallet([
        agentWalletQuote({
          raw: JSON.stringify({
            srcChainId: 1,
            destChainId: 1,
            srcAssetAmount: "100",
            destAssetAmount: "2",
            minDestAssetAmount: "1",
            feeData: { gas: { usd: "0.01" } },
            securityWarnings,
          }),
        }),
      ]);
      const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

      await expect(engine.quote(dustBalance(), sweepPolicy())).rejects.toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: { field: "securityWarning" },
      });
    }
  });

  it("keeps low-severity structured warnings eligible for normal quote gates", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        raw: JSON.stringify({
          srcChainId: 1,
          destChainId: 1,
          srcAssetAmount: "100",
          destAssetAmount: "2",
          minDestAssetAmount: "1",
          feeData: { gas: { usd: "0.01" } },
          securityWarnings: [{ severity: "low", message: "low liquidity" }],
        }),
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(engine.quote(dustBalance(), sweepPolicy())).resolves.toMatchObject({
      agentWalletQuoteId: "quote-1",
    });
  });

  it("fails closed when MetaMask reports a failed simulation in text quote output", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        raw: `quoteId: quote-1
quote:
  destAssetAmount: "2"
  minDestAssetAmount: "1"
  simulation: "failed"
  feeData:
    gas:
      usd: "0.01"
`,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(engine.quote(dustBalance(), sweepPolicy())).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "securityWarning" },
    });
  });

  it("keeps non-critical MetaMask warning text eligible for the normal quote gates", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        raw: `quoteId: quote-1
quote:
  destAssetAmount: "2"
  minDestAssetAmount: "1"
  warning: "low liquidity"
  feeData:
    gas:
      usd: "0.01"
`,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(engine.quote(dustBalance(), sweepPolicy())).resolves.toMatchObject({
      agentWalletQuoteId: "quote-1",
    });
  });

  it("uses estimatedFeesUsd when Agent Wallet provides it", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({ quoteId: "quote-with-fees", estimatedFeesUsd: "0.42" }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.75");

    const quote = await engine.quote(dustBalance(), sweepPolicy());

    expect(quote.estimatedFeesUsd).toBe("0.42");
    expect(quote.agentWalletQuoteId).toBe("quote-with-fees");
  });

  it("uses a bounded monotonic ladder before the reviewed max slippage", async () => {
    const fake = new FakeAgentWallet([
      new Error("NO_QUOTES: No swap quotes returned"),
      new Error("NO_QUOTES: No swap quotes returned"),
      new Error("NO_QUOTES: No swap quotes returned"),
      agentWalletQuote({ quoteId: "quote-at-max-slippage" }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.5", "5");

    const quote = await engine.quote(dustBalance(), sweepPolicy());

    expect(fake.calls.map((call) => call.slippagePercent)).toEqual(["0.5", "1", "2", "5"]);
    expect(quote.agentWalletQuoteId).toBe("quote-at-max-slippage");
    expect(quote.slippagePercent).toBe("5");
  });

  it("does not retry above 0.5 percent when no higher maximum was reviewed", async () => {
    const fake = new FakeAgentWallet([
      new Error("NO_QUOTES: No swap quotes returned"),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(engine.quote(dustBalance(), sweepPolicy())).rejects.toThrow("NO_QUOTES");
    expect(fake.calls.map((call) => call.slippagePercent)).toEqual(["0.5"]);
  });

  it.each([
    ["timeout", new Error("command timed out")],
    ["authentication", new Error("not authenticated")],
    ["rate limit", new Error("HTTP 429 too many requests")],
    ["validation", new Error("HTTP 400 invalid request")],
    ["malformed output", new SweepDustError(
      "MetaMask Agent Wallet JSON quote output is invalid",
      "AGENT_WALLET_PARSE_FAILED",
      { field: "output" },
    )],
  ])("does not spend a second quote request after %s failure", async (_kind, failure) => {
    const fake = new FakeAgentWallet([
      failure,
      agentWalletQuote({ quoteId: "must-not-be-requested" }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.5", "5");

    await expect(engine.quote(dustBalance(), sweepPolicy())).rejects.toBe(failure);
    expect(fake.calls.map((call) => call.slippagePercent)).toEqual(["0.5"]);
  });

  it("steps up the slippage ladder on destinationAmount validation failure and stops at the lowest passing slippage", async () => {
    const fake = new FakeAgentWallet([
      new SweepDustError(
        "MetaMask Agent Wallet all-quotes output is invalid",
        "AGENT_WALLET_PARSE_FAILED",
        { field: "destinationAmount" },
      ),
      new SweepDustError(
        "MetaMask Agent Wallet all-quotes output is invalid",
        "AGENT_WALLET_PARSE_FAILED",
        { field: "destinationAmount" },
      ),
      agentWalletQuote({ quoteId: "quote-at-2-percent" }),
      agentWalletQuote({ quoteId: "must-not-be-requested" }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.5", "5");

    const quote = await engine.quote(dustBalance(), sweepPolicy());

    expect(fake.calls.map((call) => call.slippagePercent)).toEqual(["0.5", "1", "2"]);
    expect(quote.agentWalletQuoteId).toBe("quote-at-2-percent");
    expect(quote.slippagePercent).toBe("2");
  });

  it("passes Preview cancellation to Agent Wallet and does not retry at higher slippage", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const gateway = {
      async quoteSwap(
        input: Parameters<AgentWalletAdapter["quoteSwap"]>[0],
        options?: Parameters<AgentWalletAdapter["quoteSwap"]>[1],
      ): Promise<AgentWalletQuote> {
        calls.push(input.slippagePercent);
        expect(options?.signal).toBe(controller.signal);
        controller.abort();
        throw new Error("cancelled read-only request");
      },
    };
    const engine = new QuoteEngine(
      gateway,
      () => 1_700_000_000_000,
      "0.5",
      "5",
      controller.signal,
    );

    await expect(engine.quote(dustBalance(), sweepPolicy())).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "preview_cancelled" },
    });
    expect(calls).toEqual(["0.5"]);
  });

  it("fails closed when the executable Agent Wallet quote route differs from the requested token route", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        fromSymbol: "USDC",
        toSymbol: "ETH",
        fromChainId: 59144,
        toChainId: 42161,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(
      engine.quote(
        dustBalance({ chainId: 59144, symbol: "USDC" }),
        sweepPolicy({ destinationChainId: 59144, destinationSymbol: "ETH" }),
      ),
    ).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
    });
  });

  it("accepts an Agent Wallet ERC-20 display-symbol alias after exact asset identity binding", async () => {
    const fake = new FakeAgentWallet([
      aliasedAllQuotesAgentWalletQuote(),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    const quote = await engine.quoteToSourceNative(
      dustBalance({ chainId: 42161, symbol: "USDC", humanAmount: "2.5" }),
      "ETH",
    );

    expect(fake.calls[0]).toMatchObject({
      fromSymbol: "USDC",
      fromAssetId: `eip155:42161/erc20:${tokenA}`,
      toAssetId: "eip155:42161/slip44:60",
    });
    expect(quote.sellSymbol).toBe("USDC");
    expect(quote.buySymbol).toBe("ETH");
  });

  it("quotes native gas top-ups as native-to-native cross-chain routes", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        quoteId: "quote-top-up",
        fromSymbol: "ETH",
        toSymbol: "POL",
        fromChainId: 59144,
        toChainId: 137,
        amount: "0.00025",
        raw: `quote:
  destAssetAmount: "1200000000000000000"
  minDestAssetAmount: "1194000000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.75");

    const quote = await engine.quoteNativeGasTopUp({
      fromChainId: 59144,
      toChainId: 137,
      fromSymbol: "ETH",
      toSymbol: "POL",
      amountHuman: "0.00025",
      userAccount,
      recipient: userAccount,
    });

    expect(fake.calls).toEqual([
      {
        fromSymbol: "ETH",
        toSymbol: "POL",
        fromAssetId: "eip155:59144/slip44:60",
        toAssetId: "eip155:137/slip44:966",
        amount: "0.00025",
        fromChainId: 59144,
        toChainId: 137,
        slippagePercent: "0.75",
      },
    ]);
    expect(quote).toMatchObject({
      sellToken: "native",
      sellSymbol: "ETH",
      buyToken: "native",
      buySymbol: "POL",
      sellAmountHuman: "0.00025",
      estimatedFeesUsd: "0.02",
      agentWalletQuoteId: "quote-top-up",
    });
  });

  it("applies the provider review window to native gas top-up quotes", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        fromSymbol: "ETH",
        toSymbol: "POL",
        fromChainId: 59144,
        toChainId: 137,
        amount: "0.00025",
        providerExpiresAtUnixSeconds: 1_700_000_059,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(engine.quoteNativeGasTopUp({
      fromChainId: 59144,
      toChainId: 137,
      fromSymbol: "ETH",
      toSymbol: "POL",
      amountHuman: "0.00025",
      userAccount,
      recipient: userAccount,
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: {
        field: "providerQuoteExpiry",
        recoveryAction: "retry_fresh_preview",
      },
    });
  });

  it("prices native gas top-up network fees from the reviewed source USD value", async () => {
    const sourceAsset = {
      assetId: "eip155:59144/slip44:60",
      chainId: 59144,
      decimals: 18,
      symbol: "ETH",
    };
    const sourceAssetHash = createHash("sha256").update(JSON.stringify(sourceAsset)).digest("hex");
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        quoteId: "quote-top-up-network-fee",
        fromSymbol: "ETH",
        toSymbol: "POL",
        fromChainId: 59144,
        toChainId: 137,
        amount: "0.002",
        destAssetAmountRaw: "1200000000000000000",
        minDestAssetAmountRaw: "1194000000000000000",
        estimatedFeesUsd: "0.02",
        selection: {
          mode: "all-quotes",
          candidateCount: 1,
          selectedIndex: 0,
          candidateSetHash: "a".repeat(64),
          selectedRouteHash: "b".repeat(64),
          appliedStrategy: ["cost", "speed"],
        },
        gasEconomics: {
          paymentMode: "native",
          gasSponsored: false,
          gasIncluded: false,
          gasIncluded7702: false,
          sourceAssetHash,
          totalSourceAmountRaw: "2000000000000000",
          swapSourceAmountRaw: "2000000000000000",
          feeUsdCoverage: "network-fee-unpriced",
          serviceFeeUsd: "0.02",
          gaslessRelayFeeUsd: "0",
          networkFee: {
            amount: "0.0001",
            symbol: "ETH",
          },
        },
        raw: JSON.stringify({
          srcChainId: 59144,
          destChainId: 137,
          srcAssetAmount: "2000000000000000",
          destAssetAmount: "1200000000000000000",
          minDestAssetAmount: "1194000000000000000",
          srcAsset: sourceAsset,
          destAsset: { symbol: "POL", decimals: 18 },
          feeData: { metabridge: { usd: "0.02" } },
          gasSponsored: false,
          gasIncluded: false,
          gasIncluded7702: false,
          networkFee: { amount: "0.0001", symbol: "ETH" },
          slippage: 0.75,
        }),
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.75");

    const quote = await engine.quoteNativeGasTopUp({
      fromChainId: 59144,
      toChainId: 137,
      fromSymbol: "ETH",
      toSymbol: "POL",
      amountHuman: "0.002",
      sourceUsdValue: "4",
      userAccount,
      recipient: userAccount,
    });

    expect(fake.calls[0]?.sourceUsdValue).toBe("4");
    expect(quote.estimatedFeesUsd).toBe("0.22");
    expect(quote.gasEconomics?.networkFee?.usd).toBe("0.2");
  });

  it("rejects native gas top-up quotes whose typed and raw economics differ", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        quoteId: "quote-top-up-mismatch",
        fromSymbol: "ETH",
        toSymbol: "POL",
        fromChainId: 59144,
        toChainId: 137,
        amount: "0.00025",
        destAssetAmountRaw: "1200000000000000001",
        minDestAssetAmountRaw: "1194000000000000000",
        raw: `quote:
  destAssetAmount: "1200000000000000000"
  minDestAssetAmount: "1194000000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
      }),
    ]);

    await expect(new QuoteEngine(fake).quoteNativeGasTopUp({
      fromChainId: 59144,
      toChainId: 137,
      fromSymbol: "ETH",
      toSymbol: "POL",
      amountHuman: "0.00025",
      userAccount,
      recipient: userAccount,
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "quoteEconomicsBinding" },
    });
  });

  it("rejects non-representable native amounts before requesting an Agent Wallet quote", async () => {
    const fake = new FakeAgentWallet([]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(engine.quoteNativeGasTopUp({
      fromChainId: 59144,
      toChainId: 137,
      fromSymbol: "ETH",
      toSymbol: "POL",
      amountHuman: "0.0000000000000000001",
      userAccount,
      recipient: userAccount,
    })).rejects.toMatchObject({ code: "AGENT_WALLET_PARSE_FAILED" });
    expect(fake.calls).toEqual([]);
  });

  it("tries the reviewed max slippage for native gas top-up quotes", async () => {
    const fake = new FakeAgentWallet([
      new Error("NO_QUOTES: No swap quotes returned"),
      new Error("NO_QUOTES: No swap quotes returned"),
      new Error("NO_QUOTES: No swap quotes returned"),
      agentWalletQuote({
        quoteId: "quote-top-up-at-max-slippage",
        fromSymbol: "ETH",
        toSymbol: "POL",
        fromChainId: 59144,
        toChainId: 137,
        amount: "0.00025",
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000, "0.5", "5");

    const quote = await engine.quoteNativeGasTopUp({
      fromChainId: 59144,
      toChainId: 137,
      fromSymbol: "ETH",
      toSymbol: "POL",
      amountHuman: "0.00025",
      userAccount,
      recipient: userAccount,
    });

    expect(fake.calls.map((call) => call.slippagePercent)).toEqual(["0.5", "1", "2", "5"]);
    expect(quote.agentWalletQuoteId).toBe("quote-top-up-at-max-slippage");
    expect(quote.slippagePercent).toBe("5");
  });

  it("fails closed when the executable Agent Wallet quote route differs from the requested native route", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        quoteId: "quote-top-up",
        fromSymbol: "ETH",
        toSymbol: "ETH",
        fromChainId: 59144,
        toChainId: 10,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(
      engine.quoteNativeGasTopUp({
        fromChainId: 59144,
        toChainId: 137,
        fromSymbol: "ETH",
        toSymbol: "POL",
        amountHuman: "0.00025",
        userAccount,
        recipient: userAccount,
      }),
    ).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
    });
  });

  it("extracts raw destination amounts and fee USD from nested Agent Wallet quote output", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        quoteId: "quote-linea",
        fromSymbol: "LINEA",
        toSymbol: "ETH",
        amount: "250",
        fromChainId: 59144,
        toChainId: 1,
        raw: `quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  requiresApproval: true
  feeData:
    metabridge:
      usd: "0.005511753062333719"
`,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    const quote = await engine.quote(
      dustBalance({
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
        balanceRaw: 250_000_000_000_000_000_000n,
        humanAmount: "250",
        usdValue: "0.6261525",
      }),
      sweepPolicy(),
    );

    expect(quote.valueRaw).toBe(372_106_937_124_085n);
    expect(quote.minBuyAmountRaw).toBe(370_246_402_438_464n);
    expect(quote.estimatedFeesUsd).toBe("0.005511753062333719");
    expect(quote.requiresApproval).toBe(true);
  });

  it("sums feeData components and uses the conservative maximum against a reported total", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        estimatedFeesUsd: "0.02",
        raw: `quote:
  destAssetAmount: "100"
  minDestAssetAmount: "90"
  feeData:
    gas:
      usd: "0.01"
    bridge:
      usd: "0.03"
`,
      }),
    ]);

    const quote = await new QuoteEngine(fake).quote(dustBalance(), sweepPolicy());

    expect(quote.estimatedFeesUsd).toBe("0.04");
  });

  it("rejects duplicate or inconsistent destination amount fields", async () => {
    const duplicate = new FakeAgentWallet([agentWalletQuote({
      raw: `quote:
  destAssetAmount: "100"
  destAssetAmount: "101"
  minDestAssetAmount: "90"
  feeData:
    gas:
      usd: "0.01"
`,
    })]);
    await expect(new QuoteEngine(duplicate).quote(dustBalance(), sweepPolicy())).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "destAssetAmount" },
    });

    const inconsistent = new FakeAgentWallet([agentWalletQuote({
      raw: `quote:
  destAssetAmount: "90"
  minDestAssetAmount: "100"
  feeData:
    gas:
      usd: "0.01"
`,
    })]);
    await expect(new QuoteEngine(inconsistent).quote(dustBalance(), sweepPolicy())).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "minDestAssetAmount" },
    });
  });

  it("fails closed when raw quote integer fields are too large for EVM amounts", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        raw: `quote:
  destAssetAmount: "${(1n << 256n).toString()}"
  minDestAssetAmount: "1"
`,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(engine.quote(dustBalance(), sweepPolicy())).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
    });
  });

  it("fails closed when raw quote fee decimals are excessively long", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        raw: `quote:
  destAssetAmount: "1"
  minDestAssetAmount: "1"
  feeData:
    metabridge:
      usd: "${"1".repeat(129)}"
`,
      }),
    ]);
    const engine = new QuoteEngine(fake, () => 1_700_000_000_000);

    await expect(engine.quote(dustBalance(), sweepPolicy())).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
    });
  });

  it.each(['"0.01', '0.01"'])("rejects a fee USD value with unpaired quotes: %s", async (feeUsd) => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        raw: `quote:
  destAssetAmount: "1"
  minDestAssetAmount: "1"
  feeData:
    gas:
      usd: ${feeUsd}
`,
      }),
    ]);

    await expect(new QuoteEngine(fake).quote(dustBalance(), sweepPolicy())).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "estimatedFeesUsd" },
    });
  });

  it("rejects duplicate feeData blocks instead of ignoring later fees", async () => {
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        raw: `quote:
  destAssetAmount: "1"
  minDestAssetAmount: "1"
  feeData:
    gas:
      usd: "0.01"
  feeData:
    bridge:
      usd: "1"
`,
      }),
    ]);

    await expect(new QuoteEngine(fake).quote(dustBalance(), sweepPolicy())).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "estimatedFeesUsd" },
    });
  });

  it("preserves buyDecimals from typed quote or raw JSON destAsset and rejects mismatched toAssetId", async () => {
    const targetErc20 = "0x1789e0043623282d5dcc7f213d703c6d8bafbb04" as const;
    const erc20Policy = sweepPolicy({
      destinationChainId: 1,
      destinationAsset: targetErc20,
      destinationSymbol: "LINEA",
    });
    const fake = new FakeAgentWallet([
      agentWalletQuote({
        toSymbol: "LINEA",
        toAssetId: `eip155:1/erc20:${targetErc20}`,
        buyDecimals: 18,
      }),
      agentWalletQuote({
        toSymbol: "USDC",
        toAssetId: `eip155:1/erc20:${targetErc20}`,
        raw: JSON.stringify({
          destAssetAmount: "1000000",
          minDestAssetAmount: "990000",
          destAsset: { decimals: 6 },
          feeData: { gas: { usd: "0.01" } },
        }),
      }),
      agentWalletQuote({
        toSymbol: "LINEA",
        toAssetId: "eip155:1/slip44:60",
      }),
    ]);

    const engine = new QuoteEngine(fake);
    const first = await engine.quote(dustBalance(), erc20Policy);
    expect(first.buyToken).toBe(targetErc20);
    expect(first.buySymbol).toBe("LINEA");
    expect(first.buyDecimals).toBe(18);

    const second = await engine.quote(dustBalance(), erc20Policy);
    expect(second.buyDecimals).toBe(6);

    await expect(engine.quote(dustBalance(), erc20Policy)).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "route" },
    });
  });

});

function aliasedAllQuotesAgentWalletQuote(): AgentWalletQuote {
  const input = {
    fromSymbol: "USDC",
    toSymbol: "ETH",
    fromAssetId: `eip155:42161/erc20:${tokenA}`,
    toAssetId: "eip155:42161/slip44:60",
    amount: "2.5",
    fromChainId: 42161,
    toChainId: 42161,
    slippagePercent: "0.5",
    quoteStrategy: [],
  };
  const candidate = {
    quoteId: "quote-aliased",
    srcChainId: 42161,
    destChainId: 42161,
    srcAsset: {
      address: tokenA,
      assetId: `eip155:42161/erc20:${tokenA}`,
      chainId: 42161,
      symbol: "USDC.E",
      decimals: 6,
    },
    destAsset: {
      assetId: "eip155:42161/slip44:60",
      chainId: 42161,
      symbol: "ETH",
      decimals: 18,
    },
    srcAssetAmount: "2500000",
    destAssetAmount: "1200000000000000",
    minDestAssetAmount: "1194000000000000",
    slippage: "0.5",
    gasIncluded: false,
    gasIncluded7702: false,
    gasSponsored: false,
    networkFee: {
      amount: "0.0001",
      symbol: "ETH",
    },
    feeData: {
      gas: {
        usd: "0.01",
      },
    },
  };
  const parsed = parseAgentWalletAllQuotesResponse(JSON.stringify({
    ok: true,
    data: {
      quoteId: "quote-aliased",
      quote: { quoteId: "quote-aliased" },
      allQuotes: [candidate],
      strategy: [],
    },
  }), input);
  return {
    quoteId: parsed.quoteId,
    fromSymbol: input.fromSymbol,
    toSymbol: input.toSymbol,
    fromAssetId: input.fromAssetId,
    toAssetId: input.toAssetId,
    fromChainId: input.fromChainId,
    toChainId: input.toChainId,
    amount: input.amount,
    slippagePercent: input.slippagePercent,
    destAssetAmountRaw: parsed.destAssetAmountRaw,
    minDestAssetAmountRaw: parsed.minDestAssetAmountRaw,
    estimatedFeesUsd: parsed.estimatedFeesUsd,
    selection: parsed.selection,
    gasEconomics: parsed.gasEconomics,
    raw: parsed.selectedRaw,
  };
}

function agentWalletQuote(overrides: Partial<AgentWalletQuote> = {}): AgentWalletQuote {
  return {
    quoteId: "quote-1",
    fromSymbol: "USDC",
    toSymbol: "ETH",
    fromChainId: 1,
    toChainId: 1,
    amount: "0.0001",
    raw: `quoteId: quote-1
quote:
  destAssetAmount: "2"
  minDestAssetAmount: "1"
  feeData:
    gas:
      usd: "0.01"
`,
    ...overrides,
  };
}

function gaslessSelectedQuote(): AgentWalletQuote {
  const sourceAsset = {
    address: "0x1111111111111111111111111111111111111111",
    assetId: "eip155:59144/erc20:0x1111111111111111111111111111111111111111",
    chainId: 59144,
    symbol: "USDC",
    decimals: 6,
  };
  const serviceFee = { amount: "20000", asset: sourceAsset, usd: "0.02" };
  const gaslessRelayFee = { amount: "10000", asset: sourceAsset, usd: "0.012" };
  const assetHash = createHash("sha256").update(JSON.stringify({
    address: sourceAsset.address,
    assetId: sourceAsset.assetId,
    chainId: sourceAsset.chainId,
    decimals: sourceAsset.decimals,
    symbol: sourceAsset.symbol,
  })).digest("hex");
  return {
    quoteId: "quote-gasless",
    fromSymbol: "USDC",
    toSymbol: "ETH",
    fromChainId: 59144,
    toChainId: 8453,
    amount: "2.5",
    slippagePercent: "0.5",
    destAssetAmountRaw: "1200000000000000",
    minDestAssetAmountRaw: "1194000000000000",
    estimatedFeesUsd: "0.032",
    selection: {
      mode: "all-quotes",
      candidateCount: 2,
      selectedIndex: 0,
      candidateSetHash: "a".repeat(64),
      selectedRouteHash: "b".repeat(64),
      appliedStrategy: ["cost", "speed"],
    },
    gasEconomics: {
      paymentMode: "gasless-relay",
      gasSponsored: false,
      gasIncluded: true,
      gasIncluded7702: true,
      sourceAssetHash: assetHash,
      totalSourceAmountRaw: "2500000",
      swapSourceAmountRaw: "2490000",
      feeUsdCoverage: "complete",
      serviceFeeUsd: "0.02",
      gaslessRelayFeeUsd: "0.012",
      serviceFeeToken: {
        chainId: 59144,
        symbol: "USDC",
        decimals: 6,
        amountRaw: "20000",
        amount: "0.02",
        usd: "0.02",
        assetHash,
      },
      feeToken: {
        chainId: 59144,
        symbol: "USDC",
        decimals: 6,
        amountRaw: "10000",
        amount: "0.01",
        usd: "0.012",
        assetHash,
      },
    },
    raw: JSON.stringify({
      quoteId: "quote-gasless",
      srcChainId: 59144,
      destChainId: 8453,
      srcAssetAmount: "2490000",
      destAssetAmount: "1200000000000000",
      minDestAssetAmount: "1194000000000000",
      srcAsset: sourceAsset,
      destAsset: { symbol: "ETH", decimals: 18 },
      feeData: { metabridge: serviceFee, txFee: gaslessRelayFee },
      gasSponsored: false,
      gasIncluded: true,
      gasIncluded7702: true,
      gasIncludedBreakdown: {
        totalSrcAssetAmount: "2500000",
        swapSrcAssetAmount: "2490000",
        gaslessRelayFee,
        serviceFee,
      },
      slippage: 0.5,
    }),
  };
}

function sweepPolicy(overrides: Record<string, unknown> = {}): SweepPolicy {
  const isPerChainNative = overrides["sweepMode"] === "per-chain-native";
  const common = {
    userAccount,
    recipient: userAccount,
    sourceChainIds: [1, 10],
    nativeGasFundingChainIds: [1, 10],
    tokenPermissions: [],
    routerPermissions: [],
    bridgePermissions: [],
    maxTotalSweepUsd: "25",
    maxGasAndFeesUsd: "2",
    minNetProfitUsd: "1",
    expiry: {
      validAfterUnixSeconds: 1_000,
      validUntilUnixSeconds: 2_000,
      maxExecutions: 1,
    },
  };
  if (isPerChainNative) {
    const {
      destinationChainId: _destinationChainId,
      destinationAsset: _destinationAsset,
      destinationSymbol: _destinationSymbol,
      sweepMode: _sweepMode,
      ...safeOverrides
    } = overrides;
    return { ...common, ...safeOverrides, sweepMode: "per-chain-native" } as SweepPolicy;
  }
  return {
    ...common,
    destinationChainId: 1,
    destinationAsset: "native",
    destinationSymbol: "ETH",
    ...overrides,
    sweepMode: (overrides["sweepMode"] as "single-destination" | undefined) ?? "single-destination",
  } as SweepPolicy;
}

function dustBalance(overrides: Partial<DustBalance> = {}): DustBalance {
  return {
    chainId: 1,
    token: tokenA,
    symbol: "USDC",
    decimals: 6,
    balanceRaw: 100n,
    humanAmount: "0.0001",
    usdValue: "2.10",
    isDust: true,
    ...overrides,
  };
}
