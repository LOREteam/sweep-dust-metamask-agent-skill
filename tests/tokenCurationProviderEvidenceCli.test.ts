import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { runTokenCurationProviderEvidenceCli } from "../src/cli/tokenCurationProviderEvidence.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("runTokenCurationProviderEvidenceCli", () => {
  it("prints help before reading drafts or contacting external providers", () => {
    const cwd = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-evidence-help-"));
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url)),
      fileURLToPath(new URL("../src/createTokenCurationProviderEvidence.ts", import.meta.url)),
      "--help",
      "--draft",
      "C:\\definitely-missing\\draft.json",
      "--output",
      "C:\\definitely-missing\\evidence.json",
      "--allow-external-token-address-lookup",
    ], {
      cwd,
      env: safeTestEnv({
        SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT:
          "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      }),
      encoding: "utf8",
      timeout: 5_000,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: npm.cmd run curation:provider-evidence");
    expect(result.stdout).not.toContain("definitely-missing");
  });

  it("preflights provider evidence readiness without consent, output path, fetches, or address leakage", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-evidence-preflight-"));
    const draftPath = join(dir, "draft.json");
    let fetchCalled = false;
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
      draftEntry(42161, "0xaf88d065e77c8cc2239327c5edb3a432268e5831", "USDC"),
    ]), "utf8");

    const output = await runTokenCurationProviderEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationProviderEvidence.ts",
        "--draft",
        draftPath,
        "--preflight",
      ],
      env: {},
      fetchProviderEvidence: async () => {
        fetchCalled = true;
        return { ok: true, status: 200, text: async () => "{}" };
      },
    });

    expect(JSON.parse(output)).toEqual({
      ok: true,
      result: {
        draftEntryCount: 2,
        externalLookupConsentConfigured: false,
        externalLookupFlagPresent: false,
        providerBaseUrlsHttps: true,
        timeoutMs: 8000,
        dexScreenerSupportedCount: 2,
        geckoTerminalSupportedCount: 2,
        unsupportedLiquidityChainCount: 0,
        outputRequiredForFetch: true,
        nextAction: "set_external_lookup_consent_and_allow_flag",
      },
    });
    expect(fetchCalled).toBe(false);
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(draftPath);
  });

  it("requires explicit external lookup consent before sending token addresses to provider APIs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-evidence-consent-"));
    const draftPath = join(dir, "draft.json");
    const outputPath = join(dir, "provider-evidence.json");
    let fetchCalled = false;
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
    ]), "utf8");

    await expect(runTokenCurationProviderEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationProviderEvidence.ts",
        "--draft",
        draftPath,
        "--output",
        outputPath,
      ],
      env: {},
      fetchProviderEvidence: async () => {
        fetchCalled = true;
        return { ok: true, status: 200, text: async () => "{}" };
      },
    })).rejects.toThrow(/requires --allow-external-token-address-lookup/);
    expect(fetchCalled).toBe(false);
  });

  it("rejects custom provider endpoints when the native fetch transport would be used", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-evidence-origin-"));
    const draftPath = join(dir, "draft.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
    ]), "utf8");

    await expect(runTokenCurationProviderEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationProviderEvidence.ts",
        "--draft",
        draftPath,
        "--preflight",
      ],
      env: {
        SWEEP_DUST_GOPLUS_BASE_URL: "https://api.gopluslabs.io.attacker.example/api/v1/",
      },
    })).rejects.toThrow("SWEEP_DUST_GOPLUS_BASE_URL customization requires an injected provider transport");
  });

  it("writes local provider evidence from DexScreener and GoPlus without leaking addresses in stdout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-evidence-"));
    const draftPath = join(dir, "draft.json");
    const outputPath = join(dir, "provider-evidence.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
    ]), "utf8");

    const output = await runTokenCurationProviderEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationProviderEvidence.ts",
        "--draft",
        draftPath,
        "--output",
        outputPath,
        "--allow-external-token-address-lookup",
      ],
      env: {
        SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
        SWEEP_DUST_GOPLUS_API_TOKEN: "test-goplus-token",
      },
      fetchProviderEvidence: async (url, init) => {
        expect(JSON.stringify(init)).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
        expect(init.redirect).toBe("error");
        if (url.startsWith("https://api.dexscreener.com/")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([
              {
                baseToken: {
                  address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
                  symbol: "USDC",
                  decimals: 6,
                },
                liquidity: { usd: "2500000" },
              },
            ]),
          };
        }
        expect(url).toContain("https://api.gopluslabs.io/api/v1/token_security/8453");
        expect(init.headers?.authorization).toBe("Bearer test-goplus-token");
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            code: "1",
            result: {
              "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": {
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
      },
    });
    const providerEvidence = JSON.parse(readFileSync(outputPath, "utf8"));

    expect(JSON.parse(output)).toEqual({
      ok: true,
      result: {
        draftEntryCount: 1,
        metadataEvidenceCount: 1,
        liquidityEvidenceCount: 1,
        sellabilityEvidenceCount: 1,
        securityEvidenceCount: 1,
        skippedCount: 0,
        skippedCodeCounts: {},
        outputWritten: true,
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(outputPath);
    expect(providerEvidence).toEqual({
      generatedAtUnixSeconds: expect.any(Number),
      metadata: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          verified: true,
        },
      ],
      liquidity: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          liquidityUsd: "2500000",
        },
      ],
      sellability: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          sellable: true,
          buyTaxBps: 0,
          sellTaxBps: 0,
        },
      ],
      security: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          honeypot: false,
          blacklisted: false,
          paused: false,
          frozen: false,
          proxy: false,
          ownerCanMint: false,
          ownerCanChangeFees: false,
          ownerCanChangeBlacklist: false,
          sanctionsRisk: false,
          coverage: {
            honeypot: true,
            blacklisted: true,
            paused: false,
            frozen: false,
            proxy: true,
            ownerCanMint: true,
            ownerCanChangeFees: true,
            ownerCanChangeBlacklist: false,
            sanctionsRisk: false,
          },
        },
      ],
    });
  });

  it("accepts DexScreener liquidity when the candidate token is the quote token side", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-evidence-quote-side-"));
    const draftPath = join(dir, "draft.json");
    const outputPath = join(dir, "provider-evidence.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
    ]), "utf8");
    const urls: string[] = [];

    const output = await runTokenCurationProviderEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationProviderEvidence.ts",
        "--draft",
        draftPath,
        "--output",
        outputPath,
        "--allow-external-token-address-lookup",
      ],
      env: {
        SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      fetchProviderEvidence: async (url) => {
        urls.push(url);
        if (url.startsWith("https://api.dexscreener.com/")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([
              {
                baseToken: {
                  address: "0x4200000000000000000000000000000000000006",
                  symbol: "WETH",
                },
                quoteToken: {
                  address: "0x833589FCD6EDB6E08F4C7C32D4F71B54BDA02913",
                  symbol: "USDC",
                  decimals: 6,
                },
                liquidity: { usd: "1250000" },
              },
            ]),
          };
        }
        expect(url).toContain("https://api.gopluslabs.io/api/v1/token_security/8453");
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            code: "1",
            result: {
              "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": {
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
      },
    });
    const providerEvidence = JSON.parse(readFileSync(outputPath, "utf8"));

    expect(JSON.parse(output).result).toMatchObject({
      liquidityEvidenceCount: 1,
      skippedCount: 0,
      skippedCodeCounts: {},
    });
    expect(urls.some((url) => url.startsWith("https://api.geckoterminal.com/api/v2/"))).toBe(false);
    expect(providerEvidence.liquidity).toEqual([
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        liquidityUsd: "1250000",
      },
    ]);
  });
  it("matches GoPlus token security result keys case-insensitively", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-evidence-goplus-case-"));
    const draftPath = join(dir, "draft.json");
    const outputPath = join(dir, "provider-evidence.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
    ]), "utf8");

    const output = await runTokenCurationProviderEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationProviderEvidence.ts",
        "--draft",
        draftPath,
        "--output",
        outputPath,
        "--allow-external-token-address-lookup",
      ],
      env: {
        SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      fetchProviderEvidence: async (url) => {
        if (url.startsWith("https://api.dexscreener.com/")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([
              {
                baseToken: {
                  address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
                  symbol: "USDC",
                  decimals: 6,
                },
                liquidity: { usd: "2500000" },
              },
            ]),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            code: "1",
            result: {
              "0x833589FCD6EDB6E08F4C7C32D4F71B54BDA02913": {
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
      },
    });
    const providerEvidence = JSON.parse(readFileSync(outputPath, "utf8"));

    expect(JSON.parse(output).result).toMatchObject({
      securityEvidenceCount: 1,
      skippedCount: 0,
      skippedCodeCounts: {},
    });
    expect(providerEvidence.security).toEqual([
      expect.objectContaining({
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        honeypot: false,
        blacklisted: false,
      }),
    ]);
  });
  it("falls back to GeckoTerminal metadata and liquidity when DexScreener has no matching pair", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-evidence-gecko-"));
    const draftPath = join(dir, "draft.json");
    const outputPath = join(dir, "provider-evidence.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(42161, "0xaf88d065e77c8cc2239327c5edb3a432268e5831", "USDC"),
    ]), "utf8");

    const output = await runTokenCurationProviderEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationProviderEvidence.ts",
        "--draft",
        draftPath,
        "--output",
        outputPath,
        "--allow-external-token-address-lookup",
      ],
      env: {
        SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      fetchProviderEvidence: async (url) => {
        if (url.startsWith("https://api.dexscreener.com/")) {
          return { ok: true, status: 200, text: async () => "[]" };
        }
        if (url.startsWith("https://api.geckoterminal.com/api/v2/")) {
          expect(url).toContain("/networks/arbitrum/tokens/");
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              data: [
                {
                  attributes: {
                    reserve_in_usd: "175000",
                  },
                },
              ],
              included: [
                {
                  id: "arbitrum_0xaf88d065e77c8cc2239327c5edb3a432268e5831",
                  attributes: {
                    address: "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
                    symbol: "USDC",
                    decimals: 6,
                  },
                },
              ],
            }),
          };
        }
        expect(url).toContain("https://api.gopluslabs.io/api/v1/token_security/42161");
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            code: "1",
            result: {
              "0xaf88d065e77c8cc2239327c5edb3a432268e5831": {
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
      },
    });
    const providerEvidence = JSON.parse(readFileSync(outputPath, "utf8"));

    expect(JSON.parse(output).result).toMatchObject({
      draftEntryCount: 1,
      liquidityEvidenceCount: 1,
      skippedCount: 0,
    });
    expect(output).not.toContain("0xaf88d065e77c8cc2239327c5edb3a432268e5831");
    expect(providerEvidence.liquidity).toEqual([
      {
        chainId: 42161,
        token: "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
        liquidityUsd: "175000",
      },
    ]);
  });

  it("does not forward the GoPlus bearer to a custom injected endpoint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-evidence-custom-goplus-"));
    const draftPath = join(dir, "draft.json");
    const outputPath = join(dir, "provider-evidence.json");
    const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
    let goPlusAuthorization: string | undefined;
    writeFileSync(draftPath, JSON.stringify([draftEntry(8453, token, "USDC")]), "utf8");

    const output = await runTokenCurationProviderEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationProviderEvidence.ts",
        "--draft",
        draftPath,
        "--output",
        outputPath,
        "--allow-external-token-address-lookup",
      ],
      env: {
        SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
        SWEEP_DUST_GOPLUS_BASE_URL: "https://api.gopluslabs.io.attacker.example/api/v1/",
        SWEEP_DUST_GOPLUS_API_TOKEN: "test-goplus-token",
      },
      fetchProviderEvidence: async (url, init) => {
        if (url.startsWith("https://api.dexscreener.com/")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: token, symbol: "USDC", decimals: 6 },
              liquidity: { usd: "2500000" },
            }]),
          };
        }
        expect(url).toContain("https://api.gopluslabs.io.attacker.example/api/v1/token_security/8453");
        goPlusAuthorization = init.headers?.authorization;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            code: "1",
            result: { [token]: completeGoPlusRisk() },
          }),
        };
      },
    });

    expect(JSON.parse(output).result).toMatchObject({
      securityEvidenceCount: 1,
      skippedCount: 0,
    });
    expect(goPlusAuthorization).toBeUndefined();
  });

  it.each([
    ["incomplete evidence", { is_honeypot: "0" }, "goplus_incomplete"],
    ["unsafe owner controls", completeGoPlusRisk({ hidden_owner: "1" }), "goplus_unsafe_owner_control"],
  ])("fails closed for GoPlus %s", async (_label, risk, expectedCode) => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-evidence-risk-"));
    const draftPath = join(dir, "draft.json");
    const outputPath = join(dir, "provider-evidence.json");
    const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
    writeFileSync(draftPath, JSON.stringify([draftEntry(8453, token, "USDC")]), "utf8");

    const output = await runTokenCurationProviderEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationProviderEvidence.ts",
        "--draft",
        draftPath,
        "--output",
        outputPath,
        "--allow-external-token-address-lookup",
      ],
      env: {
        SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      fetchProviderEvidence: async (url) => {
        if (url.startsWith("https://api.dexscreener.com/")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: token, symbol: "USDC", decimals: 6 },
              liquidity: { usd: "2500000" },
            }]),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            code: "1",
            result: { [token]: risk },
          }),
        };
      },
    });

    expect(JSON.parse(output).result).toMatchObject({
      securityEvidenceCount: 0,
      skippedCount: 1,
      skippedCodeCounts: { [expectedCode]: 1 },
    });
  });
});

function completeGoPlusRisk(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
    ...overrides,
  };
}

function draftEntry(chainId: number, token: string, symbol: string): Record<string, unknown> {
  return {
    chainId,
    token,
    symbol,
    decimals: 6,
    riskLevel: "unknown",
    riskReasons: ["Private live-readonly curation candidate; not executable until safety review passes"],
    executableByDefault: false,
    governance: {
      reviewedAt: "2026-06-24",
      reviewer: "local-curation-draft",
      evidence: ["Private live-readonly curation candidate; metadata only"],
      rollbackTrigger: "Keep disabled if safety cannot be verified",
    },
  };
}
