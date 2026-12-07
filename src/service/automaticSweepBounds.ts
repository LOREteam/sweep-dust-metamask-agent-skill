import type { AgentWalletHost } from "../agentWallet/gateway.js";
import { NATIVE_TOKEN_FILTER_ADDRESS, tokenFilterKey } from "../config/tokenFilters.js";
import { SweepDustError } from "../domain/errors.js";
import type { BalanceScanCoverage, DustBalance, HexAddress, NativeBalance } from "../domain/types.js";
import {
  addDecimalStrings,
  compareDecimalStrings,
  multiplyDecimalByPercent,
  subtractDecimalStrings,
} from "../planner/profitability.js";
import type {
  AgentWalletInventoryStats,
  BalanceInventorySnapshot,
  BalanceScanner,
  BalanceScanSnapshot,
} from "../scanner/scanner.js";
import { resolveUserAccount, type SweepPipelineSettings } from "./sweepPipeline.js";

export interface AutomaticSweepBoundsResult {
  settings: SweepPipelineSettings;
  scanner: BalanceScanner;
  publicSelectedPreviewValueDerivation: Record<string, unknown>;
  publicNativeReserveDerivation: Record<string, unknown>;
}

export async function deriveAutomaticSweepBounds(input: {
  settings: SweepPipelineSettings;
  scanner: BalanceScanner;
  agentWallet: AgentWalletHost;
  env: NodeJS.ProcessEnv;
  autoMaxTotalSweepUsd: boolean;
  autoNativeGasReserveUsd: boolean;
  abortSignal?: AbortSignal;
}): Promise<AutomaticSweepBoundsResult> {
  assertNotCancelled(input.abortSignal);
  const account = await resolveUserAccount({ allowDemoAccount: false, agentWallet: input.agentWallet, env: input.env });
  assertNotCancelled(input.abortSignal);
  const nativeChainIds = [...new Set([
    ...(input.settings.destinationChainId !== undefined ? [input.settings.destinationChainId] : []),
    ...input.settings.sourceChainIds,
  ])];
  const options = input.abortSignal ? { signal: input.abortSignal } : undefined;
  const inventory = await scanAutomaticBoundsInventory(
    input.scanner,
    account,
    input.settings.sourceChainIds,
    nativeChainIds,
    input.settings.maxDustUsdPerToken,
    options,
  );
  assertNotCancelled(input.abortSignal);
  const selectedBalances = selectedBalancesForAutomaticBounds(inventory.balances, input.settings);
  let nativeBalances = inventory.nativeBalances;
  if (!nativeBalances && input.scanner.scanNativeBalances) {
    try {
      nativeBalances = await input.scanner.scanNativeBalances(account, nativeChainIds, options);
      assertNotCancelled(input.abortSignal);
    } catch {
      assertNotCancelled(input.abortSignal);
      nativeBalances = undefined;
    }
  }

  const nativeReserve = input.autoNativeGasReserveUsd
    ? deriveAutomaticNativeGasReserveUsd(selectedBalances, input.settings)
    : {
      valueUsd: input.settings.nativeGasReserveUsd ?? "0.50",
      publicDerivation: { mode: "manual", valueUsd: input.settings.nativeGasReserveUsd ?? "0.50" },
    };
  const effectiveSettings = { ...input.settings, nativeGasReserveUsd: nativeReserve.valueUsd };
  const selectedTokenUsd = selectedBalances.reduce(
    (total, balance) => addDecimalStrings(total, balance.usdValue),
    "0",
  );
  const nativeAllowance = automaticNativeAllowanceUsd(selectedBalances, nativeBalances, effectiveSettings);
  const beforeMargin = addDecimalStrings(selectedTokenUsd, nativeAllowance);
  const percentMargin = multiplyDecimalByPercent(beforeMargin, "1");
  const roundingMargin = compareDecimalStrings(percentMargin, "0.01") >= 0 ? percentMargin : "0.01";
  const autoTotalValueUsd = addDecimalStrings(beforeMargin, roundingMargin);
  const maxTotalValueUsd = autoTotalValueUsd;

  return {
    settings: { ...effectiveSettings, maxTotalSweepUsd: maxTotalValueUsd },
    scanner: scannerWithCachedInventory(input.scanner, {
      account,
      chainIds: input.settings.sourceChainIds,
      nativeChainIds,
      maxDustUsdPerToken: input.settings.maxDustUsdPerToken,
      snapshot: inventory,
      ...(nativeBalances ? { nativeBalances } : {}),
    }),
    publicSelectedPreviewValueDerivation: {
      mode: "internal",
      selectedTokenUsd,
      nativeRouteAllowanceUsd: nativeAllowance,
      roundingMarginUsd: roundingMargin,
      valueUsd: maxTotalValueUsd,
    },
    publicNativeReserveDerivation: nativeReserve.publicDerivation,
  };
}

export function cacheAgentWalletAddress(agentWallet: AgentWalletHost): AgentWalletHost {
  let walletAddress: Promise<HexAddress> | undefined;
  return {
    walletAddress: () => walletAddress ??= agentWallet.walletAddress(),
    authStatus: () => agentWallet.authStatus(),
    initShow: () => agentWallet.initShow(),
    walletBalance: (chainIds, currency, options) => agentWallet.walletBalance(chainIds, currency, options),
    quoteSwap: (input, options) => agentWallet.quoteSwap(input, options),
    executeQuote: (quoteId, binding) => agentWallet.executeQuote(quoteId, binding),
    watchRequest: (pollingId) => agentWallet.watchRequest(pollingId),
    swapStatus: (quoteId) => agentWallet.swapStatus(quoteId),
    ...(agentWallet.tokenAssets
      ? { tokenAssets: (assetIds: string[], options) => agentWallet.tokenAssets!(assetIds, options) }
      : {}),
    ...(agentWallet.assertExecutionCapability
      ? { assertExecutionCapability: () => agentWallet.assertExecutionCapability!() }
      : {}),
  };
}

async function scanAutomaticBoundsInventory(
  scanner: BalanceScanner,
  account: HexAddress,
  chainIds: number[],
  nativeChainIds: number[],
  maxDustUsdPerToken: string,
  options: { signal: AbortSignal } | undefined,
): Promise<BalanceInventorySnapshot> {
  if (scanner.scanInventory) {
    return scanner.scanInventory(account, chainIds, nativeChainIds, maxDustUsdPerToken, options);
  }
  if (scanner.scanSnapshot) {
    return scanner.scanSnapshot(account, chainIds, maxDustUsdPerToken, options);
  }
  return legacySnapshot(
    scanner,
    await scanner.scan(account, chainIds, maxDustUsdPerToken, options),
  );
}

function deriveAutomaticNativeGasReserveUsd(
  selectedBalances: DustBalance[],
  settings: SweepPipelineSettings,
): { valueUsd: string; publicDerivation: Record<string, unknown> } {
  const selectedByChain = new Map<number, number>();
  for (const balance of selectedBalances) {
    selectedByChain.set(balance.chainId, (selectedByChain.get(balance.chainId) ?? 0) + 1);
  }
  let operationCount = 1;
  for (const chainId of settings.sourceChainIds) {
    const tokenOperations = selectedByChain.get(chainId) ?? 0;
    const possibleNativeBridge = chainId === settings.destinationChainId ? 0 : 1;
    operationCount = Math.max(operationCount, tokenOperations + possibleNativeBridge);
  }
  // Current operation fees and the top-up safety buffer are added later from executable quotes.
  // The post-execution reserve therefore protects one future operation instead of counting the
  // current batch twice and growing linearly with wallet size.
  const valueUsd = compareDecimalStrings(settings.maxGasAndFeesUsd, "0.10") >= 0
    ? settings.maxGasAndFeesUsd
    : "0.10";
  return {
    valueUsd,
    publicDerivation: {
      mode: "auto",
      maxOperationsOnOneSourceChain: operationCount,
      feeCapPerOperationUsd: settings.maxGasAndFeesUsd,
      safetyBufferPercent: "0",
      floorUsd: "0.10",
      valueUsd,
    },
  };
}

function selectedBalancesForAutomaticBounds(
  balances: DustBalance[],
  settings: SweepPipelineSettings,
): DustBalance[] {
  const include = new Set((settings.includeTokens ?? []).map(tokenFilterKey));
  const ignore = new Set((settings.ignoreTokens ?? []).map(tokenFilterKey));
  return balances.filter((balance) => {
    const key = tokenFilterKey(balance);
    return (
      balance.isDust &&
      compareDecimalStrings(balance.usdValue, settings.minDustUsdPerToken) >= 0 &&
      compareDecimalStrings(balance.usdValue, settings.maxDustUsdPerToken) <= 0 &&
      !ignore.has(key) &&
      (include.size === 0 || include.has(key))
    );
  });
}

function automaticNativeAllowanceUsd(
  selectedBalances: DustBalance[],
  nativeBalances: NativeBalance[] | undefined,
  settings: SweepPipelineSettings,
): string {
  if (!nativeBalances) {
    return "0";
  }
  const reserveUsd = settings.nativeGasReserveUsd ?? "0.50";
  const include = new Set((settings.includeTokens ?? []).map(tokenFilterKey));
  const ignore = new Set((settings.ignoreTokens ?? []).map(tokenFilterKey));
  const byChain = new Map(nativeBalances.map((balance) => [balance.chainId, balance]));
  const selectedOperationCountByChain = new Map<number, number>();
  for (const balance of selectedBalances) {
    selectedOperationCountByChain.set(
      balance.chainId,
      (selectedOperationCountByChain.get(balance.chainId) ?? 0) + 1,
    );
  }
  let allowance = "0";

  for (const chainId of settings.sourceChainIds) {
    const nativeUsd = byChain.get(chainId)?.usdValue ?? "0";
    const selectedOperationCount = selectedOperationCountByChain.get(chainId) ?? 0;
    let dependentFeeBudgetUsd = "0";
    for (let index = 0; index < selectedOperationCount; index += 1) {
      dependentFeeBudgetUsd = addDecimalStrings(dependentFeeBudgetUsd, settings.maxGasAndFeesUsd);
    }
    const preExecutionTargetUsd = addDecimalStrings(reserveUsd, dependentFeeBudgetUsd);
    const needsGasTopUp = selectedOperationCount > 0 &&
      compareDecimalStrings(nativeUsd, preExecutionTargetUsd) < 0;
    if (needsGasTopUp) {
      const shortfall = subtractDecimalStrings(preExecutionTargetUsd, nativeUsd);
      const bufferedShortfall = addDecimalStrings(shortfall, multiplyDecimalByPercent(shortfall, "25"));
      allowance = addDecimalStrings(allowance, bufferedShortfall);
    }
    if (
      needsGasTopUp ||
      chainId === settings.destinationChainId ||
      compareDecimalStrings(nativeUsd, reserveUsd) <= 0
    ) {
      continue;
    }
    const nativeKey = tokenFilterKey({ chainId, token: NATIVE_TOKEN_FILTER_ADDRESS });
    if (ignore.has(nativeKey) || (include.size > 0 && !include.has(nativeKey))) {
      continue;
    }
    const surplus = subtractDecimalStrings(nativeUsd, reserveUsd);
    if (compareDecimalStrings(surplus, settings.maxDustUsdPerToken) <= 0) {
      allowance = addDecimalStrings(allowance, surplus);
    }
  }
  return allowance;
}

function scannerWithCachedInventory(scanner: BalanceScanner, cache: {
  account: HexAddress;
  chainIds: number[];
  nativeChainIds: number[];
  maxDustUsdPerToken: string;
  snapshot: BalanceScanSnapshot;
  nativeBalances?: NativeBalance[];
}): BalanceScanner {
  let currentCoverage = cloneCoverage(cache.snapshot.scanCoverage);
  let currentStats = cloneInventoryStats(cache.snapshot.inventoryStats);
  const exactScan = (account: HexAddress, chainIds: number[], maxDustUsdPerToken: string) =>
    account.toLowerCase() === cache.account.toLowerCase() &&
    maxDustUsdPerToken === cache.maxDustUsdPerToken &&
    sameChains(chainIds, cache.chainIds);
  const cachedSnapshot = (): BalanceScanSnapshot => ({
    balances: [...cache.snapshot.balances],
    ...(cache.snapshot.scanCoverage ? { scanCoverage: cloneCoverage(cache.snapshot.scanCoverage) } : {}),
    ...(cache.snapshot.inventoryStats ? { inventoryStats: cloneInventoryStats(cache.snapshot.inventoryStats) } : {}),
  });

  const cachedNativeChainSet = new Set(cache.nativeChainIds);
  const canServeNativeFromCache = (account: HexAddress, nativeChainIds: number[]) =>
    Boolean(
      cache.nativeBalances &&
      account.toLowerCase() === cache.account.toLowerCase() &&
      nativeChainIds.every((chainId) => cachedNativeChainSet.has(chainId)),
    );
  const clonedCachedNativeBalances = (nativeChainIds: number[]): NativeBalance[] => {
    const requestedSet = new Set(nativeChainIds);
    return (cache.nativeBalances ?? [])
      .filter((balance) => requestedSet.has(balance.chainId))
      .map((balance) => ({ ...balance }));
  };

  return {
    ...(scanner.tokenBalanceRaw
      ? { tokenBalanceRaw: (input) => scanner.tokenBalanceRaw!(input) }
      : {}),
    scan: async (account, chainIds, maxDustUsdPerToken, options) => {
      if (exactScan(account, chainIds, maxDustUsdPerToken)) {
        currentCoverage = cloneCoverage(cache.snapshot.scanCoverage);
        currentStats = cloneInventoryStats(cache.snapshot.inventoryStats);
        return [...cache.snapshot.balances];
      }
      const snapshot = scanner.scanSnapshot
        ? await scanner.scanSnapshot(account, chainIds, maxDustUsdPerToken, options)
        : legacySnapshot(
          scanner,
          await scanner.scan(account, chainIds, maxDustUsdPerToken, options),
        );
      currentCoverage = cloneCoverage(snapshot.scanCoverage);
      currentStats = cloneInventoryStats(snapshot.inventoryStats);
      return [...snapshot.balances];
    },
    scanSnapshot: async (account, chainIds, maxDustUsdPerToken, options) => {
      if (exactScan(account, chainIds, maxDustUsdPerToken)) {
        currentCoverage = cloneCoverage(cache.snapshot.scanCoverage);
        currentStats = cloneInventoryStats(cache.snapshot.inventoryStats);
        return cachedSnapshot();
      }
      const snapshot = scanner.scanSnapshot
        ? await scanner.scanSnapshot(account, chainIds, maxDustUsdPerToken, options)
        : legacySnapshot(
          scanner,
          await scanner.scan(account, chainIds, maxDustUsdPerToken, options),
        );
      currentCoverage = cloneCoverage(snapshot.scanCoverage);
      currentStats = cloneInventoryStats(snapshot.inventoryStats);
      return cloneSnapshot(snapshot);
    },
    ...(scanner.scanInventory || cache.nativeBalances
      ? {
        scanInventory: async (account, chainIds, nativeChainIds, maxDustUsdPerToken, options) => {
          const nativeFromCache = canServeNativeFromCache(account, nativeChainIds);
          if (!exactScan(account, chainIds, maxDustUsdPerToken) && !nativeFromCache && scanner.scanInventory) {
            const snapshot = await scanner.scanInventory(
              account,
              chainIds,
              nativeChainIds,
              maxDustUsdPerToken,
              options,
            );
            currentCoverage = cloneCoverage(snapshot.scanCoverage);
            currentStats = cloneInventoryStats(snapshot.inventoryStats);
            return {
              ...cloneSnapshot(snapshot),
              ...(snapshot.nativeBalances
                ? { nativeBalances: snapshot.nativeBalances.map((balance) => ({ ...balance })) }
                : {}),
            };
          }
          let balancesSnapshot: BalanceScanSnapshot;
          if (exactScan(account, chainIds, maxDustUsdPerToken)) {
            currentCoverage = cloneCoverage(cache.snapshot.scanCoverage);
            currentStats = cloneInventoryStats(cache.snapshot.inventoryStats);
            balancesSnapshot = cachedSnapshot();
          } else {
            const snapshot = scanner.scanSnapshot
              ? await scanner.scanSnapshot(account, chainIds, maxDustUsdPerToken, options)
              : legacySnapshot(
                scanner,
                await scanner.scan(account, chainIds, maxDustUsdPerToken, options),
              );
            currentCoverage = cloneCoverage(snapshot.scanCoverage);
            currentStats = cloneInventoryStats(snapshot.inventoryStats);
            balancesSnapshot = cloneSnapshot(snapshot);
          }
          const nativeBalances = nativeFromCache
            ? clonedCachedNativeBalances(nativeChainIds)
            : scanner.scanNativeBalances
              ? (await scanner.scanNativeBalances(account, nativeChainIds, options)).map((balance) => ({ ...balance }))
              : undefined;
          return {
            ...balancesSnapshot,
            ...(nativeBalances ? { nativeBalances } : {}),
          };
        },
      }
      : {}),
    ...(scanner.scanNativeBalances
      ? {
        scanNativeBalances: async (account: HexAddress, chainIds: number[], options?: { signal?: AbortSignal }) =>
          cache.nativeBalances &&
          account.toLowerCase() === cache.account.toLowerCase() &&
          sameChains(chainIds, cache.nativeChainIds)
            ? cache.nativeBalances.map((balance) => ({ ...balance }))
            : scanner.scanNativeBalances!(account, chainIds, options),
      }
      : {}),
    inventoryStats: () => cloneInventoryStats(currentStats),
    scanCoverage: () => cloneCoverage(currentCoverage),
  };
}

function sameChains(left: number[], right: number[]): boolean {
  return [...new Set(left)].sort((a, b) => a - b).join(",") === [...new Set(right)].sort((a, b) => a - b).join(",");
}

function cloneSnapshot(snapshot: BalanceScanSnapshot): BalanceScanSnapshot {
  return {
    balances: [...snapshot.balances],
    ...(snapshot.scanCoverage ? { scanCoverage: cloneCoverage(snapshot.scanCoverage) } : {}),
    ...(snapshot.inventoryStats ? { inventoryStats: cloneInventoryStats(snapshot.inventoryStats) } : {}),
  };
}

function legacySnapshot(scanner: BalanceScanner, balances: DustBalance[]): BalanceScanSnapshot {
  const scanCoverage = scanner.scanCoverage?.();
  const inventoryStats = scanner.inventoryStats?.();
  return {
    balances,
    ...(scanCoverage ? { scanCoverage: cloneCoverage(scanCoverage) } : {}),
    ...(inventoryStats ? { inventoryStats: cloneInventoryStats(inventoryStats) } : {}),
  };
}

function cloneCoverage(coverage: BalanceScanCoverage): BalanceScanCoverage;
function cloneCoverage(coverage: undefined): undefined;
function cloneCoverage(coverage: BalanceScanCoverage | undefined): BalanceScanCoverage | undefined;
function cloneCoverage(coverage: BalanceScanCoverage | undefined): BalanceScanCoverage | undefined {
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

function cloneInventoryStats(stats: AgentWalletInventoryStats): AgentWalletInventoryStats;
function cloneInventoryStats(stats: undefined): undefined;
function cloneInventoryStats(stats: AgentWalletInventoryStats | undefined): AgentWalletInventoryStats | undefined;
function cloneInventoryStats(stats: AgentWalletInventoryStats | undefined): AgentWalletInventoryStats | undefined {
  return stats ? { ...stats } : undefined;
}

function assertNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new SweepDustError("Preview was cancelled", "INVARIANT_FAILED", { stage: "preview_cancelled" });
  }
}
