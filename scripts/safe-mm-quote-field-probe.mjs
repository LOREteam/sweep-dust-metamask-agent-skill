#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const symbolPattern = /^[A-Za-z][A-Za-z0-9._-]{0,31}$/;
const amountPattern = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;
const chainIdPattern = /^[1-9]\d{0,9}$/;
const slippagePattern = /^(?:0|[1-9]\d?)(?:\.\d{1,4})?$/;
const maxProbeSlippagePercent = 10;
const probeTimeoutMilliseconds = 110_000;

export function parseProbeArgs(argv) {
  const [fromSymbol, amount, fromChainIdText, toSymbol, toChainIdText, slippagePercent] = argv;
  if (argv.length !== 6) {
    throw invalidProbeArgument("argumentCount");
  }
  if (!symbolPattern.test(fromSymbol) || !symbolPattern.test(toSymbol)) {
    throw invalidProbeArgument("symbol");
  }
  if (!amountPattern.test(amount) || Number(amount) <= 0) {
    throw invalidProbeArgument("amount");
  }
  if (!chainIdPattern.test(fromChainIdText) || !chainIdPattern.test(toChainIdText)) {
    throw invalidProbeArgument("chainId");
  }
  if (!slippagePattern.test(slippagePercent) || Number(slippagePercent) > maxProbeSlippagePercent) {
    throw invalidProbeArgument("slippagePercent");
  }

  const fromChainId = Number(fromChainIdText);
  const toChainId = Number(toChainIdText);
  if (!Number.isSafeInteger(fromChainId) || !Number.isSafeInteger(toChainId)) {
    throw invalidProbeArgument("chainId");
  }
  return {
    fromSymbol,
    toSymbol,
    amount,
    fromChainId,
    toChainId,
    slippagePercent,
    quoteStrategy: ["cost", "speed"],
  };
}

export function assertSupportedProbeChains(input, supportedChainIds) {
  if (!supportedChainIds.includes(input.fromChainId) || !supportedChainIds.includes(input.toChainId)) {
    throw invalidProbeArgument("unsupportedChainId");
  }
}

export async function runProbe(argv = process.argv.slice(2), dependencies) {
  let input;
  try {
    input = parseProbeArgs(argv);
  } catch {
    console.error(
      "usage: node scripts/safe-mm-quote-field-probe.mjs <fromSymbol> <amount> <fromChainId> <toSymbol> <toChainId> <slippagePercent>",
    );
    return 2;
  }

  const resolvedDependencies = dependencies ?? await loadProbeDependencies();
  try {
    assertSupportedProbeChains(input, resolvedDependencies.supportedChainIds);
  } catch {
    console.log(JSON.stringify({
      ok: false,
      execute: false,
      category: "unsupported_chain",
      rawExposed: false,
    }, null, 2));
    return 2;
  }

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    resolvedDependencies.timeoutMilliseconds ?? probeTimeoutMilliseconds,
  );
  timeout.unref();
  try {
    const quote = await resolvedDependencies.quoteGateway.quoteSwap(input, { signal: controller.signal });
    console.log(JSON.stringify({
      ok: true,
      execute: false,
      route: {
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
      },
      slippagePercent: input.slippagePercent,
      candidateCount: quote.selection?.candidateCount ?? 0,
      amountShapeVerified:
        typeof quote.destAssetAmountRaw === "string"
        && typeof quote.minDestAssetAmountRaw === "string",
      feeUsdCoverage: quote.gasEconomics?.feeUsdCoverage ?? "unavailable",
      paymentMode: quote.gasEconomics?.paymentMode ?? "unavailable",
      providerExpiryParsed: false,
      rawExposed: false,
    }, null, 2));
    return 0;
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      execute: false,
      category: resolvedDependencies.classifyError(error),
      rawExposed: false,
    }, null, 2));
    return 1;
  } finally {
    clearTimeout(timeout);
  }
}

async function loadProbeDependencies() {
  const [adapterModule, failureModule, chainsModule] = await Promise.all([
    import("../dist/src/agentWallet/agentWalletAdapter.js"),
    import("../dist/src/agentWallet/failureClassifier.js"),
    import("../dist/src/config/supportedChains.js"),
  ]);
  return {
    quoteGateway: new adapterModule.AgentWalletAdapter(),
    classifyError: failureModule.classifyAgentWalletQuoteFailure,
    supportedChainIds: chainsModule.SUPPORTED_CHAIN_IDS,
  };
}

function invalidProbeArgument(field) {
  const error = new Error("Invalid quote probe argument");
  error.field = field;
  return error;
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : undefined;
if (invokedPath === import.meta.url) {
  process.exitCode = await runProbe();
}
