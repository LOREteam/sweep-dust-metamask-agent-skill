import { existsSync } from "node:fs";
import { dirname } from "node:path";

import type { AuditEvent, AuditEventType } from "../domain/types.js";
import { parseMaybeEncryptedJson, serializeMaybeEncryptedJson } from "../storage/encryptedJson.js";
import { appendBoundedRegularFile, readBoundedRegularFile } from "../storage/boundedFile.js";
import { readLocalState, updateLocalStateAtomic, type LocalStateOptions } from "../storage/localState.js";
import {
  assertOwnedDedicatedStoreFilePath,
  hardenPrivateLocalPath,
} from "../storage/privateLocalPath.js";
import {
  assertAuditCapacity,
  auditEventStorageByteLength,
  cloneEvent,
  createBoundedAuditEvent,
  isUnchangedPendingAuditEvent,
  maxAuditBytesPerSweep,
  maxAuditEventsPerSweep,
  parsePersistedAuditEvent,
  type StatusStore,
} from "./statusStore.js";

type Clock = () => number;
const jsonlAuditPayloadFormat = "sweep-dust-jsonl-audit";
const jsonlPayloadMissingKeyMessage =
  "JSONL payload is encrypted; set SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY to read it";
const jsonlPayloadWrongKeyMessage =
  "JSONL payload could not be decrypted with the configured encryption key";
const maxLegacyAuditLogBytes = 64 * 1024 * 1024;

export class FileStatusStore implements StatusStore {
  private readonly eventsBySweepId = new Map<string, AuditEvent[]>();

  constructor(
    private readonly filePath: string,
    private readonly clock: Clock = () => Math.floor(Date.now() / 1_000),
    private readonly localStateOptions: LocalStateOptions = {},
  ) {
    assertOwnedDedicatedStoreFilePath(filePath);
    hardenPrivateLocalPath(dirname(filePath), "directory");
    for (const event of readAuditEvents(filePath, undefined, localStateOptions)) {
      const events = this.eventsBySweepId.get(event.sweepId) ?? [];
      if (events.length >= maxAuditEventsPerSweep) {
        throw new Error("Sweep audit event limit exceeded");
      }
      const byteCount = events.reduce((total, item) => total + auditEventStorageByteLength(item), 0);
      if (byteCount + auditEventStorageByteLength(event) > maxAuditBytesPerSweep) {
        throw new Error("Sweep audit byte limit exceeded");
      }
      events.push(event);
      this.eventsBySweepId.set(event.sweepId, events);
    }
  }

  addEvent(
    sweepId: string,
    type: AuditEventType,
    userVisibleMessage: string,
    metadata: Record<string, unknown> = {},
  ): AuditEvent {
    const events = this.eventsBySweepId.get(sweepId) ?? [];
    const event = createBoundedAuditEvent({
      sweepId,
      type,
      userVisibleMessage,
      metadata,
      timestampUnixSeconds: this.clock(),
      sequence: events.length + 1,
    });
    const previous = events.at(-1);
    if (previous && isUnchangedPendingAuditEvent(previous, event)) {
      return cloneEvent(previous);
    }
    assertAuditCapacity(
      type,
      events.length,
      events.reduce((total, item) => total + auditEventStorageByteLength(item), 0),
      auditEventStorageByteLength(event),
    );

    events.push(event);
    this.eventsBySweepId.set(sweepId, events);
    appendBoundedRegularFile(
      this.filePath,
      `${serializeJsonlAuditPayload(event, this.localStateOptions)}\n`,
      { maxBytes: maxLegacyAuditLogBytes, description: "Sweep Dust legacy audit log" },
    );
    return cloneEvent(event);
  }

  events(sweepId: string): AuditEvent[] {
    return (this.eventsBySweepId.get(sweepId) ?? []).map(cloneEvent);
  }
}

export class AtomicFileStatusStore implements StatusStore {
  constructor(
    private readonly filePath: string,
    private readonly clock: Clock = () => Math.floor(Date.now() / 1_000),
    private readonly localStateOptions: LocalStateOptions = {},
  ) {
    assertOwnedDedicatedStoreFilePath(filePath);
    hardenPrivateLocalPath(dirname(filePath), "directory");
  }

  addEvent(
    sweepId: string,
    type: AuditEventType,
    userVisibleMessage: string,
    metadata: Record<string, unknown> = {},
  ): AuditEvent {
    let event: AuditEvent | undefined;
    updateLocalStateAtomic(this.filePath, (state) => {
      const events = state.audit.map(requiredAuditEventValue);
      const sweepEvents = events.filter((item) => item.sweepId === sweepId);
      const sweepEventCount = sweepEvents.length;
      event = createBoundedAuditEvent({
        sweepId,
        type,
        userVisibleMessage,
        metadata,
        timestampUnixSeconds: this.clock(),
        sequence: sweepEventCount + 1,
      });
      const previous = sweepEvents.at(-1);
      if (previous && isUnchangedPendingAuditEvent(previous, event)) {
        event = previous;
        return state;
      }
      assertAuditCapacity(
        type,
        sweepEventCount,
        sweepEvents.reduce((total, item) => total + auditEventStorageByteLength(item), 0),
        auditEventStorageByteLength(event),
      );

      return {
        version: 1,
        jobs: state.jobs,
        audit: [...events, event],
      };
    }, this.localStateOptions);

    if (!event) {
      throw new Error("Atomic audit event was not created");
    }
    return cloneEvent(event);
  }

  events(sweepId: string): AuditEvent[] {
    return readAtomicAuditEvents(this.filePath, sweepId, this.localStateOptions);
  }
}

export function readAuditEvents(
  filePath: string,
  sweepId?: string,
  localStateOptions: LocalStateOptions = {},
): AuditEvent[] {
  if (!existsSync(filePath)) {
    return [];
  }

  return readBoundedRegularFile(filePath, {
    maxBytes: maxLegacyAuditLogBytes,
    description: "Sweep Dust legacy audit log",
  }).toString("utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => parseAuditEvent(line, localStateOptions))
    .filter((event) => !sweepId || event.sweepId === sweepId)
    .map(cloneEvent);
}

export function readAtomicAuditEvents(
  filePath: string,
  sweepId?: string,
  localStateOptions: LocalStateOptions = {},
): AuditEvent[] {
  return readLocalState(filePath, localStateOptions).audit
    .map(requiredAuditEventValue)
    .filter((event) => !sweepId || event.sweepId === sweepId)
    .map(cloneEvent);
}

function parseAuditEvent(line: string, localStateOptions: LocalStateOptions): AuditEvent {
  try {
    const parsed = parseJsonlAuditPayload(line, localStateOptions);
    return requiredAuditEventValue(parsed);
  } catch (error) {
    if (isJsonlPayloadEncryptionError(error)) {
      throw error;
    }
    throw persistedAuditCorruptionError();
  }
}

function serializeJsonlAuditPayload(event: AuditEvent, localStateOptions: LocalStateOptions): string {
  return serializeMaybeEncryptedJson(event, jsonlPayloadOptions(localStateOptions));
}

function parseJsonlAuditPayload(line: string, localStateOptions: LocalStateOptions): unknown {
  return parseMaybeEncryptedJson(line, jsonlPayloadOptions(localStateOptions));
}

function jsonlPayloadOptions(localStateOptions: LocalStateOptions) {
  return {
    ...(localStateOptions.encryptionKey !== undefined ? { encryptionKey: localStateOptions.encryptionKey } : {}),
    format: jsonlAuditPayloadFormat,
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

function parseAuditEventValue(value: unknown): AuditEvent | undefined {
  return parsePersistedAuditEvent(value);
}

function requiredAuditEventValue(value: unknown): AuditEvent {
  const event = parseAuditEventValue(value);
  if (!event) {
    throw persistedAuditCorruptionError();
  }
  return event;
}

function persistedAuditCorruptionError(): Error {
  return new Error("Persisted Sweep audit state is corrupt; restore a reviewed backup before continuing");
}
