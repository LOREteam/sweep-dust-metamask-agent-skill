import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  AdaptiveAdmissionPreviewTtlCache,
  loadAdaptiveTokenAdmissionFromEnv,
  parseAdaptiveTokenAdmissionFeed,
} from "../src/risk/adaptiveTokenAdmission.js";

const token = "0xcccccccccccccccccccccccccccccccccccccccc";

describe("parseAdaptiveTokenAdmissionFeed", () => {
  it("accepts positive metadata, liquidity, sellability, and security evidence", () => {
    expect(parseAdaptiveTokenAdmissionFeed([
      {
        chainId: 59144,
        token,
        metadataVerified: true,
        liquidityUsd: "250000",
        sellable: true,
        buyTaxBps: 0,
        sellTaxBps: 0,
        honeypot: false,
        blacklisted: false,
        paused: false,
        frozen: false,
        proxy: false,
        ownerRisk: false,
        ownerCanMint: false,
        ownerCanChangeFees: false,
        ownerCanChangeBlacklist: false,
        sanctionsRisk: false,
      },
    ])).toEqual([
      {
        chainId: 59144,
        token,
        level: "safe",
        reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
        executableByDefault: true,
      },
    ]);
  });

  it("rejects execution-shaped fields and missing security verdicts", () => {
    expect(() => parseAdaptiveTokenAdmissionFeed([
      {
        chainId: 59144,
        token,
        metadataVerified: true,
        liquidityUsd: "250000",
        sellable: true,
        buyTaxBps: 0,
        sellTaxBps: 0,
        honeypot: false,
        blacklisted: false,
        paused: false,
        frozen: false,
        proxy: false,
        ownerRisk: false,
        ownerCanMint: false,
        ownerCanChangeFees: false,
        ownerCanChangeBlacklist: false,
        sanctionsRisk: false,
        quoteId: "quote-secret",
      },
    ])).toThrow("execution-shaped fields");

    expect(() => parseAdaptiveTokenAdmissionFeed([
      {
        chainId: 59144,
        token,
        metadataVerified: true,
        liquidityUsd: "250000",
        sellable: true,
        buyTaxBps: 0,
        sellTaxBps: 0,
        honeypot: false,
        blacklisted: false,
        paused: false,
        frozen: false,
        proxy: false,
        ownerRisk: false,
        ownerCanMint: false,
        ownerCanChangeFees: false,
        ownerCanChangeBlacklist: false,
        sanctionsRisk: false,
        security: {
          nested: {
            transactionRequest: {
              calldata: "0xdeadbeef",
              quoteId: "quote-secret",
            },
          },
        },
      },
    ])).toThrow("execution-shaped fields");

    expect(() => parseAdaptiveTokenAdmissionFeed([
      {
        chainId: 59144,
        token,
        metadataVerified: true,
        liquidityUsd: "250000",
        sellable: true,
        buyTaxBps: 0,
        sellTaxBps: 0,
        honeypot: false,
        blacklisted: false,
      },
    ])).toThrow("Invalid adaptive token admission entry");
  });
});

describe("loadAdaptiveTokenAdmissionFromEnv", () => {
  it("aborts an in-flight provider request without waiting for retries", async () => {
    const controller = new AbortController();
    let providerCalls = 0;
    let requestRedirect: RequestRedirect | undefined;
    const operation = loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      abortSignal: controller.signal,
      fetchProviderEvidence: async (_url, init) => {
        providerCalls += 1;
        requestRedirect = init.redirect;
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("provider aborted")), { once: true });
          controller.abort();
        });
      },
    });

    await expect(operation).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "preview_cancelled" },
    });
    expect(providerCalls).toBe(1);
    expect(requestRedirect).toBe("error");
  });

  it("defaults to four token workers while liquidity and security branches start independently", async () => {
    const candidates = [
      { chainId: 59144, token: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", symbol: "FIRST", decimals: 6 },
      { chainId: 59144, token: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", symbol: "SECOND", decimals: 6 },
      { chainId: 59144, token: "0xdddddddddddddddddddddddddddddddddddddddd", symbol: "THIRD", decimals: 6 },
      { chainId: 59144, token: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", symbol: "FOURTH", decimals: 6 },
    ] as const;
    const runFixture = async (configuredConcurrency?: string) => {
      const expectedTokenConcurrency = Number(configuredConcurrency ?? "4");
      const expectedRequestConcurrency = expectedTokenConcurrency * 2;
      let activeRequests = 0;
      let maxActiveRequests = 0;
      let releaseFirstWave!: () => void;
      const firstWave = new Promise<void>((resolve) => {
        releaseFirstWave = resolve;
      });
      const env: NodeJS.ProcessEnv = {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
        SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS: "0",
        ...(configuredConcurrency
          ? { SWEEP_DUST_ADAPTIVE_ADMISSION_CONCURRENCY: configuredConcurrency }
          : {}),
      };
      const result = await loadAdaptiveTokenAdmissionFromEnv(env, {
        tokenCandidates: [...candidates],
        fetchProviderEvidence: async (url) => {
          const candidate = candidates.find((item) => url.toLowerCase().includes(item.token));
          if (!candidate) {
            return { ok: false, status: 404, text: async () => "{}" };
          }
          activeRequests += 1;
          maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
          if (maxActiveRequests === expectedRequestConcurrency) {
            releaseFirstWave();
          }
          await firstWave;
          activeRequests -= 1;
          if (url.includes("token-pairs")) {
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify([{
                baseToken: { address: candidate.token, symbol: candidate.symbol },
                liquidity: { usd: "250000" },
              }]),
            };
          }
          if (url.includes("token_security")) {
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify({
                code: 1,
                result: {
                  [candidate.token]: {
                    is_honeypot: "0",
                    cannot_sell_all: "0",
                    is_blacklisted: "0",
                    is_proxy: "0",
                    is_mintable: "0",
                    hidden_owner: "0",
                    selfdestruct: "0",
                    external_call: "0",
                    owner_change_balance: "0",
                    can_take_back_ownership: "0",
                    slippage_modifiable: "0",
                    personal_slippage_modifiable: "0",
                    trading_cooldown: "0",
                    is_open_source: "1",
                    buy_tax: "0",
                    sell_tax: "0",
                  },
                },
              }),
            };
          }
          return { ok: false, status: 404, text: async () => "{}" };
        },
      });
      return { maxActiveRequests, result };
    };

    const defaultRun = await runFixture();
    expect(defaultRun.maxActiveRequests).toBe(8);
    expect(defaultRun.result.entries.map((entry) => typeof entry === "string" ? entry : entry.token)).toEqual(
      candidates.map((candidate) => candidate.token),
    );

    const lowerRun = await runFixture("2");
    expect(lowerRun.maxActiveRequests).toBe(4);
    expect(lowerRun.result.entries).toHaveLength(candidates.length);
  });

  it("rejects adaptive provider concurrency outside the bounded range", async () => {
    await expect(loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_CONCURRENCY: "5",
    }, { tokenCandidates: [] })).rejects.toThrow("must be an integer from 1 to 4");
  });

  it("reuses only fresh Preview risk evidence with the same source version", async () => {
    const cache = new AdaptiveAdmissionPreviewTtlCache();
    let nowMs = 1_000;
    let providerCalls = 0;
    const fetchProviderEvidence = async (url: string) => {
      providerCalls += 1;
      if (url.includes("token-pairs")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify([{
            baseToken: { address: token, symbol: "DUST" },
            liquidity: { usd: "250000" },
          }]),
        };
      }
      if (url.includes("token_security")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            code: 1,
            result: {
              [token]: {
                is_honeypot: "0",
                cannot_sell_all: "0",
                is_blacklisted: "0",
                is_proxy: "0",
                is_mintable: "0",
                slippage_modifiable: "0",
                personal_slippage_modifiable: "0",
                buy_tax: "0",
                sell_tax: "0",
              },
            },
          }),
        };
      }
      return { ok: false, status: 404, text: async () => "{}" };
    };
    const load = (cacheSourceVersion: string) => loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS: "0",
    }, {
      tokenCandidates: [{ chainId: 8453, token, symbol: "DUST", decimals: 6 }],
      fetchProviderEvidence,
      previewCache: cache,
      cacheTtlMs: 1_000,
      cacheSourceVersion,
      now: () => nowMs,
    });

    await load("provider-v1");
    await load("provider-v1");
    expect(providerCalls).toBe(3);

    nowMs = 900;
    await load("provider-v1");
    expect(providerCalls).toBe(6);

    nowMs += 1_001;
    await load("provider-v1");
    expect(providerCalls).toBe(9);

    await load("provider-v2");
    expect(providerCalls).toBe(12);
  });

  it("drops in-flight Preview evidence on wall-clock rollback without deleting its replacement", async () => {
    const cache = new AdaptiveAdmissionPreviewTtlCache();
    const first = new Promise<undefined>(() => undefined);
    const replacement = Promise.resolve(undefined);

    cache.set("8453:token", first, 2_000, 1_000);
    expect(cache.get("8453:token", 1_100)).toBe(first);
    expect(cache.get("8453:token", 900)).toBeUndefined();

    cache.set("8453:token", replacement, 1_900, 900);
    cache.delete("8453:token", first);
    expect(cache.get("8453:token", 901)).toBe(replacement);
  });

  it("retries transient provider failures before blocking automatic admission", async () => {
    const providerCalls = new Map<string, number>();
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS: "0",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        const count = providerCalls.get(url) ?? 0;
        providerCalls.set(url, count + 1);
        if (count === 0 && (url.includes("token-pairs") || url.includes("token_security"))) {
          return { ok: false, status: 503, text: async () => "{}" };
        }
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              code: 1,
              result: {
                [token]: {
                  is_honeypot: "0",
                  cannot_sell_all: "0",
                  is_blacklisted: "0",
                  is_proxy: "0",
                  is_mintable: "0",
                  hidden_owner: "0",
                  selfdestruct: "0",
                  external_call: "0",
                  owner_change_balance: "0",
                  can_take_back_ownership: "0",
                  slippage_modifiable: "0",
                  personal_slippage_modifiable: "0",
                  trading_cooldown: "0",
                  is_open_source: "1",
                  buy_tax: "0",
                  sell_tax: "0",
                },
              },
            }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "safe",
      reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
      executableByDefault: true,
    }]);
    expect([...providerCalls.values()].filter((count) => count === 2)).toHaveLength(2);
  });

  it("uses a conservative default retry delay for transient automatic provider failures", async () => {
    let virtualNowMs = 0;
    const observedRetryDelays: number[] = [];
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      now: () => virtualNowMs,
      waitForRetryDelay: async (delayMs, signal) => {
        expect(signal?.aborted).not.toBe(true);
        observedRetryDelays.push(delayMs);
        virtualNowMs += delayMs;
      },
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs") && virtualNowMs < 1_000) {
          return { ok: false, status: 429, text: async () => "{}" };
        }
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return safeGoPlusResponse(token);
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([expect.objectContaining({
      chainId: 59144,
      token,
      level: "safe",
      executableByDefault: true,
    })]);
    expect(observedRetryDelays).toEqual([1_500]);
    expect(virtualNowMs).toBe(1_500);
  });

  it("allows bounded extra retry attempts for transient provider failures", async () => {
    const providerCalls = new Map<string, number>();
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS: "0",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        const count = providerCalls.get(url) ?? 0;
        providerCalls.set(url, count + 1);
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security") && count < 2) {
          return { ok: false, status: 429, text: async () => "{}" };
        }
        if (url.includes("token_security")) {
          return safeGoPlusResponse(token);
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "safe",
      reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
      executableByDefault: true,
    }]);
    expect([...providerCalls.entries()].find(([url]) => url.includes("token_security"))?.[1]).toBe(3);
  });

  it("accepts DexScreener liquidity when the candidate token is the quote token", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
                symbol: "ETH",
              },
              quoteToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return safeGoPlusResponse(token);
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([expect.objectContaining({
      chainId: 59144,
      token,
      level: "safe",
      executableByDefault: true,
    })]);
  });

  it("accepts DexScreener liquidity when provider symbol is an address-matched alias", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 42161,
        token,
        symbol: "USDC",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "USDC.e",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return safeGoPlusResponse(token);
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([expect.objectContaining({
      chainId: 42161,
      token,
      level: "safe",
      executableByDefault: true,
    })]);
  });

  it("accepts GeckoTerminal fallback liquidity for mixed-case candidate token addresses", async () => {
    const mixedCaseToken = "0xCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCc";
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 42161,
        token: mixedCaseToken,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return { ok: true, status: 200, text: async () => "[]" };
        }
        if (url.includes("geckoterminal")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              data: [{
                attributes: {
                  reserve_in_usd: "250000",
                },
              }],
              included: [{
                id: `arbitrum_${mixedCaseToken.toLowerCase()}`,
                attributes: {
                  address: mixedCaseToken.toLowerCase(),
                  symbol: "DUST",
                  decimals: 6,
                },
              }],
            }),
          };
        }
        if (url.includes("token_security")) {
          return safeGoPlusResponse(mixedCaseToken);
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 42161,
      token: mixedCaseToken,
      level: "safe",
      reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
      executableByDefault: true,
    }]);
  });

  it("accepts GeckoTerminal fallback liquidity when provider symbol is an address-matched alias", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 42161,
        token,
        symbol: "USDC",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return { ok: true, status: 200, text: async () => "[]" };
        }
        if (url.includes("geckoterminal")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              data: [{
                attributes: {
                  reserve_in_usd: "250000",
                },
              }],
              included: [{
                id: `arbitrum_${token}`,
                attributes: {
                  address: token,
                  symbol: "USDC.e",
                  decimals: 6,
                },
              }],
            }),
          };
        }
        if (url.includes("token_security")) {
          return safeGoPlusResponse(token);
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([expect.objectContaining({
      chainId: 42161,
      token,
      level: "safe",
      executableByDefault: true,
    })]);
  });

  it("matches GoPlus security result addresses case-insensitively", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return safeGoPlusResponse(token.toUpperCase());
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([expect.objectContaining({
      chainId: 59144,
      token,
      level: "safe",
      executableByDefault: true,
    })]);
  });

  it("warns when GoPlus omits token security evidence", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ code: 1, result: {} }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "unknown",
      reasons: ["Adaptive admission warning: GoPlus omitted token security evidence; quote and simulation required"],
      executableByDefault: true,
      executionEligibility: "AUTO_ELIGIBLE",
    }]);
  });

  it("warns when GoPlus security evidence is incomplete", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              code: 1,
              result: { [token]: { is_honeypot: "0" } },
            }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "unknown",
      reasons: ["Adaptive admission warning: GoPlus security evidence is incomplete; quote and simulation required"],
      executableByDefault: true,
      executionEligibility: "AUTO_ELIGIBLE",
    }]);
  });

  it("uses remote reviewed security evidence only when GoPlus security evidence is unavailable", async () => {
    const requestedUrls: string[] = [];
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_URL: "https://security.example.test/admission",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        requestedUrls.push(url);
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return { ok: false, status: 503, text: async () => "{}" };
        }
        if (url.startsWith("https://security.example.test/admission")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ security: [safeSecurityEvidence(token)] }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "safe",
      reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
      executableByDefault: true,
    }]);
    const securityEvidenceUrl = requestedUrls.find((url) => url.startsWith("https://security.example.test/admission"));
    expect(securityEvidenceUrl).toContain(`chainId=59144`);
    expect(securityEvidenceUrl).toContain(`token=${token}`);
  });

  it("treats safe-looking built-in Honeypot.is fallback evidence as warning-only when GoPlus is unavailable", async () => {
    const requestedUrls: string[] = [];
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_BASE_URL: "https://honeypot.example.test/",
      SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS: "0",
    }, {
      tokenCandidates: [{
        chainId: 56,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        requestedUrls.push(url);
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return { ok: false, status: 503, text: async () => "{}" };
        }
        if (url.startsWith("https://honeypot.example.test/v2/IsHoneypot")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              simulationSuccess: true,
              honeypotResult: { isHoneypot: false },
              simulationResult: { buyTax: 0, sellTax: 0 },
              flags: [],
            }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 56,
      token,
      level: "suspicious",
      reasons: ["Adaptive admission warning: Honeypot fallback lacks owner, mint, and mutable-fee coverage"],
      executableByDefault: true,
      executionEligibility: "AUTO_ELIGIBLE",
    }]);
    const honeypotUrl = requestedUrls.find((url) => url.startsWith("https://honeypot.example.test/v2/IsHoneypot"));
    expect(honeypotUrl).toContain(`chainID=56`);
    expect(honeypotUrl).toContain(`address=${token}`);
  });

  it("still hard-blocks an unsafe GoPlus token when liquidity metadata is unavailable", async () => {
    const requestedUrls: string[] = [];
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS: "0",
    }, {
      tokenCandidates: [{
        chainId: 56,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        requestedUrls.push(url);
        if (url.includes("token-pairs")) {
          return { ok: true, status: 200, text: async () => "[]" };
        }
        if (url.includes("/pools")) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ data: [] }) };
        }
        if (url.includes("token_security")) {
          return unsafeGoPlusResponse(token, { is_honeypot: "1" });
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 56,
      token,
      level: "unsellable",
      reasons: ["Adaptive admission blocked: GoPlus reports honeypot or cannot-sell risk"],
      executableByDefault: false,
    }]);
    expect(requestedUrls).toContainEqual(expect.stringContaining("token_security/56"));
  });

  it("does not call built-in sellability simulation when an operator disables it", async () => {
    const requestedUrls: string[] = [];
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_ENABLED: "false",
      SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_BASE_URL: "https://honeypot.example.test/",
      SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS: "0",
    }, {
      tokenCandidates: [{
        chainId: 56,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        requestedUrls.push(url);
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return { ok: false, status: 503, text: async () => "{}" };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([expect.objectContaining({
      chainId: 56,
      token,
      executionEligibility: "AUTO_ELIGIBLE",
    })]);
    expect(requestedUrls).not.toContainEqual(expect.stringContaining("/v2/IsHoneypot"));
  });

  it("blocks unsafe built-in Honeypot.is security evidence", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_ENABLED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_BASE_URL: "https://honeypot.example.test/",
      SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS: "0",
    }, {
      tokenCandidates: [{
        chainId: 56,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return { ok: false, status: 503, text: async () => "{}" };
        }
        if (url.startsWith("https://honeypot.example.test/v2/IsHoneypot")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              simulationSuccess: true,
              honeypotResult: { isHoneypot: true },
              simulationResult: { buyTax: 0, sellTax: 0 },
              flags: [],
            }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 56,
      token,
      level: "unsellable",
      reasons: ["Adaptive admission blocked: GoPlus reports honeypot or cannot-sell risk"],
      executableByDefault: false,
    }]);
  });

  it("warns when GoPlus is unavailable and built-in Honeypot.is evidence is incomplete", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_ENABLED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_BASE_URL: "https://honeypot.example.test/",
      SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS: "0",
    }, {
      tokenCandidates: [{
        chainId: 56,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return { ok: false, status: 503, text: async () => "{}" };
        }
        if (url.startsWith("https://honeypot.example.test/v2/IsHoneypot")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              simulationSuccess: true,
              simulationResult: { buyTax: 0, sellTax: 0 },
              flags: [],
            }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 56,
      token,
      level: "unknown",
      reasons: ["Adaptive admission warning: GoPlus security provider response is unavailable; quote and simulation required"],
      executableByDefault: true,
      executionEligibility: "AUTO_ELIGIBLE",
    }]);
  });

  it("rejects unsafe remote reviewed security evidence URL shapes", async () => {
    await expect(loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_URL: "https://user:pass@security.example.test/admission?token=leak",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async () => ({ ok: false, status: 404, text: async () => "{}" }),
    })).rejects.toThrow("SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_URL must not include credentials, query, or fragment");
  });

  it("rejects credentials, query, and fragment in adaptive provider base URLs", async () => {
    await expect(loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_GOPLUS_BASE_URL: "https://user:pass@goplus.example/api?token=leak#fragment",
    }, {
      tokenCandidates: [],
    })).rejects.toThrow("SWEEP_DUST_GOPLUS_BASE_URL must not include credentials, query, or fragment");
  });

  it("rejects custom provider endpoints when the native fetch transport would be used", async () => {
    const baseEnv = {
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    };

    await expect(loadAdaptiveTokenAdmissionFromEnv({
      ...baseEnv,
      SWEEP_DUST_GOPLUS_BASE_URL: "https://api.gopluslabs.io.attacker.example/api/v1/",
    }, {
      tokenCandidates: [],
    })).rejects.toThrow("SWEEP_DUST_GOPLUS_BASE_URL customization requires an injected provider transport");

    await expect(loadAdaptiveTokenAdmissionFromEnv({
      ...baseEnv,
      SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_URL: "https://security.example.test/admission",
    }, {
      tokenCandidates: [],
    })).rejects.toThrow("SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_URL requires an injected provider transport");
  });

  it.each([
    ["exact official", "https://api.gopluslabs.io/api/v1/", "Bearer test-goplus-token"],
    ["lookalike injected", "https://api.gopluslabs.io.attacker.example/api/v1/", undefined],
  ])("sends the GoPlus bearer only to the %s endpoint", async (_label, goPlusBaseUrl, expectedAuthorization) => {
    let goPlusAuthorization: string | undefined;
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_GOPLUS_BASE_URL: goPlusBaseUrl,
      SWEEP_DUST_GOPLUS_API_TOKEN: "test-goplus-token",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url, init) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          goPlusAuthorization = init.headers?.authorization;
          return safeGoPlusResponse(token);
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([expect.objectContaining({
      chainId: 59144,
      token,
      level: "safe",
      executableByDefault: true,
    })]);
    expect(goPlusAuthorization).toBe(expectedAuthorization);
  });

  it("uses local reviewed security evidence only when GoPlus security evidence is unavailable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-adaptive-security-evidence-"));
    const securityEvidencePath = join(dir, "security-evidence.json");
    writeFileSync(securityEvidencePath, JSON.stringify([safeSecurityEvidence(token)]));

    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_PATH: securityEvidencePath,
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ code: 1, result: {} }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "safe",
      reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
      executableByDefault: true,
    }]);
  });

  it("keeps GoPlus proxy risk hard-blocked over local reviewed security evidence", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-adaptive-security-evidence-"));
    const securityEvidencePath = join(dir, "security-evidence.json");
    writeFileSync(securityEvidencePath, JSON.stringify([safeSecurityEvidence(token)]));

    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_PATH: securityEvidencePath,
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: {
                address: token,
                symbol: "DUST",
              },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return unsafeGoPlusResponse(token);
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "suspicious",
      reasons: ["Adaptive admission blocked: GoPlus reports proxy risk"],
      executableByDefault: false,
    }]);
  });

  it("parses textual GoPlus boolean flags before adaptive hard-block classification", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return unsafeGoPlusResponse(token, {
            is_proxy: "false",
            is_honeypot: "true",
            cannot_sell_all: "yes",
            is_open_source: "yes",
          });
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "unsellable",
      reasons: ["Adaptive admission blocked: GoPlus reports honeypot or cannot-sell risk"],
      executableByDefault: false,
    }]);
  });

  it("hard-blocks GoPlus blacklist risk even when liquidity and sellability evidence is positive", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return unsafeGoPlusResponse(token, {
            is_proxy: "0",
            is_blacklisted: "1",
          });
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "unsellable",
      reasons: ["Adaptive admission blocked: GoPlus reports blacklist risk"],
      executableByDefault: false,
    }]);
  });

  it("hard-blocks GoPlus owner and control risks", async () => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return unsafeGoPlusResponse(token, {
            is_proxy: "0",
            hidden_owner: "1",
          });
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "suspicious",
      reasons: ["Adaptive admission blocked: security evidence reports owner risk"],
      executableByDefault: false,
    }]);
  });

  it.each([
    [
      "owner mint",
      { is_proxy: "0", is_mintable: "1" },
      "Adaptive admission blocked: GoPlus reports owner mint risk",
    ],
    [
      "mutable fee",
      { is_proxy: "0", slippage_modifiable: "1" },
      "Adaptive admission blocked: GoPlus reports mutable fee risk",
    ],
    [
      "tax above policy",
      { is_proxy: "0", sell_tax: "0.02" },
      "Adaptive admission blocked: GoPlus reports token tax above policy",
    ],
  ])("hard-blocks GoPlus %s risk even when sellability evidence is positive", async (_label, riskOverrides, reason) => {
    const entries = await loadAdaptiveTokenAdmissionFromEnv({
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    }, {
      tokenCandidates: [{
        chainId: 59144,
        token,
        symbol: "DUST",
        decimals: 6,
      }],
      fetchProviderEvidence: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return unsafeGoPlusResponse(token, riskOverrides);
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(entries.entries).toEqual([{
      chainId: 59144,
      token,
      level: "suspicious",
      reasons: [reason],
      executableByDefault: false,
    }]);
  });
});

function safeSecurityEvidence(resultToken: string): Record<string, unknown> {
  return {
    chainId: 59144,
    token: resultToken,
    sellable: true,
    buyTaxBps: 0,
    sellTaxBps: 0,
    honeypot: false,
    blacklisted: false,
    paused: false,
    frozen: false,
    proxy: false,
    ownerRisk: false,
    ownerCanMint: false,
    ownerCanChangeFees: false,
    ownerCanChangeBlacklist: false,
    sanctionsRisk: false,
  };
}

function safeGoPlusResponse(resultToken: string): { ok: true; status: 200; text: () => Promise<string> } {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      code: 1,
      result: {
        [resultToken]: {
          is_honeypot: "0",
          cannot_sell_all: "0",
          is_blacklisted: "0",
          is_proxy: "0",
          is_mintable: "0",
          hidden_owner: "0",
          selfdestruct: "0",
          external_call: "0",
          owner_change_balance: "0",
          can_take_back_ownership: "0",
          slippage_modifiable: "0",
          personal_slippage_modifiable: "0",
          trading_cooldown: "0",
          is_open_source: "1",
          buy_tax: "0",
          sell_tax: "0",
        },
      },
    }),
  };
}

function unsafeGoPlusResponse(
  resultToken: string,
  overrides: Record<string, unknown> = {},
): { ok: true; status: 200; text: () => Promise<string> } {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      code: 1,
      result: {
        [resultToken]: {
          is_honeypot: "0",
          cannot_sell_all: "0",
          is_blacklisted: "0",
          is_proxy: "1",
          is_mintable: "0",
          hidden_owner: "0",
          selfdestruct: "0",
          external_call: "0",
          owner_change_balance: "0",
          can_take_back_ownership: "0",
          slippage_modifiable: "0",
          personal_slippage_modifiable: "0",
          trading_cooldown: "0",
          is_open_source: "1",
          buy_tax: "0",
          sell_tax: "0",
          ...overrides,
        },
      },
    }),
  };
}
