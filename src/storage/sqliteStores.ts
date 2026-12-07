import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { SweepDustError } from "../domain/errors.js";
import type { AuditEvent, AuditEventType } from "../domain/types.js";
import {
  assertDuplicateExecutionReservationBinding,
  assertCancelSweepJobIfUnchangedInput,
  assertExecutionReservationInput,
  assertSweepJobExecutionLeaseInput,
  assertSweepJobExecutionLeaseOwner,
  assertSweepJobListLimit,
  assertPersistableSweepJob,
  assertSafeSweepJobPatch,
  assertSweepJobExecutionBindingImmutable,
  cloneJob,
  isPersistedSweepJob,
  isTerminalSweepJobStatus,
  type CreateSweepJobInput,
  type CancelSweepJobIfUnchangedInput,
  type ReserveSweepExecutionInput,
  type SweepJob,
  type SweepExecutionReservation,
  type SweepJobExecutionLeaseInput,
  type SweepJobStatus,
  type SweepJobStore,
  type SweepJobSummary,
  type SweepJobTransitionWithAuditInput,
  type SweepJobTransitionWithAuditResult,
} from "../jobs/sweepJobStore.js";
import {
  assertAuditCapacity,
  auditStorageOverheadBytesPerEvent,
  cloneEvent,
  createBoundedAuditEvent,
  isUnchangedPendingAuditEvent,
  parsePersistedAuditEvent,
  type StatusStore,
} from "../status/statusStore.js";
import {
  isEncryptedJsonEnvelope,
  parseMaybeEncryptedJson,
  serializeMaybeEncryptedJson,
} from "./encryptedJson.js";
import { readBoundedUtf8File } from "./boundedFile.js";
import type { LocalStateOptions } from "./localState.js";
import {
  assertOwnedDedicatedStoreFilePath,
  hardenPrivateLocalPath,
} from "./privateLocalPath.js";

type Clock = () => number;
type JsonRecord = Record<string, unknown>;
type SqliteValue = string | number | null | Buffer;

interface SqliteStatement {
  run(...values: SqliteValue[]): unknown;
  get(...values: SqliteValue[]): unknown;
  all(...values: SqliteValue[]): unknown[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type SqliteModule = {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean; timeout?: number }) => SqliteDatabase;
  backup?: (sourceDb: SqliteDatabase, path: string, options?: { rate?: number }) => Promise<number>;
};

export type SqliteIntegrityState = "missing" | "pass" | "fail";

export const currentSqliteSchemaVersion = 2;

const require = createRequire(import.meta.url);
let cachedSqlite: SqliteModule | undefined;

const sqlitePayloadFormat = "sweep-dust-sqlite-payload";
const sqlitePayloadMissingKeyMessage =
  "SQLite payload is encrypted; set SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY to read it";
const sqlitePayloadWrongKeyMessage =
  "SQLite payload could not be decrypted with the configured encryption key";
const maxSqlitePayloadBytes = 2 * 1024 * 1024;
const sqliteJobProjection = [
  "sweep_id",
  "idempotency_key",
  "preview_intent_hash",
  "status",
  "updated_at_unix_seconds",
  "job_json",
  "binding_hash",
].join(", ");
const sqliteAuditProjection = [
  "id",
  "sweep_id",
  "timestamp_unix_seconds",
  "event_json",
  "binding_hash",
].join(", ");
const sqliteAuditHeadProjection = [
  "sweep_id",
  "event_count",
  "last_event_id",
  "binding_hash",
].join(", ");

export class SqliteSweepJobStore implements SweepJobStore {
  private readonly db: SqliteDatabase;

  constructor(
    private readonly sqlitePath: string,
    private readonly clock: Clock = () => Math.floor(Date.now() / 1_000),
    private readonly options: LocalStateOptions = {},
  ) {
    const db = openInitializedDatabase(sqlitePath);
    try {
      assertSqliteJobIndexBindings(db, this.options);
      assertSqliteAuditIndexBindings(db, this.options);
    } catch (error) {
      db.close();
      throw error;
    }
    this.db = db;
  }

  create(input: CreateSweepJobInput): SweepJob {
    return this.transaction(() => {
      if (this.get(input.sweepId)) {
        throw new Error(`Sweep job ${input.sweepId} already exists`);
      }
      const job = createQueuedJob(input, this.clock());
      this.upsertJob(job);
      return cloneJob(job);
    });
  }

  reserveExecution(input: ReserveSweepExecutionInput): SweepExecutionReservation {
    assertExecutionReservationInput(input);
    return this.transaction(() => {
      assertSqliteJobIndexBindings(this.db, this.options);
      if (
        (input.idempotencyKey && this.hasReplayTombstone("idempotency_key_binding", input.idempotencyKey)) ||
        this.hasReplayTombstone("preview_intent_binding", input.previewIntentHash)
      ) {
        throw new SweepDustError(
          "Execution reservation was already consumed and retained as a replay tombstone",
          "PREVIEW_INTENT_REPLAYED",
        );
      }
      if (input.idempotencyKey) {
        const existing = this.findByIdempotencyKey(input.idempotencyKey);
        if (existing) {
          assertDuplicateExecutionReservationBinding(existing, input);
          return { job: existing, duplicate: true };
        }
      }
      if (this.findByPreviewIntentHash(input.previewIntentHash)) {
        throw new SweepDustError(
          "Preview was already submitted with another idempotency key",
          "PREVIEW_INTENT_REPLAYED",
        );
      }
      if (this.findActive()) {
        throw new SweepDustError(
          "Another Sweep Dust execution is already active",
          "ACTIVE_JOB_EXISTS",
        );
      }
      if (this.get(input.sweepId)) {
        throw new Error(`Sweep job ${input.sweepId} already exists`);
      }
      const job = createQueuedJob(input, this.clock());
      this.upsertJob(job);
      return { job: cloneJob(job), duplicate: false };
    });
  }

  acquireExecutionLease(input: SweepJobExecutionLeaseInput): boolean {
    assertSweepJobExecutionLeaseInput(input);
    return this.transaction(() => {
      const job = this.get(input.sweepId);
      if (!job) {
        throw new SweepDustError("Sweep job execution lease target does not exist", "INVARIANT_FAILED");
      }
      if (isTerminalSweepJobStatus(job.status)) {
        return false;
      }
      const ownerHash = executionLeaseOwnerHash(input.ownerToken);
      const row = this.db.prepare(
        "select owner_hash, expires_at_unix_seconds from sweep_execution_leases where sweep_id = ?",
      ).get(input.sweepId);
      if (isRecord(row)) {
        const existingOwnerHash = row["owner_hash"];
        const expiresAtUnixSeconds = row["expires_at_unix_seconds"];
        if (
          typeof existingOwnerHash !== "string" ||
          !Number.isSafeInteger(expiresAtUnixSeconds) ||
          (expiresAtUnixSeconds as number) < 0
        ) {
          throw new SweepDustError("SQLite execution lease row is invalid", "INVARIANT_FAILED");
        }
        if ((expiresAtUnixSeconds as number) > input.nowUnixSeconds && existingOwnerHash !== ownerHash) {
          return false;
        }
      }
      this.db.prepare(`
        insert into sweep_execution_leases (sweep_id, owner_hash, expires_at_unix_seconds)
        values (?, ?, ?)
        on conflict(sweep_id) do update set
          owner_hash = excluded.owner_hash,
          expires_at_unix_seconds = excluded.expires_at_unix_seconds
      `).run(input.sweepId, ownerHash, input.nowUnixSeconds + input.ttlSeconds);
      return true;
    });
  }

  renewExecutionLease(input: SweepJobExecutionLeaseInput): boolean {
    assertSweepJobExecutionLeaseInput(input);
    return this.transaction(() => {
      const ownerHash = executionLeaseOwnerHash(input.ownerToken);
      const result = this.db.prepare(`
        update sweep_execution_leases
        set expires_at_unix_seconds = ?
        where sweep_id = ? and owner_hash = ? and expires_at_unix_seconds > ?
      `).run(
        input.nowUnixSeconds + input.ttlSeconds,
        input.sweepId,
        ownerHash,
        input.nowUnixSeconds,
      );
      return sqliteChanges(result) === 1;
    });
  }

  updateWithExecutionLease(
    input: SweepJobExecutionLeaseInput,
    patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>,
  ): SweepJob | undefined {
    assertSweepJobExecutionLeaseInput(input);
    assertSafeSweepJobPatch(patch);
    return this.transaction(() => {
      const job = this.get(input.sweepId);
      if (!job || isTerminalSweepJobStatus(job.status)) {
        return undefined;
      }
      const renewed = this.db.prepare(`
        update sweep_execution_leases
        set expires_at_unix_seconds = ?
        where sweep_id = ? and owner_hash = ? and expires_at_unix_seconds > ?
      `).run(
        input.nowUnixSeconds + input.ttlSeconds,
        input.sweepId,
        executionLeaseOwnerHash(input.ownerToken),
        input.nowUnixSeconds,
      );
      if (sqliteChanges(renewed) !== 1) {
        return undefined;
      }
      return this.updateCurrent(input.sweepId, patch);
    });
  }

  transitionWithAudit(
    input: SweepJobTransitionWithAuditInput,
  ): SweepJobTransitionWithAuditResult | undefined {
    assertSafeSweepJobPatch(input.patch);
    if (input.executionLease) {
      assertSweepJobExecutionLeaseInput(input.executionLease);
      if (input.executionLease.sweepId !== input.sweepId) {
        throw new SweepDustError("Sweep transition lease targets another job", "INVARIANT_FAILED");
      }
    }
    return this.transaction(() => {
      const existing = this.get(input.sweepId);
      if (!existing || isTerminalSweepJobStatus(existing.status)) {
        return undefined;
      }
      if (input.executionLease) {
        const renewed = this.db.prepare(`
          update sweep_execution_leases
          set expires_at_unix_seconds = ?
          where sweep_id = ? and owner_hash = ? and expires_at_unix_seconds > ?
        `).run(
          input.executionLease.nowUnixSeconds + input.executionLease.ttlSeconds,
          input.sweepId,
          executionLeaseOwnerHash(input.executionLease.ownerToken),
          input.executionLease.nowUnixSeconds,
        );
        if (sqliteChanges(renewed) !== 1) {
          return undefined;
        }
      }
      const job = this.updateCurrent(input.sweepId, input.patch);
      const event = appendSqliteAuditEvent(
        this.db,
        input.sweepId,
        input.audit.type,
        input.audit.userVisibleMessage,
        input.audit.metadata ?? {},
        this.clock(),
        this.options,
      );
      return { job, event };
    });
  }

  releaseExecutionLease(sweepId: string, ownerToken: string): void {
    assertSweepJobExecutionLeaseOwner(ownerToken);
    this.transaction(() => {
      this.db.prepare(
        "delete from sweep_execution_leases where sweep_id = ? and owner_hash = ?",
      ).run(sweepId, executionLeaseOwnerHash(ownerToken));
    });
  }

  update(
    sweepId: string,
    patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>,
  ): SweepJob {
    assertSafeSweepJobPatch(patch);
    return this.transaction(() => this.updateCurrent(sweepId, patch));
  }

  cancelIfUnchangedAndUnsubmitted(
    sweepId: string,
    input: CancelSweepJobIfUnchangedInput,
  ): SweepJob | undefined {
    assertCancelSweepJobIfUnchangedInput(input);
    return this.transaction(() => {
      const current = this.get(sweepId);
      const leaseRow = this.db.prepare(
        "select owner_hash, expires_at_unix_seconds from sweep_execution_leases where sweep_id = ?",
      ).get(sweepId);
      if (isRecord(leaseRow)) {
        const ownerHash = leaseRow["owner_hash"];
        const expiresAtUnixSeconds = leaseRow["expires_at_unix_seconds"];
        if (
          typeof ownerHash !== "string"
          || !Number.isSafeInteger(expiresAtUnixSeconds)
          || (expiresAtUnixSeconds as number) < 0
        ) {
          throw new SweepDustError("SQLite execution lease row is invalid", "INVARIANT_FAILED");
        }
        if ((expiresAtUnixSeconds as number) > input.nowUnixSeconds) {
          return undefined;
        }
      }
      if (
        !current
        || current.status !== input.expectedStatus
        || current.updatedAtUnixSeconds !== input.expectedUpdatedAtUnixSeconds
        || current.quoteIds.length > 0
        || current.pollingIds.length > 0
        || current.transactionHashes.length > 0
        || (current.executionAttempts?.length ?? 0) > 0
      ) {
        return undefined;
      }
      return this.updateCurrent(sweepId, {
        status: "cancelled",
        errors: [...current.errors, input.errorCode],
      });
    });
  }

  private updateCurrent(
    sweepId: string,
    patch: Partial<Omit<SweepJob, "sweepId" | "createdAtUnixSeconds">>,
  ): SweepJob {
    const existing = this.get(sweepId);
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
        ? patch.executionAttempts.map((attempt) => ({ ...attempt }))
        : (existing.executionAttempts ?? []).map((attempt) => ({ ...attempt })),
      assetOutcomes: patch.assetOutcomes
        ? patch.assetOutcomes.map((outcome) => ({ ...outcome }))
        : (existing.assetOutcomes ?? []).map((outcome) => ({ ...outcome })),
      errors: patch.errors ? [...patch.errors] : [...existing.errors],
      updatedAtUnixSeconds: Math.max(existing.updatedAtUnixSeconds, this.clock()),
    };
    this.upsertJob(updated);
    return cloneJob(updated);
  }

  get(sweepId: string): SweepJob | undefined {
    const row = this.db.prepare(`select ${sqliteJobProjection} from sweep_jobs where sweep_id = ?`).get(sweepId);
    return parseJobRow(row, this.options);
  }

  findByIdempotencyKey(idempotencyKey: string): SweepJob | undefined {
    const row = this.db.prepare(
      `select ${sqliteJobProjection} from sweep_jobs where idempotency_key = ?`,
    ).get(idempotencyKey);
    return parseJobRow(row, this.options);
  }

  findByPreviewIntentHash(previewIntentHash: string): SweepJob | undefined {
    const row = this.db.prepare(
      `select ${sqliteJobProjection} from sweep_jobs where preview_intent_hash = ?`,
    ).get(previewIntentHash);
    return parseJobRow(row, this.options);
  }

  private hasReplayTombstone(
    column: "idempotency_key_binding" | "preview_intent_binding",
    value: string,
  ): boolean {
    const row = this.db.prepare(
      `select count(*) as count from sweep_replay_tombstones where ${column} = ?`,
    ).get(replayTombstoneBinding(value, column, this.options));
    return readCount(row) > 0;
  }

  findActive(): SweepJob | undefined {
    const row = this.db.prepare(
      `select ${sqliteJobProjection} from sweep_jobs where status in ('queued', 'running', 'awaiting_mfa') order by updated_at_unix_seconds desc limit 1`,
    ).get();
    return parseJobRow(row, this.options);
  }

  list(limit?: number): SweepJob[] {
    const rows = limit === undefined
      ? this.db.prepare(`select ${sqliteJobProjection} from sweep_jobs order by updated_at_unix_seconds desc`).all()
      : this.db.prepare(
        `select ${sqliteJobProjection} from sweep_jobs order by updated_at_unix_seconds desc limit ?`,
      ).all(assertSweepJobListLimit(limit));
    return rows
      .map((row) => parseJobRow(row, this.options))
      .filter((job): job is SweepJob => job !== undefined);
  }

  summary(): SweepJobSummary {
    const row = this.db.prepare(`select
      count(*) as total,
      coalesce(sum(case when status = 'queued' then 1 else 0 end), 0) as queued,
      coalesce(sum(case when status = 'running' then 1 else 0 end), 0) as running,
      coalesce(sum(case when status = 'awaiting_mfa' then 1 else 0 end), 0) as awaiting_mfa,
      coalesce(sum(case when status = 'completed' then 1 else 0 end), 0) as completed,
      coalesce(sum(case when status = 'failed' then 1 else 0 end), 0) as failed,
      coalesce(sum(case when status = 'cancelled' then 1 else 0 end), 0) as cancelled,
      max(updated_at_unix_seconds) as latest_updated_at_unix_seconds
      from sweep_jobs`).get();
    return parseSqliteJobSummary(row);
  }

  close(): void {
    this.db.close();
  }

  private upsertJob(job: SweepJob): void {
    assertPersistableSweepJob(job);
    const jobJson = serializeSqlitePayload(job, this.options);
    const bindingHash = this.options.encryptionKey
      ? sqliteJobBindingHash(job, jobJson, this.options.encryptionKey)
      : null;
    this.db.prepare(
      `insert into sweep_jobs (
        sweep_id,
        idempotency_key,
        preview_intent_hash,
        status,
        updated_at_unix_seconds,
        job_json,
        binding_hash
      ) values (?, ?, ?, ?, ?, ?, ?)
      on conflict(sweep_id) do update set
        idempotency_key = excluded.idempotency_key,
        preview_intent_hash = excluded.preview_intent_hash,
        status = excluded.status,
        updated_at_unix_seconds = excluded.updated_at_unix_seconds,
        job_json = excluded.job_json,
        binding_hash = excluded.binding_hash`,
    ).run(
      job.sweepId,
      job.idempotencyKey ?? null,
      job.previewIntentHash ?? null,
      job.status,
      job.updatedAtUnixSeconds,
      jobJson,
      bindingHash,
    );
  }

  private transaction<T>(run: () => T): T {
    this.db.exec("begin immediate");
    try {
      const result = run();
      this.db.exec("commit");
      return result;
    } catch (error) {
      this.db.exec("rollback");
      throw error;
    }
  }
}

export class SqliteStatusStore implements StatusStore {
  private readonly db: SqliteDatabase;

  constructor(
    private readonly sqlitePath: string,
    private readonly clock: Clock = () => Math.floor(Date.now() / 1_000),
    private readonly options: LocalStateOptions = {},
  ) {
    const db = openInitializedDatabase(sqlitePath);
    try {
      assertSqliteAuditIndexBindings(db, this.options);
    } catch (error) {
      db.close();
      throw error;
    }
    this.db = db;
  }

  addEvent(
    sweepId: string,
    type: AuditEventType,
    userVisibleMessage: string,
    metadata: Record<string, unknown> = {},
  ): AuditEvent {
    return transaction(this.db, () => appendSqliteAuditEvent(
      this.db,
      sweepId,
      type,
      userVisibleMessage,
      metadata,
      this.clock(),
      this.options,
    ));
  }

  events(sweepId: string): AuditEvent[] {
    assertSqliteAuditSequenceIntegrity(this.db, sweepId, this.options);
    return this.db.prepare(`select ${sqliteAuditProjection} from audit_events where sweep_id = ? order by rowid asc`)
      .all(sweepId)
      .map((row) => parseAuditEventRow(row, this.options))
      .filter((event): event is AuditEvent => event !== undefined)
      .map(cloneEvent);
  }

  close(): void {
    this.db.close();
  }
}

function appendSqliteAuditEvent(
  db: SqliteDatabase,
  sweepId: string,
  type: AuditEventType,
  userVisibleMessage: string,
  metadata: Record<string, unknown>,
  timestampUnixSeconds: number,
  options: LocalStateOptions,
): AuditEvent {
  assertSqliteAuditSequenceIntegrity(db, sweepId, options);
  const countRow = db.prepare("select count(*) as count from audit_events where sweep_id = ?").get(sweepId);
  const eventCount = readCount(countRow);
  const event = createBoundedAuditEvent({
    sweepId,
    type,
    userVisibleMessage,
    metadata,
    timestampUnixSeconds,
    sequence: eventCount + 1,
  });
  if (eventCount > 0) {
    const previousRow = db.prepare(
      `select ${sqliteAuditProjection} from audit_events where sweep_id = ? order by rowid desc limit 1`,
    ).get(sweepId);
    const previous = parseAuditEventRow(previousRow, options);
    if (previous && isUnchangedPendingAuditEvent(previous, event)) {
      return cloneEvent(previous);
    }
  }
  const eventJson = serializeSqlitePayload(event, options);
  const payloadBytes = readCount(db.prepare(
    "select coalesce(sum(length(cast(event_json as blob))), 0) as count from audit_events where sweep_id = ?",
  ).get(sweepId));
  assertAuditCapacity(
    type,
    eventCount,
    payloadBytes + eventCount * auditStorageOverheadBytesPerEvent,
    Buffer.byteLength(eventJson, "utf8") + auditStorageOverheadBytesPerEvent,
  );
  const bindingHash = options.encryptionKey
    ? sqliteAuditBindingHash(event, eventJson, options.encryptionKey)
    : null;
  db.prepare(
    `insert into audit_events (
      id,
      sweep_id,
      timestamp_unix_seconds,
      event_json,
      binding_hash
    ) values (?, ?, ?, ?, ?)`,
  ).run(event.id, event.sweepId, event.timestampUnixSeconds, eventJson, bindingHash);
  const headBindingHash = options.encryptionKey
    ? sqliteAuditHeadBindingHash(event.sweepId, eventCount + 1, event.id, options.encryptionKey)
    : null;
  db.prepare(
    `insert into audit_heads (sweep_id, event_count, last_event_id, binding_hash)
     values (?, ?, ?, ?)
     on conflict(sweep_id) do update set
       event_count = excluded.event_count,
       last_event_id = excluded.last_event_id,
       binding_hash = excluded.binding_hash`,
  ).run(event.sweepId, eventCount + 1, event.id, headBindingHash);
  updateSqliteAuditGlobalHead(db, options);
  return cloneEvent(event);
}

export function readSqliteAuditEvents(
  sqlitePath: string,
  sweepId?: string,
  options: LocalStateOptions = {},
): AuditEvent[] {
  const db = openInitializedDatabase(sqlitePath);
  try {
    assertSqliteAuditIndexBindings(db, options);
    assertSqliteAuditSequenceIntegrity(db, sweepId, options);
    const rows = sweepId
      ? db.prepare(`select ${sqliteAuditProjection} from audit_events where sweep_id = ? order by rowid asc`).all(sweepId)
      : db.prepare(`select ${sqliteAuditProjection} from audit_events order by rowid asc`).all();
    return rows
      .map((row) => parseAuditEventRow(row, options))
      .filter((event): event is AuditEvent => event !== undefined)
      .map(cloneEvent);
  } finally {
    db.close();
  }
}

export interface VerifiedSqliteBackupReport {
  ok: true;
  pageCount: number;
  byteCount: number;
  jobCount: number;
  auditEventCount: number;
}

export const verifiedSqliteBackupStaleAfterSeconds = 24 * 60 * 60;
const sqliteBackupReceiptFormat = "sweep-dust-sqlite-backup-receipt";
const maxSqliteBackupReceiptBytes = 16 * 1024;

export interface VerifiedSqliteBackupReceiptHealth {
  status: "pass" | "stale" | "missing" | "unavailable";
  ageSeconds: number | null;
}

export interface VerifiedSqliteMigrationBackupReport extends VerifiedSqliteBackupReport {
  schemaVersion: number;
}

export interface SqliteSchemaMigrationReport {
  ok: true;
  fromVersion: number;
  toVersion: number;
  backup: VerifiedSqliteMigrationBackupReport;
}

export interface SqlitePrunePolicy {
  nowUnixSeconds: number;
  olderThanSeconds: number;
  retainTerminalCount: number;
  maxDeleteCount: number;
  apply?: boolean;
  backupPath?: string;
}

export interface SqlitePruneReport {
  ok: true;
  status: "planned" | "applied";
  eligibleJobCount: number;
  selectedJobCount: number;
  deletedJobCount: number;
  deletedAuditEventCount: number;
  replayTombstoneCount: number;
  backupVerified: boolean;
  vacuumRecommended: boolean;
}

export function verifySqliteBackup(
  backupPath: string,
  options: LocalStateOptions = {},
): VerifiedSqliteBackupReport {
  assertExistingRegularSqliteFile(backupPath, "SQLite backup does not exist");
  const db = openReadOnlyVerificationDatabase(backupPath);
  try {
    assertSqliteQuickCheck(db);
    assertSqliteJobIndexBindings(db, options, true);
    assertSqliteAuditIndexBindings(db, options, true);
    assertSqliteAuditSequenceIntegrity(db, undefined, options);
    const pageCount = readCount(db.prepare("select page_count as count from pragma_page_count").get());
    const jobCount = readCount(db.prepare("select count(*) as count from sweep_jobs").get());
    const auditEventCount = readCount(db.prepare("select count(*) as count from audit_events").get());
    if (pageCount < 1) {
      throw sqliteIntegrityFailure();
    }
    return {
      ok: true,
      pageCount,
      byteCount: lstatSync(backupPath).size,
      jobCount,
      auditEventCount,
    };
  } catch (error) {
    if (error instanceof SweepDustError || isStateRootBoundaryError(error)) {
      throw error;
    }
    throw sqliteIntegrityFailure();
  } finally {
    db.close();
  }
}

function isStateRootBoundaryError(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    "code" in error && error.code === "SWEEP_DUST_STATE_ROOT_BOUNDARY";
}

export async function createVerifiedSqliteBackup(
  sqlitePath: string,
  backupPath: string,
  options: LocalStateOptions = {},
): Promise<VerifiedSqliteBackupReport> {
  if (!existsSync(sqlitePath)) {
    throw new SweepDustError("SQLite backup source does not exist", "INVARIANT_FAILED");
  }
  if (resolve(sqlitePath) === resolve(backupPath)) {
    throw new SweepDustError("SQLite backup destination must differ from the source", "INVARIANT_FAILED");
  }
  assertSafeSqlitePath(sqlitePath);
  assertSafeSqliteBackupDestination(backupPath);

  const sqlite = loadSqliteModule();
  if (typeof sqlite.backup !== "function") {
    throw new SweepDustError(
      "SQLite backup requires a Node.js runtime with node:sqlite backup support",
      "INVARIANT_FAILED",
      { requiredRuntime: "node:sqlite.backup" },
    );
  }

  const temporaryPath = `${backupPath}.${process.pid}.${randomUUID()}.tmp`;
  let sourceDb: SqliteDatabase | undefined;
  let destinationPublished = false;
  try {
    sourceDb = openInitializedDatabase(sqlitePath);
    assertSqliteJobIndexBindings(sourceDb, options);
    assertSqliteAuditIndexBindings(sourceDb, options);
    const pageCount = await sqlite.backup(sourceDb, temporaryPath, { rate: 100 });
    sourceDb.close();
    sourceDb = undefined;

    const verification = verifySqliteBackup(temporaryPath, options);
    if (verification.pageCount !== pageCount) {
      throw sqliteIntegrityFailure();
    }

    const temporaryStats = lstatSync(temporaryPath);
    if (!temporaryStats.isFile() || temporaryStats.isSymbolicLink()) {
      throw new SweepDustError("SQLite backup did not produce a regular file", "INVARIANT_FAILED");
    }
    copyFileSync(temporaryPath, backupPath, fsConstants.COPYFILE_EXCL);
    destinationPublished = true;
    hardenSqlitePrivatePath(backupPath, "file");
    fsyncRegularFile(backupPath);
    const publishedVerification = verifySqliteBackup(backupPath, options);
    assertMatchingSqliteBackupReports(verification, publishedVerification);
    fsyncDirectoryWhereSupported(dirname(backupPath));
    writeVerifiedSqliteBackupReceipt(
      sqlitePath,
      backupPath,
      publishedVerification,
      Math.floor(Date.now() / 1_000),
      options,
    );
    return publishedVerification;
  } catch (error) {
    if (destinationPublished && existsSync(backupPath)) {
      try {
        unlinkSync(backupPath);
      } catch {
        // Leave an incomplete destination visible for manual review if cleanup is unavailable.
      }
    }
    throw error;
  } finally {
    sourceDb?.close();
    if (existsSync(temporaryPath)) {
      try {
        unlinkSync(temporaryPath);
      } catch {
        // The verified destination is independent; stale temp cleanup can be handled manually.
      }
    }
  }
}

export function sqliteBackupReceiptPath(sqlitePath: string): string {
  return `${resolve(sqlitePath)}.backup-receipt.json`;
}

export function inspectVerifiedSqliteBackupReceipt(
  sqlitePath: string,
  nowUnixSeconds: number,
  options: LocalStateOptions = {},
): VerifiedSqliteBackupReceiptHealth {
  const receiptPath = sqliteBackupReceiptPath(sqlitePath);
  if (!existsSync(receiptPath)) {
    return { status: "missing", ageSeconds: null };
  }
  if (!options.encryptionKey || !Number.isSafeInteger(nowUnixSeconds) || nowUnixSeconds < 0) {
    return { status: "unavailable", ageSeconds: null };
  }
  try {
    const raw = readBoundedUtf8File(receiptPath, {
      minBytes: 1,
      maxBytes: maxSqliteBackupReceiptBytes,
      description: "SQLite backup receipt",
    });
    const parsed = parseMaybeEncryptedJson(raw, sqliteBackupReceiptEncryptionOptions(options));
    const receipt = parseVerifiedSqliteBackupReceipt(parsed);
    if (receipt.createdAtUnixSeconds > nowUnixSeconds) {
      return { status: "unavailable", ageSeconds: null };
    }
    if (!existsSync(receipt.backupPath)) {
      return { status: "missing", ageSeconds: null };
    }
    const actualDigest = hashRegularFile(receipt.backupPath).toString("hex");
    if (actualDigest !== receipt.backupSha256) {
      return { status: "unavailable", ageSeconds: null };
    }
    const ageSeconds = nowUnixSeconds - receipt.createdAtUnixSeconds;
    return {
      status: ageSeconds > verifiedSqliteBackupStaleAfterSeconds ? "stale" : "pass",
      ageSeconds,
    };
  } catch {
    return { status: "unavailable", ageSeconds: null };
  }
}

function writeVerifiedSqliteBackupReceipt(
  sqlitePath: string,
  backupPath: string,
  report: VerifiedSqliteBackupReport,
  createdAtUnixSeconds: number,
  options: LocalStateOptions,
): void {
  if (!options.encryptionKey) {
    return;
  }
  const receiptPath = sqliteBackupReceiptPath(sqlitePath);
  assertOwnedDedicatedStoreFilePath(receiptPath);
  const temporaryPath = `${receiptPath}.${process.pid}.${randomUUID()}.tmp`;
  const serialized = `${serializeMaybeEncryptedJson({
    version: 1,
    createdAtUnixSeconds,
    backupPath: resolve(backupPath),
    backupSha256: hashRegularFile(backupPath).toString("hex"),
    report,
  }, sqliteBackupReceiptEncryptionOptions(options))}\n`;
  if (Buffer.byteLength(serialized, "utf8") > maxSqliteBackupReceiptBytes) {
    throw sqliteIntegrityFailure();
  }
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporaryPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600);
    writeSync(descriptor, serialized, undefined, "utf8");
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    hardenSqlitePrivatePath(temporaryPath, "file");
    renameSync(temporaryPath, receiptPath);
    hardenSqlitePrivatePath(receiptPath, "file");
    fsyncDirectoryWhereSupported(dirname(receiptPath));
  } catch (error) {
    if (descriptor !== undefined) {
      closeSync(descriptor);
    }
    if (existsSync(temporaryPath)) {
      try { unlinkSync(temporaryPath); } catch { /* Surface the receipt failure. */ }
    }
    throw error;
  }
}

function sqliteBackupReceiptEncryptionOptions(options: LocalStateOptions) {
  return {
    ...(options.encryptionKey ? { encryptionKey: options.encryptionKey } : {}),
    format: sqliteBackupReceiptFormat,
    missingKeyMessage: "SQLite backup receipt requires the local state encryption key",
    wrongKeyMessage: "SQLite backup receipt could not be authenticated",
  };
}

function parseVerifiedSqliteBackupReceipt(value: unknown): {
  createdAtUnixSeconds: number;
  backupPath: string;
  backupSha256: string;
} {
  if (
    !isRecord(value) ||
    value["version"] !== 1 ||
    !Number.isSafeInteger(value["createdAtUnixSeconds"]) ||
    (value["createdAtUnixSeconds"] as number) < 0 ||
    typeof value["backupPath"] !== "string" ||
    resolve(value["backupPath"]) !== value["backupPath"] ||
    typeof value["backupSha256"] !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value["backupSha256"]) ||
    !isVerifiedSqliteBackupReport(value["report"])
  ) {
    throw sqliteIntegrityFailure();
  }
  return {
    createdAtUnixSeconds: value["createdAtUnixSeconds"] as number,
    backupPath: value["backupPath"],
    backupSha256: value["backupSha256"],
  };
}

function isVerifiedSqliteBackupReport(value: unknown): value is VerifiedSqliteBackupReport {
  return isRecord(value) && value["ok"] === true &&
    ["pageCount", "byteCount", "jobCount", "auditEventCount"].every((key) =>
      Number.isSafeInteger(value[key]) && (value[key] as number) >= 0
    );
}

async function createVerifiedSqlitePruneBackup(
  sourceDb: SqliteDatabase,
  backupPath: string,
  options: LocalStateOptions,
): Promise<{ report: VerifiedSqliteBackupReport; sourceDataVersion: number }> {
  assertSafeSqliteBackupDestination(backupPath);
  const sqlite = loadSqliteModule();
  if (typeof sqlite.backup !== "function") {
    throw new SweepDustError("SQLite prune requires node:sqlite backup support", "INVARIANT_FAILED");
  }
  const temporaryPath = `${backupPath}.${process.pid}.${randomUUID()}.prune.tmp`;
  let readTransactionActive = false;
  let destinationPublished = false;
  try {
    sourceDb.exec("begin");
    readTransactionActive = true;
    const sourceDataVersion = readSqliteDataVersion(sourceDb);
    const pageCount = await sqlite.backup(sourceDb, temporaryPath, { rate: 100 });
    const temporaryVerification = verifySqliteBackup(temporaryPath, options);
    if (temporaryVerification.pageCount !== pageCount) {
      throw sqliteIntegrityFailure();
    }
    copyFileSync(temporaryPath, backupPath, fsConstants.COPYFILE_EXCL);
    destinationPublished = true;
    hardenSqlitePrivatePath(backupPath, "file");
    fsyncRegularFile(backupPath);
    const publishedVerification = verifySqliteBackup(backupPath, options);
    assertMatchingSqliteBackupReports(temporaryVerification, publishedVerification);
    if (!timingSafeEqual(hashRegularFile(temporaryPath), hashRegularFile(backupPath))) {
      throw sqliteIntegrityFailure();
    }
    fsyncDirectoryWhereSupported(dirname(backupPath));
    sourceDb.exec("commit");
    readTransactionActive = false;
    return { report: publishedVerification, sourceDataVersion };
  } catch (error) {
    if (readTransactionActive) {
      try {
        sourceDb.exec("rollback");
      } catch {
        // Surface the original backup failure.
      }
    }
    if (destinationPublished && existsSync(backupPath)) {
      try {
        unlinkSync(backupPath);
      } catch {
        // Leave an incomplete destination visible for manual review.
      }
    }
    throw error;
  } finally {
    if (existsSync(temporaryPath)) {
      try {
        unlinkSync(temporaryPath);
      } catch {
        // Exact temporary cleanup can be retried manually.
      }
    }
  }
}

/**
 * Upgrades a legacy Sweep Dust SQLite database only after publishing and
 * re-verifying an immutable pre-migration snapshot. The backup remains in
 * place if the exclusive migration transaction later rolls back.
 */
export async function migrateSqliteSchemaWithVerifiedBackup(
  sqlitePath: string,
  backupPath: string,
): Promise<SqliteSchemaMigrationReport> {
  if (!existsSync(sqlitePath)) {
    throw new SweepDustError("SQLite migration source does not exist", "INVARIANT_FAILED");
  }
  if (resolve(sqlitePath) === resolve(backupPath)) {
    throw new SweepDustError("SQLite migration backup must differ from the source", "INVARIANT_FAILED");
  }
  assertSafeSqlitePath(sqlitePath);
  assertSafeSqliteBackupDestination(backupPath);

  const sqlite = loadSqliteModule();
  if (typeof sqlite.backup !== "function") {
    throw new SweepDustError(
      "SQLite schema migration requires node:sqlite backup support",
      "INVARIANT_FAILED",
      { requiredRuntime: "node:sqlite.backup" },
    );
  }

  const temporaryPath = `${backupPath}.${process.pid}.${randomUUID()}.migration.tmp`;
  let db: SqliteDatabase | undefined;
  let transactionActive = false;
  let backupPublished = false;
  let backupVerified = false;
  try {
    db = openDatabase(sqlitePath);
    assertSqliteQuickCheck(db);
    const fromVersion = readSqliteUserVersion(db);
    if (fromVersion === currentSqliteSchemaVersion) {
      throw new SweepDustError("SQLite schema is already current", "INVARIANT_FAILED", {
        schemaVersion: fromVersion,
      });
    }
    if (fromVersion >= currentSqliteSchemaVersion || !hasRecognizedSweepDustSchema(db)) {
      throw sqliteSchemaVersionFailure(fromVersion);
    }
    const sourceDataVersion = readSqliteDataVersion(db);

    const pageCount = await sqlite.backup(db, temporaryPath, { rate: 100 });
    const temporaryVerification = verifySqliteMigrationBackup(temporaryPath, fromVersion);
    if (temporaryVerification.pageCount !== pageCount) {
      throw sqliteIntegrityFailure();
    }
    copyFileSync(temporaryPath, backupPath, fsConstants.COPYFILE_EXCL);
    backupPublished = true;
    hardenSqlitePrivatePath(backupPath, "file");
    fsyncRegularFile(backupPath);
    const publishedVerification = verifySqliteMigrationBackup(backupPath, fromVersion);
    assertMatchingSqliteMigrationBackupReports(temporaryVerification, publishedVerification);
    if (!timingSafeEqual(hashRegularFile(temporaryPath), hashRegularFile(backupPath))) {
      throw sqliteIntegrityFailure();
    }
    fsyncDirectoryWhereSupported(dirname(backupPath));

    db.exec("begin exclusive");
    transactionActive = true;
    if (
      readSqliteUserVersion(db) !== fromVersion ||
      readSqliteDataVersion(db) !== sourceDataVersion
    ) {
      throw new SweepDustError("SQLite changed between backup and migration lock", "INVARIANT_FAILED", {
        recoveryAction: "Stop every backend using this SQLite database, remove the unused backup, and retry.",
      });
    }
    backupVerified = true;

    applyCurrentSqliteSchema(db);
    db.exec(`pragma user_version = ${currentSqliteSchemaVersion}`);
    assertCurrentSqliteSchema(db);
    assertSqliteQuickCheck(db);
    db.exec("commit");
    transactionActive = false;
    return {
      ok: true,
      fromVersion,
      toVersion: currentSqliteSchemaVersion,
      backup: publishedVerification,
    };
  } catch (error) {
    if (transactionActive) {
      try {
        db?.exec("rollback");
      } catch {
        // Preserve the verified backup and surface the original migration failure.
      }
    }
    if (backupPublished && !backupVerified && existsSync(backupPath)) {
      try {
        unlinkSync(backupPath);
      } catch {
        // Leave a visibly incomplete backup for manual review if cleanup fails.
      }
    }
    throw error;
  } finally {
    db?.close();
    if (existsSync(temporaryPath)) {
      try {
        unlinkSync(temporaryPath);
      } catch {
        // A verified published backup is independent of stale temporary cleanup.
      }
    }
  }
}

export function verifySqliteMigrationBackup(
  backupPath: string,
  expectedSchemaVersion = 0,
): VerifiedSqliteMigrationBackupReport {
  assertExistingRegularSqliteFile(backupPath, "SQLite migration backup does not exist");
  const db = openReadOnlyVerificationDatabase(backupPath);
  try {
    assertSqliteQuickCheck(db);
    const schemaVersion = readSqliteUserVersion(db);
    if (schemaVersion !== expectedSchemaVersion || !hasRecognizedSweepDustSchema(db)) {
      throw sqliteSchemaVersionFailure(schemaVersion);
    }
    const pageCount = readCount(db.prepare("select page_count as count from pragma_page_count").get());
    if (pageCount < 1) {
      throw sqliteIntegrityFailure();
    }
    return {
      ok: true,
      schemaVersion,
      pageCount,
      byteCount: lstatSync(backupPath).size,
      jobCount: sqliteTableExists(db, "sweep_jobs")
        ? readCount(db.prepare("select count(*) as count from sweep_jobs").get())
        : 0,
      auditEventCount: sqliteTableExists(db, "audit_events")
        ? readCount(db.prepare("select count(*) as count from audit_events").get())
        : 0,
    };
  } finally {
    db.close();
  }
}

export async function pruneSqliteStorage(
  sqlitePath: string,
  policy: SqlitePrunePolicy,
  options: LocalStateOptions = {},
): Promise<SqlitePruneReport> {
  assertSqlitePrunePolicy(policy);
  if (!existsSync(sqlitePath)) {
    throw new SweepDustError("SQLite prune source does not exist", "INVARIANT_FAILED");
  }
  const cutoffUnixSeconds = policy.nowUnixSeconds - policy.olderThanSeconds;
  const db = openInitializedDatabase(sqlitePath);
  let transactionActive = false;
  let backupCreated = false;
  let pruneMutationStarted = false;
  try {
    const initial = selectSqlitePruneCandidates(db, cutoffUnixSeconds, policy);
    if (!policy.apply) {
      return {
        ok: true,
        status: "planned",
        eligibleJobCount: initial.eligibleJobCount,
        selectedJobCount: initial.rows.length,
        deletedJobCount: 0,
        deletedAuditEventCount: 0,
        replayTombstoneCount: 0,
        backupVerified: false,
        vacuumRecommended: false,
      };
    }
    const backupPath = policy.backupPath;
    if (!backupPath) {
      throw new SweepDustError("SQLite prune apply requires a new verified backup path", "INVARIANT_FAILED");
    }
    const backup = await createVerifiedSqlitePruneBackup(db, backupPath, options);
    backupCreated = true;

    db.exec("begin exclusive");
    transactionActive = true;
    if (readSqliteDataVersion(db) !== backup.sourceDataVersion) {
      throw new SweepDustError("SQLite changed before the prune lock was acquired", "INVARIANT_FAILED");
    }
    const selected = selectSqlitePruneCandidates(db, cutoffUnixSeconds, policy);
    pruneMutationStarted = true;
    let deletedAuditEventCount = 0;
    let replayTombstoneCount = 0;
    for (const row of selected.rows) {
      const candidate = parseSqlitePruneCandidate(row);
      db.prepare(`
        insert into sweep_replay_tombstones (
          sweep_id_binding,
          idempotency_key_binding,
          preview_intent_binding,
          terminal_status,
          terminal_updated_at_unix_seconds,
          pruned_at_unix_seconds
        ) values (?, ?, ?, ?, ?, ?)
      `).run(
        replayTombstoneBinding(candidate.sweepId, "sweep_id_binding", options),
        candidate.idempotencyKey
          ? replayTombstoneBinding(candidate.idempotencyKey, "idempotency_key_binding", options)
          : null,
        candidate.previewIntentHash
          ? replayTombstoneBinding(candidate.previewIntentHash, "preview_intent_binding", options)
          : null,
        candidate.status,
        candidate.updatedAtUnixSeconds,
        policy.nowUnixSeconds,
      );
      replayTombstoneCount += 1;
      deletedAuditEventCount += sqliteChanges(
        db.prepare("delete from audit_events where sweep_id = ?").run(candidate.sweepId),
      );
      db.prepare("delete from audit_heads where sweep_id = ?").run(candidate.sweepId);
      const deletedJobs = sqliteChanges(db.prepare(`
        delete from sweep_jobs
        where sweep_id = ?
          and status in ('completed', 'failed', 'cancelled')
          and not exists (
            select 1 from sweep_execution_leases where sweep_id = ?
          )
      `).run(candidate.sweepId, candidate.sweepId));
      if (deletedJobs !== 1) {
        throw new SweepDustError("SQLite prune candidate changed before deletion", "INVARIANT_FAILED");
      }
    }
    updateSqliteAuditGlobalHead(db, options);
    assertSqliteAuditSequenceIntegrity(db, undefined, options);
    db.exec("commit");
    transactionActive = false;
    return {
      ok: true,
      status: "applied",
      eligibleJobCount: selected.eligibleJobCount,
      selectedJobCount: selected.rows.length,
      deletedJobCount: selected.rows.length,
      deletedAuditEventCount,
      replayTombstoneCount,
      backupVerified: true,
      vacuumRecommended: selected.rows.length > 0,
    };
  } catch (error) {
    if (transactionActive) {
      try {
        db.exec("rollback");
      } catch {
        // Surface the original error; the verified backup remains available.
      }
    }
    if (backupCreated && !pruneMutationStarted && policy.backupPath && existsSync(policy.backupPath)) {
      try {
        unlinkSync(policy.backupPath);
      } catch {
        // Leave the unused verified backup visible if exact cleanup is unavailable.
      }
    }
    throw error;
  } finally {
    db.close();
  }
}

/**
 * Copies a reviewed backup into a new, dedicated target for an offline restore
 * drill. This deliberately does not replace or activate the configured live DB.
 */
export function restoreVerifiedSqliteBackupDrill(
  backupPath: string,
  targetPath: string,
  options: LocalStateOptions = {},
): VerifiedSqliteBackupReport {
  if (resolve(backupPath) === resolve(targetPath)) {
    throw new SweepDustError("SQLite restore target must differ from the backup", "INVARIANT_FAILED");
  }
  const sourceVerification = verifySqliteBackup(backupPath, options);
  assertExistingRegularSqliteFile(backupPath, "SQLite restore source does not exist");
  assertPathHasNoAliasOrLink(backupPath);
  assertSafeSqliteBackupDestination(targetPath);

  const temporaryPath = `${targetPath}.${process.pid}.${randomUUID()}.restore.tmp`;
  let targetPublished = false;
  try {
    const copiedDigest = copyRegularFileByDescriptor(backupPath, temporaryPath);
    hardenSqlitePrivatePath(temporaryPath, "file");
    fsyncRegularFile(temporaryPath);
    const temporaryVerification = verifySqliteBackup(temporaryPath, options);
    assertMatchingSqliteBackupReports(sourceVerification, temporaryVerification);

    copyFileSync(temporaryPath, targetPath, fsConstants.COPYFILE_EXCL);
    targetPublished = true;
    hardenSqlitePrivatePath(targetPath, "file");
    fsyncRegularFile(targetPath);
    const publishedVerification = verifySqliteBackup(targetPath, options);
    assertMatchingSqliteBackupReports(temporaryVerification, publishedVerification);
    if (!timingSafeEqual(copiedDigest, hashRegularFile(targetPath))) {
      throw sqliteIntegrityFailure();
    }
    fsyncDirectoryWhereSupported(dirname(targetPath));
    return publishedVerification;
  } catch (error) {
    if (targetPublished && existsSync(targetPath)) {
      try {
        unlinkSync(targetPath);
      } catch {
        // Leave a failed drill target visible for manual review if cleanup is unavailable.
      }
    }
    throw error;
  } finally {
    if (existsSync(temporaryPath)) {
      try {
        unlinkSync(temporaryPath);
      } catch {
        // The target is independent; stale drill temp cleanup can be handled manually.
      }
    }
  }
}

function copyRegularFileByDescriptor(sourcePath: string, destinationPath: string): Buffer {
  const source = openSync(
    sourcePath,
    fsConstants.O_RDONLY | (process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW),
  );
  let destination: number | undefined;
  try {
    const sourceStats = fstatSync(source);
    const sourcePathStats = lstatSync(sourcePath);
    if (!sourceStats.isFile() || !sourcePathStats.isFile() || sourcePathStats.isSymbolicLink() ||
      sourceStats.nlink !== 1 || sourcePathStats.nlink !== 1 ||
      sourceStats.dev !== sourcePathStats.dev || sourceStats.ino !== sourcePathStats.ino) {
      throw new SweepDustError("SQLite restore source must be one regular non-linked file", "INVARIANT_FAILED");
    }
    destination = openSync(
      destinationPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL |
        (process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW),
      0o600,
    );
    const digest = createHash("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let offset = 0;
    while (true) {
      const bytesRead = readSync(source, buffer, 0, buffer.length, offset);
      if (bytesRead === 0) {
        break;
      }
      digest.update(buffer.subarray(0, bytesRead));
      let written = 0;
      while (written < bytesRead) {
        written += writeSync(destination, buffer, written, bytesRead - written, offset + written);
      }
      offset += bytesRead;
    }
    fsyncSync(destination);
    return digest.digest();
  } finally {
    if (destination !== undefined) {
      closeSync(destination);
    }
    closeSync(source);
  }
}

function hashRegularFile(path: string): Buffer {
  const descriptor = openSync(path, fsConstants.O_RDONLY | (process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW));
  try {
    const stats = fstatSync(descriptor);
    if (!stats.isFile() || stats.nlink !== 1) {
      throw sqliteIntegrityFailure();
    }
    const digest = createHash("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let offset = 0;
    while (true) {
      const bytesRead = readSync(descriptor, buffer, 0, buffer.length, offset);
      if (bytesRead === 0) {
        break;
      }
      digest.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    return digest.digest();
  } finally {
    closeSync(descriptor);
  }
}

function fsyncRegularFile(path: string): void {
  const descriptor = openSync(path, fsConstants.O_RDWR | (process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW));
  try {
    const stats = fstatSync(descriptor);
    if (!stats.isFile() || stats.nlink !== 1) {
      throw sqliteIntegrityFailure();
    }
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function fsyncDirectoryWhereSupported(path: string): void {
  if (process.platform === "win32") {
    return;
  }
  const descriptor = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function assertMatchingSqliteBackupReports(
  expected: VerifiedSqliteBackupReport,
  actual: VerifiedSqliteBackupReport,
): void {
  if (expected.pageCount !== actual.pageCount || expected.byteCount !== actual.byteCount ||
    expected.jobCount !== actual.jobCount || expected.auditEventCount !== actual.auditEventCount) {
    throw sqliteIntegrityFailure();
  }
}

function assertPathHasNoAliasOrLink(path: string): void {
  const resolved = resolve(path);
  const canonical = realpathSync.native(path);
  const comparableResolved = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const comparableCanonical = process.platform === "win32" ? canonical.toLowerCase() : canonical;
  if (comparableResolved !== comparableCanonical) {
    throw new SweepDustError("SQLite restore source path must not contain links or aliases", "INVARIANT_FAILED");
  }
}

function openReadOnlyVerificationDatabase(sqlitePath: string): SqliteDatabase {
  const sqlite = loadSqliteModule();
  let db: SqliteDatabase | undefined;
  try {
    db = new sqlite.DatabaseSync(sqlitePath, { readOnly: true, timeout: 5_000 });
    db.exec("pragma query_only = on");
    db.exec("pragma trusted_schema = off");
    return db;
  } catch (error) {
    db?.close();
    if (error instanceof SweepDustError) {
      throw error;
    }
    throw sqliteIntegrityFailure();
  }
}

function assertExistingRegularSqliteFile(path: string, missingMessage: string): void {
  if (!existsSync(path)) {
    throw new SweepDustError(missingMessage, "INVARIANT_FAILED");
  }
  const stats = lstatSync(path);
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new SweepDustError("SQLite backup path must be a regular file", "INVARIANT_FAILED");
  }
}

function openDatabase(sqlitePath: string): SqliteDatabase {
  assertSafeSqlitePath(sqlitePath);
  const sqlite = loadSqliteModule();
  const db = new sqlite.DatabaseSync(sqlitePath);
  hardenSqlitePrivatePath(sqlitePath, "file");
  db.exec("pragma busy_timeout = 5000");
  db.exec("pragma journal_mode = wal");
  db.exec("pragma synchronous = full");
  db.exec("pragma foreign_keys = on");
  db.exec("pragma trusted_schema = off");
  db.exec("pragma secure_delete = on");
  db.exec("pragma wal_autocheckpoint = 1000");
  db.exec("pragma journal_size_limit = 67108864");
  const synchronous = db.prepare("pragma synchronous").get();
  if (!isRecord(synchronous) || synchronous["synchronous"] !== 2) {
    db.close();
    throw new SweepDustError("SQLite FULL durability mode is unavailable", "INVARIANT_FAILED");
  }
  return db;
}

function assertSafeSqlitePath(sqlitePath: string): void {
  const reviewedLegacyArtifacts = existsSync(sqlitePath)
    ? [sqlitePath, `${sqlitePath}-wal`, `${sqlitePath}-shm`].filter((path) => existsSync(path))
    : [sqlitePath];
  assertOwnedDedicatedStoreFilePath(sqlitePath, reviewedLegacyArtifacts);
  const directory = dirname(sqlitePath);
  const directoryStats = lstatSync(directory);
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
    throw new SweepDustError("SQLite storage directory must be a regular directory", "INVARIANT_FAILED");
  }
  hardenSqlitePrivatePath(directory, "directory");
  if (!existsSync(sqlitePath)) {
    return;
  }
  const databaseStats = lstatSync(sqlitePath);
  if (!databaseStats.isFile() || databaseStats.isSymbolicLink()) {
    throw new SweepDustError("SQLite storage path must be a regular file", "INVARIANT_FAILED");
  }
}

function assertSafeSqliteBackupDestination(backupPath: string): void {
  assertOwnedDedicatedStoreFilePath(backupPath);
  const directory = dirname(backupPath);
  const directoryStats = lstatSync(directory);
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
    throw new SweepDustError("SQLite backup directory must be a regular directory", "INVARIANT_FAILED");
  }
  hardenSqlitePrivatePath(directory, "directory");
  if (existsSync(backupPath)) {
    throw new SweepDustError("SQLite backup destination already exists", "INVARIANT_FAILED");
  }
}

function hardenSqlitePrivatePath(path: string, kind: "directory" | "file"): void {
  try {
    hardenPrivateLocalPath(path, kind);
  } catch {
    throw new SweepDustError(
      "SQLite private storage permissions could not be verified",
      "INVARIANT_FAILED",
      {
        storageKind: "sqlite",
        recoveryAction: process.platform === "win32"
          ? "Run setup from the same Windows account that owns the local state directory, then retry preflight."
          : "Restore owner-only permissions on the local state directory, then retry preflight.",
      },
    );
  }
}

function openInitializedDatabase(sqlitePath: string): SqliteDatabase {
  let db: SqliteDatabase;
  try {
    db = openDatabase(sqlitePath);
  } catch (error) {
    if (error instanceof SweepDustError || isStateRootBoundaryError(error)) {
      throw error;
    }
    throw sqliteIntegrityFailure();
  }
  try {
    assertSqliteQuickCheck(db);
    const schemaVersion = readSqliteUserVersion(db);
    if (schemaVersion === currentSqliteSchemaVersion) {
      assertCurrentSqliteSchema(db);
    } else if (schemaVersion === 0 && !hasAnySqliteUserTable(db)) {
      initializeSchema(db);
    } else if (schemaVersion === 0 && hasRecognizedSweepDustSchema(db)) {
      throw new SweepDustError(
        "SQLite schema migration is required before startup",
        "INVARIANT_FAILED",
        {
          schemaVersion,
          requiredSchemaVersion: currentSqliteSchemaVersion,
          recoveryAction: "Run the reviewed storage schema migration with a new verified backup destination.",
        },
      );
    } else {
      throw sqliteSchemaVersionFailure(schemaVersion);
    }
    return db;
  } catch (error) {
    db.close();
    if (error instanceof SweepDustError) {
      throw error;
    }
    throw sqliteIntegrityFailure();
  }
}

function assertSqliteQuickCheck(db: SqliteDatabase): void {
  let row: unknown;
  try {
    row = db.prepare("pragma quick_check(1)").get();
  } catch {
    throw sqliteIntegrityFailure();
  }
  if (!isRecord(row) || !Object.values(row).some((value) => value === "ok")) {
    throw sqliteIntegrityFailure();
  }
}

export function inspectSqliteIntegrity(sqlitePath: string): SqliteIntegrityState {
  try {
    if (!existsSync(sqlitePath)) {
      return "missing";
    }
    const directoryStats = lstatSync(dirname(sqlitePath));
    const databaseStats = lstatSync(sqlitePath);
    if (
      !directoryStats.isDirectory() ||
      directoryStats.isSymbolicLink() ||
      !databaseStats.isFile() ||
      databaseStats.isSymbolicLink()
    ) {
      return "fail";
    }
    const sqlite = loadSqliteModule();
    const db = new sqlite.DatabaseSync(sqlitePath, { readOnly: true });
    try {
      assertSqliteQuickCheck(db);
    } finally {
      db.close();
    }
    return "pass";
  } catch {
    return "fail";
  }
}

export type SqliteRuntimeReadiness =
  | {
    ok: true;
    state: "missing" | "empty" | "ready";
  }
  | {
    ok: false;
    state: "integrity_failed" | "migration_required" | "schema_incompatible" | "key_mismatch";
    reasonCode:
      | "sqlite_integrity_failed"
      | "sqlite_schema_migration_required"
      | "sqlite_schema_incompatible"
      | "sqlite_encryption_key_mismatch";
    recoveryAction:
      | "run_storage_schema_migration"
      | "archive_or_migrate_local_sqlite_state"
      | "archive_or_restore_local_sqlite_state";
  };

export function inspectSqliteRuntimeReadiness(
  sqlitePath: string,
  encryptionKey?: string,
): SqliteRuntimeReadiness {
  try {
    if (!existsSync(sqlitePath)) {
      return { ok: true, state: "missing" };
    }
    const directoryStats = lstatSync(dirname(sqlitePath));
    const databaseStats = lstatSync(sqlitePath);
    if (
      !directoryStats.isDirectory() ||
      directoryStats.isSymbolicLink() ||
      !databaseStats.isFile() ||
      databaseStats.isSymbolicLink()
    ) {
      return {
        ok: false,
        state: "integrity_failed",
        reasonCode: "sqlite_integrity_failed",
        recoveryAction: "archive_or_restore_local_sqlite_state",
      };
    }
    const sqlite = loadSqliteModule();
    const db = new sqlite.DatabaseSync(sqlitePath, { readOnly: true });
    try {
      assertSqliteQuickCheck(db);
      const schemaVersion = readSqliteUserVersion(db);
      if (schemaVersion === 0 && !hasAnySqliteUserTable(db)) {
        return { ok: true, state: "empty" };
      }
      if (schemaVersion === 0 && hasRecognizedSweepDustSchema(db)) {
        return {
          ok: false,
          state: "migration_required",
          reasonCode: "sqlite_schema_migration_required",
          recoveryAction: "run_storage_schema_migration",
        };
      }
      if (schemaVersion !== currentSqliteSchemaVersion) {
        return {
          ok: false,
          state: "schema_incompatible",
          reasonCode: "sqlite_schema_incompatible",
          recoveryAction: "archive_or_migrate_local_sqlite_state",
        };
      }
      try {
        assertCurrentSqliteSchema(db);
      } catch {
        return {
          ok: false,
          state: "schema_incompatible",
          reasonCode: "sqlite_schema_incompatible",
          recoveryAction: "archive_or_migrate_local_sqlite_state",
        };
      }
      const key = encryptionKey?.trim();
      if (key) {
        const jobRows = db.prepare(`
          select sweep_id, idempotency_key, preview_intent_hash, status, updated_at_unix_seconds, job_json, binding_hash
          from sweep_jobs
        `).all();
        for (const row of jobRows) {
          try {
            parseJobRow(row, { encryptionKey: key });
          } catch {
            return {
              ok: false,
              state: "key_mismatch",
              reasonCode: "sqlite_encryption_key_mismatch",
              recoveryAction: "archive_or_restore_local_sqlite_state",
            };
          }
        }
        const auditRows = db.prepare(`
          select id, sweep_id, timestamp_unix_seconds, event_json, binding_hash
          from audit_events
        `).all();
        for (const row of auditRows) {
          try {
            parseAuditEventRow(row, { encryptionKey: key });
          } catch {
            return {
              ok: false,
              state: "key_mismatch",
              reasonCode: "sqlite_encryption_key_mismatch",
              recoveryAction: "archive_or_restore_local_sqlite_state",
            };
          }
        }
      }
      return { ok: true, state: "ready" };
    } finally {
      db.close();
    }
  } catch {
    return {
      ok: false,
      state: "integrity_failed",
      reasonCode: "sqlite_integrity_failed",
      recoveryAction: "archive_or_restore_local_sqlite_state",
    };
  }
}

function sqliteIntegrityFailure(): SweepDustError {
  return new SweepDustError(
    "SQLite storage integrity check failed",
    "INVARIANT_FAILED",
    { recoveryAction: "Restore the reviewed SQLite backup before restarting real execution." },
  );
}

function loadSqliteModule(): SqliteModule {
  if (cachedSqlite) {
    return cachedSqlite;
  }
  try {
    cachedSqlite = require("node:sqlite") as SqliteModule;
    return cachedSqlite;
  } catch (error) {
    throw new SweepDustError(
      "SQLite storage requires a Node.js runtime with node:sqlite support",
      "INVARIANT_FAILED",
      {
        storageKind: "sqlite",
        requiredRuntime: "node:sqlite",
        recoveryAction: "Run project commands with the bundled Node 24 runtime or another Node.js release that supports node:sqlite.",
        causeCode: isRecord(error) && typeof error["code"] === "string" ? error["code"] : "unknown",
      },
    );
  }
}

function initializeSchema(db: SqliteDatabase): void {
  transaction(db, () => {
    applyCurrentSqliteSchema(db);
    db.exec(`pragma user_version = ${currentSqliteSchemaVersion}`);
    assertCurrentSqliteSchema(db);
  });
}

function applyCurrentSqliteSchema(db: SqliteDatabase): void {
  runSqliteSchemaStage("base_schema", () => {
    db.exec(`
      create table if not exists sweep_jobs (
        sweep_id text primary key,
        idempotency_key text,
        preview_intent_hash text,
        status text not null,
        updated_at_unix_seconds integer not null,
        job_json text not null,
        binding_hash text
      );
      create index if not exists idx_sweep_jobs_status_updated
        on sweep_jobs(status, updated_at_unix_seconds);
      create table if not exists audit_events (
        id text primary key,
        sweep_id text not null,
        timestamp_unix_seconds integer not null,
        event_json text not null,
        binding_hash text
      );
      create table if not exists audit_heads (
        sweep_id text primary key,
        event_count integer not null,
        last_event_id text not null,
        binding_hash text
      );
      create table if not exists storage_metadata (
        key text primary key,
        value text not null
      );
      create table if not exists sweep_execution_leases (
        sweep_id text primary key,
        owner_hash text not null,
        expires_at_unix_seconds integer not null
      );
      create table if not exists sweep_replay_tombstones (
        sweep_id_binding text primary key,
        idempotency_key_binding text unique,
        preview_intent_binding text unique,
        terminal_status text not null,
        terminal_updated_at_unix_seconds integer not null,
        pruned_at_unix_seconds integer not null
      );
      create index if not exists idx_audit_events_sweep_id
        on audit_events(sweep_id, timestamp_unix_seconds);
    `);
  });
  runSqliteSchemaStage("job_columns", () => {
    ensureSqliteSweepJobColumn(db, "idempotency_key");
    ensureSqliteSweepJobColumn(db, "preview_intent_hash");
  });
  runSqliteSchemaStage("binding_columns", () => {
    ensureSqliteBindingColumn(db, "sweep_jobs");
    ensureSqliteBindingColumn(db, "audit_events");
  });
  runSqliteSchemaStage("reservation_indexes", () => {
    db.exec(`
      drop index if exists idx_sweep_jobs_idempotency_key;
      drop index if exists idx_sweep_jobs_preview_intent_hash;
    `);
    assertSqliteExecutionReservationStateConsistent(db);
    db.exec(`
      create unique index if not exists uq_sweep_jobs_idempotency_key
        on sweep_jobs(idempotency_key)
        where idempotency_key is not null;
      create unique index if not exists uq_sweep_jobs_preview_intent_hash
        on sweep_jobs(preview_intent_hash)
        where preview_intent_hash is not null;
      create unique index if not exists uq_sweep_jobs_single_active
        on sweep_jobs((1))
        where status in ('queued', 'running', 'awaiting_mfa');
    `);
    assertSqliteExecutionReservationIndexes(db);
  });
}

function readSqliteUserVersion(db: SqliteDatabase): number {
  const row = db.prepare("pragma user_version").get();
  const value = isRecord(row) ? Object.values(row)[0] : undefined;
  if (!Number.isSafeInteger(value) || typeof value !== "number" || value < 0) {
    throw sqliteIntegrityFailure();
  }
  return value;
}

function readSqliteDataVersion(db: SqliteDatabase): number {
  const row = db.prepare("pragma data_version").get();
  const value = isRecord(row) ? Object.values(row)[0] : undefined;
  if (!Number.isSafeInteger(value) || typeof value !== "number" || value < 0) {
    throw sqliteIntegrityFailure();
  }
  return value;
}

function hasAnySqliteUserTable(db: SqliteDatabase): boolean {
  return readCount(db.prepare(`
    select count(*) as count
    from sqlite_master
    where type = 'table' and name not like 'sqlite_%'
  `).get()) > 0;
}

function hasRecognizedSweepDustSchema(db: SqliteDatabase): boolean {
  return [
    "sweep_jobs",
    "audit_events",
    "audit_heads",
    "storage_metadata",
    "sweep_execution_leases",
    "sweep_replay_tombstones",
  ]
    .some((table) => sqliteTableExists(db, table));
}

function sqliteTableExists(db: SqliteDatabase, table: string): boolean {
  return readCount(db.prepare(
    "select count(*) as count from sqlite_master where type = 'table' and name = ?",
  ).get(table)) === 1;
}

function assertCurrentSqliteSchema(db: SqliteDatabase): void {
  const requiredColumns: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["sweep_jobs", [
      "sweep_id",
      "idempotency_key",
      "preview_intent_hash",
      "status",
      "updated_at_unix_seconds",
      "job_json",
      "binding_hash",
    ]],
    ["audit_events", ["id", "sweep_id", "timestamp_unix_seconds", "event_json", "binding_hash"]],
    ["audit_heads", ["sweep_id", "event_count", "last_event_id", "binding_hash"]],
    ["storage_metadata", ["key", "value"]],
    ["sweep_execution_leases", ["sweep_id", "owner_hash", "expires_at_unix_seconds"]],
    ["sweep_replay_tombstones", [
      "sweep_id_binding",
      "idempotency_key_binding",
      "preview_intent_binding",
      "terminal_status",
      "terminal_updated_at_unix_seconds",
      "pruned_at_unix_seconds",
    ]],
  ];
  const invalidTableCount = requiredColumns.filter(([table, columns]) => {
    if (!sqliteTableExists(db, table)) {
      return true;
    }
    const actual = new Set(db.prepare(`pragma table_info(${table})`).all()
      .flatMap((row) => isRecord(row) && typeof row["name"] === "string" ? [row["name"]] : []));
    return columns.some((column) => !actual.has(column));
  }).length;
  if (invalidTableCount > 0) {
    throw new SweepDustError(
      "SQLite current schema shape is invalid",
      "INVARIANT_FAILED",
      {
        schemaVersion: readSqliteUserVersion(db),
        invalidTableCount,
        recoveryAction: "Restore a reviewed backup or run the reviewed schema migration before startup.",
      },
    );
  }
  assertSqliteExecutionReservationStateConsistent(db);
  assertSqliteExecutionReservationIndexes(db);
}

function sqliteSchemaVersionFailure(schemaVersion: number): SweepDustError {
  return new SweepDustError(
    "SQLite schema version is unsupported",
    "INVARIANT_FAILED",
    {
      schemaVersion,
      requiredSchemaVersion: currentSqliteSchemaVersion,
      recoveryAction: "Restore a reviewed compatible backup or use the reviewed schema migration command.",
    },
  );
}

function assertMatchingSqliteMigrationBackupReports(
  expected: VerifiedSqliteMigrationBackupReport,
  actual: VerifiedSqliteMigrationBackupReport,
): void {
  if (
    expected.schemaVersion !== actual.schemaVersion ||
    expected.pageCount !== actual.pageCount ||
    expected.jobCount !== actual.jobCount ||
    expected.auditEventCount !== actual.auditEventCount ||
    expected.byteCount !== actual.byteCount
  ) {
    throw sqliteIntegrityFailure();
  }
}

function assertSqlitePrunePolicy(policy: SqlitePrunePolicy): void {
  if (!Number.isSafeInteger(policy.nowUnixSeconds) || policy.nowUnixSeconds < 0) {
    throw new SweepDustError("SQLite prune time is invalid", "INVARIANT_FAILED");
  }
  if (
    !Number.isSafeInteger(policy.olderThanSeconds) ||
    policy.olderThanSeconds < 86_400 ||
    policy.olderThanSeconds > 315_360_000
  ) {
    throw new SweepDustError("SQLite prune age must be between 1 day and 10 years", "INVARIANT_FAILED");
  }
  if (
    !Number.isSafeInteger(policy.retainTerminalCount) ||
    policy.retainTerminalCount < 0 ||
    policy.retainTerminalCount > 100_000
  ) {
    throw new SweepDustError("SQLite retained terminal count is invalid", "INVARIANT_FAILED");
  }
  if (
    !Number.isSafeInteger(policy.maxDeleteCount) ||
    policy.maxDeleteCount < 1 ||
    policy.maxDeleteCount > 1_000
  ) {
    throw new SweepDustError("SQLite prune delete limit must be between 1 and 1000", "INVARIANT_FAILED");
  }
}

function selectSqlitePruneCandidates(
  db: SqliteDatabase,
  cutoffUnixSeconds: number,
  policy: SqlitePrunePolicy,
): { eligibleJobCount: number; rows: unknown[] } {
  const retainedTerminalSubquery = `
    select sweep_id
    from sweep_jobs
    where status in ('completed', 'failed', 'cancelled')
    order by updated_at_unix_seconds desc, sweep_id desc
    limit ?
  `;
  const eligiblePredicate = `
    j.status in ('completed', 'failed', 'cancelled')
    and j.updated_at_unix_seconds <= ?
    and j.sweep_id not in (${retainedTerminalSubquery})
    and not exists (
      select 1 from sweep_execution_leases l where l.sweep_id = j.sweep_id
    )
  `;
  const eligibleJobCount = readCount(db.prepare(`
    select count(*) as count
    from sweep_jobs j
    where ${eligiblePredicate}
  `).get(cutoffUnixSeconds, policy.retainTerminalCount));
  const rows = db.prepare(`
    select
      j.sweep_id,
      j.idempotency_key,
      j.preview_intent_hash,
      j.status,
      j.updated_at_unix_seconds
    from sweep_jobs j
    where ${eligiblePredicate}
    order by j.updated_at_unix_seconds asc, j.sweep_id asc
    limit ?
  `).all(cutoffUnixSeconds, policy.retainTerminalCount, policy.maxDeleteCount);
  return { eligibleJobCount, rows };
}

function parseSqlitePruneCandidate(row: unknown): {
  sweepId: string;
  idempotencyKey?: string;
  previewIntentHash?: string;
  status: "completed" | "failed" | "cancelled";
  updatedAtUnixSeconds: number;
} {
  if (!isRecord(row)) {
    throw new SweepDustError("SQLite prune candidate is invalid", "INVARIANT_FAILED");
  }
  const sweepId = row["sweep_id"];
  const idempotencyKey = row["idempotency_key"];
  const previewIntentHash = row["preview_intent_hash"];
  const status = row["status"];
  const updatedAtUnixSeconds = row["updated_at_unix_seconds"];
  if (
    typeof sweepId !== "string" || sweepId.length === 0 ||
    (idempotencyKey !== null && typeof idempotencyKey !== "string") ||
    (previewIntentHash !== null && typeof previewIntentHash !== "string") ||
    (status !== "completed" && status !== "failed" && status !== "cancelled") ||
    !Number.isSafeInteger(updatedAtUnixSeconds) || (updatedAtUnixSeconds as number) < 0
  ) {
    throw new SweepDustError("SQLite prune candidate is invalid", "INVARIANT_FAILED");
  }
  return {
    sweepId,
    ...(typeof idempotencyKey === "string" ? { idempotencyKey } : {}),
    ...(typeof previewIntentHash === "string" ? { previewIntentHash } : {}),
    status,
    updatedAtUnixSeconds: updatedAtUnixSeconds as number,
  };
}

function runSqliteSchemaStage(stage: string, operation: () => void): void {
  try {
    operation();
  } catch (error) {
    if (error instanceof SweepDustError) {
      throw error;
    }
    throw new SweepDustError(
      "SQLite storage schema migration failed",
      "INVARIANT_FAILED",
      {
        stage,
        causeCode: isRecord(error) && typeof error["code"] === "string" ? error["code"] : "unknown",
        recoveryAction: "Review the local SQLite schema or restore the reviewed backup before real execution.",
      },
    );
  }
}

function ensureSqliteSweepJobColumn(
  db: SqliteDatabase,
  column: "idempotency_key" | "preview_intent_hash",
): void {
  const hasColumn = db.prepare("pragma table_info(sweep_jobs)").all()
    .some((row) => isRecord(row) && row["name"] === column);
  if (!hasColumn) {
    db.exec(`alter table sweep_jobs add column ${column} text`);
  }
}

function ensureSqliteBindingColumn(
  db: SqliteDatabase,
  table: "sweep_jobs" | "audit_events",
): void {
  const hasBindingColumn = db.prepare(`pragma table_info(${table})`).all()
    .some((row) => isRecord(row) && row["name"] === "binding_hash");
  if (!hasBindingColumn) {
    db.exec(`alter table ${table} add column binding_hash text`);
  }
}

function assertSqliteExecutionReservationStateConsistent(db: SqliteDatabase): void {
  const duplicateIdempotencyBindingCount = readCount(db.prepare(`
    select count(*) as count from (
      select idempotency_key
      from sweep_jobs
      where idempotency_key is not null
      group by idempotency_key
      having count(*) > 1
    )
  `).get());
  const duplicatePreviewBindingCount = readCount(db.prepare(`
    select count(*) as count from (
      select preview_intent_hash
      from sweep_jobs
      where preview_intent_hash is not null
      group by preview_intent_hash
      having count(*) > 1
    )
  `).get());
  const activeExecutionCount = readCount(db.prepare(`
    select count(*) as count
    from sweep_jobs
    where status in ('queued', 'running', 'awaiting_mfa')
  `).get());
  if (
    duplicateIdempotencyBindingCount > 0 ||
    duplicatePreviewBindingCount > 0 ||
    activeExecutionCount > 1
  ) {
    throw new SweepDustError(
      "SQLite execution reservation state is inconsistent",
      "INVARIANT_FAILED",
      {
        duplicateIdempotencyBindingCount,
        duplicatePreviewBindingCount,
        activeExecutionCount,
        recoveryAction: "Review and resolve conflicting Sweep jobs before restarting real execution.",
      },
    );
  }
}

function assertSqliteExecutionReservationIndexes(db: SqliteDatabase): void {
  const requiredIndexes = [
    {
      name: "uq_sweep_jobs_idempotency_key",
      canonicalSql: "create unique index uq_sweep_jobs_idempotency_key on sweep_jobs(idempotency_key) where idempotency_key is not null",
    },
    {
      name: "uq_sweep_jobs_preview_intent_hash",
      canonicalSql: "create unique index uq_sweep_jobs_preview_intent_hash on sweep_jobs(preview_intent_hash) where preview_intent_hash is not null",
    },
    {
      name: "uq_sweep_jobs_single_active",
      canonicalSql: "create unique index uq_sweep_jobs_single_active on sweep_jobs((1)) where status in ('queued', 'running', 'awaiting_mfa')",
    },
  ];
  const invalidIndexCount = requiredIndexes.filter((required) => {
    const row = db.prepare("select sql from sqlite_master where type = 'index' and name = ?").get(required.name);
    const canonicalSql = isRecord(row) && typeof row["sql"] === "string"
      ? row["sql"]
        .replace(/\s+/gu, " ")
        .trim()
        .toLowerCase()
        .replace(/^create unique index if not exists /u, "create unique index ")
        .replace(/;$/u, "")
      : "";
    return canonicalSql !== required.canonicalSql;
  }).length;
  if (invalidIndexCount > 0) {
    throw new SweepDustError(
      "SQLite execution reservation indexes are invalid",
      "INVARIANT_FAILED",
      {
        invalidIndexCount,
        recoveryAction: "Restore the reviewed execution-reservation indexes before restarting real execution.",
      },
    );
  }
}

function assertSqliteJobIndexBindings(
  db: SqliteDatabase,
  options: LocalStateOptions,
  readOnly = false,
): void {
  const rows = db.prepare(`select ${sqliteJobProjection} from sweep_jobs`).all();
  for (const row of rows) {
    if (!options.encryptionKey) {
      parseJobRow(row, options);
      continue;
    }
    const binding = sqliteJobBindingFromRow(row, options.encryptionKey);
    if (binding.storedHash === null) {
      if (readOnly) {
        throw sqliteJobBindingMismatch();
      }
      parseJobRow(row, options, true);
      db.prepare(
        "update sweep_jobs set binding_hash = ? where sweep_id = ? and binding_hash is null",
      ).run(binding.expectedHash, binding.id);
      continue;
    }
    if (!constantTimeBindingEqual(binding.storedHash, binding.expectedHash)) {
      throw sqliteJobBindingMismatch();
    }
    parseJobRow(row, options, true);
  }
}

function assertSqliteAuditIndexBindings(
  db: SqliteDatabase,
  options: LocalStateOptions,
  readOnly = false,
): void {
  const rows = db.prepare(`select ${sqliteAuditProjection} from audit_events`).all();
  for (const row of rows) {
    if (!options.encryptionKey) {
      parseAuditEventRow(row, options);
      continue;
    }
    const binding = sqliteAuditBindingFromRow(row, options.encryptionKey);
    if (binding.storedHash === null) {
      if (readOnly) {
        throw sqliteAuditBindingMismatch();
      }
      parseAuditEventRow(row, options, true);
      db.prepare(
        "update audit_events set binding_hash = ? where id = ? and binding_hash is null",
      ).run(binding.expectedHash, binding.id);
      continue;
    }
    if (!constantTimeBindingEqual(binding.storedHash, binding.expectedHash)) {
      throw sqliteAuditBindingMismatch();
    }
    parseAuditEventRow(row, options, true);
  }
  if (readOnly) {
    assertSqliteAuditHeadsInitialized(db, options);
    assertSqliteAuditSequenceIntegrity(db, undefined, options);
    return;
  }
  transaction(db, () => {
    initializeMissingSqliteAuditHeads(db, options);
    initializeMissingSqliteAuditGlobalHead(db, options);
    assertSqliteAuditSequenceIntegrity(db, undefined, options);
  });
}

function assertSqliteAuditHeadsInitialized(db: SqliteDatabase, options: LocalStateOptions): void {
  const expectedMarkerValue = options.encryptionKey
    ? sqliteIndexBindingHash("audit-heads-marker", [1], "", options.encryptionKey)
    : "1";
  const markerRow = db.prepare("select value from storage_metadata where key = 'audit_heads_initialized_v1'").get();
  if (!isRecord(markerRow) || markerRow["value"] !== expectedMarkerValue) {
    throw sqliteAuditSequenceMismatch();
  }
}

function initializeMissingSqliteAuditHeads(db: SqliteDatabase, options: LocalStateOptions): void {
  const markerValue = options.encryptionKey
    ? sqliteIndexBindingHash("audit-heads-marker", [1], "", options.encryptionKey)
    : "1";
  const markerRow = db.prepare("select value from storage_metadata where key = 'audit_heads_initialized_v1'").get();
  if (markerRow !== undefined) {
    if (!isRecord(markerRow) || markerRow["value"] !== markerValue) {
      throw sqliteAuditSequenceMismatch();
    }
    return;
  }

  const existingHeadCount = readCount(db.prepare("select count(*) as count from audit_heads").get());
  if (existingHeadCount === 0) {
    for (const row of readSqliteAuditSequenceRows(db)) {
      if (!isValidSqliteAuditSequenceRow(row)) {
        throw sqliteAuditSequenceMismatch();
      }
      const bindingHash = options.encryptionKey
        ? sqliteAuditHeadBindingHash(
            row.sweep_id,
            row.count,
            row.last_id,
            options.encryptionKey,
          )
        : null;
      db.prepare(
        "insert into audit_heads (sweep_id, event_count, last_event_id, binding_hash) values (?, ?, ?, ?)",
      ).run(row.sweep_id, row.count, row.last_id, bindingHash);
    }
  }
  db.prepare("insert into storage_metadata (key, value) values ('audit_heads_initialized_v1', ?)")
    .run(markerValue);
}

function assertSqliteAuditSequenceIntegrity(
  db: SqliteDatabase,
  sweepId?: string,
  options: LocalStateOptions = {},
): void {
  const eventsBySweep = new Map<string, { count: number; lastId: string }>();
  let invalid = false;
  for (const row of readSqliteAuditSequenceRows(db, sweepId)) {
    if (!isValidSqliteAuditSequenceRow(row) || eventsBySweep.has(row.sweep_id)) {
      invalid = true;
      continue;
    }
    eventsBySweep.set(row.sweep_id, { count: row.count, lastId: row.last_id });
  }

  const headRows = sweepId
    ? db.prepare(`select ${sqliteAuditHeadProjection} from audit_heads where sweep_id = ?`).all(sweepId)
    : db.prepare(`select ${sqliteAuditHeadProjection} from audit_heads`).all();
  const headsBySweep = new Map<string, { count: number; lastId: string }>();
  for (const row of headRows) {
    if (
      !isRecord(row) ||
      typeof row["sweep_id"] !== "string" ||
      !Number.isSafeInteger(row["event_count"]) ||
      (row["event_count"] as number) < 1 ||
      typeof row["last_event_id"] !== "string" ||
      (row["binding_hash"] !== null && typeof row["binding_hash"] !== "string") ||
      headsBySweep.has(row["sweep_id"])
    ) {
      invalid = true;
      continue;
    }
    const count = row["event_count"] as number;
    const lastId = row["last_event_id"];
    if (options.encryptionKey) {
      const expectedHash = sqliteAuditHeadBindingHash(
        row["sweep_id"],
        count,
        lastId,
        options.encryptionKey,
      );
      if (typeof row["binding_hash"] !== "string" || !constantTimeBindingEqual(row["binding_hash"], expectedHash)) {
        invalid = true;
      }
    }
    headsBySweep.set(row["sweep_id"], { count, lastId });
  }

  for (const id of new Set([...eventsBySweep.keys(), ...headsBySweep.keys()])) {
    const events = eventsBySweep.get(id);
    const head = headsBySweep.get(id);
    if (!events || !head || events.count !== head.count || events.lastId !== head.lastId) {
      invalid = true;
    }
  }
  if (invalid) {
    throw sqliteAuditSequenceMismatch();
  }
  assertSqliteAuditGlobalHead(db, options);
}

function initializeMissingSqliteAuditGlobalHead(db: SqliteDatabase, options: LocalStateOptions): void {
  const row = db.prepare("select value from storage_metadata where key = 'audit_global_head_v1'").get();
  if (row !== undefined) {
    if (!isRecord(row) || typeof row["value"] !== "string") {
      throw sqliteAuditSequenceMismatch();
    }
    return;
  }
  db.prepare("insert into storage_metadata (key, value) values ('audit_global_head_v1', ?)")
    .run(sqliteAuditGlobalHeadValue(db, options));
}

function updateSqliteAuditGlobalHead(db: SqliteDatabase, options: LocalStateOptions): void {
  const result = db.prepare("update storage_metadata set value = ? where key = 'audit_global_head_v1'")
    .run(sqliteAuditGlobalHeadValue(db, options));
  if (!isRecord(result) || result["changes"] !== 1) {
    throw sqliteAuditSequenceMismatch();
  }
}

function assertSqliteAuditGlobalHead(db: SqliteDatabase, options: LocalStateOptions): void {
  const row = db.prepare("select value from storage_metadata where key = 'audit_global_head_v1'").get();
  if (!isRecord(row) || typeof row["value"] !== "string") {
    throw sqliteAuditSequenceMismatch();
  }
  const expected = sqliteAuditGlobalHeadValue(db, options);
  const valid = options.encryptionKey
    ? constantTimeBindingEqual(row["value"], expected)
    : row["value"] === expected;
  if (!valid) {
    throw sqliteAuditSequenceMismatch();
  }
}

function sqliteAuditGlobalHeadValue(db: SqliteDatabase, options: LocalStateOptions): string {
  const row = db.prepare(`
    select count(*) as count,
      (select id from audit_events order by rowid desc limit 1) as last_id
    from audit_events
  `).get();
  if (
    !isRecord(row)
    || !Number.isSafeInteger(row["count"])
    || (row["count"] as number) < 0
    || (row["last_id"] !== null && typeof row["last_id"] !== "string")
  ) {
    throw sqliteAuditSequenceMismatch();
  }
  const values: Array<string | number | null> = [row["count"] as number, row["last_id"] as string | null];
  return options.encryptionKey
    ? sqliteIndexBindingHash("audit-global-head", values, "", options.encryptionKey)
    : JSON.stringify(values);
}

function readSqliteAuditSequenceRows(db: SqliteDatabase, sweepId?: string): unknown[] {
  return sweepId
    ? db.prepare(`
        select sweep_id, count(*) as count,
          (select id from audit_events latest where latest.sweep_id = audit_events.sweep_id order by rowid desc limit 1) as last_id
        from audit_events where sweep_id = ? group by sweep_id
      `).all(sweepId)
    : db.prepare(`
        select sweep_id, count(*) as count,
          (select id from audit_events latest where latest.sweep_id = audit_events.sweep_id order by rowid desc limit 1) as last_id
        from audit_events group by sweep_id
      `).all();
}

function isValidSqliteAuditSequenceRow(
  row: unknown,
): row is { sweep_id: string; count: number; last_id: string } {
  return isRecord(row) &&
    typeof row["sweep_id"] === "string" &&
    Number.isSafeInteger(row["count"]) &&
    (row["count"] as number) >= 1 &&
    typeof row["last_id"] === "string" &&
    row["last_id"] === `${row["sweep_id"]}-${String(row["count"])}`;
}

function sqliteAuditSequenceMismatch(): SweepDustError {
  return new SweepDustError(
    "SQLite audit sequence is inconsistent",
    "INVARIANT_FAILED",
    { recoveryAction: "Restore the reviewed SQLite backup before restarting real execution." },
  );
}

function sqliteJobBindingHash(job: SweepJob, payload: string, encryptionKey: string): string {
  return sqliteIndexBindingHash("job", [
    job.sweepId,
    job.idempotencyKey ?? null,
    job.previewIntentHash ?? null,
    job.status,
    job.updatedAtUnixSeconds,
  ], payload, encryptionKey);
}

function sqliteAuditBindingHash(event: AuditEvent, payload: string, encryptionKey: string): string {
  return sqliteIndexBindingHash("audit", [
    event.id,
    event.sweepId,
    event.timestampUnixSeconds,
  ], payload, encryptionKey);
}

function sqliteAuditHeadBindingHash(
  sweepId: string,
  eventCount: number,
  lastEventId: string,
  encryptionKey: string,
): string {
  return sqliteIndexBindingHash(
    "audit-head",
    [sweepId, eventCount, lastEventId],
    "",
    encryptionKey,
  );
}

function sqliteJobBindingFromRow(
  row: unknown,
  encryptionKey: string,
): { id: string; storedHash: string | null; expectedHash: string } {
  if (
    !isRecord(row) ||
    typeof row["sweep_id"] !== "string" ||
    (row["idempotency_key"] !== null && typeof row["idempotency_key"] !== "string") ||
    (row["preview_intent_hash"] !== null && typeof row["preview_intent_hash"] !== "string") ||
    typeof row["status"] !== "string" ||
    !Number.isSafeInteger(row["updated_at_unix_seconds"]) ||
    typeof row["job_json"] !== "string" ||
    (row["binding_hash"] !== null && typeof row["binding_hash"] !== "string")
  ) {
    throw new SweepDustError("SQLite job index columns are invalid", "INVARIANT_FAILED");
  }
  return {
    id: row["sweep_id"],
    storedHash: row["binding_hash"],
    expectedHash: sqliteIndexBindingHash("job", [
      row["sweep_id"],
      row["idempotency_key"],
      row["preview_intent_hash"],
      row["status"],
      row["updated_at_unix_seconds"] as number,
    ], row["job_json"], encryptionKey),
  };
}

function sqliteAuditBindingFromRow(
  row: unknown,
  encryptionKey: string,
): { id: string; storedHash: string | null; expectedHash: string } {
  if (
    !isRecord(row) ||
    typeof row["id"] !== "string" ||
    typeof row["sweep_id"] !== "string" ||
    !Number.isSafeInteger(row["timestamp_unix_seconds"]) ||
    typeof row["event_json"] !== "string" ||
    (row["binding_hash"] !== null && typeof row["binding_hash"] !== "string")
  ) {
    throw new SweepDustError("SQLite audit index columns are invalid", "INVARIANT_FAILED");
  }
  return {
    id: row["id"],
    storedHash: row["binding_hash"],
    expectedHash: sqliteIndexBindingHash("audit", [
      row["id"],
      row["sweep_id"],
      row["timestamp_unix_seconds"] as number,
    ], row["event_json"], encryptionKey),
  };
}

function sqliteIndexBindingHash(
  kind: "job" | "audit" | "audit-head" | "audit-heads-marker" | "audit-global-head",
  indexedValues: Array<string | number | null>,
  payload: string,
  encryptionKey: string,
): string {
  return createHmac("sha256", encryptionKey)
    .update(`sweep-dust-sqlite-${kind}-binding-v1\0`, "utf8")
    .update(JSON.stringify(indexedValues), "utf8")
    .update("\0", "utf8")
    .update(payload, "utf8")
    .digest("hex");
}

function constantTimeBindingEqual(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/u.test(left) || !/^[a-f0-9]{64}$/u.test(right)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function sqliteJobBindingMismatch(): SweepDustError {
  return new SweepDustError(
    "SQLite job index columns do not match the authenticated payload",
    "INVARIANT_FAILED",
    { recoveryAction: "Review the SQLite job store before restarting real execution." },
  );
}

function sqliteAuditBindingMismatch(): SweepDustError {
  return new SweepDustError(
    "SQLite audit index columns do not match the authenticated payload",
    "INVARIANT_FAILED",
    { recoveryAction: "Review the SQLite audit store before restarting real execution." },
  );
}

function createQueuedJob(input: CreateSweepJobInput, now: number): SweepJob {
  return {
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
}

function transaction<T>(db: SqliteDatabase, run: () => T): T {
  db.exec("begin immediate");
  try {
    const result = run();
    db.exec("commit");
    return result;
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}

function parseSqliteJobSummary(row: unknown): SweepJobSummary {
  if (!isRecord(row)) {
    throw new SweepDustError("SQLite job summary is invalid", "INVARIANT_FAILED");
  }
  const total = sqliteSummaryCount(row["total"]);
  const byStatus: Record<SweepJobStatus, number> = {
    queued: sqliteSummaryCount(row["queued"]),
    running: sqliteSummaryCount(row["running"]),
    awaiting_mfa: sqliteSummaryCount(row["awaiting_mfa"]),
    completed: sqliteSummaryCount(row["completed"]),
    failed: sqliteSummaryCount(row["failed"]),
    cancelled: sqliteSummaryCount(row["cancelled"]),
  };
  if (Object.values(byStatus).reduce((sum, count) => sum + count, 0) !== total) {
    throw new SweepDustError("SQLite job summary does not match status counts", "INVARIANT_FAILED");
  }
  const latest = row["latest_updated_at_unix_seconds"];
  if (latest !== null && (!Number.isSafeInteger(latest) || Number(latest) < 0)) {
    throw new SweepDustError("SQLite job summary timestamp is invalid", "INVARIANT_FAILED");
  }
  return {
    total,
    byStatus,
    latestUpdatedAtUnixSeconds: latest === null ? null : Number(latest),
  };
}

function sqliteSummaryCount(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new SweepDustError("SQLite job summary count is invalid", "INVARIANT_FAILED");
  }
  return Number(value);
}

function parseJobRow(
  row: unknown,
  options: LocalStateOptions,
  bindingAlreadyVerified = false,
): SweepJob | undefined {
  if (row === undefined) {
    return undefined;
  }
  if (
    !isRecord(row) ||
    typeof row["sweep_id"] !== "string" ||
    (row["idempotency_key"] !== null && typeof row["idempotency_key"] !== "string") ||
    (row["preview_intent_hash"] !== null && typeof row["preview_intent_hash"] !== "string") ||
    typeof row["status"] !== "string" ||
    !Number.isSafeInteger(row["updated_at_unix_seconds"]) ||
    typeof row["job_json"] !== "string"
  ) {
    throw new SweepDustError("SQLite job index columns are invalid", "INVARIANT_FAILED");
  }
  try {
    if (options.encryptionKey && !bindingAlreadyVerified) {
      const binding = sqliteJobBindingFromRow(row, options.encryptionKey);
      if (
        binding.storedHash === null ||
        !constantTimeBindingEqual(binding.storedHash, binding.expectedHash)
      ) {
        throw sqliteJobBindingMismatch();
      }
    }
    const parsed = parseSqlitePayload(row["job_json"], options);
    if (!isPersistedSweepJob(parsed)) {
      throw new SweepDustError("SQLite job payload is invalid", "INVARIANT_FAILED");
    }
    if (
      parsed.sweepId !== row["sweep_id"] ||
      (parsed.idempotencyKey ?? null) !== row["idempotency_key"] ||
      (parsed.previewIntentHash ?? null) !== row["preview_intent_hash"] ||
      parsed.status !== row["status"] ||
      parsed.updatedAtUnixSeconds !== row["updated_at_unix_seconds"]
    ) {
      throw new SweepDustError(
        "SQLite job index columns do not match the authenticated payload",
        "INVARIANT_FAILED",
        { recoveryAction: "Review the SQLite job store before restarting real execution." },
      );
    }
    return cloneJob(parsed);
  } catch (error) {
    if (isSqlitePayloadEncryptionError(error) || error instanceof SweepDustError) {
      throw error;
    }
    throw new SweepDustError("SQLite job payload is invalid", "INVARIANT_FAILED");
  }
}

function parseAuditEventRow(
  row: unknown,
  options: LocalStateOptions,
  bindingAlreadyVerified = false,
): AuditEvent | undefined {
  if (row === undefined) {
    return undefined;
  }
  if (
    !isRecord(row) ||
    typeof row["id"] !== "string" ||
    typeof row["sweep_id"] !== "string" ||
    !Number.isSafeInteger(row["timestamp_unix_seconds"]) ||
    typeof row["event_json"] !== "string"
  ) {
    throw new SweepDustError("SQLite audit index columns are invalid", "INVARIANT_FAILED");
  }
  try {
    if (options.encryptionKey && !bindingAlreadyVerified) {
      const binding = sqliteAuditBindingFromRow(row, options.encryptionKey);
      if (
        binding.storedHash === null ||
        !constantTimeBindingEqual(binding.storedHash, binding.expectedHash)
      ) {
        throw sqliteAuditBindingMismatch();
      }
    }
    const parsed = parseSqlitePayload(row["event_json"], options);
    const event = parsePersistedAuditEvent(parsed);
    if (!event) {
      throw new SweepDustError("SQLite audit payload is invalid", "INVARIANT_FAILED");
    }
    if (
      event.id !== row["id"] ||
      event.sweepId !== row["sweep_id"] ||
      event.timestampUnixSeconds !== row["timestamp_unix_seconds"]
    ) {
      throw new SweepDustError(
        "SQLite audit index columns do not match the authenticated payload",
        "INVARIANT_FAILED",
        { recoveryAction: "Review the SQLite audit store before restarting real execution." },
      );
    }
    return event;
  } catch (error) {
    if (isSqlitePayloadEncryptionError(error) || error instanceof SweepDustError) {
      throw error;
    }
    throw new SweepDustError("SQLite audit payload is invalid", "INVARIANT_FAILED");
  }
}

function serializeSqlitePayload(value: unknown, options: LocalStateOptions): string {
  const serialized = serializeMaybeEncryptedJson(value, sqlitePayloadOptions(options));
  assertBoundedSqlitePayload(serialized);
  return serialized;
}

function parseSqlitePayload(raw: string, options: LocalStateOptions): unknown {
  assertBoundedSqlitePayload(raw);
  if (options.encryptionKey) {
    let envelope: unknown;
    try {
      envelope = JSON.parse(raw) as unknown;
    } catch {
      throw new SweepDustError("SQLite payload is invalid", "INVARIANT_FAILED");
    }
    if (!isEncryptedJsonEnvelope(envelope, sqlitePayloadFormat)) {
      throw new SweepDustError(
        "SQLite payload is not encrypted with the configured local state key",
        "INVARIANT_FAILED",
        { recoveryAction: "Migrate or recreate the local SQLite store before real execution." },
      );
    }
  }
  return parseMaybeEncryptedJson(raw, sqlitePayloadOptions(options));
}

function assertBoundedSqlitePayload(raw: string): void {
  if (Buffer.byteLength(raw, "utf8") > maxSqlitePayloadBytes) {
    throw new SweepDustError("SQLite payload exceeds the bounded size", "INVARIANT_FAILED", {
      maxSqlitePayloadBytes,
    });
  }
}

function sqlitePayloadOptions(options: LocalStateOptions) {
  return {
    ...(options.encryptionKey ? { encryptionKey: options.encryptionKey } : {}),
    format: sqlitePayloadFormat,
    missingKeyMessage: sqlitePayloadMissingKeyMessage,
    wrongKeyMessage: sqlitePayloadWrongKeyMessage,
  };
}

function isSqlitePayloadEncryptionError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.message.startsWith("SQLite payload is encrypted") ||
    error.message.startsWith("SQLite payload could not be decrypted") ||
    error.message.startsWith("SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY");
}

function readCount(row: unknown): number {
  if (isRecord(row) && typeof row["count"] === "number" && Number.isInteger(row["count"])) {
    return row["count"];
  }
  return 0;
}

function executionLeaseOwnerHash(ownerToken: string): string {
  return createHash("sha256").update(ownerToken, "utf8").digest("hex");
}

function replayTombstoneBinding(
  value: string,
  purpose: "sweep_id_binding" | "idempotency_key_binding" | "preview_intent_binding",
  options: LocalStateOptions,
): string {
  const material = `sweep-dust-replay-tombstone-v1\0${purpose}\0${value}`;
  return options.encryptionKey
    ? createHmac("sha256", options.encryptionKey).update(material, "utf8").digest("hex")
    : createHash("sha256").update(material, "utf8").digest("hex");
}

function sqliteChanges(result: unknown): number {
  if (!isRecord(result) || !Number.isSafeInteger(result["changes"])) {
    throw new SweepDustError("SQLite mutation result is invalid", "INVARIANT_FAILED");
  }
  return result["changes"] as number;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
