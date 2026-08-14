import { describe, expect, it } from "vitest";

import { SUPPORTED_CHAINS } from "../src/config/chains.js";
import {
  buildChainSurfaceAuditReport,
  chainSurfaceAuditFailureReport,
  formatChainSurfaceAuditSummaryOnlyReport,
  parseAgentWalletChainListOutput,
} from "../src/cli/chainSurfaceAudit.js";
import { SweepDustError } from "../src/domain/errors.js";

describe("chain surface audit", () => {
  it("formats summary-only output as aggregate chain coverage without id lists", () => {
    const compact = formatChainSurfaceAuditSummaryOnlyReport({
      ok: true,
      configuredChainCount: 9,
      agentWalletChainCount: 44,
      configuredBalanceDiscoveryChainCount: 9,
      balanceDiscoveryEvidence: "reviewed-local-config",
      missingFromConfig: [97, 130],
      diagnosticOnlyAgentWalletChainIds: [97, 130],
      unclassifiedAgentWalletChainIds: [],
      missingFromAgentWallet: [],
      matchedChainIds: [1, 10],
      configuredAgentWalletBalanceDiscoveryChainIds: [1, 10],
      configuredAgentWalletNativeBalanceDiscoveryChainIds: [1],
      configuredRpcNativeBalanceDiscoveryChainIds: [10],
      configuredExternalDiscoveryRequiredChainIds: [],
      configuredFullyCoveredChainIds: [1, 10],
    });

    expect(compact).toEqual({
      ok: true,
      configuredChainCount: 9,
      agentWalletChainCount: 44,
      configuredBalanceDiscoveryChainCount: 9,
      fullyCoveredChainCount: 2,
      missingSupportedChainCount: 0,
      unclassifiedExternalChainCount: 0,
      diagnosticOnlyAgentWalletChainCount: 2,
      agentWalletNativeDiscoveryChainCount: 1,
      rpcNativeDiscoveryChainCount: 1,
      requiresExternalDiscoveryChainCount: 0,
      balanceDiscoveryEvidence: "reviewed-local-config",
    });
    expect(JSON.stringify(compact)).not.toContain("97");
    expect(JSON.stringify(compact)).not.toContain("matchedChainIds");
  });

  it("parses EIP-155 chain ids from toon-like Agent Wallet chain output", () => {
    const chainIds = parseAgentWalletChainListOutput(`
chains:
  - namespace: eip155
    reference: 1
    name: Ethereum
  - namespace: eip155
    chainId: 59144
    name: Linea
  - namespace: solana
    reference: 101
    name: Solana
`);

    expect(chainIds).toEqual([1, 59144]);
  });

  it("parses EIP-155 chain ids from Agent Wallet toon tables", () => {
    const chainIds = parseAgentWalletChainListOutput(`
ok: true
data:
  chains[3]{key,chainNamespace,caip2,chainId,name,selected}:
    ethereum,eip155,"eip155:1",1,Ethereum,false
    linea,eip155,"eip155:59144",59144,Linea,false
    solana,solana,"solana:101",101,Solana,false
`);

    expect(chainIds).toEqual([1, 59144]);
  });

  it("parses expanded Agent Wallet 5.2.0 toon objects", () => {
    const chainIds = parseAgentWalletChainListOutput(`
ok: true
data:
  chains[2]:
    - key: ethereum
      chainNamespace: eip155
      caip2: "eip155:1"
      chainId: 1
      name: Ethereum
    - key: linea
      chainNamespace: eip155
      caip2: "eip155:59144"
      chainId: 59144
      name: Linea
`);

    expect(chainIds).toEqual([1, 59144]);
  });

  it("reports missing and extra Agent Wallet chains without raw CLI output", async () => {
    const report = await buildChainSurfaceAuditReport({
      configuredChainIds: [1, 59144, 42161],
      agentWallet: {
        async chainsList(): Promise<string> {
          return `
chains:
  - namespace: eip155
    reference: 1
    name: Ethereum
  - namespace: eip155
    reference: 8453
    name: Base
`;
        },
      },
    });

    expect(report).toEqual({
      ok: false,
      configuredChainCount: 3,
      agentWalletChainCount: 2,
      configuredBalanceDiscoveryChainCount: 9,
      balanceDiscoveryEvidence: "reviewed-local-config",
      missingFromConfig: [8453],
      diagnosticOnlyAgentWalletChainIds: [],
      unclassifiedAgentWalletChainIds: [8453],
      missingFromAgentWallet: [42161, 59144],
      matchedChainIds: [1],
      configuredAgentWalletBalanceDiscoveryChainIds: [1, 137, 56, 43114, 10, 42220, 42161, 8453, 59144],
      configuredAgentWalletNativeBalanceDiscoveryChainIds: [1, 137, 56, 10, 42161, 8453, 59144],
      configuredRpcNativeBalanceDiscoveryChainIds: [43114, 42220],
      configuredExternalDiscoveryRequiredChainIds: [],
      configuredFullyCoveredChainIds: [1],
    });
    expect(JSON.stringify(report)).not.toContain("Ethereum");
    expect(JSON.stringify(report)).not.toContain("Base");
    expect(JSON.stringify(report)).not.toContain("namespace");
  });

  it("allows the project supported-chain surface to be a production subset of Agent Wallet chains", async () => {
    const report = await buildChainSurfaceAuditReport({
      configuredChainIds: [1, 59144],
      agentWallet: {
        async chainsList(): Promise<string> {
          return `
chains:
  - namespace: eip155
    reference: 1
  - namespace: eip155
    reference: 59144
  - namespace: eip155
    reference: 84532
`;
        },
      },
    });

    expect(report.ok).toBe(true);
    expect(report.missingFromConfig).toEqual([84532]);
    expect(report.diagnosticOnlyAgentWalletChainIds).toEqual([84532]);
    expect(report.unclassifiedAgentWalletChainIds).toEqual([]);
    expect(report.missingFromAgentWallet).toEqual([]);
  });
  it("fails when Agent Wallet exposes an unclassified extra EIP-155 chain", async () => {
    const report = await buildChainSurfaceAuditReport({
      configuredChainIds: [1],
      agentWallet: {
        async chainsList(): Promise<string> {
          return `
chains:
  - namespace: eip155
    reference: 1
  - namespace: eip155
    reference: 999999
`;
        },
      },
    });

    expect(report.ok).toBe(false);
    expect(report.diagnosticOnlyAgentWalletChainIds).toEqual([]);
    expect(report.unclassifiedAgentWalletChainIds).toEqual([999999]);
  });

  it("keeps Base read-only ERC-20 metadata fallback redundant", () => {
    const base = SUPPORTED_CHAINS.find((chain) => chain.chainId === 8453);

    expect(base?.readonlyRpcFallbackUrl).toBe("https://base-rpc.publicnode.com");
    expect(base?.readonlyRpcFallbackUrls).toEqual(expect.arrayContaining([
      "https://mainnet.base.org",
      "https://base.llamarpc.com",
    ]));
  });

  it("reports configured chains that require external discovery before they can be swept", async () => {
    const report = await buildChainSurfaceAuditReport({
      configuredChainIds: [1, 43114, 59144],
      agentWallet: {
        async chainsList(): Promise<string> {
          return `
chains:
  - namespace: eip155
    reference: 1
  - namespace: eip155
    reference: 43114
  - namespace: eip155
    reference: 59144
`;
        },
      },
    });

    expect(report).toEqual({
      ok: true,
      configuredChainCount: 3,
      agentWalletChainCount: 3,
      configuredBalanceDiscoveryChainCount: 9,
      balanceDiscoveryEvidence: "reviewed-local-config",
      missingFromConfig: [],
      diagnosticOnlyAgentWalletChainIds: [],
      unclassifiedAgentWalletChainIds: [],
      missingFromAgentWallet: [],
      matchedChainIds: [1, 43114, 59144],
      configuredAgentWalletBalanceDiscoveryChainIds: [1, 137, 56, 43114, 10, 42220, 42161, 8453, 59144],
      configuredAgentWalletNativeBalanceDiscoveryChainIds: [1, 137, 56, 10, 42161, 8453, 59144],
      configuredRpcNativeBalanceDiscoveryChainIds: [43114, 42220],
      configuredExternalDiscoveryRequiredChainIds: [],
      configuredFullyCoveredChainIds: [1, 43114, 59144],
    });
  });

  it("documents Avalanche and Celo native balance discovery through RPC fallback", async () => {
    expect(SUPPORTED_CHAINS.find((chain) => chain.chainId === 43114)).toEqual(
      expect.objectContaining({
        name: "Avalanche",
        nativePriceCoingeckoId: "avalanche-2",
        nativeTokenSymbol: "AVAX",
        agentWalletNativeBalanceDiscoverySafe: false,
      }),
    );
    expect(SUPPORTED_CHAINS.find((chain) => chain.chainId === 42220)).toEqual(
      expect.objectContaining({
        name: "Celo Mainnet",
        nativePriceCoingeckoId: "celo",
        nativeTokenSymbol: "CELO",
        agentWalletNativeBalanceDiscoverySafe: false,
      }),
    );

    const report = await buildChainSurfaceAuditReport({
      configuredChainIds: [43114, 42220],
      agentWallet: {
        async chainsList(): Promise<string> {
          return `
chains:
  - namespace: eip155
    reference: 43114
  - namespace: eip155
    reference: 42220
`;
        },
      },
    });

    expect(report.ok).toBe(true);
    expect(report.configuredAgentWalletBalanceDiscoveryChainIds).toEqual(
      expect.arrayContaining([43114, 42220]),
    );
    expect(report.configuredAgentWalletNativeBalanceDiscoveryChainIds).not.toEqual(
      expect.arrayContaining([43114, 42220]),
    );
    expect(report.configuredRpcNativeBalanceDiscoveryChainIds).toEqual([43114, 42220]);
    expect(JSON.stringify(report)).not.toContain("Avalanche");
    expect(JSON.stringify(report)).not.toContain("Celo");
  });

  it("formats Agent Wallet command failures with bounded recovery metadata", () => {
    const report = chainSurfaceAuditFailureReport(
      new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
        args: ["chains", "list", "--toon"],
        exitCode: 1,
        stdout: "raw chain output",
        stderr: "raw wallet diagnostic",
      }),
    );

    expect(report).toEqual({
      ok: false,
      code: "AGENT_WALLET_COMMAND_FAILED",
      nextAction: "refresh-agent-wallet-profile",
      safeHint:
        "MetaMask Agent Wallet read-only chain discovery failed. Re-authenticate or reinitialize the local Agent Wallet profile, then rerun chains:audit.",
      commandArgs: ["chains", "list", "--toon"],
      exitCode: 1,
    });
    expect(JSON.stringify(report)).not.toContain("raw chain output");
    expect(JSON.stringify(report)).not.toContain("raw wallet diagnostic");
  });
});
