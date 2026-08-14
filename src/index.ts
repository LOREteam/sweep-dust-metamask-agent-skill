import "./loadDotenv.js";

import { createConfiguredAgentWalletAdapter } from "./agentWallet/agentWalletFactory.js";
import type { AgentWalletBalanceGateway, AgentWalletStatusGateway } from "./agentWallet/gateway.js";
import { formatCliError } from "./cli/errorOutput.js";
import { buildCliInventoryParityReport } from "./cli/inventoryParity.js";
import { buildCliPreflight, cliPreflightExitCode, formatCliPreflightSummaryOnlyReport } from "./cli/preflight.js";
import {
  assertExecutionConsent,
  parseCliOptions,
  type CliOptions,
} from "./config/cliArgs.js";
import { cliPipelineSettings } from "./config/cliPipelineSettings.js";
import { loadTokenRegistryWithMetadata } from "./config/tokenRegistry.js";
import { SweepDustError } from "./domain/errors.js";
import type { TokenMetadata } from "./domain/types.js";
import {
  StaticDemoScanner,
  createLiveBalanceScanner,
  type BalanceScanner,
} from "./scanner/scanner.js";
import {
  publicAgentWalletReadiness,
  formatPublicSweepPipelineSummaryOnly,
  publicSweepPipelineResult,
  publicSweepExecutionPreview,
  publicSweepExecutionResult,
} from "./output/executionPresenter.js";
import { runSweepPipeline, type SweepPipelineMode, type SweepPreviewProgress } from "./service/sweepPipeline.js";
import {
  assertStorageHardeningForExecution,
  assertSqliteStorageForExecution,
  createPersistentJobStore,
  createPersistentStatusStore,
} from "./storage/persistentStores.js";

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write(mainCliHelpText());
    return;
  }
  const options = parseCliOptions();
  assertExecutionConsent(options);

  if (options.preflight) {
    const agentWallet = createConfiguredAgentWalletAdapter({ env: process.env });
    const tokenRegistry = loadTokenRegistryWithMetadata();
    const preflight = await buildCliPreflight({
      agentWallet,
      jobStore: createPersistentJobStore(persistentStorePaths(options)),
      env: process.env,
      tokenRegistryHash: tokenRegistry.metadata.sha256,
      tokenRegistrySignatureVerified: tokenRegistry.metadata.signature.verified,
      tokenRegistry: tokenRegistry.tokens,
      storagePaths: persistentStorePaths(options),
    });
    console.log(JSON.stringify(
      options.summaryOnly ? formatCliPreflightSummaryOnlyReport(preflight) : preflight,
      jsonReplacer,
      2,
    ));
    process.exitCode = cliPreflightExitCode(preflight);
    return;
  }

  const mode = pipelineMode(options);
  if (mode === "execute") {
    assertSqliteStorageForExecution(process.env);
    assertStorageHardeningForExecution(persistentStorePaths(options), process.env);
  }
  const shouldUseAgentWallet = mode === "execute" || mode === "live-scan" || mode === "quote";
  const tokenRegistry = loadTokenRegistryWithMetadata();
  const agentWallet = shouldUseAgentWallet
    ? createConfiguredAgentWalletAdapter({ env: process.env })
    : undefined;
  const scanner = buildScanner(agentWallet, tokenRegistry.tokens);
  const statusStore = mode === "execute" ? createPersistentStatusStore(persistentStorePaths(options)) : undefined;
  const jobStore = mode === "execute" ? createPersistentJobStore(persistentStorePaths(options)) : undefined;
  const onPreviewProgress = options.progressJsonl ? emitProgressJsonl : undefined;

  const result = await runSweepPipeline({
    mode,
    allowDemoAccount: options.demoAccount && !options.execute,
    includeRaw: options.includeRaw,
    waitForMfa: options.waitForMfa,
    settings: cliPipelineSettings(options),
    nowUnixSeconds: nowUnixSeconds(),
    scanner,
    tokenRegistry: tokenRegistry.tokens,
    tokenRegistryMetadata: tokenRegistry.metadata,
    tokenRegistryHash: tokenRegistry.metadata.sha256,
    ...(mode === "execute"
      ? {
          reloadTokenRegistry: () => loadTokenRegistryWithMetadata(
            tokenRegistry.metadata.sourcePath,
            undefined,
            process.env,
          ),
        }
      : {}),
    ...(onPreviewProgress ? { onPreviewProgress } : {}),
    ...(agentWallet ? { agentWallet } : {}),
    ...(statusStore ? { statusStore } : {}),
    ...(jobStore ? { jobStore } : {}),
    sweepId: "sweep-dust",
  });

  if (options.inventoryParity) {
    console.log(JSON.stringify(buildCliInventoryParityReport({
      result,
      settings: cliPipelineSettings(options),
    }), jsonReplacer, 2));
    return;
  }

  if (mode === "execute") {
    console.log(
      JSON.stringify(
        {
          agentWallet: publicAgentWalletReadiness({
            authStatus: result.authStatus,
            initShow: result.initShow,
            env: process.env,
          }),
          preview: publicSweepExecutionPreview(result.preview),
        },
        jsonReplacer,
        2,
      ),
    );
    console.log(
      JSON.stringify(
        {
          result: result.executionResult
            ? publicSweepExecutionResult(result.executionResult)
            : undefined,
          auditEventCount: result.audit?.length ?? 0,
          job: result.job
            ? {
              sweepId: result.job.sweepId,
              status: result.job.status,
              quoteIdCount: result.job.quoteIds.length,
              pollingIdCount: result.job.pollingIds.length,
              transactionHashCount: result.job.transactionHashes.length,
              errorCount: result.job.errors.length,
            }
            : undefined,
        },
        jsonReplacer,
        2,
      ),
    );
    return;
  }

  const publicResult = publicSweepPipelineResult(result);
  console.log(JSON.stringify(
    options.summaryOnly ? formatPublicSweepPipelineSummaryOnly(publicResult) : publicResult,
    jsonReplacer,
    2,
  ));
}

function mainCliHelpText(): string {
  return [
    "Usage: npm.cmd run start:cli -- [mode] --sweep-mode <mode> --source-chains <chains> [options]",
    "",
    "Modes:",
    "  --preflight          Readiness checks only.",
    "  --dry-run            Local planning only.",
    "  --live-scan          Read-only Agent Wallet inventory.",
    "  --quote              Read-only Agent Wallet Preview.",
    "  --inventory-parity   Read-only inventory comparison.",
    "  --execute            Controlled real execution; requires every documented guard.",
    "",
    "Common options:",
    "  --sweep-mode <single-destination|per-chain-native>",
    "  --source-chains <ids|aliases|all>",
    "  --destination-chain <id|alias>      Required only for single-destination.",
    "  --destination-chain-id <id|alias>   Required only for single-destination.",
    "  --min-dust-usd <amount>",
    "  --max-dust-usd <amount>",
    "  --max-fee-per-operation-usd <amount>",
    "  --max-fee-per-transaction-usd <amount>",
    "  --allow-uneconomic-swaps <true|false>",
    "  --max-slippage-percent <percent>",
    "  --max-slippage <percent>",
    "  --include-tokens <filters>",
    "  --ignore-tokens <filters>",
    "  --progress-jsonl                       Emit bounded Preview progress to stderr.",
    "  --summary-only                         Emit compact user-facing output.",
    "  -h, --help",
    "",
    "Help exits before parsing execute consent, accessing Agent Wallet, or changing state.",
    "",
  ].join("\n");
}

function emitProgressJsonl(event: SweepPreviewProgress): void {
  process.stderr.write(`${JSON.stringify({ type: "sweep_progress", ...event }, jsonReplacer)}\n`);
}

function pipelineMode(options: CliOptions): SweepPipelineMode {
  if (options.execute) {
    return "execute";
  }
  if (options.quoteOnly) {
    return "quote";
  }
  if (options.liveScan) {
    return "live-scan";
  }
  return "dry-run";
}

function persistentStorePaths(options: CliOptions) {
  return {
    statePath: options.statePath,
    jobLogPath: options.jobLogPath,
    auditLogPath: options.auditLogPath,
    sqlitePath: options.sqlitePath,
  };
}

function buildScanner(
  agentWallet: (AgentWalletBalanceGateway & Pick<AgentWalletStatusGateway, "walletAddress">) | undefined,
  tokenRegistry: TokenMetadata[],
): BalanceScanner {
  return agentWallet
    ? createLiveBalanceScanner({ agentWallet, tokenRegistry, env: process.env })
    : new StaticDemoScanner();
}

function nowUnixSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

main().catch((error: unknown) => {
  console.error(JSON.stringify(formatCliError(error), jsonReplacer, 2));
  process.exitCode = error instanceof SweepDustError ? 1 : 1;
});
