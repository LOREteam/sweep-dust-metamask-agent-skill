import { existsSync } from "node:fs";
import { dirname } from "node:path";

import { assertSafeAgentWalletId } from "../agentWallet/idValidation.js";
import { SweepDustError } from "../domain/errors.js";
import type {
  AuditEvent,
  AuditEventType,
  HexData,
  SweepAssetExecutionOutcome,
  SweepExecutionResult,
  SweepStep,
} from "../domain/types.js";
import {
  isPostExecutionDestinationBalanceCheck,
  isPostExecutionSourceBalanceCheck,
  samePostExecutionDestinationBalanceCheck,
  samePostExecutionSourceBalanceCheck,
  type PostExecutionDestinationBalanceCheck,
  type PostExecutionSourceBalanceCheck,
} from "../executor/postExecutionBalanceVerifier.js";
import type { SweepPipelineMode } from "../service/sweepPipeline.js";
import type { AgentWalletExecutionAuthorityProvenance } from "../agentWallet/executionAuthority.js";
import { parseMaybeEncryptedJson, serializeMaybeEncryptedJson } from "../storage/encryptedJson.js";
import { appendBoundedRegularFile, readBoundedRegularFile } from "../storage/boundedFile.js";
import { readLocalState, updateLocalStateAtomic, type LocalStateOptions } from "../storage/localState.js";
import {
  assertOwnedDedicatedStoreFilePath,
  hardenPrivateLocalPath,
} from "../storage/privateLocalPath.js";

export type SweepJobStatus =
  | "queued"
  | "running"
  | "awaiting_mfa"
  | "completed"
  | "failed"
  | "cancelled";

export interface SweepJobExecutionAttempt {
  quoteId: string;
  pollingId?: string;
  executionGroupChainId: number;
  executionGroupStepCount: number;
  stepType?: SweepStep["type"];
  postExecutionSourceBalanceCheck?: PostExecutionSourceBalanceCheck;
  postExecutionDestinationBalanceCheck?: PostExecutionDestinationBalanceCheck;
  phase?: "before_submit" | "submitted";
  quoteExpiresAtUnixSeconds?: number;
}

export interface SweepJobExecutionAttemptCheckpoint extends SweepJobExecutionAttempt {
  phase: "before_submit" | "submitted";
  stepType: SweepStep["type"];
  quoteExpiresAtUnixSeconds: number;
  pollingId?: string;
}

export interface SweepJob {
  sweepId: string;
  mode: SweepPipelineMode;
  idempotencyKey?: string;
  previewIntentHash?: string;
  tokenRegistryHash?: string;
  executionAuthorityProvenance?: SweepJobExecutionAuthorityProvenance;
  status: SweepJobStatus;
  userAccount: string;
  sourceChainIds: number[];
  destinationChainId?: number;
  destinationSymbol?: string;
  transactionHashes: HexData[];
  quoteIds: string[];
  pollingIds: string[];
  creditedRecoveryPollingIds?: string[];
  creditedRecoveryQuoteIds?: string[];
  balanceVerifiedRecoveryQuoteIds?: string[];
  executionAttempts?: SweepJobExecutionAttempt[];
  assetOutcomes?: SweepAssetExecutionOutcome[];
  errors: string[];
  chainExecutionTotalCount?: number;
  chainExecutionCompletedCount?: number;
  chainExecutionFailedCount?: number;
  chainExecutionRemainingCount?: number;
  createdAtUnixSeconds: number;
  updatedAtUnixSeconds: number;
}

export type SweepJobExecutionAuthorityProvenance = Omit<
  AgentWalletExecutionAuthorityProvenance,
  "entryPoint"
>;

export interface CreateSweepJobInput {
  sweepId: string;
  mode: SweepPipelineMode;
  idempotencyKey?: string;
  previewIntentHash?: string;
  tokenRegistryHash?: string;
  executionAuthorityProvenance?: SweepJobExecutionAuthorityProvenance;
  userAccount: string;
  sourceChainIds: number[];
  destinationChainId?: number;
  destinationSymbol?: string;
}

export interface ReserveSweepExecutionInput extends CreateSweepJobInput {
  mode: "execute";
  previewIntentHash: string;
  tokenRegistryHash: string;
}

export interface SweepExecutionReservation {
  job: SweepJob;
  duplicate: boolean;
}

export const sweepJobSubmissionStateUnknown = "submission_state_unknown" as const;
const legacySweepJobSubmissionStateUnknown = "agent_wallet_execution_state_uncertain";

export function isSweepJobSubmissionStateUnknownError(error: string): boolean {
  return error === sweepJobSubmissionStateUnknown || error === legacySweepJobSubmissionStateUnknown;
}

export interface SweepJobSummary {
  total: number;
  byStatus: Record<SweepJobStatus, number>;
  latestUpdatedAtUnixSeconds: number | null;
}

export interface CancelSweepJobIfUnchangedInput {
  expectedStatus: "queued" | "running";
  expectedUpdatedAtUnixSeconds: number;
  nowUnixSeconds: number;
  errorCode: string;
}

export interface SweepJobExecutionLeaseInput {
  sweepId: string;
  ownerToken: string;
  nowUnixSeconds: number;
  ttlSeconds: number;
}

export interface SweepJobTransitionAuditInput {
  type: AuditEventType;
  userVisibleMessage: string;
  metadata?: Record<string, unknown>;
}

export interface SweepJobTransitionWithAuditInput {
  sweepId: string;
  patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>;
  audit: SweepJobTransitionAuditInput;
  executionLease?: SweepJobExecutionLeaseInput;
}

export interface SweepJobTransitionWithAuditResult {
  job: SweepJob;
  event: AuditEvent;
}

export interface SweepJobStore {
  create(input: CreateSweepJobInput): SweepJob;
  reserveExecution(input: ReserveSweepExecutionInput): SweepExecutionReservation;
  update(sweepId: string, patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>): SweepJob;
  updateWithExecutionLease?(
    input: SweepJobExecutionLeaseInput,
    patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>,
  ): SweepJob | undefined;
  transitionWithAudit?(
    input: SweepJobTransitionWithAuditInput,
  ): SweepJobTransitionWithAuditResult | undefined;
  cancelIfUnchangedAndUnsubmitted?(
    sweepId: string,
    input: CancelSweepJobIfUnchangedInput,
  ): SweepJob | undefined;
  get(sweepId: string): SweepJob | undefined;
  findByIdempotencyKey(idempotencyKey: string): SweepJob | undefined;
  findByPreviewIntentHash(previewIntentHash: string): SweepJob | undefined;
  findActive(): SweepJob | undefined;
  list(limit?: number): SweepJob[];
  summary(): SweepJobSummary;
  acquireExecutionLease?(input: SweepJobExecutionLeaseInput): boolean;
  renewExecutionLease?(input: SweepJobExecutionLeaseInput): boolean;
  releaseExecutionLease?(sweepId: string, ownerToken: string): void;
  close?(): void;
}

export function markSweepJobFailedOrUncertain(
  jobStore: SweepJobStore,
  sweepId: string,
  failureCode: string,
): SweepJob | undefined {
  const current = jobStore.get(sweepId);
  if (!current || current.status === "completed" || current.status === "failed" || current.status === "cancelled") {
    return current;
  }
  const hasSubmissionEvidence = hasSweepJobSubmissionEvidence(current);
  if (!hasSubmissionEvidence) {
    return jobStore.update(sweepId, { status: "failed", errors: [failureCode] });
  }
  return jobStore.update(sweepId, {
    status: current.status === "awaiting_mfa" ? "awaiting_mfa" : "running",
    errors: [...new Set([
      ...current.errors,
      failureCode,
      sweepJobSubmissionStateUnknown,
    ])],
  });
}

export function hasSweepJobSubmissionEvidence(job: SweepJob): boolean {
  return job.quoteIds.length > 0
    || job.pollingIds.length > 0
    || job.transactionHashes.length > 0
    || (job.executionAttempts?.length ?? 0) > 0;
}

type Clock = () => number;
type JsonRecord = Record<string, unknown>;

const persistedJobStatuses = new Set<SweepJobStatus>([
  "queued",
  "running",
  "awaiting_mfa",
  "completed",
  "failed",
  "cancelled",
]);

const persistedJobModes = new Set<SweepPipelineMode>(["dry-run", "live-scan", "quote", "execute"]);
const persistedLegacyCompareProviders = new Set(["relay", "jumper", "bungee"]);
const maxPersistedJobItems = 512;
const maxPersistedJobTextLength = 512;
const jsonlJobPayloadFormat = "sweep-dust-jsonl-job";
const jsonlPayloadMissingKeyMessage =
  "JSONL payload is encrypted; set SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY to read it";
const jsonlPayloadWrongKeyMessage =
  "JSONL payload could not be decrypted with the configured encryption key";
const maxLegacyJobLogBytes = 64 * 1024 * 1024;
export const maxSweepJobListLimit = 1_000;
export const minSweepJobExecutionLeaseTtlSeconds = 5;
export const maxSweepJobExecutionLeaseTtlSeconds = 300;

export function assertSweepJobExecutionLeaseInput(input: SweepJobExecutionLeaseInput): void {
  assertSweepJobExecutionLeaseOwner(input.ownerToken);
  if (
    typeof input.sweepId !== "string" ||
    input.sweepId.length < 1 ||
    input.sweepId.length > maxPersistedJobTextLength ||
    !Number.isSafeInteger(input.nowUnixSeconds) ||
    input.nowUnixSeconds < 0 ||
    !Number.isSafeInteger(input.ttlSeconds) ||
    input.ttlSeconds < minSweepJobExecutionLeaseTtlSeconds ||
    input.ttlSeconds > maxSweepJobExecutionLeaseTtlSeconds ||
    !Number.isSafeInteger(input.nowUnixSeconds + input.ttlSeconds)
  ) {
    throw new SweepDustError("Sweep job execution lease input is invalid", "INVARIANT_FAILED");
  }
}

export function assertSweepJobExecutionLeaseOwner(ownerToken: string): void {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(ownerToken)) {
    throw new SweepDustError("Sweep job execution lease owner is invalid", "INVARIANT_FAILED");
  }
}

export function assertCancelSweepJobIfUnchangedInput(input: CancelSweepJobIfUnchangedInput): void {
  if (
    !Number.isSafeInteger(input.expectedUpdatedAtUnixSeconds)
    || input.expectedUpdatedAtUnixSeconds < 0
    || !Number.isSafeInteger(input.nowUnixSeconds)
    || input.nowUnixSeconds < 0
    || !/^[a-z][a-z0-9_]{0,127}$/u.test(input.errorCode)
  ) {
    throw new SweepDustError("Sweep job cancellation input is invalid", "INVARIANT_FAILED");
  }
}

export function assertSweepJobListLimit(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxSweepJobListLimit) {
    throw new SweepDustError("Sweep job list limit is invalid", "INVARIANT_FAILED", {
      field: "limit",
      maxSweepJobListLimit,
    });
  }
  return limit;
}

export class InMemorySweepJobStore implements SweepJobStore {
  protected readonly jobsById = new Map<string, SweepJob>();
  private readonly executionLeases = new Map<string, { ownerToken: string; expiresAtUnixSeconds: number }>();

  constructor(protected readonly clock: Clock = () => Math.floor(Date.now() / 1_000)) {}

  create(input: CreateSweepJobInput): SweepJob {
    if (this.jobsById.has(input.sweepId)) {
      throw new Error(`Sweep job ${input.sweepId} already exists`);
    }
    const now = this.clock();
    const job: SweepJob = {
      sweepId: input.sweepId,
      mode: input.mode,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
      ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
      ...(input.executionAuthorityProvenance
        ? { executionAuthorityProvenance: { ...input.executionAuthorityProvenance } }
        : {}),
      status: "queued",
      userAccount: input.userAccount,
      sourceChainIds: [...input.sourceChainIds],
      ...(input.destinationChainId !== undefined ? { destinationChainId: input.destinationChainId } : {}),
      ...(input.destinationSymbol !== undefined ? { destinationSymbol: input.destinationSymbol } : {}),
      transactionHashes: [],
      quoteIds: [],
      pollingIds: [],
      creditedRecoveryPollingIds: [],
      creditedRecoveryQuoteIds: [],
      balanceVerifiedRecoveryQuoteIds: [],
      executionAttempts: [],
      assetOutcomes: [],
      errors: [],
      chainExecutionTotalCount: input.sourceChainIds.length,
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: input.sourceChainIds.length,
      createdAtUnixSeconds: now,
      updatedAtUnixSeconds: now,
    };
    this.persist(job);
    return cloneJob(job);
  }

  reserveExecution(input: ReserveSweepExecutionInput): SweepExecutionReservation {
    assertExecutionReservationInput(input);
    if (input.idempotencyKey) {
      const existing = this.findByIdempotencyKey(input.idempotencyKey);
      if (existing) {
        assertDuplicateExecutionReservationBinding(existing, input);
        return { job: existing, duplicate: true };
      }
    }
    if (this.findByPreviewIntentHash(input.previewIntentHash)) {
      throw executionPreviewReplayed();
    }
    if (this.findActive()) {
      throw executionAlreadyActive();
    }
    return { job: this.create(input), duplicate: false };
  }

  acquireExecutionLease(input: SweepJobExecutionLeaseInput): boolean {
    assertSweepJobExecutionLeaseInput(input);
    const job = this.jobsById.get(input.sweepId);
    if (!job) {
      throw new SweepDustError("Sweep job execution lease target does not exist", "INVARIANT_FAILED");
    }
    if (isTerminalSweepJobStatus(job.status)) {
      return false;
    }
    const existing = this.executionLeases.get(input.sweepId);
    if (
      existing &&
      existing.expiresAtUnixSeconds > input.nowUnixSeconds &&
      existing.ownerToken !== input.ownerToken
    ) {
      return false;
    }
    this.executionLeases.set(input.sweepId, {
      ownerToken: input.ownerToken,
      expiresAtUnixSeconds: input.nowUnixSeconds + input.ttlSeconds,
    });
    return true;
  }

  renewExecutionLease(input: SweepJobExecutionLeaseInput): boolean {
    assertSweepJobExecutionLeaseInput(input);
    const existing = this.executionLeases.get(input.sweepId);
    if (
      !existing ||
      existing.ownerToken !== input.ownerToken ||
      existing.expiresAtUnixSeconds <= input.nowUnixSeconds
    ) {
      return false;
    }
    existing.expiresAtUnixSeconds = input.nowUnixSeconds + input.ttlSeconds;
    return true;
  }

  updateWithExecutionLease(
    input: SweepJobExecutionLeaseInput,
    patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>,
  ): SweepJob | undefined {
    assertSafeSweepJobPatch(patch);
    if (!this.renewExecutionLease(input)) {
      return undefined;
    }
    return this.update(input.sweepId, patch);
  }

  releaseExecutionLease(sweepId: string, ownerToken: string): void {
    assertSweepJobExecutionLeaseOwner(ownerToken);
    if (this.executionLeases.get(sweepId)?.ownerToken === ownerToken) {
      this.executionLeases.delete(sweepId);
    }
  }

  update(
    sweepId: string,
    patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>,
  ): SweepJob {
    assertSafeSweepJobPatch(patch);
    const existing = this.jobsById.get(sweepId);
    if (!existing) {
      throw new Error(`Sweep job ${sweepId} does not exist`);
    }
    if (isTerminalSweepJobStatus(existing.status)) {
      return cloneJob(existing);
    }
    assertSweepJobExecutionBindingImmutable(existing, patch);

    const updated: SweepJob = {
      ...existing,
      ...patch,
      sourceChainIds: patch.sourceChainIds ? [...patch.sourceChainIds] : [...existing.sourceChainIds],
      transactionHashes: patch.transactionHashes ? [...patch.transactionHashes] : [...existing.transactionHashes],
      quoteIds: patch.quoteIds ? [...patch.quoteIds] : [...existing.quoteIds],
      pollingIds: patch.pollingIds ? [...patch.pollingIds] : [...existing.pollingIds],
      creditedRecoveryPollingIds: patch.creditedRecoveryPollingIds
        ? [...patch.creditedRecoveryPollingIds]
        : [...(existing.creditedRecoveryPollingIds ?? [])],
      creditedRecoveryQuoteIds: patch.creditedRecoveryQuoteIds
        ? [...patch.creditedRecoveryQuoteIds]
        : [...(existing.creditedRecoveryQuoteIds ?? [])],
      balanceVerifiedRecoveryQuoteIds: patch.balanceVerifiedRecoveryQuoteIds
        ? [...patch.balanceVerifiedRecoveryQuoteIds]
        : [...(existing.balanceVerifiedRecoveryQuoteIds ?? [])],
      executionAttempts: patch.executionAttempts
        ? cloneExecutionAttempts(patch.executionAttempts)
        : cloneExecutionAttempts(existing.executionAttempts ?? []),
      assetOutcomes: patch.assetOutcomes
        ? cloneAssetOutcomes(patch.assetOutcomes)
        : cloneAssetOutcomes(existing.assetOutcomes ?? []),
      errors: patch.errors ? [...patch.errors] : [...existing.errors],
      updatedAtUnixSeconds: Math.max(existing.updatedAtUnixSeconds, this.clock()),
    };

    this.persist(updated);
    return cloneJob(updated);
  }

  cancelIfUnchangedAndUnsubmitted(
    sweepId: string,
    input: CancelSweepJobIfUnchangedInput,
  ): SweepJob | undefined {
    assertCancelSweepJobIfUnchangedInput(input);
    const existing = this.jobsById.get(sweepId);
    const executionLease = this.executionLeases.get(sweepId);
    if (
      !existing
      || existing.status !== input.expectedStatus
      || existing.updatedAtUnixSeconds !== input.expectedUpdatedAtUnixSeconds
      || hasSweepJobSubmissionEvidence(existing)
      || (executionLease?.expiresAtUnixSeconds ?? 0) > input.nowUnixSeconds
    ) {
      return undefined;
    }
    return this.update(sweepId, {
      status: "cancelled",
      errors: [...existing.errors, input.errorCode],
    });
  }

  get(sweepId: string): SweepJob | undefined {
    const job = this.jobsById.get(sweepId);
    return job ? cloneJob(job) : undefined;
  }

  findByIdempotencyKey(idempotencyKey: string): SweepJob | undefined {
    for (const job of this.jobsById.values()) {
      if (job.idempotencyKey === idempotencyKey) {
        return cloneJob(job);
      }
    }
    return undefined;
  }

  findByPreviewIntentHash(previewIntentHash: string): SweepJob | undefined {
    for (const job of this.jobsById.values()) {
      if (job.previewIntentHash === previewIntentHash) {
        return cloneJob(job);
      }
    }
    return undefined;
  }

  findActive(): SweepJob | undefined {
    const active = [...this.jobsById.values()]
      .filter((job) => isActiveJobStatus(job.status))
      .sort((a, b) => b.updatedAtUnixSeconds - a.updatedAtUnixSeconds)[0];
    return active ? cloneJob(active) : undefined;
  }

  list(limit?: number): SweepJob[] {
    const jobs = [...this.jobsById.values()]
      .sort((a, b) => b.updatedAtUnixSeconds - a.updatedAtUnixSeconds)
      .map(cloneJob);
    return limit === undefined ? jobs : jobs.slice(0, assertSweepJobListLimit(limit));
  }

  summary(): SweepJobSummary {
    return summarizeSweepJobs(this.jobsById.values());
  }

  protected persist(job: SweepJob): void {
    assertPersistableSweepJob(job);
    this.jobsById.set(job.sweepId, cloneJob(job));
  }
}

export class FileSweepJobStore extends InMemorySweepJobStore {
  constructor(
    private readonly filePath: string,
    clock: Clock = () => Math.floor(Date.now() / 1_000),
    private readonly localStateOptions: LocalStateOptions = {},
  ) {
    super(clock);
    assertOwnedDedicatedStoreFilePath(filePath);
    hardenPrivateLocalPath(dirname(filePath), "directory");
    this.refreshFromDisk();
  }

  override create(input: CreateSweepJobInput): SweepJob {
    this.refreshFromDisk();
    return super.create(input);
  }

  override update(
    sweepId: string,
    patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>,
  ): SweepJob {
    this.refreshFromDisk();
    return super.update(sweepId, patch);
  }

  override cancelIfUnchangedAndUnsubmitted(
    sweepId: string,
    input: CancelSweepJobIfUnchangedInput,
  ): SweepJob | undefined {
    this.refreshFromDisk();
    return super.cancelIfUnchangedAndUnsubmitted(sweepId, input);
  }

  override get(sweepId: string): SweepJob | undefined {
    this.refreshFromDisk();
    return super.get(sweepId);
  }

  override findByIdempotencyKey(idempotencyKey: string): SweepJob | undefined {
    this.refreshFromDisk();
    return super.findByIdempotencyKey(idempotencyKey);
  }

  override findByPreviewIntentHash(previewIntentHash: string): SweepJob | undefined {
    this.refreshFromDisk();
    return super.findByPreviewIntentHash(previewIntentHash);
  }

  override findActive(): SweepJob | undefined {
    this.refreshFromDisk();
    return super.findActive();
  }

  override list(limit?: number): SweepJob[] {
    this.refreshFromDisk();
    return super.list(limit);
  }

  override summary(): SweepJobSummary {
    this.refreshFromDisk();
    return super.summary();
  }

  protected override persist(job: SweepJob): void {
    super.persist(job);
    appendBoundedRegularFile(
      this.filePath,
      `${serializeJsonlJobPayload(job, this.localStateOptions)}\n`,
      { maxBytes: maxLegacyJobLogBytes, description: "Sweep Dust legacy job log" },
    );
  }

  private refreshFromDisk(): void {
    this.jobsById.clear();
    for (const job of readSweepJobs(this.filePath, this.localStateOptions)) {
      this.jobsById.set(job.sweepId, job);
    }
  }
}

export class AtomicFileSweepJobStore extends InMemorySweepJobStore {
  constructor(
    private readonly filePath: string,
    clock: Clock = () => Math.floor(Date.now() / 1_000),
    private readonly localStateOptions: LocalStateOptions = {},
  ) {
    super(clock);
    assertOwnedDedicatedStoreFilePath(filePath);
    hardenPrivateLocalPath(dirname(filePath), "directory");
    this.refreshFromDisk();
  }

  override create(input: CreateSweepJobInput): SweepJob {
    this.refreshFromDisk();
    return super.create(input);
  }

  override update(
    sweepId: string,
    patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>,
  ): SweepJob {
    this.refreshFromDisk();
    return super.update(sweepId, patch);
  }

  override cancelIfUnchangedAndUnsubmitted(
    sweepId: string,
    input: CancelSweepJobIfUnchangedInput,
  ): SweepJob | undefined {
    this.refreshFromDisk();
    return super.cancelIfUnchangedAndUnsubmitted(sweepId, input);
  }

  override get(sweepId: string): SweepJob | undefined {
    this.refreshFromDisk();
    return super.get(sweepId);
  }

  override findByIdempotencyKey(idempotencyKey: string): SweepJob | undefined {
    this.refreshFromDisk();
    return super.findByIdempotencyKey(idempotencyKey);
  }

  override findByPreviewIntentHash(previewIntentHash: string): SweepJob | undefined {
    this.refreshFromDisk();
    return super.findByPreviewIntentHash(previewIntentHash);
  }

  override findActive(): SweepJob | undefined {
    this.refreshFromDisk();
    return super.findActive();
  }

  override list(limit?: number): SweepJob[] {
    this.refreshFromDisk();
    return super.list(limit);
  }

  override summary(): SweepJobSummary {
    this.refreshFromDisk();
    return super.summary();
  }

  protected override persist(job: SweepJob): void {
    super.persist(job);
    updateLocalStateAtomic(this.filePath, (state) => {
      return {
        version: 1,
        jobs: super.list(),
        audit: state.audit,
      };
    }, this.localStateOptions);
  }

  private refreshFromDisk(): void {
    this.jobsById.clear();
    for (const item of readLocalState(this.filePath, this.localStateOptions).jobs) {
      if (!isPersistedSweepJob(item)) {
        throw persistedJobCorruptionError();
      }
      this.jobsById.set(item.sweepId, cloneJob(item));
    }
  }
}

export function readSweepJobs(filePath: string, localStateOptions: LocalStateOptions = {}): SweepJob[] {
  if (!existsSync(filePath)) {
    return [];
  }

  const latestById = new Map<string, SweepJob>();
  const raw = readBoundedRegularFile(filePath, {
    maxBytes: maxLegacyJobLogBytes,
    description: "Sweep Dust legacy job log",
  }).toString("utf8");
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    const job = parsePersistedSweepJob(line, localStateOptions);
    latestById.set(job.sweepId, cloneJob(job));
  }
  return [...latestById.values()];
}

export function jobStatusFromExecutionResult(
  result: SweepExecutionResult,
  pendingStatus: "running" | "awaiting_mfa" = "running",
): SweepJobStatus {
  if (result.status === "completed") {
    return "completed";
  }
  if (result.status === "partially_completed") {
    return result.errors.length > 0 ? "failed" : pendingStatus;
  }
  if (result.status === "cancelled") {
    return "cancelled";
  }
  return "failed";
}

export function assertSafeSweepJobPatch(
  patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>,
): void {
  if (
    patch.executionAuthorityProvenance !== undefined
    && !isSafeExecutionAuthorityProvenance(patch.executionAuthorityProvenance)
  ) {
    throw new SweepDustError("Unsafe persisted execution authority provenance", "INVARIANT_FAILED", {
      field: "executionAuthorityProvenance",
    });
  }
  if (patch.quoteIds && !isSafePersistedIdList(patch.quoteIds)) {
    throw new SweepDustError("Unsafe persisted MetaMask Agent Wallet id", "INVARIANT_FAILED", {
      field: "quoteIds",
    });
  }
  if (patch.pollingIds && !isSafePersistedIdList(patch.pollingIds)) {
    throw new SweepDustError("Unsafe persisted MetaMask Agent Wallet id", "INVARIANT_FAILED", {
      field: "pollingIds",
    });
  }
  if (patch.creditedRecoveryPollingIds && !isSafePersistedIdList(patch.creditedRecoveryPollingIds)) {
    throw new SweepDustError("Unsafe persisted MetaMask Agent Wallet id", "INVARIANT_FAILED", {
      field: "creditedRecoveryPollingIds",
    });
  }
  if (patch.creditedRecoveryQuoteIds && !isSafePersistedIdList(patch.creditedRecoveryQuoteIds)) {
    throw new SweepDustError("Unsafe persisted MetaMask Agent Wallet id", "INVARIANT_FAILED", {
      field: "creditedRecoveryQuoteIds",
    });
  }
  if (patch.balanceVerifiedRecoveryQuoteIds && !isSafePersistedIdList(patch.balanceVerifiedRecoveryQuoteIds)) {
    throw new SweepDustError("Unsafe persisted MetaMask Agent Wallet id", "INVARIANT_FAILED", {
      field: "balanceVerifiedRecoveryQuoteIds",
    });
  }
  if (patch.executionAttempts && !isSafeSweepJobExecutionAttempts(patch.executionAttempts)) {
    throw new SweepDustError("Unsafe persisted execution attempt mapping", "INVARIANT_FAILED", {
      field: "executionAttempts",
    });
  }
  if (patch.assetOutcomes && !isSafeSweepJobAssetOutcomes(patch.assetOutcomes)) {
    throw new SweepDustError("Unsafe persisted asset execution outcome", "INVARIANT_FAILED", {
      field: "assetOutcomes",
    });
  }
  if (patch.transactionHashes && !isSafePersistedTransactionHashes(patch.transactionHashes)) {
    throw new SweepDustError("Unsafe persisted transaction hash", "INVARIANT_FAILED", {
      field: "transactionHashes",
    });
  }
  for (const field of [
    "chainExecutionTotalCount",
    "chainExecutionCompletedCount",
    "chainExecutionFailedCount",
    "chainExecutionRemainingCount",
  ] as const) {
    if (patch[field] !== undefined && !isSafePersistedNonNegativeInteger(patch[field])) {
      throw new SweepDustError("Unsafe persisted chain execution progress count", "INVARIANT_FAILED", { field });
    }
  }
}

export function assertSweepJobExecutionBindingImmutable(
  existing: SweepJob,
  patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>,
): void {
  if (
    existing.mode !== "execute" ||
    !/^[a-f0-9]{64}$/u.test(existing.previewIntentHash ?? "") ||
    !/^[a-f0-9]{64}$/u.test(existing.tokenRegistryHash ?? "")
  ) {
    return;
  }
  for (const field of [
    "mode",
    "idempotencyKey",
    "previewIntentHash",
    "tokenRegistryHash",
    "executionAuthorityProvenance",
    "destinationChainId",
    "destinationSymbol",
  ] as const) {
    if (
      Object.prototype.hasOwnProperty.call(patch, field) &&
      !sameImmutableBindingField(existing[field], patch[field])
    ) {
      throw new SweepDustError("Sweep job execution binding is immutable", "INVARIANT_FAILED", { field });
    }
  }
  for (const field of ["sourceChainIds"] as const) {
    if (
      Object.prototype.hasOwnProperty.call(patch, field) &&
      !sameOrderedBindingValues(existing[field], patch[field])
    ) {
      throw new SweepDustError("Sweep job execution binding is immutable", "INVARIANT_FAILED", { field });
    }
  }
  for (const field of [
    "quoteIds",
    "pollingIds",
    "transactionHashes",
    "creditedRecoveryPollingIds",
    "creditedRecoveryQuoteIds",
    "balanceVerifiedRecoveryQuoteIds",
  ] as const) {
    if (
      Object.prototype.hasOwnProperty.call(patch, field) &&
      !retainsOrderedBindingValues(existing[field] ?? [], patch[field])
    ) {
      throw new SweepDustError("Sweep job recovery evidence is append-only", "INVARIANT_FAILED", { field });
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, "executionAttempts")) {
    const nextAttempts = patch.executionAttempts ?? [];
    for (const attempt of existing.executionAttempts ?? []) {
      const next = nextAttempts.find((candidate) => candidate.quoteId === attempt.quoteId);
      if (
        !next ||
        next.executionGroupChainId !== attempt.executionGroupChainId ||
        next.executionGroupStepCount !== attempt.executionGroupStepCount ||
        (attempt.pollingId !== undefined && next.pollingId !== attempt.pollingId) ||
        (attempt.quoteExpiresAtUnixSeconds !== undefined &&
          next.quoteExpiresAtUnixSeconds !== attempt.quoteExpiresAtUnixSeconds) ||
        (attempt.stepType !== undefined && next.stepType !== attempt.stepType) ||
        (attempt.postExecutionSourceBalanceCheck !== undefined &&
          !samePostExecutionSourceBalanceCheck(
            attempt.postExecutionSourceBalanceCheck,
            next.postExecutionSourceBalanceCheck,
          )) ||
        (attempt.postExecutionDestinationBalanceCheck !== undefined &&
          !samePostExecutionDestinationBalanceCheck(
            attempt.postExecutionDestinationBalanceCheck,
            next.postExecutionDestinationBalanceCheck,
          )) ||
        (attempt.phase === "submitted" && next.phase !== "submitted") ||
        (attempt.phase === "before_submit" && next.phase === undefined)
      ) {
        throw new SweepDustError("Sweep job execution attempt binding is append-only", "INVARIANT_FAILED", {
          field: "executionAttempts",
        });
      }
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(patch, "userAccount") &&
    patch.userAccount !== existing.userAccount &&
    !(
      existing.userAccount === "pending" &&
      typeof patch.userAccount === "string" &&
      /^0x[a-fA-F0-9]{40}$/u.test(patch.userAccount)
    )
  ) {
    throw new SweepDustError("Sweep job execution binding is immutable", "INVARIANT_FAILED", {
      field: "userAccount",
    });
  }
}

function retainsOrderedBindingValues<T>(expected: readonly T[], actual: readonly T[] | undefined): boolean {
  return Array.isArray(actual) &&
    actual.length >= expected.length &&
    expected.every((value, index) => value === actual[index]);
}

function sameOrderedBindingValues(
  expected: readonly (number | string)[],
  actual: readonly (number | string)[] | undefined,
): boolean {
  return Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index]);
}

export function cloneJob(job: SweepJob): SweepJob {
  const { compareProviders: _legacyCompareProviders, ...safeJob } =
    job as SweepJob & { compareProviders?: unknown };
  return {
    ...safeJob,
    ...(job.idempotencyKey ? { idempotencyKey: job.idempotencyKey } : {}),
    ...(job.previewIntentHash ? { previewIntentHash: job.previewIntentHash } : {}),
    ...(job.tokenRegistryHash ? { tokenRegistryHash: job.tokenRegistryHash } : {}),
    ...(job.executionAuthorityProvenance
      ? { executionAuthorityProvenance: { ...job.executionAuthorityProvenance } }
      : {}),
    sourceChainIds: [...job.sourceChainIds],
    transactionHashes: [...(job.transactionHashes ?? [])],
    quoteIds: [...job.quoteIds],
    pollingIds: [...job.pollingIds],
    creditedRecoveryPollingIds: [...(job.creditedRecoveryPollingIds ?? [])],
    creditedRecoveryQuoteIds: [...(job.creditedRecoveryQuoteIds ?? [])],
    balanceVerifiedRecoveryQuoteIds: [...(job.balanceVerifiedRecoveryQuoteIds ?? [])],
    executionAttempts: cloneExecutionAttempts(job.executionAttempts ?? []),
    assetOutcomes: cloneAssetOutcomes(job.assetOutcomes ?? []),
    errors: [...job.errors],
  };
}

export function summarizeSweepJobs(jobs: Iterable<SweepJob>): SweepJobSummary {
  const byStatus: Record<SweepJobStatus, number> = {
    queued: 0,
    running: 0,
    awaiting_mfa: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
  };
  let total = 0;
  let latestUpdatedAtUnixSeconds: number | null = null;
  for (const job of jobs) {
    total += 1;
    byStatus[job.status] += 1;
    latestUpdatedAtUnixSeconds = latestUpdatedAtUnixSeconds === null
      ? job.updatedAtUnixSeconds
      : Math.max(latestUpdatedAtUnixSeconds, job.updatedAtUnixSeconds);
  }
  return { total, byStatus, latestUpdatedAtUnixSeconds };
}

function isActiveJobStatus(status: SweepJobStatus): boolean {
  return status === "queued" || status === "running" || status === "awaiting_mfa";
}

export function isTerminalSweepJobStatus(status: SweepJobStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function assertExecutionReservationInput(input: ReserveSweepExecutionInput): void {
  if (
    input.mode !== "execute" ||
    !/^[a-f0-9]{64}$/u.test(input.previewIntentHash) ||
    !/^[a-f0-9]{64}$/u.test(input.tokenRegistryHash)
  ) {
    throw new SweepDustError("Execution reservation requires a valid Preview binding", "PREVIEW_INTENT_INVALID");
  }
}

export function assertDuplicateExecutionReservationBinding(
  existing: SweepJob,
  input: ReserveSweepExecutionInput,
): void {
  const compatibleAccount = existing.userAccount === "pending" ||
    input.userAccount === "pending" ||
    existing.userAccount.toLowerCase() === input.userAccount.toLowerCase();
  if (
    existing.mode !== "execute" ||
    existing.previewIntentHash !== input.previewIntentHash ||
    existing.tokenRegistryHash !== input.tokenRegistryHash ||
    !sameImmutableBindingField(existing.executionAuthorityProvenance, input.executionAuthorityProvenance) ||
    !sameOrderedValues(existing.sourceChainIds, input.sourceChainIds) ||
    existing.destinationChainId !== input.destinationChainId ||
    existing.destinationSymbol !== input.destinationSymbol ||
    !compatibleAccount
  ) {
    throw executionIdempotencyConflict();
  }
}

function sameOrderedValues<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function executionIdempotencyConflict(): SweepDustError {
  return new SweepDustError(
    "Idempotency key was already used for a different Preview",
    "IDEMPOTENCY_KEY_CONFLICT",
  );
}

function executionPreviewReplayed(): SweepDustError {
  return new SweepDustError(
    "Preview was already submitted with another idempotency key",
    "PREVIEW_INTENT_REPLAYED",
  );
}

function executionAlreadyActive(): SweepDustError {
  return new SweepDustError(
    "Another Sweep Dust execution is already active",
    "ACTIVE_JOB_EXISTS",
  );
}

function parsePersistedSweepJob(line: string, localStateOptions: LocalStateOptions): SweepJob {
  try {
    const parsed = parseJsonlJobPayload(line, localStateOptions);
    if (!isPersistedSweepJob(parsed)) {
      throw persistedJobCorruptionError();
    }
    return cloneJob(parsed);
  } catch (error) {
    if (isJsonlPayloadEncryptionError(error)) {
      throw error;
    }
    throw persistedJobCorruptionError();
  }
}

function persistedJobCorruptionError(): Error {
  return new Error("Persisted Sweep job state is corrupt; restore a reviewed backup before continuing");
}

function serializeJsonlJobPayload(job: SweepJob, localStateOptions: LocalStateOptions): string {
  return serializeMaybeEncryptedJson(job, jsonlPayloadOptions(localStateOptions));
}

function parseJsonlJobPayload(line: string, localStateOptions: LocalStateOptions): unknown {
  return parseMaybeEncryptedJson(line, jsonlPayloadOptions(localStateOptions));
}

function jsonlPayloadOptions(localStateOptions: LocalStateOptions) {
  return {
    ...(localStateOptions.encryptionKey !== undefined ? { encryptionKey: localStateOptions.encryptionKey } : {}),
    format: jsonlJobPayloadFormat,
    missingKeyMessage: jsonlPayloadMissingKeyMessage,
    wrongKeyMessage: jsonlPayloadWrongKeyMessage,
  };
}

function isJsonlPayloadEncryptionError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.message.startsWith("JSONL payload is encrypted") ||
    error.message.startsWith("JSONL payload could not be decrypted") ||
    error.message.startsWith("SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY");
}

export function isPersistedSweepJob(value: unknown): value is SweepJob {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.sweepId === "string" &&
    /^[A-Za-z0-9._-]{1,96}$/u.test(value.sweepId) &&
    typeof value.mode === "string" &&
    persistedJobModes.has(value.mode as SweepPipelineMode) &&
    typeof value.status === "string" &&
    persistedJobStatuses.has(value.status as SweepJobStatus) &&
    typeof value.userAccount === "string" &&
    (value.userAccount === "pending" || /^0x[a-fA-F0-9]{40}$/u.test(value.userAccount)) &&
    Array.isArray(value.sourceChainIds) &&
    value.sourceChainIds.length > 0 &&
    value.sourceChainIds.length <= maxPersistedJobItems &&
    value.sourceChainIds.every((chainId) => Number.isSafeInteger(chainId) && chainId > 0) &&
    (
      (
        typeof value.destinationChainId === "number" &&
        Number.isSafeInteger(value.destinationChainId) &&
        value.destinationChainId > 0 &&
        typeof value.destinationSymbol === "string" &&
        /^[A-Za-z0-9._-]{1,16}$/u.test(value.destinationSymbol)
      ) ||
      (value.destinationChainId === undefined && value.destinationSymbol === undefined)
    ) &&
    (value.compareProviders === undefined || isSafePersistedLegacyCompareProviders(value.compareProviders)) &&
    isSafePersistedTransactionHashes(value.transactionHashes) &&
    isSafePersistedIdList(value.quoteIds) &&
    isSafePersistedIdList(value.pollingIds) &&
    (value.creditedRecoveryPollingIds === undefined || isSafePersistedIdList(value.creditedRecoveryPollingIds)) &&
    (value.creditedRecoveryQuoteIds === undefined || isSafePersistedIdList(value.creditedRecoveryQuoteIds)) &&
    (value.balanceVerifiedRecoveryQuoteIds === undefined || isSafePersistedIdList(value.balanceVerifiedRecoveryQuoteIds)) &&
    (value.executionAttempts === undefined || isSafeSweepJobExecutionAttempts(value.executionAttempts)) &&
    (value.assetOutcomes === undefined || isSafeSweepJobAssetOutcomes(value.assetOutcomes)) &&
    Array.isArray(value.errors) &&
    value.errors.length <= maxPersistedJobItems &&
    value.errors.every(
      (error) => typeof error === "string" && error.length > 0 && error.length <= maxPersistedJobTextLength,
    ) &&
    typeof value.createdAtUnixSeconds === "number" &&
    Number.isSafeInteger(value.createdAtUnixSeconds) &&
    value.createdAtUnixSeconds >= 0 &&
    typeof value.updatedAtUnixSeconds === "number" &&
    Number.isSafeInteger(value.updatedAtUnixSeconds) &&
    value.updatedAtUnixSeconds >= 0 &&
    isSafePersistedNonNegativeInteger(value.chainExecutionTotalCount) &&
    isSafePersistedNonNegativeInteger(value.chainExecutionCompletedCount) &&
    isSafePersistedNonNegativeInteger(value.chainExecutionFailedCount) &&
    isSafePersistedNonNegativeInteger(value.chainExecutionRemainingCount) &&
    (value.idempotencyKey === undefined ||
      (typeof value.idempotencyKey === "string" && /^[A-Za-z0-9._:-]{8,128}$/u.test(value.idempotencyKey))) &&
    (value.previewIntentHash === undefined || isSafePersistedHash(value.previewIntentHash)) &&
    (value.tokenRegistryHash === undefined || isSafePersistedHash(value.tokenRegistryHash)) &&
    (value.executionAuthorityProvenance === undefined
      || isSafeExecutionAuthorityProvenance(value.executionAuthorityProvenance)) &&
    isSweepJobStateConsistent(value as unknown as SweepJob)
  );
}

function sameImmutableBindingField(left: unknown, right: unknown): boolean {
  return typeof left === "object" || typeof right === "object"
    ? JSON.stringify(left) === JSON.stringify(right)
    : left === right;
}

function isSafeExecutionAuthorityProvenance(value: unknown): value is SweepJobExecutionAuthorityProvenance {
  if (!isRecord(value)) {
    return false;
  }
  const source = value["source"];
  const commonRequiredKeys = [
    "source",
    "packageName",
    "packageVersion",
    "platform",
    "architecture",
    "nodeRuntime",
    "keyId",
    "fileCount",
    "totalByteLength",
    "manifestSha256",
  ];
  const bundleTimelineKeys = ["validFromUnixSeconds", "validUntilUnixSeconds", "sequence"];
  const signedBundleKeys = [...commonRequiredKeys, ...bundleTimelineKeys, "publicKeyFingerprintSha256"];
  const allowedKeys = source === "installed-signed-bundle"
    ? new Set(signedBundleKeys)
    : new Set([...commonRequiredKeys, ...bundleTimelineKeys]);
  const keys = Object.keys(value);
  if (keys.some((key) => !allowedKeys.has(key))) {
    return false;
  }
  const requiredKeys = source === "installed-signed-bundle" ? signedBundleKeys : commonRequiredKeys;
  if (requiredKeys.some((key) => !(key in value))) {
    return false;
  }
  const boundedText = (field: string): boolean =>
    typeof value[field] === "string" && (value[field] as string).length > 0 && (value[field] as string).length <= 128;
  const positiveInt = (field: string): boolean =>
    Number.isSafeInteger(value[field]) && (value[field] as number) > 0;
  const hasAnyTimeline = bundleTimelineKeys.some((key) => key in value);
  if (
    hasAnyTimeline &&
    (
      !bundleTimelineKeys.every((key) => key in value && positiveInt(key)) ||
      (value["validUntilUnixSeconds"] as number) <= (value["validFromUnixSeconds"] as number)
    )
  ) {
    return false;
  }
  const validSource =
    source === "installed-signed-bundle" ||
    source === "verified-installed-cli" ||
    source === "local-operator-policy";
  return validSource
    && ["packageName", "packageVersion", "platform", "architecture", "nodeRuntime", "keyId"].every(boundedText)
    && ["fileCount", "totalByteLength"].every(positiveInt)
    && typeof value["manifestSha256"] === "string"
    && /^[a-f0-9]{64}$/u.test(value["manifestSha256"] as string)
    && (
      source !== "installed-signed-bundle" ||
      (
        typeof value["publicKeyFingerprintSha256"] === "string" &&
        /^[a-f0-9]{64}$/u.test(value["publicKeyFingerprintSha256"] as string)
      )
    );
}

function cloneAssetOutcomes(outcomes: SweepAssetExecutionOutcome[]): SweepAssetExecutionOutcome[] {
  return outcomes.map((outcome) => ({ ...outcome }));
}

export function isSafeSweepJobAssetOutcomes(value: unknown): value is SweepAssetExecutionOutcome[] {
  if (!Array.isArray(value) || value.length > maxPersistedJobItems) {
    return false;
  }
  return value.every(isSafeSweepJobAssetOutcome);
}

function isSafeSweepJobAssetOutcome(value: unknown): value is SweepAssetExecutionOutcome {
  if (!isRecord(value)) {
    return false;
  }
  const allowedKeys = new Set([
    "status",
    "chainId",
    "symbol",
    "stepType",
    "targetChainId",
    "targetSymbol",
    "estimatedUsdValue",
    "estimatedFeesUsd",
    "reasonCode",
    "reason",
  ]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    return false;
  }
  return (
    (value["status"] === "completed" ||
      value["status"] === "submitted" ||
      value["status"] === "failed" ||
      value["status"] === "skipped") &&
    Number.isSafeInteger(value["chainId"]) &&
    (value["chainId"] as number) > 0 &&
    isSafePersistedSymbol(value["symbol"]) &&
    (value["stepType"] === undefined ||
      value["stepType"] === "swap" ||
      value["stepType"] === "bridge" ||
      value["stepType"] === "gas_top_up" ||
      value["stepType"] === "native_bridge") &&
    (value["targetChainId"] === undefined ||
      (Number.isSafeInteger(value["targetChainId"]) && (value["targetChainId"] as number) > 0)) &&
    (value["targetSymbol"] === undefined || isSafePersistedSymbol(value["targetSymbol"])) &&
    (value["estimatedUsdValue"] === undefined || isSafePersistedDecimal(value["estimatedUsdValue"])) &&
    (value["estimatedFeesUsd"] === undefined || isSafePersistedDecimal(value["estimatedFeesUsd"])) &&
    (value["reasonCode"] === undefined || isSafePersistedShortText(value["reasonCode"])) &&
    (value["reason"] === undefined || isSafePersistedShortText(value["reason"]))
  );
}

export function assertPersistableSweepJob(value: unknown): asserts value is SweepJob {
  if (!isPersistedSweepJob(value)) {
    throw new SweepDustError("Sweep job persisted state is invalid", "INVARIANT_FAILED", {
      field: "jobState",
    });
  }
}

function isSafePersistedNonNegativeInteger(value: unknown): value is number | undefined {
  return value === undefined ||
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maxPersistedJobItems);
}

function isSafePersistedTransactionHashes(value: unknown): value is HexData[] | undefined {
  return (
    value === undefined ||
    (Array.isArray(value) && value.length <= 512 && new Set(value).size === value.length &&
      value.every(
        (hash) => typeof hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(hash),
      ))
  );
}

function isSafePersistedLegacyCompareProviders(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= persistedLegacyCompareProviders.size &&
      new Set(value).size === value.length &&
      value.every(
        (provider) =>
          typeof provider === "string" &&
          persistedLegacyCompareProviders.has(provider),
      ))
  );
}

function isSafePersistedHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function isSafePersistedSymbol(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,32}$/u.test(value);
}

function isSafePersistedDecimal(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && /^\d+(?:\.\d+)?$/u.test(value);
}

function isSafePersistedShortText(value: unknown): value is string {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxPersistedJobTextLength &&
    /^[A-Za-z0-9 ._:/-]+$/u.test(value);
}

function isSafePersistedIdList(value: unknown): value is string[] {
  return Array.isArray(value) &&
    value.length <= 512 &&
    new Set(value).size === value.length &&
    value.every(isSafePersistedId);
}

function isSafePersistedId(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  try {
    assertSafeAgentWalletId(value, "quoteIds");
    return true;
  } catch {
    return false;
  }
}

export function isSafeSweepJobExecutionAttempts(value: unknown): value is SweepJobExecutionAttempt[] {
  if (!Array.isArray(value) || value.length > 512) {
    return false;
  }
  const quoteIds = new Set<string>();
  for (const attempt of value) {
    if (
      !isRecord(attempt) ||
      Object.keys(attempt).some((key) => ![
        "quoteId",
        "pollingId",
        "executionGroupChainId",
        "executionGroupStepCount",
        "stepType",
        "postExecutionSourceBalanceCheck",
        "postExecutionDestinationBalanceCheck",
        "phase",
        "quoteExpiresAtUnixSeconds",
      ].includes(key)) ||
      !isSafePersistedId(attempt["quoteId"]) ||
      (attempt["pollingId"] !== undefined && !isSafePersistedId(attempt["pollingId"])) ||
      (attempt["phase"] !== undefined &&
        attempt["phase"] !== "before_submit" &&
        attempt["phase"] !== "submitted") ||
      (attempt["phase"] === "before_submit" && attempt["pollingId"] !== undefined) ||
      (attempt["stepType"] !== undefined && !isSweepStepType(attempt["stepType"])) ||
      (attempt["postExecutionSourceBalanceCheck"] !== undefined &&
        !isPostExecutionSourceBalanceCheck(attempt["postExecutionSourceBalanceCheck"])) ||
      (attempt["postExecutionDestinationBalanceCheck"] !== undefined &&
        !isPostExecutionDestinationBalanceCheck(attempt["postExecutionDestinationBalanceCheck"])) ||
      ((attempt["stepType"] === "swap" || attempt["stepType"] === "bridge") &&
        !isPostExecutionSourceBalanceCheck(attempt["postExecutionSourceBalanceCheck"])) ||
      ((attempt["stepType"] === undefined ||
        attempt["stepType"] === "gas_top_up" ||
        attempt["stepType"] === "native_bridge") &&
        attempt["postExecutionSourceBalanceCheck"] !== undefined) ||
      (isPostExecutionSourceBalanceCheck(attempt["postExecutionSourceBalanceCheck"]) &&
        attempt["postExecutionSourceBalanceCheck"].chainId !== attempt["executionGroupChainId"]) ||
      (attempt["stepType"] === "swap" && attempt["postExecutionDestinationBalanceCheck"] !== undefined) ||
      (isPostExecutionDestinationBalanceCheck(attempt["postExecutionDestinationBalanceCheck"]) &&
        attempt["postExecutionDestinationBalanceCheck"].chainId === attempt["executionGroupChainId"]) ||
      (attempt["quoteExpiresAtUnixSeconds"] !== undefined &&
        (!Number.isSafeInteger(attempt["quoteExpiresAtUnixSeconds"]) ||
          (attempt["quoteExpiresAtUnixSeconds"] as number) <= 0)) ||
      !Number.isSafeInteger(attempt["executionGroupChainId"]) ||
      (attempt["executionGroupChainId"] as number) <= 0 ||
      !Number.isSafeInteger(attempt["executionGroupStepCount"]) ||
      (attempt["executionGroupStepCount"] as number) <= 0 ||
      (attempt["executionGroupStepCount"] as number) > 512 ||
      quoteIds.has(attempt["quoteId"] as string)
    ) {
      return false;
    }
    quoteIds.add(attempt["quoteId"] as string);
  }
  return true;
}

export function assertSweepJobStateConsistent(job: SweepJob): void {
  if (!isSweepJobStateConsistent(job)) {
    throw new SweepDustError("Sweep job persisted state is inconsistent", "INVARIANT_FAILED", {
      field: "jobState",
    });
  }
}

export function isSweepJobStateConsistent(job: SweepJob): boolean {
  const sourceChainIds = new Set(job.sourceChainIds);
  if (
    sourceChainIds.size !== job.sourceChainIds.length ||
    job.sourceChainIds.some((chainId) => !Number.isSafeInteger(chainId) || chainId <= 0)
  ) {
    return false;
  }

  const quoteIds = new Set(job.quoteIds);
  const pollingIds = new Set(job.pollingIds);
  if (
    (job.creditedRecoveryQuoteIds ?? []).some((quoteId) => !quoteIds.has(quoteId)) ||
    (job.balanceVerifiedRecoveryQuoteIds ?? []).some((quoteId) => !quoteIds.has(quoteId)) ||
    (job.creditedRecoveryPollingIds ?? []).some((pollingId) => !pollingIds.has(pollingId))
  ) {
    return false;
  }

  const attempts = job.executionAttempts ?? [];
  if (attempts.length > 0 && job.mode !== "execute") {
    return false;
  }
  const attemptPollingIds = new Set<string>();
  const groupSizes = new Map<number, { expected: number; actual: number }>();
  for (const attempt of attempts) {
    if (
      !quoteIds.has(attempt.quoteId) ||
      !sourceChainIds.has(attempt.executionGroupChainId) ||
      (attempt.pollingId !== undefined && (!pollingIds.has(attempt.pollingId) || attemptPollingIds.has(attempt.pollingId)))
    ) {
      return false;
    }
    if (attempt.pollingId) {
      attemptPollingIds.add(attempt.pollingId);
    }
    const group = groupSizes.get(attempt.executionGroupChainId) ?? {
      expected: attempt.executionGroupStepCount,
      actual: 0,
    };
    if (group.expected !== attempt.executionGroupStepCount) {
      return false;
    }
    group.actual += 1;
    if (group.actual > group.expected) {
      return false;
    }
    groupSizes.set(attempt.executionGroupChainId, group);
  }

  const counts = [
    job.chainExecutionTotalCount,
    job.chainExecutionCompletedCount,
    job.chainExecutionFailedCount,
    job.chainExecutionRemainingCount,
  ];
  if (counts.every((value) => value !== undefined)) {
    const total = job.chainExecutionTotalCount!;
    const completed = job.chainExecutionCompletedCount!;
    const failed = job.chainExecutionFailedCount!;
    const remaining = job.chainExecutionRemainingCount!;
    if (
      total > sourceChainIds.size ||
      completed + failed + remaining !== total
    ) {
      return false;
    }
  }
  return true;
}

export function mergeSweepJobExecutionAttempt(
  attempts: SweepJobExecutionAttempt[],
  checkpoint: SweepJobExecutionAttemptCheckpoint,
): SweepJobExecutionAttempt[] {
  if (!isSafeSweepJobExecutionAttempts([checkpoint])) {
    throw new SweepDustError("Unsafe execution attempt checkpoint", "INVARIANT_FAILED", {
      field: "executionAttempts",
    });
  }
  const existing = attempts.find((attempt) => attempt.quoteId === checkpoint.quoteId);
  if (
    existing &&
    (
      existing.executionGroupChainId !== checkpoint.executionGroupChainId ||
      existing.executionGroupStepCount !== checkpoint.executionGroupStepCount ||
      (existing.pollingId !== undefined && checkpoint.pollingId !== undefined && existing.pollingId !== checkpoint.pollingId) ||
      (existing.quoteExpiresAtUnixSeconds !== undefined &&
        existing.quoteExpiresAtUnixSeconds !== checkpoint.quoteExpiresAtUnixSeconds) ||
      (existing.stepType !== undefined && existing.stepType !== checkpoint.stepType) ||
      (existing.postExecutionSourceBalanceCheck !== undefined &&
        !samePostExecutionSourceBalanceCheck(
          existing.postExecutionSourceBalanceCheck,
          checkpoint.postExecutionSourceBalanceCheck,
        )) ||
      (existing.postExecutionDestinationBalanceCheck !== undefined &&
        !samePostExecutionDestinationBalanceCheck(
          existing.postExecutionDestinationBalanceCheck,
          checkpoint.postExecutionDestinationBalanceCheck,
        )) ||
      (existing.phase === "submitted" && checkpoint.phase !== "submitted")
    )
  ) {
    throw new SweepDustError("Execution attempt checkpoint binding changed", "INVARIANT_FAILED", {
      field: "executionAttempts",
    });
  }
  const merged = existing
    ? attempts.map((attempt) => attempt.quoteId === checkpoint.quoteId
      ? {
        ...attempt,
        phase: checkpoint.phase,
        stepType: checkpoint.stepType,
        quoteExpiresAtUnixSeconds: checkpoint.quoteExpiresAtUnixSeconds,
        ...(checkpoint.postExecutionSourceBalanceCheck
          ? { postExecutionSourceBalanceCheck: { ...checkpoint.postExecutionSourceBalanceCheck } }
          : {}),
        ...(checkpoint.postExecutionDestinationBalanceCheck
          ? { postExecutionDestinationBalanceCheck: { ...checkpoint.postExecutionDestinationBalanceCheck } }
          : {}),
        ...(checkpoint.pollingId ? { pollingId: checkpoint.pollingId } : {}),
      }
      : { ...attempt })
    : [...attempts.map((attempt) => ({ ...attempt })), { ...checkpoint }];
  if (!isSafeSweepJobExecutionAttempts(merged)) {
    throw new SweepDustError("Unsafe execution attempt checkpoint", "INVARIANT_FAILED", {
      field: "executionAttempts",
    });
  }
  return merged;
}

function cloneExecutionAttempts(attempts: SweepJobExecutionAttempt[]): SweepJobExecutionAttempt[] {
  return attempts.map((attempt) => ({
    ...attempt,
    ...(attempt.postExecutionSourceBalanceCheck
      ? { postExecutionSourceBalanceCheck: { ...attempt.postExecutionSourceBalanceCheck } }
      : {}),
    ...(attempt.postExecutionDestinationBalanceCheck
      ? { postExecutionDestinationBalanceCheck: { ...attempt.postExecutionDestinationBalanceCheck } }
      : {}),
  }));
}

function isSweepStepType(value: unknown): value is SweepStep["type"] {
  return value === "swap" || value === "bridge" || value === "gas_top_up" || value === "native_bridge";
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
