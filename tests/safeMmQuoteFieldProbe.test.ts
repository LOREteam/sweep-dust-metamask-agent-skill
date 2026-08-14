import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

type ProbeModule = {
  parseProbeArgs(argv: string[]): {
    fromSymbol: string;
    toSymbol: string;
    amount: string;
    fromChainId: number;
    toChainId: number;
    slippagePercent: string;
    quoteStrategy: string[];
  };
  assertSupportedProbeChains(
    input: { fromChainId: number; toChainId: number },
    supportedChainIds: number[],
  ): void;
  runProbe(
    argv: string[],
    dependencies: {
      quoteGateway: {
        quoteSwap(input: unknown, options: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
      };
      classifyError(error: unknown): string;
      supportedChainIds: number[];
      timeoutMilliseconds?: number;
    },
  ): Promise<number>;
};

const scriptPath = resolve("scripts/safe-mm-quote-field-probe.mjs");
const probe = await import(pathToFileURL(scriptPath).href) as ProbeModule;

describe("safe mm quote field probe", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("requires an explicit source, destination, and slippage", () => {
    const input = probe.parseProbeArgs(["USDC", "0.01", "8453", "ETH", "8453", "0.5"]);
    expect(input).toEqual({
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "0.01",
      fromChainId: 8453,
      toChainId: 8453,
      slippagePercent: "0.5",
      quoteStrategy: ["cost", "speed"],
    });
    expect(() => probe.parseProbeArgs(["USDC", "0.01", "8453", "ETH", "8453"])).toThrow(
      "Invalid quote probe argument",
    );
    expect(() => probe.assertSupportedProbeChains(input, [1, 59144])).toThrow("Invalid quote probe argument");
    expect(() => probe.assertSupportedProbeChains(input, [8453])).not.toThrow();
  });

  it.each([
    ["USDC&whoami", "0.01", "8453", "ETH", "8453", "0.5"],
    ["USDC", "0.01|whoami", "8453", "ETH", "8453", "0.5"],
    ["USDC", "0.01", "8453;whoami", "ETH", "8453", "0.5"],
    ["USDC", "0.01", "8453", "ETH", "8453", "10.0001"],
    ["USDC", "0", "8453", "ETH", "8453", "0.5"],
    ["USDC", "1e-3", "8453", "ETH", "8453", "0.5"],
    ["USDC", "1234567890123456789", "8453", "ETH", "8453", "0.5"],
  ])("rejects unsafe or out-of-policy argv %#", (...argv) => {
    expect(() => probe.parseProbeArgs(argv)).toThrow("Invalid quote probe argument");
  });

  it("uses the project adapter instead of a shell-backed child process", () => {
    const source = readFileSync(scriptPath, "utf8");
    expect(source).toContain("AgentWalletAdapter");
    expect(source).not.toContain("execFileSync");
    expect(source).not.toContain("shell: true");
    expect(source).not.toContain('toSymbol = "ETH"');
    expect(source).not.toContain('toChainIdText = "8453"');
  });

  it("returns nonzero and ok false for a bounded quote failure", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const result = await probe.runProbe(
      ["USDC", "0.01", "8453", "ETH", "8453", "0.5"],
      {
        supportedChainIds: [8453],
        quoteGateway: {
          quoteSwap: async () => {
            throw new Error("raw provider secret");
          },
        },
        classifyError: () => "backend_timeout",
      },
    );

    expect(result).toBe(1);
    const output = String(log.mock.calls[0]?.[0]);
    expect(JSON.parse(output)).toEqual({
      ok: false,
      execute: false,
      category: "backend_timeout",
      rawExposed: false,
    });
    expect(output).not.toContain("raw provider secret");
  });

  it("prints only the bounded successful shape", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const result = await probe.runProbe(
      ["USDC", "0.01", "8453", "ETH", "8453", "0.5"],
      {
        supportedChainIds: [8453],
        quoteGateway: {
          quoteSwap: async () => ({
            quoteId: "quote-secret",
            raw: "calldata-secret",
            destAssetAmountRaw: "1000",
            minDestAssetAmountRaw: "995",
            selection: { candidateCount: 2 },
            gasEconomics: { feeUsdCoverage: "complete", paymentMode: "native" },
          }),
        },
        classifyError: () => "unexpected",
      },
    );

    expect(result).toBe(0);
    const output = String(log.mock.calls[0]?.[0]);
    expect(JSON.parse(output)).toMatchObject({
      ok: true,
      execute: false,
      candidateCount: 2,
      amountShapeVerified: true,
      feeUsdCoverage: "complete",
      paymentMode: "native",
      providerExpiryParsed: false,
      rawExposed: false,
    });
    expect(output).not.toContain("quote-secret");
    expect(output).not.toContain("calldata-secret");
  });

  it("aborts a hung quote within the configured bound", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const result = await probe.runProbe(
      ["USDC", "0.01", "8453", "ETH", "8453", "0.5"],
      {
        supportedChainIds: [8453],
        timeoutMilliseconds: 5,
        quoteGateway: {
          quoteSwap: async (_input, options) => await new Promise((_resolve, reject) => {
            options.signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
          }),
        },
        classifyError: () => "backend_timeout",
      },
    );

    expect(result).toBe(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      ok: false,
      execute: false,
      category: "backend_timeout",
      rawExposed: false,
    });
  });
});
