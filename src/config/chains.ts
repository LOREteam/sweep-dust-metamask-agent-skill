import type { ChainConfig, HexAddress } from "../domain/types.js";

// Production mainnet allowlist for the Sweep Dust Skill. MetaMask Agent Wallet may expose additional
// EVM testnets, but this product surface intentionally supports mainnets only.
export const SUPPORTED_CHAINS: ChainConfig[] = [
  {
    chainId: 1,
    name: "Ethereum",
    rpcUrlEnv: "ETHEREUM_RPC_URL",
    readonlyRpcFallbackUrl: "https://ethereum.publicnode.com",
    readonlyRpcFallbackUrls: ["https://rpc.ankr.com/eth"],
    nativePriceCoingeckoId: "ethereum",
    nativeTokenSymbol: "ETH",
    nativeTokenSlip44: "60",
    agentWalletBalanceDiscoverySafe: true,
    agentWalletNativeBalanceDiscoverySafe: true,
    executionSafe: true,
    aliases: ["ethereum", "eth", "mainnet", "ethereum-mainnet"],
  },
  {
    chainId: 137,
    name: "Polygon",
    rpcUrlEnv: "POLYGON_RPC_URL",
    readonlyRpcFallbackUrl: "https://polygon-bor-rpc.publicnode.com",
    readonlyRpcFallbackUrls: ["https://polygon-rpc.com"],
    nativePriceCoingeckoId: "polygon-ecosystem-token",
    nativeTokenSymbol: "POL",
    nativeTokenSlip44: "966",
    agentWalletBalanceDiscoverySafe: true,
    agentWalletNativeBalanceDiscoverySafe: true,
    executionSafe: true,
    aliases: ["polygon", "polygon-pos", "matic", "pol"],
  },
  {
    chainId: 56,
    name: "Binance Smart Chain (BSC)",
    rpcUrlEnv: "BSC_RPC_URL",
    readonlyRpcFallbackUrl: "https://bsc-rpc.publicnode.com",
    readonlyRpcFallbackUrls: ["https://bsc-dataseed.binance.org"],
    nativePriceCoingeckoId: "binancecoin",
    nativeTokenSymbol: "BNB",
    nativeTokenSlip44: "714",
    agentWalletBalanceDiscoverySafe: true,
    agentWalletNativeBalanceDiscoverySafe: true,
    executionSafe: true,
    aliases: ["bsc", "bnb", "binance-smart-chain", "binance", "binance-smart-chain-bsc"],
  },
  {
    chainId: 43114,
    name: "Avalanche",
    rpcUrlEnv: "AVALANCHE_RPC_URL",
    readonlyRpcFallbackUrl: "https://api.avax.network/ext/bc/C/rpc",
    nativePriceCoingeckoId: "avalanche-2",
    nativeTokenSymbol: "AVAX",
    nativeTokenSlip44: "9000",
    agentWalletBalanceDiscoverySafe: true,
    agentWalletNativeBalanceDiscoverySafe: false,
    executionSafe: true,
    aliases: ["avalanche", "avax", "avalanche-c-chain", "avalanche-mainnet"],
  },
  {
    chainId: 10,
    name: "Optimism",
    rpcUrlEnv: "OPTIMISM_RPC_URL",
    readonlyRpcFallbackUrl: "https://optimism-rpc.publicnode.com",
    readonlyRpcFallbackUrls: ["https://mainnet.optimism.io"],
    nativePriceCoingeckoId: "ethereum",
    nativeTokenSymbol: "ETH",
    nativeTokenSlip44: "60",
    agentWalletBalanceDiscoverySafe: true,
    agentWalletNativeBalanceDiscoverySafe: true,
    executionSafe: true,
    aliases: ["optimism", "op", "op-mainnet"],
  },
  {
    chainId: 42220,
    name: "Celo Mainnet",
    rpcUrlEnv: "CELO_RPC_URL",
    readonlyRpcFallbackUrl: "https://forno.celo.org",
    nativePriceCoingeckoId: "celo",
    nativeTokenSymbol: "CELO",
    nativeTokenSlip44: "52752",
    agentWalletBalanceDiscoverySafe: true,
    agentWalletNativeBalanceDiscoverySafe: false,
    executionSafe: true,
    aliases: ["celo", "celo-mainnet"],
  },
  {
    chainId: 42161,
    name: "Arbitrum One",
    rpcUrlEnv: "ARBITRUM_RPC_URL",
    readonlyRpcFallbackUrl: "https://arbitrum-one-rpc.publicnode.com",
    readonlyRpcFallbackUrls: ["https://arb1.arbitrum.io/rpc"],
    nativePriceCoingeckoId: "ethereum",
    nativeTokenSymbol: "ETH",
    nativeTokenSlip44: "60",
    agentWalletBalanceDiscoverySafe: true,
    agentWalletNativeBalanceDiscoverySafe: true,
    executionSafe: true,
    aliases: ["arbitrum", "arb", "arbitrum-one"],
  },
  {
    chainId: 8453,
    name: "Base",
    rpcUrlEnv: "BASE_RPC_URL",
    readonlyRpcFallbackUrl: "https://base-rpc.publicnode.com",
    readonlyRpcFallbackUrls: ["https://mainnet.base.org", "https://base.llamarpc.com"],
    nativePriceCoingeckoId: "ethereum",
    nativeTokenSymbol: "ETH",
    nativeTokenSlip44: "60",
    agentWalletBalanceDiscoverySafe: true,
    agentWalletNativeBalanceDiscoverySafe: true,
    executionSafe: true,
    aliases: ["base", "base-mainnet"],
  },
  {
    chainId: 59144,
    name: "Linea",
    rpcUrlEnv: "LINEA_RPC_URL",
    readonlyRpcFallbackUrl: "https://linea-rpc.publicnode.com",
    readonlyRpcFallbackUrls: ["https://rpc.linea.build"],
    nativePriceCoingeckoId: "ethereum",
    nativeTokenSymbol: "ETH",
    nativeTokenSlip44: "60",
    agentWalletBalanceDiscoverySafe: true,
    agentWalletNativeBalanceDiscoverySafe: true,
    executionSafe: true,
    aliases: ["linea", "linea-mainnet"],
  },
];

export function supportedChainById(chainId: number): ChainConfig | undefined {
  return SUPPORTED_CHAINS.find((chain) => chain.chainId === chainId);
}

export function areNativeTokenSymbolsEquivalentForChain(
  chainId: number,
  left: string,
  right: string,
): boolean {
  const symbols = nativeTokenSymbolsForChain(chainId);
  return symbols.has(left.toUpperCase()) && symbols.has(right.toUpperCase());
}

export function normalizeDestinationTokenAddress(value: string): HexAddress | "native" | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const lower = trimmed.toLowerCase();
  if (
    lower === "native" ||
    lower === "0x0000000000000000000000000000000000000000" ||
    lower === "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
  ) {
    return "native";
  }
  if (/^0x[0-9a-fA-F]{40}$/u.test(trimmed)) {
    return lower as HexAddress;
  }
  return undefined;
}

function nativeTokenSymbolsForChain(chainId: number): ReadonlySet<string> {
  const chain = supportedChainById(chainId);
  if (!chain) {
    return new Set();
  }
  if (chain.chainId === 137) {
    return new Set([chain.nativeTokenSymbol.toUpperCase(), "MATIC"]);
  }
  return new Set([chain.nativeTokenSymbol.toUpperCase()]);
}
