import type { AgentWalletSweepGateway } from "../agentWallet/gateway.js";
import type {
  TokenMetadata,
  SweepPlan,
} from "../domain/types.js";
import type { LoadedTokenRegistry, TokenRegistryMetadata } from "../config/tokenRegistry.js";
import { classifyAgentWalletQuoteFailure } from "../agentWallet/failureClassifier.js";
import { SweepDustError } from "../domain/errors.js";
import type { SweepExecutionCheckpointSink } from "../executor/executor.js";
import {
  persistedAgentWalletExecutionAuthorityProvenance,
} from "../agentWallet/executionAuthority.js";
import {
  samePostExecutionDestinationBalanceCheck,
  samePostExecutionSourceBalanceCheck,
  type PostExecutionNativeBalanceReader,
} from "../executor/postExecutionBalanceVerifier.js";
import type { BalanceScanner } from "../scanner/scanner.js";
import {
  runSweepPipeline,
  type SweepPipelineSettings,
} from "../service/sweepPipeline.js";
import type { SweepPreview } from "../output/sweepPresenter.js";
import { previewHash } from "../security/previewIntent.js";
import type { StatusStore } from "../status/statusStore.js";
import {
  markSweepJobFailedOrUncertain,
  mergeSweepJobExecutionAttempt,
  isTerminalSweepJobStatus,
  type SweepJob,
  type SweepJobStore,
} from "./sweepJobStore.js";
import {
  acquireSweepJobExecutionLease,
  isSweepJobExecutionLeaseLostError,
} from "./sweepJobExecutionLease.js";

export interface SweepJobRunnerInput {
  sweepId: string;
  idempotencyKey?: string;
  previewIntentHash?: string;
  tokenRegistryHash?: string;
  expectedPreviewHash?: string;
  reviewedPlan?: SweepPlan;
  reviewedPreview?: SweepPreview;
  settings: SweepPipelineSettings;
  includeRaw: boolean;
  waitForMfa: boolean;
  nowUnixSeconds: number;
  currentUnixSeconds?: () => number;
  scanner: BalanceScanner;
  postExecutionNativeBalanceReader?: PostExecutionNativeBalanceReader;
  agentWallet: AgentWalletSweepGateway;
  statusStore: StatusStore;
  jobStore: SweepJobStore;
  tokenRegistry: TokenMetadata[];
  tokenRegistryMetadata?: TokenRegistryMetadata;
  reloadTokenRegistry?: () => LoadedTokenRegistry;
  env?: NodeJS.ProcessEnv;
  schedule?: (task: () => Promise<void>) => void;
}

const safeJobScheduleFailure = "sweep_job_schedule_failed";
const activeSweepJobTasks = new Set<Promise<void>>();
const activeSweepJobIds = new Set<string>();

export function activeSweepJobTaskCount(): number {
  return activeSweepJobTasks.size;
}

export function isSweepJobTaskActive(sweepId: string): boolean {
  return activeSweepJobIds.has(sweepId);
}

export async function waitForActiveSweepJobTasks(): Promise<void> {
  while (activeSweepJobTasks.size > 0) {
    await Promise.allSettled([...activeSweepJobTasks]);
  }
}

function safeJobFailureCode(error: unknown): string {
  if (!(error instanceof SweepDustError)) {
    return classifyAgentWalletQuoteFailure(error);
  }
  if (error.details?.["gate"] === "sweep_reasoning_gate") {
    if (error.details?.["reasonCode"] === "execution_quote_expired") {
      return "quote_expired_requires_fresh_preview";
    }
    return "sweep_reasoning_gate_blocked";
  }
  if (error.code === "AGENT_WALLET_NOT_READY") {
    return "agent_wallet_not_ready";
  }
  if (error.code === "PREVIEW_INTENT_INVALID") {
    return "preview_binding_invalid";
  }
  return "execution_preflight_failed";
}

export function submitSweepJob(input: SweepJobRunnerInput): SweepJob {
  if (!input.expectedPreviewHash) {
    throw new SweepDustError(
      "Background execute jobs require a reviewed preview hash",
      "PREVIEW_INTENT_INVALID",
    );
  }
  if (!input.previewIntentHash) {
    throw new SweepDustError(
      "Background execute jobs require a Preview intent binding",
      "PREVIEW_INTENT_INVALID",
    );
  }
  if (!input.tokenRegistryHash) {
    throw new SweepDustError(
      "Background execute jobs require a token registry binding",
      "PREVIEW_INTENT_INVALID",
    );
  }
  if (!input.reviewedPlan || !input.reviewedPreview) {
    throw new SweepDustError(
      "Background execute jobs require the retained reviewed plan and Preview",
      "PREVIEW_INTENT_INVALID",
    );
  }
  if (previewHash(input.reviewedPreview) !== input.expectedPreviewHash) {
    throw new SweepDustError(
      "Retained reviewed Preview does not match the expected preview hash",
      "PREVIEW_INTENT_INVALID",
    );
  }

  const reviewedPlan = input.reviewedPlan;
  const reviewedPreview = input.reviewedPreview;
  const executionAuthorityProvenance = persistedAgentWalletExecutionAuthorityProvenance();

  const reservation = input.jobStore.reserveExecution({
    sweepId: input.sweepId,
    mode: "execute",
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    previewIntentHash: input.previewIntentHash,
    tokenRegistryHash: input.tokenRegistryHash,
    ...(executionAuthorityProvenance
      ? { executionAuthorityProvenance }
      : {}),
    userAccount: "pending",
    sourceChainIds: input.settings.sourceChainIds,
    ...jobRunnerDestinationBinding(input.settings),
  });
  if (reservation.duplicate) {
    return reservation.job;
  }
  const job = reservation.job;
  const executionLease = acquireSweepJobExecutionLease({
    jobStore: input.jobStore,
    sweepId: input.sweepId,
    purpose: "execution",
    ...(input.currentUnixSeconds ? { currentUnixSeconds: input.currentUnixSeconds } : {}),
  });
  const leasedInput: SweepJobRunnerInput = {
    ...input,
    jobStore: executionLease.jobStore,
    statusStore: executionLease.bindStatusStore(input.statusStore),
    agentWallet: executionLease.bindAgentWallet(input.agentWallet),
    reviewedPlan,
    reviewedPreview,
  };

  const schedule = input.schedule ?? defaultSchedule;
  let taskStarted = false;
  const task = async () => {
    taskStarted = true;
    let stopLeaseHeartbeat: () => void = () => undefined;
    try {
      stopLeaseHeartbeat = executionLease.startHeartbeat();
      await runSingleSweepJob(
        leasedInput,
        leasedInput.settings,
        leasedInput.expectedPreviewHash,
        leasedInput.jobStore,
        parentJobExecutionCheckpointSink(leasedInput.jobStore, leasedInput.sweepId),
      );
    } catch (error) {
      try {
        markSweepJobFailedOrUncertain(
          leasedInput.jobStore,
          leasedInput.sweepId,
          safeJobFailureCode(error),
        );
      } catch (markError) {
        if (!isSweepJobExecutionLeaseLostError(markError)) {
          throw markError;
        }
      }
    } finally {
      stopLeaseHeartbeat();
      releaseExecutionLeaseSafely(executionLease.release);
      closeStatusStoreSafely(input.statusStore);
    }
  };
  const trackedTask = async () => {
    if (activeSweepJobIds.has(input.sweepId)) {
      releaseExecutionLeaseSafely(executionLease.release);
      closeStatusStoreSafely(input.statusStore);
      throw new SweepDustError("Sweep job task is already active", "ACTIVE_JOB_EXISTS", {
        stage: "execution_task_active",
      });
    }
    activeSweepJobIds.add(input.sweepId);
    const running = task();
    activeSweepJobTasks.add(running);
    try {
      await running;
    } finally {
      activeSweepJobTasks.delete(running);
      activeSweepJobIds.delete(input.sweepId);
    }
  };
  try {
    schedule(trackedTask);
  } catch (error) {
    if (!taskStarted) {
      releaseExecutionLeaseSafely(executionLease.release);
      markSweepJobFailedOrUncertain(input.jobStore, input.sweepId, safeJobScheduleFailure);
      closeStatusStoreSafely(input.statusStore);
    }
    throw error;
  }

  return job;
}

async function runSingleSweepJob(
  input: SweepJobRunnerInput,
  settings: SweepPipelineSettings,
  expectedPreviewHash: string | undefined,
  jobStore: SweepJobStore | undefined,
  executionCheckpointSink?: SweepExecutionCheckpointSink,
): Promise<Awaited<ReturnType<typeof runSweepPipeline>>> {
  return runSweepPipeline({
    mode: "execute",
    allowDemoAccount: false,
    includeRaw: input.includeRaw,
    waitForMfa: input.waitForMfa,
    settings,
    nowUnixSeconds: input.nowUnixSeconds,
    ...(input.currentUnixSeconds ? { currentUnixSeconds: input.currentUnixSeconds } : {}),
    scanner: input.scanner,
    ...(input.postExecutionNativeBalanceReader
      ? { postExecutionNativeBalanceReader: input.postExecutionNativeBalanceReader }
      : {}),
    agentWallet: input.agentWallet,
    statusStore: input.statusStore,
    ...(jobStore ? { jobStore } : {}),
    ...(executionCheckpointSink ? { executionCheckpointSink } : {}),
    tokenRegistry: input.tokenRegistry,
    ...(input.tokenRegistryMetadata ? { tokenRegistryMetadata: input.tokenRegistryMetadata } : {}),
    ...(input.reloadTokenRegistry ? { reloadTokenRegistry: input.reloadTokenRegistry } : {}),
    ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
    ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
    ...(expectedPreviewHash ? { expectedPreviewHash } : {}),
    ...(input.reviewedPlan ? { reviewedPlan: input.reviewedPlan } : {}),
    ...(input.reviewedPreview ? { reviewedPreview: input.reviewedPreview } : {}),
    sweepId: input.sweepId,
    env: input.env ?? process.env,
  });
}

function parentJobExecutionCheckpointSink(
  jobStore: SweepJobStore,
  sweepId: string,
): SweepExecutionCheckpointSink {
  return (checkpoint) => {
    const current = jobStore.get(sweepId);
    if (!current) {
      throw new SweepDustError("Parent execution checkpoint job is unavailable", "INVARIANT_FAILED");
    }
    const updated = jobStore.update(sweepId, {
      status: checkpoint.requestStatus === "AWAITING_MFA" ? "awaiting_mfa" : "running",
      quoteIds: uniqueStrings([...current.quoteIds, checkpoint.quoteId]),
      pollingIds: checkpoint.pollingId
        ? uniqueStrings([...current.pollingIds, checkpoint.pollingId])
        : current.pollingIds,
      executionAttempts: mergeSweepJobExecutionAttempt(current.executionAttempts ?? [], {
        quoteId: checkpoint.quoteId,
        phase: checkpoint.phase,
        stepType: checkpoint.stepType,
        quoteExpiresAtUnixSeconds: checkpoint.quoteExpiresAtUnixSeconds,
        ...(checkpoint.postExecutionSourceBalanceCheck
          ? { postExecutionSourceBalanceCheck: checkpoint.postExecutionSourceBalanceCheck }
          : {}),
        ...(checkpoint.postExecutionDestinationBalanceCheck
          ? { postExecutionDestinationBalanceCheck: checkpoint.postExecutionDestinationBalanceCheck }
          : {}),
        ...(checkpoint.pollingId ? { pollingId: checkpoint.pollingId } : {}),
        executionGroupChainId: checkpoint.executionGroupChainId,
        executionGroupStepCount: checkpoint.executionGroupStepCount,
      }),
    });
    const recordedAttempt = updated.executionAttempts?.find(
      (attempt) => attempt.quoteId === checkpoint.quoteId,
    );
    const checkpointRecorded = !isTerminalSweepJobStatus(updated.status)
      && updated.quoteIds.includes(checkpoint.quoteId)
      && recordedAttempt !== undefined
      && recordedAttempt.stepType === checkpoint.stepType
      && samePostExecutionSourceBalanceCheck(
        recordedAttempt.postExecutionSourceBalanceCheck,
        checkpoint.postExecutionSourceBalanceCheck,
      )
      && samePostExecutionDestinationBalanceCheck(
        recordedAttempt.postExecutionDestinationBalanceCheck,
        checkpoint.postExecutionDestinationBalanceCheck,
      )
      && (
        checkpoint.phase === "before_submit"
        || recordedAttempt.phase === "submitted"
      )
      && (
        checkpoint.pollingId === undefined
        || recordedAttempt.pollingId === checkpoint.pollingId
      );
    if (!checkpointRecorded) {
      throw new SweepDustError(
        "Parent execution checkpoint was not durably reserved",
        "INVARIANT_FAILED",
        { stage: "execution_checkpoint_not_reserved" },
      );
    }
  };
}

function uniqueStrings<T extends string>(values: T[]): T[] {
  return [...new Set(values)];
}

function jobRunnerDestinationBinding(settings: SweepPipelineSettings): { destinationChainId?: number; destinationSymbol?: string } {
  const sweepMode = settings.sweepMode;
  if (sweepMode !== "single-destination" && sweepMode !== "per-chain-native") {
    throw new SweepDustError("Background execute jobs require explicit sweepMode", "INVARIANT_FAILED", {
      field: "sweepMode",
    });
  }
  if (sweepMode === "per-chain-native") {
    return {};
  }
  if (settings.destinationChainId === undefined || settings.destinationSymbol === undefined) {
    throw new SweepDustError("Background execute jobs require destination settings", "INVARIANT_FAILED");
  }
  return {
    destinationChainId: settings.destinationChainId,
    destinationSymbol: settings.destinationSymbol,
  };
}

function defaultSchedule(task: () => Promise<void>): void {
  void task().catch(() => undefined);
}

function closeStatusStoreSafely(statusStore: StatusStore): void {
  try {
    statusStore.close?.();
  } catch {
    // The persisted job state must remain authoritative when optional cleanup fails.
  }
}

function releaseExecutionLeaseSafely(release: () => void): void {
  try {
    release();
  } catch {
    // A failed cleanup remains bounded by the short lease expiry.
  }
}
