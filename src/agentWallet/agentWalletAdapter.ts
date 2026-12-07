import type {
  AgentWalletPendingRequest,
  AgentWalletQuote,
  HexAddress,
} from "../domain/types.js";
import { SweepDustError, type SweepDustErrorCode } from "../domain/errors.js";
import {
  isReviewedAgentWalletCliVersion,
  parseAgentWalletCliVersion,
  REVIEWED_AGENT_WALLET_CLI_VERSION,
} from "../config/agentWalletCliContract.js";
import {
  CommandCancelledError,
  CommandPreSpawnRejectedError,
  CommandQueueDeadlineExceededError,
  SpawnCommandRunner,
  type CommandResult,
  type CommandRunner,
} from "./commandRunner.js";
import type {
  AgentWalletExecuteBinding,
  AgentWalletExecuteOptions,
  AgentWalletExecutionCapabilities,
  AgentWalletHost,
  AgentWalletReadOnlyOptions,
  QuoteSwapInput,
} from "./gateway.js";
import { assertAgentWalletExecuteBinding } from "./executeBindingValidation.js";
import { parseAgentWalletAllQuotesResponse } from "./allQuotesResponse.js";
import { assertSafeAgentWalletId } from "./idValidation.js";
import { agentWalletQuoteStrategyArgument } from "./quoteStrategy.js";
import { normalizeSuccessfulReadOnlyCommandResult } from "./readOnlyCommandResult.js";
import { parseSwapStatusState } from "./swapStatusParser.js";

type PendingStatus = AgentWalletPendingRequest["status"];

const pendingStatuses = new Set<PendingStatus>([
  "PENDING",
  "AWAITING_MFA",
  "BROADCASTED",
  "APPROVED",
  "CONFIRMED",
  "REJECTED",
  "FAILED",
  "EXPIRED",
  "COMPLETED",
]);
const pollingIdOptionalStatuses = new Set<PendingStatus>([
  "COMPLETED",
  "CONFIRMED",
  "REJECTED",
  "FAILED",
  "EXPIRED",
]);

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const readOnlyTransientMaxAttempts = 3;
const readOnlyStructuredSuccessIdleMs = 500;
const authStatusTimeoutMs = 10_000;
const walletJobTimeoutSeconds = 600;
const walletJobCommandTimeoutMs = (walletJobTimeoutSeconds * 1_000) + 15_000;
const byokUnlockFailureCodes = new Set(["MNEMONIC_LOCKED", "WRONG_PASSWORD"]);

const redactedValueFlags = new Set([
  "--quote-id",
  "--polling-id",
  "--password",
  "--mnemonic",
  "--address",
  "--asset-ids",
  "--to",
]);

export class AgentWalletAdapter implements AgentWalletHost {
  private controlledExecutionCapabilityProbe: Promise<AgentWalletExecutionCapabilities> | undefined;

  constructor(
    private readonly runner: CommandRunner = new SpawnCommandRunner(),
    private readonly options: {
      readOnlyRetryDelayMs?: number;
      sleep?: (ms: number) => Promise<void>;
      allowControlledExecution?: boolean;
      env?: NodeJS.ProcessEnv;
    } = {},
  ) {}

  async assertExecutionCapability(): Promise<void> {
    await this.assertControlledExecutionCapability();
  }

  async executionCapabilities(): Promise<AgentWalletExecutionCapabilities> {
    return this.assertControlledExecutionCapability();
  }

  async authStatus(options: AgentWalletReadOnlyOptions = {}): Promise<string> {
    const result = await this.runMmReadOnly(["auth", "status", "--toon"], options, authStatusTimeoutMs);
    return result.stdout;
  }

  async initShow(options: AgentWalletReadOnlyOptions = {}): Promise<string> {
    const result = await this.runMmReadOnly(["init", "show", "--toon"], options);
    return result.stdout;
  }

  async walletAddress(options: AgentWalletReadOnlyOptions = {}): Promise<HexAddress> {
    const result = await this.runMmReadOnly(
      ["wallet", "address", "--chain-namespace", "evm", "--toon"],
      options,
    );
    const address = uniqueToonField(result.stdout, "address");
    if (!address || !evmAddressPattern.test(address)) {
      throw parseError("MetaMask Agent Wallet address output did not include a valid EVM address", result.stdout);
    }
    return address as HexAddress;
  }

  async walletBalance(
    chainIds: number[],
    currency = "usd",
    options: AgentWalletReadOnlyOptions = {},
  ): Promise<string> {
    const normalizedCurrency = currency.trim().toLowerCase();
    if (!/^[a-z]{2,10}$/u.test(normalizedCurrency)) {
      throw new SweepDustError("Invalid MetaMask Agent Wallet balance currency", "INVARIANT_FAILED", {
        field: "currency",
      });
    }
    for (const chainId of chainIds) {
      if (!Number.isSafeInteger(chainId) || chainId <= 0) {
        throw new SweepDustError("Invalid MetaMask Agent Wallet chain id", "INVARIANT_FAILED", {
          field: "chainIds",
        });
      }
    }
    const args = ["wallet", "balance", "--currency", normalizedCurrency];
    if (chainIds.length > 0) {
      args.push("--chain-ids", chainIds.join(","));
    }
    args.push("--toon");

    const result = await this.runMmReadOnly(args, options);
    return result.stdout;
  }

  async tokenAssets(assetIds: string[], options: AgentWalletReadOnlyOptions = {}): Promise<string> {
    if (assetIds.length === 0) {
      throw new SweepDustError("MetaMask Agent Wallet token assets require at least one asset id", "INVARIANT_FAILED", {
        field: "assetIds",
      });
    }
    for (const assetId of assetIds) {
      assertSafeCaip19AssetId(assetId);
    }
    const result = await this.runMmReadOnly(
      ["token", "assets", "--asset-ids", assetIds.join(","), "--toon"],
      options,
    );
    return result.stdout;
  }

  async chainsList(): Promise<string> {
    const result = await this.runMmReadOnly(["chains", "list", "--toon"]);
    return result.stdout;
  }

  async walletList(): Promise<string> {
    const result = await this.runMmReadOnly(["wallet", "list", "--chain-namespace", "evm", "--toon"]);
    return result.stdout;
  }

  async selectWalletByAddress(address: HexAddress): Promise<void> {
    if (!evmAddressPattern.test(address)) {
      throw new SweepDustError("Invalid Agent Wallet address selection", "INVARIANT_FAILED", {
        field: "address",
      });
    }
    await this.runMm(["wallet", "select", address, "--chain-namespace", "evm", "--toon"]);
  }

  async quoteSwap(input: QuoteSwapInput, options: AgentWalletReadOnlyOptions = {}): Promise<AgentWalletQuote> {
    const quoteStrategy = agentWalletQuoteStrategyArgument(input.quoteStrategy);
    const capabilities = await this.executionCapabilities();
    if (quoteStrategy) {
      if (!capabilities.quoteStrategy) {
        throw new SweepDustError(
          "MetaMask Agent Wallet CLI does not expose the reviewed quote strategy capability",
          "AGENT_WALLET_NOT_READY",
          { adapter: "cli", capability: "quote-strategy" },
        );
      }
    }
    if (!capabilities.allQuotes) {
      throw new SweepDustError(
        "MetaMask Agent Wallet CLI does not expose the reviewed all-quotes capability",
        "AGENT_WALLET_NOT_READY",
        { adapter: "cli", capability: "all-quotes" },
      );
    }
    const args = [
      "swap",
      "quote",
      "--from",
      quoteTokenArgument(input.fromSymbol, input.fromAssetId, input.fromChainId, "fromAssetId"),
      "--to",
      quoteTokenArgument(input.toSymbol, input.toAssetId, input.toChainId, "toAssetId"),
      "--amount",
      input.amount,
      "--from-chain-id",
      String(input.fromChainId),
    ];
    if (input.toChainId !== input.fromChainId) {
      args.push("--to-chain-id", String(input.toChainId));
    }
    args.push("--slippage", input.slippagePercent);
    if (quoteStrategy) {
      args.push("--strategy", quoteStrategy);
    }
    args.push("--all-quotes", "--json");
    const result = await this.runMmReadOnly(args, options);
    const parsed = parseAgentWalletAllQuotesResponse(result.stdout, input);

    const quote: AgentWalletQuote = {
      quoteId: parsed.quoteId,
      fromSymbol: input.fromSymbol,
      toSymbol: input.toSymbol,
      ...(input.fromAssetId ? { fromAssetId: input.fromAssetId } : {}),
      ...(input.toAssetId ? { toAssetId: input.toAssetId } : {}),
      fromChainId: input.fromChainId,
      toChainId: input.toChainId,
      amount: input.amount,
      slippagePercent: input.slippagePercent,
      destAssetAmountRaw: parsed.destAssetAmountRaw,
      minDestAssetAmountRaw: parsed.minDestAssetAmountRaw,
      ...(parsed.buyDecimals === undefined ? {} : { buyDecimals: parsed.buyDecimals }),
      ...(parsed.sourceUsdValue ? { sourceUsdValue: parsed.sourceUsdValue } : {}),
      estimatedFeesUsd: parsed.estimatedFeesUsd,
      ...(parsed.providerExpiresAtUnixSeconds === undefined
        ? {}
        : { providerExpiresAtUnixSeconds: parsed.providerExpiresAtUnixSeconds }),
      ...(input.quoteStrategy ? { quoteStrategy: [...input.quoteStrategy] } : {}),
      selection: parsed.selection,
      gasEconomics: parsed.gasEconomics,
      raw: parsed.selectedRaw,
    };
    return quote;
  }

  async executeQuote(
    quoteId: string,
    binding?: AgentWalletExecuteBinding,
    options?: AgentWalletExecuteOptions,
  ): Promise<AgentWalletPendingRequest> {
    assertSafeAgentWalletId(quoteId, "quoteId");
    if (!this.options.allowControlledExecution) {
      throw new SweepDustError(
        "MetaMask Agent Wallet CLI execution cannot enforce the reviewed execute binding unless controlled execution is explicitly enabled.",
        "AGENT_WALLET_NOT_READY",
        { adapter: "cli", executionSupported: false },
      );
    }
    if (!binding) {
      throw new SweepDustError("CLI Agent Wallet execute binding is required", "AGENT_WALLET_PARSE_FAILED", {
        adapter: "cli",
        field: "executeBinding",
      });
    }
    assertAgentWalletExecuteBinding(binding, "cli");
    await this.assertControlledExecutionCapability();
    const args = [
      "swap",
      "execute",
      "--quote-id",
      quoteId,
      "--wallet-timeout",
      walletJobTimeoutSeconds.toString(),
      "--toon",
    ];
    const diagnosticSecretValues = this.diagnosticSecretValues();
    let result: CommandResult;
    try {
      result = await this.runner.run("mm", args, {
        timeoutMs: walletJobCommandTimeoutMs,
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.queueDeadlineUnixMilliseconds !== undefined
          ? { queueDeadlineUnixMilliseconds: options.queueDeadlineUnixMilliseconds }
          : {}),
        ...(options?.assertCanExecute ? { beforeSpawn: options.assertCanExecute } : {}),
      });
    } catch (error) {
      if (
        error instanceof CommandCancelledError
        || error instanceof CommandPreSpawnRejectedError
        || error instanceof CommandQueueDeadlineExceededError
      ) {
        throw error;
      }
      const failure = {
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        exitCode: 1,
      };
      throw executeByokUnlockFailureError(failure)
        ?? commandError("MetaMask Agent Wallet command failed", args, failure, diagnosticSecretValues);
    }
    result = normalizeSuccessfulReadOnlyCommandResult(result);
    if (result.exitCode !== 0) {
      const unlockFailure = executeByokUnlockFailureError(result);
      if (unlockFailure) {
        throw unlockFailure;
      }
      if (shouldCheckTerminalStatusAfterExecuteFailure(result)) {
        const terminal = await this.terminalSwapStatus(quoteId);
        if (terminal) {
          return terminal;
        }
      }
      throw commandError("MetaMask Agent Wallet command failed", args, result, diagnosticSecretValues);
    }
    const safeExecuteStdout = redactExactDiagnosticSecrets(result.stdout, diagnosticSecretValues);
    const pending = tryParseExecuteQuoteOutput(safeExecuteStdout);
    if (pending) {
      if (!pending.pollingId && pending.status === "BROADCASTED") {
        const terminal = await this.terminalSwapStatus(quoteId);
        if (terminal) {
          return terminal;
        }
      }
      return pending;
    }
    const terminal = await this.terminalSwapStatus(quoteId);
    return terminal ?? parseExecuteQuoteOutput(safeExecuteStdout);
  }

  async watchRequest(pollingId: string): Promise<AgentWalletPendingRequest> {
    assertSafeAgentWalletId(pollingId, "pollingId");
    const result = await this.runMm([
      "wallet",
      "requests",
      "watch",
      pollingId,
      "--wallet-timeout",
      walletJobTimeoutSeconds.toString(),
      "--toon",
    ], walletJobCommandTimeoutMs);
    const returnedPollingId = uniqueToonField(result.stdout, "pollingId") ?? pollingId;
    if (returnedPollingId !== pollingId) {
      throw parseError("MetaMask Agent Wallet watch output returned a different pollingId", result.stdout);
    }

    return {
      pollingId,
      status: parseRequiredPendingStatus(uniqueToonField(result.stdout, "status"), result.stdout),
      intent: uniqueToonField(result.stdout, "intent") ?? "Watch Agent Wallet request",
    };
  }

  async swapStatus(quoteId: string): Promise<string> {
    assertSafeAgentWalletId(quoteId, "quoteId");
    const result = await this.runMm(["swap", "status", "--quote-id", quoteId, "--toon"]);
    return result.stdout;
  }

  private async terminalSwapStatus(quoteId: string): Promise<AgentWalletPendingRequest | undefined> {
    let result: CommandResult;
    try {
      result = await this.runner.run("mm", ["swap", "status", "--quote-id", quoteId, "--toon"]);
    } catch {
      return undefined;
    }
    result = normalizeSuccessfulReadOnlyCommandResult(result);
    if (result.exitCode !== 0) {
      return undefined;
    }
    return tryParseTerminalSwapStatus(
      redactExactDiagnosticSecrets(result.stdout, this.diagnosticSecretValues()),
    );
  }

  private async assertControlledExecutionCapability(): Promise<AgentWalletExecutionCapabilities> {
    const probe = this.controlledExecutionCapabilityProbe ?? this.probeControlledExecutionCapability();
    this.controlledExecutionCapabilityProbe = probe;
    try {
      return await probe;
    } catch (error) {
      if (this.controlledExecutionCapabilityProbe === probe) {
        this.controlledExecutionCapabilityProbe = undefined;
      }
      throw error;
    }
  }

  private async probeControlledExecutionCapability(): Promise<AgentWalletExecutionCapabilities> {
    const version = await this.runMmReadOnly(["--version"]);
    const cliVersion = parseAgentWalletCliVersion(version.stdout);
    if (!isReviewedAgentWalletCliVersion(cliVersion)) {
      throw new SweepDustError(
        "MetaMask Agent Wallet CLI version is not approved for controlled execution",
        "AGENT_WALLET_NOT_READY",
        {
          adapter: "cli",
          capability: "controlled-execute",
          expectedVersion: REVIEWED_AGENT_WALLET_CLI_VERSION,
        },
      );
    }

    const executeHelp = await this.runMmReadOnly(["swap", "execute", "--help"]);
    if (!hasCommandCapability(
      executeHelp.stdout,
      "swap execute",
      "--quote-id",
      ["--quote-id", "--wallet-timeout", "--toon"],
    )) {
      throw new SweepDustError(
        "MetaMask Agent Wallet CLI execute command contract is incompatible with controlled execution",
        "AGENT_WALLET_NOT_READY",
        { adapter: "cli", capability: "quote-id-execute" },
      );
    }

    const watchHelp = await this.runMmReadOnly(["wallet", "requests", "watch", "--help"]);
    if (!hasCommandCapability(
      watchHelp.stdout,
      "wallet requests watch",
      "<polling-id>",
      ["--wallet-timeout", "--toon"],
    )) {
      throw new SweepDustError(
        "MetaMask Agent Wallet CLI request watch contract is incompatible with controlled execution",
        "AGENT_WALLET_NOT_READY",
        { adapter: "cli", capability: "polling-id-watch" },
      );
    }

    const statusHelp = await this.runMmReadOnly(["swap", "status", "--help"]);
    if (!hasCommandCapability(statusHelp.stdout, "swap status", "--quote-id", ["--quote-id", "--toon"])) {
      throw new SweepDustError(
        "MetaMask Agent Wallet CLI swap status contract is incompatible with controlled execution",
        "AGENT_WALLET_NOT_READY",
        { adapter: "cli", capability: "quote-id-status" },
      );
    }

    const quoteHelp = await this.runMmReadOnly(["swap", "quote", "--help"]);
    const quoteChainIds = hasCommandCapability(
      quoteHelp.stdout,
      "swap quote",
      "--from-chain-id",
      ["--from", "--to", "--amount", "--from-chain-id", "--to-chain-id", "--slippage", "--toon"],
    );
    if (!quoteChainIds) {
      throw new SweepDustError(
        "MetaMask Agent Wallet CLI quote chain command contract is incompatible with controlled execution",
        "AGENT_WALLET_NOT_READY",
        { adapter: "cli", capability: "quote-chain-ids" },
      );
    }
    const quoteStrategy = hasCommandCapability(
      quoteHelp.stdout,
      "swap quote",
      "--strategy",
      ["--strategy", "--toon"],
    );
    if (!quoteStrategy) {
      throw new SweepDustError(
        "MetaMask Agent Wallet CLI quote strategy command contract is incompatible with controlled execution",
        "AGENT_WALLET_NOT_READY",
        { adapter: "cli", capability: "quote-strategy" },
      );
    }
    const allQuotes = hasCommandCapability(
      quoteHelp.stdout,
      "swap quote",
      "--all-quotes",
      ["--all-quotes", "--toon"],
    );
    if (!allQuotes) {
      throw new SweepDustError(
        "MetaMask Agent Wallet CLI all-quotes command contract is incompatible with controlled execution",
        "AGENT_WALLET_NOT_READY",
        { adapter: "cli", capability: "all-quotes" },
      );
    }
    const smarterSwapRouting = hasCommandCapability(
      quoteHelp.stdout,
      "swap quote",
      "--smart",
      ["--smart", "--toon"],
    ) || hasCommandCapability(
      quoteHelp.stdout,
      "swap quote",
      "--smarter",
      ["--smarter", "--toon"],
    );
    const gaslessSwap = hasCommandCapability(
      quoteHelp.stdout,
      "swap quote",
      "--gasless",
      ["--gasless", "--toon"],
    );
    const atomicMultiTokenBatch = hasCommandCapability(
      quoteHelp.stdout,
      "swap quote",
      "--batch",
      ["--batch", "--toon"],
    );
    const transferHelp = await this.runMmReadOnly(["transfer", "--help"]);
    const transferGasToken = hasCommandCapability(
      transferHelp.stdout,
      "transfer",
      "--token",
      ["--to", "--amount", "--chain-id", "--token", "--wallet-timeout", "--toon"],
    );
    if (!transferGasToken) {
      throw new SweepDustError(
        "MetaMask Agent Wallet CLI token transfer command contract is incompatible with controlled execution",
        "AGENT_WALLET_NOT_READY",
        { adapter: "cli", capability: "transfer-gas-token" },
      );
    }
    const cliMajor = Number(cliVersion.split(".")[0]);
    return {
      cliVersion,
      cliMajor,
      quoteIdExecute: true,
      pollingIdWatch: true,
      quoteIdStatus: true,
      quoteStrategy,
      allQuotes,
      transferGasToken,
      smarterSwapRouting,
      gaslessSwap,
      atomicMultiTokenBatch,
      integratorServiceFee: false,
      approvalManagedByProvider: cliVersion === REVIEWED_AGENT_WALLET_CLI_VERSION,
      allowanceCleanupSupported: cliVersion === REVIEWED_AGENT_WALLET_CLI_VERSION,
    };
  }

  private async runMm(args: string[], timeoutMs?: number): Promise<CommandResult> {
    const diagnosticSecretValues = this.diagnosticSecretValues();
    try {
      const rawResult = await this.runner.run(
        "mm",
        args,
        timeoutMs === undefined ? undefined : { timeoutMs },
      );
      const result = normalizeSuccessfulReadOnlyCommandResult(rawResult);
      if (result.exitCode !== 0) {
        throw commandError("MetaMask Agent Wallet command failed", args, result, diagnosticSecretValues);
      }
      return result;
    } catch (error) {
      if (error instanceof SweepDustError) {
        throw error;
      }
      throw commandError("MetaMask Agent Wallet command failed", args, {
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        exitCode: 1,
      }, diagnosticSecretValues);
    }
  }

  private async runMmReadOnly(
    args: string[],
    options: AgentWalletReadOnlyOptions = {},
    timeoutMs?: number,
  ): Promise<CommandResult> {
    assertReadOnlyCommandNotCancelled(options.signal);
    const diagnosticSecretValues = this.diagnosticSecretValues();
    let lastFailure: CommandResult | undefined;
    for (let attempt = 1; attempt <= readOnlyTransientMaxAttempts; attempt += 1) {
      let result: CommandResult;
      try {
        result = await this.runner.run(
          "mm",
          args,
          {
            ...(options.signal ? { signal: options.signal } : {}),
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
            completeOnStructuredSuccessIdleMs: readOnlyStructuredSuccessIdleMs,
          },
        );
      } catch (error) {
        if (options.signal?.aborted || error instanceof CommandCancelledError) {
          throw previewCancelledError();
        }
        throw commandError("MetaMask Agent Wallet command failed", args, {
          stdout: "",
          stderr: error instanceof Error ? error.message : String(error),
          exitCode: 1,
        }, diagnosticSecretValues);
      }
      assertReadOnlyCommandNotCancelled(options.signal);
      result = normalizeSuccessfulReadOnlyCommandResult(result);
      if (result.exitCode === 0) {
        return result;
      }
      if (!isTransientAgentWalletFetchFailure(result)) {
        throw commandError("MetaMask Agent Wallet command failed", args, result, diagnosticSecretValues);
      }
      lastFailure = result;
      if (attempt < readOnlyTransientMaxAttempts) {
        await this.sleepBeforeReadOnlyRetry(attempt, options.signal);
      }
    }

    throw commandError("MetaMask Agent Wallet command failed", args, lastFailure ?? {
      stdout: "",
      stderr: "read-only command retry attempts exhausted",
      exitCode: 1,
    }, diagnosticSecretValues);
  }

  private diagnosticSecretValues(): string[] {
    // The command runner owns MM_PASSWORD access and exact-value redaction.
    // Reading it here would cross the execution boundary before the queued
    // pre-spawn checks and independently verified authority have completed.
    return [];
  }

  private async sleepBeforeReadOnlyRetry(attempt: number, signal: AbortSignal | undefined): Promise<void> {
    const delayMs = Math.max(0, this.options.readOnlyRetryDelayMs ?? 0) * attempt;
    if (delayMs <= 0) {
      assertReadOnlyCommandNotCancelled(signal);
      return;
    }
    await abortableReadOnlyDelay((this.options.sleep ?? defaultSleep)(delayMs), signal);
  }
}

function quoteTokenArgument(
  symbol: string,
  assetId: string | undefined,
  expectedChainId: number,
  field: "fromAssetId" | "toAssetId",
): string {
  if (!assetId) {
    return symbol;
  }
  const erc20 = /^eip155:(\d+)\/erc20:(0x[0-9a-fA-F]{40})$/u.exec(assetId.trim());
  if (erc20) {
    const chainId = Number(erc20[1]);
    if (chainId === expectedChainId) {
      return erc20[2]!.toLowerCase();
    }
    throw new SweepDustError("MetaMask Agent Wallet quote asset identity is for a different chain", "INVARIANT_FAILED", {
      field,
    });
  }
  const native = /^eip155:(\d+)\/slip44:\d+$/u.exec(assetId.trim());
  if (native) {
    const chainId = Number(native[1]);
    if (chainId === expectedChainId) {
      return symbol;
    }
    throw new SweepDustError("MetaMask Agent Wallet quote asset identity is for a different chain", "INVARIANT_FAILED", {
      field,
    });
  }
  throw new SweepDustError("MetaMask Agent Wallet quote asset identity is invalid", "INVARIANT_FAILED", {
    field,
  });
}

async function abortableReadOnlyDelay(delay: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) {
    await delay;
    return;
  }
  assertReadOnlyCommandNotCancelled(signal);
  await new Promise<void>((resolve, reject) => {
    const cancel = () => reject(previewCancelledError());
    signal.addEventListener("abort", cancel, { once: true });
    delay.then(
      () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      },
      (error: unknown) => {
        signal.removeEventListener("abort", cancel);
        reject(error);
      },
    );
    if (signal.aborted) {
      cancel();
    }
  });
}

function assertReadOnlyCommandNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw previewCancelledError();
  }
}

function previewCancelledError(): SweepDustError {
  return new SweepDustError("Preview was cancelled", "INVARIANT_FAILED", { stage: "preview_cancelled" });
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientAgentWalletFetchFailure(result: CommandResult): boolean {
  const output = `${result.stdout}\n${result.stderr}`.toLowerCase();
  return (
    output.includes("fetch failed") ||
    (output.includes("auth_error") && output.includes("fetch failed")) ||
    output.includes("http 429") ||
    output.includes("rate limit") ||
    output.includes("rate_limit") ||
    output.includes("too many requests")
  );
}

function parseRequiredPendingStatus(status: string | undefined, stdout: string): PendingStatus {
  const normalizedStatus = normalizePendingStatus(status);
  if (normalizedStatus && pendingStatuses.has(normalizedStatus as PendingStatus)) {
    return normalizedStatus as PendingStatus;
  }
  throw parseError("MetaMask Agent Wallet request output did not include a valid status", stdout);
}

function normalizePendingStatus(status: string | undefined): string | undefined {
  const normalized = status?.trim().toUpperCase();
  if (normalized === "COMPLETE") {
    return "COMPLETED";
  }
  if (normalized === "SUBMITTED") {
    return "BROADCASTED";
  }
  return normalized;
}

export function parseTransferOutput(stdout: string): AgentWalletPendingRequest {
  const pollingId = uniqueToonField(stdout, "pollingId");
  if (pollingId) {
    assertSafeAgentWalletId(pollingId, "pollingId");
  }
  const rawStatus = uniqueToonField(stdout, "status");
  const normalizedStatus = normalizePendingStatus(rawStatus);
  if (normalizedStatus) {
    if (!pendingStatuses.has(normalizedStatus as PendingStatus)) {
      throw parseError("MetaMask Agent Wallet transfer output did not include a valid status", stdout);
    }
    const status = normalizedStatus as PendingStatus;
    if (!pollingId && status !== "BROADCASTED" && !pollingIdOptionalStatuses.has(status)) {
      throw parseError("MetaMask Agent Wallet transfer output did not include pollingId", stdout);
    }
    return {
      ...(pollingId ? { pollingId } : {}),
      status,
      intent: uniqueToonField(stdout, "intent") ?? "Transfer token",
    };
  }
  const txHash = uniqueToonField(stdout, "txHash")
    ?? uniqueToonField(stdout, "transactionHash")
    ?? uniqueToonField(stdout, "hash");
  if (txHash && /^0x[0-9a-fA-F]{64}$/u.test(txHash)) {
    return {
      ...(pollingId ? { pollingId } : {}),
      status: "CONFIRMED",
      intent: uniqueToonField(stdout, "intent") ?? "Transfer token",
    };
  }
  throw parseError("MetaMask Agent Wallet transfer output did not include status or txHash", stdout);
}

function parseExecuteQuoteOutput(stdout: string): AgentWalletPendingRequest {
  const pollingId = uniqueToonField(stdout, "pollingId");
  const status = parseExecuteQuoteStatus(stdout);
  if (!pollingId && status !== "BROADCASTED" && !pollingIdOptionalStatuses.has(status)) {
    throw parseError("MetaMask Agent Wallet execute output did not include pollingId", stdout);
  }
  if (pollingId) {
    assertSafeAgentWalletId(pollingId, "pollingId");
  }

  return {
    ...(pollingId ? { pollingId } : {}),
    status,
    intent: uniqueToonField(stdout, "intent") ?? "Execute swap quote",
  };
}

function parseExecuteQuoteStatus(stdout: string): PendingStatus {
  try {
    return parseRequiredPendingStatus(uniqueToonField(stdout, "status"), stdout);
  } catch (error) {
    if (error instanceof SweepDustError && error.message.includes("duplicate status fields")) {
      return parseSwapStatusState(stdout);
    }
    throw error;
  }
}

function tryParseExecuteQuoteOutput(stdout: string): AgentWalletPendingRequest | undefined {
  try {
    return parseExecuteQuoteOutput(stdout);
  } catch {
    return undefined;
  }
}

function tryParseTerminalSwapStatus(stdout: string): AgentWalletPendingRequest | undefined {
  try {
    const status = parseTerminalSwapStatus(parseSwapStatusState(stdout), stdout);
    return {
      status,
      intent: uniqueToonField(stdout, "intent") ?? "Execute swap quote",
    };
  } catch {
    return undefined;
  }
}

function shouldCheckTerminalStatusAfterExecuteFailure(result: CommandResult): boolean {
  const output = `${result.stdout}\n${result.stderr}`.toLowerCase();
  return (
    output.includes("post-submit") ||
    output.includes("post submit") ||
    output.includes("status lookup") ||
    output.includes("submitted")
  );
}

function executeByokUnlockFailureError(result: CommandResult): SweepDustError | undefined {
  if (![result.stdout, result.stderr].some(containsByokUnlockFailureCode)) {
    return undefined;
  }
  return new SweepDustError(
    "MetaMask Agent Wallet could not unlock the local BYOK wallet",
    "AGENT_WALLET_NOT_READY",
    {
      adapter: "cli",
      blocker: "byok_wallet_unlock_failed",
    },
  );
}

function containsByokUnlockFailureCode(output: string): boolean {
  const trimmed = output.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (isPlainRecord(parsed)) {
      const error = isPlainRecord(parsed["error"]) ? parsed["error"] : undefined;
      if (isByokUnlockFailureCode(parsed["code"]) || isByokUnlockFailureCode(error?.["code"])) {
        return true;
      }
    }
  } catch {
    // CLI errors may use TOON/text output rather than JSON.
  }
  return output.split(/\r?\n/u).some((line) => {
    const match = /^\s*(?:"code"|'code'|code)\s*:\s*(?:"([A-Z][A-Z0-9_]*)"|'([A-Z][A-Z0-9_]*)'|([A-Z][A-Z0-9_]*))\s*,?\s*$/u.exec(line);
    return isByokUnlockFailureCode(match?.[1] ?? match?.[2] ?? match?.[3]);
  });
}

function isByokUnlockFailureCode(value: unknown): boolean {
  return typeof value === "string" && byokUnlockFailureCodes.has(value);
}

function parseTerminalSwapStatus(status: string | undefined, stdout: string): PendingStatus {
  const normalizedStatus = status?.trim().toUpperCase();
  const mappedStatus = normalizedStatus === "COMPLETE" ? "COMPLETED" : normalizedStatus;
  if (
    mappedStatus === "COMPLETED" ||
    mappedStatus === "CONFIRMED" ||
    mappedStatus === "REJECTED" ||
    mappedStatus === "FAILED" ||
    mappedStatus === "EXPIRED"
  ) {
    return mappedStatus;
  }
  throw parseError("MetaMask Agent Wallet swap status output did not include a terminal status", stdout);
}

function uniqueToonField(stdout: string, field: string): string | undefined {
  const values: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const separatorIndex = line.indexOf(":");
    if (separatorIndex === -1) {
      continue;
    }
    const key = line.slice(0, separatorIndex).trim();
    if (key === field) {
      values.push(line.slice(separatorIndex + 1).trim());
    }
  }
  if (values.length > 1) {
    throw parseError(`MetaMask Agent Wallet output included duplicate ${field} fields`, stdout);
  }
  return values[0];
}

function assertSafeCaip19AssetId(assetId: string): void {
  if (/^eip155:\d+\/(?:erc20:0x[0-9a-fA-F]{40}|slip44:\d+)$/.test(assetId)) {
    return;
  }
  throw new SweepDustError("Invalid MetaMask Agent Wallet asset id", "INVARIANT_FAILED", {
    field: "assetIds",
  });
}
function commandError(
  message: string,
  args: string[],
  result: CommandResult,
  diagnosticSecretValues: readonly string[] = [],
): SweepDustError {
  const stdout = sanitizeAgentWalletDiagnosticText(
    redactExactDiagnosticSecrets(result.stdout, diagnosticSecretValues),
  );
  const stderr = sanitizeAgentWalletDiagnosticText(
    redactExactDiagnosticSecrets(result.stderr, diagnosticSecretValues),
  );
  if (isAgentWalletUnavailableDiagnostic(stdout, stderr)) {
    return new SweepDustError("MetaMask Agent Wallet is unavailable", code("AGENT_WALLET_UNAVAILABLE"), {
      command: "mm",
      args: redactArgs(args),
      exitCode: result.exitCode,
      stdout,
      stderr,
    });
  }

  return new SweepDustError(message, code("AGENT_WALLET_COMMAND_FAILED"), {
    command: "mm",
    args: redactArgs(args),
    exitCode: result.exitCode,
    stdout,
    stderr,
  });
}

function redactExactDiagnosticSecrets(value: string, secrets: readonly string[]): string {
  return secrets.reduce(
    (redacted, secret) => secret.length > 0 ? redacted.split(secret).join("[REDACTED]") : redacted,
    value,
  );
}

export function hasCommandCapability(
  stdout: string,
  commandId: string,
  requiredUsageFlag: string,
  requiredFlags: string[],
): boolean {
  try {
    const parsed = JSON.parse(stdout) as unknown;
    if (!isPlainRecord(parsed) || !isPlainRecord(parsed["data"]) || !isPlainRecord(parsed["data"]["command"])) {
      return false;
    }
    const command = parsed["data"]["command"];
    const usage = command["usage"];
    if (command["id"] !== commandId || typeof usage !== "string") {
      return false;
    }
    const flags = [command["flags"], parsed["data"]["globalFlags"]]
      .flatMap((value) => Array.isArray(value) ? value : [])
      .filter(isPlainRecord)
      .map((flag) => flag["long"]);
    return hasUsageToken(usage, requiredUsageFlag) && requiredFlags.every((flag) => flags.includes(flag));
  } catch {
    return false;
  }
}

export function hasTextCommandCapability(
  stdout: string,
  commandId: string,
  requiredUsageFlag: string,
  requiredFlags: string[],
): boolean {
  const lines = stdout.split(/\r?\n/u);
  const usageLine = lines.find((line) => /^\s*usage:/iu.test(line));
  if (!usageLine) {
    return false;
  }
  const usage = usageLine.replace(/^\s*usage:\s*/iu, "");
  return hasUsageToken(usage, commandId)
    && hasUsageToken(usage, requiredUsageFlag)
    && requiredFlags.every((flag) => hasUsageToken(stdout, flag));
}

function hasUsageToken(text: string, token: string): boolean {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?:^|[\\s[\\]])${escaped}(?=$|[\\s=[\\]])`, "u").test(text);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseError(message: string, stdout: string): SweepDustError {
  return new SweepDustError(message, code("AGENT_WALLET_PARSE_FAILED"), {
    stdout: sanitizeAgentWalletDiagnosticText(stdout),
  });
}

function code(value: SweepDustErrorCode): SweepDustErrorCode {
  return value;
}

function redactArgs(args: string[]): string[] {
  return args.map((arg, index) => {
    const equalsIndex = arg.indexOf("=");
    if (equalsIndex > 0) {
      const flag = arg.slice(0, equalsIndex).toLowerCase();
      if (redactedValueFlags.has(flag)) {
        return `${arg.slice(0, equalsIndex)}=[REDACTED]`;
      }
    }
    const previous = index > 0 ? args[index - 1]?.toLowerCase() : undefined;
    const positionalWalletAddress = index === 2 && args[0] === "wallet" && args[1] === "select";
    const positionalPollingId = index === 3
      && args[0] === "wallet"
      && args[1] === "requests"
      && args[2] === "watch";
    return (previous && redactedValueFlags.has(previous)) || positionalWalletAddress || positionalPollingId
      ? "[REDACTED]"
      : arg;
  });
}

function sanitizeAgentWalletDiagnosticText(value: string): string {
  return value
    .replace(/0x[0-9a-fA-F]{64,}/g, "<hex-data>")
    .replace(/0x[0-9a-fA-F]{40}/g, "<address>")
    .split(/\r?\n/)
    .map(sanitizeAgentWalletDiagnosticLine)
    .join("\n");
}

function isAgentWalletUnavailableDiagnostic(stdout: string, stderr: string): boolean {
  const output = `${stdout}\n${stderr}`.toLowerCase();
  return (
    output.includes("metamask agent wallet command is unavailable") ||
    output.includes("configure mm_cli_path") ||
    output.includes("install mm on path")
  );
}

function sanitizeAgentWalletDiagnosticLine(value: string): string {
  if (isCredentialDiagnosticLine(value)) {
    return "[redacted]";
  }
  return value
    .replace(
      /((?:["']?)(?:quoteId|pollingId|quote-id|polling-id|quote_id|polling_id)(?:["']?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,}]+)/gi,
      '$1"[REDACTED]"',
    )
    .replace(
      /((?:["']?)(?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|cli[_-]?token|session[_-]?token)(?:["']?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,}]+)/gi,
      '$1"[REDACTED]"',
    )
    .replace(/\b(quoteId\s*[:=]\s*)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/\b(pollingId\s*[:=]\s*)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/\b(quote-id\s*[:=]\s*)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/\b(polling-id\s*[:=]\s*)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/\b(quote_id\s*[:=]\s*)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/\b(polling_id\s*[:=]\s*)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/\b(authorization\s*[:=]\s*bearer\s+)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]")
    .replace(/\b(api[_-]?key\s*[:=]\s*)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/\b(access[_-]?token\s*[:=]\s*)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/\b(refresh[_-]?token\s*[:=]\s*)[^\s"']+/gi, "$1[REDACTED]");
}

function isCredentialDiagnosticLine(value: string): boolean {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (
    normalized.includes("privatekey") ||
    normalized.includes("mnemonic") ||
    normalized.includes("seedphrase") ||
    normalized.includes("recoveryphrase") ||
    normalized.includes("password") ||
    normalized.includes("hunter2")
  );
}
