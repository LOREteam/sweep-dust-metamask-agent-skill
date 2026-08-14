import { createConfiguredAgentWalletAdapter } from "../agentWallet/agentWalletFactory.js";
import type { AgentWalletHost } from "../agentWallet/gateway.js";
import { parseCliOptions } from "../config/cliArgs.js";
import { loadTokenRegistryWithMetadata } from "../config/tokenRegistry.js";
import { SweepDustError } from "../domain/errors.js";
import { runLifiQuoteCoverage } from "../operator/lifiQuoteCoverage.js";
import { createLiveBalanceScanner, type BalanceScanner } from "../scanner/scanner.js";

const externalRouteLookupFlag = "--allow-external-route-lookup";

export interface LifiQuoteCoverageCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  agentWallet?: AgentWalletHost;
  scanner?: BalanceScanner;
  fetch?: typeof fetch;
}

export async function runLifiQuoteCoverageCli(input: LifiQuoteCoverageCliInput = {}): Promise<Record<string, unknown>> {
  const argv = input.argv ?? process.argv.slice(2);
  const env = input.env ?? process.env;
  if (!argv.includes(externalRouteLookupFlag)) {
    throw new SweepDustError(
      "LI.FI quote coverage requires --allow-external-route-lookup",
      "INVARIANT_FAILED",
    );
  }
  if (argv.filter((argument) => argument === externalRouteLookupFlag).length !== 1) {
    throw new SweepDustError("Duplicate LI.FI external route lookup consent", "INVARIANT_FAILED");
  }
  const options = parseCliOptions([
    "node",
    "lifi-quote-coverage",
    ...normalizeCoverageArguments(argv.filter((argument) => argument !== externalRouteLookupFlag)),
  ], env);
  if (options.execute || options.preflight || options.quoteOnly || options.dryRun || options.liveScan) {
    throw new SweepDustError("LI.FI quote coverage accepts only its read-only route settings", "INVARIANT_FAILED");
  }
  if (options.destinationChainId === undefined || options.destinationSymbol === undefined) {
    throw new SweepDustError("LI.FI quote coverage requires single-destination route settings", "INVARIANT_FAILED", {
      sweepMode: options.sweepMode,
    });
  }
  const agentWallet = input.agentWallet ?? createConfiguredAgentWalletAdapter({ env });
  const scanner = input.scanner ?? createScanner(agentWallet, env);
  const account = await agentWallet.walletAddress();
  const balances = await scanner.scan(account, options.sourceChainIds, options.maxDustUsdPerToken, {
    rawBalanceResolution: "required",
  });
  const coverage = await runLifiQuoteCoverage({
    userAddress: account,
    destinationChainId: options.destinationChainId,
    candidates: balances.map((balance) => ({
      chainId: balance.chainId,
      token: balance.token,
      amountRaw: balance.rawBalanceState === "unavailable" ? "0" : balance.balanceRaw.toString(),
    })),
    ...(env["SWEEP_DUST_LIFI_API_KEY"] ? { apiKey: env["SWEEP_DUST_LIFI_API_KEY"] } : {}),
    ...(env["SWEEP_DUST_LIFI_BASE_URL"] ? { baseUrl: env["SWEEP_DUST_LIFI_BASE_URL"] } : {}),
    ...(input.fetch ? { fetch: input.fetch } : {}),
  });

  return {
    mode: "lifi-quote-coverage",
    execute: false,
    redacted: true,
    sourceChainIds: options.sourceChainIds,
    destinationChainId: options.destinationChainId,
    destinationSymbol: options.destinationSymbol,
    inventoryBalanceCount: balances.length,
    ...coverage,
  };
}

function normalizeCoverageArguments(argv: string[]): string[] {
  const aliases = new Map([
    ["--max-per-token-usd", "--max-dust-usd"],
    ["--max-slippage", "--max-slippage-percent"],
  ]);
  const normalized = argv.map((argument) => aliases.get(argument) ?? argument);
  for (const canonical of aliases.values()) {
    if (normalized.filter((argument) => argument === canonical).length > 1) {
      throw new SweepDustError("Duplicate LI.FI quote coverage setting", "INVARIANT_FAILED", { field: canonical });
    }
  }
  return normalized;
}

function createScanner(agentWallet: AgentWalletHost, env: NodeJS.ProcessEnv): BalanceScanner {
  return createLiveBalanceScanner({
    agentWallet: {
      walletAddress: agentWallet.walletAddress.bind(agentWallet),
      walletBalance: agentWallet.walletBalance.bind(agentWallet),
      ...(agentWallet.tokenAssets ? { tokenAssets: agentWallet.tokenAssets.bind(agentWallet) } : {}),
    },
    tokenRegistry: loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]).tokens,
    env,
  });
}
