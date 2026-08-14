import { createHash } from "node:crypto";

import { formatUnits } from "viem";

import type { AgentWalletBalanceGateway, AgentWalletStatusGateway } from "../agentWallet/gateway.js";
import { isBoundedUnsignedDecimalString, parseUint256DecimalString } from "../domain/decimal.js";
import { SweepDustError } from "../domain/errors.js";
import type { BalanceScanCoverage, ChainConfig, DustBalance, HexAddress, NativeBalance, RawBalanceUnavailableReason, TokenMetadata, UsdAmountString } from "../domain/types.js";
import { compareDecimalStrings } from "../planner/profitability.js";
import { SUPPORTED_CHAINS, supportedChainById } from "../config/chains.js";
import {
  METAMASK_AGENT_WALLET_BALANCE_CHAIN_IDS,
  METAMASK_AGENT_WALLET_NATIVE_BALANCE_CHAIN_IDS,
  NATIVE_BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS,
} from "../config/supportedChains.js";
import { assertPublicHttpsUrl, fetchBoundedJson, readBoundedJsonResponse } from "../security/boundedHttp.js";

export interface AgentWalletInventoryStats {
  agentWalletInventoryCount: number;
  agentWalletErc20Count: number;
  agentWalletNativeCount: number;
}

export interface BalanceScanSnapshot {
  balances: DustBalance[];
  inventoryStats?: AgentWalletInventoryStats;
  scanCoverage?: BalanceScanCoverage;
}

export interface BalanceInventorySnapshot extends BalanceScanSnapshot {
  nativeBalances?: NativeBalance[];
}

export interface BalanceScanOptions {
  signal?: AbortSignal;
  rawBalanceResolution?: "required" | "curated-only" | "deferred";
  onChainProgress?: (event: {
    chainId: number;
    status: "completed" | "failed" | "uncovered";
  }) => void;
}

export interface BalanceScanner {
  scan(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options?: BalanceScanOptions,
  ): Promise<DustBalance[]>;
  scanSnapshot?(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options?: BalanceScanOptions,
  ): Promise<BalanceScanSnapshot>;
  scanNativeBalances?(
    account: HexAddress,
    chainIds: number[],
    options?: BalanceScanOptions,
  ): Promise<NativeBalance[]>;
  tokenBalanceRaw?(input: {
    chainId: number;
    token: HexAddress;
    account: HexAddress;
  }): Promise<bigint | undefined>;
  scanInventory?(
    account: HexAddress,
    chainIds: number[],
    nativeChainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options?: BalanceScanOptions,
  ): Promise<BalanceInventorySnapshot>;
  inventoryStats?(): AgentWalletInventoryStats | undefined;
  scanCoverage?(): BalanceScanCoverage | undefined;
}

export interface NativeBalanceRpcClient {
  getBalance(input: { address: HexAddress }): Promise<bigint>;
}

export interface NativePriceProvider {
  getNativePriceUsd(input: {
    chainId: number;
    symbol: string;
    coingeckoId: string;
  }): Promise<string | undefined>;
}

export interface Erc20MetadataResolver {
  tokenDecimals(input: {
    chainId: number;
    token: HexAddress;
  }): Promise<number | undefined>;
  prefetchTokenDecimals?(inputs: Array<{
    chainId: number;
    token: HexAddress;
  }>): Promise<void>;
  tokenBalanceRaw?(input: {
    chainId: number;
    token: HexAddress;
    account: HexAddress;
  }): Promise<bigint | undefined>;
}

export interface Erc20MetadataRpcClient {
  readDecimals(input: { token: HexAddress }): Promise<unknown>;
  readBalanceOf?(input: { token: HexAddress; account: HexAddress }): Promise<unknown>;
}

interface ReadonlyRpcEndpoint {
  url: string;
  extra: boolean;
}

export interface RpcNativeBalanceScannerOptions {
  env?: NodeJS.ProcessEnv;
  clientFactory?: (rpcUrl: string, chainId: number) => NativeBalanceRpcClient;
  nativePriceProvider?: NativePriceProvider;
  chainIds?: number[];
}

export interface RpcErc20MetadataResolverOptions {
  env?: NodeJS.ProcessEnv;
  clientFactory?: (rpcUrl: string, chainId: number, timeoutMs: number) => Erc20MetadataRpcClient;
  timeoutMs?: number;
  metadataProviderFetch?: (
    url: string,
    init: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: RequestRedirect },
  ) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;
  sharedDecimalsCache?: ReadOnlyMetadataTtlCache;
  metadataCacheTtlMs?: number;
  metadataCacheSourceVersion?: string;
  now?: () => number;
}

export interface ReadOnlyErc20DiscoveryRecord {
  chainId: number;
  token: HexAddress;
  symbol: string;
  amount: string;
  usdValue: string;
  decimals?: number;
  amountRaw?: string;
  [key: string]: unknown;
}

export interface ReadOnlyErc20DiscoveryProvider {
  discoverErc20Balances(input: {
    account: HexAddress;
    chainIds: number[];
    signal?: AbortSignal;
  }): Promise<ReadOnlyErc20DiscoveryResult>;
}

export interface ReadOnlyErc20DiscoveryResult {
  records: ReadOnlyErc20DiscoveryRecord[];
  completedChainIds: number[];
}

export interface ReadOnlyErc20DiscoveryScannerOptions {
  tokenRegistry: TokenMetadata[];
  provider: ReadOnlyErc20DiscoveryProvider;
  erc20MetadataResolver?: Erc20MetadataResolver;
  metadataResolutionConcurrency?: number;
}

export const maxInventoryRowsBeforePipeline = 512;
const maxAgentWalletBalanceOutputBytes = 1024 * 1024;
const maxAgentWalletBalanceOutputLines = 8_192;

export interface LiveBalanceScannerOptions {
  agentWallet: AgentWalletBalanceGateway & Pick<AgentWalletStatusGateway, "walletAddress">;
  tokenRegistry: TokenMetadata[];
  env?: NodeJS.ProcessEnv;
  nativeRpcClientFactory?: (rpcUrl: string, chainId: number) => NativeBalanceRpcClient;
  nativePriceProvider?: NativePriceProvider;
  erc20RpcClientFactory?: (rpcUrl: string, chainId: number, timeoutMs: number) => Erc20MetadataRpcClient;
  erc20MetadataResolver?: Erc20MetadataResolver;
  erc20DiscoveryProvider?: ReadOnlyErc20DiscoveryProvider;
  metadataCache?: ReadOnlyMetadataTtlCache;
}

export class HttpReadOnlyErc20DiscoveryProvider implements ReadOnlyErc20DiscoveryProvider {
  private readonly endpoint: URL;

  constructor(endpoint: string | URL) {
    this.endpoint = safeReadOnlyDiscoveryEndpoint(endpoint);
  }

  async discoverErc20Balances(input: {
    account: HexAddress;
    chainIds: number[];
    signal?: AbortSignal;
  }): Promise<ReadOnlyErc20DiscoveryResult> {
    const url = new URL(this.endpoint);
    url.searchParams.set("account", input.account);
    url.searchParams.set("chainIds", input.chainIds.join(","));
    const { response, body } = await fetchBoundedJson(
      url,
      input.signal ? { signal: input.signal } : {},
      { maxRecords: 2_000 },
    );
    if (!response.ok) {
      throw new SweepDustError("ERC-20 discovery provider request failed", "AGENT_WALLET_COMMAND_FAILED", {
        status: response.status,
      });
    }
    const balances = readOnlyDiscoveryRecordArray(body);
    if (!balances) {
      throw new SweepDustError("ERC-20 discovery provider returned invalid response shape", "INVARIANT_FAILED");
    }
    assertInventoryRowCapacity(balances.length);
    const records = balances.map(normalizeReadOnlyDiscoveryRecord);
    const explicitCompletedChainIds = readOnlyDiscoveryCompletedChainIds(body);
    const completedChainIds = uniqueChainIds(
      explicitCompletedChainIds ?? records.map((record) => record.chainId),
    );
    if (
      records.some((record) => !input.chainIds.includes(record.chainId)) ||
      completedChainIds.some((chainId) => !input.chainIds.includes(chainId)) ||
      records.some((record) => !completedChainIds.includes(record.chainId))
    ) {
      throw new SweepDustError("ERC-20 discovery provider returned inconsistent chain coverage", "INVARIANT_FAILED");
    }
    return { records, completedChainIds };
  }
}

function readOnlyDiscoveryCompletedChainIds(body: unknown): number[] | undefined {
  if (!isRecord(body)) {
    return undefined;
  }
  const explicit = body["completedChainIds"];
  if (Array.isArray(explicit)) {
    return explicit.map(positiveChainId).filter((chainId): chainId is number => chainId !== undefined);
  }
  const chains = body["chains"];
  if (Array.isArray(chains)) {
    return chains
      .filter((chain) => isRecord(chain) && Array.isArray(chain["tokens"]))
      .map((chain) => positiveChainId((chain as Record<string, unknown>)["chainId"]))
      .filter((chainId): chainId is number => chainId !== undefined);
  }
  const data = body["data"];
  return isRecord(data) ? readOnlyDiscoveryCompletedChainIds(data) : undefined;
}

function readOnlyDiscoveryRecordArray(body: unknown): unknown[] | undefined {
  if (Array.isArray(body)) {
    assertInventoryRowCapacity(body.length);
    return body;
  }
  if (!isRecord(body)) {
    return undefined;
  }
  const directRecords = directReadOnlyDiscoveryRecordArray(body);
  if (directRecords) {
    return directRecords;
  }
  const chainTokenRecords = readOnlyDiscoveryChainTokenRecords(body["chains"]);
  if (chainTokenRecords) {
    return chainTokenRecords;
  }
  const data = body["data"];
  if (isRecord(data)) {
    return directReadOnlyDiscoveryRecordArray(data) ?? readOnlyDiscoveryChainTokenRecords(data["chains"]);
  }
  return undefined;
}

function directReadOnlyDiscoveryRecordArray(body: Record<string, unknown>): unknown[] | undefined {
  for (const key of ["balances", "assets", "tokens", "items", "data"]) {
    const value = body[key];
    if (Array.isArray(value)) {
      return value;
    }
  }
  return undefined;
}

function readOnlyDiscoveryChainTokenRecords(chains: unknown): unknown[] | undefined {
  if (!Array.isArray(chains)) {
    return undefined;
  }
  const records: unknown[] = [];
  for (const chain of chains) {
    if (!isRecord(chain)) {
      continue;
    }
    const chainId = positiveChainId(chain["chainId"]);
    const tokens = chain["tokens"];
    if (!Array.isArray(tokens)) {
      continue;
    }
    for (const token of tokens) {
      if (!isRecord(token) || !isErc20DiscoveryTokenRecord(token)) {
        continue;
      }
      assertInventoryRowCapacity(records.length + 1);
      records.push(chainId && positiveChainId(token["chainId"]) === undefined ? { ...token, chainId } : token);
    }
  }
  return records;
}

function isErc20DiscoveryTokenRecord(record: Record<string, unknown>): boolean {
  const type = stringField(record, "type")?.toLowerCase();
  const assetId = stringField(record, "assetId");
  return type === "erc20" ||
    (assetId !== undefined && parseErc20AssetId(assetId) !== undefined) ||
    hexAddressField(record, "tokenAddress") !== undefined ||
    hexAddressField(record, "contractAddress") !== undefined ||
    hexAddressField(record, "address") !== undefined;
}

function normalizeReadOnlyDiscoveryRecord(value: unknown): ReadOnlyErc20DiscoveryRecord {
  if (!isRecord(value)) {
    throw new SweepDustError("ERC-20 discovery provider returned invalid balance metadata", "INVARIANT_FAILED");
  }
  if (containsExecutionPayloadField(value)) {
    throw new SweepDustError(
      "ERC-20 discovery provider returned execution-shaped fields",
      "INVARIANT_FAILED",
    );
  }

  const assetId = stringField(value, "assetId");
  const assetIdParts = assetId ? parseErc20AssetId(assetId) : undefined;
  const chainId = positiveChainId(value["chainId"]) ?? assetIdParts?.chainId;
  const tokenText = stringField(value, "token");
  const token = hexAddressField(value, "token") ??
    hexAddressField(value, "tokenAddress") ??
    hexAddressField(value, "contractAddress") ??
    hexAddressField(value, "address") ??
    assetIdParts?.token;
  const symbol = stringField(value, "symbol") ??
    stringField(value, "ticker") ??
    (assetIdParts && tokenText && hexAddressField(value, "token") === undefined ? tokenText : undefined);
  const amount = unsignedDecimalField(value, "amount") ??
    unsignedDecimalField(value, "balance") ??
    unsignedDecimalField(value, "quantity");
  const usdValue = unsignedDecimalField(value, "usdValue") ??
    unsignedDecimalField(value, "valueUsd") ??
    unsignedDecimalField(value, "valueUSD") ??
    unsignedDecimalField(value, "usd");
  if (!chainId || !token || !symbol || !amount || !usdValue) {
    throw new SweepDustError("ERC-20 discovery provider returned invalid balance metadata", "INVARIANT_FAILED");
  }
  const decimals = discoveryDecimalsField(value["decimals"]);
  const amountRaw = discoveryAmountRawFromRecord(value);
  return {
    chainId,
    token,
    symbol,
    amount,
    usdValue,
    ...(decimals === undefined ? {} : { decimals }),
    ...(amountRaw === undefined ? {} : { amountRaw }),
  };
}

function parseErc20AssetId(assetId: string): { chainId: number; token: HexAddress } | undefined {
  const match = /^eip155:(\d+)\/erc20:(0x[0-9a-fA-F]{40})$/.exec(assetId.trim());
  if (!match) {
    return undefined;
  }
  const [, chainIdText, tokenText] = match;
  if (!chainIdText || !tokenText) {
    return undefined;
  }
  const chainId = Number(chainIdText);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) {
    return undefined;
  }
  return { chainId, token: tokenText.toLowerCase() as HexAddress };
}

function positiveChainId(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string") {
    const match = /^(?:eip155:)?(\d+)$/.exec(value.trim());
    if (!match) {
      return undefined;
    }
    const chainId = Number(match[1]);
    return Number.isSafeInteger(chainId) && chainId > 0 ? chainId : undefined;
  }
  return undefined;
}

function hexAddressField(record: Record<string, unknown>, key: string): HexAddress | undefined {
  const value = record[key];
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value)
    ? value.toLowerCase() as HexAddress
    : undefined;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function unsignedDecimalField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (typeof value === "string" && isUnsignedPlainDecimal(value)) {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    const decimal = String(value);
    return isUnsignedPlainDecimal(decimal) ? decimal : undefined;
  }
  return undefined;
}

function discoveryDecimalsField(value: unknown): number | undefined {
  if (typeof value === "number") {
    return safeDiscoveryDecimals(value);
  }
  if (typeof value === "string" && /^\d{1,2}$/.test(value.trim())) {
    return safeDiscoveryDecimals(Number(value));
  }
  return undefined;
}

function discoveryAmountRawField(value: unknown): string | undefined {
  if (typeof value === "string" && safeDiscoveryAmountRaw(value) !== undefined) {
    return value;
  }
  if (typeof value === "bigint" && safeRpcTokenBalanceRaw(value) !== undefined) {
    return value.toString();
  }
  return undefined;
}

function discoveryAmountRawFromRecord(record: Record<string, unknown>): string | undefined {
  const direct = discoveryAmountRawField(record["amountRaw"]) ??
    discoveryAmountRawField(record["balanceRaw"]) ??
    discoveryAmountRawField(record["rawBalance"]) ??
    discoveryAmountRawField(record["rawAmount"]) ??
    discoveryAmountRawField(record["raw"]);
  if (direct !== undefined) {
    return direct;
  }

  for (const key of ["balance", "amount", "quantity"]) {
    const nested = record[key];
    if (!isRecord(nested)) {
      continue;
    }
    const nestedRaw = discoveryAmountRawField(nested["amountRaw"]) ??
      discoveryAmountRawField(nested["balanceRaw"]) ??
      discoveryAmountRawField(nested["rawBalance"]) ??
      discoveryAmountRawField(nested["rawAmount"]) ??
      discoveryAmountRawField(nested["raw"]);
    if (nestedRaw !== undefined) {
      return nestedRaw;
    }
  }
  return undefined;
}

export class ReadOnlyMetadataTtlCache {
  private readonly entries = new Map<string, {
    createdAtMs: number;
    expiresAtMs: number;
    value: Promise<number | undefined>;
  }>();

  constructor(private readonly maxEntries = 2_048) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 10_000) {
      throw new SweepDustError("Read-only metadata cache size is invalid", "INVARIANT_FAILED", {
        field: "maxEntries",
      });
    }
  }

  get(key: string, nowMs: number): Promise<number | undefined> | undefined {
    assertMetadataCacheTimestamp("nowMs", nowMs);
    const entry = this.entries.get(key);
    if (!entry || nowMs < entry.createdAtMs || entry.expiresAtMs <= nowMs) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: Promise<number | undefined>, expiresAtMs: number, nowMs = Date.now()): void {
    assertMetadataCacheTimestamp("nowMs", nowMs);
    assertMetadataCacheTimestamp("expiresAtMs", expiresAtMs);
    if (expiresAtMs <= nowMs || expiresAtMs - nowMs > maxMetadataCacheTtlMs) {
      throw new SweepDustError("Read-only metadata cache expiry is invalid", "INVARIANT_FAILED", {
        field: "expiresAtMs",
      });
    }
    for (const [entryKey, entry] of this.entries) {
      if (entry.expiresAtMs <= nowMs) {
        this.entries.delete(entryKey);
      }
    }
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (!oldestKey) {
        break;
      }
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, { createdAtMs: nowMs, expiresAtMs, value });
  }

  delete(key: string, value: Promise<number | undefined>): void {
    if (this.entries.get(key)?.value === value) {
      this.entries.delete(key);
    }
  }
}

const defaultMetadataCacheTtlMs = 300_000;
const maxMetadataCacheTtlMs = 60 * 60_000;

function assertMetadataCacheTimestamp(field: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new SweepDustError("Read-only metadata cache timestamp is invalid", "INVARIANT_FAILED", { field });
  }
}
export class CompositeErc20MetadataResolver implements Erc20MetadataResolver {
  constructor(private readonly resolvers: Erc20MetadataResolver[]) {}

  async prefetchTokenDecimals(inputs: Array<{ chainId: number; token: HexAddress }>): Promise<void> {
    await Promise.all(this.resolvers.map(async (resolver) => {
      try {
        await resolver.prefetchTokenDecimals?.(inputs);
      } catch {
        // Individual resolvers remain fail-soft; tokenDecimals tries the next source.
      }
    }));
  }

  async tokenDecimals(input: { chainId: number; token: HexAddress }): Promise<number | undefined> {
    for (const resolver of this.resolvers) {
      try {
        const decimals = await resolver.tokenDecimals(input);
        if (decimals !== undefined) {
          return decimals;
        }
      } catch {
        // Try the next read-only metadata source.
      }
    }
    return undefined;
  }


  async tokenBalanceRaw(input: { chainId: number; token: HexAddress; account: HexAddress }): Promise<bigint | undefined> {
    for (const resolver of this.resolvers) {
      if (!resolver.tokenBalanceRaw) {
        continue;
      }
      try {
        const balanceRaw = await resolver.tokenBalanceRaw(input);
        if (balanceRaw !== undefined) {
          return balanceRaw;
        }
      } catch {
        // Try the next read-only metadata source.
      }
    }
    return undefined;
  }
}

function defaultLiveErc20MetadataResolver(
  agentWallet: AgentWalletBalanceGateway,
  env: NodeJS.ProcessEnv,
  metadataCache?: ReadOnlyMetadataTtlCache,
  clientFactory?: RpcErc20MetadataResolverOptions["clientFactory"],
): Erc20MetadataResolver {
  const rpcResolver = new RpcErc20MetadataResolver({
    env,
    ...(metadataCache ? { sharedDecimalsCache: metadataCache } : {}),
    ...(clientFactory ? { clientFactory } : {}),
  });
  return agentWallet.tokenAssets
    ? new CompositeErc20MetadataResolver([
      new AgentWalletTokenMetadataResolver({
        tokenAssets: agentWallet.tokenAssets.bind(agentWallet),
        ...(metadataCache ? { sharedDecimalsCache: metadataCache } : {}),
      }),
      rpcResolver,
    ])
    : rpcResolver;
}
export function createLiveBalanceScanner(options: LiveBalanceScannerOptions): BalanceScanner {
  const env = options.env ?? process.env;
  assertReviewedLiveScannerOrigins(options, env);
  const erc20MetadataResolver = options.erc20MetadataResolver ?? defaultLiveErc20MetadataResolver(
    options.agentWallet,
    env,
    options.metadataCache,
    options.erc20RpcClientFactory,
  );
  const scanners: BalanceScanner[] = [
    new AgentWalletBalanceScanner(
      options.agentWallet,
      options.tokenRegistry,
      METAMASK_AGENT_WALLET_BALANCE_CHAIN_IDS,
      erc20MetadataResolver,
      undefined,
      undefined,
      METAMASK_AGENT_WALLET_NATIVE_BALANCE_CHAIN_IDS,
    ),
    new NativePriceEvidenceScanner({
      env,
      chainIds: METAMASK_AGENT_WALLET_NATIVE_BALANCE_CHAIN_IDS,
      ...(options.nativePriceProvider ? { nativePriceProvider: options.nativePriceProvider } : {}),
    }),
    new RpcNativeBalanceScanner({
      env,
      chainIds: NATIVE_BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS,
      ...(options.nativeRpcClientFactory ? { clientFactory: options.nativeRpcClientFactory } : {}),
      ...(options.nativePriceProvider ? { nativePriceProvider: options.nativePriceProvider } : {}),
    }),
  ];
  // The Sweep Dust product inventory is bound to the active Agent Wallet. A remote
  // portfolio endpoint must not receive or replace that account's inventory.
  if (options.erc20DiscoveryProvider) {
    scanners.push(new ReadOnlyErc20DiscoveryScanner({
      tokenRegistry: options.tokenRegistry,
      provider: options.erc20DiscoveryProvider,
      erc20MetadataResolver,
    }));
  }
  return new CompositeBalanceScanner(scanners, erc20MetadataResolver);
}

function assertReviewedLiveScannerOrigins(
  options: LiveBalanceScannerOptions,
  env: NodeJS.ProcessEnv,
): void {
  const nativeErc20Rpc = options.erc20MetadataResolver === undefined && options.erc20RpcClientFactory === undefined;
  const nativeMetadataProvider = options.erc20MetadataResolver === undefined;

  for (const chain of SUPPORTED_CHAINS) {
    const nativeBalanceRpc = options.nativeRpcClientFactory === undefined &&
      NATIVE_BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS.includes(chain.chainId);
    if (!nativeErc20Rpc && !nativeBalanceRpc) {
      continue;
    }
    const reviewed = new Set(
      [chain.readonlyRpcFallbackUrl, ...(chain.readonlyRpcFallbackUrls ?? [])]
        .filter((url): url is string => typeof url === "string" && url.length > 0)
        .map((url) => new URL(url).toString().replace(/\/$/u, "")),
    );
    const configuredPrimary = safePrimaryReadonlyRpcUrl(env[chain.rpcUrlEnv], chain.rpcUrlEnv);
    if (configuredPrimary && !reviewed.has(configuredPrimary)) {
      throw new SweepDustError(
        `${chain.rpcUrlEnv} customization requires an injected read-only RPC transport`,
        "INVARIANT_FAILED",
        { env: chain.rpcUrlEnv },
      );
    }
    const extraEnvKey = `SWEEP_DUST_ERC20_METADATA_RPC_URLS_${chain.chainId}`;
    for (const configuredExtra of extraReadonlyRpcUrlsForChain(env, chain.chainId)) {
      if (!reviewed.has(configuredExtra)) {
        throw new SweepDustError(
          `${extraEnvKey} customization requires an injected read-only RPC transport`,
          "INVARIANT_FAILED",
          { env: extraEnvKey },
        );
      }
    }
  }

  const configuredMetadataBaseUrl = env["SWEEP_DUST_GECKOTERMINAL_BASE_URL"]?.trim();
  if (nativeMetadataProvider && configuredMetadataBaseUrl) {
    const parsed = safeHttpsBaseUrl(
      configuredMetadataBaseUrl,
      "https://api.geckoterminal.com/api/v2/",
      "SWEEP_DUST_GECKOTERMINAL_BASE_URL",
    );
    if (parsed.toString() !== "https://api.geckoterminal.com/api/v2/") {
      throw new SweepDustError(
        "SWEEP_DUST_GECKOTERMINAL_BASE_URL customization requires an injected metadata resolver",
        "INVARIANT_FAILED",
        { env: "SWEEP_DUST_GECKOTERMINAL_BASE_URL" },
      );
    }
  }
}

export class CompositeBalanceScanner implements BalanceScanner {
  private scanCoverageState: BalanceScanCoverage | undefined;
  private inventoryStatsState: AgentWalletInventoryStats | undefined;

  constructor(
    private readonly scanners: BalanceScanner[],
    private readonly erc20MetadataResolver?: Erc20MetadataResolver,
  ) {}

  async tokenBalanceRaw(input: {
    chainId: number;
    token: HexAddress;
    account: HexAddress;
  }): Promise<bigint | undefined> {
    for (const scanner of this.scanners) {
      if (!scanner.tokenBalanceRaw) {
        continue;
      }
      try {
        const balanceRaw = await scanner.tokenBalanceRaw(input);
        if (balanceRaw !== undefined) {
          return balanceRaw;
        }
      } catch (error) {
        if (isBalanceAccountBindingError(error)) {
          throw error;
        }
        // Try the next exact read-only balance source.
      }
    }
    return this.erc20MetadataResolver?.tokenBalanceRaw?.(input);
  }

  async scan(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions = {},
  ): Promise<DustBalance[]> {
    return (await this.scanSnapshot(account, chainIds, maxDustUsdPerToken, options)).balances;
  }

  async scanSnapshot(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions = {},
  ): Promise<BalanceScanSnapshot> {
    assertBalanceScanNotCancelled(options.signal);
    const balances: DustBalance[] = [];
    const errors: unknown[] = [];
    const coverages: BalanceScanCoverage[] = [];
    const inventoryStats: AgentWalletInventoryStats[] = [];
    const results = await Promise.all(this.scanners.map(async (scanner) => {
      try {
        let snapshot: BalanceScanSnapshot;
        if (scanner.scanSnapshot) {
          snapshot = await scanner.scanSnapshot(account, chainIds, maxDustUsdPerToken, options);
        } else {
          const childBalances = await scanner.scan(account, chainIds, maxDustUsdPerToken, options);
          const childInventoryStats = scanner.inventoryStats?.();
          const childScanCoverage = scanner.scanCoverage?.();
          snapshot = {
            balances: childBalances,
            ...(childInventoryStats ? { inventoryStats: childInventoryStats } : {}),
            ...(childScanCoverage ? { scanCoverage: childScanCoverage } : {}),
          };
        }
        return { snapshot };
      } catch (error) {
        assertBalanceScanNotCancelled(options.signal);
        return { error };
      }
    }));
    for (const result of results) {
      if ("error" in result) {
        errors.push(result.error);
        continue;
      }
      balances.push(...result.snapshot.balances);
      if (result.snapshot.inventoryStats) {
        inventoryStats.push(result.snapshot.inventoryStats);
      }
      if (result.snapshot.scanCoverage) {
        coverages.push(result.snapshot.scanCoverage);
      }
    }
    this.scanCoverageState = mergeBalanceScanCoverage(chainIds, coverages);
    this.inventoryStatsState = mergeAgentWalletInventoryStatsOrUndefined(inventoryStats);
    throwFirstOperationalDiscoveryError(errors);
    if (balances.length === 0 && errors.length === this.scanners.length && errors.length > 0) {
      throw errors[0];
    }
    return {
      balances: dedupeDustBalances(balances),
      ...(this.inventoryStatsState ? { inventoryStats: { ...this.inventoryStatsState } } : {}),
      ...(this.scanCoverageState ? { scanCoverage: cloneBalanceScanCoverage(this.scanCoverageState)! } : {}),
    };
  }

  scanCoverage(): BalanceScanCoverage | undefined {
    return cloneBalanceScanCoverage(this.scanCoverageState);
  }

  async scanNativeBalances(
    account: HexAddress,
    chainIds: number[],
    options: BalanceScanOptions = {},
  ): Promise<NativeBalance[]> {
    assertBalanceScanNotCancelled(options.signal);
    const balances: NativeBalance[] = [];
    const errors: unknown[] = [];
    const scanners = this.scanners.filter((scanner) => scanner.scanNativeBalances);
    const results = await Promise.all(scanners.map(async (scanner) => {
      try {
        return { balances: await scanner.scanNativeBalances!(account, chainIds, options) };
      } catch (error) {
        assertBalanceScanNotCancelled(options.signal);
        return { error };
      }
    }));
    for (const result of results) {
      if ("error" in result) {
        errors.push(result.error);
      } else {
        balances.push(...result.balances);
      }
    }
    throwFirstOperationalDiscoveryError(errors);
    if (balances.length === 0 && errors.length === scanners.length && errors.length > 0) {
      throw errors[0];
    }
    return dedupeNativeBalances(balances);
  }

  async scanInventory(
    account: HexAddress,
    chainIds: number[],
    nativeChainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions = {},
  ): Promise<BalanceInventorySnapshot> {
    assertBalanceScanNotCancelled(options.signal);
    const balances: DustBalance[] = [];
    const nativeBalances: NativeBalance[] = [];
    const errors: unknown[] = [];
    const coverages: BalanceScanCoverage[] = [];
    const inventoryStats: AgentWalletInventoryStats[] = [];
    const results = await Promise.all(this.scanners.map(async (scanner) => {
      let nativeBalancesAvailable = true;
      try {
        if (scanner.scanInventory) {
          const snapshot = await scanner.scanInventory(
            account,
            chainIds,
            nativeChainIds,
            maxDustUsdPerToken,
            options,
          );
          if (!snapshot.nativeBalances && scanner.scanNativeBalances) {
            nativeBalancesAvailable = false;
          }
          return {
            snapshot,
            nativeBalancesAvailable,
            coverage: scanner.scanCoverage?.(),
          };
        } else {
          const scannerBalances = await scanner.scan(account, chainIds, maxDustUsdPerToken, options);
          const stats = scanner.inventoryStats?.();
          const coverage = scanner.scanCoverage?.();
          let scannerNativeBalances: NativeBalance[] | undefined;
          if (scanner.scanNativeBalances) {
            try {
              scannerNativeBalances = await scanner.scanNativeBalances(account, nativeChainIds, options);
            } catch {
              assertBalanceScanNotCancelled(options.signal);
              nativeBalancesAvailable = false;
            }
          }
          return {
            snapshot: {
              balances: scannerBalances,
              ...(stats ? { inventoryStats: stats } : {}),
              ...(coverage ? { scanCoverage: coverage } : {}),
              ...(scannerNativeBalances ? { nativeBalances: scannerNativeBalances } : {}),
            },
            nativeBalancesAvailable,
            coverage,
          };
        }
      } catch (error) {
        assertBalanceScanNotCancelled(options.signal);
        if (scanner.scanNativeBalances) {
          nativeBalancesAvailable = false;
        }
        return {
          error,
          nativeBalancesAvailable,
          coverage: scanner.scanCoverage?.(),
        };
      }
    }));
    let successfulScannerCount = 0;
    let nativeBalancesAvailable = true;
    for (const result of results) {
      if (result.coverage) {
        coverages.push(result.coverage);
      }
      if (!result.nativeBalancesAvailable) {
        nativeBalancesAvailable = false;
      }
      if ("error" in result) {
        errors.push(result.error);
        continue;
      }
      successfulScannerCount += 1;
      balances.push(...result.snapshot.balances);
      if (result.snapshot.inventoryStats) {
        inventoryStats.push(result.snapshot.inventoryStats);
      }
      if (result.snapshot.scanCoverage) {
        coverages.push(result.snapshot.scanCoverage);
      }
      if (result.snapshot.nativeBalances) {
        nativeBalances.push(...result.snapshot.nativeBalances);
      }
    }
    this.scanCoverageState = mergeBalanceScanCoverage(chainIds, coverages);
    this.inventoryStatsState = mergeAgentWalletInventoryStatsOrUndefined(inventoryStats);
    throwFirstOperationalDiscoveryError(errors);
    if (successfulScannerCount === 0 && errors.length > 0) {
      throw errors[0];
    }
    return {
      balances: dedupeDustBalances(balances),
      ...(nativeBalancesAvailable ? { nativeBalances: dedupeNativeBalances(nativeBalances) } : {}),
      ...(this.inventoryStatsState ? { inventoryStats: { ...this.inventoryStatsState } } : {}),
      ...(this.scanCoverageState ? { scanCoverage: cloneBalanceScanCoverage(this.scanCoverageState)! } : {}),
    };
  }

  inventoryStats(): AgentWalletInventoryStats | undefined {
    if (this.inventoryStatsState) {
      return { ...this.inventoryStatsState };
    }
    const childStats = this.scanners
      .map((scanner) => scanner.inventoryStats?.())
      .filter((stats): stats is AgentWalletInventoryStats => stats !== undefined);
    const aggregate = mergeAgentWalletInventoryStatsOrUndefined(childStats);
    return aggregate ? { ...aggregate } : undefined;
  }
}

export class RpcNativeBalanceScanner implements BalanceScanner {
  private static readonly scanConcurrency = 2;
  private readonly env: NodeJS.ProcessEnv;
  private readonly clientFactory: (rpcUrl: string, chainId: number) => NativeBalanceRpcClient;
  private readonly nativePriceProvider: NativePriceProvider;
  private readonly chainIds: Set<number> | undefined;

  constructor(options: RpcNativeBalanceScannerOptions = {}) {
    this.env = options.env ?? process.env;
    this.clientFactory = options.clientFactory ?? defaultNativeBalanceRpcClient;
    this.nativePriceProvider = options.nativePriceProvider ?? defaultNativePriceProvider;
    this.chainIds = options.chainIds ? new Set(options.chainIds) : undefined;
  }

  async scan(): Promise<DustBalance[]> {
    return [];
  }

  async scanNativeBalances(
    account: HexAddress,
    chainIds: number[],
    options: BalanceScanOptions = {},
  ): Promise<NativeBalance[]> {
    const balances = await mapWithConcurrency(
      chainIds,
      RpcNativeBalanceScanner.scanConcurrency,
      async (chainId): Promise<NativeBalance | undefined> => {
        assertBalanceScanNotCancelled(options.signal);
        if (this.chainIds && !this.chainIds.has(chainId)) {
          return undefined;
        }
        const chain = supportedChainById(chainId);
        if (!chain) {
          return undefined;
        }
        const rpcUrl = safePrimaryReadonlyRpcUrl(this.env[chain.rpcUrlEnv], chain.rpcUrlEnv) ??
          chain.readonlyRpcFallbackUrl;
        const nativePriceUsd = await this.nativePriceUsd(chain);
        assertBalanceScanNotCancelled(options.signal);
        if (!rpcUrl || !nativePriceUsd || !isUnsignedPlainDecimal(nativePriceUsd)) {
          return undefined;
        }
        const balanceRaw = await this.clientFactory(rpcUrl, chainId).getBalance({ address: account });
        assertBalanceScanNotCancelled(options.signal);
        const amount = formatUnits(balanceRaw, 18);
        return {
          chainId,
          symbol: chain.nativeTokenSymbol,
          amount,
          usdValue: multiplyDecimalStrings(amount, nativePriceUsd),
          assetId: `eip155:${chainId}/slip44:${chain.nativeTokenSlip44}`,
          amountRaw: balanceRaw.toString(),
          nativePriceUsd,
        };
      },
      options.signal,
    );
    return balances.filter((balance): balance is NativeBalance => balance !== undefined);
  }

  private async nativePriceUsd(chain: NonNullable<ReturnType<typeof supportedChainById>>): Promise<string | undefined> {
    const envPrice = this.env[`SWEEP_DUST_NATIVE_PRICE_USD_${chain.nativeTokenSymbol}`]?.trim();
    if (envPrice) {
      return envPrice;
    }
    if (!chain.nativePriceCoingeckoId) {
      return undefined;
    }
    return this.nativePriceProvider.getNativePriceUsd({
      chainId: chain.chainId,
      symbol: chain.nativeTokenSymbol,
      coingeckoId: chain.nativePriceCoingeckoId,
    });
  }
}

export interface NativePriceEvidenceScannerOptions {
  env?: NodeJS.ProcessEnv;
  nativePriceProvider?: NativePriceProvider;
  chainIds?: number[];
}

export class NativePriceEvidenceScanner implements BalanceScanner {
  private readonly env: NodeJS.ProcessEnv;
  private readonly nativePriceProvider: NativePriceProvider;
  private readonly chainIds: Set<number> | undefined;

  constructor(options: NativePriceEvidenceScannerOptions = {}) {
    this.env = options.env ?? process.env;
    this.nativePriceProvider = options.nativePriceProvider ?? defaultNativePriceProvider;
    this.chainIds = options.chainIds ? new Set(options.chainIds) : undefined;
  }

  async scan(): Promise<DustBalance[]> {
    return [];
  }

  async scanNativeBalances(
    _account: HexAddress,
    chainIds: number[],
    options: BalanceScanOptions = {},
  ): Promise<NativeBalance[]> {
    const balances: NativeBalance[] = [];
    for (const chainId of chainIds) {
      assertBalanceScanNotCancelled(options.signal);
      if (this.chainIds && !this.chainIds.has(chainId)) {
        continue;
      }
      const chain = supportedChainById(chainId);
      if (!chain) {
        continue;
      }
      const nativePriceUsd = await this.nativePriceUsd(chain);
      assertBalanceScanNotCancelled(options.signal);
      if (!nativePriceUsd || !isUnsignedPlainDecimal(nativePriceUsd)) {
        continue;
      }
      balances.push({
        chainId,
        symbol: chain.nativeTokenSymbol,
        amount: "0",
        usdValue: "0",
        assetId: `eip155:${chainId}/slip44:${chain.nativeTokenSlip44}`,
        amountRaw: "0",
        nativePriceUsd,
      });
    }
    return balances;
  }

  private async nativePriceUsd(chain: NonNullable<ReturnType<typeof supportedChainById>>): Promise<string | undefined> {
    const envPrice = this.env[`SWEEP_DUST_NATIVE_PRICE_USD_${chain.nativeTokenSymbol}`]?.trim();
    if (envPrice) {
      return envPrice;
    }
    if (!chain.nativePriceCoingeckoId) {
      return undefined;
    }
    return this.nativePriceProvider.getNativePriceUsd({
      chainId: chain.chainId,
      symbol: chain.nativeTokenSymbol,
      coingeckoId: chain.nativePriceCoingeckoId,
    });
  }
}

interface AgentWalletTokenMetadataGateway {
  tokenAssets(assetIds: string[]): Promise<string>;
}

interface AgentWalletTokenMetadataResolverOptions extends AgentWalletTokenMetadataGateway {
  sharedDecimalsCache?: ReadOnlyMetadataTtlCache;
  metadataCacheTtlMs?: number;
  now?: () => number;
}

export class AgentWalletTokenMetadataResolver implements Erc20MetadataResolver {
  private readonly decimalsCache = new Map<string, Promise<number | undefined>>();
  private readonly agentWallet: AgentWalletTokenMetadataGateway;
  private readonly sharedDecimalsCache: ReadOnlyMetadataTtlCache | undefined;
  private readonly metadataCacheTtlMs: number;
  private readonly now: () => number;
  private static readonly batchSize = 32;
  private static readonly batchConcurrency = 2;

  constructor(options: AgentWalletTokenMetadataResolverOptions) {
    this.agentWallet = options;
    this.sharedDecimalsCache = options.sharedDecimalsCache;
    this.metadataCacheTtlMs = options.metadataCacheTtlMs ?? defaultMetadataCacheTtlMs;
    if (
      !Number.isSafeInteger(this.metadataCacheTtlMs) ||
      this.metadataCacheTtlMs <= 0 ||
      this.metadataCacheTtlMs > maxMetadataCacheTtlMs
    ) {
      throw new SweepDustError("Agent Wallet metadata cache TTL is invalid", "INVARIANT_FAILED", {
        field: "metadataCacheTtlMs",
      });
    }
    this.now = options.now ?? Date.now;
  }

  async prefetchTokenDecimals(inputs: Array<{ chainId: number; token: HexAddress }>): Promise<void> {
    const unique = new Map<string, { chainId: number; token: HexAddress; assetId: string }>();
    for (const input of inputs) {
      const cacheKey = metadataKey(input.chainId, input.token);
      if (this.decimalsCache.has(cacheKey)) {
        continue;
      }
      const shared = this.sharedDecimalsCache?.get(this.sharedCacheKey(input), this.now());
      if (shared) {
        this.decimalsCache.set(cacheKey, shared);
        continue;
      }
      unique.set(cacheKey, {
        ...input,
        assetId: agentWalletAssetId(input),
      });
    }
    const pending = [...unique.entries()];
    const batchWaveSize = AgentWalletTokenMetadataResolver.batchSize *
      AgentWalletTokenMetadataResolver.batchConcurrency;
    for (let offset = 0; offset < pending.length; offset += batchWaveSize) {
      const wave = Array.from(
        { length: AgentWalletTokenMetadataResolver.batchConcurrency },
        (_, batchIndex) => pending.slice(
          offset + batchIndex * AgentWalletTokenMetadataResolver.batchSize,
          offset + (batchIndex + 1) * AgentWalletTokenMetadataResolver.batchSize,
        ),
      ).filter((batch) => batch.length > 0);
      await Promise.all(wave.map(async (batch) => {
        const output = this.agentWallet.tokenAssets(batch.map(([, input]) => input.assetId))
          .catch(() => undefined);
        const reads = batch.map(([cacheKey, input]) => {
          const read = output.then((stdout) =>
            stdout === undefined ? undefined : agentWalletTokenDecimals(stdout, input.assetId)
          );
          this.decimalsCache.set(cacheKey, read);
          this.deleteLocalUnavailableDecimals(cacheKey, read);
          this.setSharedDecimalsCache(input, read);
          return read;
        });
        await Promise.all(reads);
      }));
    }
  }

  async tokenDecimals(input: { chainId: number; token: HexAddress }): Promise<number | undefined> {
    const cacheKey = metadataKey(input.chainId, input.token);
    const existing = this.decimalsCache.get(cacheKey);
    if (existing) {
      return existing;
    }
    const shared = this.sharedDecimalsCache?.get(this.sharedCacheKey(input), this.now());
    if (shared) {
      this.decimalsCache.set(cacheKey, shared);
      this.deleteLocalUnavailableDecimals(cacheKey, shared);
      return shared;
    }
    const pending = this.readTokenDecimals(input);
    this.decimalsCache.set(cacheKey, pending);
    this.deleteLocalUnavailableDecimals(cacheKey, pending);
    this.setSharedDecimalsCache(input, pending);
    return pending;
  }

  private sharedCacheKey(input: { chainId: number; token: HexAddress }): string {
    return `agent-wallet-token-assets-v1:${metadataKey(input.chainId, input.token)}`;
  }

  private setSharedDecimalsCache(
    input: { chainId: number; token: HexAddress },
    value: Promise<number | undefined>,
  ): void {
    if (!this.sharedDecimalsCache) {
      return;
    }
    const nowMs = this.now();
    const key = this.sharedCacheKey(input);
    this.sharedDecimalsCache.set(key, value, nowMs + this.metadataCacheTtlMs, nowMs);
    void value
      .then((decimals) => {
        if (decimals === undefined) {
          this.sharedDecimalsCache?.delete(key, value);
        }
      })
      .catch(() => this.sharedDecimalsCache?.delete(key, value));
  }

  private deleteLocalUnavailableDecimals(cacheKey: string, value: Promise<number | undefined>): void {
    void value
      .then((decimals) => {
        if (decimals === undefined && this.decimalsCache.get(cacheKey) === value) {
          this.decimalsCache.delete(cacheKey);
        }
      })
      .catch(() => {
        if (this.decimalsCache.get(cacheKey) === value) {
          this.decimalsCache.delete(cacheKey);
        }
      });
  }

  private async readTokenDecimals(input: { chainId: number; token: HexAddress }): Promise<number | undefined> {
    const assetId = agentWalletAssetId(input);
    try {
      return agentWalletTokenDecimals(await this.agentWallet.tokenAssets([assetId]), assetId);
    } catch {
      return undefined;
    }
  }
}

export class RpcErc20MetadataResolver implements Erc20MetadataResolver {
  private readonly env: NodeJS.ProcessEnv;
  private readonly clientFactory: (rpcUrl: string, chainId: number, timeoutMs: number) => Erc20MetadataRpcClient;
  private readonly timeoutMs: number;
  private readonly extraRpcBudgetMs: number;
  private readonly metadataProviderFetch: NonNullable<RpcErc20MetadataResolverOptions["metadataProviderFetch"]>;
  private readonly sharedDecimalsCache: ReadOnlyMetadataTtlCache | undefined;
  private readonly metadataCacheTtlMs: number;
  private readonly metadataCacheSourceVersion: string;
  private readonly now: () => number;
  private readonly decimalsCache = new Map<string, Promise<number | undefined>>();
  private readonly balanceRawInFlight = new Map<string, Promise<bigint | undefined>>();

  constructor(options: RpcErc20MetadataResolverOptions = {}) {
    this.env = options.env ?? process.env;
    this.clientFactory = options.clientFactory ?? defaultErc20MetadataRpcClient;
    this.timeoutMs = options.timeoutMs ?? metadataTimeoutMsFromEnv(this.env);
    this.extraRpcBudgetMs = metadataExtraRpcBudgetMsFromEnv(this.env, this.timeoutMs);
    this.metadataProviderFetch = options.metadataProviderFetch ?? fetchWithTimeout;
    this.sharedDecimalsCache = options.sharedDecimalsCache;
    this.metadataCacheTtlMs = options.metadataCacheTtlMs ?? defaultMetadataCacheTtlMs;
    if (
      !Number.isSafeInteger(this.metadataCacheTtlMs) ||
      this.metadataCacheTtlMs <= 0 ||
      this.metadataCacheTtlMs > maxMetadataCacheTtlMs
    ) {
      throw new SweepDustError("ERC-20 metadata cache TTL is invalid", "INVARIANT_FAILED", {
        field: "metadataCacheTtlMs",
      });
    }
    this.metadataCacheSourceVersion = options.metadataCacheSourceVersion ?? "erc20-metadata-v1";
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(this.metadataCacheSourceVersion)) {
      throw new SweepDustError("ERC-20 metadata cache source version is invalid", "INVARIANT_FAILED", {
        field: "metadataCacheSourceVersion",
      });
    }
    this.now = options.now ?? Date.now;
  }

  async tokenDecimals(input: { chainId: number; token: HexAddress }): Promise<number | undefined> {
    const cacheKey = metadataKey(input.chainId, input.token);
    const existing = this.decimalsCache.get(cacheKey);
    if (existing) {
      return existing;
    }
    const sharedCacheKey = this.sharedDecimalsCache ? this.sharedCacheKey(input) : undefined;
    const shared = sharedCacheKey ? this.sharedDecimalsCache?.get(sharedCacheKey, this.now()) : undefined;
    if (shared) {
      this.decimalsCache.set(cacheKey, shared);
      this.deleteLocalUnavailableDecimals(cacheKey, shared);
      return shared;
    }
    const pending = this.readTokenDecimals(input);
    this.decimalsCache.set(cacheKey, pending);
    this.deleteLocalUnavailableDecimals(cacheKey, pending);
    if (sharedCacheKey && this.sharedDecimalsCache) {
      const nowMs = this.now();
      this.sharedDecimalsCache.set(sharedCacheKey, pending, nowMs + this.metadataCacheTtlMs, nowMs);
      void pending
        .then((decimals) => {
          if (decimals === undefined) {
            this.sharedDecimalsCache?.delete(sharedCacheKey, pending);
          }
        })
        .catch(() => this.sharedDecimalsCache?.delete(sharedCacheKey, pending));
    }
    return pending;
  }

  private deleteLocalUnavailableDecimals(cacheKey: string, value: Promise<number | undefined>): void {
    void value
      .then((decimals) => {
        if (decimals === undefined && this.decimalsCache.get(cacheKey) === value) {
          this.decimalsCache.delete(cacheKey);
        }
      })
      .catch(() => {
        if (this.decimalsCache.get(cacheKey) === value) {
          this.decimalsCache.delete(cacheKey);
        }
      });
  }

  private sharedCacheKey(input: { chainId: number; token: HexAddress }): string {
    return `${metadataSourceFingerprint(this.env, input.chainId, this.metadataCacheSourceVersion)}:${metadataKey(input.chainId, input.token)}`;
  }

  async tokenBalanceRaw(input: {
    chainId: number;
    token: HexAddress;
    account: HexAddress;
  }): Promise<bigint | undefined> {
    const cacheKey = `${metadataKey(input.chainId, input.token)}:${input.account.toLowerCase()}`;
    const existing = this.balanceRawInFlight.get(cacheKey);
    if (existing) {
      return existing;
    }
    const pending = this.readTokenBalanceRaw(input);
    this.balanceRawInFlight.set(cacheKey, pending);
    try {
      return await pending;
    } finally {
      if (this.balanceRawInFlight.get(cacheKey) === pending) {
        this.balanceRawInFlight.delete(cacheKey);
      }
    }
  }

  private async readTokenDecimals(input: { chainId: number; token: HexAddress }): Promise<number | undefined> {
    const rpcDecimals = await this.readTokenDecimalsFromRpc(input);
    return rpcDecimals ?? await this.readTokenDecimalsFromMetadataProvider(input);
  }

  private async readTokenDecimalsFromRpc(input: { chainId: number; token: HexAddress }): Promise<number | undefined> {
    const chain = supportedChainById(input.chainId);
    if (!chain) {
      return undefined;
    }
    let extraBudgetStartedAt: number | undefined;
    for (const endpoint of readonlyRpcEndpointsForChain(this.env, chain)) {
      const readTimeoutMs = readTimeoutMsForEndpoint(
        endpoint,
        this.timeoutMs,
        this.extraRpcBudgetMs,
        extraBudgetStartedAt,
        this.now(),
      );
      if (readTimeoutMs === undefined) {
        break;
      }
      if (endpoint.extra && extraBudgetStartedAt === undefined) {
        extraBudgetStartedAt = this.now();
      }
      try {
        const read = await promiseWithTimeoutResult(
          this.clientFactory(endpoint.url, input.chainId, readTimeoutMs).readDecimals({ token: input.token }),
          readTimeoutMs,
        );
        const decimals = safeRpcTokenDecimals(read.value);
        if (decimals !== undefined) {
          return decimals;
        }
        if (endpoint.extra && read.timedOut) {
          break;
        }
      } catch {
        // Try the next read-only endpoint for the same chain.
      }
    }
    return undefined;
  }

  private async readTokenDecimalsFromMetadataProvider(input: { chainId: number; token: HexAddress }): Promise<number | undefined> {
    if (!allowsExternalTokenMetadataLookup(this.env)) {
      return undefined;
    }
    const network = geckoTerminalNetworkForChainId(input.chainId);
    if (!network) {
      return undefined;
    }
    const baseUrl = safeHttpsBaseUrl(
      this.env["SWEEP_DUST_GECKOTERMINAL_BASE_URL"],
      "https://api.geckoterminal.com/api/v2/",
      "SWEEP_DUST_GECKOTERMINAL_BASE_URL",
    );
    const url = new URL(`networks/${network}/tokens/${input.token}`, baseUrl);
    const value = await fetchJson(url, this.metadataProviderFetch, this.timeoutMs);
    return geckoTerminalTokenDecimals(value, input);
  }

  private async readTokenBalanceRaw(input: {
    chainId: number;
    token: HexAddress;
    account: HexAddress;
  }): Promise<bigint | undefined> {
    const chain = supportedChainById(input.chainId);
    if (!chain) {
      return undefined;
    }
    let extraBudgetStartedAt: number | undefined;
    const maxBalanceOfAttemptsPerEndpoint = 2;
    for (const endpoint of readonlyRpcEndpointsForChain(this.env, chain)) {
      const readTimeoutMs = readTimeoutMsForEndpoint(
        endpoint,
        this.timeoutMs,
        this.extraRpcBudgetMs,
        extraBudgetStartedAt,
        this.now(),
      );
      if (readTimeoutMs === undefined) {
        break;
      }
      if (endpoint.extra && extraBudgetStartedAt === undefined) {
        extraBudgetStartedAt = this.now();
      }
      for (let attempt = 0; attempt < maxBalanceOfAttemptsPerEndpoint; attempt += 1) {
        try {
          const client = this.clientFactory(endpoint.url, input.chainId, readTimeoutMs);
          if (!client.readBalanceOf) {
            break;
          }
          const read = await promiseWithTimeoutResult(
            client.readBalanceOf({ token: input.token, account: input.account }),
            readTimeoutMs,
          );
          const balanceRaw = safeRpcTokenBalanceRaw(read.value);
          if (balanceRaw !== undefined) {
            return balanceRaw;
          }
          if (read.timedOut) {
            break;
          }
          break;
        } catch {
          // Retry the same read-only endpoint once, then try the next endpoint.
        }
      }
    }
    return undefined;
  }
}

function boundedMetadataResolutionConcurrency(value: number | undefined): number {
  if (!Number.isSafeInteger(value) || value === undefined) {
    return 4;
  }
  return Math.min(8, Math.max(1, value));
}

async function mapWithConcurrency<Input, Output>(
  items: Input[],
  concurrency: number,
  mapper: (item: Input) => Promise<Output>,
  signal?: AbortSignal,
): Promise<Output[]> {
  assertBalanceScanNotCancelled(signal);
  const results = new Array<Output>(items.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < items.length) {
      assertBalanceScanNotCancelled(signal);
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index]!);
      assertBalanceScanNotCancelled(signal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function assertBalanceScanNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new SweepDustError("Preview was cancelled", "INVARIANT_FAILED", { stage: "preview_cancelled" });
  }
}

function agentWalletAssetId(input: { chainId: number; token: HexAddress }): string {
  return `eip155:${input.chainId}/erc20:${input.token.toLowerCase()}`;
}

function agentWalletTokenDecimals(stdout: string, expectedAssetId: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    const data = isRecord(parsed) && isRecord(parsed["data"]) ? parsed["data"] : parsed;
    const assets = isRecord(data) && Array.isArray(data["assets"]) ? data["assets"] : [];
    for (const asset of assets) {
      if (!isRecord(asset) || stringField(asset, "assetId")?.toLowerCase() !== expectedAssetId.toLowerCase()) {
        continue;
      }
      return discoveryDecimalsField(asset["decimals"]);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function allowsExternalTokenMetadataLookup(env: NodeJS.ProcessEnv): boolean {
  const metadataLookupAllowed =
    env["SWEEP_DUST_ERC20_METADATA_AUTO"]?.trim().toLowerCase() === "true" &&
    env["SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT"] === "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS";
  const adaptiveLookupAllowed =
    env["SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO"]?.trim().toLowerCase() === "true" &&
    env["SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT"] === "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS";
  return metadataLookupAllowed || adaptiveLookupAllowed;
}

export class ReadOnlyErc20DiscoveryScanner implements BalanceScanner {
  private readonly metadataByToken: Map<string, TokenMetadata>;
  private scanCoverageState: BalanceScanCoverage | undefined;

  constructor(private readonly options: ReadOnlyErc20DiscoveryScannerOptions) {
    this.metadataByToken = new Map(
      options.tokenRegistry.map((metadata) => [metadataKey(metadata.chainId, metadata.token), metadata]),
    );
  }

  async scan(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions = {},
  ): Promise<DustBalance[]> {
    assertBalanceScanNotCancelled(options.signal);
    const requestedChainIds = uniqueChainIds(chainIds);
    try {
      const discovery = await this.options.provider.discoverErc20Balances({
        account,
        chainIds,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      assertBalanceScanNotCancelled(options.signal);
      const completedChainIds = uniqueChainIds(discovery.completedChainIds)
        .filter((chainId) => requestedChainIds.includes(chainId));
      if (
        completedChainIds.length !== uniqueChainIds(discovery.completedChainIds).length ||
        discovery.records.some((record) => !completedChainIds.includes(record.chainId))
      ) {
        throw new SweepDustError("ERC-20 discovery provider returned inconsistent chain coverage", "INVARIANT_FAILED");
      }
      const balances = await mapWithConcurrency(
        discovery.records.filter((record) => chainIds.includes(record.chainId)),
        boundedMetadataResolutionConcurrency(this.options.metadataResolutionConcurrency),
        (record) => this.recordToDustBalance(record, account, maxDustUsdPerToken),
        options.signal,
      );
      const failedChainIds = requestedChainIds.filter((chainId) => !completedChainIds.includes(chainId));
      this.scanCoverageState = balanceScanCoverage(requestedChainIds, completedChainIds, failedChainIds, []);
      return balances.flat();
    } catch (error) {
      this.scanCoverageState = balanceScanCoverage(requestedChainIds, [], requestedChainIds, []);
      throw error;
    }
  }

  scanCoverage(): BalanceScanCoverage | undefined {
    return cloneBalanceScanCoverage(this.scanCoverageState);
  }

  private async recordToDustBalance(
    record: ReadOnlyErc20DiscoveryRecord,
    account: HexAddress,
    maxDustUsdPerToken: UsdAmountString,
  ): Promise<DustBalance[]> {
    assertReadOnlyDiscoveryRecord(record);
    const metadata = this.metadataByToken.get(metadataKey(record.chainId, record.token));
    const amount = record.amount;
    const usdValue = record.usdValue;
    if (!isUnsignedPlainDecimal(amount) || !isUnsignedPlainDecimal(usdValue)) {
      return [];
    }
    const amountRaw = safeDiscoveryAmountRaw(record.amountRaw);
    const hasPositiveBalance = isPositiveDecimal(amount) || (amountRaw ?? 0n) > 0n;
    const isDust = hasPositiveBalance && compareDecimalStrings(usdValue, maxDustUsdPerToken) <= 0;
    if (!isDust) {
      return [];
    }
    if (!metadata) {
      const token = record.token.toLowerCase() as HexAddress;
      const decimals = safeDiscoveryDecimals(record.decimals) ?? await resolveDiscoveryTokenDecimals(
        record.chainId,
        token,
        this.options.erc20MetadataResolver,
      );
      const rawResolution: RawBalanceResolution = amountRaw !== undefined
        ? decimals === undefined
          ? { balanceRaw: amountRaw, rawBalanceState: "unavailable", rawBalanceUnavailableReason: "decimals_unavailable" }
          : { balanceRaw: amountRaw, rawBalanceState: "resolved" }
        : await resolveDiscoveryTokenBalanceRaw(
          { chainId: record.chainId, token, amount },
          decimals,
          this.options.erc20MetadataResolver,
          account,
        );
      return [
        {
          chainId: record.chainId,
          token,
          symbol: safeUnknownTokenSymbol(record.symbol),
          decimals: decimals ?? 0,
          balanceRaw: rawResolution.balanceRaw,
          ...rawBalanceStateField(rawResolution),
          executionEvidenceState: "unverified",
          executionEvidenceUnavailableReason: "discovery_valuation_unverified",
          humanAmount: exactHumanAmount(rawResolution, decimals, amount),
          usdValue,
          isDust,
        },
      ];
    }
    const rawResolution = amountRaw !== undefined
      ? { balanceRaw: amountRaw, rawBalanceState: "resolved" as const }
      : await resolveDiscoveryTokenBalanceRaw(
        { chainId: record.chainId, token: metadata.token, amount },
        metadata.decimals,
        this.options.erc20MetadataResolver,
        account,
      );
    return [
      {
        chainId: metadata.chainId,
        token: metadata.token,
        symbol: metadata.symbol,
        decimals: metadata.decimals,
        balanceRaw: rawResolution.balanceRaw,
        ...rawBalanceStateField(rawResolution),
        executionEvidenceState: "unverified",
        executionEvidenceUnavailableReason: "discovery_valuation_unverified",
        humanAmount: exactHumanAmount(rawResolution, metadata.decimals, amount),
        usdValue,
        isDust,
      },
    ];
  }
}

async function resolveDiscoveryTokenDecimals(
  chainId: number,
  token: HexAddress,
  erc20MetadataResolver?: Erc20MetadataResolver,
): Promise<number | undefined> {
  try {
    return await erc20MetadataResolver?.tokenDecimals({ chainId, token });
  } catch {
    return undefined;
  }
}

async function resolveDiscoveryTokenBalanceRaw(
  token: Pick<ParsedAgentWalletBalanceToken, "chainId" | "token" | "amount">,
  decimals: number | undefined,
  erc20MetadataResolver?: Erc20MetadataResolver,
  account?: HexAddress,
): Promise<RawBalanceResolution> {
  if (!account || !erc20MetadataResolver?.tokenBalanceRaw) {
    return unavailableUnknownRawResolution(decimals, "metadata_resolver_unavailable");
  }
  try {
    const resolved = await erc20MetadataResolver.tokenBalanceRaw({
      chainId: token.chainId,
      token: token.token,
      account,
    });
    if (resolved === undefined) {
      return unavailableUnknownRawResolution(decimals, "balance_of_unavailable");
    }
    return decimals === undefined
      ? { balanceRaw: resolved, rawBalanceState: "unavailable", rawBalanceUnavailableReason: "decimals_unavailable" }
      : { balanceRaw: resolved, rawBalanceState: "resolved" };
  } catch {
    return unavailableUnknownRawResolution(decimals, "balance_of_unavailable");
  }
}

export class StaticDemoScanner implements BalanceScanner {
  async tokenBalanceRaw(): Promise<bigint> {
    return 0n;
  }

  async scan(
    _account: HexAddress,
    chainIds: number[],
    _maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions = {},
  ): Promise<DustBalance[]> {
    assertBalanceScanNotCancelled(options.signal);
    const balances: DustBalance[] = [
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
        balanceRaw: 250_000_000_000_000_000_000n,
        humanAmount: "250",
        usdValue: "2",
        isDust: true,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
        balanceRaw: 4_000_000_000_000_000_000n,
        humanAmount: "4",
        usdValue: "4",
        isDust: true,
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        symbol: "USDC",
        decimals: 6,
        balanceRaw: 1_250_000n,
        humanAmount: "1.25",
        usdValue: "1.25",
        isDust: true,
      },
      {
        chainId: 10,
        token: "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
        symbol: "USDC",
        decimals: 6,
        balanceRaw: 900_000n,
        humanAmount: "0.9",
        usdValue: "0.90",
        isDust: true,
      },
      {
        chainId: 137,
        token: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
        symbol: "USDC",
        decimals: 6,
        balanceRaw: 750_000n,
        humanAmount: "0.75",
        usdValue: "0.75",
        isDust: true,
      },
    ];

    return balances.filter((balance) => chainIds.includes(balance.chainId));
  }

  async scanNativeBalances(
    _account: HexAddress,
    chainIds: number[],
    options: BalanceScanOptions = {},
  ): Promise<NativeBalance[]> {
    assertBalanceScanNotCancelled(options.signal);
    return chainIds.map((chainId) => {
      const chain = supportedChainById(chainId);
      return {
        chainId,
        symbol: chain?.nativeTokenSymbol ?? "ETH",
        amount: "0.01",
        usdValue: "20",
        assetId: `eip155:${chainId}/slip44:${chain?.nativeTokenSlip44 ?? "60"}`,
      };
    });
  }
}

export interface ParsedAgentWalletBalanceToken {
  chainId: number;
  token: HexAddress;
  symbol: string;
  amount: string;
  usdValue: string;
  assetId: string;
  name: string;
  type: string;
  decimals?: number;
  amountRaw?: string;
  valuationState?: "unavailable";
}

type RawBalanceState = "resolved" | "unavailable";

interface RawBalanceResolution {
  balanceRaw: bigint;
  rawBalanceState: RawBalanceState;
  rawBalanceUnavailableReason?: RawBalanceUnavailableReason;
}

export class AgentWalletBalanceScanner implements BalanceScanner {
  private readonly metadataByToken: Map<string, TokenMetadata>;
  private readonly balanceDiscoveryChainIds: Set<number>;
  private readonly nativeBalanceDiscoveryChainIds: Set<number>;
  private readonly exactBalanceReadsInFlight = new Map<string, Promise<ParsedAgentWalletBalanceToken[]>>();
  private inventoryStatsState: AgentWalletInventoryStats = emptyAgentWalletInventoryStats();
  private scanCoverageState: BalanceScanCoverage | undefined;

  constructor(
    private readonly agentWallet: AgentWalletBalanceGateway & Pick<AgentWalletStatusGateway, "walletAddress">,
    metadataRegistry: TokenMetadata[],
    balanceDiscoveryChainIds: number[] = METAMASK_AGENT_WALLET_BALANCE_CHAIN_IDS,
    private readonly erc20MetadataResolver?: Erc20MetadataResolver,
    private readonly fallbackConcurrency = 4,
    private readonly metadataResolutionConcurrency = 4,
    nativeBalanceDiscoveryChainIds: number[] = balanceDiscoveryChainIds,
  ) {
    if (typeof this.agentWallet.walletAddress !== "function") {
      throw new SweepDustError(
        "MetaMask Agent Wallet balance account binding is unavailable",
        "INVARIANT_FAILED",
        { stage: "balance_account_binding" },
      );
    }
    this.metadataByToken = new Map(
      metadataRegistry.map((metadata) => [metadataKey(metadata.chainId, metadata.token), metadata]),
    );
    this.balanceDiscoveryChainIds = new Set(balanceDiscoveryChainIds);
    this.nativeBalanceDiscoveryChainIds = new Set(nativeBalanceDiscoveryChainIds);
  }

  async tokenBalanceRaw(input: {
    chainId: number;
    token: HexAddress;
    account: HexAddress;
  }): Promise<bigint | undefined> {
    if (!this.balanceDiscoveryChainIds.has(input.chainId)) {
      return undefined;
    }
    const matches = (await this.readExactAgentWalletBalanceSnapshot(input.account, input.chainId)).filter((entry) =>
      entry.type === "erc20" &&
      entry.chainId === input.chainId &&
      entry.token.toLowerCase() === input.token.toLowerCase()
    );
    if (matches.length !== 1) {
      return undefined;
    }
    return safeDiscoveryAmountRaw(matches[0]!.amountRaw);
  }

  async scan(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions = {},
  ): Promise<DustBalance[]> {
    return (await this.scanSnapshot(account, chainIds, maxDustUsdPerToken, options)).balances;
  }

  async scanSnapshot(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions = {},
  ): Promise<BalanceScanSnapshot> {
    assertBalanceScanNotCancelled(options.signal);
    const requestedChainIds = uniqueChainIds(chainIds);
    let readableChainIds: number[];
    try {
      readableChainIds = this.agentWalletReadableChainIds(chainIds, "erc20");
    } catch (error) {
      this.publishScanSnapshot({
        balances: [],
        inventoryStats: emptyAgentWalletInventoryStats(),
        scanCoverage: balanceScanCoverage(requestedChainIds, [], [], requestedChainIds),
      });
      throw error;
    }
    const uncoveredChainIds = requestedChainIds.filter((chainId) => !readableChainIds.includes(chainId));
    for (const chainId of uncoveredChainIds) {
      emitBalanceScanChainProgress(options, chainId, "uncovered");
    }
    try {
      const snapshot = await this.scanChainGroup(account, readableChainIds, maxDustUsdPerToken, options);
      for (const chainId of readableChainIds) {
        emitBalanceScanChainProgress(options, chainId, "completed");
      }
      return this.publishScanSnapshot({
        ...snapshot,
        scanCoverage: balanceScanCoverage(requestedChainIds, readableChainIds, [], uncoveredChainIds),
      });
    } catch (error) {
      assertBalanceScanNotCancelled(options.signal);
      if (isBalanceAccountBindingError(error)) {
        throw error;
      }
      if (readableChainIds.length <= 1) {
        for (const chainId of readableChainIds) {
          emitBalanceScanChainProgress(options, chainId, "failed");
        }
        this.publishScanSnapshot({
          balances: [],
          inventoryStats: emptyAgentWalletInventoryStats(),
          scanCoverage: balanceScanCoverage(requestedChainIds, [], readableChainIds, uncoveredChainIds),
        });
        throw error;
      }
      return this.scanErc20ChainsIndividually(
        account,
        requestedChainIds,
        readableChainIds,
        uncoveredChainIds,
        maxDustUsdPerToken,
        options,
      );
    }
  }

  private async scanErc20ChainsIndividually(
    account: HexAddress,
    requestedChainIds: number[],
    readableChainIds: number[],
    uncoveredChainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions,
  ): Promise<BalanceScanSnapshot> {
    const outcomes = await mapWithConcurrency(
      readableChainIds,
      boundedAgentWalletFallbackConcurrency(this.fallbackConcurrency),
      async (chainId) => {
        try {
          const snapshot = await this.scanChainGroup(account, [chainId], maxDustUsdPerToken, options);
          emitBalanceScanChainProgress(options, chainId, "completed");
          return { chainId, snapshot };
        } catch (error) {
          assertBalanceScanNotCancelled(options.signal);
          if (isBalanceAccountBindingError(error)) {
            throw error;
          }
          emitBalanceScanChainProgress(options, chainId, "failed");
          return { chainId, snapshot: undefined };
        }
      },
      options.signal,
    );
    const successful = outcomes.filter(
      (outcome): outcome is { chainId: number; snapshot: BalanceScanSnapshot } =>
        outcome.snapshot !== undefined,
    );
    const balances = successful.flatMap((outcome) => outcome.snapshot.balances);
    const failedChainIds = outcomes.filter((outcome) => !outcome.snapshot).map((outcome) => outcome.chainId);
    const completedChainIds = successful.map((outcome) => outcome.chainId);
    if (balances.length === 0 && failedChainIds.length === readableChainIds.length) {
      throw new SweepDustError(
        "MetaMask Agent Wallet balance scan failed for every selected chain",
        "AGENT_WALLET_COMMAND_FAILED",
        { failedChainIds },
      );
    }
    return this.publishScanSnapshot({
      balances,
      inventoryStats: mergeAgentWalletInventoryStats(successful.map((outcome) => outcome.snapshot.inventoryStats)),
      scanCoverage: balanceScanCoverage(requestedChainIds, completedChainIds, failedChainIds, uncoveredChainIds),
    });
  }

  async scanInventory(
    account: HexAddress,
    chainIds: number[],
    nativeChainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions = {},
  ): Promise<BalanceInventorySnapshot> {
    assertBalanceScanNotCancelled(options.signal);
    const requestedChainIds = uniqueChainIds(chainIds);
    const erc20ChainIds = this.agentWalletReadableChainIds(chainIds, "erc20");
    const readableNativeChainIds = nativeChainIds.filter((chainId) => this.nativeBalanceDiscoveryChainIds.has(chainId));
    const queryChainIds = [...new Set([...erc20ChainIds, ...readableNativeChainIds])];
    const uncoveredChainIds = requestedChainIds.filter((chainId) => !erc20ChainIds.includes(chainId));
    for (const chainId of uncoveredChainIds) {
      emitBalanceScanChainProgress(options, chainId, "uncovered");
    }
    try {
      const snapshot = await this.scanInventoryChainGroup(
        account,
        queryChainIds,
        erc20ChainIds,
        readableNativeChainIds,
        maxDustUsdPerToken,
        options,
      );
      for (const chainId of erc20ChainIds) {
        emitBalanceScanChainProgress(options, chainId, "completed");
      }
      return this.publishScanSnapshot({
        ...snapshot,
        scanCoverage: balanceScanCoverage(requestedChainIds, erc20ChainIds, [], uncoveredChainIds),
      });
    } catch (error) {
      assertBalanceScanNotCancelled(options.signal);
      if (isBalanceAccountBindingError(error)) {
        throw error;
      }
      if (queryChainIds.length <= 1) {
        for (const chainId of erc20ChainIds) {
          emitBalanceScanChainProgress(options, chainId, "failed");
        }
        this.publishScanSnapshot({
          balances: [],
          inventoryStats: emptyAgentWalletInventoryStats(),
          scanCoverage: balanceScanCoverage(requestedChainIds, [], erc20ChainIds, uncoveredChainIds),
        });
        throw error;
      }
      const outcomes = await mapWithConcurrency(
        queryChainIds,
        boundedAgentWalletFallbackConcurrency(this.fallbackConcurrency),
        async (chainId) => {
          try {
            const outcome = {
              chainId,
              snapshot: await this.scanInventoryChainGroup(
                account,
                [chainId],
                erc20ChainIds.includes(chainId) ? [chainId] : [],
                readableNativeChainIds.includes(chainId) ? [chainId] : [],
                maxDustUsdPerToken,
                options,
              ),
            };
            if (erc20ChainIds.includes(chainId)) {
              emitBalanceScanChainProgress(options, chainId, "completed");
            }
            return outcome;
          } catch (error) {
            assertBalanceScanNotCancelled(options.signal);
            if (isBalanceAccountBindingError(error)) {
              throw error;
            }
            if (erc20ChainIds.includes(chainId)) {
              emitBalanceScanChainProgress(options, chainId, "failed");
            }
            return undefined;
          }
        },
        options.signal,
      );
      const successful = outcomes.filter(
        (outcome): outcome is { chainId: number; snapshot: BalanceInventorySnapshot } => outcome !== undefined,
      );
      const completedChainIds = successful
        .map((outcome) => outcome.chainId)
        .filter((chainId) => erc20ChainIds.includes(chainId));
      const failedChainIds = erc20ChainIds.filter((chainId) => !completedChainIds.includes(chainId));
      if (successful.length === 0) {
        throw new SweepDustError(
          "MetaMask Agent Wallet balance scan failed for every selected chain",
          "AGENT_WALLET_COMMAND_FAILED",
          { failedChainIds: queryChainIds },
        );
      }
      return this.publishScanSnapshot({
        balances: successful.flatMap((outcome) => outcome.snapshot.balances),
        nativeBalances: successful.flatMap((outcome) => outcome.snapshot.nativeBalances ?? []),
        inventoryStats: mergeAgentWalletInventoryStats(
          successful.map((outcome) => outcome.snapshot.inventoryStats),
        ),
        scanCoverage: balanceScanCoverage(requestedChainIds, completedChainIds, failedChainIds, uncoveredChainIds),
      });
    }
  }

  private async scanInventoryChainGroup(
    account: HexAddress,
    queryChainIds: number[],
    erc20ChainIds: number[],
    nativeChainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions,
  ): Promise<BalanceInventorySnapshot> {
    const stdout = await this.readBoundAgentWalletBalance(
      account,
      queryChainIds,
      options,
    );
    assertBalanceScanNotCancelled(options.signal);
    assertAgentWalletBalanceOutputSucceeded(stdout);
    assertAgentWalletBalanceOutputRecognized(stdout);
    const parsedTokens = parseAgentWalletBalanceOutput(stdout);
    const parsedNativeBalances = parseAgentWalletNativeBalances(stdout);
    const inventoryStats = emptyAgentWalletInventoryStats();
    this.addErc20InventoryStats(inventoryStats, parsedTokens, erc20ChainIds);
    this.addNativeInventoryStats(inventoryStats, parsedNativeBalances, nativeChainIds);
    if (options.rawBalanceResolution !== "curated-only") {
      await this.prefetchUnknownTokenDecimals(parsedTokens, erc20ChainIds);
    }
    const balances = await mapWithConcurrency(
      parsedTokens.filter((entry) => erc20ChainIds.includes(entry.chainId) && entry.type === "erc20"),
      boundedMetadataResolutionConcurrency(this.metadataResolutionConcurrency),
      (token) => this.parsedTokenToDustBalances(
        token,
        maxDustUsdPerToken,
        account,
        options.rawBalanceResolution ?? "required",
      ),
      options.signal,
    );
    return {
      balances: balances.flat(),
      inventoryStats,
      nativeBalances: parsedNativeBalances
        .filter((balance) => nativeChainIds.includes(balance.chainId))
        .map((balance) => {
          assertSafeNativeBalanceValues(balance);
          return balance;
        }),
    };
  }

  private async scanChainGroup(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: UsdAmountString,
    options: BalanceScanOptions,
  ): Promise<BalanceScanSnapshot> {
    const stdout = await this.readBoundAgentWalletBalance(
      account,
      chainIds,
      options,
    );
    assertBalanceScanNotCancelled(options.signal);
    assertAgentWalletBalanceOutputSucceeded(stdout);
    assertAgentWalletBalanceOutputRecognized(stdout);
    const parsed = parseAgentWalletBalanceOutput(stdout);
    const inventoryStats = emptyAgentWalletInventoryStats();
    this.addErc20InventoryStats(inventoryStats, parsed, chainIds);
    if (options.rawBalanceResolution !== "curated-only") {
      await this.prefetchUnknownTokenDecimals(parsed, chainIds);
    }
    const balances = await mapWithConcurrency(
      parsed.filter((entry) => chainIds.includes(entry.chainId) && entry.type === "erc20"),
      boundedMetadataResolutionConcurrency(this.metadataResolutionConcurrency),
      (token) => this.parsedTokenToDustBalances(
        token,
        maxDustUsdPerToken,
        account,
        options.rawBalanceResolution ?? "required",
      ),
      options.signal,
    );
    return { balances: balances.flat(), inventoryStats };
  }

  private async prefetchUnknownTokenDecimals(
    parsed: ParsedAgentWalletBalanceToken[],
    chainIds: number[],
  ): Promise<void> {
    if (!this.erc20MetadataResolver?.prefetchTokenDecimals) {
      return;
    }
    const inputs = new Map<string, { chainId: number; token: HexAddress }>();
    for (const token of parsed) {
      if (
        token.type !== "erc20" ||
        token.decimals !== undefined ||
        !chainIds.includes(token.chainId) ||
        this.metadataByToken.has(metadataKey(token.chainId, token.token))
      ) {
        continue;
      }
      inputs.set(metadataKey(token.chainId, token.token), {
        chainId: token.chainId,
        token: token.token,
      });
    }
    await this.erc20MetadataResolver.prefetchTokenDecimals([...inputs.values()]);
  }

  private async parsedTokenToDustBalances(
    token: ParsedAgentWalletBalanceToken,
    maxDustUsdPerToken: UsdAmountString,
    account: HexAddress,
    rawBalanceResolution: NonNullable<BalanceScanOptions["rawBalanceResolution"]>,
  ): Promise<DustBalance[]> {
    const metadata = this.metadataByToken.get(metadataKey(token.chainId, token.token));
    if (!metadata) {
      return unknownDustBalance(
        token,
        maxDustUsdPerToken,
        rawBalanceResolution === "curated-only" ? undefined : this.erc20MetadataResolver,
        account,
        rawBalanceResolution === "required",
      );
    }

    assertSafeAgentWalletTokenValues(token);
    const amountRaw = safeDiscoveryAmountRaw(token.amountRaw);
    const hasPositiveBalance = isPositiveDecimal(token.amount) || (amountRaw ?? 0n) > 0n;
    const isDust = hasPositiveBalance && compareDecimalStrings(token.usdValue, maxDustUsdPerToken) <= 0;

    if (!isDust) {
      return [];
    }

    const rawResolution: RawBalanceResolution = amountRaw !== undefined
      ? { balanceRaw: amountRaw, rawBalanceState: "resolved" }
      : rawBalanceResolution !== "deferred"
        ? await resolveKnownTokenBalanceRaw(
          token,
          this.erc20MetadataResolver,
          account,
        )
        : deferredRawBalanceResolution();

    return [{
      chainId: token.chainId,
      token: metadata.token,
      symbol: metadata.symbol,
      decimals: metadata.decimals,
      balanceRaw: rawResolution.balanceRaw,
      ...rawBalanceStateField(rawResolution),
      humanAmount: exactHumanAmount(rawResolution, metadata.decimals, token.amount),
      usdValue: token.usdValue,
      ...agentWalletValuationEvidenceField(token),
      isDust,
    }];
  }

  async scanNativeBalances(
    account: HexAddress,
    chainIds: number[],
    options: BalanceScanOptions = {},
  ): Promise<NativeBalance[]> {
    assertBalanceScanNotCancelled(options.signal);
    const readableChainIds = chainIds.filter((chainId) => this.nativeBalanceDiscoveryChainIds.has(chainId));
    if (readableChainIds.length === 0) {
      return [];
    }
    try {
      return await this.scanNativeBalanceGroup(account, readableChainIds, options);
    } catch (error) {
      assertBalanceScanNotCancelled(options.signal);
      if (readableChainIds.length <= 1) {
        throw error;
      }
      const outcomes = await mapWithConcurrency(
        readableChainIds,
        boundedAgentWalletFallbackConcurrency(this.fallbackConcurrency),
        async (chainId) => {
          try {
            return { chainId, balances: await this.scanNativeBalanceGroup(account, [chainId], options) };
          } catch {
            assertBalanceScanNotCancelled(options.signal);
            return { chainId, balances: undefined };
          }
        },
        options.signal,
      );
      const balances = outcomes.flatMap((outcome) => outcome.balances ?? []);
      const failedChainIds = outcomes.filter((outcome) => !outcome.balances).map((outcome) => outcome.chainId);
      if (balances.length === 0 && failedChainIds.length === readableChainIds.length) {
        throw new SweepDustError(
          "MetaMask Agent Wallet native balance scan failed for every selected chain",
          "AGENT_WALLET_COMMAND_FAILED",
          { failedChainIds },
        );
      }
      return balances;
    }
  }

  inventoryStats(): AgentWalletInventoryStats {
    return { ...this.inventoryStatsState };
  }

  scanCoverage(): BalanceScanCoverage | undefined {
    return cloneBalanceScanCoverage(this.scanCoverageState);
  }

  private publishScanSnapshot<T extends BalanceScanSnapshot>(snapshot: T): T {
    this.inventoryStatsState = snapshot.inventoryStats
      ? { ...snapshot.inventoryStats }
      : emptyAgentWalletInventoryStats();
    this.scanCoverageState = cloneBalanceScanCoverage(snapshot.scanCoverage);
    return snapshot;
  }

  private addErc20InventoryStats(
    stats: AgentWalletInventoryStats,
    parsed: ParsedAgentWalletBalanceToken[],
    chainIds: number[],
  ): void {
    stats.agentWalletErc20Count += parsed.filter((entry) =>
      chainIds.includes(entry.chainId) && entry.type === "erc20"
    ).length;
    stats.agentWalletInventoryCount = stats.agentWalletErc20Count + stats.agentWalletNativeCount;
  }

  private addNativeInventoryStats(
    stats: AgentWalletInventoryStats,
    parsed: NativeBalance[],
    chainIds: number[],
  ): void {
    stats.agentWalletNativeCount += parsed.filter((entry) => chainIds.includes(entry.chainId)).length;
    stats.agentWalletInventoryCount = stats.agentWalletErc20Count + stats.agentWalletNativeCount;
  }

  private agentWalletReadableChainIds(chainIds: number[], assetClass: "erc20" | "native"): number[] {
    const discoveryChainIds = assetClass === "native"
      ? this.nativeBalanceDiscoveryChainIds
      : this.balanceDiscoveryChainIds;
    const readableChainIds = chainIds.filter((chainId) => discoveryChainIds.has(chainId));
    if (readableChainIds.length > 0) {
      return readableChainIds;
    }
    throw new SweepDustError(
      `No selected ${assetClass} chains are covered by MetaMask Agent Wallet balance discovery`,
      "AGENT_WALLET_COMMAND_FAILED",
      { selectedChainIds: chainIds },
    );
  }

  private async assertRequestedAccount(account: HexAddress, signal?: AbortSignal): Promise<void> {
    const activeAccount = await this.agentWallet.walletAddress(signal ? { signal } : undefined);
    assertBalanceScanNotCancelled(signal);
    if (activeAccount.toLowerCase() !== account.toLowerCase()) {
      throw new SweepDustError(
        "MetaMask Agent Wallet balance account does not match the requested scan account",
        "INVARIANT_FAILED",
        { stage: "balance_account_binding" },
      );
    }
  }

  private async readBoundAgentWalletBalance(
    account: HexAddress,
    chainIds: number[],
    options: BalanceScanOptions = {},
  ): Promise<string> {
    await this.assertRequestedAccount(account, options.signal);
    const stdout = await this.agentWallet.walletBalance(
      chainIds,
      "usd",
      options.signal ? { signal: options.signal } : undefined,
    );
    assertBalanceScanNotCancelled(options.signal);
    await this.assertRequestedAccount(account, options.signal);
    return stdout;
  }

  private async readExactAgentWalletBalanceSnapshot(
    account: HexAddress,
    chainId: number,
  ): Promise<ParsedAgentWalletBalanceToken[]> {
    const key = `${account.toLowerCase()}:${chainId}`;
    const existing = this.exactBalanceReadsInFlight.get(key);
    if (existing) {
      return existing;
    }
    const pending = (async () => {
      const stdout = await this.readBoundAgentWalletBalance(account, [chainId]);
      assertAgentWalletBalanceOutputSucceeded(stdout);
      assertAgentWalletBalanceOutputRecognized(stdout);
      return parseAgentWalletBalanceOutput(stdout);
    })();
    this.exactBalanceReadsInFlight.set(key, pending);
    try {
      return await pending;
    } finally {
      if (this.exactBalanceReadsInFlight.get(key) === pending) {
        this.exactBalanceReadsInFlight.delete(key);
      }
    }
  }

  private async scanNativeBalanceGroup(
    account: HexAddress,
    chainIds: number[],
    options: BalanceScanOptions,
  ): Promise<NativeBalance[]> {
    const stdout = await this.readBoundAgentWalletBalance(
      account,
      chainIds,
      options,
    );
    assertBalanceScanNotCancelled(options.signal);
    assertAgentWalletBalanceOutputSucceeded(stdout);
    assertAgentWalletBalanceOutputRecognized(stdout);
    const parsed = parseAgentWalletNativeBalances(stdout);
    this.addNativeInventoryStats(this.inventoryStatsState, parsed, chainIds);
    return parsed
      .filter((balance) => chainIds.includes(balance.chainId))
      .map((balance) => {
        assertSafeNativeBalanceValues(balance);
        return balance;
      });
  }
}

function isBalanceAccountBindingError(error: unknown): error is SweepDustError {
  return error instanceof SweepDustError &&
    error.code === "INVARIANT_FAILED" &&
    error.details["stage"] === "balance_account_binding";
}

function boundedAgentWalletFallbackConcurrency(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(4, Math.max(1, value)) : 4;
}

function emitBalanceScanChainProgress(
  options: BalanceScanOptions,
  chainId: number,
  status: "completed" | "failed" | "uncovered",
): void {
  try {
    options.onChainProgress?.({ chainId, status });
  } catch {
    // Progress observers cannot change read-only scan behavior.
  }
}

function emptyAgentWalletInventoryStats(): AgentWalletInventoryStats {
  return {
    agentWalletInventoryCount: 0,
    agentWalletErc20Count: 0,
    agentWalletNativeCount: 0,
  };
}

function mergeAgentWalletInventoryStats(
  values: Array<AgentWalletInventoryStats | undefined>,
): AgentWalletInventoryStats {
  const merged = emptyAgentWalletInventoryStats();
  for (const value of values) {
    if (!value) {
      continue;
    }
    merged.agentWalletErc20Count += value.agentWalletErc20Count;
    merged.agentWalletNativeCount += value.agentWalletNativeCount;
  }
  merged.agentWalletInventoryCount = merged.agentWalletErc20Count + merged.agentWalletNativeCount;
  return merged;
}

function mergeAgentWalletInventoryStatsOrUndefined(
  values: AgentWalletInventoryStats[],
): AgentWalletInventoryStats | undefined {
  return values.length > 0 ? mergeAgentWalletInventoryStats(values) : undefined;
}

function mergeBalanceScanCoverage(
  requestedChainIds: number[],
  coverages: BalanceScanCoverage[],
): BalanceScanCoverage | undefined {
  if (coverages.length === 0) {
    return undefined;
  }
  const requested = uniqueChainIds(requestedChainIds);
  const completed = new Set(coverages.flatMap((coverage) => coverage.completedChainIds));
  const failed = new Set(coverages.flatMap((coverage) => coverage.failedChainIds));
  const completedChainIds = requested.filter((chainId) => completed.has(chainId));
  const failedChainIds = requested.filter((chainId) => !completed.has(chainId) && failed.has(chainId));
  const uncoveredChainIds = requested.filter(
    (chainId) => !completed.has(chainId) && !failed.has(chainId),
  );
  return balanceScanCoverage(requested, completedChainIds, failedChainIds, uncoveredChainIds);
}

function balanceScanCoverage(
  requestedChainIds: number[],
  completedChainIds: number[],
  failedChainIds: number[],
  uncoveredChainIds: number[],
): BalanceScanCoverage {
  const requested = uniqueChainIds(requestedChainIds);
  const completed = uniqueChainIds(completedChainIds).filter((chainId) => requested.includes(chainId));
  const failed = uniqueChainIds(failedChainIds).filter(
    (chainId) => requested.includes(chainId) && !completed.includes(chainId),
  );
  const uncovered = uniqueChainIds(uncoveredChainIds).filter(
    (chainId) => requested.includes(chainId) && !completed.includes(chainId) && !failed.includes(chainId),
  );
  return {
    requestedChainIds: requested,
    completedChainIds: completed,
    failedChainIds: failed,
    uncoveredChainIds: uncovered,
    complete: completed.length === requested.length && failed.length === 0 && uncovered.length === 0,
  };
}

function cloneBalanceScanCoverage(coverage: BalanceScanCoverage | undefined): BalanceScanCoverage | undefined {
  return coverage
    ? {
      ...coverage,
      requestedChainIds: [...coverage.requestedChainIds],
      completedChainIds: [...coverage.completedChainIds],
      failedChainIds: [...coverage.failedChainIds],
      uncoveredChainIds: [...coverage.uncoveredChainIds],
    }
    : undefined;
}

function uniqueChainIds(chainIds: number[]): number[] {
  return [...new Set(chainIds)];
}

async function unknownDustBalance(
  token: ParsedAgentWalletBalanceToken,
  maxDustUsdPerToken: UsdAmountString,
  erc20MetadataResolver?: Erc20MetadataResolver,
  account?: HexAddress,
  resolveRawBalance = true,
): Promise<DustBalance[]> {
  if (!isUnsignedPlainDecimal(token.amount) || !isUnsignedPlainDecimal(token.usdValue)) {
    return [];
  }

  const amountRaw = safeDiscoveryAmountRaw(token.amountRaw);
  const hasPositiveBalance = isPositiveDecimal(token.amount) || (amountRaw ?? 0n) > 0n;
  const isDust = hasPositiveBalance && compareDecimalStrings(token.usdValue, maxDustUsdPerToken) <= 0;

  if (!isDust) {
    return [];
  }

  const decimals = safeDiscoveryDecimals(token.decimals) ?? await resolveUnknownTokenDecimals(token, erc20MetadataResolver);
  const rawResolution: RawBalanceResolution = amountRaw !== undefined
    ? decimals === undefined
      ? { balanceRaw: amountRaw, rawBalanceState: "unavailable", rawBalanceUnavailableReason: "decimals_unavailable" }
      : { balanceRaw: amountRaw, rawBalanceState: "resolved" }
    : resolveRawBalance
      ? await resolveUnknownTokenBalanceRaw(token, decimals, erc20MetadataResolver, account)
      : deferredRawBalanceResolution();

  return [
    {
      chainId: token.chainId,
      token: token.token,
      symbol: safeUnknownTokenSymbol(token.symbol),
      decimals: decimals ?? 0,
      balanceRaw: rawResolution.balanceRaw,
      ...rawBalanceStateField(rawResolution),
      humanAmount: exactHumanAmount(rawResolution, decimals, token.amount),
      usdValue: token.usdValue,
      ...agentWalletValuationEvidenceField(token),
      isDust,
    },
  ];
}

function deferredRawBalanceResolution(): RawBalanceResolution {
  return {
    balanceRaw: 0n,
    rawBalanceState: "unavailable",
    rawBalanceUnavailableReason: "deferred_until_quote",
  };
}

function agentWalletValuationEvidenceField(
  token: ParsedAgentWalletBalanceToken,
): Pick<DustBalance, "executionEvidenceState" | "executionEvidenceUnavailableReason"> | Record<string, never> {
  return token.valuationState === "unavailable"
    ? {
      executionEvidenceState: "unverified",
      executionEvidenceUnavailableReason: "discovery_valuation_unverified",
    }
    : {};
}

async function resolveKnownTokenBalanceRaw(
  token: ParsedAgentWalletBalanceToken,
  erc20MetadataResolver?: Erc20MetadataResolver,
  account?: HexAddress,
): Promise<RawBalanceResolution> {
  if (!account || !erc20MetadataResolver?.tokenBalanceRaw) {
    return { balanceRaw: 0n, rawBalanceState: "unavailable", rawBalanceUnavailableReason: "metadata_resolver_unavailable" };
  }
  try {
    const resolved = await erc20MetadataResolver.tokenBalanceRaw({
      chainId: token.chainId,
      token: token.token,
      account,
    });
    return resolved === undefined
      ? { balanceRaw: 0n, rawBalanceState: "unavailable", rawBalanceUnavailableReason: "balance_of_unavailable" }
      : { balanceRaw: resolved, rawBalanceState: "resolved" };
  } catch {
    return { balanceRaw: 0n, rawBalanceState: "unavailable", rawBalanceUnavailableReason: "metadata_resolver_unavailable" };
  }
}

async function resolveUnknownTokenBalanceRaw(
  token: ParsedAgentWalletBalanceToken,
  decimals: number | undefined,
  erc20MetadataResolver?: Erc20MetadataResolver,
  account?: HexAddress,
): Promise<RawBalanceResolution> {
  if (!account || !erc20MetadataResolver?.tokenBalanceRaw) {
    return unavailableUnknownRawResolution(decimals, "metadata_resolver_unavailable");
  }
  try {
    const resolved = await erc20MetadataResolver.tokenBalanceRaw({
      chainId: token.chainId,
      token: token.token,
      account,
    });
    if (resolved === undefined) {
      return unavailableUnknownRawResolution(decimals, "balance_of_unavailable");
    }
    return decimals === undefined
      ? { balanceRaw: resolved, rawBalanceState: "unavailable", rawBalanceUnavailableReason: "decimals_unavailable" }
      : { balanceRaw: resolved, rawBalanceState: "resolved" };
  } catch {
    return unavailableUnknownRawResolution(decimals, "balance_of_unavailable");
  }
}

function unavailableUnknownRawResolution(
  decimals: number | undefined,
  fallbackReason: RawBalanceUnavailableReason,
): RawBalanceResolution {
  const rawBalanceUnavailableReason = decimals === undefined && fallbackReason === "balance_of_unavailable"
    ? "decimals_and_balance_of_unavailable"
    : decimals === undefined
      ? "decimals_unavailable"
      : fallbackReason;
  return {
    balanceRaw: 0n,
    rawBalanceState: "unavailable",
    rawBalanceUnavailableReason,
  };
}

async function resolveUnknownTokenDecimals(
  token: ParsedAgentWalletBalanceToken,
  erc20MetadataResolver?: Erc20MetadataResolver,
): Promise<number | undefined> {
  try {
    return await erc20MetadataResolver?.tokenDecimals({ chainId: token.chainId, token: token.token });
  } catch {
    return undefined;
  }
}

function rawBalanceStateField(resolution: RawBalanceResolution): Pick<DustBalance, "rawBalanceState" | "rawBalanceUnavailableReason"> | Record<string, never> {
  return resolution.rawBalanceState === "unavailable"
    ? {
      rawBalanceState: "unavailable",
      ...(resolution.rawBalanceUnavailableReason ? { rawBalanceUnavailableReason: resolution.rawBalanceUnavailableReason } : {}),
    }
    : {};
}

function assertSafeAgentWalletTokenValues(token: ParsedAgentWalletBalanceToken): void {
  if (isUnsignedPlainDecimal(token.amount) && isUnsignedPlainDecimal(token.usdValue)) {
    return;
  }
  throw new SweepDustError(
    "MetaMask Agent Wallet balance scan returned invalid token values",
    "AGENT_WALLET_COMMAND_FAILED",
    {
      chainId: token.chainId,
      token: token.token,
      symbol: token.symbol,
    },
  );
}

function assertSafeNativeBalanceValues(balance: NativeBalance): void {
  if (isUnsignedPlainDecimal(balance.amount) && isUnsignedPlainDecimal(balance.usdValue)) {
    return;
  }
  throw new SweepDustError(
    "MetaMask Agent Wallet balance scan returned invalid native token values",
    "AGENT_WALLET_COMMAND_FAILED",
    {
      chainId: balance.chainId,
      symbol: balance.symbol,
    },
  );
}

function assertAgentWalletBalanceOutputSucceeded(stdout: string): void {
  if (!/^ok:\s*false\b/im.test(stdout)) {
    return;
  }
  throw new SweepDustError(
    "MetaMask Agent Wallet balance scan failed",
    "AGENT_WALLET_COMMAND_FAILED",
    {
      command: "wallet balance",
    },
  );
}

function assertAgentWalletBalanceOutputRecognized(stdout: string): void {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    body = undefined;
  }
  if (isRecord(body)) {
    const data = isRecord(body["data"]) ? body["data"] : body;
    if (body["ok"] === true && Array.isArray(data["chains"])) {
      return;
    }
  } else if (
    /^ok:\s*true\s*$/im.test(stdout) &&
    /^\s*chains\[\d+\]:\s*$/im.test(stdout)
  ) {
    return;
  }
  throw new SweepDustError(
    "MetaMask Agent Wallet balance scan returned an unsupported response format",
    "AGENT_WALLET_COMMAND_FAILED",
    { command: "wallet balance" },
  );
}

export function parseAgentWalletBalanceOutput(stdout: string): ParsedAgentWalletBalanceToken[] {
  assertBoundedAgentWalletBalanceOutput(stdout);
  const jsonTokens = parseAgentWalletBalanceJsonOutput(stdout);
  if (jsonTokens) {
    return jsonTokens;
  }
  const tokens: ParsedAgentWalletBalanceToken[] = [];
  let currentChainId: number | undefined;
  let readingTokenRows = false;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }

    const chainIdMatch = /^chainId:\s+"?eip155:(\d+)"?$/.exec(line);
    if (chainIdMatch) {
      currentChainId = Number(chainIdMatch[1]);
      readingTokenRows = false;
      continue;
    }

    if (/^tokens\[\d+\]/.test(line)) {
      readingTokenRows = true;
      continue;
    }

    if (readingTokenRows && currentChainId) {
      const cells = parseCsvLine(line);
      if (!cells || cells.length !== 6 || cells[5] !== "erc20") {
        continue;
      }

      const assetId = cells[3] ?? "";
      const tokenAddress = erc20AddressFromAssetId(assetId, currentChainId);
      if (!tokenAddress) {
        continue;
      }

      const valuation = csvAgentWalletUsdValuation(cells[2]);
      const amount = cells[1] ?? "";
      assertInventoryRowCapacity(tokens.length + 1);
      tokens.push({
        chainId: currentChainId,
        token: tokenAddress,
        symbol: cells[0] ?? "",
        amount,
        usdValue: valuation.usdValue,
        assetId,
        name: cells[4] ?? "",
        type: cells[5] ?? "",
        ...(valuation.unavailable ? { valuationState: "unavailable" as const } : {}),
      });
    }
  }

  return tokens;
}

export function parseAgentWalletNativeBalances(stdout: string): NativeBalance[] {
  assertBoundedAgentWalletBalanceOutput(stdout);
  const jsonBalances = parseAgentWalletNativeJsonOutput(stdout);
  if (jsonBalances) {
    return jsonBalances;
  }
  const balances: NativeBalance[] = [];
  let currentChainId: number | undefined;
  let readingTokenRows = false;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }

    const chainIdMatch = /^chainId:\s+"?eip155:(\d+)"?$/.exec(line);
    if (chainIdMatch) {
      currentChainId = Number(chainIdMatch[1]);
      readingTokenRows = false;
      continue;
    }

    if (/^tokens\[\d+\]/.test(line)) {
      readingTokenRows = true;
      continue;
    }

    if (readingTokenRows && currentChainId) {
      const cells = parseCsvLine(line);
      if (!cells || cells.length !== 6 || cells[5] !== "native") {
        continue;
      }

      const valuation = csvAgentWalletUsdValuation(cells[2]);
      const amount = cells[1] ?? "";
      const usdValue = valuation.unavailable ? "" : valuation.usdValue;
      const assetId = cells[3] ?? "";
      if (!isNativeAssetIdForChain(assetId, currentChainId)) {
        continue;
      }
      const nativePriceUsd = derivedNativePriceUsd(amount, usdValue);
      assertInventoryRowCapacity(balances.length + 1);
      balances.push({
        chainId: currentChainId,
        symbol: cells[0] ?? "",
        amount,
        usdValue,
        assetId,
        ...(nativePriceUsd === undefined ? {} : { nativePriceUsd }),
      });
    }
  }

  return balances;
}

function parseAgentWalletBalanceJsonOutput(stdout: string): ParsedAgentWalletBalanceToken[] | undefined {
  const rows = agentWalletJsonTokenRows(stdout);
  if (!rows) {
    return undefined;
  }
  const tokens: ParsedAgentWalletBalanceToken[] = [];
  for (const { chainId, token } of rows) {
    const assetId = stringField(token, "assetId") ?? "";
    const tokenAddress = erc20AddressFromAssetId(assetId);
    if (!tokenAddress) {
      continue;
    }
    const symbol = stringField(token, "symbol") ?? stringField(token, "ticker") ?? stringField(token, "token") ?? "";
    const amount = unsignedDecimalField(token, "amount") ??
      unsignedDecimalField(token, "balance") ??
      unsignedDecimalField(token, "quantity") ??
      "0";
    const valuation = jsonAgentWalletUsdValuation(token);
    const decimals = discoveryDecimalsField(token["decimals"]);
    const amountRaw = discoveryAmountRawFromRecord(token);
    tokens.push({
      chainId,
      token: tokenAddress,
      symbol,
      amount,
      usdValue: valuation.usdValue,
      assetId,
      name: stringField(token, "name") ?? "",
      type: stringField(token, "type") ?? "erc20",
      ...(decimals === undefined ? {} : { decimals }),
      ...(amountRaw === undefined ? {} : { amountRaw }),
      ...(valuation.unavailable ? { valuationState: "unavailable" as const } : {}),
    });
  }
  return tokens;
}

function parseAgentWalletNativeJsonOutput(stdout: string): NativeBalance[] | undefined {
  const rows = agentWalletJsonTokenRows(stdout);
  if (!rows) {
    return undefined;
  }
  const balances: NativeBalance[] = [];
  for (const { chainId, token } of rows) {
    const assetId = stringField(token, "assetId") ?? "";
    const type = stringField(token, "type")?.toLowerCase();
    if (type !== "native" && !/\/slip44:\d+$/.test(assetId)) {
      continue;
    }
      const amountRaw = discoveryAmountRawFromRecord(token);
      const valuation = jsonAgentWalletUsdValuation(token);
      const amount = unsignedDecimalField(token, "amount") ??
        unsignedDecimalField(token, "balance") ??
        unsignedDecimalField(token, "quantity") ??
        "0";
      const usdValue = valuation.unavailable ? "" : valuation.usdValue;
      const nativePriceUsd = derivedNativePriceUsd(amount, usdValue);
      balances.push({
        chainId,
        symbol: stringField(token, "symbol") ?? stringField(token, "ticker") ?? stringField(token, "token") ?? "",
      amount,
      usdValue,
      assetId,
      ...(amountRaw === undefined ? {} : { amountRaw }),
      ...(nativePriceUsd === undefined ? {} : { nativePriceUsd }),
    });
  }
  return balances;
}

function derivedNativePriceUsd(amount: string, usdValue: string): string | undefined {
  if (!isUnsignedPlainDecimal(amount) || !isUnsignedPlainDecimal(usdValue)) {
    return undefined;
  }
  const amountParts = decimalUnits(amount);
  const usdParts = decimalUnits(usdValue);
  if (!amountParts || !usdParts || amountParts.units <= 0n || usdParts.units <= 0n) {
    return undefined;
  }
  const outputDecimals = 18;
  const numerator = usdParts.units * (10n ** BigInt(amountParts.scale + outputDecimals));
  const denominator = amountParts.units * (10n ** BigInt(usdParts.scale));
  const roundedUp = (numerator + denominator - 1n) / denominator;
  return formatFixedDecimalString(roundedUp, outputDecimals);
}

function decimalUnits(value: string): { units: bigint; scale: number } | undefined {
  if (!isUnsignedPlainDecimal(value)) {
    return undefined;
  }
  const [integer = "0", fraction = ""] = value.split(".", 2);
  return { units: BigInt(`${integer}${fraction}`), scale: fraction.length };
}

function formatFixedDecimalString(value: bigint, decimals: number): string {
  const padded = value.toString().padStart(decimals + 1, "0");
  const integer = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/u, "");
  return fraction.length === 0 ? integer : `${integer}.${fraction}`;
}

function csvAgentWalletUsdValuation(value: string | undefined): { usdValue: string; unavailable: boolean } {
  const usdValue = value?.trim() ?? "";
  if (!usdValue) {
    return { usdValue: "0", unavailable: true };
  }
  return isUnsignedPlainDecimal(usdValue)
    ? { usdValue, unavailable: false }
    : { usdValue: "", unavailable: false };
}

function jsonAgentWalletUsdValuation(
  record: Record<string, unknown>,
): { usdValue: string; unavailable: boolean } {
  const keys = ["usdValue", "valueUsd", "valueUSD", "usd"] as const;
  const presentKeys = keys.filter((key) => Object.prototype.hasOwnProperty.call(record, key));
  if (presentKeys.length === 0) {
    return { usdValue: "0", unavailable: true };
  }
  const values = presentKeys.map((key) => unsignedDecimalField(record, key));
  if (values.some((value) => value === undefined)) {
    return { usdValue: "", unavailable: false };
  }
  const uniqueValues = [...new Set(values as string[])];
  return uniqueValues.length === 1
    ? { usdValue: uniqueValues[0]!, unavailable: false }
    : { usdValue: "", unavailable: false };
}

function agentWalletJsonTokenRows(stdout: string): Array<{ chainId: number; token: Record<string, unknown> }> | undefined {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!isRecord(body)) {
    return undefined;
  }
  if (Object.prototype.hasOwnProperty.call(body, "ok") && body["ok"] !== true) {
    throw new SweepDustError(
      "MetaMask Agent Wallet balance scan failed",
      "AGENT_WALLET_COMMAND_FAILED",
      { command: "wallet balance" },
    );
  }
  const data = isRecord(body["data"]) ? body["data"] : body;
  const chains = Array.isArray(data["chains"]) ? data["chains"] : undefined;
  if (!chains) {
    return undefined;
  }
  const rows: Array<{ chainId: number; token: Record<string, unknown> }> = [];
  for (const chain of chains) {
    if (!isRecord(chain)) {
      continue;
    }
    const chainId = positiveChainId(chain["chainId"]) ?? positiveChainId(chain["chain"]);
    const tokens = chain["tokens"];
    if (!Array.isArray(tokens)) {
      continue;
    }
    for (const token of tokens) {
      if (!isRecord(token)) {
        continue;
      }
      const tokenChainId = chainId ?? positiveChainId(token["chainId"]) ?? chainIdFromAssetId(stringField(token, "assetId"));
      if (tokenChainId) {
        assertInventoryRowCapacity(rows.length + 1);
        rows.push({ chainId: tokenChainId, token });
      }
    }
  }
  return rows;
}

function assertBoundedAgentWalletBalanceOutput(stdout: string): void {
  if (
    Buffer.byteLength(stdout, "utf8") > maxAgentWalletBalanceOutputBytes
    || stdout.split(/\r?\n/u).length > maxAgentWalletBalanceOutputLines
  ) {
    throw new SweepDustError("MetaMask Agent Wallet balance output exceeded bounded limits", "AGENT_WALLET_PARSE_FAILED", {
      field: "walletBalanceOutput",
    });
  }
}

function assertInventoryRowCapacity(rowCount: number): void {
  if (rowCount > maxInventoryRowsBeforePipeline) {
    throw new SweepDustError("Inventory response exceeded the bounded row limit", "INVARIANT_FAILED", {
      maxInventoryRows: maxInventoryRowsBeforePipeline,
    });
  }
}
function chainIdFromAssetId(assetId: string | undefined): number | undefined {
  if (!assetId) {
    return undefined;
  }
  const match = /^eip155:(\d+)\//.exec(assetId.trim());
  if (!match) {
    return undefined;
  }
  const chainId = Number(match[1]);
  return Number.isSafeInteger(chainId) && chainId > 0 ? chainId : undefined;
}
function parseCsvLine(line: string): string[] | undefined {
  if (line.length === 0 || line.length > 16_384) {
    return undefined;
  }
  const cells: string[] = [];
  let current = "";
  let quoted = false;

  for (const char of line) {
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === "," && !quoted) {
      if (cells.length >= 5) {
        return undefined;
      }
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }

  if (quoted) {
    return undefined;
  }
  cells.push(current.trim());
  return cells;
}

function erc20AddressFromAssetId(assetId: string, expectedChainId?: number): HexAddress | undefined {
  const match = /^eip155:(\d+)\/erc20:(0x[0-9a-fA-F]{40})$/.exec(assetId);
  const chainId = Number(match?.[1]);
  const address = match?.[2];
  if (!address || !Number.isSafeInteger(chainId) || chainId <= 0 ||
    (expectedChainId !== undefined && chainId !== expectedChainId)) {
    return undefined;
  }
  return address ? (address.toLowerCase() as HexAddress) : undefined;
}

function isNativeAssetIdForChain(assetId: string, expectedChainId: number): boolean {
  const match = /^eip155:(\d+)\/slip44:\d+$/.exec(assetId);
  return Number(match?.[1]) === expectedChainId;
}

function isUnsignedPlainDecimal(value: string): boolean {
  return isBoundedUnsignedDecimalString(value);
}

function exactHumanAmount(
  resolution: RawBalanceResolution,
  decimals: number | undefined,
  fallback: string,
): string {
  return resolution.rawBalanceState === "resolved" && decimals !== undefined
    ? formatUnits(resolution.balanceRaw, decimals)
    : fallback;
}

function isPositiveDecimal(value: string): boolean {
  return isBoundedUnsignedDecimalString(value) && compareDecimalStrings(value, "0") > 0;
}

function safeUnknownTokenSymbol(symbol: string): string {
  const safe = symbol.trim().replace(/[^\w.-]/g, "").slice(0, 24);
  return safe || "UNKNOWN";
}

function safeDiscoveryDecimals(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 36) {
    return undefined;
  }
  return value;
}

function safeDiscoveryAmountRaw(value: unknown): bigint | undefined {
  return parseUint256DecimalString(value);
}

function metadataKey(chainId: number, token: HexAddress): string {
  return `${chainId}:${token.toLowerCase()}`;
}

function dedupeDustBalances(balances: DustBalance[]): DustBalance[] {
  const byKey = new Map<string, DustBalance>();
  for (const balance of balances) {
    const key = metadataKey(balance.chainId, balance.token);
    const existing = byKey.get(key);
    if (!existing || shouldReplaceDustBalance(existing, balance)) {
      byKey.set(key, balance);
    }
  }
  return [...byKey.values()];
}

function shouldReplaceDustBalance(existing: DustBalance, candidate: DustBalance): boolean {
  return existing.rawBalanceState === "unavailable" && candidate.rawBalanceState !== "unavailable";
}

function dedupeNativeBalances(balances: NativeBalance[]): NativeBalance[] {
  const byChainId = new Map<number, NativeBalance>();
  for (const balance of balances) {
    const existing = byChainId.get(balance.chainId);
    if (!existing) {
      byChainId.set(balance.chainId, balance);
      continue;
    }
    byChainId.set(balance.chainId, mergeNativeBalanceEvidence(existing, balance));
  }
  return [...byChainId.values()];
}

function mergeNativeBalanceEvidence(existing: NativeBalance, candidate: NativeBalance): NativeBalance {
  const preferred = compareDecimalStrings(candidate.usdValue, existing.usdValue) > 0
    ? candidate
    : existing;
  const amountRaw = preferred.amountRaw ?? existing.amountRaw ?? candidate.amountRaw;
  const nativePriceUsd = preferred.nativePriceUsd ?? existing.nativePriceUsd ?? candidate.nativePriceUsd;
  const merged = {
    ...preferred,
    ...(amountRaw === undefined ? {} : { amountRaw }),
    ...(nativePriceUsd === undefined ? {} : { nativePriceUsd }),
  };
  const parsedAmountRaw = safeDiscoveryAmountRaw(amountRaw);
  if (
    parsedAmountRaw !== undefined &&
    parsedAmountRaw > 0n &&
    nativePriceUsd !== undefined &&
    isPositiveDecimal(nativePriceUsd) &&
    (!isPositiveDecimal(merged.amount) || !isPositiveDecimal(merged.usdValue))
  ) {
    const amount = formatUnits(parsedAmountRaw, 18);
    return {
      ...merged,
      amount,
      usdValue: multiplyDecimalStrings(amount, nativePriceUsd),
    };
  }
  return merged;
}

function throwFirstOperationalDiscoveryError(errors: unknown[]): void {
  const operationalError = errors.find((error) => !isBalanceDiscoveryCoverageGap(error));
  if (operationalError) {
    throw operationalError;
  }
}

function isBalanceDiscoveryCoverageGap(error: unknown): boolean {
  return error instanceof SweepDustError &&
    error.code === "AGENT_WALLET_COMMAND_FAILED" &&
    error.message.startsWith("No selected ");
}

function defaultNativeBalanceRpcClient(rpcUrl: string): NativeBalanceRpcClient {
  return {
    getBalance: ({ address }) => readNativeBalanceViaRpc(rpcUrl, address),
  };
}

async function readNativeBalanceViaRpc(rpcUrl: string, address: HexAddress): Promise<bigint> {
  const { response, body } = await fetchBoundedJson(
    rpcUrl,
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_getBalance",
        params: [address, "latest"],
      }),
    },
    { timeoutMs: 10_000, maxRecords: 32, maxDepth: 8, maxNumericLength: 128 },
  );
  const result = isRecord(body) ? body["result"] : undefined;
  if (!response.ok || !isRecord(body) || body["error"] !== undefined || typeof result !== "string" ||
    !/^0x[0-9a-fA-F]{1,64}$/u.test(result)) {
    throw new SweepDustError("Native balance RPC returned an invalid response", "INVARIANT_FAILED");
  }
  return BigInt(result);
}

const erc20DecimalsAbi = [
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint8" }],
  },
] as const;

const erc20BalanceOfAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ type: "address", name: "account" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

export function erc20DecimalsReadRequest(token: HexAddress) {
  return {
    address: token,
    abi: erc20DecimalsAbi,
    functionName: "decimals",
    ccipRead: false,
  } as const;
}

export function erc20BalanceOfReadRequest(token: HexAddress, account: HexAddress) {
  return {
    address: token,
    abi: erc20BalanceOfAbi,
    functionName: "balanceOf",
    args: [account],
    ccipRead: false,
  } as const;
}

const defaultErc20MetadataTimeoutMs = 10_000;
const defaultExtraErc20MetadataRpcBudgetMs = 2_500;
const geckoTerminalNetworks = new Map<number, string>([
  [1, "eth"],
  [10, "optimism"],
  [56, "bsc"],
  [137, "polygon_pos"],
  [42161, "arbitrum"],
  [43114, "avax"],
  [42220, "celo"],
  [8453, "base"],
  [59144, "linea"],
]);

function defaultErc20MetadataRpcClient(rpcUrl: string, _chainId: number, timeoutMs: number): Erc20MetadataRpcClient {
  return {
    readDecimals: ({ token }) => readErc20Uint256(rpcUrl, "0x313ce567", token, timeoutMs),
    readBalanceOf: ({ token, account }) =>
      readErc20Uint256(rpcUrl, `0x70a08231${account.slice(2).padStart(64, "0")}`, token, timeoutMs),
  };
}

async function readErc20Uint256(
  rpcUrl: string,
  data: HexAddress | `0x${string}`,
  contract: HexAddress,
  timeoutMs: number,
): Promise<bigint | undefined> {
  const { response, body } = await fetchBoundedJson(
    rpcUrl,
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_call",
        params: [{ to: contract, data }, "latest"],
      }),
    },
    { timeoutMs, maxRecords: 32, maxDepth: 8, maxNumericLength: 128 },
  );
  if (!response.ok || !isRecord(body) || body["error"] !== undefined) {
    return undefined;
  }
  const result = body["result"];
  if (typeof result !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(result)) {
    return undefined;
  }
  return BigInt(result);
}

interface TimeoutResult<T> {
  value: T | undefined;
  timedOut: boolean;
}

async function promiseWithTimeoutResult<T>(promise: Promise<T>, timeoutMs: number): Promise<TimeoutResult<T>> {
  let timeout: NodeJS.Timeout | undefined;
  const timeoutMarker = Symbol("timeout");
  try {
    const value = await Promise.race([
      promise,
      new Promise<typeof timeoutMarker>((resolve) => {
        timeout = setTimeout(() => resolve(timeoutMarker), timeoutMs);
      }),
    ]);
    return value === timeoutMarker
      ? { value: undefined, timedOut: true }
      : { value, timedOut: false };
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

async function fetchWithTimeout(
  url: string,
  init: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: RequestRedirect },
): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> {
  return fetch(url, init);
}

async function fetchJson(
  url: URL,
  fetchProvider: NonNullable<RpcErc20MetadataResolverOptions["metadataProviderFetch"]>,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchProvider(url.toString(), {
      signal: controller.signal,
      redirect: "error",
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      return undefined;
    }
    return await readBoundedJsonResponse(response);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

function geckoTerminalNetworkForChainId(chainId: number): string | undefined {
  return geckoTerminalNetworks.get(chainId);
}

function geckoTerminalTokenDecimals(
  value: unknown,
  input: { chainId: number; token: HexAddress },
): number | undefined {
  if (!isRecord(value) || !isRecord(value["data"])) {
    return undefined;
  }
  const data = value["data"];
  if (!isRecord(data["attributes"])) {
    return undefined;
  }
  const attributes = data["attributes"];
  const address = typeof attributes["address"] === "string" ? attributes["address"].toLowerCase() : "";
  const id = typeof data["id"] === "string" ? data["id"].toLowerCase() : "";
  if (address !== input.token && !id.endsWith(`_${input.token}`)) {
    return undefined;
  }
  return safeDiscoveryDecimals(attributes["decimals"]);
}

function safeHttpsBaseUrl(value: string | undefined, fallback: string, envKey: string): URL {
  const raw = value?.trim() || fallback;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SweepDustError(`${envKey} must be a valid URL`, "INVARIANT_FAILED", { env: envKey });
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new SweepDustError(`${envKey} must be an HTTPS URL without credentials, query, or fragment`, "INVARIANT_FAILED", {
      env: envKey,
    });
  }
  return assertPublicHttpsUrl(url, envKey);
}

function metadataTimeoutMsFromEnv(env: NodeJS.ProcessEnv): number {
  const value = env["SWEEP_DUST_ERC20_METADATA_TIMEOUT_MS"]?.trim();
  if (!value) {
    return defaultErc20MetadataTimeoutMs;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 10_000
    ? parsed
    : defaultErc20MetadataTimeoutMs;
}

function metadataExtraRpcBudgetMsFromEnv(env: NodeJS.ProcessEnv, timeoutMs: number): number {
  const value = env["SWEEP_DUST_ERC20_METADATA_EXTRA_RPC_BUDGET_MS"]?.trim();
  if (!value) {
    return Math.min(defaultExtraErc20MetadataRpcBudgetMs, timeoutMs);
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 10_000
    ? parsed
    : Math.min(defaultExtraErc20MetadataRpcBudgetMs, timeoutMs);
}

function readonlyRpcEndpointsForChain(env: NodeJS.ProcessEnv, chain: ChainConfig): ReadonlyRpcEndpoint[] {
  const baseUrls = [
    safePrimaryReadonlyRpcUrl(env[chain.rpcUrlEnv], chain.rpcUrlEnv),
    chain.readonlyRpcFallbackUrl,
    ...(chain.readonlyRpcFallbackUrls ?? []),
  ].filter((url): url is string => Boolean(url));
  const urls = [
    ...baseUrls.map((url) => ({ url, extra: false })),
    ...extraReadonlyRpcUrlsForChain(env, chain.chainId).map((url) => ({ url, extra: true })),
  ];
  const seen = new Set<string>();
  return urls.filter((endpoint) => {
    if (seen.has(endpoint.url)) {
      return false;
    }
    seen.add(endpoint.url);
    return true;
  });
}

function metadataSourceFingerprint(env: NodeJS.ProcessEnv, chainId: number, sourceVersion: string): string {
  const chain = supportedChainById(chainId);
  const rpcUrls = chain ? readonlyRpcEndpointsForChain(env, chain).map((endpoint) => endpoint.url) : [];
  const geckoTerminalBaseUrl = allowsExternalTokenMetadataLookup(env)
    ? safeHttpsBaseUrl(
      env["SWEEP_DUST_GECKOTERMINAL_BASE_URL"],
      "https://api.geckoterminal.com/api/v2/",
      "SWEEP_DUST_GECKOTERMINAL_BASE_URL",
    ).toString()
    : null;
  return createHash("sha256")
    .update(JSON.stringify({ sourceVersion, chainId, rpcUrls, geckoTerminalBaseUrl }))
    .digest("hex");
}

function safePrimaryReadonlyRpcUrl(value: string | undefined, envKey: string): string | undefined {
  const raw = value?.trim();
  if (!raw) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SweepDustError(`${envKey} must be a valid URL`, "INVARIANT_FAILED", { env: envKey });
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new SweepDustError(`${envKey} must be an HTTPS URL without credentials, query, or fragment`, "INVARIANT_FAILED", {
      env: envKey,
    });
  }
  return assertPublicHttpsUrl(url, envKey).toString().replace(/\/$/u, "");
}

function readTimeoutMsForEndpoint(
  endpoint: ReadonlyRpcEndpoint,
  timeoutMs: number,
  extraRpcBudgetMs: number,
  extraBudgetStartedAt: number | undefined,
  nowMs: number,
): number | undefined {
  if (!endpoint.extra) {
    return timeoutMs;
  }
  const elapsedMs = extraBudgetStartedAt === undefined ? 0 : nowMs - extraBudgetStartedAt;
  const remainingMs = extraRpcBudgetMs - elapsedMs;
  if (remainingMs <= 0) {
    return undefined;
  }
  return Math.min(timeoutMs, Math.max(1, remainingMs));
}

function extraReadonlyRpcUrlsForChain(env: NodeJS.ProcessEnv, chainId: number): string[] {
  const envKey = `SWEEP_DUST_ERC20_METADATA_RPC_URLS_${chainId}`;
  const value = env[envKey]?.trim();
  if (!value) {
    return [];
  }
  return value.split(",").map((entry) => safeExtraReadonlyRpcUrl(entry.trim(), envKey));
}

function safeExtraReadonlyRpcUrl(value: string, envKey: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new SweepDustError(`${envKey} must contain only HTTPS URLs without credentials, query, or fragment`, "INVARIANT_FAILED", {
      env: envKey,
    });
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new SweepDustError(`${envKey} must contain only HTTPS URLs without credentials, query, or fragment`, "INVARIANT_FAILED", {
      env: envKey,
    });
  }
  return assertPublicHttpsUrl(url, envKey).toString().replace(/\/$/u, "");
}

function safeRpcTokenDecimals(value: unknown): number | undefined {
  if (typeof value === "bigint") {
    return value >= 0n && value <= 36n ? Number(value) : undefined;
  }
  return safeDiscoveryDecimals(value);
}

function safeRpcTokenBalanceRaw(value: unknown): bigint | undefined {
  return typeof value === "bigint" && value >= 0n && value <= (10n ** 78n - 1n)
    ? value
    : undefined;
}

export class HttpNativePriceProvider implements NativePriceProvider {
  private readonly cache = new Map<string, {
    value: string | undefined;
    cachedAt: number;
    expiresAt: number;
  }>();
  private readonly inFlight = new Map<string, Promise<string | undefined>>();

  public constructor(
    private readonly now: () => number = Date.now,
    private readonly cacheTtlMs = 60_000,
    private readonly sourceVersion = "coingecko-simple-price-v1",
  ) {
    if (!Number.isSafeInteger(cacheTtlMs) || cacheTtlMs < 1 || cacheTtlMs > 300_000) {
      throw new SweepDustError("Native price cache TTL is invalid", "INVARIANT_FAILED", {
        field: "cacheTtlMs",
      });
    }
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(sourceVersion)) {
      throw new SweepDustError("Native price source version is invalid", "INVARIANT_FAILED", {
        field: "sourceVersion",
      });
    }
  }

  async getNativePriceUsd(input: {
    chainId: number;
    symbol: string;
    coingeckoId: string;
  }): Promise<string | undefined> {
    const cacheKey = `${this.sourceVersion}:${input.coingeckoId}`;
    const currentTime = this.now();
    const cached = this.cache.get(cacheKey);
    if (cached && currentTime >= cached.cachedAt && cached.expiresAt > currentTime) {
      return cached.value;
    }
    this.cache.delete(cacheKey);

    const pending = this.inFlight.get(cacheKey);
    if (pending) {
      return pending;
    }

    const request = this.fetchPrice(input.coingeckoId).then((price) => {
      const cachedAt = this.now();
      while (this.cache.size >= 64) {
        const oldestKey = this.cache.keys().next().value as string | undefined;
        if (!oldestKey) {
          break;
        }
        this.cache.delete(oldestKey);
      }
      this.cache.set(cacheKey, {
        value: price,
        cachedAt,
        expiresAt: cachedAt + this.cacheTtlMs,
      });
      return price;
    }).finally(() => {
      this.inFlight.delete(cacheKey);
    });
    this.inFlight.set(cacheKey, request);
    return request;
  }

  private async fetchPrice(coingeckoId: string): Promise<string | undefined> {
    const url = new URL("https://api.coingecko.com/api/v3/simple/price");
    url.searchParams.set("ids", coingeckoId);
    url.searchParams.set("vs_currencies", "usd");
    try {
      const { response, body } = await fetchBoundedJson(url, {}, { maxRecords: 64 });
      if (!response.ok) {
        return undefined;
      }
      if (!isRecord(body)) {
        return undefined;
      }
      const entry = body[coingeckoId];
      if (!isRecord(entry)) {
        return undefined;
      }
      const usd = entry["usd"];
      const price = typeof usd === "number" && Number.isFinite(usd) && usd > 0
        ? String(usd)
        : undefined;
      return price && isUnsignedPlainDecimal(price) ? price : undefined;
    } catch {
      return undefined;
    }
  }
}

const defaultNativePriceProvider = new HttpNativePriceProvider();

function safeReadOnlyDiscoveryEndpoint(endpoint: string | URL): URL {
  const url = endpoint instanceof URL ? new URL(endpoint) : new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new SweepDustError(
      "SWEEP_DUST_ERC20_DISCOVERY_URL must be an HTTPS URL without credentials, query, or fragment",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_ERC20_DISCOVERY_URL" },
    );
  }
  return url;
}

function assertReadOnlyDiscoveryRecord(record: ReadOnlyErc20DiscoveryRecord): void {
  if (!isSafeDiscoveryRecord(record) || containsExecutionPayloadField(record)) {
    throw new SweepDustError(
      "ERC-20 discovery provider returned execution-shaped fields",
      "INVARIANT_FAILED",
    );
  }
  if (
    !Number.isSafeInteger(record.chainId) ||
    record.chainId <= 0 ||
    !/^0x[0-9a-fA-F]{40}$/.test(record.token) ||
    !/^[A-Za-z0-9._-]{1,32}$/.test(record.symbol)
  ) {
    throw new SweepDustError("ERC-20 discovery provider returned invalid balance metadata", "INVARIANT_FAILED");
  }
}

function isSafeDiscoveryRecord(value: unknown): value is ReadOnlyErc20DiscoveryRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const executionPayloadKeys = new Set([
  "authorization",
  "authorizationlist",
  "calldata",
  "call",
  "calls",
  "data",
  "permit",
  "quoteid",
  "recipient",
  "spender",
  "target",
  "to",
  "transaction",
  "transactionrequest",
  "tx",
  "useroperation",
  "value",
]);

function containsExecutionPayloadField(value: unknown, depth = 0): boolean {
  if (depth > 4 || typeof value !== "object" || value === null) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsExecutionPayloadField(item, depth + 1));
  }
  return Object.entries(value).some(([key, nested]) =>
    executionPayloadKeys.has(key.toLowerCase()) || containsExecutionPayloadField(nested, depth + 1)
  );
}

function multiplyDecimalStrings(a: string, b: string): string {
  const [aInteger = "0", aFraction = ""] = a.split(".", 2);
  const [bInteger = "0", bFraction = ""] = b.split(".", 2);
  const scale = aFraction.length + bFraction.length;
  const product = BigInt(`${aInteger}${aFraction}`) * BigInt(`${bInteger}${bFraction}`);
  return formatScaledInteger(product, scale);
}

function formatScaledInteger(value: bigint, scale: number): string {
  if (scale === 0) {
    return value.toString();
  }
  const raw = value.toString().padStart(scale + 1, "0");
  const integer = raw.slice(0, -scale);
  const fraction = raw.slice(-scale).replace(/0+$/, "");
  return fraction ? `${integer}.${fraction}` : integer;
}
