import { SUPPORTED_CHAINS } from "../config/chains.js";
import { SweepDustError } from "../domain/errors.js";
import type {
  NativeBridgeStep,
  NormalizedQuote,
  SourceNativeFallbackDiagnostics,
  SourceNativeFallbackRejectionCode,
  SweepPlan,
  SweepStep,
} from "../domain/types.js";
import { tokenRiskAllowsQuoteAndExecution } from "../risk/riskEngine.js";
import type { PlanningCandidate } from "./planner.js";
import type { QuoteEngine } from "../quotes/quoteEngine.js";
import {
  addDecimalStrings,
  compareDecimalStrings,
  subtractDecimalStrings,
} from "./profitability.js";

const sourceNativeLocalQuoteConcurrency = 4;

type LocalQuoteResult =
  | { status: "quoted"; quote: NormalizedQuote }
  | { status: "failed"; error: unknown }
  | { status: "deadline" };

export async function selectSourceNativeConsolidationRoutes(input: {
  plan: SweepPlan;
  quoteEngine: Pick<QuoteEngine, "quoteToSourceNative" | "quoteNativeGasTopUp">;
  fallbackCandidates?: PlanningCandidate[];
  previewDeadlineMilliseconds?: number;
  nowMilliseconds?: () => number;
  abortSignal?: AbortSignal;
}): Promise<SweepPlan> {
  if (input.plan.policy.sweepMode === "per-chain-native" || input.plan.policy.destinationAsset !== "native") {
    return input.plan;
  }
  const groups = crossChainTokenStepsBySource(input.plan);
  const replacements = new Map<number, Extract<SweepStep, { type: "swap" }>>();
  const bridgesAfterStep = new Map<number, NativeBridgeStep>();
  let expectedNetProfitUsd = input.plan.expectedNetProfitUsd;
  const localComparisonQuotes = await quoteDirectLocalRoutes(input, groups);

  for (const [sourceChainId, entries] of groups) {
    if (entries.length < 1 || deadlineReached(input)) {
      continue;
    }
    assertNotCancelled(input.abortSignal);
    const sourceChain = SUPPORTED_CHAINS.find((chain) => chain.chainId === sourceChainId);
    const destinationChainId = input.plan.policy.destinationChainId;
    if (destinationChainId === undefined) {
      continue;
    }
    const destinationChain = SUPPORTED_CHAINS.find(
      (chain) => chain.chainId === destinationChainId,
    );
    if (!sourceChain || !destinationChain) {
      continue;
    }

    try {
      const localSwaps: Array<{ index: number; step: Extract<SweepStep, { type: "swap" }> }> = [];
      let directFeesUsd = "0";
      let localFeesUsd = "0";
      let minimumNativeOutputRaw = 0n;
      let directMinimumDestinationOutputRaw = 0n;
      let directExpectedDestinationOutputRaw = 0n;
      let selectedGrossUsd = "0";
      for (const { index, step } of entries) {
        if (deadlineReached(input)) {
          throw new Error("preview deadline reached");
        }
        assertNotCancelled(input.abortSignal);
        const result = localComparisonQuotes.get(index);
        if (result?.status !== "quoted") {
          throw result?.status === "failed" ? result.error : new Error("preview deadline reached");
        }
        const quote = result.quote;
        if (compareDecimalStrings(quote.estimatedFeesUsd, input.plan.policy.maxGasAndFeesUsd) > 0) {
          throw new Error("local fee cap exceeded");
        }
        localSwaps.push({
          index,
          step: {
            type: "swap",
            routeRole: "source_native_consolidation",
            chainId: sourceChainId,
            balance: step.balance,
            quote,
          },
        });
        directFeesUsd = addDecimalStrings(directFeesUsd, step.quote.estimatedFeesUsd);
        directMinimumDestinationOutputRaw += step.quote.minBuyAmountRaw;
        directExpectedDestinationOutputRaw += step.quote.valueRaw;
        localFeesUsd = addDecimalStrings(localFeesUsd, quote.estimatedFeesUsd);
        selectedGrossUsd = addDecimalStrings(selectedGrossUsd, step.balance.usdValue);
        minimumNativeOutputRaw += quote.minBuyAmountRaw;
      }
      if (minimumNativeOutputRaw <= 0n || deadlineReached(input)) {
        continue;
      }
      const amountHuman = evmNativeRawToHuman(minimumNativeOutputRaw);
      const bridgeGrossUsd = compareDecimalStrings(selectedGrossUsd, localFeesUsd) > 0
        ? subtractDecimalStrings(selectedGrossUsd, localFeesUsd)
        : "0";
      const bridgeQuote = await input.quoteEngine.quoteNativeGasTopUp({
        fromChainId: sourceChainId,
        toChainId: destinationChainId,
        fromSymbol: sourceChain.nativeTokenSymbol,
        toSymbol: destinationChain.nativeTokenSymbol,
        amountHuman,
        ...(compareDecimalStrings(bridgeGrossUsd, "0") > 0 ? { sourceUsdValue: bridgeGrossUsd } : {}),
        userAccount: input.plan.policy.userAccount,
        recipient: input.plan.policy.recipient,
      });
      if (compareDecimalStrings(bridgeQuote.estimatedFeesUsd, input.plan.policy.maxGasAndFeesUsd) > 0) {
        continue;
      }
      const consolidatedFeesUsd = addDecimalStrings(localFeesUsd, bridgeQuote.estimatedFeesUsd);
      if (
        input.plan.policy.maxTotalFeesUsd !== undefined &&
        compareDecimalStrings(consolidatedFeesUsd, directFeesUsd) > 0 &&
        compareDecimalStrings(
          addDecimalStrings(
            subtractDecimalStrings(planTotalFeesUsd(input.plan.steps), directFeesUsd),
            consolidatedFeesUsd,
          ),
          input.plan.policy.maxTotalFeesUsd,
        ) > 0
      ) {
        continue;
      }
      const feeComparison = compareDecimalStrings(consolidatedFeesUsd, directFeesUsd);
      const hasStrictImprovement =
        feeComparison < 0 ||
        bridgeQuote.minBuyAmountRaw > directMinimumDestinationOutputRaw ||
        bridgeQuote.valueRaw > directExpectedDestinationOutputRaw;
      if (
        feeComparison > 0 ||
        bridgeQuote.minBuyAmountRaw < directMinimumDestinationOutputRaw ||
        bridgeQuote.valueRaw < directExpectedDestinationOutputRaw ||
        !hasStrictImprovement
      ) {
        continue;
      }
      for (const replacement of localSwaps) {
        replacements.set(replacement.index, replacement.step);
      }
      bridgesAfterStep.set(localSwaps.at(-1)!.index, {
        type: "native_bridge",
        routeRole: "source_native_consolidation",
        sourceChainId,
        destinationChainId,
        fromSymbol: sourceChain.nativeTokenSymbol,
        toSymbol: destinationChain.nativeTokenSymbol,
        amountHuman,
        estimatedUsdValue: bridgeGrossUsd,
        quote: bridgeQuote,
      });
      expectedNetProfitUsd = subtractDecimalStrings(
        addDecimalStrings(expectedNetProfitUsd, directFeesUsd),
        consolidatedFeesUsd,
      );
    } catch (error) {
      assertNotCancelled(input.abortSignal);
      continue;
    }
  }

  if (replacements.size === 0) {
    return addSourceNativeFallbackRoutes({
      ...input,
      plan: input.plan,
      expectedNetProfitUsd,
    });
  }
  const steps = input.plan.steps.flatMap((step, index) => [
    replacements.get(index) ?? step,
    ...(bridgesAfterStep.has(index) ? [bridgesAfterStep.get(index)!] : []),
  ]);
  return addSourceNativeFallbackRoutes({
    ...input,
    plan: { ...input.plan, steps, expectedNetProfitUsd },
    expectedNetProfitUsd,
  });
}

async function quoteDirectLocalRoutes(
  input: {
    plan: SweepPlan;
    quoteEngine: Pick<QuoteEngine, "quoteToSourceNative">;
    previewDeadlineMilliseconds?: number;
    nowMilliseconds?: () => number;
    abortSignal?: AbortSignal;
  },
  groups: Map<number, Array<{ index: number; step: Extract<SweepStep, { type: "bridge" }> }>>,
): Promise<Map<number, LocalQuoteResult>> {
  const jobs = roundRobinBySource(
    [...groups.entries()]
      .sort(([left], [right]) => left - right)
      .map(([sourceChainId, entries]) => ({
        sourceChainId,
        entries: [...entries].sort((left, right) => left.index - right.index),
      })),
  );
  const results = new Map<number, LocalQuoteResult>();
  await runBoundedLocalQuotePool(jobs, input, async (job) => {
    const sourceChain = SUPPORTED_CHAINS.find((chain) => chain.chainId === job.sourceChainId);
    if (!sourceChain) {
      results.set(job.entry.index, { status: "failed", error: new Error("unsupported source chain") });
      return;
    }
    try {
      const quote = await input.quoteEngine.quoteToSourceNative(
        job.entry.step.balance,
        sourceChain.nativeTokenSymbol,
      );
      results.set(job.entry.index, deadlineReached(input)
        ? { status: "deadline" }
        : { status: "quoted", quote });
    } catch (error) {
      results.set(job.entry.index, { status: "failed", error });
    }
  });
  return results;
}

function roundRobinBySource<T>(
  groups: Array<{ sourceChainId: number; entries: T[] }>,
): Array<{ sourceChainId: number; entry: T }> {
  const jobs: Array<{ sourceChainId: number; entry: T }> = [];
  const maximum = Math.max(0, ...groups.map((group) => group.entries.length));
  for (let round = 0; round < maximum; round += 1) {
    for (const group of groups) {
      const entry = group.entries[round];
      if (entry !== undefined) {
        jobs.push({ sourceChainId: group.sourceChainId, entry });
      }
    }
  }
  return jobs;
}

async function runBoundedLocalQuotePool<T>(
  jobs: T[],
  input: {
    previewDeadlineMilliseconds?: number;
    nowMilliseconds?: () => number;
    abortSignal?: AbortSignal;
  },
  run: (job: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < jobs.length) {
      if (deadlineReached(input)) {
        return;
      }
      assertNotCancelled(input.abortSignal);
      const index = nextIndex;
      nextIndex += 1;
      await run(jobs[index]!);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(sourceNativeLocalQuoteConcurrency, jobs.length) },
      () => worker(),
    ),
  );
}

function crossChainTokenStepsBySource(
  plan: SweepPlan,
): Map<number, Array<{ index: number; step: Extract<SweepStep, { type: "bridge" }> }>> {
  const groups = new Map<number, Array<{ index: number; step: Extract<SweepStep, { type: "bridge" }> }>>();
  plan.steps.forEach((step, index) => {
    if (step.type !== "bridge") {
      return;
    }
    const entries = groups.get(step.sourceChainId) ?? [];
    entries.push({ index, step });
    groups.set(step.sourceChainId, entries);
  });
  return groups;
}

async function addSourceNativeFallbackRoutes(input: {
  plan: SweepPlan;
  quoteEngine: Pick<QuoteEngine, "quoteToSourceNative" | "quoteNativeGasTopUp">;
  fallbackCandidates?: PlanningCandidate[];
  expectedNetProfitUsd: string;
  previewDeadlineMilliseconds?: number;
  nowMilliseconds?: () => number;
  abortSignal?: AbortSignal;
}): Promise<SweepPlan> {
  const economicDirectSkipKeys = new Set(
    input.plan.skipped
      .filter((skipped) =>
        skipped.diagnosticCode === "policy_fee_cap" || skipped.diagnosticCode === "not_profitable"
      )
      .map((skipped) => `${skipped.chainId}:${skipped.token.toLowerCase()}`),
  );
  const fallbackCandidates = input.fallbackCandidates?.filter((candidate) =>
    tokenRiskAllowsQuoteAndExecution(candidate.risk) &&
    !candidate.policyFailureReason &&
    (
      (!candidate.quote &&
        candidate.quoteFailureCode !== undefined &&
        candidate.quoteFailureCode !== "preview_deadline") ||
      (candidate.quote !== undefined && economicDirectSkipKeys.has(candidateKey(candidate)))
    )
  ) ?? [];
  if (fallbackCandidates.length === 0) {
    return input.plan;
  }

  const existingTokenStepKeys = new Set<string>();
  for (const step of input.plan.steps) {
    if (step.type === "swap") {
      existingTokenStepKeys.add(`${step.chainId}:${step.balance.token.toLowerCase()}`);
    } else if (step.type === "bridge") {
      existingTokenStepKeys.add(`${step.sourceChainId}:${step.balance.token.toLowerCase()}`);
    }
  }

  const fallbackBySource = new Map<number, PlanningCandidate[]>();
  for (const candidate of fallbackCandidates) {
    if (existingTokenStepKeys.has(candidateKey(candidate))) {
      continue;
    }
    const entries = fallbackBySource.get(candidate.balance.chainId) ?? [];
    entries.push(candidate);
    fallbackBySource.set(candidate.balance.chainId, entries);
  }
  if (fallbackBySource.size === 0) {
    return input.plan;
  }

  const fallbackLocalQuotes = await quoteFallbackLocalRoutes(input, fallbackBySource);

  const addedSteps: SweepStep[] = [];
  const replacedKeys = new Set<string>();
  let expectedNetProfitUsd = input.expectedNetProfitUsd;
  let totalFeesUsd = planTotalFeesUsd(input.plan.steps);
  const diagnostics: SourceNativeFallbackDiagnostics = {
    attemptedGroupCount: 0,
    acceptedGroupCount: 0,
    rejectionCodeCounts: {},
  };

  for (const [sourceChainId, candidates] of fallbackBySource) {
    if (deadlineReached(input)) {
      recordFallbackRejection(diagnostics, "deadline");
      continue;
    }
    assertNotCancelled(input.abortSignal);
    diagnostics.attemptedGroupCount += 1;
    const sourceChain = SUPPORTED_CHAINS.find((chain) => chain.chainId === sourceChainId);
    const destinationChainId = input.plan.policy.destinationChainId;
    if (destinationChainId === undefined) {
      recordFallbackRejection(diagnostics, "unsupported_chain");
      continue;
    }
    const destinationChain = SUPPORTED_CHAINS.find(
      (chain) => chain.chainId === destinationChainId,
    );
    if (!sourceChain || !destinationChain) {
      recordFallbackRejection(diagnostics, "unsupported_chain");
      continue;
    }

    try {
      const localSwaps: Array<Extract<SweepStep, { type: "swap" }>> = [];
      const acceptedCandidates: PlanningCandidate[] = [];
      let localFeesUsd = "0";
      let selectedGrossUsd = "0";
      let minimumNativeOutputRaw = 0n;
      const canonicalCandidates = [...candidates].sort((left, right) =>
        candidateKey(left).localeCompare(candidateKey(right))
      );
      for (const candidate of canonicalCandidates) {
        if (deadlineReached(input)) {
          recordFallbackRejection(diagnostics, "deadline");
          continue;
        }
        assertNotCancelled(input.abortSignal);
        const result = fallbackLocalQuotes.get(candidate);
        if (result?.status !== "quoted") {
          recordFallbackRejection(
            diagnostics,
            result?.status === "deadline" ? "deadline" : classifyLocalQuoteRejection(
              result?.status === "failed" ? result.error : new Error("local quote unavailable"),
            ),
          );
          continue;
        }
        const quote = result.quote;
        if (compareDecimalStrings(quote.estimatedFeesUsd, input.plan.policy.maxGasAndFeesUsd) > 0) {
          recordFallbackRejection(diagnostics, "local_fee_cap");
          continue;
        }
        if (quote.minBuyAmountRaw <= 0n || quote.valueRaw <= 0n) {
          recordFallbackRejection(diagnostics, "local_zero_output");
          continue;
        }
        localSwaps.push({
          type: "swap",
          routeRole: "source_native_consolidation",
          chainId: sourceChainId,
          balance: candidate.balance,
          quote,
        });
        acceptedCandidates.push(candidate);
        localFeesUsd = addDecimalStrings(localFeesUsd, quote.estimatedFeesUsd);
        selectedGrossUsd = addDecimalStrings(selectedGrossUsd, candidate.balance.usdValue);
        minimumNativeOutputRaw += quote.minBuyAmountRaw;
      }
      if (localSwaps.length === 0 || minimumNativeOutputRaw <= 0n || deadlineReached(input)) {
        recordFallbackRejection(diagnostics, deadlineReached(input) ? "deadline" : "no_local_swaps");
        continue;
      }

      if (sourceChainId === destinationChainId) {
        if (!input.plan.policy.allowUneconomicSwaps && compareDecimalStrings(selectedGrossUsd, localFeesUsd) <= 0) {
          recordFallbackRejection(diagnostics, "non_positive_net");
          continue;
        }
        const groupNetUsd = subtractDecimalStrings(selectedGrossUsd, localFeesUsd);
        if (!input.plan.policy.allowUneconomicSwaps && compareDecimalStrings(groupNetUsd, input.plan.policy.minNetProfitUsd) < 0) {
          recordFallbackRejection(diagnostics, "min_net_not_met");
          continue;
        }
        if (
          input.plan.policy.maxTotalFeesUsd !== undefined &&
          compareDecimalStrings(addDecimalStrings(totalFeesUsd, localFeesUsd), input.plan.policy.maxTotalFeesUsd) > 0
        ) {
          recordFallbackRejection(diagnostics, "local_fee_cap");
          continue;
        }
        addedSteps.push(...localSwaps);
        totalFeesUsd = addDecimalStrings(totalFeesUsd, localFeesUsd);
        expectedNetProfitUsd = addDecimalStrings(expectedNetProfitUsd, groupNetUsd);
        diagnostics.acceptedGroupCount += 1;
        for (const candidate of acceptedCandidates) {
          replacedKeys.add(candidateKey(candidate));
        }
        continue;
      }

      let acceptedBridge: {
        localSwaps: Array<Extract<SweepStep, { type: "swap" }>>;
        candidates: PlanningCandidate[];
        quote: Awaited<ReturnType<QuoteEngine["quoteNativeGasTopUp"]>>;
        amountHuman: string;
        bridgeGrossUsd: string;
        groupNetUsd: string;
      } | undefined;
      for (const prefixSize of bridgeSalvagePrefixSizes(localSwaps.length)) {
        if (deadlineReached(input)) {
          recordFallbackRejection(diagnostics, "deadline");
          break;
        }
        assertNotCancelled(input.abortSignal);
        const prefixSwaps = localSwaps.slice(0, prefixSize);
        const prefixCandidates = acceptedCandidates.slice(0, prefixSize);
        let prefixLocalFeesUsd = "0";
        let prefixSelectedGrossUsd = "0";
        let prefixMinimumNativeOutputRaw = 0n;
        for (let index = 0; index < prefixSize; index += 1) {
          prefixLocalFeesUsd = addDecimalStrings(prefixLocalFeesUsd, prefixSwaps[index]!.quote.estimatedFeesUsd);
          prefixSelectedGrossUsd = addDecimalStrings(prefixSelectedGrossUsd, prefixCandidates[index]!.balance.usdValue);
          prefixMinimumNativeOutputRaw += prefixSwaps[index]!.quote.minBuyAmountRaw;
        }
        const prefixAmountHuman = evmNativeRawToHuman(prefixMinimumNativeOutputRaw);
        const prefixBridgeGrossUsd = compareDecimalStrings(prefixSelectedGrossUsd, prefixLocalFeesUsd) > 0
          ? subtractDecimalStrings(prefixSelectedGrossUsd, prefixLocalFeesUsd)
          : "0";
        let bridgeQuote: Awaited<ReturnType<QuoteEngine["quoteNativeGasTopUp"]>>;
        try {
          bridgeQuote = await input.quoteEngine.quoteNativeGasTopUp({
            fromChainId: sourceChainId,
            toChainId: destinationChainId,
            fromSymbol: sourceChain.nativeTokenSymbol,
            toSymbol: destinationChain.nativeTokenSymbol,
            amountHuman: prefixAmountHuman,
            ...(compareDecimalStrings(prefixBridgeGrossUsd, "0") > 0 ? { sourceUsdValue: prefixBridgeGrossUsd } : {}),
            userAccount: input.plan.policy.userAccount,
            recipient: input.plan.policy.recipient,
          });
        } catch (error) {
          recordFallbackRejection(diagnostics, classifyBridgeQuoteRejection(error));
          continue;
        }
        if (compareDecimalStrings(bridgeQuote.estimatedFeesUsd, input.plan.policy.maxGasAndFeesUsd) > 0) {
          recordFallbackRejection(diagnostics, "bridge_fee_cap");
          continue;
        }
        if (bridgeQuote.minBuyAmountRaw <= 0n || bridgeQuote.valueRaw <= 0n) {
          recordFallbackRejection(diagnostics, "bridge_zero_output");
          continue;
        }
        const totalFeesUsd = addDecimalStrings(prefixLocalFeesUsd, bridgeQuote.estimatedFeesUsd);
        if (!input.plan.policy.allowUneconomicSwaps && compareDecimalStrings(prefixSelectedGrossUsd, totalFeesUsd) <= 0) {
          recordFallbackRejection(diagnostics, "non_positive_net");
          continue;
        }
        const groupNetUsd = subtractDecimalStrings(prefixSelectedGrossUsd, totalFeesUsd);
        if (!input.plan.policy.allowUneconomicSwaps && compareDecimalStrings(groupNetUsd, input.plan.policy.minNetProfitUsd) < 0) {
          recordFallbackRejection(diagnostics, "min_net_not_met");
          continue;
        }
        if (
          input.plan.policy.maxTotalFeesUsd !== undefined &&
          compareDecimalStrings(addDecimalStrings(totalFeesUsd, totalFeesUsdForGroup(prefixLocalFeesUsd, bridgeQuote.estimatedFeesUsd)), input.plan.policy.maxTotalFeesUsd) > 0
        ) {
          recordFallbackRejection(diagnostics, "bridge_fee_cap");
          continue;
        }
        acceptedBridge = {
          localSwaps: prefixSwaps,
          candidates: prefixCandidates,
          quote: bridgeQuote,
          amountHuman: prefixAmountHuman,
          bridgeGrossUsd: prefixBridgeGrossUsd,
          groupNetUsd,
        };
        break;
      }
      if (!acceptedBridge) {
        continue;
      }

      addedSteps.push(...acceptedBridge.localSwaps, {
        type: "native_bridge",
        routeRole: "source_native_consolidation",
        sourceChainId,
        destinationChainId,
        fromSymbol: sourceChain.nativeTokenSymbol,
        toSymbol: destinationChain.nativeTokenSymbol,
        amountHuman: acceptedBridge.amountHuman,
        estimatedUsdValue: acceptedBridge.bridgeGrossUsd,
        quote: acceptedBridge.quote,
      });
      expectedNetProfitUsd = addDecimalStrings(expectedNetProfitUsd, acceptedBridge.groupNetUsd);
      totalFeesUsd = addDecimalStrings(
        totalFeesUsd,
        totalFeesUsdForGroup(
          acceptedBridge.localSwaps.reduce((sum, swap) => addDecimalStrings(sum, swap.quote.estimatedFeesUsd), "0"),
          acceptedBridge.quote.estimatedFeesUsd,
        ),
      );
      diagnostics.acceptedGroupCount += 1;
      for (const candidate of acceptedBridge.candidates) {
        replacedKeys.add(candidateKey(candidate));
      }
    } catch (error) {
      assertNotCancelled(input.abortSignal);
      recordFallbackRejection(diagnostics, "local_quote_failed");
      continue;
    }
  }

  if (addedSteps.length === 0) {
    return withSourceNativeFallbackDiagnostics(input.plan, diagnostics);
  }
  return {
    ...input.plan,
    steps: [...input.plan.steps, ...addedSteps],
    skipped: input.plan.skipped.filter((item) => !replacedKeys.has(`${item.chainId}:${item.token.toLowerCase()}`)),
    expectedNetProfitUsd,
    sourceNativeFallbackDiagnostics: diagnostics,
  };
}

async function quoteFallbackLocalRoutes(
  input: {
    quoteEngine: Pick<QuoteEngine, "quoteToSourceNative">;
    previewDeadlineMilliseconds?: number;
    nowMilliseconds?: () => number;
    abortSignal?: AbortSignal;
  },
  fallbackBySource: Map<number, PlanningCandidate[]>,
): Promise<Map<PlanningCandidate, LocalQuoteResult>> {
  const jobs = roundRobinBySource(
    [...fallbackBySource.entries()]
      .sort(([left], [right]) => left - right)
      .map(([sourceChainId, entries]) => ({
        sourceChainId,
        entries: [...entries].sort((left, right) => candidateKey(left).localeCompare(candidateKey(right))),
      })),
  );
  const results = new Map<PlanningCandidate, LocalQuoteResult>();
  await runBoundedLocalQuotePool(jobs, input, async (job) => {
    const sourceChain = SUPPORTED_CHAINS.find((chain) => chain.chainId === job.sourceChainId);
    if (!sourceChain) {
      results.set(job.entry, { status: "failed", error: new Error("unsupported source chain") });
      return;
    }
    try {
      const quote = await input.quoteEngine.quoteToSourceNative(
        job.entry.balance,
        sourceChain.nativeTokenSymbol,
      );
      results.set(job.entry, deadlineReached(input)
        ? { status: "deadline" }
        : { status: "quoted", quote });
    } catch (error) {
      results.set(job.entry, { status: "failed", error });
    }
  });
  return results;
}

function bridgeSalvagePrefixSizes(candidateCount: number): number[] {
  const sizes = [candidateCount];
  if (candidateCount > 1) {
    sizes.push(Math.ceil(candidateCount / 2));
  }
  if (candidateCount > 2) {
    sizes.push(1);
  }
  return [...new Set(sizes)].slice(0, 3);
}

function recordFallbackRejection(
  diagnostics: SourceNativeFallbackDiagnostics,
  code: SourceNativeFallbackRejectionCode,
): void {
  diagnostics.rejectionCodeCounts[code] = (diagnostics.rejectionCodeCounts[code] ?? 0) + 1;
}

function classifyLocalQuoteRejection(error: unknown): SourceNativeFallbackRejectionCode {
  if (!(error instanceof SweepDustError) || error.code !== "AGENT_WALLET_PARSE_FAILED") {
    return "local_quote_failed";
  }
  const field = (error.details as { field?: unknown } | undefined)?.field;
  switch (field) {
    case "route":
      return "local_quote_route_mismatch";
    case "destinationAmount":
    case "minDestAssetAmount":
    case "destAssetAmount":
    case "output":
      return "local_quote_output_invalid";
    case "estimatedFeesUsd":
      return "local_quote_fee_invalid";
    case "quoteGasEconomicsBinding":
      return "local_quote_gas_economics_invalid";
    case "quoteEconomicsBinding":
      return "local_quote_economics_binding_invalid";
    case "networkFee.usd":
      return "local_quote_network_fee_unpriced";
    default:
      return "local_quote_parse_failed";
  }
}

function classifyBridgeQuoteRejection(error: unknown): SourceNativeFallbackRejectionCode {
  if (!(error instanceof SweepDustError) || error.code !== "AGENT_WALLET_PARSE_FAILED") {
    return "bridge_quote_failed";
  }
  const field = (error.details as { field?: unknown } | undefined)?.field;
  switch (field) {
    case "route":
      return "bridge_quote_route_mismatch";
    case "destinationAmount":
    case "minDestAssetAmount":
    case "destAssetAmount":
    case "output":
      return "bridge_quote_output_invalid";
    case "estimatedFeesUsd":
      return "bridge_quote_fee_invalid";
    case "quoteGasEconomicsBinding":
      return "bridge_quote_gas_economics_invalid";
    case "quoteEconomicsBinding":
      return "bridge_quote_economics_binding_invalid";
    case "networkFee.usd":
      return "bridge_quote_network_fee_unpriced";
    default:
      return "bridge_quote_parse_failed";
  }
}

function withSourceNativeFallbackDiagnostics(
  plan: SweepPlan,
  diagnostics: SourceNativeFallbackDiagnostics,
): SweepPlan {
  if (diagnostics.attemptedGroupCount === 0 && diagnostics.acceptedGroupCount === 0) {
    return plan;
  }
  return {
    ...plan,
    sourceNativeFallbackDiagnostics: diagnostics,
  };
}

function candidateKey(candidate: Pick<PlanningCandidate, "balance">): string {
  return `${candidate.balance.chainId}:${candidate.balance.token.toLowerCase()}`;
}

function deadlineReached(input: {
  previewDeadlineMilliseconds?: number;
  nowMilliseconds?: () => number;
}): boolean {
  return input.previewDeadlineMilliseconds !== undefined &&
    (input.nowMilliseconds ?? Date.now)() >= input.previewDeadlineMilliseconds;
}

function assertNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new SweepDustError("Preview was cancelled", "INVARIANT_FAILED", { stage: "preview_cancelled" });
  }
}

function planTotalFeesUsd(steps: readonly SweepStep[]): string {
  return steps.reduce((sum, step) => addDecimalStrings(sum, step.quote.estimatedFeesUsd), "0");
}

function totalFeesUsdForGroup(localFeesUsd: string, bridgeFeeUsd: string): string {
  return addDecimalStrings(localFeesUsd, bridgeFeeUsd);
}

function evmNativeRawToHuman(valueRaw: bigint): string {
  const scale = 10n ** 18n;
  const whole = valueRaw / scale;
  const fraction = (valueRaw % scale).toString().padStart(18, "0").replace(/0+$/u, "");
  return fraction.length > 0 ? `${whole}.${fraction}` : whole.toString();
}
