import { spawn } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { readBoundedJsonFile } from "../storage/boundedFile.js";
import {
  isReviewedAgentWalletCliVersion,
  REVIEWED_AGENT_WALLET_CLI_VERSION,
} from "../config/agentWalletCliContract.js";
import {
  agentWalletExecutionAuthority,
  agentWalletExecutionAuthorityBlocker,
  type AgentWalletExecutionAuthorityProvider,
} from "./executionAuthority.js";
import { assertSafeAgentWalletId } from "./idValidation.js";
import { agentWalletExecutionBoundary } from "./readiness.js";
import { encryptedByokRuntimePassword } from "./runtimeUnlock.js";
import { acquireAgentWalletProfileExecutionLock } from "./profileExecutionLock.js";

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface CommandRunner {
  calls?: string[][];
  run(command: string, args: string[], options?: CommandRunOptions): Promise<CommandResult>;
}

export interface CommandRunOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Absolute wall-clock deadline for leaving the Agent Wallet command queue. */
  queueDeadlineUnixMilliseconds?: number;
  completeOnStructuredSuccessIdleMs?: number;
  /**
   * Revalidates caller-owned execution state after an Agent Wallet command
   * leaves the global queue and immediately before any credential access or
   * child-process spawn. A rejection proves that submission never started.
   */
  beforeSpawn?: () => void | Promise<void>;
}

export class CommandCancelledError extends Error {
  override readonly name = "AbortError";

  constructor(readonly spawnStarted?: boolean) {
    super("Command cancelled");
  }
}

export class CommandPreSpawnRejectedError extends Error {
  override readonly name = "CommandPreSpawnRejectedError";
  readonly spawnStarted = false;

  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : "Command rejected before spawn", {
      cause: reason,
    });
  }
}

export class CommandQueueDeadlineExceededError extends Error {
  override readonly name = "CommandQueueDeadlineExceededError";
  readonly spawnStarted = false;

  constructor(readonly queueDeadlineUnixMilliseconds: number) {
    super("MetaMask Agent Wallet command expired while waiting in the local queue");
  }
}

export interface SpawnCommandRunnerOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: NodeJS.ProcessEnv;
  /** Synthetic-test seam only. Production uses the non-env installed provider. */
  executionAuthorityProviderForTesting?: AgentWalletExecutionAuthorityProvider;
  nowMilliseconds?: () => number;
}

const genericChildEnvAllowlist = normalizedEnvKeySet([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  "COMMONPROGRAMFILES",
  "COMMONPROGRAMFILES(X86)",
  "USERNAME",
  "USERDOMAIN",
  "USERDNSDOMAIN",
  "OS",
  "PROCESSOR_ARCHITECTURE",
  "PROCESSOR_IDENTIFIER",
  "NUMBER_OF_PROCESSORS",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "SHELL",
  "USER",
  "HOME",
  "USERPROFILE",
]);
const agentWalletChildEnvAllowlist = new Set([...genericChildEnvAllowlist, "MM_HOME"]);
const terminationChildEnvAllowlist = normalizedEnvKeySet([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
]);
const defaultMaxOutputBytes = 1_048_576;
const defaultTimeoutMs = 30_000;
const maxCommandOutputBytes = 16 * 1024 * 1024;
const maxCommandTimeoutMs = 11 * 60_000;
const maxStructuredSuccessIdleMs = 5_000;
const forcedTerminationGraceMs = 1_000;
export const maxActiveAgentWalletCommands = 8;
let agentWalletCommandTail: Promise<void> = Promise.resolve();
let activeAgentWalletCommandCount = 0;
const agentWalletPreSpawnRunner = new AsyncLocalStorage<SpawnCommandRunner>();
const agentWalletProfileLockRunner = new AsyncLocalStorage<SpawnCommandRunner>();

interface CommandSpawnLifecycle {
  spawnStarted: boolean;
}

export class SpawnCommandRunner implements CommandRunner {
  constructor(private readonly options: SpawnCommandRunnerOptions = {}) {
    assertRunnerBound("timeoutMs", options.timeoutMs, maxCommandTimeoutMs);
    assertRunnerBound("maxOutputBytes", options.maxOutputBytes, maxCommandOutputBytes);
  }

  async run(command: string, args: string[], options: CommandRunOptions = {}): Promise<CommandResult> {
    assertCommandNotCancelled(options.signal, false);
    assertRunnerBound("timeoutMs", options.timeoutMs, maxCommandTimeoutMs);
    assertStructuredSuccessIdleBound(options.completeOnStructuredSuccessIdleMs);
    if (command === "mm") {
      assertNoInlineAgentWalletCredentials(args);
      assertAllowedAgentWalletRunnerCommand(args);
      if (agentWalletPreSpawnRunner.getStore() === this) {
        if (isAgentWalletSwapExecutionCommand(args)) {
          throw new Error("Nested Agent Wallet execution is not allowed during pre-spawn revalidation");
        }
        const { beforeSpawn: _beforeSpawn, ...nestedOptions } = options;
        return this.spawnCommand(command, args, nestedOptions);
      }
      const lifecycle: CommandSpawnLifecycle = { spawnStarted: false };
      return serializeAgentWalletCommand(
        () => this.spawnCommand(command, args, options, lifecycle),
        options.signal,
        lifecycle,
        options.queueDeadlineUnixMilliseconds,
        this.options.nowMilliseconds ?? Date.now,
      );
    }
    return this.spawnCommand(command, args, options);
  }

  private async spawnCommand(
    command: string,
    args: string[],
    options: CommandRunOptions,
    lifecycle?: CommandSpawnLifecycle,
  ): Promise<CommandResult> {
    const env = this.options.env ?? process.env;
    if (
      command === "mm"
      && agentWalletProfileLockRunner.getStore() !== this
    ) {
      let lock: ReturnType<typeof acquireAgentWalletProfileExecutionLock> | undefined;
      try {
        lock = acquireRunnerProfileLock(env);
      } catch (error) {
        throw new CommandPreSpawnRejectedError(error);
      }
      if (lock) {
        try {
          return await agentWalletProfileLockRunner.run(
            this,
            () => this.spawnCommandLocked(command, args, options, lifecycle),
          );
        } finally {
          lock.release();
        }
      }
    }
    return this.spawnCommandLocked(command, args, options, lifecycle);
  }

  private async spawnCommandLocked(
    command: string,
    args: string[],
    options: CommandRunOptions,
    lifecycle?: CommandSpawnLifecycle,
  ): Promise<CommandResult> {
    const signal = options.signal;
    try {
      assertCommandNotCancelled(signal, false);
      await agentWalletPreSpawnRunner.run(this, async () => options.beforeSpawn?.());
      assertCommandNotCancelled(signal, false);
    } catch (error) {
      if (error instanceof CommandPreSpawnRejectedError) {
        throw error;
      }
      throw new CommandPreSpawnRejectedError(error);
    }
    return new Promise((resolve, reject) => {
      const env = this.options.env ?? process.env;
      const terminationEnv = resolveTerminationEnv(env);
      const isSwapExecution = command === "mm" && isAgentWalletSwapExecutionCommand(args);
      let executionPassword: string | undefined;
      const trustedAgentWallet = command === "mm"
        ? resolveTrustedAgentWalletEntryPointDetails(env)
        : undefined;
      let invocation = command === "mm"
        ? commandInvocationForTrustedAgentWallet(args, trustedAgentWallet)
        : resolveCommandInvocation(command, args, env);
      if (!invocation) {
        resolve(unavailableAgentWalletCommandResult());
        return;
      }
      if (command === "mm") {
        const revalidatedAgentWallet = resolveTrustedAgentWalletEntryPointDetails(env);
        if (
          !trustedAgentWallet ||
          !revalidatedAgentWallet ||
          !sameTrustedAgentWalletEntryPoint(trustedAgentWallet, revalidatedAgentWallet)
        ) {
          resolve(unavailableAgentWalletCommandResult());
          return;
        }
        invocation = commandInvocationForTrustedAgentWallet(args, revalidatedAgentWallet)!;
        if (isSwapExecution) {
          if (
            !isAgentWalletControlledSwapExecutionCommand(args)
            || !agentWalletExecutionAuthority(
              {
                bundleRoot: revalidatedAgentWallet.packageRoot,
                entryPoint: revalidatedAgentWallet.entryPoint,
              },
              this.options.executionAuthorityProviderForTesting,
              env,
            ).verified
          ) {
            resolve(unverifiedAgentWalletExecutionResult());
            return;
          }
          if (agentWalletExecutionBoundary(env) === "existing-wallet-local-bounded") {
            executionPassword = encryptedByokRuntimePassword(env);
            if (executionPassword === undefined) {
              resolve(missingAgentWalletRuntimeUnlockResult());
              return;
            }
          }
        }
      }
      const childEnv = resolveCommandEnv(command, env, args);
      if (executionPassword !== undefined) {
        childEnv.MM_PASSWORD = executionPassword;
      }
      let child: ReturnType<typeof spawn>;
      try {
        if (lifecycle) {
          lifecycle.spawnStarted = true;
        }
        child = spawn(invocation.command, invocation.args, {
          env: childEnv,
          shell: false,
          windowsHide: true,
          detached: process.platform !== "win32",
        });
      } catch (error) {
        if (command === "mm" && isUnspawnableCommandError(error)) {
          resolve(unavailableAgentWalletCommandResult());
          return;
        }
        reject(redactCommandError(
          error instanceof Error ? error : new Error(String(error)),
          executionPassword,
        ));
        return;
      }
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let settled = false;
      let timedOut = false;
      let cancelled = false;
      let outputExceeded = false;
      let structuredSuccessCompletion = false;
      let outputBytes = 0;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let forcedTerminationTimeout: ReturnType<typeof setTimeout> | undefined;
      let structuredSuccessIdleTimeout: ReturnType<typeof setTimeout> | undefined;
      let structuredSuccessForceTimeout: ReturnType<typeof setTimeout> | undefined;
      const maxOutputBytes = this.options.maxOutputBytes ?? defaultMaxOutputBytes;
      const timeoutMs = options.timeoutMs ?? this.options.timeoutMs ?? defaultTimeoutMs;

      const clearRunnerTimeout = () => {
        if (timeout) {
          clearTimeout(timeout);
          timeout = undefined;
        }
        if (forcedTerminationTimeout) {
          clearTimeout(forcedTerminationTimeout);
          forcedTerminationTimeout = undefined;
        }
        if (structuredSuccessIdleTimeout) {
          clearTimeout(structuredSuccessIdleTimeout);
          structuredSuccessIdleTimeout = undefined;
        }
        if (structuredSuccessForceTimeout) {
          clearTimeout(structuredSuccessForceTimeout);
          structuredSuccessForceTimeout = undefined;
        }
        signal?.removeEventListener("abort", cancelCommand);
      };

      const finish = (result: CommandResult) => {
        if (settled) {
          return;
        }
        settled = true;
        clearRunnerTimeout();
        const stderrText = outputExceeded
          ? `${result.stderr}${result.stderr ? "\n" : ""}Command output exceeded ${maxOutputBytes} bytes`
          : result.stderr;
        resolve(redactCommandResult({
          ...result,
          stderr: stderrText,
          exitCode: timedOut || outputExceeded ? 1 : result.exitCode,
        }, executionPassword));
      };

      const fail = (error: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearRunnerTimeout();
        reject(redactCommandError(error, executionPassword));
      };

      const bufferedResult = (reason: string): CommandResult => {
        const stderrText = Buffer.concat(stderr).toString("utf8");
        const suffix = outputExceeded ? "" : reason;
        return {
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: `${stderrText}${stderrText && suffix ? "\n" : ""}${suffix}`,
          exitCode: 1,
        };
      };

      const terminateWithFallback = (reason: string) => {
        terminateProcessTree(child, false, terminationEnv);
        if (forcedTerminationTimeout) {
          return;
        }
        forcedTerminationTimeout = setTimeout(() => {
          terminateProcessTree(child, true, terminationEnv);
          if (cancelled) {
            fail(new CommandCancelledError(true));
          } else {
            finish(bufferedResult(reason));
          }
        }, forcedTerminationGraceMs);
      };

      const cancelCommand = () => {
        if (settled || cancelled) {
          return;
        }
        cancelled = true;
        terminateWithFallback("Command cancelled");
      };

      const scheduleStructuredSuccessCompletion = () => {
        const idleMs = options.completeOnStructuredSuccessIdleMs;
        if (
          idleMs === undefined
          || settled
          || timedOut
          || cancelled
          || outputExceeded
          || !hasStructuredSuccess(Buffer.concat(stdout).toString("utf8"))
        ) {
          return;
        }
        if (structuredSuccessIdleTimeout) {
          clearTimeout(structuredSuccessIdleTimeout);
        }
        structuredSuccessIdleTimeout = setTimeout(() => {
          structuredSuccessIdleTimeout = undefined;
          if (settled || timedOut || cancelled || outputExceeded) {
            return;
          }
          structuredSuccessCompletion = true;
          terminateProcessTree(child, false, terminationEnv);
          structuredSuccessForceTimeout = setTimeout(() => {
            terminateProcessTree(child, true, terminationEnv);
            finish({
              stdout: Buffer.concat(stdout).toString("utf8"),
              stderr: Buffer.concat(stderr).toString("utf8"),
              exitCode: 0,
            });
          }, forcedTerminationGraceMs);
        }, idleMs);
      };

      signal?.addEventListener("abort", cancelCommand, { once: true });
      if (signal?.aborted) {
        cancelCommand();
      }

      timeout = setTimeout(() => {
        timedOut = true;
        terminateWithFallback(`Command timed out after ${timeoutMs}ms`);
      }, timeoutMs);

      child.stdout?.on("data", (chunk: Buffer) => {
        appendOutputChunk(stdout, chunk);
        scheduleStructuredSuccessCompletion();
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        appendOutputChunk(stderr, chunk);
        scheduleStructuredSuccessCompletion();
      });
      child.on("error", (error) => {
        if (command === "mm" && isUnspawnableCommandError(error)) {
          finish(unavailableAgentWalletCommandResult());
          return;
        }
        fail(error);
      });
      child.on("close", (exitCode) => {
        if (cancelled) {
          fail(new CommandCancelledError(true));
          return;
        }
        const stderrText = Buffer.concat(stderr).toString("utf8");
        finish({
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: timedOut
            ? `${stderrText}${stderrText ? "\n" : ""}Command timed out after ${timeoutMs}ms`
            : stderrText,
          exitCode: timedOut ? 1 : structuredSuccessCompletion ? 0 : exitCode ?? 1,
        });
      });

      function appendOutputChunk(target: Buffer[], chunk: Buffer): void {
        if (outputExceeded) {
          return;
        }
        const remaining = maxOutputBytes - outputBytes;
        if (chunk.byteLength > remaining) {
          if (remaining > 0) {
            target.push(chunk.subarray(0, remaining));
          }
          outputBytes = maxOutputBytes;
          outputExceeded = true;
          terminateWithFallback(`Command output exceeded ${maxOutputBytes} bytes`);
          return;
        }
        outputBytes += chunk.byteLength;
        target.push(chunk);
      }
    });
  }

}

function assertNoInlineAgentWalletCredentials(args: readonly string[]): void {
  const normalizedCommand = args[0]?.toLowerCase();
  const passwordManagementCommand = normalizedCommand === "wallet" &&
    args[1]?.toLowerCase() === "password";
  const loginCommand = normalizedCommand === "login";
  const forbiddenFlags = passwordManagementCommand
    ? ["--password", "--mnemonic", "--current", "--new"]
    : loginCommand
      ? ["--password", "--mnemonic", "--token"]
      : ["--password", "--mnemonic"];
  const hasInlineCredential = args.some((argument) => {
    const normalized = argument.toLowerCase();
    return forbiddenFlags.some((flag) => normalized === flag || normalized.startsWith(`${flag}=`));
  });
  if (hasInlineCredential) {
    throw new Error(
      "MetaMask Agent Wallet credentials must be provided only through the reviewed environment boundary",
    );
  }
}

export function assertAllowedAgentWalletRunnerCommand(
  args: readonly string[],
  options: { allowInteractiveSetup?: boolean } = {},
): void {
  if (args.length === 0) {
    throw new Error("MetaMask Agent Wallet command is missing a reviewed subcommand");
  }
  if (args.length === 1 && args[0] === "--version") {
    return;
  }
  if (args[0]!.startsWith("-")) {
    throw new Error("MetaMask Agent Wallet runner forbids leading flags before the subcommand");
  }
  const primary = args[0];
  const secondary = args[1];
  const tertiary = args[2];

  if (
    options.allowInteractiveSetup === true
    && ((primary === "login" && args.length === 1)
      || (primary === "init" && secondary === "--wallet"))
  ) {
    return;
  }

  if (
    (primary === "auth" && secondary === "status")
    || (primary === "init" && secondary === "show")
    || (primary === "chains" && secondary === "list")
    || (primary === "token" && secondary === "assets")
    || (primary === "token" && secondary === "list" && tertiary === "search")
    || (primary === "wallet" && (
      secondary === "address"
      || secondary === "balance"
      || secondary === "list"
      || secondary === "select"
    ))
    || (primary === "swap" && (secondary === "quote" || secondary === "status"))
  ) {
    return;
  }
  if (primary === "wallet" && secondary === "requests" && tertiary === "watch") {
    if (args.length === 4 && args[3] === "--help") {
      return;
    }
    if (args.length >= 4 && typeof args[3] === "string") {
      assertSafeAgentWalletId(args[3], "pollingId");
      return;
    }
    throw new Error("MetaMask Agent Wallet watch command requires a valid pollingId");
  }
  if (primary === "swap" && secondary === "execute") {
    if ((args.length === 3 && args[2] === "--help") || isAgentWalletControlledSwapExecutionCommand(args)) {
      return;
    }
    throw new Error("MetaMask Agent Wallet swap execute command is outside the reviewed contract");
  }
  if (primary === "transfer" && args.length === 2 && secondary === "--help") {
    return;
  }
  throw new Error("MetaMask Agent Wallet command is outside the reviewed runner allowlist");
}

function acquireRunnerProfileLock(
  env: NodeJS.ProcessEnv,
): ReturnType<typeof acquireAgentWalletProfileExecutionLock> | undefined {
  const explicitHome = env.MM_HOME?.trim();
  if (explicitHome) {
    return acquireAgentWalletProfileExecutionLock(explicitHome);
  }
  const baseHome = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
  const defaultProfile = join(baseHome, ".metamask");
  try {
    const metadata = lstatSync(defaultProfile);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new Error("Agent Wallet profile lock requires a canonical non-linked MM_HOME");
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EPERM" || code === "EACCES") {
      return undefined;
    }
    throw error;
  }
  try {
    return acquireAgentWalletProfileExecutionLock(defaultProfile);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EROFS") {
      return undefined;
    }
    throw error;
  }
}

function serializeAgentWalletCommand(
  run: () => Promise<CommandResult>,
  signal: AbortSignal | undefined,
  lifecycle: CommandSpawnLifecycle,
  queueDeadlineUnixMilliseconds: number | undefined,
  nowMilliseconds: () => number,
): Promise<CommandResult> {
  if (signal?.aborted) {
    return Promise.reject(new CommandCancelledError(false));
  }
  assertQueueDeadline(queueDeadlineUnixMilliseconds, nowMilliseconds());
  if (activeAgentWalletCommandCount >= maxActiveAgentWalletCommands) {
    return Promise.resolve({
      stdout: "",
      stderr: "MetaMask Agent Wallet command queue is full. Retry after current operations finish.",
      exitCode: 1,
    });
  }
  activeAgentWalletCommandCount += 1;
  const runUnlessCancelled = () => {
    assertCommandNotCancelled(signal, false);
    assertQueueDeadline(queueDeadlineUnixMilliseconds, nowMilliseconds());
    return run();
  };
  const result = agentWalletCommandTail.then(runUnlessCancelled, runUnlessCancelled);
  agentWalletCommandTail = result.then(
    () => {
      activeAgentWalletCommandCount -= 1;
    },
    () => {
      activeAgentWalletCommandCount -= 1;
    },
  );
  return rejectPromptlyWhenCancelled(result, signal, lifecycle);
}

function assertQueueDeadline(
  queueDeadlineUnixMilliseconds: number | undefined,
  nowMilliseconds: number,
): void {
  if (queueDeadlineUnixMilliseconds === undefined) {
    return;
  }
  if (!Number.isSafeInteger(queueDeadlineUnixMilliseconds) || queueDeadlineUnixMilliseconds <= 0) {
    throw new Error("Agent Wallet queue deadline must be a positive Unix timestamp in milliseconds");
  }
  if (nowMilliseconds >= queueDeadlineUnixMilliseconds) {
    throw new CommandQueueDeadlineExceededError(queueDeadlineUnixMilliseconds);
  }
}

function rejectPromptlyWhenCancelled(
  result: Promise<CommandResult>,
  signal: AbortSignal | undefined,
  lifecycle: CommandSpawnLifecycle,
): Promise<CommandResult> {
  if (!signal) {
    return result;
  }
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new CommandCancelledError(lifecycle.spawnStarted));
    signal.addEventListener("abort", cancel, { once: true });
    result.then(
      (value) => {
        signal.removeEventListener("abort", cancel);
        resolve(value);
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

function assertCommandNotCancelled(signal: AbortSignal | undefined, spawnStarted?: boolean): void {
  if (signal?.aborted) {
    throw new CommandCancelledError(spawnStarted);
  }
}

function terminateProcessTree(
  child: ReturnType<typeof spawn>,
  force: boolean,
  terminationEnv: NodeJS.ProcessEnv,
): void {
  const signal = force ? "SIGKILL" : "SIGTERM";
  if (process.platform === "win32" && child.pid) {
    try {
      const taskkillPath = resolveTrustedWindowsSystemHelper("taskkill.exe", terminationEnv);
      if (!taskkillPath) {
        child.kill(signal);
        return;
      }
      const killer = spawn(
        taskkillPath,
        ["/PID", String(child.pid), "/T", "/F"],
        { env: terminationEnv, windowsHide: true, stdio: "ignore" },
      );
      killer.on("error", () => child.kill(signal));
      return;
    } catch {
      child.kill(signal);
      return;
    }
  }
  if (child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back when the child did not become a process-group leader.
    }
  }
  child.kill(signal);
}

export function resolveTrustedWindowsSystemHelper(
  name: "taskkill.exe" | "cmd.exe",
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const systemRoot = Object.entries(env).find(([key]) => key.toUpperCase() === "SYSTEMROOT")?.[1]
    ?? Object.entries(env).find(([key]) => key.toUpperCase() === "WINDIR")?.[1];
  if (!systemRoot || !isAbsolute(systemRoot)) {
    return undefined;
  }
  const candidate = resolve(systemRoot, "System32", name);
  if (!isRegularNonLinkPath(candidate)) {
    return undefined;
  }
  try {
    return realpathSync(candidate) === candidate ? candidate : undefined;
  } catch {
    return undefined;
  }
}

function assertRunnerBound(
  field: keyof Pick<SpawnCommandRunnerOptions, "timeoutMs" | "maxOutputBytes">,
  value: number | undefined,
  maximum: number,
): void {
  if (value === undefined) {
    return;
  }
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new RangeError(`${field} must be a positive integer no greater than ${maximum}`);
  }
}

function assertStructuredSuccessIdleBound(value: number | undefined): void {
  if (value === undefined) {
    return;
  }
  if (!Number.isSafeInteger(value) || value <= 0 || value > maxStructuredSuccessIdleMs) {
    throw new RangeError(
      `completeOnStructuredSuccessIdleMs must be a positive integer no greater than ${maxStructuredSuccessIdleMs}`,
    );
  }
}

function hasStructuredSuccess(output: string): boolean {
  try {
    const parsed = JSON.parse(output) as unknown;
    if (
      typeof parsed === "object"
      && parsed !== null
      && !Array.isArray(parsed)
      && (parsed as { ok?: unknown }).ok === true
    ) {
      return true;
    }
  } catch {
    // TOON output is checked below.
  }
  return /^ok:[ \t]*true[ \t]*(?:\r?\n|$)/u.test(output)
    && (!output.includes("\n") || /\r?\n$/u.test(output))
    && !/(?:^|\r?\n)ok:[ \t]*false\b/iu.test(output);
}

function unavailableAgentWalletCommandResult(): CommandResult {
  return {
    stdout: "",
    stderr: "MetaMask Agent Wallet command is unavailable. Install the reviewed @metamask/agent-wallet package or configure an absolute MM_CLI_PATH to that package.",
    exitCode: 1,
  };
}

function unverifiedAgentWalletExecutionResult(): CommandResult {
  return {
    stdout: "",
    stderr: agentWalletExecutionAuthorityBlocker,
    exitCode: 1,
  };
}

function missingAgentWalletRuntimeUnlockResult(): CommandResult {
  return {
    stdout: "",
    stderr: "Encrypted BYOK runtime unlock is required for execution",
    exitCode: 1,
  };
}

function redactCommandResult(result: CommandResult, secret: string | undefined): CommandResult {
  return secret === undefined ? result : {
    ...result,
    stdout: redactExactSecret(result.stdout, secret),
    stderr: redactExactSecret(result.stderr, secret),
  };
}

function redactCommandError(error: Error, secret: string | undefined): Error {
  if (secret === undefined) {
    return error;
  }
  if (error instanceof CommandCancelledError) {
    const safe = new CommandCancelledError(error.spawnStarted);
    safe.message = redactExactSecret(error.message, secret);
    if (error.stack) {
      safe.stack = redactExactSecret(error.stack, secret);
    }
    return safe;
  }
  const safe = new Error(redactExactSecret(error.message, secret));
  safe.name = error.name;
  if (error.stack) {
    safe.stack = redactExactSecret(error.stack, secret);
  }
  return safe;
}

function redactExactSecret(value: string, secret: string): string {
  if (secret.length === 0) {
    return value;
  }
  const jsonEscaped = JSON.stringify(secret).slice(1, -1);
  const urlEncoded = encodeURIComponent(secret);
  const formEncoded = urlEncoded.replace(/%20/gu, "+");
  const variants = [...new Set([
    secret,
    jsonEscaped,
    urlEncoded,
    lowerCasePercentEscapes(urlEncoded),
    formEncoded,
    lowerCasePercentEscapes(formEncoded),
  ])].filter((candidate) => candidate.length > 0).sort((left, right) => right.length - left.length);
  return variants.reduce(
    (redacted, candidate) => redacted.split(candidate).join("[REDACTED]"),
    value,
  );
}

function lowerCasePercentEscapes(value: string): string {
  return value.replace(/%[0-9A-F]{2}/gu, (escape) => escape.toLowerCase());
}

function isUnspawnableCommandError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EINVAL" || code === "ENOENT";
}

export interface CommandInvocation {
  command: string;
  args: string[];
}

export function resolveCommandInvocation(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): CommandInvocation | undefined {
  if (command === "mm") {
    assertNoInlineAgentWalletCredentials(args);
    assertAllowedAgentWalletRunnerCommand(args, { allowInteractiveSetup: true });
    return commandInvocationForTrustedAgentWallet(
      args,
      resolveTrustedAgentWalletEntryPointDetails(env),
    );
  }
  return {
    command,
    args,
  };
}

export function resolveCommand(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  _rootDir?: string,
): string {
  return command === "mm" ? resolveTrustedAgentWalletEntryPoint(env) ?? command : command;
}

export function resolveTrustedAgentWalletEntryPoint(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  nodeExecutablePath = process.execPath,
): string | undefined {
  return resolveTrustedAgentWalletEntryPointDetails(env, platform, nodeExecutablePath)?.entryPoint;
}

interface TrustedPathIdentity {
  path: string;
  device: number;
  inode: number;
  size: number;
  modifiedAtMs: number;
  changedAtMs: number;
}

interface TrustedAgentWalletEntryPoint {
  packageRoot: string;
  entryPoint: string;
  identities: TrustedPathIdentity[];
}

function resolveTrustedAgentWalletEntryPointDetails(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  nodeExecutablePath = process.execPath,
): TrustedAgentWalletEntryPoint | undefined {
  const configuredPath = env.MM_CLI_PATH?.trim();
  if (configuredPath) {
    return isAbsolute(configuredPath) ? trustedAgentWalletEntryPointFromPath(configuredPath) : undefined;
  }

  for (const packageRoot of trustedGlobalAgentWalletPackageRoots(env, platform, nodeExecutablePath)) {
    const entryPoint = trustedAgentWalletEntryPointFromPackageRoot(packageRoot);
    if (entryPoint) {
      return entryPoint;
    }
  }
  return undefined;
}

function trustedGlobalAgentWalletPackageRoots(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  nodeExecutablePath: string,
): string[] {
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    return appData && isAbsolute(appData)
      ? [join(appData, "npm", "node_modules", "@metamask", "agent-wallet")]
      : [];
  }
  const nodePrefix = dirname(dirname(nodeExecutablePath));
  return [join(nodePrefix, "lib", "node_modules", "@metamask", "agent-wallet")];
}

function trustedAgentWalletEntryPointFromPath(path: string): TrustedAgentWalletEntryPoint | undefined {
  const candidate = resolve(path);
  if (candidate.toLowerCase().endsWith(`${join("dist", "index.js").toLowerCase()}`)) {
    return trustedAgentWalletEntryPointFromPackageRoot(dirname(dirname(candidate)));
  }
  if (!isRegularNonLinkPath(candidate)) {
    return undefined;
  }
  const binDirectory = dirname(candidate);
  return [
    join(binDirectory, "..", "@metamask", "agent-wallet"),
    join(binDirectory, "node_modules", "@metamask", "agent-wallet"),
  ].map((packageRoot) => trustedAgentWalletEntryPointFromPackageRoot(packageRoot))
    .find((entryPoint): entryPoint is TrustedAgentWalletEntryPoint => Boolean(entryPoint));
}

function trustedAgentWalletEntryPointFromPackageRoot(
  packageRoot: string,
): TrustedAgentWalletEntryPoint | undefined {
  try {
    const resolvedPackageRoot = resolve(packageRoot);
    if (!isNonLinkPathOfKind(resolvedPackageRoot, "directory")) {
      return undefined;
    }
    const canonicalPackageRoot = realpathSync(resolvedPackageRoot);
    const packageJsonPath = join(canonicalPackageRoot, "package.json");
    const distPath = join(canonicalPackageRoot, "dist");
    const entryPoint = join(distPath, "index.js");
    if (
      !isNonLinkPathOfKind(packageJsonPath, "file") ||
      !isNonLinkPathOfKind(distPath, "directory") ||
      !isNonLinkPathOfKind(entryPoint, "file")
    ) {
      return undefined;
    }
    const canonicalPackageJson = realpathSync(packageJsonPath);
    const canonicalDist = realpathSync(distPath);
    const canonicalEntryPoint = realpathSync(entryPoint);
    if (
      !isContainedPath(canonicalPackageRoot, canonicalPackageJson) ||
      !isContainedPath(canonicalPackageRoot, canonicalDist) ||
      !isContainedPath(canonicalPackageRoot, canonicalEntryPoint)
    ) {
      return undefined;
    }
    const packageJson = readBoundedJsonFile(canonicalPackageJson, {
      maxBytes: 256 * 1024,
      description: "MetaMask Agent Wallet package metadata",
    });
    if (!isReviewedAgentWalletPackage(packageJson)) {
      return undefined;
    }
    return {
      packageRoot: canonicalPackageRoot,
      entryPoint: canonicalEntryPoint,
      identities: [
        trustedPathIdentity(canonicalPackageRoot),
        trustedPathIdentity(canonicalPackageJson),
        trustedPathIdentity(canonicalDist),
        trustedPathIdentity(canonicalEntryPoint),
      ],
    };
  } catch {
    return undefined;
  }
}

function commandInvocationForTrustedAgentWallet(
  args: string[],
  trusted: TrustedAgentWalletEntryPoint | undefined,
): CommandInvocation | undefined {
  return trusted
    ? { command: process.execPath, args: [trusted.entryPoint, ...args] }
    : undefined;
}

function isRegularNonLinkPath(path: string): boolean {
  return isNonLinkPathOfKind(path, "file");
}

function isNonLinkPathOfKind(path: string, kind: "file" | "directory"): boolean {
  try {
    const stats = lstatSync(path);
    if (stats.isSymbolicLink()) {
      return false;
    }
    return kind === "file" ? stats.isFile() : stats.isDirectory();
  } catch {
    return false;
  }
}

function isContainedPath(root: string, path: string): boolean {
  const relativePath = relative(root, path);
  return relativePath === "" || (
    !isAbsolute(relativePath) &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`)
  );
}

function trustedPathIdentity(path: string): TrustedPathIdentity {
  const stats = lstatSync(path);
  if (stats.isSymbolicLink()) {
    throw new Error("Trusted Agent Wallet path must not be a symbolic link");
  }
  return {
    path,
    device: stats.dev,
    inode: stats.ino,
    size: stats.size,
    modifiedAtMs: stats.mtimeMs,
    changedAtMs: stats.ctimeMs,
  };
}

function sameTrustedAgentWalletEntryPoint(
  left: TrustedAgentWalletEntryPoint,
  right: TrustedAgentWalletEntryPoint,
): boolean {
  return left.entryPoint === right.entryPoint &&
    left.identities.length === right.identities.length &&
    left.identities.every((identity, index) => {
      const candidate = right.identities[index];
      return candidate !== undefined &&
        identity.path === candidate.path &&
        identity.device === candidate.device &&
        identity.inode === candidate.inode &&
        identity.size === candidate.size &&
        identity.modifiedAtMs === candidate.modifiedAtMs &&
        identity.changedAtMs === candidate.changedAtMs;
    });
}

function isReviewedAgentWalletPackage(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const version = (value as { version?: unknown }).version;
  return (value as { name?: unknown }).name === "@metamask/agent-wallet" &&
    typeof version === "string" &&
    (version === REVIEWED_AGENT_WALLET_CLI_VERSION || isReviewedAgentWalletCliVersion(version));
}

export function resolveCommandEnv(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  _args: readonly string[] = [],
): NodeJS.ProcessEnv {
  if (command !== "mm") {
    return allowedEnv(env, genericChildEnvAllowlist);
  }

  const childEnv = allowedEnv(env, agentWalletChildEnvAllowlist);
  // Agent Wallet analytics can keep one-shot CLI processes alive after valid output on Windows.
  childEnv.MM_TELEMETRY_DISABLED = "1";

  if (!env.MM_HOME) {
    return childEnv;
  }

  childEnv.HOME = env.MM_HOME;
  childEnv.USERPROFILE = env.MM_HOME;
  return childEnv;
}

function isAgentWalletSwapExecutionCommand(args: readonly string[]): boolean {
  return args.length >= 2 &&
    args[0] === "swap" &&
    args[1] === "execute" &&
    !(args.length === 3 && args[2] === "--help");
}

function isAgentWalletControlledSwapExecutionCommand(args: readonly string[]): boolean {
  if (
    args.length !== 7
    || args[0] !== "swap"
    || args[1] !== "execute"
    || args[2] !== "--quote-id"
    || typeof args[3] !== "string"
    || args[4] !== "--wallet-timeout"
    || !/^(?:[1-9]\d{0,3})$/u.test(args[5] ?? "")
    || args[6] !== "--toon"
  ) {
    return false;
  }
  try {
    assertSafeAgentWalletId(args[3], "quoteId");
    return true;
  } catch {
    return false;
  }
}

export function resolveTerminationEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return allowedEnv(env, terminationChildEnvAllowlist);
}

function normalizedEnvKeySet(keys: readonly string[]): ReadonlySet<string> {
  return new Set(keys.map((key) => key.toUpperCase()));
}

function allowedEnv(
  env: NodeJS.ProcessEnv,
  allowlist: ReadonlySet<string>,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.keys(env)
      .filter((key) => allowlist.has(key.toUpperCase()))
      .map((key) => [key, env[key]]),
  );
}
