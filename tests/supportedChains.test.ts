import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SUPPORTED_CHAINS, supportedChainById } from "../src/config/chains.js";
import { apiContract } from "../src/server/apiContract.js";
import {
  BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS,
  METAMASK_AGENT_WALLET_BALANCE_CHAIN_IDS,
  METAMASK_AGENT_WALLET_CHAIN_IDS,
  METAMASK_AGENT_WALLET_NATIVE_BALANCE_CHAIN_IDS,
  NATIVE_BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS,
  SUPPORTED_CHAIN_ALIASES,
  SUPPORTED_CHAIN_IDS,
  parseSupportedChainId,
  parseSupportedSourceChainSelection,
  validateSupportedChainCatalog,
} from "../src/config/supportedChains.js";

describe("supported sweep chains", () => {
  it("uses a production mainnet-only supported chain allowlist", () => {
    const unsafeChains = SUPPORTED_CHAINS.filter((chain) => chain.executionSafe !== true);
    const testnetLikeChains = SUPPORTED_CHAINS.filter((chain) =>
      /test|sepolia|amoy|fuji/i.test(`${chain.name} ${chain.aliases.join(" ")}`)
    );

    expect(unsafeChains).toEqual([]);
    expect(testnetLikeChains).toEqual([]);
    expect(SUPPORTED_CHAIN_IDS).toEqual([1, 137, 56, 43114, 10, 42220, 42161, 8453, 59144]);
    expect(SUPPORTED_CHAIN_IDS).toEqual(METAMASK_AGENT_WALLET_CHAIN_IDS);
  });

  it("keeps public documentation and the API contract on the production allowlist", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const publicChainSection = readme.split("## Docs", 1)[0] ?? "";

    expect(publicChainSection).toContain(
      "Supported production mainnet chain ids: `1`, `137`, `56`, `43114`, `10`, `42220`, `42161`, `8453`, `59144`.",
    );
    expect(publicChainSection).not.toMatch(/\b(?:sepolia|amoy|fuji|testnet)\b/i);
    expect(apiContract.supportedProductionChainIds).toEqual(SUPPORTED_CHAIN_IDS);
  });
  it("keeps the chain catalog unique and executable metadata complete", () => {
    expect(validateSupportedChainCatalog()).toEqual([]);
  });

  it("defaults all source selections to the explicit sweep-safe allowlist", () => {
    expect(parseSupportedSourceChainSelection(undefined, SUPPORTED_CHAIN_IDS, "sourceChainIds")).toEqual(
      SUPPORTED_CHAIN_IDS,
    );
    expect(parseSupportedSourceChainSelection(["all"], [], "sourceChainIds")).toEqual(SUPPORTED_CHAIN_IDS);
    expect(parseSupportedSourceChainSelection(["all-supported"], [], "sourceChainIds")).toEqual(SUPPORTED_CHAIN_IDS);
  });

  it("tracks the narrower Agent Wallet balance discovery surface separately from execution scope", () => {
    expect(METAMASK_AGENT_WALLET_BALANCE_CHAIN_IDS).toEqual([1, 137, 56, 43114, 10, 42220, 42161, 8453, 59144]);
    expect(BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS).toEqual([]);
    expect(METAMASK_AGENT_WALLET_NATIVE_BALANCE_CHAIN_IDS).toEqual([1, 137, 56, 10, 42161, 8453, 59144]);
    expect(NATIVE_BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS).toEqual([43114, 42220]);
    expect(SUPPORTED_CHAIN_IDS).toEqual(METAMASK_AGENT_WALLET_CHAIN_IDS);
  });

  it("keeps Avalanche and Celo as the only native-balance RPC fallback exceptions", () => {
    expect(NATIVE_BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS.map((chainId) => supportedChainById(chainId))).toEqual([
      expect.objectContaining({
        chainId: 43114,
        nativeTokenSymbol: "AVAX",
        nativeTokenSlip44: "9000",
        rpcUrlEnv: "AVALANCHE_RPC_URL",
        agentWalletBalanceDiscoverySafe: true,
        agentWalletNativeBalanceDiscoverySafe: false,
      }),
      expect.objectContaining({
        chainId: 42220,
        nativeTokenSymbol: "CELO",
        nativeTokenSlip44: "52752",
        rpcUrlEnv: "CELO_RPC_URL",
        agentWalletBalanceDiscoverySafe: true,
        agentWalletNativeBalanceDiscoverySafe: false,
      }),
    ]);
  });

  it("accepts only aliases from execution-safe chains", () => {
    expect(SUPPORTED_CHAIN_ALIASES).toContain("linea");
    expect(SUPPORTED_CHAIN_ALIASES).not.toContain("base-sepolia");
    expect(SUPPORTED_CHAIN_ALIASES).not.toContain("sepolia");
    expect(parseSupportedChainId("arbitrum", "destinationChainId")).toBe(42161);
  });

  it("parses UI-friendly chain selectors with spaces, hyphens, and exclusions", () => {
    expect(parseSupportedChainId("OP Mainnet", "destinationChainId")).toBe(10);
    expect(parseSupportedChainId("Polygon PoS", "destinationChainId")).toBe(137);
    expect(parseSupportedChainId("Binance Smart Chain BSC", "destinationChainId")).toBe(56);

    expect(parseSupportedSourceChainSelection(["all", "!OP Mainnet", "!Polygon PoS"], [], "sourceChainIds")).toEqual(
      SUPPORTED_CHAIN_IDS.filter((chainId) => chainId !== 10 && chainId !== 137),
    );
  });
});
