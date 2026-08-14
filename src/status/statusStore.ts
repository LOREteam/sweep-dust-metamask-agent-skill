import type { AuditEvent, AuditEventType } from "../domain/types.js";
import { SweepDustError } from "../domain/errors.js";

const auditEventTypes = new Set<AuditEventType>([
  "policy",
  "scan",
  "risk",
  "quote",
  "plan",
  "executing",
  "awaiting_mfa",
  "completed",
  "cancelled",
  "failed",
]);
export const maxAuditEventsPerSweep = 4_096;
const maxAuditMetadataBytes = 65_536;
const maxAuditMessageLength = 1_024;
export const maxAuditBytesPerSweep = 16 * 1024 * 1024;
export const reservedAuditTerminalSlots = 8;
export const reservedAuditSecuritySlots = 8;
const reservedAuditTerminalBytes = reservedAuditTerminalSlots * maxAuditMetadataBytes;
const reservedAuditSecurityBytes = reservedAuditSecuritySlots * maxAuditMetadataBytes;
export const auditStorageOverheadBytesPerEvent = 512;
const terminalAuditEventTypes = new Set<AuditEventType>(["completed", "failed", "cancelled"]);
const securityAuditEventTypes = new Set<AuditEventType>(["policy", "risk"]);
const coalescibleAuditEventTypes = new Set<AuditEventType>(["executing", "awaiting_mfa"]);

export interface StatusStore {
  addEvent(
    sweepId: string,
    type: AuditEventType,
    userVisibleMessage: string,
    metadata?: Record<string, unknown>,
  ): AuditEvent;

  events(sweepId: string): AuditEvent[];
  close?(): void;
}

export class InMemoryStatusStore implements StatusStore {
  private readonly eventsBySweepId = new Map<string, AuditEvent[]>();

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
      timestampUnixSeconds: Math.floor(Date.now() / 1_000),
      sequence: events.length + 1,
    });
    const previous = events.at(-1);
    if (previous && isUnchangedPendingAuditEvent(previous, event)) {
      return cloneEvent(previous);
    }
    assertAuditCapacity(
      event.type,
      events.length,
      events.reduce((total, item) => total + auditEventStorageByteLength(item), 0),
      auditEventStorageByteLength(event),
    );

    events.push(event);
    this.eventsBySweepId.set(sweepId, events);
    return cloneEvent(event);
  }

  events(sweepId: string): AuditEvent[] {
    return (this.eventsBySweepId.get(sweepId) ?? []).map(cloneEvent);
  }
}

export function auditEventStorageByteLength(event: AuditEvent): number {
  return Buffer.byteLength(JSON.stringify(event), "utf8") + auditStorageOverheadBytesPerEvent;
}

export function assertAuditCapacity(
  type: AuditEventType,
  currentEventCount: number,
  currentByteCount: number,
  nextEventByteCount: number,
): void {
  const eventLimit = terminalAuditEventTypes.has(type)
    ? maxAuditEventsPerSweep
    : securityAuditEventTypes.has(type)
      ? maxAuditEventsPerSweep - reservedAuditTerminalSlots
      : maxAuditEventsPerSweep - reservedAuditTerminalSlots - reservedAuditSecuritySlots;
  const byteLimit = terminalAuditEventTypes.has(type)
    ? maxAuditBytesPerSweep
    : securityAuditEventTypes.has(type)
      ? maxAuditBytesPerSweep - reservedAuditTerminalBytes
      : maxAuditBytesPerSweep - reservedAuditTerminalBytes - reservedAuditSecurityBytes;
  if (currentEventCount >= eventLimit) {
    throw new SweepDustError("Sweep audit event capacity is reserved for terminal or security records", "INVARIANT_FAILED", {
      maxAuditEventsPerSweep,
      eventLimit,
    });
  }
  if (!Number.isSafeInteger(currentByteCount) || currentByteCount < 0 ||
    !Number.isSafeInteger(nextEventByteCount) || nextEventByteCount < 0 ||
    currentByteCount + nextEventByteCount > byteLimit) {
    throw new SweepDustError("Sweep audit byte capacity is reserved for terminal or security records", "INVARIANT_FAILED", {
      maxAuditBytesPerSweep,
      byteLimit,
    });
  }
}

export function isUnchangedPendingAuditEvent(previous: AuditEvent, next: AuditEvent): boolean {
  return previous.sweepId === next.sweepId &&
    previous.type === next.type &&
    coalescibleAuditEventTypes.has(next.type) &&
    previous.userVisibleMessage === next.userVisibleMessage &&
    JSON.stringify(previous.metadata) === JSON.stringify(next.metadata);
}

export function cloneEvent(event: AuditEvent): AuditEvent {
  return {
    ...event,
    metadata: cloneAuditMetadata(event.metadata),
  };
}

export function createBoundedAuditEvent(input: {
  sweepId: string;
  type: AuditEventType;
  userVisibleMessage: string;
  metadata?: Record<string, unknown>;
  timestampUnixSeconds: number;
  sequence: number;
}): AuditEvent {
  const event: AuditEvent = {
    id: `${input.sweepId}-${input.sequence}`,
    timestampUnixSeconds: input.timestampUnixSeconds,
    sweepId: input.sweepId,
    type: input.type,
    userVisibleMessage: input.userVisibleMessage,
    metadata: normalizeAuditMetadata(input.metadata ?? {}),
  };
  if (!isPersistedAuditEvent(event)) {
    throw new SweepDustError("Sweep audit event is invalid", "INVARIANT_FAILED", {
      field: "auditEvent",
    });
  }
  return event;
}

export function parsePersistedAuditEvent(value: unknown): AuditEvent | undefined {
  return isPersistedAuditEvent(value) ? cloneEvent(value) : undefined;
}

function isPersistedAuditEvent(value: unknown): value is AuditEvent {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.id === "string" &&
    /^[A-Za-z0-9._-]{1,112}$/u.test(value.id) &&
    typeof value.timestampUnixSeconds === "number" &&
    Number.isSafeInteger(value.timestampUnixSeconds) &&
    value.timestampUnixSeconds >= 0 &&
    typeof value.sweepId === "string" &&
    /^[A-Za-z0-9._-]{1,96}$/u.test(value.sweepId) &&
    typeof value.type === "string" &&
    auditEventTypes.has(value.type as AuditEventType) &&
    typeof value.userVisibleMessage === "string" &&
    value.userVisibleMessage.length > 0 &&
    value.userVisibleMessage.length <= maxAuditMessageLength &&
    isRecord(value.metadata) &&
    serializedMetadataByteLength(value.metadata) <= maxAuditMetadataBytes
  );
}

function normalizeAuditMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  let serialized: string;
  try {
    serialized = JSON.stringify(metadata, (_key, item: unknown) =>
      typeof item === "bigint" ? item.toString() : item,
    );
  } catch {
    throw new SweepDustError("Sweep audit metadata is not JSON serializable", "INVARIANT_FAILED", {
      field: "auditMetadata",
    });
  }
  if (Buffer.byteLength(serialized, "utf8") > maxAuditMetadataBytes) {
    throw new SweepDustError("Sweep audit metadata exceeds the bounded size", "INVARIANT_FAILED", {
      maxAuditMetadataBytes,
    });
  }
  const parsed = JSON.parse(serialized) as unknown;
  if (!isRecord(parsed)) {
    throw new SweepDustError("Sweep audit metadata must be an object", "INVARIANT_FAILED", {
      field: "auditMetadata",
    });
  }
  return parsed;
}

function cloneAuditMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(metadata)) as Record<string, unknown>;
}

function serializedMetadataByteLength(metadata: Record<string, unknown>): number {
  try {
    return Buffer.byteLength(JSON.stringify(metadata), "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
