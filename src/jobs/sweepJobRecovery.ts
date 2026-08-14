import type { AgentWalletExecutionGateway } from "../agentWallet/gateway.js";
import { assertSafeAgentWalletId } from "../agentWallet/idValidation.js";
import { parseSwapStatusState, parseTransactionHashes } from "../agentWallet/swapStatusParser.js";
import { SweepDustError } from "../domain/errors.js";
import type { AgentWalletPendingRequest, HexAddress, HexData } from "../domain/types.js";
import {
  verifyPostExecutionDestinationBalance,
  verifyPostExecutionSourceBalance,
  type PostExecutionNativeBalanceReader,
  type PostExecutionSourceBalanceVerifyOptions,
  type PostExecutionTokenBalanceReader,
} from "../executor/postExecutionBalanceVerifier.js";
import { containsAgentWalletIdentifierText, containsUnsafeLogText } from "../security/redaction.js";
import { describeSweepJob, type SweepJobDiagnostics } from "./jobDiagnostics.js";
import type {
  SweepJob,
  SweepJobStore,
  SweepJobTransitionAuditInput,
} from "./sweepJobStore.js";
import { acquireSweepJobExecutionLease } from "./sweepJobExecutionLease.js";
import { isSweepJobTaskActive } from "./sweepJobRunner.js";
import { transitionSweepJobWithAudit } from "./sweepJobTransition.js";
import type { StatusStore } from "../status/statusStore.js";

export type RecoveryAgentWallet = Pick<
  AgentWalletExecutionGateway,
  "walletAddress" | "watchRequest" | "swapStatus"
>;

export interface PostExecutionBalanceReader
  extends PostExecutionTokenBalanceReader, PostExecutionNativeBalanceReader {}

export interface SweepJobRecoveryInput {
  sweepId: string;
  jobStore: SweepJobStore;
  statusStore: StatusStore;
  agentWallet: RecoveryAgentWallet;
  balanceReader?: PostExecutionBalanceReader;
  postBalanceVerifyOptions?: PostExecutionSourceBalanceVerifyOptions;
  nowUnixSeconds?: number;
  currentUnixSeconds?: () => number;
}

export interface SubmitSweepJobRecoveryInput extends SweepJobRecoveryInput {
  schedule?: (task: () => Promise<void>) => void;
}

export interface SweepJobRecoveryResult {
  job: SweepJob;
  diagnostics: SweepJobDiagnostics;
  scheduled?: boolean;
}

const terminalStatuses = new Set<SweepJob["status"]>([
  "completed",
  "failed",
  "cancelled",
]);

const awaitingMfaStatuses = new Set<AgentWalletPendingRequest["status"]>([
  "AWAITING_MFA",
]);

const stillPendingStatuses = new Set<AgentWalletPendingRequest["status"]>([
  "PENDING",
  "BROADCASTED",
  "APPROVED",
]);

const successfulStatuses = new Set<AgentWalletPendingRequest["status"]>([
  "CONFIRMED",
  "COMPLETED",
]);
const failedStatuses = new Set<AgentWalletPendingRequest["status"]>([
  "REJECTED",
  "FAILED",
  "EXPIRED",
]);

const allRequestStatuses = new Set<AgentWalletPendingRequest["status"]>([
  ...awaitingMfaStatuses,
  ...stillPendingStatuses,
  ...successfulStatuses,
  "REJECTED",
  "FAILED",
  "EXPIRED",
]);
const recoveryStatusConcurrency = 4;

export async function recoverSweepJobOnce(
  input: SweepJobRecoveryInput,
): Promise<SweepJobRecoveryResult> {
  assertNoActiveExecutionTask(input.sweepId);
  const job = requireJob(input.jobStore, input.sweepId);
  if (terminalStatuses.has(job.status)) {
    return result(job, input.nowUnixSeconds);
  }
  const executionLease = acquireSweepJobExecutionLease({
    jobStore: input.jobStore,
    sweepId: input.sweepId,
    purpose: "recovery",
    ...(input.currentUnixSeconds ? { currentUnixSeconds: input.currentUnixSeconds } : {}),
  });
  const leasedInput: SweepJobRecoveryInput = {
    ...input,
    jobStore: executionLease.jobStore,
    statusStore: executionLease.bindStatusStore(input.statusStore),
    agentWallet: executionLease.bindAgentWallet(input.agentWallet),
  };
  let stopLeaseHeartbeat: () => void = () => undefined;
  try {
    stopLeaseHeartbeat = executionLease.startHeartbeat();
    return await recoverSweepJobUnderLease(leasedInput);
  } finally {
    stopLeaseHeartbeat();
    releaseExecutionLeaseSafely(executionLease.release);
  }
}

async function recoverSweepJobUnderLease(
  input: SweepJobRecoveryInput,
): Promise<SweepJobRecoveryResult> {
  const job = requireJob(input.jobStore, input.sweepId);
  if (terminalStatuses.has(job.status)) {
    return result(job, input.nowUnixSeconds);
  }
  assertSafeRecoveryIds(job);
  assertRecoverable(job, input.nowUnixSeconds);
  assertPersistedRecoveryAccount(job);

  input.statusStore.addEvent(
    input.sweepId,
    "executing",
    "Recovering persisted MetaMask Agent Wallet request status.",
    { pollingIds: job.pollingIds, quoteIds: job.quoteIds },
  );

  try {
    if (job.pollingIds.length === 0) {
      return await recoverQuoteOnlyAttempt(input, job);
    }
    const requests = await mapWithBoundedConcurrency(
      job.pollingIds,
      recoveryStatusConcurrency,
      async (pollingId) =>
        sanitizeWatchedRequest(
          await withRecoveryAccountBinding(
            input,
            job,
            () => input.agentWallet.watchRequest(pollingId),
          ),
          pollingId,
        ),
    );

    if (requests.some((request) => awaitingMfaStatuses.has(request.status))) {
      const awaiting = transitionRecoveryJob(input, {
        status: "awaiting_mfa",
        errors: [],
      }, {
        type: "awaiting_mfa",
        userVisibleMessage: "MetaMask Guard Mode approval is still pending.",
        metadata: { pollingIds: job.pollingIds, requests },
      });
      return result(awaiting, input.nowUnixSeconds);
    }

    if (requests.some((request) => stillPendingStatuses.has(request.status))) {
      const running = transitionRecoveryJob(input, {
        status: "running",
        errors: [],
      }, {
        type: "executing",
        userVisibleMessage: "MetaMask Agent Wallet request is still pending or broadcasted.",
        metadata: { pollingIds: job.pollingIds, requests },
      });
      return result(running, input.nowUnixSeconds);
    }

    const terminalFailedRequest = requests.find((request) => failedStatuses.has(request.status));
    if (terminalFailedRequest) {
      const mixedRecovery = await recoverVerifiedSuccessfulRequestsBeforeTerminalFailure(
        input,
        job,
        requests,
      );
      if (mixedRecovery) {
        return mixedRecovery;
      }
      const progress = recoveredChainProgress(job, 0, 1);
      const rejected = terminalFailedRequest.status === "REJECTED";
      const failed = transitionRecoveryJob(input, {
        status: "failed",
        errors: [rejected ? "wallet_request_rejected" : "wallet_request_failed"],
        chainExecutionTotalCount: progress.totalChainCount,
        chainExecutionCompletedCount: progress.completedChainCount,
        chainExecutionFailedCount: progress.failedChainCount,
        chainExecutionRemainingCount: progress.remainingChainCount,
      }, {
        type: "failed",
        userVisibleMessage: rejected
          ? "MetaMask Guard Mode request was rejected."
          : "MetaMask Agent Wallet request failed.",
        metadata: {
          pollingId: terminalFailedRequest.pollingId,
          requests,
          chainExecutionCompletedCount: progress.completedChainCount,
          chainExecutionFailedCount: progress.failedChainCount,
          chainExecutionRemainingCount: progress.remainingChainCount,
        },
      });
      return result(failed, input.nowUnixSeconds);
    }

    if (requests.every((request) => successfulStatuses.has(request.status))) {
      const swapStatuses = await readRecoveredQuoteStatuses(input, job);
      if (swapStatuses.some(({ status }) => awaitingMfaStatuses.has(status))) {
        const awaiting = transitionRecoveryJob(input, { status: "awaiting_mfa", errors: [] }, {
          type: "awaiting_mfa",
          userVisibleMessage: "MetaMask Agent Wallet quote status is awaiting approval.",
          metadata: { quoteIds: job.quoteIds },
        });
        return result(awaiting, input.nowUnixSeconds);
      }
      if (swapStatuses.some(({ status }) => stillPendingStatuses.has(status))) {
        const running = transitionRecoveryJob(input, { status: "running", errors: [] }, {
          type: "executing",
          userVisibleMessage: "MetaMask Agent Wallet quote status is still pending.",
          metadata: { quoteIds: job.quoteIds },
        });
        return result(running, input.nowUnixSeconds);
      }
      if (swapStatuses.some(({ status }) => status === "REJECTED" || status === "FAILED" || status === "EXPIRED")) {
        const progress = recoveredChainProgress(job, 0, 1);
        const transactionHashes = uniqueStrings([
          ...job.transactionHashes,
          ...swapStatuses.flatMap((status) => status.transactionHashes),
        ]);
        const failed = transitionRecoveryJob(input, {
          status: "failed",
          transactionHashes,
          errors: ["wallet_request_failed"],
          chainExecutionTotalCount: progress.totalChainCount,
          chainExecutionCompletedCount: progress.completedChainCount,
          chainExecutionFailedCount: progress.failedChainCount,
          chainExecutionRemainingCount: progress.remainingChainCount,
        }, {
          type: "failed",
          userVisibleMessage: "MetaMask Agent Wallet quote status is terminal and unsuccessful.",
          metadata: { quoteIds: job.quoteIds, transactionHashes },
        });
        return result(failed, input.nowUnixSeconds);
      }
      if (!swapStatuses.every(({ status }) => successfulStatuses.has(status))) {
        throw new SweepDustError("MetaMask Agent Wallet returned an unsupported quote recovery state", "INVARIANT_FAILED");
      }
      if ((job.executionAttempts?.length ?? 0) === 0) {
        return failRecoveredPostExecutionBalance(input, job, swapStatuses, {
          reasonCodes: ["post_execution_balance_unavailable"],
          chainIds: [...new Set(job.sourceChainIds)],
          operationCount: 1,
        });
      }
      const postBalanceFailure = await recoveredPostExecutionBalanceFailure(input, job, swapStatuses);
      if (postBalanceFailure) {
        return failRecoveredPostExecutionBalance(input, job, swapStatuses, postBalanceFailure);
      }
      await assertActiveRecoveryAccount(input, job);
      const transactionHashes = uniqueStrings([
        ...job.transactionHashes,
        ...swapStatuses.flatMap((status) => status.transactionHashes),
      ]);
      const creditedRecoveryPollingIds = new Set(job.creditedRecoveryPollingIds ?? []);
      const recoveredGroups = recoveredExecutionGroups(job, swapStatuses);
      const progress = recoveredChainProgress(job, recoveredGroups.completedGroupCount, 0);
      for (const pollingId of job.pollingIds) {
        creditedRecoveryPollingIds.add(pollingId);
      }
      const terminalType = progress.remainingChainCount === 0 ? "completed" : "failed";
      const recovered = transitionRecoveryJob(input, {
        status: progress.remainingChainCount === 0 ? "completed" : "failed",
        transactionHashes,
        errors: progress.remainingChainCount === 0 ? [] : ["partial_execution_requires_fresh_preview"],
        creditedRecoveryPollingIds: [...creditedRecoveryPollingIds],
        creditedRecoveryQuoteIds: recoveredGroups.creditedQuoteIds,
        chainExecutionTotalCount: progress.totalChainCount,
        chainExecutionCompletedCount: progress.completedChainCount,
        chainExecutionFailedCount: progress.failedChainCount,
        chainExecutionRemainingCount: progress.remainingChainCount,
      }, {
        type: terminalType,
        userVisibleMessage: progress.remainingChainCount === 0
          ? "Recovered MetaMask Agent Wallet swap status."
          : "Recovered completed Agent Wallet requests, but remaining source chains require a fresh Preview.",
        metadata: {
          pollingIds: job.pollingIds,
          quoteIds: job.quoteIds,
          transactionHashes,
          ...(progress.remainingChainCount > 0
            ? { chainExecutionRemainingCount: progress.remainingChainCount }
            : {}),
        },
      });
      return result(recovered, input.nowUnixSeconds);
    }

    const remainingStatus = requests.some((request) => request.status === "AWAITING_MFA")
      ? "awaiting_mfa"
      : "running";
    const awaiting = transitionRecoveryJob(input, {
      status: remainingStatus,
      errors: [],
    }, {
      type: remainingStatus === "awaiting_mfa" ? "awaiting_mfa" : "executing",
      userVisibleMessage: remainingStatus === "awaiting_mfa"
        ? "MetaMask Agent Wallet recovery remains awaiting approval."
        : "MetaMask Agent Wallet recovery remains in progress.",
      metadata: { pollingIds: job.pollingIds, quoteIds: job.quoteIds },
    });
    return result(awaiting, input.nowUnixSeconds);
  } catch (error) {
    const recoveryError = safeRecoveryFailureCode(error);
    const unresolved = transitionRecoveryJob(input, {
      status: job.status,
      errors: uniqueStrings([...job.errors, recoveryError]),
    }, {
      type: "executing",
      userVisibleMessage: recoveryError === "active_account_changed_during_recovery"
        ? "Active Agent Wallet account no longer matches the persisted recovery binding; the job remains active."
        : "MetaMask Agent Wallet status refresh failed; the job remains active.",
      metadata: { error: recoveryError },
    });
    return result(unresolved, input.nowUnixSeconds);
  }
}

async function recoverVerifiedSuccessfulRequestsBeforeTerminalFailure(
  input: SweepJobRecoveryInput,
  job: SweepJob,
  requests: AgentWalletPendingRequest[],
): Promise<SweepJobRecoveryResult | undefined> {
  const requestStatusByPollingId = new Map(
    requests.map((request) => [request.pollingId, request.status]),
  );
  const attempts = job.executionAttempts ?? [];
  const successfulAttempts = attempts.filter((attempt) =>
    attempt.pollingId !== undefined &&
    successfulStatuses.has(requestStatusByPollingId.get(attempt.pollingId) ?? "PENDING")
  );
  const failedAttempts = attempts.filter((attempt) =>
    attempt.pollingId !== undefined &&
    failedStatuses.has(requestStatusByPollingId.get(attempt.pollingId) ?? "PENDING")
  );
  if (
    successfulAttempts.length === 0 ||
    failedAttempts.length === 0 ||
    successfulAttempts.some((attempt) => !hasPersistedRecoveryBalanceEvidence(job, attempt))
  ) {
    return undefined;
  }

  const successfulQuoteIds = uniqueStrings(successfulAttempts.map((attempt) => attempt.quoteId));
  const successfulQuoteStatuses = await readRecoveredQuoteStatuses(input, job, successfulQuoteIds);
  if (!successfulQuoteStatuses.every(({ status }) => successfulStatuses.has(status))) {
    return undefined;
  }
  const postBalanceFailure = await recoveredPostExecutionBalanceFailure(
    input,
    job,
    successfulQuoteStatuses,
  );
  if (postBalanceFailure) {
    return undefined;
  }
  await assertActiveRecoveryAccount(input, job);

  const failedQuoteStatuses: RecoveredQuoteStatus[] = failedAttempts.map((attempt) => ({
    quoteId: attempt.quoteId,
    status: requestStatusByPollingId.get(attempt.pollingId!)!,
    transactionHashes: [],
  }));
  const recoveredGroups = recoveredExecutionGroups(
    job,
    [...successfulQuoteStatuses, ...failedQuoteStatuses],
  );
  if (recoveredGroups.completedGroupCount === 0) {
    return undefined;
  }
  const progress = recoveredChainProgress(
    job,
    recoveredGroups.completedGroupCount,
    recoveredGroups.failedGroupCount,
  );
  const creditedQuoteIds = new Set(recoveredGroups.creditedQuoteIds);
  const creditedPollingIds = new Set(job.creditedRecoveryPollingIds ?? []);
  for (const attempt of successfulAttempts) {
    if (attempt.pollingId && creditedQuoteIds.has(attempt.quoteId)) {
      creditedPollingIds.add(attempt.pollingId);
    }
  }
  const balanceVerifiedQuoteIds = new Set(job.balanceVerifiedRecoveryQuoteIds ?? []);
  for (const quoteId of successfulQuoteIds) {
    if (creditedQuoteIds.has(quoteId)) {
      balanceVerifiedQuoteIds.add(quoteId);
    }
  }
  const transactionHashes = uniqueStrings([
    ...job.transactionHashes,
    ...successfulQuoteStatuses.flatMap((status) => status.transactionHashes),
  ]);
  const rejected = requests.some((request) => request.status === "REJECTED");
  const failed = transitionRecoveryJob(input, {
    status: "failed",
    transactionHashes,
    errors: [rejected ? "wallet_request_rejected" : "wallet_request_failed"],
    creditedRecoveryPollingIds: [...creditedPollingIds],
    creditedRecoveryQuoteIds: recoveredGroups.creditedQuoteIds,
    balanceVerifiedRecoveryQuoteIds: [...balanceVerifiedQuoteIds],
    chainExecutionTotalCount: progress.totalChainCount,
    chainExecutionCompletedCount: progress.completedChainCount,
    chainExecutionFailedCount: progress.failedChainCount,
    chainExecutionRemainingCount: progress.remainingChainCount,
  }, {
    type: "failed",
    userVisibleMessage: "Recovered verified completed Agent Wallet requests before recording a terminal failed request.",
    metadata: {
      transactionHashes,
      chainExecutionCompletedCount: progress.completedChainCount,
      chainExecutionFailedCount: progress.failedChainCount,
      chainExecutionRemainingCount: progress.remainingChainCount,
    },
  });
  return result(failed, input.nowUnixSeconds);
}

function hasPersistedRecoveryBalanceEvidence(
  job: SweepJob,
  attempt: NonNullable<SweepJob["executionAttempts"]>[number],
): boolean {
  if ((job.balanceVerifiedRecoveryQuoteIds ?? []).includes(attempt.quoteId)) {
    return true;
  }
  if (!evmAddressPattern.test(job.userAccount)) {
    return false;
  }
  if (attempt.stepType === "swap" || attempt.stepType === "bridge") {
    return attempt.postExecutionSourceBalanceCheck !== undefined;
  }
  if (attempt.stepType === "gas_top_up" || attempt.stepType === "native_bridge") {
    return attempt.postExecutionDestinationBalanceCheck !== undefined;
  }
  return false;
}

export function submitSweepJobRecovery(
  input: SubmitSweepJobRecoveryInput,
): SweepJobRecoveryResult {
  assertNoActiveExecutionTask(input.sweepId);
  const job = requireJob(input.jobStore, input.sweepId);
  if (terminalStatuses.has(job.status)) {
    return result(job, input.nowUnixSeconds);
  }
  assertSafeRecoveryIds(job);
  assertRecoverable(job, input.nowUnixSeconds);
  const executionLease = acquireSweepJobExecutionLease({
    jobStore: input.jobStore,
    sweepId: input.sweepId,
    purpose: "recovery",
    ...(input.currentUnixSeconds ? { currentUnixSeconds: input.currentUnixSeconds } : {}),
  });
  const leasedInput: SweepJobRecoveryInput = {
    ...input,
    jobStore: executionLease.jobStore,
    statusStore: executionLease.bindStatusStore(input.statusStore),
    agentWallet: executionLease.bindAgentWallet(input.agentWallet),
  };

  const schedule = input.schedule ?? ((task) => {
    void task().catch(() => undefined);
  });
  let taskStarted = false;
  const task = async () => {
    taskStarted = true;
    let stopLeaseHeartbeat: () => void = () => undefined;
    try {
      stopLeaseHeartbeat = executionLease.startHeartbeat();
      await recoverSweepJobUnderLease(leasedInput);
    } finally {
      stopLeaseHeartbeat();
      releaseExecutionLeaseSafely(executionLease.release);
      closeStatusStoreSafely(input.statusStore);
    }
  };
  try {
    schedule(task);
  } catch (error) {
    if (!taskStarted) {
      releaseExecutionLeaseSafely(executionLease.release);
      closeStatusStoreSafely(input.statusStore);
    }
    throw error;
  }

  return {
    ...result(job, input.nowUnixSeconds),
    scheduled: true,
  };
}

function assertNoActiveExecutionTask(sweepId: string): void {
  if (isSweepJobTaskActive(sweepId)) {
    throw new SweepDustError(
      "Cannot recover a sweep while its execution task is active",
      "RECOVERY_NOT_POSSIBLE",
      { stage: "execution_task_active" },
    );
  }
}

function closeStatusStoreSafely(statusStore: StatusStore): void {
  try {
    statusStore.close?.();
  } catch {
    // Recovery state is already persisted; cleanup failure must not reject the detached task.
  }
}

function releaseExecutionLeaseSafely(release: () => void): void {
  try {
    release();
  } catch {
    // A failed cleanup remains bounded by the short lease expiry.
  }
}

function transitionRecoveryJob(
  input: Pick<SweepJobRecoveryInput, "sweepId" | "jobStore" | "statusStore">,
  patch: Parameters<SweepJobStore["update"]>[1],
  audit: SweepJobTransitionAuditInput,
): SweepJob {
  return transitionSweepJobWithAudit(input.jobStore, input.statusStore, {
    sweepId: input.sweepId,
    patch,
    audit,
  }).job;
}

async function recoverQuoteOnlyAttempt(
  input: SweepJobRecoveryInput,
  job: SweepJob,
): Promise<SweepJobRecoveryResult> {
  const swapStatuses = await readRecoveredQuoteStatuses(input, job);

  if (swapStatuses.some(({ status }) => awaitingMfaStatuses.has(status))) {
    const awaiting = transitionRecoveryJob(input, {
      status: "awaiting_mfa",
      errors: ["agent_wallet_polling_id_unavailable"],
    }, {
      type: "awaiting_mfa",
      userVisibleMessage: "MetaMask Guard Mode approval is pending; status recovery is using the retained quote handle.",
      metadata: { quoteIds: job.quoteIds },
    });
    return result(awaiting, input.nowUnixSeconds);
  }

  if (swapStatuses.some(({ status }) => stillPendingStatuses.has(status))) {
    const running = transitionRecoveryJob(input, {
      status: "running",
      errors: ["agent_wallet_polling_id_unavailable"],
    }, {
      type: "executing",
      userVisibleMessage: "MetaMask Agent Wallet execution is still pending; status recovery is using the retained quote handle.",
      metadata: { quoteIds: job.quoteIds },
    });
    return result(running, input.nowUnixSeconds);
  }

  if (swapStatuses.some(({ status }) => status === "REJECTED" || status === "FAILED" || status === "EXPIRED")) {
    const progress = recoveredChainProgress(job, 0, 1);
    const failed = transitionRecoveryJob(input, {
      status: "failed",
      transactionHashes: uniqueStrings([
        ...job.transactionHashes,
        ...swapStatuses.flatMap((status) => status.transactionHashes),
      ]),
      errors: ["wallet_request_failed"],
      chainExecutionTotalCount: progress.totalChainCount,
      chainExecutionCompletedCount: progress.completedChainCount,
      chainExecutionFailedCount: progress.failedChainCount,
      chainExecutionRemainingCount: progress.remainingChainCount,
    }, {
      type: "failed",
      userVisibleMessage: "MetaMask Agent Wallet reported a terminal failed status for the retained quote handle.",
      metadata: { quoteIds: job.quoteIds },
    });
    return result(failed, input.nowUnixSeconds);
  }

  if (swapStatuses.every(({ status }) => successfulStatuses.has(status))) {
    if ((job.executionAttempts?.length ?? 0) === 0) {
      return failRecoveredPostExecutionBalance(input, job, swapStatuses, {
        reasonCodes: ["post_execution_balance_unavailable"],
        chainIds: [...new Set(job.sourceChainIds)],
        operationCount: 1,
      });
    }
    const postBalanceFailure = await recoveredPostExecutionBalanceFailure(input, job, swapStatuses);
    if (postBalanceFailure) {
      return failRecoveredPostExecutionBalance(input, job, swapStatuses, postBalanceFailure);
    }
    await assertActiveRecoveryAccount(input, job);
    const recoveredGroups = recoveredExecutionGroups(job, swapStatuses);
    const progress = recoveredChainProgress(job, recoveredGroups.completedGroupCount, 0);
    const transactionHashes = uniqueStrings([
      ...job.transactionHashes,
      ...swapStatuses.flatMap((status) => status.transactionHashes),
    ]);
    const recovered = transitionRecoveryJob(input, {
      status: progress.remainingChainCount === 0 ? "completed" : "failed",
      transactionHashes,
      errors: progress.remainingChainCount === 0 ? [] : ["partial_execution_requires_fresh_preview"],
      creditedRecoveryQuoteIds: recoveredGroups.creditedQuoteIds,
      chainExecutionTotalCount: progress.totalChainCount,
      chainExecutionCompletedCount: progress.completedChainCount,
      chainExecutionFailedCount: progress.failedChainCount,
      chainExecutionRemainingCount: progress.remainingChainCount,
    }, {
      type: progress.remainingChainCount === 0 ? "completed" : "failed",
      userVisibleMessage: progress.remainingChainCount === 0
        ? "Recovered MetaMask Agent Wallet terminal status from the retained quote handle."
        : "Recovered completed Agent Wallet requests, but remaining source chains require a fresh Preview.",
      metadata: {
        quoteIds: job.quoteIds,
        transactionHashes,
        chainExecutionRemainingCount: progress.remainingChainCount,
      },
    });
    return result(recovered, input.nowUnixSeconds);
  }

  throw new SweepDustError("MetaMask Agent Wallet returned an unsupported recovery state", "INVARIANT_FAILED");
}

interface RecoveredQuoteStatus {
  quoteId: string;
  status: AgentWalletPendingRequest["status"];
  transactionHashes: HexData[];
}

interface RecoveredPostExecutionBalanceFailure {
  reasonCodes: Array<
    | "post_execution_balance_unavailable"
    | "post_execution_balance_not_reduced"
    | "post_execution_destination_balance_unavailable"
    | "post_execution_destination_balance_not_increased"
  >;
  chainIds: number[];
  operationCount: number;
}

async function recoveredPostExecutionBalanceFailure(
  input: SweepJobRecoveryInput,
  job: SweepJob,
  statuses: RecoveredQuoteStatus[],
): Promise<RecoveredPostExecutionBalanceFailure | undefined> {
  const successfulQuoteIds = new Set(
    statuses
      .filter(({ status }) => successfulStatuses.has(status))
      .map(({ quoteId }) => quoteId),
  );
  const balanceVerifiedQuoteIds = new Set(job.balanceVerifiedRecoveryQuoteIds ?? []);
  const attempts = (job.executionAttempts ?? []).filter((attempt) =>
    successfulQuoteIds.has(attempt.quoteId) &&
    !balanceVerifiedQuoteIds.has(attempt.quoteId) &&
    (
      attempt.stepType === "swap" ||
      attempt.stepType === "bridge" ||
      attempt.stepType === "gas_top_up" ||
      attempt.stepType === "native_bridge"
    )
  );
  if (attempts.length === 0) {
    return undefined;
  }

  const account = evmAddressPattern.test(job.userAccount)
    ? job.userAccount as HexAddress
    : undefined;
  const results = await mapWithBoundedConcurrency(
    attempts,
    recoveryStatusConcurrency,
    async (attempt) => {
      if (!account) {
        return {
          chainId: attempt.executionGroupChainId,
          reasonCodes: ["post_execution_balance_unavailable" as const],
        };
      }
      const reasonCodes: RecoveredPostExecutionBalanceFailure["reasonCodes"] = [];
      try {
        if (attempt.stepType === "swap" || attempt.stepType === "bridge") {
          if (!attempt.postExecutionSourceBalanceCheck) {
            reasonCodes.push("post_execution_balance_unavailable");
          } else {
            const sourceVerification = await verifyPostExecutionSourceBalance({
              account,
              check: attempt.postExecutionSourceBalanceCheck,
              ...(input.balanceReader ? { reader: input.balanceReader } : {}),
              options: input.postBalanceVerifyOptions ?? defaultRecoveryPostBalanceVerifyOptions,
            });
            if (sourceVerification.status !== "verified") {
              reasonCodes.push(sourceVerification.status === "not_reduced"
                ? "post_execution_balance_not_reduced"
                : "post_execution_balance_unavailable");
            }
          }
        }
        if (attempt.postExecutionDestinationBalanceCheck) {
          const destinationVerification = await verifyPostExecutionDestinationBalance({
            account,
            check: attempt.postExecutionDestinationBalanceCheck,
            ...(input.balanceReader ? { reader: input.balanceReader } : {}),
            options: input.postBalanceVerifyOptions ?? defaultRecoveryPostBalanceVerifyOptions,
          });
          if (destinationVerification.status !== "verified") {
            reasonCodes.push(destinationVerification.status === "not_increased"
              ? "post_execution_destination_balance_not_increased"
              : "post_execution_destination_balance_unavailable");
          }
        } else if (attempt.stepType === "gas_top_up" || attempt.stepType === "native_bridge") {
          reasonCodes.push("post_execution_destination_balance_unavailable");
        }
        return {
          chainId: attempt.executionGroupChainId,
          reasonCodes: uniqueStrings(reasonCodes),
        };
      } catch {
        return {
          chainId: attempt.executionGroupChainId,
          reasonCodes: ["post_execution_balance_unavailable" as const],
        };
      }
    },
  );
  const failures = results.filter((result) => result.reasonCodes.length > 0);
  if (failures.length === 0) {
    return undefined;
  }
  return {
    reasonCodes: uniqueStrings(failures.flatMap((failure) => failure.reasonCodes)),
    chainIds: uniqueNumbers(failures.map((failure) => failure.chainId)),
    operationCount: failures.length,
  };
}

function failRecoveredPostExecutionBalance(
  input: SweepJobRecoveryInput,
  job: SweepJob,
  statuses: RecoveredQuoteStatus[],
  failure: RecoveredPostExecutionBalanceFailure,
): SweepJobRecoveryResult {
  const progress = recoveredChainProgress(job, 0, failure.chainIds.length);
  const failed = transitionRecoveryJob(input, {
    status: "failed",
    transactionHashes: uniqueStrings([
      ...job.transactionHashes,
      ...statuses.flatMap((status) => status.transactionHashes),
    ]),
    errors: failure.reasonCodes,
    chainExecutionTotalCount: progress.totalChainCount,
    chainExecutionCompletedCount: progress.completedChainCount,
    chainExecutionFailedCount: progress.failedChainCount,
    chainExecutionRemainingCount: progress.remainingChainCount,
  }, {
    type: "failed",
    userVisibleMessage: "Recovered terminal wallet status could not be verified against post-execution balances.",
    metadata: {
      operationCount: failure.operationCount,
      chainIds: failure.chainIds,
      reasonCodes: failure.reasonCodes,
    },
  });
  return result(failed, input.nowUnixSeconds);
}

async function readRecoveredQuoteStatuses(
  input: SweepJobRecoveryInput,
  job: SweepJob,
  quoteIds: readonly string[] = job.quoteIds,
): Promise<RecoveredQuoteStatus[]> {
  return mapWithBoundedConcurrency(quoteIds, recoveryStatusConcurrency, async (quoteId) => {
    const output = await withRecoveryAccountBinding(
      input,
      job,
      () => input.agentWallet.swapStatus(quoteId),
    );
    return {
      quoteId,
      status: parseSwapStatusState(output),
      transactionHashes: parseTransactionHashes(output),
    };
  });
}

async function withRecoveryAccountBinding<T>(
  input: SweepJobRecoveryInput,
  job: SweepJob,
  operation: () => Promise<T>,
): Promise<T> {
  // These observations catch persistent drift. An external B -> A switch that
  // completes wholly between them still needs upstream owner/generation evidence.
  await assertActiveRecoveryAccount(input, job);
  let value!: T;
  try {
    value = await operation();
  } finally {
    await assertActiveRecoveryAccount(input, job);
  }
  return value;
}

async function assertActiveRecoveryAccount(
  input: SweepJobRecoveryInput,
  job: SweepJob,
): Promise<void> {
  const activeAccount = await input.agentWallet.walletAddress();
  if (activeAccount.toLowerCase() !== job.userAccount.toLowerCase()) {
    throw recoveryAccountMismatchError();
  }
}

function assertPersistedRecoveryAccount(job: SweepJob): void {
  if (!evmAddressPattern.test(job.userAccount)) {
    throw new SweepDustError(
      "Cannot safely recover a sweep without a persisted wallet account binding",
      "RECOVERY_NOT_POSSIBLE",
      { stage: "recovery_account_binding_unavailable" },
    );
  }
}

function recoveryAccountMismatchError(): SweepDustError {
  return new SweepDustError(
    "Active Agent Wallet account changed during recovery",
    "RECOVERY_NOT_POSSIBLE",
    {
      stage: "recovery_account_mismatch",
      reasonCode: "active_account_changed_during_recovery",
    },
  );
}

function safeRecoveryFailureCode(
  error: unknown,
): "active_account_changed_during_recovery" | "agent_wallet_recovery_failed" {
  return error instanceof SweepDustError &&
      error.details["reasonCode"] === "active_account_changed_during_recovery"
    ? "active_account_changed_during_recovery"
    : "agent_wallet_recovery_failed";
}

async function mapWithBoundedConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  map: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, values.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await map(values[index]!, index);
    }
  }));
  return results;
}

function recoveredExecutionGroups(
  job: SweepJob,
  statuses: RecoveredQuoteStatus[],
): { completedGroupCount: number; failedGroupCount: number; creditedQuoteIds: string[] } {
  const creditedQuoteIds = new Set(job.creditedRecoveryQuoteIds ?? []);
  const statusByQuoteId = new Map(statuses.map((status) => [status.quoteId, status]));
  const attempts = job.executionAttempts ?? [];

  if (attempts.length === 0) {
    const quoteId = job.quoteIds.length === 1 ? job.quoteIds[0] : undefined;
    if (
      quoteId &&
      !creditedQuoteIds.has(quoteId) &&
      successfulStatuses.has(statusByQuoteId.get(quoteId)?.status ?? "PENDING")
    ) {
      creditedQuoteIds.add(quoteId);
      return { completedGroupCount: 1, failedGroupCount: 0, creditedQuoteIds: [...creditedQuoteIds] };
    }
    if (quoteId && failedStatuses.has(statusByQuoteId.get(quoteId)?.status ?? "PENDING")) {
      return { completedGroupCount: 0, failedGroupCount: 1, creditedQuoteIds: [...creditedQuoteIds] };
    }
    return { completedGroupCount: 0, failedGroupCount: 0, creditedQuoteIds: [...creditedQuoteIds] };
  }

  if (job.quoteIds.some((quoteId) => !attempts.some((attempt) => attempt.quoteId === quoteId))) {
    return { completedGroupCount: 0, failedGroupCount: 0, creditedQuoteIds: [...creditedQuoteIds] };
  }

  const groups = new Map<number, { expectedStepCount: number; quoteIds: string[] }>();
  for (const attempt of attempts) {
    const group = groups.get(attempt.executionGroupChainId);
    if (group && group.expectedStepCount !== attempt.executionGroupStepCount) {
      throw new SweepDustError("Persisted recovery execution group changed", "INVARIANT_FAILED");
    }
    const current = group ?? { expectedStepCount: attempt.executionGroupStepCount, quoteIds: [] };
    current.quoteIds.push(attempt.quoteId);
    groups.set(attempt.executionGroupChainId, current);
  }

  let completedGroupCount = 0;
  let failedGroupCount = 0;
  for (const group of groups.values()) {
    if (group.quoteIds.length > group.expectedStepCount) {
      throw new SweepDustError("Persisted recovery execution group exceeds its reviewed size", "INVARIANT_FAILED");
    }
    const complete = group.quoteIds.length === group.expectedStepCount && group.quoteIds.every(
      (quoteId) => successfulStatuses.has(statusByQuoteId.get(quoteId)?.status ?? "PENDING"),
    );
    const failed = group.quoteIds.some(
      (quoteId) => failedStatuses.has(statusByQuoteId.get(quoteId)?.status ?? "PENDING"),
    );
    if (failed) {
      failedGroupCount += 1;
      continue;
    }
    if (!complete || group.quoteIds.every((quoteId) => creditedQuoteIds.has(quoteId))) {
      continue;
    }
    completedGroupCount += 1;
    for (const quoteId of group.quoteIds) {
      creditedQuoteIds.add(quoteId);
    }
  }
  return { completedGroupCount, failedGroupCount, creditedQuoteIds: [...creditedQuoteIds] };
}

function recoveredGroupsFromRequests(
  job: SweepJob,
  requests: AgentWalletPendingRequest[],
): { completedGroupCount: number; failedGroupCount: number; creditedQuoteIds: string[] } {
  const statusByPollingId = new Map(requests.map((request) => [request.pollingId, request.status]));
  const attempts = job.executionAttempts ?? [];
  const statuses: RecoveredQuoteStatus[] = attempts.flatMap((attempt) => {
    const status = attempt.pollingId ? statusByPollingId.get(attempt.pollingId) : undefined;
    return status ? [{ quoteId: attempt.quoteId, status, transactionHashes: [] }] : [];
  });
  if (statuses.length === 0 && job.quoteIds.length === 1 && requests.length === 1) {
    statuses.push({ quoteId: job.quoteIds[0]!, status: requests[0]!.status, transactionHashes: [] });
  }
  return recoveredExecutionGroups(job, statuses);
}

function requireJob(jobStore: SweepJobStore, sweepId: string): SweepJob {
  const job = jobStore.get(sweepId);
  if (!job) {
    throw new SweepDustError(`Sweep job ${sweepId} does not exist`, "INVARIANT_FAILED", {
      sweepId,
    });
  }
  return job;
}

function assertRecoverable(job: SweepJob, nowUnixSeconds?: number): void {
  if (job.quoteIds.length > 0) {
    return;
  }

  throw new SweepDustError(
    "Cannot safely recover a running sweep without a persisted MetaMask quote id.",
    "RECOVERY_NOT_POSSIBLE",
    { diagnostics: describeSweepJob(job, nowUnixSeconds ?? currentUnixSeconds()) },
  );
}

function assertSafeRecoveryIds(job: SweepJob): void {
  for (const quoteId of job.quoteIds) {
    assertSafeRecoveryId(quoteId, "quoteIds");
  }
  for (const pollingId of job.pollingIds) {
    assertSafeRecoveryId(pollingId, "pollingIds");
  }
}

function assertSafeRecoveryId(value: string, field: "quoteIds" | "pollingIds"): void {
  assertSafeAgentWalletId(value, field);
}

function sanitizeWatchedRequest(
  request: AgentWalletPendingRequest,
  expectedPollingId: string,
): AgentWalletPendingRequest {
  if (!request.pollingId) {
    throw new SweepDustError("MetaMask Agent Wallet recovery output did not include polling id", "AGENT_WALLET_PARSE_FAILED");
  }
  assertSafeAgentWalletId(request.pollingId, "pollingId");
  if (request.pollingId !== expectedPollingId) {
    throw new SweepDustError("MetaMask Agent Wallet returned a mismatched polling id during recovery.", "INVARIANT_FAILED");
  }
  if (!allRequestStatuses.has(request.status)) {
    throw new SweepDustError("MetaMask Agent Wallet returned an unsupported request status during recovery.", "INVARIANT_FAILED");
  }
  return {
    ...request,
    intent: safeRecoveryIntent(request.intent),
  };
}

function safeRecoveryIntent(intent: string): string {
  return containsUnsafeLogText(intent) || containsAgentWalletIdentifierText(intent)
    ? "[redacted]"
    : intent.replace(/\s+/g, " ").trim().slice(0, 300);
}

function result(job: SweepJob, nowUnixSeconds?: number): SweepJobRecoveryResult {
  return {
    job,
    diagnostics: describeSweepJob(job, nowUnixSeconds ?? currentUnixSeconds()),
  };
}

function currentUnixSeconds(): number {
  return Math.floor(Date.now() / 1_000);
}

function recoveredChainProgress(job: SweepJob, completedGroupCount: number, failedGroupCount: number): {
  totalChainCount: number;
  completedChainCount: number;
  failedChainCount: number;
  remainingChainCount: number;
} {
  const totalChainCount = job.chainExecutionTotalCount ?? job.sourceChainIds.length;
  const currentFailedCount = job.chainExecutionFailedCount ?? 0;
  const currentCompletedCount = job.chainExecutionCompletedCount ?? 0;
  const currentRemainingCount = Math.max(0, totalChainCount - currentCompletedCount - currentFailedCount);
  const completedChainCount = Math.min(
    totalChainCount - currentFailedCount,
    currentCompletedCount + Math.min(currentRemainingCount, completedGroupCount),
  );
  const remainingAfterCompleted = Math.max(
    0,
    totalChainCount - completedChainCount - currentFailedCount,
  );
  const failedChainCount = Math.min(
    totalChainCount - completedChainCount,
    currentFailedCount + Math.min(remainingAfterCompleted, failedGroupCount),
  );
  const remainingChainCount = Math.max(0, totalChainCount - completedChainCount - failedChainCount);
  return {
    totalChainCount,
    completedChainCount,
    failedChainCount,
    remainingChainCount,
  };
}

function uniqueStrings<T extends string>(values: T[]): T[] {
  return [...new Set(values)];
}

function uniqueNumbers(values: number[]): number[] {
  return [...new Set(values)];
}

const evmAddressPattern = /^0x[a-fA-F0-9]{40}$/u;
const defaultRecoveryPostBalanceVerifyOptions: PostExecutionSourceBalanceVerifyOptions = {
  maxAttempts: 3,
  delayMs: 2_000,
};
