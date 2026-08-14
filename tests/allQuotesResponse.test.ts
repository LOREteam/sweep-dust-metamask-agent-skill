import { describe, expect, it } from "vitest";

import { parseAgentWalletAllQuotesResponse } from "../src/agentWallet/allQuotesResponse.js";
import type { QuoteSwapInput } from "../src/agentWallet/gateway.js";

const input: QuoteSwapInput = {
  fromSymbol: "USDC",
  toSymbol: "ETH",
  fromAssetId: "eip155:59144/erc20:0x1111111111111111111111111111111111111111",
  toAssetId: "eip155:8453/slip44:60",
  amount: "2.5",
  fromChainId: 59144,
  toChainId: 8453,
  slippagePercent: "0.5",
  quoteStrategy: ["cost", "speed"],
};

describe("Agent Wallet all-quotes response", () => {
  it("binds the first recommended candidate and its complete candidate set", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const second = candidate("quote-second", "1190000000000000", "0.01");

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first, second]), input);

    expect(parsed).toMatchObject({
      quoteId: "quote-first",
      destAssetAmountRaw: "1200000000000000",
      minDestAssetAmountRaw: "1194000000000000",
      estimatedFeesUsd: "0.02",
      gasEconomics: {
        paymentMode: "native",
        gasSponsored: false,
        gasIncluded: false,
        gasIncluded7702: false,
        sourceAssetHash: "46d9bde0234fce9149a3d450d42ccaac79bcd963cfa0e6c9220b82d2d735adb4",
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
      selection: {
        mode: "all-quotes",
        candidateCount: 2,
        selectedIndex: 0,
        appliedStrategy: ["cost", "speed"],
      },
    });
    expect(parsed.selection.candidateSetHash).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.selection.selectedRouteHash).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.selectedRaw).not.toContain("quote-second");
  });

  it("fails deterministically for a seeded malformed response corpus", () => {
    const random = seededRandom(0xa11c0de);
    for (let index = 0; index < 400; index += 1) {
      const stdout = randomAllQuotesPayload(random);
      expect(parserOutcome(stdout)).toEqual(parserOutcome(stdout));
    }
  });

  it("binds the returned selected quote even when it is not the first candidate", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const second = candidate("quote-second", "1190000000000000", "0.01");

    const parsed = parseAgentWalletAllQuotesResponse(response(second, [first, second]), input);

    expect(parsed).toMatchObject({
      quoteId: "quote-second",
      destAssetAmountRaw: "1190000000000000",
      estimatedFeesUsd: "0.01",
      selection: {
        mode: "all-quotes",
        candidateCount: 2,
        selectedIndex: 1,
      },
    });
    expect(parsed.selectedRaw).toContain("quote-second");
    expect(parsed.selectedRaw).not.toContain("quote-first");
  });

  it("retains a bounded provider expiry from the selected v6 quote", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      expiresAt: 1_700_000_123,
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.providerExpiresAtUnixSeconds).toBe(1_700_000_123);
  });

  it("rejects an invalid provider expiry instead of inventing freshness", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      expiresAt: "not-a-date",
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(expect.objectContaining({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: { field: "providerQuoteExpiry" },
      }));
  });

  it("accepts a compact selected quote when candidate zero carries the reviewed route", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const second = candidate("quote-second", "1190000000000000", "0.01");
    const compactSelected = { quoteId: "quote-first" };

    const parsed = parseAgentWalletAllQuotesResponse(response(compactSelected, [first, second]), input);

    expect(parsed.quoteId).toBe("quote-first");
    expect(parsed.destAssetAmountRaw).toBe("1200000000000000");
    expect(parsed.selectedRaw).toContain("srcAssetAmount");
  });

  it("accepts a top-level selected quote handle when the selected quote object omits it", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const second = candidate("quote-second", "1190000000000000", "0.01");

    const parsed = parseAgentWalletAllQuotesResponse(JSON.stringify({
      ok: true,
      data: {
        quoteId: "quote-second",
        quote: { status: "available" },
        allQuotes: [first, second],
        strategy: ["cost", "speed"],
      },
    }), input);

    expect(parsed.quoteId).toBe("quote-second");
    expect(parsed.destAssetAmountRaw).toBe("1190000000000000");
    expect(parsed.selectedRaw).toContain("quote-second");
  });

  it("rejects all-quotes candidates that carry raw execution payload fields", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      transactionRequest: {
        to: "0x2222222222222222222222222222222222222222",
        calldata: "0xdeadbeef",
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(expect.objectContaining({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: { field: "data.quote" },
      }));
  });

  it("rejects nested raw approval payload fields before retaining selectedRaw", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          amount: "0.02",
          usd: "0.02",
          approval: {
            spender: "0x3333333333333333333333333333333333333333",
            permitData: "0xdeadbeef",
          },
        },
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(expect.objectContaining({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: { field: "data.quote.feeData.metabridge.approval" },
      }));
  });

  it("recovers the selected candidate handle from a full selected route without exposing it", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const second = candidate("quote-second", "1190000000000000", "0.01");
    const selectedWithoutHandle: Record<string, unknown> = { ...second };
    delete selectedWithoutHandle["quoteId"];

    const parsed = parseAgentWalletAllQuotesResponse(JSON.stringify({
      ok: true,
      data: {
        quote: selectedWithoutHandle,
        allQuotes: [first, second],
        strategy: ["cost", "speed"],
      },
    }), input);

    expect(parsed.quoteId).toBe("quote-second");
    expect(parsed.selection.selectedIndex).toBe(1);
  });

  it("rejects a selected route without a handle when multiple candidates have the same route", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const duplicateRoute = { ...first, quoteId: "quote-second" };
    const selectedWithoutHandle: Record<string, unknown> = { ...first };
    delete selectedWithoutHandle["quoteId"];

    try {
      parseAgentWalletAllQuotesResponse(JSON.stringify({
        ok: true,
        data: {
          quote: selectedWithoutHandle,
          allQuotes: [first, duplicateRoute],
          strategy: ["cost", "speed"],
        },
      }), input);
      throw new Error("expected parse failure");
    } catch (error) {
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: {
          field: "selectedQuote",
          valueShape: {
            type: "object",
            keys: [
              "candidateRouteMatchesMultiple",
              "requestedQuoteIdAbsent",
              "selectedRouteComparable",
            ],
          },
        },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("quote-first");
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("quote-second");
    }
  });

  it("accepts Agent Wallet quote handles exposed as id aliases", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const second = candidate("quote-second", "1190000000000000", "0.01");
    const firstWithId: Record<string, unknown> = { ...first, id: first["quoteId"] };
    const secondWithId: Record<string, unknown> = { ...second, id: second["quoteId"] };
    delete firstWithId["quoteId"];
    delete secondWithId["quoteId"];

    const parsed = parseAgentWalletAllQuotesResponse(JSON.stringify({
      ok: true,
      data: {
        id: "quote-second",
        quote: { id: "quote-second" },
        allQuotes: [firstWithId, secondWithId],
        strategy: ["cost", "speed"],
      },
    }), input);

    expect(parsed.quoteId).toBe("quote-second");
    expect(parsed.destAssetAmountRaw).toBe("1190000000000000");
    expect(parsed.selection.selectedIndex).toBe(1);
  });

  it("reports only a bounded shape when the selected quote handle is missing", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");

    try {
      parseAgentWalletAllQuotesResponse(JSON.stringify({
        ok: true,
        data: {
          quote: { status: "available" },
          allQuotes: [first],
          strategy: ["cost", "speed"],
        },
      }), input);
      throw new Error("expected parse failure");
    } catch (error) {
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: {
          field: "quoteId",
          valueShape: {
            type: "object",
            keys: ["status"],
          },
        },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("available");
    }
  });

  it("keeps route hashes independent from id alias quote handles", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const parsedWithQuoteId = parseAgentWalletAllQuotesResponse(response(first, [first]), input);
    const firstWithId: Record<string, unknown> = { ...first, id: "quote-refreshed" };
    delete firstWithId["quoteId"];
    const parsedWithId = parseAgentWalletAllQuotesResponse(JSON.stringify({
      ok: true,
      data: {
        id: "quote-refreshed",
        quote: { id: "quote-refreshed" },
        allQuotes: [firstWithId],
        strategy: ["cost", "speed"],
      },
    }), input);

    expect(parsedWithId.selection.selectedRouteHash).toBe(parsedWithQuoteId.selection.selectedRouteHash);
  });

  it("accepts non-ETH native destination asset ids when they match the requested slip44 code", () => {
    const polygonInput = {
      ...input,
      toSymbol: "POL",
      toAssetId: "eip155:137/slip44:966",
      toChainId: 137,
    };
    const first = candidate("quote-first", "1200000000000000000", "0.02", {
      destChainId: 137,
      destAsset: {
        assetId: "eip155:137/slip44:966",
        chainId: 137,
        symbol: "POL",
        decimals: 18,
      },
      networkFee: {
        amount: "0.1",
        symbol: "POL",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), polygonInput);

    expect(parsed.quoteId).toBe("quote-first");
    expect(parsed.gasEconomics.networkFee).toMatchObject({
      amount: "0.1",
      symbol: "POL",
    });
  });

  it("accepts Polygon legacy MATIC as a native network fee symbol", () => {
    const polygonInput = {
      ...input,
      toSymbol: "POL",
      toAssetId: "eip155:137/slip44:966",
      toChainId: 137,
    };
    const first = candidate("quote-first", "1200000000000000000", "0.02", {
      destChainId: 137,
      destAsset: {
        assetId: "eip155:137/slip44:966",
        chainId: 137,
        symbol: "POL",
        decimals: 18,
      },
      networkFee: {
        amount: "0.1",
        symbol: "MATIC",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), polygonInput);

    expect(parsed.gasEconomics.networkFee).toMatchObject({
      amount: "0.1",
      symbol: "MATIC",
    });
  });

  it.each([
    {
      chainId: 43114,
      symbol: "AVAX",
      slip44: "9000",
      amount: "0.003",
      destAmountRaw: "1200000000000000000",
    },
    {
      chainId: 42220,
      symbol: "CELO",
      slip44: "52752",
      amount: "0.01",
      destAmountRaw: "1200000000000000000",
    },
  ])("accepts chain-qualified $symbol native network fee displays", (chain) => {
    const nativeDestinationInput = {
      ...input,
      toSymbol: chain.symbol,
      toAssetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
      toChainId: chain.chainId,
    };
    const first = candidate("quote-first", chain.destAmountRaw, "0.02", {
      destChainId: chain.chainId,
      destAsset: {
        assetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
        chainId: chain.chainId,
        symbol: chain.symbol,
        decimals: 18,
      },
      networkFee: {
        display: `${chain.symbol}:${chain.chainId} ${chain.amount}`,
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), nativeDestinationInput);

    expect(parsed.gasEconomics.networkFee).toEqual({
      amount: chain.amount,
      symbol: `${chain.symbol}:${chain.chainId}`,
    });
  });

  it("rejects chain-qualified native network fee displays for the wrong chain", () => {
    const avalancheInput = {
      ...input,
      toSymbol: "AVAX",
      toAssetId: "eip155:43114/slip44:9000",
      toChainId: 43114,
    };
    const first = candidate("quote-first", "1200000000000000000", "0.02", {
      destChainId: 43114,
      destAsset: {
        assetId: "eip155:43114/slip44:9000",
        chainId: 43114,
        symbol: "AVAX",
        decimals: 18,
      },
      networkFee: {
        display: "AVAX:1 0.003",
      },
    });

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), avalancheInput);
      throw new Error("expected parse failure");
    } catch (error) {
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: { field: "networkFee.symbol" },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("AVAX:1");
    }
  });

  it("rejects native network fee symbols outside the source and destination native tokens", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "0.0001",
        symbol: "BNB",
      },
    });

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), input);
      throw new Error("expected parse failure");
    } catch (error) {
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: { field: "networkFee.symbol" },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("BNB");
    }
  });

  it("keeps route hashes independent from volatile quote handles", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const second = candidate("quote-second", "1190000000000000", "0.01");
    const initial = parseAgentWalletAllQuotesResponse(response(first, [first, second]), input);
    const refreshedFirst = { ...first, quoteId: "quote-refreshed-first" };
    const refreshedSecond = { ...second, quoteId: "quote-refreshed-second" };
    const refreshed = parseAgentWalletAllQuotesResponse(
      response(refreshedFirst, [refreshedFirst, refreshedSecond]),
      input,
    );

    expect(refreshed.selection.candidateSetHash).toBe(initial.selection.candidateSetHash);
    expect(refreshed.selection.selectedRouteHash).toBe(initial.selection.selectedRouteHash);
  });

  it("ignores malformed non-selected candidates while binding the returned candidate set hash", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const malformedSecond = candidate("quote-second", "1190000000000000", "0.01", {
      destChainId: 1,
      minDestAssetAmount: "1300000000000000",
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first, malformedSecond]), input);

    expect(parsed.quoteId).toBe("quote-first");
    expect(parsed.selection.candidateCount).toBe(2);
    expect(parsed.selection.selectedIndex).toBe(0);
    expect(parsed.selection.candidateSetHash).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.selectedRaw).not.toContain("quote-second");
  });

  it("rejects duplicate candidate handles", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first, { ...first }]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("rejects applied strategy drift", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    const payload = JSON.parse(response(first, [first])) as {
      data: { strategy: string[] };
    };
    payload.data.strategy = ["output", "cost"];

    expect(() => parseAgentWalletAllQuotesResponse(JSON.stringify(payload), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("rejects a same-symbol quote for a different ERC-20 contract", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      srcAsset: {
        address: "0x2222222222222222222222222222222222222222",
        assetId: "eip155:59144/erc20:0x2222222222222222222222222222222222222222",
        chainId: 59144,
        symbol: "USDC",
        decimals: 6,
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("accepts an ERC-20 quote with exact address and chain identity when assetId is omitted", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      srcAsset: {
        address: "0x1111111111111111111111111111111111111111",
        chainId: 59144,
        symbol: "USDC",
        decimals: 6,
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.destAssetAmountRaw).toBe("1200000000000000");
  });

  it("accepts Agent Wallet raw destination amount aliases", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02");
    first["destAssetAmountRaw"] = first["destAssetAmount"];
    first["minDestAssetAmountRaw"] = first["minDestAssetAmount"];
    delete first["destAssetAmount"];
    delete first["minDestAssetAmount"];

    const selectedWithCanonicalNames: Record<string, unknown> = {
      ...first,
      destAssetAmount: "1200000000000000",
      minDestAssetAmount: "1194000000000000",
    };
    delete selectedWithCanonicalNames["quoteId"];
    delete selectedWithCanonicalNames["destAssetAmountRaw"];
    delete selectedWithCanonicalNames["minDestAssetAmountRaw"];

    const parsed = parseAgentWalletAllQuotesResponse(JSON.stringify({
      ok: true,
      data: {
        quote: selectedWithCanonicalNames,
        allQuotes: [first],
        strategy: ["cost", "speed"],
      },
    }), input);

    expect(parsed.quoteId).toBe("quote-first");
    expect(parsed.destAssetAmountRaw).toBe("1200000000000000");
    expect(parsed.minDestAssetAmountRaw).toBe("1194000000000000");
  });

  it("rejects conflicting canonical and raw destination amount aliases", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      destAssetAmountRaw: "1200000000000001",
      minDestAssetAmountRaw: "1180000000000000",
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("accepts an exact ERC-20 identity when the provider returns a display-symbol alias", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      srcAsset: {
        address: "0x1111111111111111111111111111111111111111",
        assetId: "eip155:59144/erc20:0x1111111111111111111111111111111111111111",
        chainId: 59144,
        symbol: "USDC.E",
        decimals: 6,
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.destAssetAmountRaw).toBe("1200000000000000");
  });

  it("rejects an ERC-20 quote that omits exact asset identity", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      srcAsset: {
        symbol: "USDC",
        decimals: 6,
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it.each([
    ["source amount", { srcAssetAmount: "2499999" }],
    ["slippage", { slippage: "1" }],
    ["destination chain", { destChainId: 59144 }],
    ["fee", { feeData: { metabridge: { usd: "-1" } } }],
    ["zero destination output", { destAssetAmount: "0" }],
    ["zero minimum output", { minDestAssetAmount: "0" }],
    ["minimum output below reviewed slippage", { minDestAssetAmount: "1" }],
    ["minimum output", { minDestAssetAmount: "1300000000000000" }],
  ])("rejects candidate %s drift", (_label, overrides) => {
    const first = candidate("quote-first", "1200000000000000", "0.02", overrides);

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("rejects malformed or failed JSON output", () => {
    expect(() => parseAgentWalletAllQuotesResponse("ok: true\n", input))
      .toThrow(/all-quotes output is invalid/);
    expect(() => parseAgentWalletAllQuotesResponse(JSON.stringify({ ok: false }), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("normalizes a 7702 gasless fee token and source-amount breakdown", () => {
    const first = gaslessCandidate();

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.032");
    expect(parsed.gasEconomics).toMatchObject({
      paymentMode: "gasless-relay",
      gasIncluded: true,
      gasIncluded7702: true,
      sourceAssetHash: "46d9bde0234fce9149a3d450d42ccaac79bcd963cfa0e6c9220b82d2d735adb4",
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
      },
      feeToken: {
        chainId: 59144,
        symbol: "USDC",
        decimals: 6,
        amountRaw: "10000",
        amount: "0.01",
        usd: "0.012",
      },
    });
    expect(parsed.gasEconomics.feeToken?.assetHash).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.gasEconomics.serviceFeeToken?.assetHash)
      .toBe(parsed.gasEconomics.sourceAssetHash);
    expect(parsed.gasEconomics.feeToken?.assetHash)
      .toBe(parsed.gasEconomics.sourceAssetHash);
    expect(parsed.gasEconomics.networkFee).toBeUndefined();
  });

  it.each([
    ["missing breakdown", { gasIncludedBreakdown: undefined }],
    ["source amount overshoot", { srcAssetAmount: "2500001" }],
    ["gasless flag drift", { gasIncluded7702: "true" }],
  ])("rejects gasless %s", (_label, overrides) => {
    const first = gaslessCandidate(overrides);

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("accepts informational native network fee on a gasless route without charging it", () => {
    const first = gaslessCandidate({
      networkFee: { amount: "0.0001", symbol: "ETH" },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.032");
    expect(parsed.gasEconomics.networkFee).toBeUndefined();
    expect(parsed.gasEconomics.paymentMode).toBe("gasless-relay");
  });

  it("prices missing gasless fee USD from source token inventory value", () => {
    const first = gaslessCandidate();
    const feeData = first["feeData"] as Record<string, Record<string, unknown>>;
    const txFee = feeData["txFee"] as Record<string, unknown>;
    delete txFee["usd"];

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), {
      ...input,
      sourceUsdValue: "2.50",
    });

    expect(parsed.estimatedFeesUsd).toBe("0.03");
    expect(parsed.gasEconomics.gaslessRelayFeeUsd).toBe("0.01");
    expect(parsed.gasEconomics.feeToken?.usd).toBe("0.01");
    expect(parsed.gasEconomics.feeUsdCoverage).toBe("complete");
  });

  it("accepts total USD aliases for Agent Wallet gasless fee entries", () => {
    const first = gaslessCandidate();
    const feeData = first["feeData"] as Record<string, Record<string, unknown>>;
    const serviceFee = feeData["metabridge"] as Record<string, unknown>;
    const txFee = feeData["txFee"] as Record<string, unknown>;
    serviceFee["totalUsd"] = serviceFee["usd"];
    txFee["totalUSD"] = txFee["usd"];
    delete serviceFee["usd"];
    delete txFee["usd"];

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.032");
    expect(parsed.gasEconomics.serviceFeeUsd).toBe("0.02");
    expect(parsed.gasEconomics.gaslessRelayFeeUsd).toBe("0.012");
    expect(parsed.gasEconomics.feeUsdCoverage).toBe("complete");
  });

  it("rejects missing fee USD without matching source token price evidence", () => {
    const first = gaslessCandidate();
    const feeData = first["feeData"] as Record<string, Record<string, unknown>>;
    const txFee = feeData["txFee"] as Record<string, unknown>;
    delete txFee["usd"];

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("rejects fee-token drift between feeData and gasless breakdown", () => {
    const first = gaslessCandidate();
    const breakdown = first["gasIncludedBreakdown"] as Record<string, unknown>;
    first["gasIncludedBreakdown"] = {
      ...breakdown,
      gaslessRelayFee: {
        ...(breakdown["gaslessRelayFee"] as Record<string, unknown>),
        amount: "10001",
      },
    };

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("accepts a native-paid quote with provider-priced USD fees but no native network fee amount", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: undefined,
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.02");
    expect(parsed.gasEconomics.paymentMode).toBe("native");
    expect(parsed.gasEconomics.feeUsdCoverage).toBe("complete");
    expect(parsed.gasEconomics.networkFee).toBeUndefined();
  });

  it("accepts common Agent Wallet USD fee alias shapes", () => {
    const first = candidate("quote-first", "1200000000000000", "0", {
      networkFee: undefined,
    });
    first["feeData"] = {
      metabridge: { estimatedFeeUsd: "0.02" },
      network: { networkFeeUSD: "0.03 USD" },
      provider: { feeAmountUsd: { amount: "0.04" } },
      relay: { feeUSD: { display: "$0.01" } },
      total: { totalFeeUsd: "0.05" },
    };

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.15");
    expect(parsed.gasEconomics.serviceFeeUsd).toBe("0.02");
    expect(parsed.gasEconomics.gaslessRelayFeeUsd).toBe("0");
    expect(parsed.gasEconomics.feeUsdCoverage).toBe("complete");
  });

  it("accepts Agent Wallet feeData array entries with bounded names", () => {
    const first = candidate("quote-first", "1200000000000000", "0", {
      networkFee: undefined,
    });
    first["feeData"] = [
      { name: "metabridge", estimatedFeeUsd: "0.02" },
      { type: "network", networkFeeUSD: "0.03 USD" },
      { key: "provider", feeAmountUsd: { amount: "0.04" } },
    ];

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.09");
    expect(parsed.gasEconomics.serviceFeeUsd).toBe("0.02");
    expect(parsed.gasEconomics.feeUsdCoverage).toBe("complete");
  });

  it("accepts Agent Wallet feeData array label aliases for fee classification", () => {
    const first = candidate("quote-first", "1200000000000000", "0", {
      networkFee: undefined,
    });
    first["feeData"] = [
      { label: "metabridge", estimatedFeeUsd: "0.02" },
      { label: "network", networkFeeUSD: "0.03 USD" },
    ];

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.05");
    expect(parsed.gasEconomics.serviceFeeUsd).toBe("0.02");
    expect(parsed.gasEconomics.feeUsdCoverage).toBe("complete");
  });

  it("rejects duplicate Agent Wallet feeData array names", () => {
    const first = candidate("quote-first", "1200000000000000", "0", {
      networkFee: undefined,
    });
    first["feeData"] = [
      { name: "network", networkFeeUSD: "0.02 USD" },
      { type: "network", networkFeeUSD: "0.03 USD" },
    ];

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("accepts a native-paid quote with provider-priced USD fees and USD-display network fee amount", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "0.02 USD",
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.02");
    expect(parsed.gasEconomics.paymentMode).toBe("native");
    expect(parsed.gasEconomics.feeUsdCoverage).toBe("complete");
    expect(parsed.gasEconomics.networkFee).toBeUndefined();
  });

  it("accepts a native-paid quote with provider-priced USD fees and source-token-display network fee amount", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "0.02 USDC",
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.02");
    expect(parsed.gasEconomics.paymentMode).toBe("native");
    expect(parsed.gasEconomics.feeUsdCoverage).toBe("complete");
    expect(parsed.gasEconomics.networkFee).toBeUndefined();
  });

  it("rejects USD-display network fee amounts without provider-priced USD fee evidence", () => {
    const first = candidate("quote-first", "1200000000000000", "0", {
      networkFee: {
        amount: "0.02 USD",
        symbol: "ETH",
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("rejects source-token-display network fee amounts without provider-priced USD fee evidence", () => {
    const first = candidate("quote-first", "1200000000000000", "0", {
      networkFee: {
        amount: "0.02 USDC",
        symbol: "ETH",
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("accepts numeric native network fee amounts when they normalize to bounded decimals", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: 0.0001,
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
  });

  it("accepts scientific-notation numeric native network fee amounts when they normalize safely", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: 1e-8,
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.gasEconomics.networkFee?.amount).toBe("0.00000001");
  });

  it("accepts bounded native network fee amount strings with a trailing unit label", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "0.0001 ETH",
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
  });

  it("accepts bounded native network fee display strings with approximation and parenthetical labels", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "~0.0001 ETH (estimated)",
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
  });

  it("accepts bounded native network fee amount strings without a unit separator", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "0.0001ETH",
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
  });

  it("accepts bounded native network fee amount strings with a chain-qualified native unit", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "0.0001 ETH:10",
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
  });

  it("accepts Avalanche and Celo chain-qualified native network fee units", () => {
    for (const chain of [
      { chainId: 43114, symbol: "AVAX", slip44: "9000" },
      { chainId: 42220, symbol: "CELO", slip44: "52752" },
    ]) {
      const chainInput: QuoteSwapInput = {
        ...input,
        toSymbol: chain.symbol,
        toAssetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
        toChainId: chain.chainId,
      };
      const first = candidate("quote-first", "1200000000000000", "0.02", {
        destChainId: chain.chainId,
        destAsset: {
          assetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
          chainId: chain.chainId,
          symbol: chain.symbol,
          decimals: 18,
        },
        networkFee: {
          amount: `0.0001 ${chain.symbol}:${chain.chainId}`,
          symbol: chain.symbol,
        },
      });

      const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), chainInput);

      expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
      expect(parsed.gasEconomics.networkFee?.symbol).toBe(chain.symbol);
    }
  });

  it("accepts Avalanche and Celo leading chain-qualified native network fee units", () => {
    for (const chain of [
      { chainId: 43114, symbol: "AVAX", slip44: "9000" },
      { chainId: 42220, symbol: "CELO", slip44: "52752" },
    ]) {
      const chainInput: QuoteSwapInput = {
        ...input,
        toSymbol: chain.symbol,
        toAssetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
        toChainId: chain.chainId,
      };
      const first = candidate("quote-first", "1200000000000000", "0.02", {
        destChainId: chain.chainId,
        destAsset: {
          assetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
          chainId: chain.chainId,
          symbol: chain.symbol,
          decimals: 18,
        },
        networkFee: {
          amount: `${chain.symbol}:${chain.chainId} 0.0001`,
          symbol: chain.symbol,
        },
      });

      const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), chainInput);

      expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
      expect(parsed.gasEconomics.networkFee?.symbol).toBe(chain.symbol);
    }
  });

  it("accepts Avalanche and Celo chain-qualified native network fee value aliases", () => {
    for (const chain of [
      { chainId: 43114, symbol: "AVAX", slip44: "9000" },
      { chainId: 42220, symbol: "CELO", slip44: "52752" },
    ]) {
      const chainInput: QuoteSwapInput = {
        ...input,
        toSymbol: chain.symbol,
        toAssetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
        toChainId: chain.chainId,
      };
      const first = candidate("quote-first", "1200000000000000", "0.02", {
        destChainId: chain.chainId,
        destAsset: {
          assetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
          chainId: chain.chainId,
          symbol: chain.symbol,
          decimals: 18,
        },
        networkFee: {
          value: `${chain.symbol}:${chain.chainId} 0.0001`,
          symbol: chain.symbol,
        },
      });

      const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), chainInput);

      expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
      expect(parsed.gasEconomics.networkFee?.symbol).toBe(chain.symbol);
    }
  });

  it("accepts Avalanche and Celo native network fee formatted amount and symbol aliases", () => {
    for (const chain of [
      { chainId: 43114, symbol: "AVAX", slip44: "9000" },
      { chainId: 42220, symbol: "CELO", slip44: "52752" },
    ]) {
      const chainInput: QuoteSwapInput = {
        ...input,
        toSymbol: chain.symbol,
        toAssetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
        toChainId: chain.chainId,
      };
      const first = candidate("quote-first", "1200000000000000", "0.02", {
        destChainId: chain.chainId,
        destAsset: {
          assetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
          chainId: chain.chainId,
          symbol: chain.symbol,
          decimals: 18,
        },
        networkFee: {
          formattedAmount: "0.0001",
          assetSymbol: chain.symbol,
        },
      });

      const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), chainInput);

      expect(parsed.gasEconomics.networkFee).toMatchObject({
        amount: "0.0001",
        symbol: chain.symbol,
      });
    }
  });

  it("accepts Avalanche and Celo native network fee display value aliases", () => {
    for (const chain of [
      { chainId: 43114, symbol: "AVAX", slip44: "9000" },
      { chainId: 42220, symbol: "CELO", slip44: "52752" },
    ]) {
      const chainInput: QuoteSwapInput = {
        ...input,
        toSymbol: chain.symbol,
        toAssetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
        toChainId: chain.chainId,
      };
      const first = candidate("quote-first", "1200000000000000", "0.02", {
        destChainId: chain.chainId,
        destAsset: {
          assetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
          chainId: chain.chainId,
          symbol: chain.symbol,
          decimals: 18,
        },
        networkFee: {
          displayValue: `${chain.symbol}:${chain.chainId} 0.0001`,
          nativeSymbol: chain.symbol,
        },
      });

      const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), chainInput);

      expect(parsed.gasEconomics.networkFee).toMatchObject({
        amount: "0.0001",
        symbol: chain.symbol,
      });
    }
  });

  it("accepts Avalanche and Celo native network fee symbols nested in amount objects", () => {
    for (const chain of [
      { chainId: 43114, symbol: "AVAX", slip44: "9000" },
      { chainId: 42220, symbol: "CELO", slip44: "52752" },
    ]) {
      const chainInput: QuoteSwapInput = {
        ...input,
        toSymbol: chain.symbol,
        toAssetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
        toChainId: chain.chainId,
      };
      const first = candidate("quote-first", "1200000000000000", "0.02", {
        destChainId: chain.chainId,
        destAsset: {
          assetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
          chainId: chain.chainId,
          symbol: chain.symbol,
          decimals: 18,
        },
        networkFee: {
          amount: {
            valueRaw: "100000000000000",
            decimals: 18,
            symbol: chain.symbol,
          },
        },
      });

      const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), chainInput);

      expect(parsed.gasEconomics.networkFee).toMatchObject({
        amount: "0.0001",
        symbol: chain.symbol,
      });
    }
  });

  it("accepts Avalanche and Celo native network fee raw amounts with nested asset symbols", () => {
    for (const chain of [
      { chainId: 43114, symbol: "AVAX", slip44: "9000" },
      { chainId: 42220, symbol: "CELO", slip44: "52752" },
    ]) {
      const chainInput: QuoteSwapInput = {
        ...input,
        toSymbol: chain.symbol,
        toAssetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
        toChainId: chain.chainId,
      };
      const first = candidate("quote-first", "1200000000000000", "0.02", {
        destChainId: chain.chainId,
        destAsset: {
          assetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
          chainId: chain.chainId,
          symbol: chain.symbol,
          decimals: 18,
        },
        networkFee: {
          amountRaw: "100000000000000",
          decimals: 18,
          asset: { symbol: chain.symbol },
        },
      });

      const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), chainInput);

      expect(parsed.gasEconomics.networkFee).toMatchObject({
        amount: "0.0001",
        symbol: chain.symbol,
      });
    }
  });

  it("accepts Avalanche and Celo native network fee raw amounts nested under value aliases", () => {
    for (const chain of [
      { chainId: 43114, symbol: "AVAX", slip44: "9000" },
      { chainId: 42220, symbol: "CELO", slip44: "52752" },
    ]) {
      const chainInput: QuoteSwapInput = {
        ...input,
        toSymbol: chain.symbol,
        toAssetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
        toChainId: chain.chainId,
      };
      const first = candidate("quote-first", "1200000000000000", "0.02", {
        destChainId: chain.chainId,
        destAsset: {
          assetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
          chainId: chain.chainId,
          symbol: chain.symbol,
          decimals: 18,
        },
        networkFee: {
          value: {
            amountRaw: "100000000000000",
            decimals: 18,
            nativeToken: { symbol: chain.symbol },
          },
        },
      });

      const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), chainInput);

      expect(parsed.gasEconomics.networkFee).toMatchObject({
        amount: "0.0001",
        symbol: chain.symbol,
      });
    }
  });

  it("reports only a bounded shape for invalid native network fee value aliases", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        value: "0.0001 ETH or quote-secret 0x1111111111111111111111111111111111111111",
        symbol: "ETH",
      },
    });

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), input);
      throw new Error("expected parse failure");
    } catch (error) {
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: {
          field: "networkFee.amount",
          valueShape: {
            type: "string",
            stringLength: "33-128",
          },
        },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("quote-secret");
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("0x1111111111111111111111111111111111111111");
    }
  });

  it("rejects nested native network fee symbol drift without leaking raw diagnostics", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: {
          valueRaw: "100000000000000",
          decimals: 18,
          symbol: "AVAX:43114",
          quoteId: "quote-secret",
        },
      },
    });

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), input);
      throw new Error("expected parse failure");
    } catch (error) {
      const serialized = JSON.stringify((error as { details?: unknown }).details);
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: { field: "networkFee.symbol" },
      });
      expect(serialized).not.toContain("100000000000000");
      expect(serialized).not.toContain("AVAX");
      expect(serialized).not.toContain("quote-secret");
    }
  });

  it("rejects leading chain-qualified native network fee unit drift", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "AVAX:43114 0.0001",
        symbol: "ETH",
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("accepts bounded native network fee amount strings with a leading unit label", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "ETH: 0.0001",
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
  });

  it("rejects native network fee amount unit drift", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "0.0001MATIC",
        symbol: "ETH",
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("reports only a bounded unit category for native network fee amount unit drift", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "0.0001MATIC",
        symbol: "ETH",
      },
    });

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), input);
      throw new Error("expected parse failure");
    } catch (error) {
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: {
          field: "networkFee.amount",
          valueShape: {
            type: "string",
            stringLength: "1-32",
            stringPattern: "amount-unit",
            stringUnitRelation: "differs-symbol",
            stringUnitCategory: "symbol",
          },
        },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("0.0001");
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("MATIC");
    }
  });

  it("rejects leading native network fee amount unit drift", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "MATIC: 0.0001",
        symbol: "ETH",
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("accepts bounded native network fee amounts nested in display objects", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: {
          formatted: "0.0001 ETH (estimated)",
        },
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
  });

  it("accepts explicit raw native network fee amount objects with decimals", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: {
          amountRaw: "100000000000000",
          decimals: 18,
        },
        symbol: "ETH",
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.gasEconomics.networkFee?.amount).toBe("0.0001");
  });

  it("rejects explicit raw native network fee amount objects without decimals", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: {
          amountRaw: "100000000000000",
        },
        symbol: "ETH",
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("reports only a bounded shape for invalid native network fee amount objects", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: {
          "0x1111111111111111111111111111111111111111": "100000000000000",
          amountRaw: "100000000000000",
        },
        symbol: "ETH",
      },
    });

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), input);
      throw new Error("expected parse failure");
    } catch (error) {
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: {
          field: "networkFee.amount",
          valueShape: {
            type: "object",
            keys: ["amountRaw", "unsafe-key"],
          },
        },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("100000000000000");
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("0x1111111111111111111111111111111111111111");
    }
  });

  it("reports only a bounded length bucket for invalid native network fee strings", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "0.0001 ETH or more",
        symbol: "ETH",
      },
    });

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), input);
      throw new Error("expected parse failure");
    } catch (error) {
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: {
          field: "networkFee.amount",
          valueShape: {
            type: "string",
            stringLength: "1-32",
            stringPattern: "digits",
          },
        },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("0.0001");
    }
  });

  it("rejects native network fee amount strings with extra text", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: "0.0001 ETH or more",
        symbol: "ETH",
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("rejects numeric native network fee amounts that round to zero", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      networkFee: {
        amount: 1e-24,
        symbol: "ETH",
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("accepts metabridge fee amounts without optional token identity", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          amount: "123",
          usd: "0.02",
        },
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.02");
    expect(parsed.gasEconomics.serviceFeeUsd).toBe("0.02");
    expect(parsed.gasEconomics.serviceFeeToken).toBeUndefined();
  });

  it("accepts bounded fee USD aliases from Agent Wallet output", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          amountUsd: "0.02",
        },
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.02");
    expect(parsed.gasEconomics.serviceFeeUsd).toBe("0.02");
  });

  it("accepts bounded display-object fee USD aliases from Agent Wallet output", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          usd: {
            display: "$0.02",
          },
          amountUsd: {
            formatted: "0.02 USD",
          },
        },
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.02");
    expect(parsed.gasEconomics.serviceFeeUsd).toBe("0.02");
  });

  it("accepts bounded value and humanAmount display-object fee USD aliases from Agent Wallet output", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          usdValue: {
            value: "USD: 0.01",
          },
          valueUsd: {
            humanAmount: "<0.01 USD (estimated)",
          },
        },
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.01");
    expect(parsed.gasEconomics.serviceFeeUsd).toBe("0.01");
  });

  it("rejects conflicting nested display-object fee USD aliases without leaking display text", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          usdValue: {
            value: "USD: 0.01",
          },
          valueUsd: {
            humanAmount: "0.02 USD",
          },
        },
      },
    });

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), input);
      throw new Error("expected parse failure");
    } catch (error) {
      const serialized = JSON.stringify((error as { details?: unknown }).details);
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: {
          field: "feeData.metabridge.usd",
        },
      });
      expect(serialized).not.toContain("USD: 0.01");
      expect(serialized).not.toContain("0.02 USD");
    }
  });

  it("accepts bounded txFee display-object USD aliases from Agent Wallet gasless output", () => {
    const first = gaslessCandidate();
    const feeData = first["feeData"] as Record<string, unknown>;
    const previousTxFee = feeData["txFee"] as Record<string, unknown>;
    const txFee = {
      ...previousTxFee,
      usdValue: {
        value: "USD: 0.011",
      },
      valueUsd: {
        humanAmount: "<0.011 USD (estimated)",
      },
      usd: undefined,
    };
    feeData["txFee"] = txFee;
    const breakdown = first["gasIncludedBreakdown"] as Record<string, unknown>;
    breakdown["gaslessRelayFee"] = txFee;

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.031");
    expect(parsed.gasEconomics.serviceFeeUsd).toBe("0.02");
    expect(parsed.gasEconomics.gaslessRelayFeeUsd).toBe("0.011");
  });

  it("rejects conflicting txFee display-object USD aliases without leaking display text", () => {
    const first = gaslessCandidate();
    const feeData = first["feeData"] as Record<string, unknown>;
    const previousTxFee = feeData["txFee"] as Record<string, unknown>;
    const txFee = {
      ...previousTxFee,
      usdValue: {
        value: "USD: 0.011",
      },
      valueUsd: {
        humanAmount: "0.012 USD",
      },
      usd: undefined,
    };
    feeData["txFee"] = txFee;
    const breakdown = first["gasIncludedBreakdown"] as Record<string, unknown>;
    breakdown["gaslessRelayFee"] = txFee;

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), input);
      throw new Error("expected parse failure");
    } catch (error) {
      const serialized = JSON.stringify((error as { details?: unknown }).details);
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: {
          field: "feeData.txFee.usd",
        },
      });
      expect(serialized).not.toContain("USD: 0.011");
      expect(serialized).not.toContain("0.012 USD");
    }
  });

  it("rejects conflicting fee USD aliases from Agent Wallet output", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          usd: "0.02",
          amountUsd: "0.03",
        },
      },
    });

    expect(() => parseAgentWalletAllQuotesResponse(response(first, [first]), input))
      .toThrow(/all-quotes output is invalid/);
  });

  it("reports only a bounded shape when fee USD evidence is missing", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          amount: "123",
          label: "provider fee",
        },
      },
    });

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), input);
      throw new Error("expected parse failure");
    } catch (error) {
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: {
          field: "feeData.metabridge.usd",
          valueShape: {
            type: "object",
            keys: ["amount", "label"],
          },
        },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("123");
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("provider fee");
    }
  });

  it("redacts nested quote identifiers, token addresses, and calldata from fee parse diagnostics", () => {
    const address = "0x9999999999999999999999999999999999999999";
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          amount: "123",
          quoteId: "quote-secret",
          tokenAddress: address,
          unsafe: { address, quoteId: "quote-nested-secret" },
        },
      },
    });

    try {
      parseAgentWalletAllQuotesResponse(response(first, [first]), input);
      throw new Error("expected parse failure");
    } catch (error) {
      const serialized = JSON.stringify((error as { details?: unknown }).details);
      expect(error).toMatchObject({
        code: "AGENT_WALLET_PARSE_FAILED",
        details: {
          field: "feeData.metabridge.usd",
          valueShape: {
            type: "object",
            keys: ["amount", "unsafe", "unsafe-payload-key"],
          },
        },
      });
      expect(serialized).not.toContain("quoteId");
      expect(serialized).not.toContain("tokenAddress");
      expect(serialized).not.toContain("quote-secret");
      expect(serialized).not.toContain("quote-nested-secret");
      expect(serialized).not.toContain(address);
    }
  });

  it("accepts non-raw optional metabridge fee token amounts", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          amount: "0.02",
          asset: {
            address: "0x1111111111111111111111111111111111111111",
            assetId: "eip155:59144/erc20:0x1111111111111111111111111111111111111111",
            chainId: 59144,
            symbol: "USDC",
            decimals: 6,
          },
          usd: "0.02",
        },
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.02");
    expect(parsed.gasEconomics.serviceFeeUsd).toBe("0.02");
    expect(parsed.gasEconomics.serviceFeeToken).toBeUndefined();
  });

  it("accepts zero optional metabridge fee token amounts", () => {
    const first = candidate("quote-first", "1200000000000000", "0.02", {
      feeData: {
        metabridge: {
          amount: "0",
          asset: {
            address: "0x1111111111111111111111111111111111111111",
            assetId: "eip155:59144/erc20:0x1111111111111111111111111111111111111111",
            chainId: 59144,
            symbol: "USDC",
            decimals: 6,
          },
          usd: "0.02",
        },
      },
    });

    const parsed = parseAgentWalletAllQuotesResponse(response(first, [first]), input);

    expect(parsed.estimatedFeesUsd).toBe("0.02");
    expect(parsed.gasEconomics.serviceFeeToken).toBeUndefined();
  });
});

function candidate(
  quoteId: string,
  destAssetAmount: string,
  feeUsd: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const reviewedMinimum = (BigInt(destAssetAmount) * 995n) / 1000n;
  return {
    quoteId,
    srcChainId: 59144,
    destChainId: 8453,
    srcAssetAmount: "2500000",
    destAssetAmount,
    minDestAssetAmount: reviewedMinimum.toString(),
    srcAsset: {
      address: "0x1111111111111111111111111111111111111111",
      assetId: "eip155:59144/erc20:0x1111111111111111111111111111111111111111",
      chainId: 59144,
      symbol: "USDC",
      decimals: 6,
    },
    destAsset: {
      assetId: "eip155:8453/slip44:60",
      chainId: 8453,
      symbol: "ETH",
      decimals: 18,
    },
    feeData: {
      metabridge: {
        usd: feeUsd,
      },
    },
    gasSponsored: false,
    gasIncluded: false,
    gasIncluded7702: false,
    networkFee: {
      amount: "0.0001",
      symbol: "ETH",
    },
    slippage: 0.5,
    ...overrides,
  };
}

function gaslessCandidate(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const sourceAsset = {
    address: "0x1111111111111111111111111111111111111111",
    assetId: "eip155:59144/erc20:0x1111111111111111111111111111111111111111",
    chainId: 59144,
    symbol: "USDC",
    decimals: 6,
  };
  const serviceFee = {
    amount: "20000",
    asset: sourceAsset,
    usd: "0.02",
  };
  const gaslessRelayFee = {
    amount: "10000",
    asset: sourceAsset,
    usd: "0.012",
  };
  return candidate("quote-gasless", "1200000000000000", "0.02", {
    srcAssetAmount: "2490000",
    srcAsset: sourceAsset,
    feeData: {
      metabridge: serviceFee,
      txFee: gaslessRelayFee,
    },
    gasSponsored: false,
    gasIncluded: true,
    gasIncluded7702: true,
    networkFee: undefined,
    gasIncludedBreakdown: {
      totalSrcAssetAmount: "2500000",
      swapSrcAssetAmount: "2490000",
      gaslessRelayFee,
      serviceFee,
    },
    ...overrides,
  });
}

function response(
  selected: Record<string, unknown>,
  candidates: Record<string, unknown>[],
): string {
  return JSON.stringify({
    ok: true,
    data: {
      quoteId: selected["quoteId"],
      quote: selected,
      allQuotes: candidates,
      strategy: ["cost", "speed"],
      warnings: [],
    },
  });
}

function parserOutcome(stdout: string): Record<string, unknown> {
  try {
    const parsed = parseAgentWalletAllQuotesResponse(stdout, input);
    return {
      result: "ok",
      quoteId: parsed.quoteId,
      candidateCount: parsed.selection.candidateCount,
      candidateSetHash: parsed.selection.candidateSetHash,
    };
  } catch (error) {
    return {
      result: "error",
      name: error instanceof Error ? error.name : "non-error",
      message: error instanceof Error ? error.message : "non-error",
    };
  }
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomAllQuotesPayload(random: () => number): string {
  const primitives: unknown[] = [null, true, false, 0, -1, "", "PENDING", "0x", [], {}];
  const keys = ["ok", "data", "quote", "quoteId", "allQuotes", "strategy", "__proto__", "calldata"];
  const object: Record<string, unknown> = {};
  const count = Math.floor(random() * 24);
  for (let index = 0; index < count; index += 1) {
    const key = keys[Math.floor(random() * keys.length)] ?? "unknown";
    object[key] = primitives[Math.floor(random() * primitives.length)];
  }
  const encoded = random() < 0.2
    ? `${JSON.stringify(object).slice(0, Math.floor(random() * 8))}{invalid`
    : JSON.stringify(object);
  return encoded.slice(0, 8_192);
}
