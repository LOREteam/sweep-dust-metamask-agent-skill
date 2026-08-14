import { performance } from "node:perf_hooks";

import type { AgentWalletExecuteBinding, AgentWalletExecutionGateway } from "../agentWallet/gateway.js";
import {
  CommandCancelledError,
  CommandPreSpawnRejectedError,
  CommandQueueDeadlineExceededError,
} from "../agentWallet/commandRunner.js";
import { assertSafeAgentWalletId } from "../agentWallet/idValidation.js";
import {
  addUniqueTransactionHashes,
  parseSwapStatusState,
} from "../agentWallet/swapStatusParser.js";
import {
  classifyAgentWalletExecutionFailure,
  insufficientNativeGasCode,
} from "../agentWallet/failureClassifier.js";
import { SweepDustError } from "../domain/errors.js";
import { parseUint256DecimalString } from "../domain/decimal.js";
import type {
  AgentWalletPendingRequest,
  HexData,
  NativeBalance,
  SweepAssetExecutionOutcome,
  SkipReason,
  SweepExecutionResult,
  SweepPlan,
  SweepStep,
} from "../domain/types.js";
import { compareDecimalStrings } from "../planner/profitability.js";
import { buildSweepExecutionGroups } from "../planner/planner.js";
import { assertPolicyActive } from "../policy/policyValidator.js";
import { containsAgentWalletIdentifierText, containsUnsafeLogText } from "../security/redaction.js";
import { executionPlanBindingHash } from "../security/previewIntent.js";
import type { StatusStore } from "../status/statusStore.js";
import { validateExecutableSweepPlan } from "./executionPlanValidator.js";
import {
  capturePostExecutionDestinationBalance,
  postExecutionSourceBalanceCheck,
  type PostExecutionDestinationBalanceCheck,
  type PostExecutionNativeBalanceReader,
  type PostExecutionSourceBalanceCheck,
} from "./postExecutionBalanceVerifier.js";

type RequestStatus = AgentWalletPendingRequest["status"];
const safeExecutionError = "agent_wallet_execution_failed";
const nativeGasTopUpNotReady = "native_gas_top_up_not_ready";
const nativeConsolidationNotReady = "native_consolidation_not_ready";
const destinationBalanceBaselineUnavailable = "destination_balance_baseline_unavailable";
const executorPlanBindingSecret = "sweep-dust-executor-plan-binding-v1";
const stepLocalPreSubmitFailureChecks: ReadonlySet<string> = new Set([
  "fresh_token_balance",
  "fresh_token_risk",
  "fresh_fee_token",
  "fresh_native_network_fee",
  "fresh_profitability",
  "fresh_native_balance",
]);

export interface NativeGasReadinessScanner {
  scanNativeBalances?(
    account: SweepPlan["policy"]["userAccount"],
    chainIds: number[],
  ): Promise<NativeBalance[]>;
}

export interface NativeGasReadinessWaitOptions {
  nativeGasReadinessMaxAttempts?: number;
  nativeGasReadinessDelayMs?: number;
  sleep?: (delayMs: number) => Promise<void>;
  nowMs?: () => number;
}

export interface SweepExecutionCheckpoint {
  phase: "before_submit" | "submitted";
  stepType: SweepStep["type"];
  quoteId: string;
  quoteExpiresAtUnixSeconds: number;
  executionGroupChainId: number;
  executionGroupStepCount: number;
  postExecutionSourceBalanceCheck?: PostExecutionSourceBalanceCheck;
  postExecutionDestinationBalanceCheck?: PostExecutionDestinationBalanceCheck;
  pollingId?: string;
  requestStatus?: RequestStatus;
}

export interface SweepExecutionBalanceOptions {
  requireDestinationNativeBalanceBaseline?: boolean;
  destinationNativeBalanceReader?: PostExecutionNativeBalanceReader;
}

export type SweepExecutionCheckpointSink = (
  checkpoint: SweepExecutionCheckpoint,
) => void | Promise<void>;

export interface SweepExecutionPreSubmitContext {
  sweepId: string;
  plan: SweepPlan;
  step: SweepStep;
  stepIndex: number;
}

export type SweepExecutionPreSubmitHook = (
  context: SweepExecutionPreSubmitContext,
) => void | Promise<void>;

export class SweepExecutor {
  constructor(
    private readonly agentWallet: AgentWalletExecutionGateway,
    private readonly statusStore: StatusStore,
    private readonly nativeGasReadinessScanner?: NativeGasReadinessScanner,
    private readonly nativeGasReadinessWaitOptions: NativeGasReadinessWaitOptions = {},
    private readonly checkpointSink?: SweepExecutionCheckpointSink,
    private readonly executionBalanceOptions: SweepExecutionBalanceOptions = {},
    private readonly preSubmitHook?: SweepExecutionPreSubmitHook,
    private readonly terminalAuditMode: "executor" | "coordinator" = "executor",
  ) {}

  async execute(
    sweepId: string,
    plan: SweepPlan,
    nowUnixSeconds: number,
    waitForMfa: boolean,
    executeBinding: AgentWalletExecuteBinding,
  ): Promise<SweepExecutionResult> {
    assertPolicyActive(plan.policy, nowUnixSeconds);
    const nowMs = this.nativeGasReadinessWaitOptions.nowMs ?? monotonicNowMilliseconds;
    const executionStartedAtMs = nowMs();
    const currentExecutionUnixSeconds = (): number => nowUnixSeconds + Math.floor(
      Math.max(0, nowMs() - executionStartedAtMs) / 1_000,
    );

    const agentWalletQuoteIds: string[] = [];
    const pollingIds: string[] = [];
    const transactionHashes: HexData[] = [];
    const errors: string[] = [];
    const completedQuoteIds: string[] = [];
    const assetOutcomes = skippedAssetOutcomes(plan.skipped);
    let executionGroupTotalCount = 0;
    let executionGroupCompletedCount = 0;
    let executionGroupFailedCount = 0;
    let submissionStateUncertain = false;
    let hasStepLocalPreSubmitFailure = false;

    const currentResult = (
      status: SweepExecutionResult["status"],
      executionStateUncertain = false,
    ): SweepExecutionResult => executionResult(status, plan.skipped, {
      transactionHashes,
      agentWalletQuoteIds,
      completedAgentWalletQuoteIds: completedQuoteIds,
      pollingIds,
      errors,
      assetOutcomes,
      executionStateUncertain,
      executionGroupTotalCount,
      executionGroupCompletedCount,
      executionGroupFailedCount,
      executionGroupRemainingCount: Math.max(
        0,
        executionGroupTotalCount - executionGroupCompletedCount - executionGroupFailedCount,
      ),
    });

    try {
      validateExecutableSweepPlan(plan, nowUnixSeconds, executeBinding);
      const reviewedExecutionPlanHash = executionPlanBindingHash(plan, executorPlanBindingSecret);
      const executionGroups = buildSweepExecutionGroups(plan);
      executionGroupTotalCount = executionGroups.length;

      for (const executionGroup of executionGroups) {
        let executionGroupFailed = false;
        for (const stepIndex of executionGroup.stepIndexes) {
          const step = plan.steps[stepIndex];
          if (!step) {
            throw new SweepDustError("Executable step has no recovery execution group", "INVARIANT_FAILED");
          }
        const currentUnixSeconds = currentExecutionUnixSeconds();
        assertPolicyActive(plan.policy, currentUnixSeconds);
        if (step.quote.expiresAtUnixSeconds <= currentUnixSeconds) {
          const quoteExpired = new SweepDustError("Executable quote expired before submission", "POLICY_EXPIRED");
          const safeError = safeExecutionFailureCode(quoteExpired);
          errors.push(safeError);
          assetOutcomes.push(failedStepOutcome(step, safeError));
          this.logExecutionFailed(sweepId, safeError);
          executionGroupFailed = true;
          break;
        }
        const quoteId = step.quote.agentWalletQuoteId;
        const sourceBalanceCheck = postExecutionSourceBalanceCheck(step);
        let destinationBalanceCheck: PostExecutionDestinationBalanceCheck | undefined;
        if (this.executionBalanceOptions.requireDestinationNativeBalanceBaseline) {
          const destinationBalanceReader =
            this.executionBalanceOptions.destinationNativeBalanceReader ?? this.nativeGasReadinessScanner;
          const destinationCapture = await capturePostExecutionDestinationBalance({
            account: plan.policy.userAccount,
            step,
            ...(destinationBalanceReader ? { reader: destinationBalanceReader } : {}),
          });
          if (destinationCapture.status === "unavailable") {
            errors.push(destinationBalanceBaselineUnavailable);
            assetOutcomes.push(failedStepOutcome(step, destinationBalanceBaselineUnavailable));
            this.statusStore.addEvent(
              sweepId,
              "failed",
              "Destination balance baseline is unavailable before execution",
              { error: destinationBalanceBaselineUnavailable },
            );
            executionGroupFailed = true;
            break;
          }
          destinationBalanceCheck = destinationCapture.status === "captured"
            ? destinationCapture.check
            : undefined;
        }
        const outcome = submittedStepOutcome(step);
        assetOutcomes.push(outcome);
        this.statusStore.addEvent(
          sweepId,
          "executing",
          `Executing ${step.type} quote`,
          stepMetadata(step),
        );
        await this.checkpoint({
          phase: "before_submit",
          stepType: step.type,
          quoteId,
          quoteExpiresAtUnixSeconds: step.quote.expiresAtUnixSeconds,
          executionGroupChainId: executionGroup.sourceChainId,
          executionGroupStepCount: executionGroup.stepCount,
          ...(sourceBalanceCheck ? { postExecutionSourceBalanceCheck: sourceBalanceCheck } : {}),
          ...(destinationBalanceCheck
            ? { postExecutionDestinationBalanceCheck: destinationBalanceCheck }
            : {}),
        });

        const submissionUnixSeconds = currentExecutionUnixSeconds();
        assertPolicyActive(plan.policy, submissionUnixSeconds);
        if (step.quote.expiresAtUnixSeconds <= submissionUnixSeconds) {
          const quoteExpired = new SweepDustError("Executable quote expired before submission", "POLICY_EXPIRED");
          const safeError = safeExecutionFailureCode(quoteExpired);
          errors.push(safeError);
          assetOutcomes.push(failedStepOutcome(step, safeError));
          this.logExecutionFailed(sweepId, safeError);
          executionGroupFailed = true;
          break;
        }
        const activeWalletAddress = await this.agentWallet.walletAddress();
        if (activeWalletAddress.toLowerCase() !== executeBinding.userAccount.toLowerCase()) {
          throw new SweepDustError(
            "Active Agent Wallet account changed before submission",
            "INVARIANT_FAILED",
            { check: "activeWalletBeforeSubmission" },
          );
        }
        const finalSubmissionUnixSeconds = currentExecutionUnixSeconds();
        assertPolicyActive(plan.policy, finalSubmissionUnixSeconds);
        if (step.quote.expiresAtUnixSeconds <= finalSubmissionUnixSeconds) {
          const quoteExpired = new SweepDustError("Executable quote expired before submission", "POLICY_EXPIRED");
          const safeError = safeExecutionFailureCode(quoteExpired);
          errors.push(safeError);
          assetOutcomes.push(failedStepOutcome(step, safeError));
          this.logExecutionFailed(sweepId, safeError);
          executionGroupFailed = true;
          break;
        }
        try {
          await this.preSubmitHook?.({
            sweepId,
            plan,
            step,
            stepIndex,
          });
        } catch (error) {
          const safeError = safeExecutionFailureCode(error);
          errors.push(safeError);
          this.logExecutionFailed(sweepId, safeError, quoteId);
          markOutcome(outcome, "failed", safeError);
          if (isStepLocalPreSubmitFailure(error)) {
            hasStepLocalPreSubmitFailure = true;
            executionGroupFailed = true;
            break;
          }
          executionGroupFailedCount += 1;
          return currentResult(failureStatus(completedQuoteIds));
        }
        const activeWalletAddressBeforeExecute = await this.agentWallet.walletAddress();
        if (activeWalletAddressBeforeExecute.toLowerCase() !== plan.policy.userAccount.toLowerCase()) {
          throw new SweepDustError(
            "Active Agent Wallet account changed before submission",
            "INVARIANT_FAILED",
            { check: "activeWalletImmediatelyBeforeExecute" },
          );
        }
        const immediateSubmissionUnixSeconds = currentExecutionUnixSeconds();
        try {
          assertPolicyActive(plan.policy, immediateSubmissionUnixSeconds);
        } catch (error) {
          const safeError = safeExecutionFailureCode(error);
          errors.push(safeError);
          markOutcome(outcome, "failed", safeError);
          this.logExecutionFailed(sweepId, safeError);
          executionGroupFailed = true;
          break;
        }
        if (step.quote.expiresAtUnixSeconds <= immediateSubmissionUnixSeconds) {
          const quoteExpired = new SweepDustError("Executable quote expired before submission", "POLICY_EXPIRED");
          const safeError = safeExecutionFailureCode(quoteExpired);
          errors.push(safeError);
          markOutcome(outcome, "failed", safeError);
          this.logExecutionFailed(sweepId, safeError);
          executionGroupFailed = true;
          break;
        }
        validateExecutableSweepPlan(plan, immediateSubmissionUnixSeconds, executeBinding);
        if (executionPlanBindingHash(plan, executorPlanBindingSecret) !== reviewedExecutionPlanHash) {
          throw new SweepDustError(
            "Executable plan changed after the pre-submit hook",
            "EXECUTION_FAILED",
            { validation: "execution-plan", check: "execute_binding" },
          );
        }
        const assertAuthoritativePreSpawnState = async (): Promise<void> => {
          const queuedSubmissionUnixSeconds = currentExecutionUnixSeconds();
          assertPolicyActive(plan.policy, queuedSubmissionUnixSeconds);
          if (step.quote.expiresAtUnixSeconds <= queuedSubmissionUnixSeconds) {
            throw new SweepDustError("Executable quote expired while queued", "POLICY_EXPIRED", {
              check: "quote_expiry",
            });
          }
          await this.preSubmitHook?.({
            sweepId,
            plan,
            step,
            stepIndex,
          });
          const queuedWalletAddress = await this.agentWallet.walletAddress();
          if (queuedWalletAddress.toLowerCase() !== executeBinding.userAccount.toLowerCase()) {
            throw new SweepDustError(
              "Active Agent Wallet account changed while execution was queued",
              "INVARIANT_FAILED",
              { check: "activeWalletAfterQueue" },
            );
          }
          const finalQueuedSubmissionUnixSeconds = currentExecutionUnixSeconds();
          assertPolicyActive(plan.policy, finalQueuedSubmissionUnixSeconds);
          if (step.quote.expiresAtUnixSeconds <= finalQueuedSubmissionUnixSeconds) {
            throw new SweepDustError("Executable quote expired while queued", "POLICY_EXPIRED", {
              check: "quote_expiry",
            });
          }
          validateExecutableSweepPlan(plan, finalQueuedSubmissionUnixSeconds, executeBinding);
          if (executionPlanBindingHash(plan, executorPlanBindingSecret) !== reviewedExecutionPlanHash) {
            throw new SweepDustError(
              "Executable plan changed while execution was queued",
              "EXECUTION_FAILED",
              { validation: "execution-plan", check: "execute_binding" },
            );
          }
        };
        submissionStateUncertain = true;
        let pending: AgentWalletPendingRequest;
        try {
          pending = await this.agentWallet.executeQuote(quoteId, executeBinding, {
            assertCanExecute: assertAuthoritativePreSpawnState,
            queueDeadlineUnixMilliseconds: Math.min(
              plan.policy.expiry.validUntilUnixSeconds,
              step.quote.expiresAtUnixSeconds,
            ) * 1_000,
          });
        } catch (error) {
          if (isKnownByokUnlockFailure(error) || isProvablePreSpawnFailure(error)) {
            submissionStateUncertain = false;
          }
          const safeError = safeExecutionFailureCode(error);
          errors.push(safeError);
          this.logExecutionFailed(sweepId, safeError, quoteId);
          markOutcome(outcome, "failed", safeError);
          return currentResult(failureStatus(completedQuoteIds), submissionStateUncertain);
        }
        agentWalletQuoteIds.push(quoteId);

        if (pending.pollingId) {
          assertSafeExecutorPollingId(pending.pollingId);
          pollingIds.push(pending.pollingId);
        }
        const checkpointSubmittedRequest = (request: AgentWalletPendingRequest) => this.checkpoint({
          phase: "submitted",
          stepType: step.type,
          quoteId,
          quoteExpiresAtUnixSeconds: step.quote.expiresAtUnixSeconds,
          executionGroupChainId: executionGroup.sourceChainId,
          executionGroupStepCount: executionGroup.stepCount,
          ...(sourceBalanceCheck ? { postExecutionSourceBalanceCheck: sourceBalanceCheck } : {}),
          ...(destinationBalanceCheck
            ? { postExecutionDestinationBalanceCheck: destinationBalanceCheck }
            : {}),
          ...(request.pollingId ? { pollingId: request.pollingId } : {}),
          requestStatus: request.status,
        });
        await checkpointSubmittedRequest(pending);

        // Defense in depth only: an external B -> A switch completed before this
        // read remains undetectable until the CLI returns owner-bound submission evidence.
        const activeWalletAddressAfterExecute = await this.agentWallet.walletAddress();
        if (activeWalletAddressAfterExecute.toLowerCase() !== plan.policy.userAccount.toLowerCase()) {
          const safeError = "submission_state_unknown";
          errors.push(safeError);
          markOutcome(outcome, "failed", safeError);
          this.logExecutionFailed(sweepId, safeError, quoteId);
          return currentResult(failureStatus(completedQuoteIds), true);
        }

        if (isSuccessfulRequestStatus(pending.status)) {
          const paused = await this.recordCompletedStepOrPause({
            sweepId,
            plan,
            step,
            quoteId,
            transactionHashes,
            completedQuoteIds,
            agentWalletQuoteIds,
            pollingIds,
            errors,
          });
          submissionStateUncertain = false;
          markOutcome(outcome, "completed");
          if (paused) {
            return currentResult("partially_completed");
          }
          continue;
        }

        if (isFailedRequestStatus(pending.status)) {
          submissionStateUncertain = false;
          errors.push(safeExecutionError);
          this.logExecutionFailed(sweepId, safeExecutionError, quoteId, pending.pollingId);
          markOutcome(outcome, "failed", "agent_wallet_execution_failed");
          executionGroupFailed = true;
          break;
        }

        if (pending.status === "AWAITING_MFA") {
          const pendingIntent = safeIntentText(pending.intent);
          this.statusStore.addEvent(
            sweepId,
            "awaiting_mfa",
            `Awaiting MFA approval: ${pendingIntent}`,
            {
              quoteId,
              pollingId: pending.pollingId,
              intent: pendingIntent,
            },
          );

          if (!pending.pollingId) {
            const message = "Missing polling id for MFA request";
            errors.push(message);
            this.logExecutionFailed(sweepId, message, quoteId);
            markOutcome(outcome, "failed", "agent_wallet_mfa_not_emitted");
            return currentResult(failureStatus(completedQuoteIds), true);
          }

          if (!waitForMfa) {
            submissionStateUncertain = false;
            return currentResult("partially_completed");
          }

          const pollingId = pending.pollingId;
          submissionStateUncertain = true;
          const watched = normalizeWatchedRequest(
            await (this.agentWallet.watchRequest(pollingId) as Promise<unknown>),
            pollingId,
          );
          submissionStateUncertain = false;
          if (!watched.pollingId) {
            throw new SweepDustError("MetaMask Agent Wallet watch output did not include polling id", "AGENT_WALLET_PARSE_FAILED");
          }
          assertSafeExecutorPollingId(watched.pollingId);
          await checkpointSubmittedRequest(watched);
          const watchedResult = handleWatchedStatus(watched, completedQuoteIds);
          if (watchedResult.error) {
            submissionStateUncertain = false;
            errors.push(safeExecutionError);
            this.logExecutionFailed(sweepId, safeExecutionError, quoteId, pending.pollingId);
            markOutcome(outcome, "failed", "agent_wallet_execution_failed");
            executionGroupFailed = true;
            break;
          }

          if (watchedResult.status === "partially_completed") {
            this.statusStore.addEvent(
              sweepId,
              watched.status === "AWAITING_MFA" ? "awaiting_mfa" : "executing",
              `Agent Wallet request is still ${watched.status}`,
              {
                quoteId,
                pollingId: pending.pollingId,
                status: watched.status,
                intent: safeIntentText(watched.intent),
              },
            );
            submissionStateUncertain = false;
            return currentResult("partially_completed");
          }

          submissionStateUncertain = true;
          const paused = await this.recordCompletedStepOrPause({
            sweepId,
            plan,
            step,
            quoteId,
            transactionHashes,
            completedQuoteIds,
            agentWalletQuoteIds,
            pollingIds,
            errors,
          });
          submissionStateUncertain = false;
          markOutcome(outcome, "completed");
          if (paused) {
            return currentResult("partially_completed");
          }
          continue;
        }

        if (pending.status === "PENDING" || pending.status === "BROADCASTED" || pending.status === "APPROVED") {
          if (pending.pollingId && waitForMfa) {
            const pollingId = pending.pollingId;
            submissionStateUncertain = true;
            const watched = normalizeWatchedRequest(
              await (this.agentWallet.watchRequest(pollingId) as Promise<unknown>),
              pollingId,
            );
            submissionStateUncertain = false;
            if (!watched.pollingId) {
              throw new SweepDustError("MetaMask Agent Wallet watch output did not include polling id", "AGENT_WALLET_PARSE_FAILED");
            }
            assertSafeExecutorPollingId(watched.pollingId);
            await checkpointSubmittedRequest(watched);
            const watchedResult = handleWatchedStatus(watched, completedQuoteIds);
            if (watchedResult.error) {
              submissionStateUncertain = false;
            errors.push(safeExecutionError);
            this.logExecutionFailed(sweepId, safeExecutionError, quoteId, pending.pollingId);
            markOutcome(outcome, "failed", "agent_wallet_execution_failed");
            executionGroupFailed = true;
            break;
          }

            if (watchedResult.status === "partially_completed") {
              this.statusStore.addEvent(
                sweepId,
                watched.status === "AWAITING_MFA" ? "awaiting_mfa" : "executing",
                `Agent Wallet request is still ${watched.status}`,
                {
                  quoteId,
                  pollingId: pending.pollingId,
                  status: watched.status,
                  intent: safeIntentText(watched.intent),
                },
              );
              submissionStateUncertain = false;
              return currentResult("partially_completed");
            }

            submissionStateUncertain = true;
            const paused = await this.recordCompletedStepOrPause({
              sweepId,
              plan,
              step,
              quoteId,
              transactionHashes,
              completedQuoteIds,
              agentWalletQuoteIds,
              pollingIds,
              errors,
            });
            submissionStateUncertain = false;
            markOutcome(outcome, "completed");
            if (paused) {
              return currentResult("partially_completed");
            }
            continue;
          }

          this.statusStore.addEvent(
            sweepId,
            "executing",
            "Agent Wallet request is still pending",
            {
              quoteId,
              pollingId: pending.pollingId,
              status: pending.status,
              intent: safeIntentText(pending.intent),
            },
          );
          submissionStateUncertain = false;
          return currentResult("partially_completed");
        }
        }

        if (executionGroupFailed) {
          executionGroupFailedCount += 1;
        } else {
          executionGroupCompletedCount += 1;
        }
      }
    } catch (error) {
      const safeError = safeExecutionFailureCode(error);
      errors.push(safeError);
      this.logExecutionFailed(sweepId, safeError);

      return currentResult(failureStatus(completedQuoteIds), submissionStateUncertain);
    }

    if (executionGroupFailedCount > 0) {
      if (this.terminalAuditMode === "executor") {
        this.statusStore.addEvent(sweepId, "failed", "Sweep execution finished with failed source networks", {
          completedSourceNetworkCount: executionGroupCompletedCount,
          failedSourceNetworkCount: executionGroupFailedCount,
        });
      }
      return currentResult(
        executionGroupCompletedCount > 0 || (hasStepLocalPreSubmitFailure && completedQuoteIds.length > 0)
          ? "partially_completed"
          : "failed",
      );
    }

    if (this.terminalAuditMode === "executor") {
      try {
        this.statusStore.addEvent(sweepId, "completed", "Sweep execution completed", {
          agentWalletQuoteIds,
          pollingIds,
          transactionHashes,
        });
      } catch {
        errors.push("audit_persistence_failed");
      }
    }

    return currentResult("completed");
  }

  private async checkpoint(checkpoint: SweepExecutionCheckpoint): Promise<void> {
    await this.checkpointSink?.(checkpoint);
  }

  private logExecutionFailed(
    sweepId: string,
    error: string,
    quoteId?: string,
    pollingId?: string,
  ): void {
    this.statusStore.addEvent(sweepId, "failed", "MetaMask Agent Wallet execution failed", {
      error,
      ...(quoteId ? { quoteId } : {}),
      ...(pollingId ? { pollingId } : {}),
    });
  }

  private async recordCompletedStepOrPause({
    sweepId,
    plan,
    step,
    quoteId,
    transactionHashes,
    completedQuoteIds,
    agentWalletQuoteIds,
    pollingIds,
    errors,
  }: {
    sweepId: string;
    plan: SweepPlan;
    step: SweepStep;
    quoteId: string;
    transactionHashes: HexData[];
    completedQuoteIds: string[];
    agentWalletQuoteIds: string[];
    pollingIds: string[];
    errors: string[];
  }): Promise<boolean> {
    const swapStatusOutput = await this.agentWallet.swapStatus(quoteId);
    const terminalStatus = parseSwapStatusState(swapStatusOutput);
    if (!isSuccessfulRequestStatus(terminalStatus)) {
      throw new SweepDustError(
        "MetaMask Agent Wallet swap status was not terminal success",
        "EXECUTION_FAILED",
        { status: terminalStatus },
      );
    }
    addUniqueTransactionHashes(transactionHashes, swapStatusOutput);
    completedQuoteIds.push(quoteId);

    if (step.type === "swap" && step.routeRole === "source_native_consolidation") {
      const bridge = pendingConsolidationBridge(plan, step);
      if (!bridge) {
        return false;
      }
      const ready = await this.nativeConsolidationBridgeReady(sweepId, plan, bridge);
      if (ready) {
        return false;
      }
      errors.push(nativeConsolidationNotReady);
      this.statusStore.addEvent(
        sweepId,
        "executing",
        "Source-native consolidation output is not ready for its reviewed bridge",
        { sourceChainId: bridge.sourceChainId, destinationChainId: bridge.destinationChainId },
      );
      return true;
    }

    if (step.type !== "gas_top_up") {
      return false;
    }

    const readiness = await this.nativeGasTopUpReady(sweepId, plan, step);
    if (readiness.ready) {
      return false;
    }

    errors.push(nativeGasTopUpNotReady);
    this.statusStore.addEvent(
      sweepId,
      "executing",
      "Native gas top-up is not ready on the target chain yet",
      {
        targetChainId: step.destinationChainId,
        requiredUsdValue: readiness.requiredUsdValue,
        currentUsdValue: readiness.currentUsdValue,
      },
    );

    return true;
  }

  private async nativeConsolidationBridgeReady(
    sweepId: string,
    plan: SweepPlan,
    bridge: Extract<SweepStep, { type: "native_bridge" }>,
  ): Promise<boolean> {
    const scanNativeBalances = this.nativeGasReadinessScanner?.scanNativeBalances;
    if (!scanNativeBalances) {
      return false;
    }
    const maxAttempts = positiveIntegerOrDefault(
      this.nativeGasReadinessWaitOptions.nativeGasReadinessMaxAttempts,
      1,
    );
    const delayMs = nonNegativeIntegerOrDefault(
      this.nativeGasReadinessWaitOptions.nativeGasReadinessDelayMs,
      0,
    );
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const balances = await scanNativeBalances(plan.policy.userAccount, [bridge.sourceChainId]);
        const current = balances.find((balance) => balance.chainId === bridge.sourceChainId);
        const currentRaw = current?.amountRaw === undefined
          ? undefined
          : parseUint256DecimalString(current.amountRaw);
        const ready = currentRaw !== undefined
          ? currentRaw >= bridge.quote.sellAmountRaw
          : current !== undefined && compareDecimalStrings(current.amount, bridge.amountHuman) >= 0;
        if (ready) {
          return true;
        }
      } catch {
        // A bounded retry may recover a delayed balance read; no raw diagnostics leave the executor.
      }
      if (attempt < maxAttempts) {
        this.statusStore.addEvent(
          sweepId,
          "executing",
          "Waiting for source-native consolidation output",
          {
            sourceChainId: bridge.sourceChainId,
            destinationChainId: bridge.destinationChainId,
            attempt,
            maxAttempts,
            delayMs,
          },
        );
        if (delayMs > 0) {
          await (this.nativeGasReadinessWaitOptions.sleep ?? sleep)(delayMs);
        }
      }
    }
    return false;
  }

  private async nativeGasTopUpReady(
    sweepId: string,
    plan: SweepPlan,
    step: Extract<SweepStep, { type: "gas_top_up" }>,
  ): Promise<{ ready: true } | { ready: false; requiredUsdValue: string; currentUsdValue: string }> {
    const requiredUsdValue = step.targetReserveUsd ?? step.estimatedUsdValue;
    if (!this.nativeGasReadinessScanner?.scanNativeBalances) {
      return { ready: false, requiredUsdValue, currentUsdValue: "unknown" };
    }

    const maxAttempts = positiveIntegerOrDefault(
      this.nativeGasReadinessWaitOptions.nativeGasReadinessMaxAttempts,
      1,
    );
    const delayMs = nonNegativeIntegerOrDefault(
      this.nativeGasReadinessWaitOptions.nativeGasReadinessDelayMs,
      0,
    );
    let lastNotReady: { ready: false; requiredUsdValue: string; currentUsdValue: string } = {
      ready: false,
      requiredUsdValue,
      currentUsdValue: "unknown",
    };

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const readiness = await this.readNativeGasTopUpReady(plan, step, requiredUsdValue);
      if (readiness.ready) {
        return readiness;
      }
      lastNotReady = readiness;
      if (attempt < maxAttempts) {
        this.statusStore.addEvent(
          sweepId,
          "executing",
          "Waiting for native gas top-up on the target chain",
          {
            sourceChainId: step.sourceChainId,
            targetChainId: step.destinationChainId,
            attempt,
            maxAttempts,
            delayMs,
            requiredUsdValue: readiness.requiredUsdValue,
            currentUsdValue: readiness.currentUsdValue,
          },
        );
        if (delayMs > 0) {
          await (this.nativeGasReadinessWaitOptions.sleep ?? sleep)(delayMs);
        }
      }
    }

    return lastNotReady;
  }

  private async readNativeGasTopUpReady(
    plan: SweepPlan,
    step: Extract<SweepStep, { type: "gas_top_up" }>,
    requiredUsdValue: string,
  ): Promise<{ ready: true } | { ready: false; requiredUsdValue: string; currentUsdValue: string }> {
    const scanNativeBalances = this.nativeGasReadinessScanner?.scanNativeBalances;
    if (!scanNativeBalances) {
      return { ready: false, requiredUsdValue, currentUsdValue: "unknown" };
    }

    try {
      const balances = await scanNativeBalances(
        plan.policy.userAccount,
        [step.destinationChainId],
      );
      const currentUsdValue = balances.find((balance) => balance.chainId === step.destinationChainId)?.usdValue ?? "0";
      return compareDecimalStrings(currentUsdValue, requiredUsdValue) >= 0
        ? { ready: true }
        : { ready: false, requiredUsdValue, currentUsdValue };
    } catch {
      return { ready: false, requiredUsdValue, currentUsdValue: "unknown" };
    }
  }
}

function pendingConsolidationBridge(
  plan: SweepPlan,
  completedSwap: Extract<SweepStep, { type: "swap" }>,
): Extract<SweepStep, { type: "native_bridge" }> | undefined {
  const completedIndex = plan.steps.indexOf(completedSwap);
  if (completedIndex < 0) {
    return undefined;
  }
  const bridgeIndex = plan.steps.findIndex((step, index) =>
    index > completedIndex &&
    step.type === "native_bridge" &&
    step.routeRole === "source_native_consolidation" &&
    step.sourceChainId === completedSwap.chainId
  );
  if (bridgeIndex < 0) {
    return undefined;
  }
  const anotherSwapBeforeBridge = plan.steps.some((step, index) =>
    index > completedIndex &&
    index < bridgeIndex &&
    step.type === "swap" &&
    step.routeRole === "source_native_consolidation" &&
    step.chainId === completedSwap.chainId
  );
  return anotherSwapBeforeBridge
    ? undefined
    : plan.steps[bridgeIndex] as Extract<SweepStep, { type: "native_bridge" }>;
}

function positiveIntegerOrDefault(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : fallback;
}

function nonNegativeIntegerOrDefault(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value >= 0 ? value : fallback;
}

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

function monotonicNowMilliseconds(): number {
  return performance.now();
}

function assertSafeExecutorPollingId(pollingId: string): void {
  try {
    assertSafeAgentWalletId(pollingId, "pollingId");
  } catch {
    throw new SweepDustError("Unsafe Agent Wallet polling id returned by execution gateway", "EXECUTION_FAILED", {
      validation: "agent-wallet-polling-id",
    });
  }
}

function executionResult(
  status: SweepExecutionResult["status"],
  skipped: SkipReason[],
  collected: Pick<SweepExecutionResult, "agentWalletQuoteIds" | "pollingIds" | "errors"> &
    Partial<Pick<SweepExecutionResult,
      "transactionHashes" |
      "completedAgentWalletQuoteIds" |
      "assetOutcomes" |
      "executionStateUncertain" |
      "executionGroupTotalCount" |
      "executionGroupCompletedCount" |
      "executionGroupFailedCount" |
      "executionGroupRemainingCount"
    >>,
): SweepExecutionResult {
  return {
    status,
    transactionHashes: [...(collected.transactionHashes ?? [])],
    userOperationHashes: [],
    agentWalletQuoteIds: [...collected.agentWalletQuoteIds],
    ...(collected.completedAgentWalletQuoteIds
      ? { completedAgentWalletQuoteIds: [...collected.completedAgentWalletQuoteIds] }
      : {}),
    pollingIds: [...collected.pollingIds],
    ...(collected.assetOutcomes ? { assetOutcomes: collected.assetOutcomes.map((outcome) => ({ ...outcome })) } : {}),
    skipped,
    errors: [...collected.errors],
    ...(collected.executionStateUncertain !== undefined
      ? { executionStateUncertain: collected.executionStateUncertain }
      : {}),
    ...(collected.executionGroupTotalCount !== undefined
      ? { executionGroupTotalCount: collected.executionGroupTotalCount }
      : {}),
    ...(collected.executionGroupCompletedCount !== undefined
      ? { executionGroupCompletedCount: collected.executionGroupCompletedCount }
      : {}),
    ...(collected.executionGroupFailedCount !== undefined
      ? { executionGroupFailedCount: collected.executionGroupFailedCount }
      : {}),
    ...(collected.executionGroupRemainingCount !== undefined
      ? { executionGroupRemainingCount: collected.executionGroupRemainingCount }
      : {}),
  };
}

function skippedAssetOutcomes(skipped: SkipReason[]): SweepAssetExecutionOutcome[] {
  return skipped.map((item) => ({
    status: "skipped",
    chainId: item.chainId,
    symbol: item.symbol,
    reasonCode: item.diagnosticCode ?? item.code,
    reason: item.reason,
  }));
}

function submittedStepOutcome(step: SweepStep): SweepAssetExecutionOutcome {
  return {
    status: "submitted",
    chainId: stepSourceChainId(step),
    symbol: stepSourceSymbol(step),
    stepType: step.type,
    targetChainId: stepTargetChainId(step),
    targetSymbol: stepTargetSymbol(step),
    estimatedUsdValue: stepEstimatedUsdValue(step),
    estimatedFeesUsd: step.quote.estimatedFeesUsd,
  };
}

function failedStepOutcome(step: SweepStep, reasonCode: string): SweepAssetExecutionOutcome {
  const outcome = submittedStepOutcome(step);
  markOutcome(outcome, "failed", reasonCode);
  return outcome;
}

function markOutcome(
  outcome: SweepAssetExecutionOutcome,
  status: SweepAssetExecutionOutcome["status"],
  reasonCode?: string,
): void {
  outcome.status = status;
  if (reasonCode) {
    outcome.reasonCode = reasonCode;
  }
}

function stepSourceChainId(step: SweepStep): number {
  if (step.type === "swap") return step.chainId;
  return step.sourceChainId;
}

function stepTargetChainId(step: SweepStep): number {
  if (step.type === "swap") return step.chainId;
  return step.destinationChainId;
}

function stepSourceSymbol(step: SweepStep): string {
  if (step.type === "swap" || step.type === "bridge") return step.balance.symbol;
  return step.fromSymbol;
}

function stepTargetSymbol(step: SweepStep): string {
  if (step.type === "gas_top_up" || step.type === "native_bridge") return step.toSymbol;
  return step.quote.buySymbol;
}

function stepEstimatedUsdValue(step: SweepStep): string {
  if (step.type === "swap" || step.type === "bridge") return step.balance.usdValue;
  return step.estimatedUsdValue;
}

function stepMetadata(step: SweepStep): Record<string, unknown> {
  return {
    stepType: step.type,
    quoteId: step.quote.agentWalletQuoteId,
    chainId: step.quote.chainId,
    sellSymbol: step.quote.sellSymbol,
    buySymbol: step.quote.buySymbol,
  };
}

function safeExecutionFailureCode(error: unknown): string {
  if (isKnownByokUnlockFailure(error)) {
    return "agent_wallet_byok_unlock_failed";
  }
  return classifyAgentWalletExecutionFailure(error);
}

function isStepLocalPreSubmitFailure(error: unknown): boolean {
  return error instanceof SweepDustError &&
    error.code === "PREVIEW_INTENT_INVALID" &&
    typeof error.details["check"] === "string" &&
    stepLocalPreSubmitFailureChecks.has(error.details["check"]);
}

function isKnownByokUnlockFailure(error: unknown): boolean {
  return error instanceof SweepDustError &&
    error.code === "AGENT_WALLET_NOT_READY" &&
    error.details["blocker"] === "byok_wallet_unlock_failed";
}

function isProvablePreSpawnFailure(error: unknown): boolean {
  return (
    error instanceof CommandPreSpawnRejectedError
    || error instanceof CommandQueueDeadlineExceededError
    || error instanceof CommandCancelledError
  ) && error.spawnStarted === false;
}

function failureStatus(completedQuoteIds: string[]): SweepExecutionResult["status"] {
  return completedQuoteIds.length > 0 ? "partially_completed" : "failed";
}

function requestFailureMessage(status: "REJECTED" | "FAILED" | "EXPIRED", intent: string): string {
  return sanitizeErrorMessage(`Agent Wallet request ${status}: ${intent}`);
}

function safeIntentText(intent: string): string {
  return containsUnsafeLogText(intent) || containsAgentWalletIdentifierText(intent)
    ? "[redacted]"
    : sanitizeErrorMessage(intent);
}

function handleWatchedStatus(
  request: AgentWalletPendingRequest,
  completedQuoteIds: string[],
): { status: SweepExecutionResult["status"]; error?: string } {
  if (isSuccessfulRequestStatus(request.status)) {
    return { status: "completed" };
  }

  if (isFailedRequestStatus(request.status)) {
    return {
      status: failureStatus(completedQuoteIds),
      error: requestFailureMessage(request.status, request.intent),
    };
  }

  return { status: "partially_completed" };
}

function normalizeWatchedRequest(
  value: unknown,
  fallbackPollingId: string,
): AgentWalletPendingRequest {
  if (isPendingRequest(value)) {
    if (value.pollingId !== fallbackPollingId) {
      throw new SweepDustError(
        "MetaMask Agent Wallet watch output returned a different polling id",
        "AGENT_WALLET_PARSE_FAILED",
      );
    }
    return value;
  }

  throw new SweepDustError(
    "MetaMask Agent Wallet watch output did not match the typed status contract",
    "AGENT_WALLET_PARSE_FAILED",
  );
}

function isPendingRequest(value: unknown): value is AgentWalletPendingRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AgentWalletPendingRequest).pollingId === "string" &&
    typeof (value as AgentWalletPendingRequest).intent === "string" &&
    isRequestStatus((value as AgentWalletPendingRequest).status)
  );
}

function isRequestStatus(status: unknown): status is RequestStatus {
  return (
    status === "PENDING" ||
    status === "AWAITING_MFA" ||
    status === "BROADCASTED" ||
    status === "APPROVED" ||
    status === "CONFIRMED" ||
    status === "REJECTED" ||
    status === "FAILED" ||
    status === "EXPIRED" ||
    status === "COMPLETED"
  );
}

function isSuccessfulRequestStatus(status: RequestStatus): boolean {
  return status === "COMPLETED" || status === "CONFIRMED";
}

function isFailedRequestStatus(status: RequestStatus): status is "REJECTED" | "FAILED" | "EXPIRED" {
  return status === "REJECTED" || status === "FAILED" || status === "EXPIRED";
}

function sanitizeErrorMessage(message: string): string {
  return message.replace(/\s+/g, " ").trim().slice(0, 300);
}
