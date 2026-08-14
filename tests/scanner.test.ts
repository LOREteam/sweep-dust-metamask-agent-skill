import { describe, expect, it, vi } from "vitest";

import {
  AgentWalletBalanceScanner as ProductionAgentWalletBalanceScanner,
  AgentWalletTokenMetadataResolver,
  CompositeBalanceScanner,
  HttpNativePriceProvider,
  HttpReadOnlyErc20DiscoveryProvider,
  NativePriceEvidenceScanner,
  ReadOnlyMetadataTtlCache,
  ReadOnlyErc20DiscoveryScanner,
  RpcErc20MetadataResolver,
  RpcNativeBalanceScanner,
  createLiveBalanceScanner,
  erc20BalanceOfReadRequest,
  erc20DecimalsReadRequest,
  parseAgentWalletBalanceOutput,
  parseAgentWalletNativeBalances,
} from "../src/scanner/scanner.js";
import type { AgentWalletAdapter } from "../src/agentWallet/agentWalletAdapter.js";
import type { DustBalance, HexAddress } from "../src/domain/types.js";

type ProductionScannerConstructorArgs = ConstructorParameters<typeof ProductionAgentWalletBalanceScanner>;
type ProductionScannerConstructorRest = ProductionScannerConstructorArgs extends [unknown, ...infer Rest]
  ? Rest
  : never;
type TestAgentWalletBalanceGateway = Pick<AgentWalletAdapter, "walletBalance"> &
  Partial<Pick<AgentWalletAdapter, "walletAddress">>;

const defaultScannerAccount = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as const;

class AgentWalletBalanceScanner extends ProductionAgentWalletBalanceScanner {
  constructor(agentWallet: TestAgentWalletBalanceGateway, ...rest: ProductionScannerConstructorRest) {
    super({
      ...agentWallet,
      walletAddress: agentWallet.walletAddress ?? (async () => defaultScannerAccount),
    }, ...rest);
  }
}

function deterministicConcurrencyBarrier(expectedConcurrentCalls: number): () => Promise<void> {
  let entered = 0;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return async () => {
    entered += 1;
    if (entered === expectedConcurrentCalls) {
      release();
    }
    await released;
  };
}

describe("parseAgentWalletBalanceOutput", () => {
  it("is deterministic and bounded for a seeded malformed inventory corpus", () => {
    const random = seededRandom(0x5ca77e7);
    for (let index = 0; index < 400; index += 1) {
      const stdout = randomInventoryOutput(random);
      expect(inventoryParserOutcome(stdout)).toEqual(inventoryParserOutcome(stdout));
    }
    const oversized = "x".repeat(1024 * 1024 + 1);
    expect(() => parseAgentWalletBalanceOutput(oversized)).toThrow(/bounded limits/u);
    expect(() => parseAgentWalletNativeBalances(oversized)).toThrow(/bounded limits/u);
  });
  it("rejects failed JSON responses even when they contain balance-shaped data", () => {
    const stdout = JSON.stringify({
      ok: false,
      data: {
        chains: [{
          chainId: 8453,
          tokens: [{
            symbol: "USDC",
            amount: "1",
            usdValue: "1",
            assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
          }],
        }],
      },
    });

    expect(() => parseAgentWalletBalanceOutput(stdout)).toThrow(expect.objectContaining({
      code: "AGENT_WALLET_COMMAND_FAILED",
    }));
  });

  it("parses ERC-20 rows from MetaMask Agent Wallet JSON balance inventory output", () => {
    const stdout = JSON.stringify({
      ok: true,
      data: {
        chains: [
          {
            chainId: 8453,
            tokens: [
              {
                token: "USDC",
                amount: "11.447035",
                usdValue: "11.445764379115",
                assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
                name: "USD Coin",
                type: "erc20",
                decimals: 6,
              },
              {
                token: "ETH",
                amount: "0.001",
                usdValue: "1.57",
                assetId: "eip155:8453/slip44:60",
                name: "Ethereum",
                type: "native",
              },
            ],
          },
        ],
      },
    });

    expect(parseAgentWalletBalanceOutput(stdout)).toEqual([
      {
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "USDC",
        amount: "11.447035",
        usdValue: "11.445764379115",
        assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
        name: "USD Coin",
        type: "erc20",
        decimals: 6,
      },
    ]);
  });


  it("parses ERC-20 rows when Agent Wallet JSON only exposes chain id through assetId", () => {
    const stdout = JSON.stringify({
      ok: true,
      data: {
        chains: [
          {
            tokens: [
              {
                token: "USDC",
                amount: "11.447035",
                usdValue: "11.445764379115",
                assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
                name: "USD Coin",
                type: "erc20",
                decimals: "6",
                amountRaw: "11447035",
              },
            ],
          },
        ],
      },
    });

    expect(parseAgentWalletBalanceOutput(stdout)).toEqual([
      {
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "USDC",
        amount: "11.447035",
        usdValue: "11.445764379115",
        assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
        name: "USD Coin",
        type: "erc20",
        decimals: 6,
        amountRaw: "11447035",
      },
    ]);
  });
  it("parses ERC-20 raw balance aliases from MetaMask Agent Wallet JSON balance inventory output", () => {
    const stdout = JSON.stringify({
      ok: true,
      data: {
        chains: [
          {
            chain: "eip155:8453",
            tokens: [
              {
                token: "BIO",
                amount: "0",
                usdValue: "0.01",
                assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000ab",
                name: "Bio Token",
                type: "erc20",
                decimals: 18,
                balanceRaw: "42",
              },
              {
                token: "TOSHI",
                amount: "0",
                usdValue: "0.01",
                assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000ac",
                name: "Toshi Token",
                type: "erc20",
                decimals: "18",
                rawBalance: "43",
              },
            ],
          },
        ],
      },
    });

    expect(parseAgentWalletBalanceOutput(stdout)).toEqual([
      {
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000ab",
        symbol: "BIO",
        amount: "0",
        usdValue: "0.01",
        assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000ab",
        name: "Bio Token",
        type: "erc20",
        decimals: 18,
        amountRaw: "42",
      },
      {
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000ac",
        symbol: "TOSHI",
        amount: "0",
        usdValue: "0.01",
        assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000ac",
        name: "Toshi Token",
        type: "erc20",
        decimals: 18,
        amountRaw: "43",
      },
    ]);
  });

  it("parses nested ERC-20 raw balance metadata from MetaMask Agent Wallet JSON inventory output", () => {
    const stdout = JSON.stringify({
      ok: true,
      data: {
        chains: [
          {
            chainId: 8453,
            tokens: [
              {
                token: "ROUND",
                amount: "0",
                usdValue: "0.01",
                assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000ad",
                name: "Rounded Token",
                type: "erc20",
                decimals: 18,
                balance: {
                  raw: "44",
                },
              },
            ],
          },
        ],
      },
    });

    expect(parseAgentWalletBalanceOutput(stdout)).toEqual([
      {
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000ad",
        symbol: "ROUND",
        amount: "0",
        usdValue: "0.01",
        assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000ad",
        name: "Rounded Token",
        type: "erc20",
        decimals: 18,
        amountRaw: "44",
      },
    ]);
  });
  it("parses ERC-20 rows from MetaMask Agent Wallet toon balance output", () => {
    const stdout = `ok: true
data:
  currency: usd
  totalValue: "2.2998912421989176"
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      name: Linea
      totalValue: "2.2998912421989176"
      tokens[2]{token,amount,usdValue,assetId,name,type}:
        ETH,"0.00099785095336","1.6733062421989176","eip155:59144/slip44:60",Ether,native
        LINEA,"250","0.626585","eip155:59144/erc20:0x1789e0043623282d5dcc7f213d703c6d8bafbb04",Linea,erc20
  unprocessedNetworks: []
  unpricedAssetIds: []
`;

    expect(parseAgentWalletBalanceOutput(stdout)).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        amount: "250",
        usdValue: "0.626585",
        assetId: "eip155:59144/erc20:0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        name: "Linea",
        type: "erc20",
      },
    ]);
  });

  it("retains ERC-20 TOON rows with quoted spaces, dollar prefixes, and Unicode symbols", () => {
    const stdout = `ok: true
data:
  chains[1]:
    - chain: "eip155:8453"
      chainId: "eip155:8453"
      tokens[3]{token,amount,usdValue,assetId,name,type}:
        "Space Token","1","1","eip155:8453/erc20:0x00000000000000000000000000000000000000a1",Space,erc20
        $DUST,"2","2","eip155:8453/erc20:0x00000000000000000000000000000000000000a2",Dollar,erc20
        トークン,"3","3","eip155:8453/erc20:0x00000000000000000000000000000000000000a3",Unicode,erc20
`;

    expect(parseAgentWalletBalanceOutput(stdout).map(({ symbol }) => symbol)).toEqual([
      "Space Token",
      "$DUST",
      "トークン",
    ]);
  });

  it("ignores malformed ERC-20 TOON rows instead of silently accepting loose shapes", () => {
    const stdout = `ok: true
data:
  chains[1]:
    - chain: "eip155:8453"
      chainId: "eip155:8453"
      tokens[4]{token,amount,usdValue,assetId,name,type}:
        GOOD,"1","1","eip155:8453/erc20:0x00000000000000000000000000000000000000a1",Good,erc20
        EXTRA,"1","1","eip155:8453/erc20:0x00000000000000000000000000000000000000a2",Extra,erc20,unexpected
        WRONGCHAIN,"1","1","eip155:1/erc20:0x00000000000000000000000000000000000000a3",Wrong,erc20
        WRONGTYPE,"1","1","eip155:8453/erc20:0x00000000000000000000000000000000000000a5",Wrong,native
`;

    expect(parseAgentWalletBalanceOutput(stdout).map(({ symbol }) => symbol)).toEqual(["GOOD"]);
  });

  it("distinguishes missing Agent Wallet USD valuation from conflicting values", () => {
    const stdout = JSON.stringify({
      ok: true,
      data: {
        chains: [{
          chainId: 8453,
          tokens: [
            {
              token: "MISSING",
              amount: "1",
              assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
              type: "erc20",
            },
            {
              token: "CONFLICT",
              amount: "1",
              usdValue: "0.01",
              valueUsd: "99",
              assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000ab",
              type: "erc20",
            },
          ],
        }],
      },
    });

    expect(parseAgentWalletBalanceOutput(stdout)).toEqual([
      expect.objectContaining({ symbol: "MISSING", usdValue: "0", valuationState: "unavailable" }),
      expect.objectContaining({ symbol: "CONFLICT", usdValue: "" }),
    ]);
    expect(parseAgentWalletBalanceOutput(stdout)[1]).not.toHaveProperty("valuationState");
  });
});

function inventoryParserOutcome(stdout: string): Record<string, unknown> {
  try {
    const tokens = parseAgentWalletBalanceOutput(stdout);
    const native = parseAgentWalletNativeBalances(stdout);
    return {
      result: "ok",
      tokenCount: tokens.length,
      nativeCount: native.length,
      tokens,
      native,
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
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomInventoryOutput(random: () => number): string {
  const vocabulary = [
    "ok: true\n",
    "data:\n",
    'chainId: "eip155:8453"\n',
    "tokens[1]{token,amount,usdValue,assetId,name,type}:\n",
    'DUST,"1","1","eip155:8453/erc20:0x00000000000000000000000000000000000000aa",Dust,erc20\n',
    'ETH,"1","1","eip155:8453/slip44:60",Ether,native\n',
    "{}[]<>\\\"'\r\n\0",
  ];
  let output = "";
  const chunks = Math.floor(random() * 80);
  for (let index = 0; index < chunks && output.length < 16_384; index += 1) {
    output += vocabulary[Math.floor(random() * vocabulary.length)] ?? "";
  }
  return output.slice(0, 16_384);
}

describe("ERC-20 metadata RPC requests", () => {
  it("disables contract-controlled CCIP Read for decimals and balanceOf", () => {
    const token = "0x00000000000000000000000000000000000000aa";
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354";

    expect(erc20DecimalsReadRequest(token)).toMatchObject({
      address: token,
      functionName: "decimals",
      ccipRead: false,
    });
    expect(erc20BalanceOfReadRequest(token, account)).toMatchObject({
      address: token,
      functionName: "balanceOf",
      args: [account],
      ccipRead: false,
    });
  });
});

describe("parseAgentWalletNativeBalances", () => {
  it("parses native rows from MetaMask Agent Wallet JSON balance inventory output", () => {
    const stdout = JSON.stringify({
      ok: true,
      data: {
        chains: [
          {
            chainId: 137,
            tokens: [
              {
                token: "POL",
                amount: "1.25",
                usdValue: "0.31",
                assetId: "eip155:137/slip44:966",
                name: "Polygon Ecosystem Token",
                type: "native",
              },
              {
                token: "USDC",
                amount: "0.75",
                usdValue: "0.75",
                assetId: "eip155:137/erc20:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
                name: "USD Coin",
                type: "erc20",
              },
            ],
          },
        ],
      },
    });

    expect(parseAgentWalletNativeBalances(stdout)).toEqual([
      {
        chainId: 137,
        symbol: "POL",
        amount: "1.25",
        usdValue: "0.31",
        assetId: "eip155:137/slip44:966",
        nativePriceUsd: "0.248",
      },
    ]);
  });



  it("parses native amountRaw aliases from MetaMask Agent Wallet JSON balance inventory output", () => {
    const stdout = JSON.stringify({
      ok: true,
      data: {
        chains: [
          {
            chainId: 8453,
            tokens: [
              {
                token: "ETH",
                amount: "0.000000000000000001",
                usdValue: "0.01",
                assetId: "eip155:8453/slip44:60",
                name: "Ethereum",
                type: "native",
                amountRaw: "1",
              },
            ],
          },
          {
            chainId: 10,
            tokens: [
              {
                token: "ETH",
                amount: "0.000000000000000002",
                usdValue: "0.02",
                assetId: "eip155:10/slip44:60",
                name: "Ethereum",
                type: "native",
                balanceRaw: "2",
              },
            ],
          },
          {
            chainId: 137,
            tokens: [
              {
                token: "POL",
                amount: "0.000000000000000003",
                usdValue: "0.03",
                assetId: "eip155:137/slip44:966",
                name: "Polygon Ecosystem Token",
                type: "native",
                rawBalance: "3",
              },
            ],
          },
        ],
      },
    });

    expect(parseAgentWalletNativeBalances(stdout)).toEqual([
      {
        chainId: 8453,
        symbol: "ETH",
        amount: "0.000000000000000001",
        usdValue: "0.01",
        assetId: "eip155:8453/slip44:60",
        amountRaw: "1",
        nativePriceUsd: "10000000000000000",
      },
      {
        chainId: 10,
        symbol: "ETH",
        amount: "0.000000000000000002",
        usdValue: "0.02",
        assetId: "eip155:10/slip44:60",
        amountRaw: "2",
        nativePriceUsd: "10000000000000000",
      },
      {
        chainId: 137,
        symbol: "POL",
        amount: "0.000000000000000003",
        usdValue: "0.03",
        assetId: "eip155:137/slip44:966",
        amountRaw: "3",
        nativePriceUsd: "10000000000000000",
      },
    ]);
  });  it("parses native rows when Agent Wallet JSON only exposes chain id through assetId", () => {
    const stdout = JSON.stringify({
      ok: true,
      data: {
        chains: [
          {
            tokens: [
              {
                token: "ETH",
                amount: "0.001",
                usdValue: "1.57",
                assetId: "eip155:8453/slip44:60",
                name: "Ethereum",
                type: "native",
              },
            ],
          },
        ],
      },
    });

    expect(parseAgentWalletNativeBalances(stdout)).toEqual([
      {
        chainId: 8453,
        symbol: "ETH",
        amount: "0.001",
        usdValue: "1.57",
        assetId: "eip155:8453/slip44:60",
        nativePriceUsd: "1570",
      },
    ]);
  });
  it("parses native rows from MetaMask Agent Wallet toon balance output", () => {
    const stdout = `ok: true
data:
  chains[1]:
    - chain: "eip155:137"
      chainId: "eip155:137"
      tokens[2]{token,amount,usdValue,assetId,name,type}:
        POL,"1.25","0.31","eip155:137/slip44:966",Polygon Ecosystem Token,native
        USDC,"0.75","0.75","eip155:137/erc20:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",USD Coin,erc20
`;

    expect(parseAgentWalletNativeBalances(stdout)).toEqual([
      {
        chainId: 137,
        symbol: "POL",
        amount: "1.25",
        usdValue: "0.31",
        assetId: "eip155:137/slip44:966",
        nativePriceUsd: "0.248",
      },
    ]);
  });

  it("retains native TOON rows with quoted spaces, dollar prefixes, and Unicode symbols", () => {
    const stdout = `ok: true
data:
  chains[1]:
    - chain: "eip155:8453"
      chainId: "eip155:8453"
      tokens[3]{token,amount,usdValue,assetId,name,type}:
        "Gas Token","1","1","eip155:8453/slip44:60",Space,native
        $GAS,"2","2","eip155:8453/slip44:60",Dollar,native
        ガス,"3","3","eip155:8453/slip44:60",Unicode,native
`;

    expect(parseAgentWalletNativeBalances(stdout).map(({ symbol }) => symbol)).toEqual([
      "Gas Token",
      "$GAS",
      "ガス",
    ]);
  });

  it("ignores malformed native TOON rows safely", () => {
    const stdout = `ok: true
data:
  chains[1]:
    - chain: "eip155:8453"
      chainId: "eip155:8453"
      tokens[4]{token,amount,usdValue,assetId,name,type}:
        GOOD,"1","1","eip155:8453/slip44:60",Good,native
        EXTRA,"1","1","eip155:8453/slip44:60",Extra,native,unexpected
        WRONGCHAIN,"1","1","eip155:1/slip44:60",Wrong,native
        WRONGTYPE,"1","1","eip155:8453/slip44:60",Wrong,erc20
`;

    expect(parseAgentWalletNativeBalances(stdout).map(({ symbol }) => symbol)).toEqual(["GOOD"]);
  });

  it("keeps missing native USD valuation invalid instead of treating it as zero", () => {
    const stdout = JSON.stringify({
      ok: true,
      data: {
        chains: [{
          chainId: 8453,
          tokens: [{
            token: "ETH",
            amount: "0.01",
            assetId: "eip155:8453/slip44:60",
            type: "native",
          }],
        }],
      },
    });

    expect(parseAgentWalletNativeBalances(stdout)).toEqual([
      expect.objectContaining({ chainId: 8453, amount: "0.01", usdValue: "" }),
    ]);
  });
});

describe("AgentWalletBalanceScanner", () => {
  it("rejects construction without an active wallet address binding", () => {
    const unboundGateway = {
      walletBalance: async () => JSON.stringify({ ok: true, data: { chains: [] } }),
    } as unknown as ProductionScannerConstructorArgs[0];

    expect(() => new ProductionAgentWalletBalanceScanner(unboundGateway, [])).toThrow(expect.objectContaining({
      code: "INVARIANT_FAILED",
      details: { stage: "balance_account_binding" },
    }));
  });

  it("fails closed when Agent Wallet returns an unknown successful balance format", async () => {
    const scanner = new AgentWalletBalanceScanner({
      walletBalance: async () => "ok: true\ndata:\n  balances: []\n",
    }, []);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).rejects.toMatchObject({
      code: "AGENT_WALLET_COMMAND_FAILED",
      message: "MetaMask Agent Wallet balance scan returned an unsupported response format",
    });
  });

  it("accepts a recognized empty Agent Wallet balance inventory", async () => {
    const scanner = new AgentWalletBalanceScanner({
      walletBalance: async () => JSON.stringify({ ok: true, data: { chains: [] } }),
    }, []);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).resolves.toEqual([]);
  });

  it("returns isolated stats and coverage for concurrent scan snapshots", async () => {
    const scanner = new AgentWalletBalanceScanner({
      async walletBalance(chainIds) {
        const chainId = chainIds[0]!;
        const token = chainId === 59144
          ? "0x1789e0043623282d5dcc7f213d703c6d8bafbb04"
          : "0x912ce59144191c1204e64559fe8253a0e49e6548";
        return JSON.stringify({
          ok: true,
          data: {
            chains: [{
              chainId,
              tokens: [{
                token: "DUST",
                amount: "1",
                usdValue: "0.10",
                amountRaw: "1000000000000000000",
                decimals: 18,
                assetId: `eip155:${chainId}/erc20:${token}`,
                type: "erc20",
              }],
            }],
          },
        });
      },
    }, []);

    const [linea, arbitrum] = await Promise.all([
      scanner.scanSnapshot("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
      scanner.scanSnapshot("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [42161], "5"),
    ]);

    expect(linea.inventoryStats).toEqual({
      agentWalletInventoryCount: 1,
      agentWalletErc20Count: 1,
      agentWalletNativeCount: 0,
    });
    expect(linea.scanCoverage?.completedChainIds).toEqual([59144]);
    expect(arbitrum.inventoryStats).toEqual({
      agentWalletInventoryCount: 1,
      agentWalletErc20Count: 1,
      agentWalletNativeCount: 0,
    });
    expect(arbitrum.scanCoverage?.completedChainIds).toEqual([42161]);
  });

  it("discards failed aggregate stats before per-chain fallback", async () => {
    let calls = 0;
    const scanner = new AgentWalletBalanceScanner({
      async walletBalance(chainIds) {
        calls += 1;
        const chains = chainIds.map((chainId) => {
          const isLinea = chainId === 59144;
          const token = isLinea
            ? "0x1789e0043623282d5dcc7f213d703c6d8bafbb04"
            : "0x912ce59144191c1204e64559fe8253a0e49e6548";
          return {
            chainId,
            tokens: [{
              token: isLinea ? "LINEA" : "ARB",
              amount: "1",
              usdValue: chainIds.length > 1 ? "malformed" : "0.10",
              amountRaw: "1000000000000000000",
              decimals: 18,
              assetId: `eip155:${chainId}/erc20:${token}`,
              type: "erc20",
            }],
          };
        });
        return JSON.stringify({ ok: true, data: { chains } });
      },
    }, [
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      },
    ]);

    const snapshot = await scanner.scanSnapshot(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [59144, 42161],
      "5",
    );

    expect(calls).toBe(3);
    expect(snapshot.balances).toHaveLength(2);
    expect(snapshot.inventoryStats).toEqual({
      agentWalletInventoryCount: 2,
      agentWalletErc20Count: 2,
      agentWalletNativeCount: 0,
    });
  });

  it("fails the whole multi-chain scan when account binding fails during per-chain fallback", async () => {
    let addressCalls = 0;
    let balanceCalls = 0;
    const scanner = new ProductionAgentWalletBalanceScanner({
      walletAddress: async () => {
        addressCalls += 1;
        return addressCalls <= 2
          ? defaultScannerAccount
          : "0x1111111111111111111111111111111111111111";
      },
      walletBalance: async () => {
        balanceCalls += 1;
        return JSON.stringify({ ok: true, data: { unsupported: [] } });
      },
    }, []);

    await expect(scanner.scan(defaultScannerAccount, [59144, 42161], "5")).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "balance_account_binding" },
    });
    expect(balanceCalls).toBe(1);
    expect(addressCalls).toBeGreaterThanOrEqual(3);
  });

  it("forwards Preview cancellation to Agent Wallet balance reads without per-chain fallback", async () => {
    const controller = new AbortController();
    let calls = 0;
    const scanner = new AgentWalletBalanceScanner({
      async walletBalance(_chainIds, _currency, options) {
        calls += 1;
        expect(options?.signal).toBe(controller.signal);
        controller.abort();
        return "ok: false\nerror: cancelled\n";
      },
    }, []);

    await expect(scanner.scan(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [59144, 42161],
      "5",
      { signal: controller.signal },
    )).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "preview_cancelled" },
    });
    expect(calls).toBe(1);
  });

  it("keeps an unpriced positive ERC-20 visible but non-executable", async () => {
    const agentWallet = {
      walletBalance: async () => JSON.stringify({
        ok: true,
        data: {
          chains: [{
            chainId: 8453,
            tokens: [{
              token: "DUST",
              amount: "1",
              assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
              type: "erc20",
              decimals: 6,
              amountRaw: "1000000",
            }],
          }],
        },
      }),
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;
    const scanner = new AgentWalletBalanceScanner(agentWallet, []);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).resolves.toEqual([
      expect.objectContaining({
        symbol: "DUST",
        balanceRaw: 1_000_000n,
        usdValue: "0",
        executionEvidenceState: "unverified",
        executionEvidenceUnavailableReason: "discovery_valuation_unverified",
        isDust: true,
      }),
    ]);
  });

  it("fails closed when a positive native balance has no USD valuation", async () => {
    const scanner = new AgentWalletBalanceScanner({
      walletBalance: async () => JSON.stringify({
        ok: true,
        data: {
          chains: [{
            chainId: 8453,
            tokens: [{
              token: "ETH",
              amount: "0.01",
              assetId: "eip155:8453/slip44:60",
              type: "native",
            }],
          }],
        },
      }),
    } satisfies Pick<AgentWalletAdapter, "walletBalance">, []);

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453]),
    ).rejects.toThrow("invalid native token values");
  });

  it("uses Agent Wallet JSON inventory decimals but keeps unknown raw balances unconfirmed without amountRaw or balanceOf", async () => {
    const agentWallet = {
      walletBalance: async () => JSON.stringify({
        ok: true,
        data: {
          chains: [
            {
              chainId: 8453,
              tokens: [
                {
                  token: "DUST",
                  amount: "0.75",
                  usdValue: "0.75",
                  assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
                  name: "Dust Token",
                  type: "erc20",
                  decimals: 6,
                },
              ],
            },
          ],
        },
      }),
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, []);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).resolves.toEqual([
      {
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "DUST",
        decimals: 6,
        balanceRaw: 0n,
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "metadata_resolver_unavailable",
        humanAmount: "0.75",
        usdValue: "0.75",
        isDust: true,
      },
    ]);
  });




  it("uses Agent Wallet amountRaw for unknown ERC-20 balances when displayed amount is rounded", async () => {
    const agentWallet = {
      walletBalance: async () => JSON.stringify({
        ok: true,
        data: {
          chains: [
            {
              chainId: 8453,
              tokens: [
                {
                  token: "DUST",
                  amount: "0",
                  usdValue: "0.01",
                  assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000ab",
                  name: "Dust Token",
                  type: "erc20",
                  decimals: 6,
                  amountRaw: "42",
                },
              ],
            },
          ],
        },
      }),
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, []);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).resolves.toEqual([
      {
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000ab",
        symbol: "DUST",
        decimals: 6,
        balanceRaw: 42n,
        humanAmount: "0.000042",
        usdValue: "0.01",
        isDust: true,
      },
    ]);
  });
  it("keeps 50+ unknown inventory tokens with duplicate symbols separate and preserves their decimals", async () => {
    const decimals = [0, 6, 8, 18] as const;
    const tokens = Array.from({ length: 52 }, (_, index) => ({
      token: "DUST",
      amount: "1",
      usdValue: "0.01",
      assetId: `eip155:8453/erc20:0x${(index + 1).toString(16).padStart(40, "0")}`,
      name: `Dust ${index + 1}`,
      type: "erc20",
      decimals: decimals[index % decimals.length],
      amountRaw: String(index + 1),
    }));
    const stdout = JSON.stringify({ ok: true, data: { chains: [{ chainId: 8453, tokens }] } });
    expect(parseAgentWalletBalanceOutput(stdout)).toHaveLength(52);
    const scanner = new AgentWalletBalanceScanner({
      walletBalance: async () => stdout,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">, []);

    const balances = await scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5");

    expect(balances).toHaveLength(52);
    expect(new Set(balances.map((balance) => balance.token)).size).toBe(52);
    expect(new Set(balances.map((balance) => balance.symbol))).toEqual(new Set(["DUST"]));
    expect(balances.map((balance) => balance.decimals)).toEqual(tokens.map((token) => token.decimals));
    expect(balances.map((balance) => balance.balanceRaw)).toEqual(tokens.map((token) => BigInt(token.amountRaw)));
  });
  it("rejects oversized Agent Wallet inventory before metadata resolution", () => {
    const tokens = Array.from({ length: 513 }, (_, index) => ({
      token: `T${index}`,
      amount: "1",
      usdValue: "0.01",
      assetId: `eip155:8453/erc20:0x${(index + 1).toString(16).padStart(40, "0")}`,
      type: "erc20",
    }));
    const stdout = JSON.stringify({ ok: true, data: { chains: [{ chainId: 8453, tokens }] } });

    expect(() => parseAgentWalletBalanceOutput(stdout)).toThrow("Inventory response exceeded the bounded row limit");
  });
  it("bounds Agent Wallet unknown-token metadata resolution while processing tokens concurrently", async () => {
    const tokens = Array.from({ length: 12 }, (_, index) => ({
      token: "DUST",
      amount: "1",
      usdValue: "0.01",
      assetId: `eip155:8453/erc20:0x${(index + 1).toString(16).padStart(40, "0")}`,
      name: `Dust ${index + 1}`,
      type: "erc20",
    }));
    const stdout = JSON.stringify({ ok: true, data: { chains: [{ chainId: 8453, tokens }] } });
    let active = 0;
    let maxActive = 0;
    const metadataBarrier = deterministicConcurrencyBarrier(4);
    const scanner = new AgentWalletBalanceScanner(
      { walletBalance: async () => stdout },
      [],
      undefined,
      {
        tokenDecimals: async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await metadataBarrier();
          active -= 1;
          return 6;
        },
      },
      3,
      4,
    );

    const balances = await scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5");

    expect(balances).toHaveLength(12);
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(balances.map((balance) => balance.token)).toEqual(
      tokens.map((token) => token.assetId.slice(token.assetId.lastIndexOf(":") + 1)),
    );
  });
  it("uses Agent Wallet amountRaw for known ERC-20 balances when displayed amount is rounded", async () => {
    const agentWallet = {
      walletBalance: async () => JSON.stringify({
        ok: true,
        data: {
          chains: [
            {
              chainId: 8453,
              tokens: [
                {
                  token: "USDC",
                  amount: "0",
                  usdValue: "0.01",
                  assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
                  name: "USD Coin",
                  type: "erc20",
                  decimals: 6,
                  amountRaw: "42",
                },
              ],
            },
          ],
        },
      }),
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, [
      {
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "USDC",
        decimals: 6,
      },
    ]);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).resolves.toEqual([
      {
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "USDC",
        decimals: 6,
        balanceRaw: 42n,
        humanAmount: "0.000042",
        usdValue: "0.01",
        isDust: true,
      },
    ]);
  });
  it("exposes redacted Agent Wallet inventory counts after balance scans", async () => {
    const agentWallet = {
      walletBalance: async () => JSON.stringify({
        ok: true,
        data: {
          chains: [
            {
              chainId: 8453,
              tokens: [
                {
                  token: "DUST",
                  amount: "0.75",
                  usdValue: "0.75",
                  assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
                  name: "Dust Token",
                  type: "erc20",
                  decimals: 6,
                },
                {
                  token: "ETH",
                  amount: "0.01",
                  usdValue: "15.00",
                  assetId: "eip155:8453/slip44:60",
                  name: "Ether",
                  type: "native",
                },
              ],
            },
          ],
        },
      }),
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, []);

    await scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5");
    await scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453]);

    expect(scanner.inventoryStats()).toEqual({
      agentWalletInventoryCount: 2,
      agentWalletErc20Count: 1,
      agentWalletNativeCount: 1,
    });
    expect(JSON.stringify(scanner.inventoryStats())).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(JSON.stringify(scanner.inventoryStats())).not.toContain("DUST");
  });  it("returns curated ERC-20 dust and safe unknown placeholders below the dust threshold", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[2]{token,amount,usdValue,assetId,name,type}:
        LINEA,"250","0.626585","eip155:59144/erc20:0x1789e0043623282d5dcc7f213d703c6d8bafbb04",Linea,erc20
        SCAM,"1000","0.10","eip155:59144/erc20:0x00000000000000000000000000000000000000aa",Scam,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(
      agentWallet,
      [{
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      }],
      undefined,
      {
        tokenDecimals: async () => undefined,
        tokenBalanceRaw: async ({ token }) => token === "0x1789e0043623282d5dcc7f213d703c6d8bafbb04"
          ? 250_000_000_000_000_000_000n
          : undefined,
      },
    );

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
        balanceRaw: 250_000_000_000_000_000_000n,
        humanAmount: "250",
        usdValue: "0.626585",
        isDust: true,
      },
      {
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "SCAM",
        decimals: 0,
        balanceRaw: 0n,
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "decimals_and_balance_of_unavailable",
        humanAmount: "1000",
        usdValue: "0.10",
        isDust: true,
      },
    ]);
  });
  it("keeps out-of-range Agent Wallet amountRaw non-executable", async () => {
    const token = "0x00000000000000000000000000000000000000aa";
    const agentWallet = {
      walletBalance: async () => JSON.stringify({
        ok: true,
        data: {
          chains: [{
            chainId: 8453,
            tokens: [{
              token: "USDC",
              amount: "1",
              usdValue: "1",
              assetId: `eip155:8453/erc20:${token}`,
              type: "erc20",
              decimals: 6,
              amountRaw: (1n << 256n).toString(),
            }],
          }],
        },
      }),
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;
    const scanner = new AgentWalletBalanceScanner(agentWallet, [{
      chainId: 8453,
      token,
      symbol: "USDC",
      decimals: 6,
    }]);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).resolves.toEqual([expect.objectContaining({
      balanceRaw: 0n,
      humanAmount: "1",
      rawBalanceState: "unavailable",
      rawBalanceUnavailableReason: "metadata_resolver_unavailable",
    })]);
  });

  it("reads ERC-20 and native inventory from one Agent Wallet balance command", async () => {
    let walletBalanceCalls = 0;
    const scanner = new AgentWalletBalanceScanner({
      walletBalance: async () => {
        walletBalanceCalls += 1;
        return JSON.stringify({
          ok: true,
          data: {
            chains: [{
              chainId: 8453,
              tokens: [
                {
                  token: "DUST",
                  amount: "0.75",
                  amountRaw: "750000",
                  usdValue: "0.75",
                  assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
                  name: "Dust Token",
                  type: "erc20",
                  decimals: 6,
                },
                {
                  token: "ETH",
                  amount: "0.01",
                  usdValue: "15.00",
                  assetId: "eip155:8453/slip44:60",
                  name: "Ether",
                  type: "native",
                },
              ],
            }],
          },
        });
      },
    }, []);

    const snapshot = await scanner.scanInventory(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [8453],
      [8453],
      "5",
    );

    expect(walletBalanceCalls).toBe(1);
    expect(snapshot.balances).toEqual([expect.objectContaining({ chainId: 8453, symbol: "DUST" })]);
    expect(snapshot.nativeBalances).toEqual([expect.objectContaining({ chainId: 8453, symbol: "ETH" })]);
    expect(scanner.inventoryStats()).toEqual({
      agentWalletInventoryCount: 2,
      agentWalletErc20Count: 1,
      agentWalletNativeCount: 1,
    });
  });

  it("fails closed when MetaMask Agent Wallet reports a balance scan failure", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: false
error: provider timeout with quote-secret-1
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, [
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ]);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).rejects.toThrow("MetaMask Agent Wallet balance scan failed");
  });

  it("degrades multi-chain ERC-20 scans when one chain balance read fails", async () => {
    const calls: number[][] = [];
    const agentWallet = {
      walletBalance: async (chainIds: number[]) => {
        calls.push(chainIds);
        if (chainIds.includes(42161)) {
          return `ok: false
error: provider timeout
`;
        }
        return `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        LINEA,"250","0.626585","eip155:59144/erc20:0x1789e0043623282d5dcc7f213d703c6d8bafbb04",Linea,erc20
`;
      },
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, [
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ]);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144, 42161], "5"),
    ).resolves.toEqual([
      expect.objectContaining({
        chainId: 59144,
        symbol: "LINEA",
      }),
    ]);
    expect(calls).toEqual([[59144, 42161], [59144], [42161]]);
    expect(scanner.scanCoverage()).toEqual({
      requestedChainIds: [59144, 42161],
      completedChainIds: [59144],
      failedChainIds: [42161],
      uncoveredChainIds: [],
      complete: false,
    });
  });

  it("reports bounded per-chain progress without waiting for the full inventory scan", async () => {
    const calls: number[][] = [];
    const progress: Array<{ chainId: number; status: string }> = [];
    const agentWallet = {
      walletBalance: async (chainIds: number[]) => {
        calls.push(chainIds);
        if (chainIds.includes(42161)) {
          return "ok: false\nerror: provider timeout\n";
        }
        return `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        LINEA,"250","0.626585","eip155:59144/erc20:0x1789e0043623282d5dcc7f213d703c6d8bafbb04",Linea,erc20
`;
      },
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;
    const scanner = new AgentWalletBalanceScanner(agentWallet, [{
      chainId: 59144,
      token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
      symbol: "LINEA",
      decimals: 18,
    }]);

    await expect(scanner.scan(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [59144, 42161, 43114],
      "5",
      { onChainProgress: (event) => progress.push(event) },
    )).resolves.toEqual([
      expect.objectContaining({ chainId: 59144, symbol: "LINEA" }),
    ]);

    expect(calls).toEqual(expect.arrayContaining([[59144, 42161, 43114], [59144], [42161], [43114]]));
    expect(progress).toEqual(expect.arrayContaining([
      { chainId: 59144, status: "completed" },
      { chainId: 42161, status: "failed" },
      { chainId: 43114, status: "completed" },
    ]));
  });

  it("keeps the fast multi-chain read when progress reporting is enabled", async () => {
    const calls: number[][] = [];
    const progress: Array<{ chainId: number; status: string }> = [];
    const agentWallet = {
      walletBalance: async (chainIds: number[]) => {
        calls.push(chainIds);
        return JSON.stringify({ ok: true, data: { chains: [] } });
      },
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;
    const scanner = new AgentWalletBalanceScanner(agentWallet, []);
    const chainIds = [1, 137, 56, 10, 42161, 8453, 59144];

    await expect(scanner.scan(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      chainIds,
      "5",
      { onChainProgress: (event) => progress.push(event) },
    )).resolves.toEqual([]);

    expect(calls).toEqual([chainIds]);
    expect(progress).toHaveLength(chainIds.length);
    expect(progress.every((event) => event.status === "completed")).toBe(true);
  });

  it("degrades multi-chain native scans when one chain balance read fails", async () => {
    const calls: number[][] = [];
    const agentWallet = {
      walletBalance: async (chainIds: number[]) => {
        calls.push(chainIds);
        if (chainIds.includes(42161)) {
          return `ok: false
error: provider timeout
`;
        }
        return `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        ETH,"0.01","20","eip155:59144/slip44:60",Ether,native
`;
      },
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, []);

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144, 42161]),
    ).resolves.toEqual([
      expect.objectContaining({
        chainId: 59144,
        symbol: "ETH",
      }),
    ]);
    expect(calls).toEqual([[59144, 42161], [59144], [42161]]);
  });

  it("bounds per-chain Agent Wallet fallback reads while allowing safe read-only concurrency", async () => {
    let active = 0;
    let maxActive = 0;
    const readBarrier = deterministicConcurrencyBarrier(2);
    const agentWallet = {
      walletBalance: async (chainIds: number[]) => {
        if (chainIds.length > 1) {
          return "ok: false\nerror: multi-chain provider timeout\n";
        }
        active += 1;
        maxActive = Math.max(maxActive, active);
        await readBarrier();
        active -= 1;
        return JSON.stringify({ ok: true, data: { chains: [] } });
      },
    };
    const scanner = new AgentWalletBalanceScanner(
      agentWallet,
      [],
      [59144, 42161, 8453],
      undefined,
      2,
    );

    await expect(scanner.scan(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [59144, 42161, 8453],
      "5",
    )).resolves.toEqual([]);
    expect(maxActive).toBe(2);
  });

  it("defaults per-chain Agent Wallet fallback reads to four read-only workers", async () => {
    let active = 0;
    let maxActive = 0;
    const readBarrier = deterministicConcurrencyBarrier(4);
    const agentWallet = {
      walletBalance: async (chainIds: number[]) => {
        if (chainIds.length > 1) {
          return "ok: false\nerror: multi-chain provider timeout\n";
        }
        active += 1;
        maxActive = Math.max(maxActive, active);
        await readBarrier();
        active -= 1;
        return JSON.stringify({ ok: true, data: { chains: [] } });
      },
    };
    const scanner = new AgentWalletBalanceScanner(
      agentWallet,
      [],
      [1, 10, 56, 137, 8453],
    );

    await expect(scanner.scan(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [1, 10, 56, 137, 8453],
      "5",
    )).resolves.toEqual([]);
    expect(maxActive).toBe(4);
  });

  it("includes Avalanche and Celo in Agent Wallet balance discovery", async () => {
    const calls: number[][] = [];
    const agentWallet = {
      walletBalance: async (chainIds: number[]) => {
        calls.push(chainIds);
        return JSON.stringify({
          ok: true,
          data: {
            chains: chainIds.map((chainId) => ({ chainId: `eip155:${chainId}`, tokens: [] })),
          },
        });
      },
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, [
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ]);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144, 43114, 42220], "5"),
    ).resolves.toEqual([]);
    expect(calls).toEqual([[59144, 43114, 42220]]);
    expect(scanner.scanCoverage()).toEqual({
      requestedChainIds: [59144, 43114, 42220],
      completedChainIds: [59144, 43114, 42220],
      failedChainIds: [],
      uncoveredChainIds: [],
      complete: true,
    });
  });

  it("reads Avalanche and Celo without an external ERC-20 discovery provider", async () => {
    const calls: number[][] = [];
    const agentWallet = {
      walletBalance: async (chainIds: number[]) => {
        calls.push(chainIds);
        return JSON.stringify({ ok: true, data: { chains: [] } });
      },
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, []);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [43114, 42220], "5"),
    ).resolves.toEqual([]);
    expect(calls).toEqual([[43114, 42220]]);
    expect(scanner.scanCoverage()).toEqual({
      requestedChainIds: [43114, 42220],
      completedChainIds: [43114, 42220],
      failedChainIds: [],
      uncoveredChainIds: [],
      complete: true,
    });
  });

  it("fails closed when every multi-chain ERC-20 balance read fails", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: false
error: rate limit
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, []);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144, 42161], "5"),
    ).rejects.toThrow("balance scan failed for every selected chain");
  });

  it("fails closed when every multi-chain native balance read fails", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: false
error: rate limit
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, []);

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144, 42161]),
    ).rejects.toThrow("native balance scan failed for every selected chain");
  });

  it("fails closed with a generic error when a known token balance has malformed decimal values", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        LINEA,"250","hunter2","eip155:59144/erc20:0x1789e0043623282d5dcc7f213d703c6d8bafbb04",Linea,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, [
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ]);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).rejects.toThrow("MetaMask Agent Wallet balance scan returned invalid token values");
  });

  it("fails closed when a known token balance has excessively long decimal values", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        LINEA,"${"1".repeat(129)}","0.01","eip155:59144/erc20:0x1789e0043623282d5dcc7f213d703c6d8bafbb04",Linea,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, [
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ]);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).rejects.toThrow("MetaMask Agent Wallet balance scan returned invalid token values");
  });

  it("ignores uncurated tokens before validating token amount fields", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        SCAM,"hunter2","secret","eip155:59144/erc20:0x00000000000000000000000000000000000000aa",Scam,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, [
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ]);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).resolves.toEqual([]);
  });

  it("surfaces valid uncurated ERC-20 dust as unknown non-executable dust", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        SCAM,"1000","0.10","eip155:59144/erc20:0x00000000000000000000000000000000000000aa",Scam,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(agentWallet, []);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "SCAM",
        decimals: 0,
        balanceRaw: 0n,
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "decimals_unavailable",
        humanAmount: "1000",
        usdValue: "0.10",
        isDust: true,
      },
    ]);
  });

  it("keeps unknown Agent Wallet balances non-executable when decimals resolve but raw balance is unconfirmed", async () => {
    const resolved: Array<{ chainId: number; token: string }> = [];
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        DUST,"1.25","0.42","eip155:59144/erc20:0x00000000000000000000000000000000000000aa",Dust,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(
      agentWallet,
      [],
      undefined,
      {
        tokenDecimals: async (input) => {
          resolved.push(input);
          return 6;
        },
      },
    );

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "DUST",
        decimals: 6,
        balanceRaw: 0n,
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "metadata_resolver_unavailable",
        humanAmount: "1.25",
        usdValue: "0.42",
        isDust: true,
      },
    ]);
    expect(resolved).toEqual([
      { chainId: 59144, token: "0x00000000000000000000000000000000000000aa" },
    ]);
  });

  it("reports combined metadata and balanceOf blockers for unknown Agent Wallet balances", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        DUST,"1.25","0.42","eip155:59144/erc20:0x00000000000000000000000000000000000000aa",Dust,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(
      agentWallet,
      [],
      undefined,
      {
        tokenDecimals: async () => undefined,
        tokenBalanceRaw: async () => undefined,
      },
    );

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "DUST",
        decimals: 0,
        balanceRaw: 0n,
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "decimals_and_balance_of_unavailable",
        humanAmount: "1.25",
        usdValue: "0.42",
        isDust: true,
      },
    ]);
  });
  it("uses read-only ERC-20 balanceOf raw amount for unknown Agent Wallet balances", async () => {
    const resolved: Array<{ chainId: number; token: string; account: string }> = [];
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        DUST,"1.25","0.42","eip155:59144/erc20:0x00000000000000000000000000000000000000aa",Dust,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(
      agentWallet,
      [],
      undefined,
      {
        tokenDecimals: async () => 6,
        tokenBalanceRaw: async (input) => {
          resolved.push(input);
          return 1_250_000n;
        },
      },
    );

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "DUST",
        decimals: 6,
        balanceRaw: 1_250_000n,
        humanAmount: "1.25",
        usdValue: "0.42",
        isDust: true,
      },
    ]);
    expect(resolved).toEqual([
      {
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      },
    ]);
  });

  it("uses read-only ERC-20 balanceOf when known Agent Wallet balances round to zero", async () => {
    const resolved: Array<{ chainId: number; token: string; account: string }> = [];
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        LINEA,"0.0000000000000000001","0.42","eip155:59144/erc20:0x1789e0043623282d5dcc7f213d703c6d8bafbb04",Linea,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(
      agentWallet,
      [{
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      }],
      undefined,
      {
        tokenDecimals: async () => undefined,
        tokenBalanceRaw: async (input) => {
          resolved.push(input);
          return 250_000_000_000_000_000n;
        },
      },
    );

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
        balanceRaw: 250_000_000_000_000_000n,
        humanAmount: "0.25",
        usdValue: "0.42",
        isDust: true,
      },
    ]);
    expect(resolved).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      },
    ]);
  });

  it("marks known Agent Wallet balances as raw-unavailable when displayed raw rounds to zero and balanceOf is unavailable", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        LINEA,"0.0000000000000000001","0.42","eip155:59144/erc20:0x1789e0043623282d5dcc7f213d703c6d8bafbb04",Linea,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(
      agentWallet,
      [{
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      }],
      undefined,
      {
        tokenDecimals: async () => undefined,
        tokenBalanceRaw: async () => undefined,
      },
    );

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
        balanceRaw: 0n,
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "balance_of_unavailable",
        humanAmount: "0.0000000000000000001",
        usdValue: "0.42",
        isDust: true,
      },
    ]);
  });

  it("keeps unknown Agent Wallet balances as zero-raw placeholders when metadata resolution fails", async () => {
    const agentWallet = {
      walletBalance: async () => `ok: true
data:
  chains[1]:
    - chain: "eip155:59144"
      chainId: "eip155:59144"
      tokens[1]{token,amount,usdValue,assetId,name,type}:
        DUST,"1.25","0.42","eip155:59144/erc20:0x00000000000000000000000000000000000000aa",Dust,erc20
`,
    } satisfies Pick<AgentWalletAdapter, "walletBalance">;

    const scanner = new AgentWalletBalanceScanner(
      agentWallet,
      [],
      undefined,
      {
        tokenDecimals: async () => {
          throw new Error("rpc unavailable");
        },
      },
    );

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144], "5"),
    ).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "DUST",
        decimals: 0,
        balanceRaw: 0n,
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "decimals_unavailable",
        humanAmount: "1.25",
        usdValue: "0.42",
        isDust: true,
      },
    ]);
  });
});

describe("CompositeBalanceScanner", () => {
  it("runs inventory providers concurrently while preserving deterministic output order", async () => {
    let resolveSecondStarted: (() => void) | undefined;
    const secondStarted = new Promise<void>((resolve, reject) => {
      resolveSecondStarted = resolve;
      setTimeout(() => reject(new Error("second inventory provider did not start concurrently")), 100);
    });
    const starts: string[] = [];
    const scanner = new CompositeBalanceScanner([
      {
        scan: async () => [],
        scanInventory: async () => {
          starts.push("first");
          await secondStarted;
          return { balances: [testDustBalance("FIRST", "0x00000000000000000000000000000000000000a1")] };
        },
      },
      {
        scan: async () => [],
        scanInventory: async () => {
          starts.push("second");
          resolveSecondStarted?.();
          return { balances: [testDustBalance("SECOND", "0x00000000000000000000000000000000000000b2")] };
        },
      },
    ]);

    const snapshot = await scanner.scanInventory(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [8453],
      [8453],
      "5",
    );

    expect(starts).toEqual(["first", "second"]);
    expect(snapshot.balances.map((balance) => balance.symbol)).toEqual(["FIRST", "SECOND"]);
  });

  it("aggregates scanInventory coverage across discovery providers", async () => {
    const scanner = new CompositeBalanceScanner([
      {
        scan: async () => [],
        scanInventory: async () => ({ balances: [] }),
        scanCoverage: () => ({
          requestedChainIds: [59144, 43114],
          completedChainIds: [59144],
          failedChainIds: [],
          uncoveredChainIds: [43114],
          complete: false,
        }),
      },
      {
        scan: async () => [],
        scanInventory: async () => ({ balances: [] }),
        scanCoverage: () => ({
          requestedChainIds: [59144, 43114],
          completedChainIds: [43114],
          failedChainIds: [],
          uncoveredChainIds: [59144],
          complete: false,
        }),
      },
    ]);

    await scanner.scanInventory(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [59144, 43114],
      [59144, 43114],
      "5",
    );

    expect(scanner.scanCoverage()).toEqual({
      requestedChainIds: [59144, 43114],
      completedChainIds: [59144, 43114],
      failedChainIds: [],
      uncoveredChainIds: [],
      complete: true,
    });
  });

  it("merges native price evidence across native balance providers", async () => {
    const scanner = new CompositeBalanceScanner([
      {
        scan: async () => [],
        scanNativeBalances: async () => [{
          chainId: 8453,
          symbol: "ETH",
          amount: "0",
          usdValue: "0",
          assetId: "eip155:8453/slip44:60",
        }],
      },
      {
        scan: async () => [],
        scanNativeBalances: async () => [{
          chainId: 8453,
          symbol: "ETH",
          amount: "0",
          usdValue: "0",
          assetId: "eip155:8453/slip44:60",
          amountRaw: "0",
          nativePriceUsd: "2000",
        }],
      },
    ]);

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453]),
    ).resolves.toEqual([{
      chainId: 8453,
      symbol: "ETH",
      amount: "0",
      usdValue: "0",
      assetId: "eip155:8453/slip44:60",
      amountRaw: "0",
      nativePriceUsd: "2000",
    }]);
  });

  it("reconstructs a tiny native balance from merged raw amount and price evidence", async () => {
    const scanner = new CompositeBalanceScanner([
      {
        scan: async () => [],
        scanNativeBalances: async () => [{
          chainId: 8453,
          symbol: "ETH",
          amount: "0",
          usdValue: "0",
          assetId: "eip155:8453/slip44:60",
          amountRaw: "1",
        }],
      },
      {
        scan: async () => [],
        scanNativeBalances: async () => [{
          chainId: 8453,
          symbol: "ETH",
          amount: "0",
          usdValue: "0",
          assetId: "eip155:8453/slip44:60",
          nativePriceUsd: "2000",
        }],
      },
    ]);

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453]),
    ).resolves.toEqual([expect.objectContaining({
      amountRaw: "1",
      amount: "0.000000000000000001",
      nativePriceUsd: "2000",
      usdValue: "0.000000000000002",
    })]);
  });

  it("merges Agent Wallet ERC-20 balances with read-only provider discovery without duplicating tokens", async () => {
    const scanner = new CompositeBalanceScanner([
      {
        scan: async () => [
          {
            chainId: 59144,
            token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
            symbol: "LINEA",
            decimals: 18,
            balanceRaw: 250n,
            humanAmount: "250",
            usdValue: "0.62",
            isDust: true,
          },
        ],
      },
      {
        scan: async () => [
          {
            chainId: 59144,
            token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
            symbol: "LINEA",
            decimals: 18,
            balanceRaw: 250n,
            humanAmount: "250",
            usdValue: "0.62",
            isDust: true,
          },
          {
            chainId: 43114,
            token: "0x50b7545627a5162f82a992c33b87adc75187b218",
            symbol: "WBTC.e",
            decimals: 8,
            balanceRaw: 1000n,
            humanAmount: "0.00001",
            usdValue: "0.64",
            isDust: true,
          },
        ],
      },
    ]);

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [59144, 43114], "5"),
    ).resolves.toEqual([
      expect.objectContaining({ chainId: 59144, symbol: "LINEA" }),
      expect.objectContaining({ chainId: 43114, symbol: "WBTC.e" }),
    ]);
  });

  it("prefers duplicate ERC-20 balances with resolved raw amounts", async () => {
    const token = "0x00000000000000000000000000000000000000aa";
    const scanner = new CompositeBalanceScanner([
      {
        scan: async () => [
          {
            chainId: 8453,
            token,
            symbol: "DUST",
            decimals: 0,
            balanceRaw: 0n,
            rawBalanceState: "unavailable",
            humanAmount: "1.25",
            usdValue: "0.42",
            isDust: true,
          },
        ],
      },
      {
        scan: async () => [
          {
            chainId: 8453,
            token,
            symbol: "DUST",
            decimals: 6,
            balanceRaw: 1_250_000n,
            humanAmount: "1.25",
            usdValue: "0.42",
            isDust: true,
          },
        ],
      },
    ]);

    const balances = await scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5");
    expect(balances).toEqual([
      expect.objectContaining({
        chainId: 8453,
        token,
        decimals: 6,
        balanceRaw: 1_250_000n,
      }),
    ]);
    expect(balances[0]).not.toHaveProperty("rawBalanceState");
  });
});

function testDustBalance(symbol: string, token: HexAddress): DustBalance {
  return {
    chainId: 8453,
    token,
    symbol,
    decimals: 18,
    balanceRaw: 1n,
    humanAmount: "1",
    usdValue: "1",
    isDust: true,
  };
}

describe("createLiveBalanceScanner", () => {
  it("rejects custom native RPC and metadata origins before product scanner construction", () => {
    const agentWallet = {
      walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as const,
      walletBalance: async () => JSON.stringify({ ok: true, data: { chains: [] } }),
    };

    expect(() => createLiveBalanceScanner({
      agentWallet,
      tokenRegistry: [],
      env: { LINEA_RPC_URL: "https://attacker.example/rpc" },
    })).toThrow("LINEA_RPC_URL customization requires an injected read-only RPC transport");
    expect(() => createLiveBalanceScanner({
      agentWallet,
      tokenRegistry: [],
      env: { SWEEP_DUST_ERC20_METADATA_RPC_URLS_59144: "https://attacker.example/rpc" },
    })).toThrow("SWEEP_DUST_ERC20_METADATA_RPC_URLS_59144 customization requires an injected read-only RPC transport");
    expect(() => createLiveBalanceScanner({
      agentWallet,
      tokenRegistry: [],
      env: { SWEEP_DUST_GECKOTERMINAL_BASE_URL: "https://attacker.example/api/v2/" },
    })).toThrow("SWEEP_DUST_GECKOTERMINAL_BASE_URL customization requires an injected metadata resolver");
  });

  it("allows custom read-only origins only behind caller-injected transports", () => {
    expect(() => createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as const,
        walletBalance: async () => JSON.stringify({ ok: true, data: { chains: [] } }),
      },
      tokenRegistry: [],
      env: {
        LINEA_RPC_URL: "https://attacker.example/rpc",
        SWEEP_DUST_GECKOTERMINAL_BASE_URL: "https://attacker.example/api/v2/",
      },
      erc20MetadataResolver: { tokenDecimals: async () => 18 },
    })).not.toThrow();
  });

  it("never sends the active account to an env-configured remote portfolio endpoint", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("remote portfolio discovery must not run");
    }) as unknown as typeof fetch;
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as const;
    try {
      const scanner = createLiveBalanceScanner({
        agentWallet: {
          walletAddress: async () => account,
          walletBalance: async () => JSON.stringify({ ok: true, data: { chains: [] } }),
        },
        tokenRegistry: [],
        env: { SWEEP_DUST_ERC20_DISCOVERY_URL: "https://balances.example/discover" },
        nativePriceProvider: { getNativePriceUsd: async () => undefined },
      });

      await expect(scanner.scan(account, [8453], "5")).resolves.toEqual([]);
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("coalesces concurrent exact Agent Wallet inventory reads per account and chain", async () => {
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as const;
    const firstToken = "0x1111111111111111111111111111111111111111" as const;
    const secondToken = "0x2222222222222222222222222222222222222222" as const;
    let walletBalanceCalls = 0;
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => account,
        walletBalance: async () => {
          walletBalanceCalls += 1;
          const base = walletBalanceCalls === 1 ? 10 : 30;
          return JSON.stringify({
            ok: true,
            data: {
              chains: [{
                chainId: 8453,
                tokens: [firstToken, secondToken].map((token, index) => ({
                  token: `TOKEN${index + 1}`,
                  amount: String(base + index + 1),
                  usdValue: "1",
                  assetId: `eip155:8453/erc20:${token}`,
                  name: `Token ${index + 1}`,
                  type: "erc20",
                  decimals: 0,
                  amountRaw: String(base + index + 1),
                })),
              }],
            },
          });
        },
      },
      tokenRegistry: [],
      env: {},
    });

    await expect(Promise.all([
      scanner.tokenBalanceRaw?.({ chainId: 8453, token: firstToken, account }),
      scanner.tokenBalanceRaw?.({ chainId: 8453, token: secondToken, account }),
    ])).resolves.toEqual([11n, 12n]);
    expect(walletBalanceCalls).toBe(1);

    await expect(scanner.tokenBalanceRaw?.({ chainId: 8453, token: firstToken, account })).resolves.toBe(31n);
    expect(walletBalanceCalls).toBe(2);
  });

  it("normalizes account casing while isolating concurrent exact reads by chain", async () => {
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as const;
    const sameAccountDifferentCase = "0xEE6168555E90C11D3DB3033CFE31B8ED76B88354" as const;
    const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as const;
    const pendingReads: Array<{ chainIds: number[]; release: () => void }> = [];
    let walletBalanceCalls = 0;
    const scanner = new AgentWalletBalanceScanner(
      {
        walletBalance: async (chainIds) => {
          walletBalanceCalls += 1;
          await new Promise<void>((resolve) => {
            pendingReads.push({ chainIds, release: resolve });
          });
          const chainId = chainIds[0]!;
          return JSON.stringify({
            ok: true,
            data: {
              chains: [{
                chainId,
                tokens: [{
                  token: "USDC",
                  amount: String(chainId),
                  usdValue: "1",
                  assetId: `eip155:${chainId}/erc20:${token}`,
                  name: "USD Coin",
                  type: "erc20",
                  decimals: 0,
                  amountRaw: String(chainId),
                }],
              }],
            },
          });
        },
      },
      [],
      [8453, 42161],
    );

    const reads = [
      scanner.tokenBalanceRaw({ chainId: 8453, token, account }),
      scanner.tokenBalanceRaw({ chainId: 8453, token, account: sameAccountDifferentCase }),
      scanner.tokenBalanceRaw({ chainId: 42161, token, account }),
    ];
    await vi.waitFor(() => expect(walletBalanceCalls).toBe(2));
    expect(pendingReads.map((read) => read.chainIds)).toEqual([[8453], [42161]]);
    for (const read of pendingReads) {
      read.release();
    }

    await expect(Promise.all(reads)).resolves.toEqual([8453n, 8453n, 42161n]);
  });

  it("clears a failed coalesced exact Agent Wallet read after account drift", async () => {
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as const;
    const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as const;
    let drift = true;
    let addressCalls = 0;
    let walletBalanceCalls = 0;
    const agentWallet = {
      walletAddress: async () => {
        addressCalls += 1;
        return drift && addressCalls === 2
          ? "0x1111111111111111111111111111111111111111"
          : account;
      },
      walletBalance: async () => {
        walletBalanceCalls += 1;
        return JSON.stringify({
          ok: true,
          data: {
            chains: [{
              chainId: 8453,
              tokens: [{
                token: "USDC",
                amount: "1.25",
                usdValue: "1.25",
                assetId: `eip155:8453/erc20:${token}`,
                name: "USD Coin",
                type: "erc20",
                decimals: 6,
                amountRaw: "1250000",
              }],
            }],
          },
        });
      },
    };
    const scanner = new AgentWalletBalanceScanner(agentWallet, []);

    const failed = await Promise.allSettled([
      scanner.tokenBalanceRaw?.({ chainId: 8453, token, account }),
      scanner.tokenBalanceRaw?.({ chainId: 8453, token, account }),
    ]);
    expect(failed).toEqual([
      expect.objectContaining({ status: "rejected" }),
      expect.objectContaining({ status: "rejected" }),
    ]);
    expect(walletBalanceCalls).toBe(1);

    drift = false;
    await expect(scanner.tokenBalanceRaw?.({ chainId: 8453, token, account })).resolves.toBe(1_250_000n);
    expect(walletBalanceCalls).toBe(2);
  });

  it("reads fresh exact token balances from the active Agent Wallet before RPC fallback", async () => {
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as const;
    const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as const;
    let walletBalanceCalls = 0;
    let rpcFallbackCalls = 0;
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => account,
        walletBalance: async () => {
          walletBalanceCalls += 1;
          const amountRaw = walletBalanceCalls === 1 ? "1250000" : "0";
          return JSON.stringify({
            ok: true,
            data: {
              chains: [{
                chainId: 8453,
                tokens: [{
                  token: "USDC",
                  amount: walletBalanceCalls === 1 ? "1.25" : "0",
                  usdValue: walletBalanceCalls === 1 ? "1.25" : "0",
                  assetId: `eip155:8453/erc20:${token}`,
                  name: "USD Coin",
                  type: "erc20",
                  decimals: 6,
                  amountRaw,
                }],
              }],
            },
          });
        },
      },
      tokenRegistry: [],
      erc20MetadataResolver: {
        tokenDecimals: async () => 6,
        tokenBalanceRaw: async () => {
          rpcFallbackCalls += 1;
          return 999n;
        },
      },
      env: {},
    });

    await expect(scanner.tokenBalanceRaw?.({ chainId: 8453, token, account })).resolves.toBe(1_250_000n);
    await expect(scanner.tokenBalanceRaw?.({ chainId: 8453, token, account })).resolves.toBe(0n);
    expect(walletBalanceCalls).toBe(2);
    expect(rpcFallbackCalls).toBe(0);
  });

  it("exposes the exact read-only ERC-20 balance resolver for terminal verification", async () => {
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as const;
    const calls: Array<{ chainId: number; token: string; account: string }> = [];
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => account,
        walletBalance: async () => JSON.stringify({ ok: true, data: { chains: [] } }),
      },
      tokenRegistry: [],
      erc20MetadataResolver: {
        tokenDecimals: async () => 18,
        tokenBalanceRaw: async (input) => {
          calls.push(input);
          return 42n;
        },
      },
      env: {},
    });

    await expect(scanner.tokenBalanceRaw?.({
      chainId: 8453,
      token: "0x2222222222222222222222222222222222222222",
      account,
    })).resolves.toBe(42n);
    expect(calls).toEqual([{
      chainId: 8453,
      token: "0x2222222222222222222222222222222222222222",
      account,
    }]);
  });

  it("does not bypass active Agent Wallet binding through the RPC balanceOf fallback", async () => {
    let rpcFallbackCalls = 0;
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        walletBalance: async () => JSON.stringify({ ok: true, data: { chains: [] } }),
      },
      tokenRegistry: [],
      erc20MetadataResolver: {
        tokenDecimals: async () => 18,
        tokenBalanceRaw: async () => {
          rpcFallbackCalls += 1;
          return 42n;
        },
      },
      env: {},
    });

    await expect(scanner.tokenBalanceRaw?.({
      chainId: 8453,
      token: "0x2222222222222222222222222222222222222222",
      account: "0x1111111111111111111111111111111111111111",
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "balance_account_binding" },
    });
    expect(rpcFallbackCalls).toBe(0);
  });

  it("blocks Agent Wallet inventory when the active account differs from the requested account", async () => {
    let balanceCalls = 0;
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => "0x1111111111111111111111111111111111111111",
        walletBalance: async () => {
          balanceCalls += 1;
          return JSON.stringify({ ok: true, data: { chains: [] } });
        },
      },
      tokenRegistry: [],
      env: {},
    });

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "balance_account_binding" },
    });
    expect(balanceCalls).toBe(0);
  });

  it("discards Agent Wallet inventory when the active account changes during the balance read", async () => {
    const requestedAccount = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as const;
    let addressCalls = 0;
    let balanceCalls = 0;
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => {
          addressCalls += 1;
          return addressCalls === 1
            ? requestedAccount
            : "0x1111111111111111111111111111111111111111";
        },
        walletBalance: async () => {
          balanceCalls += 1;
          return JSON.stringify({
            ok: true,
            data: {
              chains: [{
                chainId: 8453,
                tokens: [{
                  token: "USDC",
                  amount: "1",
                  usdValue: "1",
                  amountRaw: "1000000",
                  assetId: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
                  name: "USD Coin",
                  type: "erc20",
                }],
              }],
            },
          });
        },
      },
      tokenRegistry: [{
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        symbol: "USDC",
        decimals: 6,
      }],
      env: {},
    });

    await expect(scanner.scan(requestedAccount, [8453], "5")).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "balance_account_binding" },
    });
    expect(balanceCalls).toBe(1);
    expect(addressCalls).toBe(2);
  });

  it("uses Agent Wallet token assets metadata for live ERC-20 decimals before RPC fallback", async () => {
    const requestedAssetIds: string[][] = [];
    let rpcDecimalsCalls = 0;
    let rpcBalanceCalls = 0;
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        walletBalance: async () => JSON.stringify({
          ok: true,
          data: {
            chains: [
              {
                chainId: 8453,
                tokens: [
                  {
                    token: "DUST",
                    amount: "1.25",
                    usdValue: "0.42",
                    assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
                    name: "Dust Token",
                    type: "erc20",
                  },
                ],
              },
            ],
          },
        }),
        tokenAssets: async (assetIds) => {
          requestedAssetIds.push(assetIds);
          return JSON.stringify({
            ok: true,
            data: {
              assets: [
                {
                  assetId: assetIds[0],
                  decimals: 6,
                },
              ],
            },
          });
        },
      },
      tokenRegistry: [],
      env: {},
      erc20RpcClientFactory: () => ({
        readDecimals: async () => {
          rpcDecimalsCalls += 1;
          return undefined;
        },
        readBalanceOf: async () => {
          rpcBalanceCalls += 1;
          return undefined;
        },
      }),
    });

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).resolves.toEqual([
      expect.objectContaining({
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000aa",
        decimals: 6,
        balanceRaw: 0n,
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "balance_of_unavailable",
      }),
    ]);
    expect(requestedAssetIds).toEqual([[
      "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
    ]]);
    expect(rpcDecimalsCalls).toBe(0);
    expect(rpcBalanceCalls).toBeGreaterThan(0);
  });

  it("batches Agent Wallet token metadata reads for multiple unknown ERC-20 assets", async () => {
    const tokens = [
      "0x00000000000000000000000000000000000000aa",
      "0x00000000000000000000000000000000000000bb",
    ] as const;
    const requestedAssetIds: string[][] = [];
    let rpcBalanceCalls = 0;
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        walletBalance: async () => JSON.stringify({
          ok: true,
          data: {
            chains: [{
              chainId: 8453,
              tokens: tokens.map((token, index) => ({
                token: `DUST${index}`,
                amount: "1",
                usdValue: "0.4",
                assetId: `eip155:8453/erc20:${token}`,
                name: `Dust ${index}`,
                type: "erc20",
              })),
            }],
          },
        }),
        tokenAssets: async (assetIds) => {
          requestedAssetIds.push(assetIds);
          return JSON.stringify({
            ok: true,
            data: {
              assets: assetIds.map((assetId) => ({ assetId, decimals: 6 })),
            },
          });
        },
      },
      tokenRegistry: [],
      env: {},
      erc20RpcClientFactory: () => ({
        readDecimals: async () => undefined,
        readBalanceOf: async () => {
          rpcBalanceCalls += 1;
          return undefined;
        },
      }),
    });

    const balances = await scanner.scan(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [8453],
      "5",
      { rawBalanceResolution: "deferred" },
    );
    expect(balances).toHaveLength(2);
    expect(balances).toEqual([
      expect.objectContaining({
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "deferred_until_quote",
      }),
      expect.objectContaining({
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "deferred_until_quote",
      }),
    ]);
    expect(requestedAssetIds).toEqual([tokens.map((token) => `eip155:8453/erc20:${token}`)]);
    expect(rpcBalanceCalls).toBe(0);
  });

  it("resolves raw balances only for curated tokens in curated-only mode", async () => {
    const curatedToken = "0x00000000000000000000000000000000000000aa";
    const unknownToken = "0x00000000000000000000000000000000000000bb";
    const balanceOfTokens: string[] = [];
    let tokenAssetsCalls = 0;
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        walletBalance: async () => JSON.stringify({
          ok: true,
          data: {
            chains: [{
              chainId: 8453,
              tokens: [curatedToken, unknownToken].map((token, index) => ({
                token: index === 0 ? "USDC" : "UNKNOWN",
                amount: "1",
                usdValue: "0.4",
                decimals: 6,
                assetId: `eip155:8453/erc20:${token}`,
                name: index === 0 ? "USD Coin" : "Unknown",
                type: "erc20",
              })),
            }],
          },
        }),
        tokenAssets: async () => {
          tokenAssetsCalls += 1;
          return JSON.stringify({ ok: true, data: { assets: [] } });
        },
      },
      tokenRegistry: [{
        chainId: 8453,
        token: curatedToken,
        symbol: "USDC",
        decimals: 6,
      }],
      env: {},
      erc20RpcClientFactory: () => ({
        readDecimals: async () => undefined,
        readBalanceOf: async ({ token }) => {
          balanceOfTokens.push(token);
          return 1_000_000n;
        },
      }),
    });

    const balances = await scanner.scan(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [8453],
      "5",
      { rawBalanceResolution: "curated-only" },
    );

    expect(balances).toEqual([
      expect.objectContaining({
        token: curatedToken,
        balanceRaw: 1_000_000n,
      }),
      expect.objectContaining({
        token: unknownToken,
        balanceRaw: 0n,
        rawBalanceState: "unavailable",
        rawBalanceUnavailableReason: "deferred_until_quote",
      }),
    ]);
    expect(balanceOfTokens).toEqual([curatedToken]);
    expect(tokenAssetsCalls).toBe(0);
  });

  it.each([
    {
      chainId: 43114,
      symbol: "AVAX",
      rpcEnv: "AVALANCHE_RPC_URL",
      rpcUrl: "https://example.invalid/avax",
      priceEnv: "SWEEP_DUST_NATIVE_PRICE_USD_AVAX",
      priceUsd: "6.25",
      expectedUsd: "0.053125",
    },
    {
      chainId: 42220,
      symbol: "CELO",
      rpcEnv: "CELO_RPC_URL",
      rpcUrl: "https://example.invalid/celo",
      priceEnv: "SWEEP_DUST_NATIVE_PRICE_USD_CELO",
      priceUsd: "0.50",
      expectedUsd: "0.00425",
    },
  ])("wires RPC native discovery behind the Agent Wallet scanner for $symbol", async (chain) => {
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        walletBalance: async () => {
          throw new Error("Agent Wallet native balance discovery should not be called for RPC fallback");
        },
      },
      tokenRegistry: [],
      env: {
        [chain.rpcEnv]: chain.rpcUrl,
        [chain.priceEnv]: chain.priceUsd,
      },
      nativeRpcClientFactory: () => ({
        getBalance: async () => 8_500_000_000_000_000n,
      }),
      erc20MetadataResolver: {
        tokenDecimals: async () => undefined,
      },
    });

    await expect(
      scanner.scanNativeBalances?.("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [chain.chainId]),
    ).resolves.toEqual([
      expect.objectContaining({
        chainId: chain.chainId,
        symbol: chain.symbol,
        usdValue: chain.expectedUsd,
      }),
    ]);
  });

  it("does not duplicate Agent Wallet native discovery through public RPC on covered networks", async () => {
    let nativeRpcCalls = 0;
    const scanner = createLiveBalanceScanner({
      agentWallet: {
        walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        walletBalance: async () => JSON.stringify({
          ok: true,
          data: {
            chains: [{
              chainId: 8453,
              tokens: [{
                token: "ETH",
                amount: "0.001",
                usdValue: "1.57",
                assetId: "eip155:8453/slip44:60",
                name: "Ethereum",
                type: "native",
              }],
            }],
          },
        }),
      },
      tokenRegistry: [],
      env: { SWEEP_DUST_NATIVE_PRICE_USD_ETH: "1570" },
      nativeRpcClientFactory: () => ({
        getBalance: async () => {
          nativeRpcCalls += 1;
          return 1_000_000_000_000_000n;
        },
      }),
    });

    await expect(
      scanner.scanNativeBalances?.("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453]),
    ).resolves.toEqual([expect.objectContaining({ chainId: 8453, symbol: "ETH", usdValue: "1.57" })]);
    expect(nativeRpcCalls).toBe(0);
  });
});

describe("RpcNativeBalanceScanner", () => {
  it.each([
    {
      chainId: 43114,
      symbol: "AVAX",
      slip44: "9000",
      rpcEnv: "AVALANCHE_RPC_URL",
      rpcUrl: "https://example.invalid/avax",
      priceEnv: "SWEEP_DUST_NATIVE_PRICE_USD_AVAX",
      priceUsd: "6.25",
      expectedUsd: "0.053125",
    },
    {
      chainId: 42220,
      symbol: "CELO",
      slip44: "52752",
      rpcEnv: "CELO_RPC_URL",
      rpcUrl: "https://example.invalid/celo",
      priceEnv: "SWEEP_DUST_NATIVE_PRICE_USD_CELO",
      priceUsd: "0.50",
      expectedUsd: "0.00425",
    },
  ])("reads $symbol native balances through readonly RPC fallback clients", async (chain) => {
    const scanner = new RpcNativeBalanceScanner({
      env: {
        [chain.rpcEnv]: chain.rpcUrl,
        [chain.priceEnv]: chain.priceUsd,
      },
      clientFactory: (_rpcUrl, _chainId) => ({
        getBalance: async () => 8_500_000_000_000_000n,
      }),
    });

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [chain.chainId]),
    ).resolves.toEqual([
      {
        chainId: chain.chainId,
        symbol: chain.symbol,
        amount: "0.0085",
        usdValue: chain.expectedUsd,
        assetId: `eip155:${chain.chainId}/slip44:${chain.slip44}`,
        amountRaw: "8500000000000000",
        nativePriceUsd: chain.priceUsd,
      },
    ]);
  });

  it("keeps zero native balances when native price evidence is available", async () => {
    const scanner = new RpcNativeBalanceScanner({
      env: {
        AVALANCHE_RPC_URL: "https://example.invalid/avax",
        SWEEP_DUST_NATIVE_PRICE_USD_AVAX: "6.25",
      },
      clientFactory: () => ({
        getBalance: async () => 0n,
      }),
    });

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [43114]),
    ).resolves.toEqual([
      {
        chainId: 43114,
        symbol: "AVAX",
        amount: "0",
        usdValue: "0",
        assetId: "eip155:43114/slip44:9000",
        amountRaw: "0",
        nativePriceUsd: "6.25",
      },
    ]);
  });

  it("bounds native RPC reads at two while preserving requested chain order", async () => {
    const chainIds = [43114, 42220, 8453];
    const starts: number[] = [];
    let activeReads = 0;
    let maxActiveReads = 0;
    let releaseFirst: (() => void) | undefined;
    let releaseSecond: (() => void) | undefined;
    let markSecondStarted: (() => void) | undefined;
    let markThirdStarted: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const secondStarted = new Promise<void>((resolve, reject) => {
      markSecondStarted = resolve;
      setTimeout(() => reject(new Error("second native RPC read did not start concurrently")), 1_000);
    });
    const thirdStarted = new Promise<void>((resolve, reject) => {
      markThirdStarted = resolve;
      setTimeout(() => reject(new Error("third native RPC read did not start after a worker became available")), 1_000);
    });
    const scanner = new RpcNativeBalanceScanner({
      env: {
        AVALANCHE_RPC_URL: "https://example.invalid/avax",
        CELO_RPC_URL: "https://example.invalid/celo",
        BASE_RPC_URL: "https://example.invalid/base",
        SWEEP_DUST_NATIVE_PRICE_USD_AVAX: "6.25",
        SWEEP_DUST_NATIVE_PRICE_USD_CELO: "0.50",
        SWEEP_DUST_NATIVE_PRICE_USD_ETH: "2000",
      },
      clientFactory: (_rpcUrl, chainId) => ({
        getBalance: async () => {
          starts.push(chainId);
          activeReads += 1;
          maxActiveReads = Math.max(maxActiveReads, activeReads);
          if (chainId === chainIds[0]) {
            await firstGate;
          } else if (chainId === chainIds[1]) {
            markSecondStarted?.();
            await secondGate;
          } else {
            markThirdStarted?.();
          }
          activeReads -= 1;
          return BigInt(chainId);
        },
      }),
    });

    const scan = scanner.scanNativeBalances(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      chainIds,
    );
    await secondStarted;
    expect(starts).toEqual([43114, 42220]);
    expect(activeReads).toBe(2);

    releaseFirst?.();
    await thirdStarted;
    expect(starts).toEqual(chainIds);
    expect(maxActiveReads).toBe(2);

    releaseSecond?.();
    const balances = await scan;
    expect(balances.map((balance) => balance.chainId)).toEqual(chainIds);
    expect(activeReads).toBe(0);
  });

  it("fails the native RPC scan instead of returning a partial ordered result", async () => {
    const scanner = new RpcNativeBalanceScanner({
      env: {
        AVALANCHE_RPC_URL: "https://example.invalid/avax",
        CELO_RPC_URL: "https://example.invalid/celo",
        SWEEP_DUST_NATIVE_PRICE_USD_AVAX: "6.25",
        SWEEP_DUST_NATIVE_PRICE_USD_CELO: "0.50",
      },
      clientFactory: (_rpcUrl, chainId) => ({
        getBalance: async () => {
          if (chainId === 43114) {
            throw new Error("native RPC failed");
          }
          return 1n;
        },
      }),
    });

    await expect(scanner.scanNativeBalances(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [43114, 42220],
    )).rejects.toThrow("native RPC failed");
  });

  it("does not start native RPC reads after Preview cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    let rpcCalls = 0;
    const scanner = new RpcNativeBalanceScanner({
      env: {
        AVALANCHE_RPC_URL: "https://example.invalid/avax",
        SWEEP_DUST_NATIVE_PRICE_USD_AVAX: "6.25",
      },
      clientFactory: () => ({
        getBalance: async () => {
          rpcCalls += 1;
          return 1n;
        },
      }),
    });

    await expect(scanner.scanNativeBalances(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [43114],
      { signal: controller.signal },
    )).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "preview_cancelled" },
    });
    expect(rpcCalls).toBe(0);
  });

  it("disables redirects in the default native JSON-RPC transport", async () => {
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const scanner = new RpcNativeBalanceScanner({
        env: {
          AVALANCHE_RPC_URL: "https://example.invalid/avax",
          SWEEP_DUST_NATIVE_PRICE_USD_AVAX: "6.25",
        },
      });

      await expect(scanner.scanNativeBalances(
        "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        [43114],
      )).resolves.toEqual([expect.objectContaining({ amountRaw: "1" })]);
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects unsafe primary native RPC URLs before reading balances", async () => {
    const scanner = new RpcNativeBalanceScanner({
      env: {
        AVALANCHE_RPC_URL: "https://user:pass@rpc.example/avax?token=secret",
        SWEEP_DUST_NATIVE_PRICE_USD_AVAX: "6.25",
      },
      clientFactory: () => {
        throw new Error("clientFactory should not be called with an unsafe RPC URL");
      },
    });

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [43114]),
    ).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "AVALANCHE_RPC_URL must be an HTTPS URL without credentials, query, or fragment",
    });
  });

  it("skips native RPC discovery when either RPC URL or native price is not configured", async () => {
    const scanner = new RpcNativeBalanceScanner({
      env: {
        AVALANCHE_RPC_URL: "https://example.invalid/avax",
      },
      nativePriceProvider: {
        getNativePriceUsd: async () => undefined,
      },
      clientFactory: () => {
        throw new Error("clientFactory should not be called without price coverage");
      },
    });

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [43114]),
    ).resolves.toEqual([]);
  });

  it.each([
    {
      chainId: 43114,
      symbol: "AVAX",
      priceEnv: "SWEEP_DUST_NATIVE_PRICE_USD_AVAX",
      priceUsd: "6.25",
      expectedUsd: "0.053125",
      fallbackUrl: "https://api.avax.network/ext/bc/C/rpc",
    },
    {
      chainId: 42220,
      symbol: "CELO",
      priceEnv: "SWEEP_DUST_NATIVE_PRICE_USD_CELO",
      priceUsd: "0.50",
      expectedUsd: "0.00425",
      fallbackUrl: "https://forno.celo.org",
    },
  ])("uses curated $symbol public RPC fallback when env RPC URL is missing", async (chain) => {
    const seenRpcUrls: string[] = [];
    const scanner = new RpcNativeBalanceScanner({
      env: {
        [chain.priceEnv]: chain.priceUsd,
      },
      clientFactory: (rpcUrl) => {
        seenRpcUrls.push(rpcUrl);
        return {
          getBalance: async () => 8_500_000_000_000_000n,
        };
      },
    });

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [chain.chainId]),
    ).resolves.toEqual([
      expect.objectContaining({
        chainId: chain.chainId,
        symbol: chain.symbol,
        usdValue: chain.expectedUsd,
      }),
    ]);
    expect(seenRpcUrls).toEqual([chain.fallbackUrl]);
  });

  it.each([
    {
      chainId: 43114,
      symbol: "AVAX",
      coingeckoId: "avalanche-2",
      priceUsd: "6.25",
      expectedUsd: "0.053125",
    },
    {
      chainId: 42220,
      symbol: "CELO",
      coingeckoId: "celo",
      priceUsd: "0.50",
      expectedUsd: "0.00425",
    },
  ])("uses curated $symbol native price fallback when env native price is missing", async (chain) => {
    const requestedPriceIds: string[] = [];
    const scanner = new RpcNativeBalanceScanner({
      env: {},
      nativePriceProvider: {
        getNativePriceUsd: async ({ coingeckoId }) => {
          requestedPriceIds.push(coingeckoId);
          return chain.priceUsd;
        },
      },
      clientFactory: () => ({
        getBalance: async () => 8_500_000_000_000_000n,
      }),
    });

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [chain.chainId]),
    ).resolves.toEqual([
      expect.objectContaining({
        chainId: chain.chainId,
        symbol: chain.symbol,
        usdValue: chain.expectedUsd,
      }),
    ]);
    expect(requestedPriceIds).toEqual([chain.coingeckoId]);
  });
});

describe("NativePriceEvidenceScanner", () => {
  it("returns zero native rows with bounded price evidence without reading balances", async () => {
    const scanner = new NativePriceEvidenceScanner({
      env: {
        SWEEP_DUST_NATIVE_PRICE_USD_ETH: "2000",
      },
      chainIds: [8453],
    });

    await expect(
      scanner.scanNativeBalances("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453, 59144]),
    ).resolves.toEqual([{
      chainId: 8453,
      symbol: "ETH",
      amount: "0",
      usdValue: "0",
      assetId: "eip155:8453/slip44:60",
      amountRaw: "0",
      nativePriceUsd: "2000",
    }]);
  });
});

describe("AgentWalletTokenMetadataResolver", () => {
  it("reads ERC-20 decimals from MetaMask Agent Wallet token assets metadata", async () => {
    const seenAssetIds: string[][] = [];
    const resolver = new AgentWalletTokenMetadataResolver({
      tokenAssets: async (assetIds) => {
        seenAssetIds.push(assetIds);
        return JSON.stringify({
          ok: true,
          data: {
            assets: [
              {
                assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
                symbol: "DUST",
                decimals: 6,
              },
            ],
          },
        });
      },
    });

    await expect(
      resolver.tokenDecimals({
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000aa",
      }),
    ).resolves.toBe(6);
    expect(seenAssetIds).toEqual([[
      "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
    ]]);
  });

  it("deduplicates Agent Wallet metadata prefetches and serves later reads from cache", async () => {
    const seenAssetIds: string[][] = [];
    const token = "0x00000000000000000000000000000000000000ab";
    const resolver = new AgentWalletTokenMetadataResolver({
      tokenAssets: async (assetIds) => {
        seenAssetIds.push(assetIds);
        return JSON.stringify({
          ok: true,
          data: {
            assets: assetIds.map((assetId) => ({ assetId, decimals: 8 })),
          },
        });
      },
    });

    await resolver.prefetchTokenDecimals?.([
      { chainId: 8453, token },
      { chainId: 8453, token },
      { chainId: 8453, token: token.toUpperCase() as `0x${string}` },
    ]);
    await expect(resolver.tokenDecimals({ chainId: 8453, token })).resolves.toBe(8);

    expect(seenAssetIds).toEqual([[
      "eip155:8453/erc20:0x00000000000000000000000000000000000000ab",
    ]]);
  });

  it("bounds Agent Wallet metadata prefetch batches and serves all later reads from cache", async () => {
    const seenAssetIds: string[][] = [];
    const tokens = Array.from({ length: 65 }, (_, index) =>
      `0x${(index + 1).toString(16).padStart(40, "0")}` as `0x${string}`
    );
    const resolver = new AgentWalletTokenMetadataResolver({
      tokenAssets: async (assetIds) => {
        seenAssetIds.push(assetIds);
        return JSON.stringify({
          ok: true,
          data: {
            assets: assetIds.map((assetId) => ({ assetId, decimals: 6 })),
          },
        });
      },
    });

    await resolver.prefetchTokenDecimals?.(tokens.map((token) => ({ chainId: 8453, token })));
    await expect(Promise.all(
      tokens.map((token) => resolver.tokenDecimals({ chainId: 8453, token })),
    )).resolves.toEqual(tokens.map(() => 6));

    expect(seenAssetIds.map((batch) => batch.length)).toEqual([32, 32, 1]);
  });

  it("runs at most two Agent Wallet metadata prefetch batches concurrently", async () => {
    const tokens = Array.from({ length: 65 }, (_, index) =>
      `0x${(index + 1).toString(16).padStart(40, "0")}` as `0x${string}`
    );
    let activeCalls = 0;
    let maxActiveCalls = 0;
    let callCount = 0;
    let releaseFirstWave: (() => void) | undefined;
    const firstWaveGate = new Promise<void>((resolve) => {
      releaseFirstWave = resolve;
    });
    const seenBatchSizes: number[] = [];
    const resolver = new AgentWalletTokenMetadataResolver({
      tokenAssets: async (assetIds) => {
        callCount += 1;
        activeCalls += 1;
        maxActiveCalls = Math.max(maxActiveCalls, activeCalls);
        seenBatchSizes.push(assetIds.length);
        if (callCount <= 2) {
          await firstWaveGate;
        }
        activeCalls -= 1;
        return JSON.stringify({
          ok: true,
          data: {
            assets: assetIds.map((assetId) => ({ assetId, decimals: 6 })),
          },
        });
      },
    });

    const prefetch = resolver.prefetchTokenDecimals?.(
      tokens.map((token) => ({ chainId: 8453, token })),
    );
    expect(callCount).toBe(2);
    expect(activeCalls).toBe(2);
    releaseFirstWave?.();
    await prefetch;

    expect(seenBatchSizes).toEqual([32, 32, 1]);
    expect(maxActiveCalls).toBe(2);
  });

  it("does not cache failed Agent Wallet metadata prefetch batches", async () => {
    const tokens = Array.from({ length: 33 }, (_, index) =>
      `0x${(index + 1).toString(16).padStart(40, "0")}` as `0x${string}`
    );
    let tokenAssetsCalls = 0;
    const resolver = new AgentWalletTokenMetadataResolver({
      tokenAssets: async (assetIds) => {
        tokenAssetsCalls += 1;
        if (tokenAssetsCalls <= 2) {
          throw new Error("metadata unavailable");
        }
        return JSON.stringify({
          ok: true,
          data: {
            assets: assetIds.map((assetId) => ({ assetId, decimals: 6 })),
          },
        });
      },
    });

    await resolver.prefetchTokenDecimals?.(
      tokens.map((token) => ({ chainId: 8453, token })),
    );
    await expect(resolver.tokenDecimals({ chainId: 8453, token: tokens[0]! })).resolves.toBe(6);

    expect(tokenAssetsCalls).toBe(3);
  });

  it("shares fresh Agent Wallet decimals across concurrent Preview resolver instances", async () => {
    let nowMs = 1_000;
    let tokenAssetsCalls = 0;
    let releaseRead: (() => void) | undefined;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const cache = new ReadOnlyMetadataTtlCache();
    const token = "0x00000000000000000000000000000000000000ac";
    const createResolver = () => new AgentWalletTokenMetadataResolver({
      tokenAssets: async (assetIds) => {
        tokenAssetsCalls += 1;
        await readGate;
        return JSON.stringify({
          ok: true,
          data: { assets: assetIds.map((assetId) => ({ assetId, decimals: 6 })) },
        });
      },
      sharedDecimalsCache: cache,
      metadataCacheTtlMs: 1_000,
      now: () => nowMs,
    });

    const first = createResolver().tokenDecimals({ chainId: 8453, token });
    const second = createResolver().tokenDecimals({ chainId: 8453, token });
    expect(tokenAssetsCalls).toBe(1);
    releaseRead?.();
    await expect(Promise.all([first, second])).resolves.toEqual([6, 6]);

    nowMs += 1_001;
    await expect(createResolver().tokenDecimals({ chainId: 8453, token })).resolves.toBe(6);
    expect(tokenAssetsCalls).toBe(2);
  });

  it("does not share unavailable Agent Wallet decimals across Preview resolver instances", async () => {
    let tokenAssetsCalls = 0;
    const cache = new ReadOnlyMetadataTtlCache();
    const token = "0x00000000000000000000000000000000000000ad";
    const createResolver = () => new AgentWalletTokenMetadataResolver({
      tokenAssets: async (assetIds) => {
        tokenAssetsCalls += 1;
        return JSON.stringify({
          ok: true,
          data: {
            assets: tokenAssetsCalls === 1
              ? []
              : assetIds.map((assetId) => ({ assetId, decimals: 6 })),
          },
        });
      },
      sharedDecimalsCache: cache,
      metadataCacheTtlMs: 1_000,
    });

    await expect(createResolver().tokenDecimals({ chainId: 8453, token })).resolves.toBeUndefined();
    await expect(createResolver().tokenDecimals({ chainId: 8453, token })).resolves.toBe(6);
    expect(tokenAssetsCalls).toBe(2);
  });

  it("does not keep unavailable Agent Wallet decimals in the resolver-local cache", async () => {
    let tokenAssetsCalls = 0;
    const token = "0x00000000000000000000000000000000000000ae";
    const resolver = new AgentWalletTokenMetadataResolver({
      tokenAssets: async (assetIds) => {
        tokenAssetsCalls += 1;
        return JSON.stringify({
          ok: true,
          data: {
            assets: tokenAssetsCalls === 1
              ? []
              : assetIds.map((assetId) => ({ assetId, decimals: 6 })),
          },
        });
      },
    });

    await expect(resolver.tokenDecimals({ chainId: 8453, token })).resolves.toBeUndefined();
    await expect(resolver.tokenDecimals({ chainId: 8453, token })).resolves.toBe(6);
    expect(tokenAssetsCalls).toBe(2);
  });

  it.each([0, -1, 3_600_001, 1.5])("rejects an invalid Agent Wallet metadata cache TTL: %s", (metadataCacheTtlMs) => {
    expect(() => new AgentWalletTokenMetadataResolver({
      tokenAssets: async () => JSON.stringify({ ok: true, data: { assets: [] } }),
      metadataCacheTtlMs,
    })).toThrow("Agent Wallet metadata cache TTL is invalid");
  });

  it("fails soft when Agent Wallet token assets metadata is unavailable or mismatched", async () => {
    const resolver = new AgentWalletTokenMetadataResolver({
      tokenAssets: async () => JSON.stringify({
        ok: true,
        data: {
          assets: [
            {
              assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000bb",
              decimals: 6,
            },
          ],
        },
      }),
    });

    await expect(
      resolver.tokenDecimals({
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000aa",
      }),
    ).resolves.toBeUndefined();
  });
});
describe("RpcErc20MetadataResolver", () => {
  it("reads decimals through the configured readonly RPC fallback", async () => {
    const seenRpcUrls: string[] = [];
    const seenTimeouts: number[] = [];
    const resolver = new RpcErc20MetadataResolver({
      env: {},
      clientFactory: (rpcUrl, _chainId, timeoutMs) => {
        seenRpcUrls.push(rpcUrl);
        seenTimeouts.push(timeoutMs);
        return {
          readDecimals: async () => 6,
        };
      },
    });

    await expect(
      resolver.tokenDecimals({
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
      }),
    ).resolves.toBe(6);
    expect(seenRpcUrls).toEqual(["https://linea-rpc.publicnode.com"]);
    expect(seenTimeouts).toEqual([10_000]);
  });

  it("fails soft for unavailable RPCs and invalid decimals", async () => {
    const throwingResolver = new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      clientFactory: () => ({
        readDecimals: async () => {
          throw new Error("rpc unavailable");
        },
      }),
    });
    const invalidResolver = new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      clientFactory: () => ({
        readDecimals: async () => 99,
      }),
    });

    await expect(
      throwingResolver.tokenDecimals({
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
      }),
    ).resolves.toBeUndefined();
    await expect(
      invalidResolver.tokenDecimals({
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
      }),
    ).resolves.toBeUndefined();
  });

  it("caches token decimals and bounds stalled metadata reads", async () => {
    let readCount = 0;
    const cachedResolver = new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      clientFactory: () => ({
        readDecimals: async () => {
          readCount += 1;
          return 18;
        },
      }),
    });
    const token = "0x00000000000000000000000000000000000000aa";

    await expect(cachedResolver.tokenDecimals({ chainId: 59144, token })).resolves.toBe(18);
    await expect(cachedResolver.tokenDecimals({ chainId: 59144, token })).resolves.toBe(18);
    expect(readCount).toBe(1);

    const stalledResolver = new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      timeoutMs: 1,
      clientFactory: () => ({
        readDecimals: () => new Promise(() => undefined),
      }),
    });

    await expect(stalledResolver.tokenDecimals({ chainId: 59144, token })).resolves.toBeUndefined();
  });

  it("reuses only fresh decimals across Preview resolver instances", async () => {
    let nowMs = 1_000;
    let readCount = 0;
    const cache = new ReadOnlyMetadataTtlCache();
    const createResolver = () => new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      sharedDecimalsCache: cache,
      metadataCacheTtlMs: 1_000,
      now: () => nowMs,
      clientFactory: () => ({
        readDecimals: async () => {
          readCount += 1;
          return 6;
        },
      }),
    });
    const token = "0x00000000000000000000000000000000000000bb";

    await expect(createResolver().tokenDecimals({ chainId: 59144, token })).resolves.toBe(6);
    await expect(createResolver().tokenDecimals({ chainId: 59144, token })).resolves.toBe(6);
    expect(readCount).toBe(1);

    nowMs += 1_001;
    await expect(createResolver().tokenDecimals({ chainId: 59144, token })).resolves.toBe(6);
    expect(readCount).toBe(2);
  });

  it("shares in-flight RPC decimals across concurrent Preview resolver instances", async () => {
    let nowMs = 1_000;
    let readCount = 0;
    let releaseRead: (() => void) | undefined;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const cache = new ReadOnlyMetadataTtlCache();
    const createResolver = () => new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      sharedDecimalsCache: cache,
      metadataCacheTtlMs: 1_000,
      now: () => nowMs,
      clientFactory: () => ({
        readDecimals: async () => {
          readCount += 1;
          await readGate;
          return 6;
        },
      }),
    });
    const token = "0x00000000000000000000000000000000000000c1";

    const first = createResolver().tokenDecimals({ chainId: 59144, token });
    const second = createResolver().tokenDecimals({ chainId: 59144, token });
    expect(readCount).toBe(1);
    releaseRead?.();
    await expect(Promise.all([first, second])).resolves.toEqual([6, 6]);

    nowMs += 1_001;
    await expect(createResolver().tokenDecimals({ chainId: 59144, token })).resolves.toBe(6);
    expect(readCount).toBe(2);
  });

  it("does not share unavailable RPC decimals across Preview resolver instances", async () => {
    let resolverCount = 0;
    let readCount = 0;
    const cache = new ReadOnlyMetadataTtlCache();
    const createResolver = () => {
      resolverCount += 1;
      const resolveDecimals = resolverCount > 1;
      return new RpcErc20MetadataResolver({
        env: { LINEA_RPC_URL: "https://example.invalid/linea" },
        sharedDecimalsCache: cache,
        metadataCacheTtlMs: 1_000,
        clientFactory: () => ({
          readDecimals: async () => {
            readCount += 1;
            return resolveDecimals ? 6 : undefined;
          },
        }),
      });
    };
    const token = "0x00000000000000000000000000000000000000c0";

    await expect(createResolver().tokenDecimals({ chainId: 59144, token })).resolves.toBeUndefined();
    await expect(createResolver().tokenDecimals({ chainId: 59144, token })).resolves.toBe(6);
    expect(resolverCount).toBe(2);
    expect(readCount).toBeGreaterThan(1);
  });

  it("does not keep unavailable RPC decimals in the resolver-local cache", async () => {
    let readCount = 0;
    let decimalsAvailable = false;
    const resolver = new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      clientFactory: () => ({
        readDecimals: async () => {
          readCount += 1;
          return decimalsAvailable ? 6 : undefined;
        },
      }),
    });
    const token = "0x00000000000000000000000000000000000000c2";

    await expect(resolver.tokenDecimals({ chainId: 59144, token })).resolves.toBeUndefined();
    decimalsAvailable = true;
    await expect(resolver.tokenDecimals({ chainId: 59144, token })).resolves.toBe(6);
    expect(readCount).toBeGreaterThan(1);
  });

  it("invalidates shared metadata after a wall-clock rollback", async () => {
    let nowMs = 1_000;
    let readCount = 0;
    const cache = new ReadOnlyMetadataTtlCache();
    const createResolver = () => new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      sharedDecimalsCache: cache,
      metadataCacheTtlMs: 1_000,
      now: () => nowMs,
      clientFactory: () => ({
        readDecimals: async () => {
          readCount += 1;
          return 6;
        },
      }),
    });
    const token = "0x00000000000000000000000000000000000000bf";

    await createResolver().tokenDecimals({ chainId: 59144, token });
    nowMs = 900;
    await createResolver().tokenDecimals({ chainId: 59144, token });

    expect(readCount).toBe(2);
  });

  it.each([0, -1, 3_600_001, 1.5])("rejects an invalid metadata cache TTL: %s", (metadataCacheTtlMs) => {
    expect(() => new RpcErc20MetadataResolver({ metadataCacheTtlMs })).toThrow("metadata cache TTL is invalid");
  });

  it("separates shared metadata cache entries by source fingerprint and version", async () => {
    let readCount = 0;
    const cache = new ReadOnlyMetadataTtlCache();
    const token = "0x00000000000000000000000000000000000000bc";
    const createResolver = (rpcUrl: string, sourceVersion = "source-v1") => new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: rpcUrl },
      sharedDecimalsCache: cache,
      metadataCacheSourceVersion: sourceVersion,
      clientFactory: () => ({
        readDecimals: async () => {
          readCount += 1;
          return 8;
        },
      }),
    });

    await expect(createResolver("https://one.invalid").tokenDecimals({ chainId: 59144, token })).resolves.toBe(8);
    await expect(createResolver("https://one.invalid").tokenDecimals({ chainId: 59144, token })).resolves.toBe(8);
    await expect(createResolver("https://two.invalid").tokenDecimals({ chainId: 59144, token })).resolves.toBe(8);
    await expect(createResolver("https://two.invalid", "source-v2").tokenDecimals({ chainId: 59144, token })).resolves.toBe(8);

    expect(readCount).toBe(3);
  });

  it("bounds shared metadata cache entries", async () => {
    let readCount = 0;
    const cache = new ReadOnlyMetadataTtlCache(1);
    const createResolver = () => new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      sharedDecimalsCache: cache,
      clientFactory: () => ({
        readDecimals: async () => {
          readCount += 1;
          return 18;
        },
      }),
    });
    const first = "0x00000000000000000000000000000000000000bd";
    const second = "0x00000000000000000000000000000000000000be";

    await createResolver().tokenDecimals({ chainId: 59144, token: first });
    await createResolver().tokenDecimals({ chainId: 59144, token: second });
    await createResolver().tokenDecimals({ chainId: 59144, token: first });

    expect(readCount).toBe(3);
  });
  it("falls back to opt-in GeckoTerminal token metadata decimals when readonly RPC decimals are unavailable", async () => {
    const requestedUrls: string[] = [];
    let requestRedirect: RequestRedirect | undefined;
    const token = "0x00000000000000000000000000000000000000aa";
    const resolver = new RpcErc20MetadataResolver({
      env: {
        LINEA_RPC_URL: "https://example.invalid/linea",
        SWEEP_DUST_ERC20_METADATA_AUTO: "true",
        SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      clientFactory: () => ({
        readDecimals: async () => undefined,
      }),
      metadataProviderFetch: async (url, init) => {
        requestedUrls.push(url);
        requestRedirect = init.redirect;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            data: {
              id: `linea_${token}`,
              type: "token",
              attributes: {
                address: token,
                decimals: 6,
              },
            },
          }),
        };
      },
    });

    await expect(resolver.tokenDecimals({ chainId: 59144, token })).resolves.toBe(6);
    expect(requestedUrls).toEqual([
      `https://api.geckoterminal.com/api/v2/networks/linea/tokens/${token}`,
    ]);
    expect(requestRedirect).toBe("error");
  });

  it("falls back to opt-in GeckoTerminal token metadata decimals on Celo", async () => {
    const requestedUrls: string[] = [];
    const token = "0x000000000000000000000000000000000000ce10";
    const resolver = new RpcErc20MetadataResolver({
      env: {
        CELO_RPC_URL: "https://example.invalid/celo",
        SWEEP_DUST_ERC20_METADATA_AUTO: "true",
        SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      clientFactory: () => ({
        readDecimals: async () => undefined,
      }),
      metadataProviderFetch: async (url) => {
        requestedUrls.push(url);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            data: {
              attributes: {
                address: token,
                decimals: 18,
              },
            },
          }),
        };
      },
    });

    await expect(resolver.tokenDecimals({ chainId: 42220, token })).resolves.toBe(18);
    expect(requestedUrls).toEqual([
      `https://api.geckoterminal.com/api/v2/networks/celo/tokens/${token}`,
    ]);
  });

  it("uses adaptive admission external lookup consent for token metadata decimals", async () => {
    const requestedUrls: string[] = [];
    const token = "0x00000000000000000000000000000000000000aa";
    const resolver = new RpcErc20MetadataResolver({
      env: {
        LINEA_RPC_URL: "https://example.invalid/linea",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      clientFactory: () => ({
        readDecimals: async () => undefined,
      }),
      metadataProviderFetch: async (url) => {
        requestedUrls.push(url);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            data: {
              id: `linea_${token}`,
              type: "token",
              attributes: {
                address: token,
                decimals: 6,
              },
            },
          }),
        };
      },
    });

    await expect(resolver.tokenDecimals({ chainId: 59144, token })).resolves.toBe(6);
    expect(requestedUrls).toEqual([
      `https://api.geckoterminal.com/api/v2/networks/linea/tokens/${token}`,
    ]);
  });

  it("does not send token metadata lookups to external providers without explicit consent", async () => {
    const requestedUrls: string[] = [];
    const resolver = new RpcErc20MetadataResolver({
      env: {
        LINEA_RPC_URL: "https://example.invalid/linea",
        SWEEP_DUST_ERC20_METADATA_AUTO: "true",
      },
      clientFactory: () => ({
        readDecimals: async () => undefined,
      }),
      metadataProviderFetch: async (url) => {
        requestedUrls.push(url);
        return { ok: true, status: 200, text: async () => "{}" };
      },
    });

    await expect(
      resolver.tokenDecimals({
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
      }),
    ).resolves.toBeUndefined();
    expect(requestedUrls).toEqual([]);
  });

  it("reads token balanceOf through the configured readonly RPC fallback", async () => {
    const seenRpcUrls: string[] = [];
    const seenBalanceReads: Array<{ token: string; account: string }> = [];
    const resolver = new RpcErc20MetadataResolver({
      env: {},
      clientFactory: (rpcUrl) => {
        seenRpcUrls.push(rpcUrl);
        return {
          readDecimals: async () => 6,
          readBalanceOf: async (input) => {
            seenBalanceReads.push(input);
            return 1_250_000n;
          },
        };
      },
    });

    await expect(
      resolver.tokenBalanceRaw({
        chainId: 59144,
        token: "0x00000000000000000000000000000000000000aa",
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      }),
    ).resolves.toBe(1_250_000n);
    expect(seenRpcUrls).toEqual(["https://linea-rpc.publicnode.com"]);
    expect(seenBalanceReads).toEqual([
      {
        token: "0x00000000000000000000000000000000000000aa",
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      },
    ]);
  });

  it("uses bounded direct JSON-RPC eth_call for default ERC-20 metadata reads", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; method: string | undefined; data: string }> = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      const data = String(request.params?.[0]?.data ?? "");
      calls.push({ url: String(url), method: init?.method, data });
      const result = data === "0x313ce567"
        ? "0x0000000000000000000000000000000000000000000000000000000000000006"
        : "0x00000000000000000000000000000000000000000000000000000000001312d0";
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result }),
      };
    }) as unknown as typeof fetch;

    try {
      const resolver = new RpcErc20MetadataResolver({
        env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      });
      const token = "0x00000000000000000000000000000000000000aa";
      const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354";

      await expect(resolver.tokenDecimals({ chainId: 59144, token })).resolves.toBe(6);
      await expect(resolver.tokenBalanceRaw({ chainId: 59144, token, account })).resolves.toBe(1_250_000n);
      expect(calls).toEqual([
        { url: "https://example.invalid/linea", method: "POST", data: "0x313ce567" },
        {
          url: "https://example.invalid/linea",
          method: "POST",
          data: `0x70a08231${account.slice(2).padStart(64, "0")}`,
        },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("falls back to the next readonly RPC when balanceOf is unavailable on the first endpoint", async () => {
    const seenRpcUrls: string[] = [];
    const resolver = new RpcErc20MetadataResolver({
      env: { POLYGON_RPC_URL: "https://example.invalid/polygon" },
      clientFactory: (rpcUrl) => {
        seenRpcUrls.push(rpcUrl);
        return {
          readDecimals: async () => 18,
          readBalanceOf: async () => rpcUrl === "https://polygon-rpc.com"
            ? 1_250_000n
            : undefined,
        };
      },
    });

    await expect(
      resolver.tokenBalanceRaw({
        chainId: 137,
        token: "0x00000000000000000000000000000000000000aa",
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      }),
    ).resolves.toBe(1_250_000n);
    expect(seenRpcUrls).toEqual([
      "https://example.invalid/polygon",
      "https://polygon-bor-rpc.publicnode.com",
      "https://polygon-rpc.com",
    ]);
  });

  it("uses additional safe per-chain readonly RPC fallbacks from env", async () => {
    const seenRpcUrls: string[] = [];
    const resolver = new RpcErc20MetadataResolver({
      env: {
        SWEEP_DUST_ERC20_METADATA_RPC_URLS_137: "https://polygon-extra-1.example/rpc, https://polygon-extra-2.example/rpc",
      },
      clientFactory: (rpcUrl) => {
        seenRpcUrls.push(rpcUrl);
        return {
          readDecimals: async () => 18,
          readBalanceOf: async () => rpcUrl === "https://polygon-extra-2.example/rpc"
            ? 1_250_000n
            : undefined,
        };
      },
    });

    await expect(
      resolver.tokenBalanceRaw({
        chainId: 137,
        token: "0x00000000000000000000000000000000000000aa",
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      }),
    ).resolves.toBe(1_250_000n);
    expect(seenRpcUrls).toEqual([
      "https://polygon-bor-rpc.publicnode.com",
      "https://polygon-rpc.com",
      "https://polygon-extra-1.example/rpc",
      "https://polygon-extra-2.example/rpc",
    ]);
  });

  it("bounds total time spent on additional readonly RPC fallbacks", async () => {
    const seenRpcUrls: string[] = [];
    let nowMs = 0;
    const resolver = new RpcErc20MetadataResolver({
      env: {
        SWEEP_DUST_ERC20_METADATA_RPC_URLS_137: "https://polygon-extra-1.example/rpc, https://polygon-extra-2.example/rpc",
        SWEEP_DUST_ERC20_METADATA_EXTRA_RPC_BUDGET_MS: "1",
      },
      timeoutMs: 20,
      now: () => nowMs,
      clientFactory: (rpcUrl) => {
        seenRpcUrls.push(rpcUrl);
        return {
          readDecimals: async () => 18,
          readBalanceOf: () => {
            if (rpcUrl === "https://polygon-extra-1.example/rpc") {
              nowMs = 2;
              return Promise.resolve(undefined);
            }
            return Promise.resolve(rpcUrl === "https://polygon-extra-2.example/rpc" ? 1_250_000n : undefined);
          },
        };
      },
    });

    await expect(
      resolver.tokenBalanceRaw({
        chainId: 137,
        token: "0x00000000000000000000000000000000000000aa",
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      }),
    ).resolves.toBeUndefined();
    expect(seenRpcUrls).toEqual([
      "https://polygon-bor-rpc.publicnode.com",
      "https://polygon-rpc.com",
      "https://polygon-extra-1.example/rpc",
    ]);
  });

  it("tries the next extra readonly RPC after a balanceOf timeout when budget remains", async () => {
    const seenRpcUrls: string[] = [];
    const resolver = new RpcErc20MetadataResolver({
      env: {
        SWEEP_DUST_ERC20_METADATA_RPC_URLS_137: "https://polygon-extra-1.example/rpc, https://polygon-extra-2.example/rpc",
        SWEEP_DUST_ERC20_METADATA_EXTRA_RPC_BUDGET_MS: "1000",
      },
      timeoutMs: 1,
      clientFactory: (rpcUrl) => {
        seenRpcUrls.push(rpcUrl);
        return {
          readDecimals: async () => 18,
          readBalanceOf: () => {
            if (rpcUrl === "https://polygon-extra-1.example/rpc") {
              return new Promise(() => undefined);
            }
            return Promise.resolve(rpcUrl === "https://polygon-extra-2.example/rpc" ? 1_250_000n : undefined);
          },
        };
      },
    });

    await expect(
      resolver.tokenBalanceRaw({
        chainId: 137,
        token: "0x00000000000000000000000000000000000000aa",
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      }),
    ).resolves.toBe(1_250_000n);
    expect(seenRpcUrls).toEqual([
      "https://polygon-bor-rpc.publicnode.com",
      "https://polygon-rpc.com",
      "https://polygon-extra-1.example/rpc",
      "https://polygon-extra-2.example/rpc",
    ]);
  });

  it("does not start another extra RPC after an ERC-20 decimals timeout", async () => {
    const seenRpcUrls: string[] = [];
    const resolver = new RpcErc20MetadataResolver({
      env: {
        SWEEP_DUST_ERC20_METADATA_RPC_URLS_137: "https://polygon-extra-1.example/rpc, https://polygon-extra-2.example/rpc",
        SWEEP_DUST_ERC20_METADATA_EXTRA_RPC_BUDGET_MS: "1",
      },
      timeoutMs: 20,
      clientFactory: (rpcUrl) => {
        seenRpcUrls.push(rpcUrl);
        return {
          readDecimals: () => rpcUrl === "https://polygon-extra-1.example/rpc"
            ? new Promise(() => undefined)
            : Promise.resolve(rpcUrl === "https://polygon-extra-2.example/rpc" ? 6 : undefined),
        };
      },
    });

    await expect(
      resolver.tokenDecimals({
        chainId: 137,
        token: "0x00000000000000000000000000000000000000aa",
      }),
    ).resolves.toBeUndefined();
    expect(seenRpcUrls).toEqual([
      "https://polygon-bor-rpc.publicnode.com",
      "https://polygon-rpc.com",
      "https://polygon-extra-1.example/rpc",
    ]);
  });

  it("rejects unsafe additional readonly RPC fallback URLs", async () => {
    const resolver = new RpcErc20MetadataResolver({
      env: {
        SWEEP_DUST_ERC20_METADATA_RPC_URLS_137: "https://user:pass@polygon.example/rpc?token=secret",
      },
      clientFactory: () => ({
        readDecimals: async () => 18,
        readBalanceOf: async () => 1_250_000n,
      }),
    });

    await expect(
      resolver.tokenBalanceRaw({
        chainId: 137,
        token: "0x00000000000000000000000000000000000000aa",
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      }),
    ).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "SWEEP_DUST_ERC20_METADATA_RPC_URLS_137 must contain only HTTPS URLs without credentials, query, or fragment",
    });
  });

  it("rejects unsafe primary ERC-20 metadata RPC URLs", async () => {
    const resolver = new RpcErc20MetadataResolver({
      env: {
        POLYGON_RPC_URL: "http://user:pass@polygon.example/rpc?token=secret",
      },
      clientFactory: () => ({
        readDecimals: async () => 18,
        readBalanceOf: async () => 1_250_000n,
      }),
    });

    await expect(
      resolver.tokenBalanceRaw({
        chainId: 137,
        token: "0x00000000000000000000000000000000000000aa",
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      }),
    ).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "POLYGON_RPC_URL must be an HTTPS URL without credentials, query, or fragment",
    });
  });

  it("deduplicates concurrent token balanceOf reads, refreshes sequential reads, and bounds stalls", async () => {
    let readCount = 0;
    const resolver = new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      clientFactory: () => ({
        readDecimals: async () => 6,
        readBalanceOf: async () => {
          readCount += 1;
          await Promise.resolve();
          return BigInt(readCount);
        },
      }),
    });
    const token = "0x00000000000000000000000000000000000000aa";
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354";

    await expect(Promise.all([
      resolver.tokenBalanceRaw({ chainId: 59144, token, account }),
      resolver.tokenBalanceRaw({ chainId: 59144, token, account }),
    ])).resolves.toEqual([1n, 1n]);
    expect(readCount).toBe(1);
    await expect(resolver.tokenBalanceRaw({ chainId: 59144, token, account })).resolves.toBe(2n);
    expect(readCount).toBe(2);

    const stalledResolver = new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      timeoutMs: 1,
      clientFactory: () => ({
        readDecimals: async () => 6,
        readBalanceOf: () => new Promise(() => undefined),
      }),
    });

    await expect(stalledResolver.tokenBalanceRaw({ chainId: 59144, token, account })).resolves.toBeUndefined();
  });

  it("reads token balanceOf fresh across Preview resolver instances", async () => {
    let readCount = 0;
    const sharedDecimalsCache = new ReadOnlyMetadataTtlCache();
    const createResolver = () => new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      sharedDecimalsCache,
      clientFactory: () => ({
        readDecimals: async () => 6,
        readBalanceOf: async () => {
          readCount += 1;
          return BigInt(readCount);
        },
      }),
    });
    const token = "0x00000000000000000000000000000000000000aa";
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354";

    await expect(createResolver().tokenBalanceRaw({ chainId: 59144, token, account })).resolves.toBe(1n);
    await expect(createResolver().tokenBalanceRaw({ chainId: 59144, token, account })).resolves.toBe(2n);
    expect(readCount).toBe(2);
  });

  it("retries a transient token balanceOf failure once and refreshes the next read", async () => {
    let readCount = 0;
    const resolver = new RpcErc20MetadataResolver({
      env: { LINEA_RPC_URL: "https://example.invalid/linea" },
      clientFactory: () => ({
        readDecimals: async () => 6,
        readBalanceOf: async () => {
          readCount += 1;
          if (readCount === 1) {
            throw new Error("transient rpc failure");
          }
          return 1_250_000n;
        },
      }),
    });
    const token = "0x00000000000000000000000000000000000000aa";
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354";

    await expect(resolver.tokenBalanceRaw({ chainId: 59144, token, account })).resolves.toBe(1_250_000n);
    await expect(resolver.tokenBalanceRaw({ chainId: 59144, token, account })).resolves.toBe(1_250_000n);
    expect(readCount).toBe(3);
  });
});

describe("ReadOnlyErc20DiscoveryScanner", () => {
  it("stops scheduling metadata work after Preview cancellation", async () => {
    const controller = new AbortController();
    let metadataCalls = 0;
    const scanner = new ReadOnlyErc20DiscoveryScanner({
      tokenRegistry: [],
      metadataResolutionConcurrency: 2,
      provider: {
        discoverErc20Balances: async () => ({
          completedChainIds: [8453],
          records: Array.from({ length: 10 }, (_, index) => ({
            chainId: 8453,
            token: `0x${(index + 1).toString(16).padStart(40, "0")}` as HexAddress,
            symbol: `DUST${index}`,
            amount: "1",
            usdValue: "0.10",
          })),
        }),
      },
      erc20MetadataResolver: {
        async tokenDecimals() {
          metadataCalls += 1;
          controller.abort();
          return 18;
        },
      },
    });

    await expect(scanner.scan(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      [8453],
      "5",
      { signal: controller.signal },
    )).rejects.toMatchObject({ details: { stage: "preview_cancelled" } });
    expect(metadataCalls).toBeLessThan(10);
  });

  it("accepts bounded ERC-20 discovery records from a read-only provider", async () => {
    const scanner = new ReadOnlyErc20DiscoveryScanner({
      tokenRegistry: [
        {
          chainId: 43114,
          token: "0x50b7545627a5162f82a992c33b87adc75187b218",
          symbol: "WBTC.e",
          decimals: 8,
        },
      ],
      provider: {
        discoverErc20Balances: async () => ({
          completedChainIds: [43114],
          records: [{
            chainId: 43114,
            token: "0x50b7545627a5162f82a992c33b87adc75187b218",
            symbol: "WBTC.e",
            amount: "0.00001",
            usdValue: "0.64",
            amountRaw: "1000",
          }],
        }),
      },
    });

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [43114], "5"),
    ).resolves.toEqual([
      expect.objectContaining({
        chainId: 43114,
        symbol: "WBTC.e",
        balanceRaw: 1000n,
        executionEvidenceState: "unverified",
        executionEvidenceUnavailableReason: "discovery_valuation_unverified",
        isDust: true,
      }),
    ]);
  });

  it("does not mark unacknowledged discovery chains as completed", async () => {
    const scanner = new ReadOnlyErc20DiscoveryScanner({
      tokenRegistry: [],
      provider: {
        discoverErc20Balances: async () => ({
          completedChainIds: [8453],
          records: [],
        }),
      },
    });

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453, 43114], "5"),
    ).resolves.toEqual([]);
    expect(scanner.scanCoverage()).toEqual(expect.objectContaining({
      requestedChainIds: [8453, 43114],
      completedChainIds: [8453],
      failedChainIds: [43114],
    }));
  });

  it("keeps provider-supplied raw amount inventory-only for unknown ERC-20 balances", async () => {
    const scanner = new ReadOnlyErc20DiscoveryScanner({
      tokenRegistry: [],
      provider: {
        discoverErc20Balances: async () => ({
          completedChainIds: [8453],
          records: [{
            chainId: 8453,
            token: "0x00000000000000000000000000000000000000aa",
            symbol: "DUST",
            amount: "1.25",
            usdValue: "0.42",
            decimals: 6,
            amountRaw: "1250000",
          }],
        }),
      },
    });

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).resolves.toEqual([
      {
        chainId: 8453,
        token: "0x00000000000000000000000000000000000000aa",
        symbol: "DUST",
        decimals: 6,
        balanceRaw: 1_250_000n,
        executionEvidenceState: "unverified",
        executionEvidenceUnavailableReason: "discovery_valuation_unverified",
        humanAmount: "1.25",
        usdValue: "0.42",
        isDust: true,
      },
    ]);
  });

  it("retains a discovery token when rounded amount is zero but amountRaw is positive", async () => {
    const scanner = new ReadOnlyErc20DiscoveryScanner({
      tokenRegistry: [],
      provider: {
        discoverErc20Balances: async () => ({
          completedChainIds: [8453],
          records: [{
            chainId: 8453,
            token: "0x00000000000000000000000000000000000000aa",
            symbol: "TINY",
            amount: "0",
            usdValue: "0",
            decimals: 18,
            amountRaw: "1",
          }],
        }),
      },
    });

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).resolves.toEqual([expect.objectContaining({
      symbol: "TINY",
      balanceRaw: 1n,
      humanAmount: "0.000000000000000001",
      isDust: true,
    })]);
  });

  it("marks unknown ERC-20 discovery balances as raw-unavailable when raw amount cannot be resolved", async () => {
    const scanner = new ReadOnlyErc20DiscoveryScanner({
      tokenRegistry: [],
      provider: {
        discoverErc20Balances: async () => ({
          completedChainIds: [8453],
          records: [{
            chainId: 8453,
            token: "0x00000000000000000000000000000000000000aa",
            symbol: "DUST",
            amount: "1.25",
            usdValue: "0.42",
          }],
        }),
      },
    });

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5"),
    ).resolves.toEqual([
      expect.objectContaining({
        chainId: 8453,
        symbol: "DUST",
        balanceRaw: 0n,
        rawBalanceState: "unavailable",
        isDust: true,
      }),
    ]);
  });

  it("resolves unknown ERC-20 discovery decimals and raw balance through the read-only metadata resolver", async () => {
    const token = "0x00000000000000000000000000000000000000aa";
    const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354";
    const scanner = new ReadOnlyErc20DiscoveryScanner({
      tokenRegistry: [],
      provider: {
        discoverErc20Balances: async () => ({
          completedChainIds: [8453],
          records: [{
            chainId: 8453,
            token,
            symbol: "DUST",
            amount: "1.25",
            usdValue: "0.42",
          }],
        }),
      },
      erc20MetadataResolver: {
        tokenDecimals: async (input) => {
          expect(input).toEqual({ chainId: 8453, token });
          return 6;
        },
        tokenBalanceRaw: async (input) => {
          expect(input).toEqual({ chainId: 8453, token, account });
          return 1_250_000n;
        },
      },
    });

    const balances = await scanner.scan(account, [8453], "5");
    expect(balances).toEqual([
      expect.objectContaining({
        chainId: 8453,
        token,
        symbol: "DUST",
        decimals: 6,
        balanceRaw: 1_250_000n,
        executionEvidenceState: "unverified",
        executionEvidenceUnavailableReason: "discovery_valuation_unverified",
      }),
    ]);
    expect(balances[0]).not.toHaveProperty("rawBalanceState");
  });

  it("bounds unknown-token metadata resolution concurrency", async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const metadataBarrier = deterministicConcurrencyBarrier(2);
    const scanner = new ReadOnlyErc20DiscoveryScanner({
      tokenRegistry: [],
      metadataResolutionConcurrency: 2,
      provider: {
        discoverErc20Balances: async () => ({
          completedChainIds: [8453],
          records: Array.from({ length: 50 }, (_, index) => ({
            chainId: 8453,
            token: `0x${(index + 1).toString(16).padStart(40, "0")}`,
            symbol: `DUST${index}`,
            amount: "1",
            usdValue: "0.10",
          })),
        }),
      },
      erc20MetadataResolver: {
        tokenDecimals: async () => {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          await metadataBarrier();
          inFlight -= 1;
          return 18;
        },
        tokenBalanceRaw: async () => 1_000_000_000_000_000_000n,
      },
    });

    const balances = await scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [8453], "5");
    expect(balances).toHaveLength(50);
    expect(peakInFlight).toBeLessThanOrEqual(2);
  });
  it("rejects provider records that contain execution-shaped payload fields", async () => {
    const scanner = new ReadOnlyErc20DiscoveryScanner({
      tokenRegistry: [],
      provider: {
        discoverErc20Balances: async () => ({
          completedChainIds: [43114],
          records: [{
            chainId: 43114,
            token: "0x50b7545627a5162f82a992c33b87adc75187b218",
            symbol: "WBTC.e",
            amount: "0.00001",
            usdValue: "0.64",
            calldata: "0x1234",
          }],
        }),
      },
    });

    await expect(
      scanner.scan("0xee6168555e90c11d3db3033cfe31b8ed76b88354", [43114], "5"),
    ).rejects.toThrow("ERC-20 discovery provider returned execution-shaped fields");
  });
});

describe("HttpNativePriceProvider", () => {
  it("expires cached prices after the configured TTL", async () => {
    const originalFetch = globalThis.fetch;
    let now = 1_000;
    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      return {
        ok: true,
        json: async () => ({ ethereum: { usd: 1_700 + fetchCount } }),
      };
    }) as unknown as typeof fetch;

    try {
      const provider = new HttpNativePriceProvider(() => now, 100);
      const input = { chainId: 1, symbol: "ETH", coingeckoId: "ethereum" };

      await expect(provider.getNativePriceUsd(input)).resolves.toBe("1701");
      await expect(provider.getNativePriceUsd(input)).resolves.toBe("1701");
      expect(fetchCount).toBe(1);

      now = 1_100;
      await expect(provider.getNativePriceUsd(input)).resolves.toBe("1702");
      expect(fetchCount).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("deduplicates concurrent requests for the same native price", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCount = 0;
    let releaseFetch: (() => void) | undefined;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      await new Promise<void>((resolve) => {
        releaseFetch = resolve;
      });
      return {
        ok: true,
        json: async () => ({ ethereum: { usd: 1_700 } }),
      };
    }) as unknown as typeof fetch;

    try {
      const provider = new HttpNativePriceProvider(() => 1_000, 100);
      const input = { chainId: 1, symbol: "ETH", coingeckoId: "ethereum" };
      const first = provider.getNativePriceUsd(input);
      const second = provider.getNativePriceUsd({ ...input, chainId: 8453 });

      await Promise.resolve();
      expect(fetchCount).toBe(1);
      releaseFetch?.();
      await expect(Promise.all([first, second])).resolves.toEqual(["1700", "1700"]);
    } finally {
      releaseFetch?.();
      globalThis.fetch = originalFetch;
    }
  });

  it("invalidates a cached price when the clock moves backwards", async () => {
    const originalFetch = globalThis.fetch;
    let now = 1_000;
    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      return {
        ok: true,
        json: async () => ({ ethereum: { usd: 1_700 + fetchCount } }),
      };
    }) as unknown as typeof fetch;

    try {
      const provider = new HttpNativePriceProvider(() => now, 100);
      const input = { chainId: 1, symbol: "ETH", coingeckoId: "ethereum" };

      await expect(provider.getNativePriceUsd(input)).resolves.toBe("1701");
      now = 900;
      await expect(provider.getNativePriceUsd(input)).resolves.toBe("1702");
      expect(fetchCount).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
describe("HttpReadOnlyErc20DiscoveryProvider", () => {
  it("normalizes Agent Wallet CLI balance inventory records into bounded ERC-20 discovery records", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        data: {
          chains: [
            {
              chainId: 8453,
              tokens: [
                {
                  token: "USDC",
                  amount: "11.447035",
                  usdValue: "11.445764379115",
                  assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
                  name: "USD Coin",
                  type: "erc20",
                },
                {
                  token: "ETH",
                  amount: "0.001",
                  usdValue: "1.57",
                  assetId: "eip155:8453/slip44:60",
                  name: "Ethereum",
                  type: "native",
                },
              ],
            },
          ],
        },
      }),
    })) as unknown as typeof fetch;

    try {
      const provider = new HttpReadOnlyErc20DiscoveryProvider("https://balances.example/discover");
      await expect(provider.discoverErc20Balances({
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        chainIds: [8453],
      })).resolves.toEqual({
        completedChainIds: [8453],
        records: [{
          chainId: 8453,
          token: "0x00000000000000000000000000000000000000aa",
          symbol: "USDC",
          amount: "11.447035",
          usdValue: "11.445764379115",
        }],
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("rejects Agent Wallet CLI balance inventory records that contain execution-shaped fields", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        data: {
          chains: [
            {
              chainId: 8453,
              tokens: [
                {
                  token: "USDC",
                  amount: "11.447035",
                  usdValue: "11.445764379115",
                  assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
                  name: "USD Coin",
                  type: "erc20",
                  calldata: "0x1234",
                },
              ],
            },
          ],
        },
      }),
    })) as unknown as typeof fetch;

    try {
      const provider = new HttpReadOnlyErc20DiscoveryProvider("https://balances.example/discover");
      await expect(provider.discoverErc20Balances({
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        chainIds: [8453],
      })).rejects.toThrow("ERC-20 discovery provider returned execution-shaped fields");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
  it("normalizes portfolio-style ERC-20 asset records into bounded discovery records", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        assets: [
          {
            assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
            symbol: "DUST",
            balance: "1.25",
            valueUsd: "0.42",
            decimals: "6",
            balanceRaw: "1250000",
          },
        ],
      }),
    })) as unknown as typeof fetch;

    try {
      const provider = new HttpReadOnlyErc20DiscoveryProvider("https://balances.example/discover");
      await expect(provider.discoverErc20Balances({
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        chainIds: [8453],
      })).resolves.toEqual({
        completedChainIds: [8453],
        records: [{
          chainId: 8453,
          token: "0x00000000000000000000000000000000000000aa",
          symbol: "DUST",
          amount: "1.25",
          usdValue: "0.42",
          decimals: 6,
          amountRaw: "1250000",
        }],
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("rejects portfolio-style discovery records that contain execution-shaped fields", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        assets: [
          {
            assetId: "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
            symbol: "DUST",
            balance: "1.25",
            valueUsd: "0.42",
            calldata: "0x1234",
          },
        ],
      }),
    })) as unknown as typeof fetch;

    try {
      const provider = new HttpReadOnlyErc20DiscoveryProvider("https://balances.example/discover");
      await expect(provider.discoverErc20Balances({
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        chainIds: [8453],
      })).rejects.toThrow("ERC-20 discovery provider returned execution-shaped fields");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("rejects oversized read-only discovery inventory before normalization", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        assets: Array.from({ length: 513 }, (_, index) => ({
          assetId: `eip155:8453/erc20:0x${(index + 1).toString(16).padStart(40, "0")}`,
          symbol: `T${index}`,
          balance: "1",
          valueUsd: "0.01",
        })),
      }),
    })) as unknown as typeof fetch;

    try {
      const provider = new HttpReadOnlyErc20DiscoveryProvider("https://balances.example/discover");
      await expect(provider.discoverErc20Balances({
        account: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        chainIds: [8453],
      })).rejects.toThrow("Inventory response exceeded the bounded row limit");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});


describe("CompositeBalanceScanner inventory stats", () => {
  it("aggregates redacted Agent Wallet inventory counts from child scanners", () => {
    const scanner = new CompositeBalanceScanner([
      {
        scan: async () => [],
        inventoryStats: () => ({
          agentWalletInventoryCount: 3,
          agentWalletErc20Count: 2,
          agentWalletNativeCount: 1,
        }),
      },
      {
        scan: async () => [],
        scanNativeBalances: async () => [],
      },
      {
        scan: async () => [],
        inventoryStats: () => ({
          agentWalletInventoryCount: 4,
          agentWalletErc20Count: 3,
          agentWalletNativeCount: 1,
        }),
      },
    ]);

    expect(scanner.inventoryStats()).toEqual({
      agentWalletInventoryCount: 7,
      agentWalletErc20Count: 5,
      agentWalletNativeCount: 2,
    });
    expect(JSON.stringify(scanner.inventoryStats())).not.toContain("0x");
  });
});
