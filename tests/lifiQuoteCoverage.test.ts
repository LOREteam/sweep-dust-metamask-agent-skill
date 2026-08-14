import { describe, expect, it } from "vitest";

import { runLifiQuoteCoverage } from "../src/operator/lifiQuoteCoverage.js";

const wallet = "0x1111111111111111111111111111111111111111" as const;
const token = "0x2222222222222222222222222222222222222222" as const;

describe("LI.FI quote coverage", () => {
  it("returns aggregate route coverage without transaction data", async () => {
    const report = await runLifiQuoteCoverage({
      userAddress: wallet,
      destinationChainId: 8453,
      candidates: [{ chainId: 1, token, amountRaw: "1000000" }],
      fetch: async (url) => {
        expect(String(url)).toContain("fromAddress=0x1111111111111111111111111111111111111111");
        return new Response(JSON.stringify({
          action: { fromChainId: 1, toChainId: 8453 },
          estimate: { toAmount: "10", toAmountMin: "9" },
          transactionRequest: { data: "0xdeadbeef" },
        }), { status: 200 });
      },
    });

    expect(report).toMatchObject({
      provider: "lifi",
      execution: "quote-only",
      routeAvailableCount: 1,
      routeUnavailableCount: 0,
      providerErrorCount: 0,
      privacy: { sendsTransactionData: false },
    });
    expect(JSON.stringify(report)).not.toContain("deadbeef");
    expect(JSON.stringify(report)).not.toContain(token);
    expect(JSON.stringify(report)).not.toContain(wallet);
  });

  it("treats malformed, unavailable, and missing-raw quotes as non-executable coverage outcomes", async () => {
    const report = await runLifiQuoteCoverage({
      userAddress: wallet,
      destinationChainId: 8453,
      candidates: [
        { chainId: 1, token, amountRaw: "1000000" },
        { chainId: 10, token: "0x3333333333333333333333333333333333333333", amountRaw: "0" },
      ],
      fetch: async () => new Response(JSON.stringify({ action: {}, estimate: {} }), { status: 200 }),
    });

    expect(report).toMatchObject({
      candidateCount: 2,
      attemptedCount: 1,
      routeAvailableCount: 0,
      routeUnavailableCount: 1,
      skippedRawBalanceCount: 1,
    });
  });

  it("fails closed for unsafe provider configuration", async () => {
    await expect(runLifiQuoteCoverage({
      userAddress: wallet,
      destinationChainId: 8453,
      candidates: [],
      baseUrl: "http://li.quest/?token=private",
    })).rejects.toMatchObject({ code: "INVARIANT_FAILED" });
  });

  it.each([
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://localhost/",
    "https://li.quest.attacker.example/",
    "https://li.quest/alternate/",
  ])("rejects an unreviewed native-fetch origin %s before fetch", async (baseUrl) => {
    await expect(runLifiQuoteCoverage({
      userAddress: wallet,
      destinationChainId: 8453,
      candidates: [],
      baseUrl,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { field: "baseUrl" },
    });
  });

  it("allows a custom HTTPS URL only behind an injected transport and never with credentials", async () => {
    const fetchMock = async () => new Response(JSON.stringify({ action: {}, estimate: {} }), { status: 200 });
    await expect(runLifiQuoteCoverage({
      userAddress: wallet,
      destinationChainId: 8453,
      candidates: [{ chainId: 1, token, amountRaw: "1" }],
      baseUrl: "https://test-fixture.invalid/",
      fetch: fetchMock,
    })).resolves.toMatchObject({ attemptedCount: 1, apiKeyConfigured: false });

    await expect(runLifiQuoteCoverage({
      userAddress: wallet,
      destinationChainId: 8453,
      candidates: [],
      baseUrl: "https://test-fixture.invalid/",
      apiKey: "fixture-secret",
      fetch: fetchMock,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { field: "baseUrl" },
    });
  });

  it("returns bounded provider error categories without response details", async () => {
    const report = await runLifiQuoteCoverage({
      userAddress: wallet,
      destinationChainId: 8453,
      candidates: [{ chainId: 1, token, amountRaw: "1000000" }],
      fetch: async () => new Response("{}", { status: 429 }),
    });

    expect(report).toMatchObject({
      providerErrorCount: 1,
      providerErrorCounts: { rateLimited: 1, unavailable: 0, invalidResponse: 0 },
    });
  });
});
