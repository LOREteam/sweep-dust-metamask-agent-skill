import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  AtomicFileStatusStore,
  FileStatusStore,
  readAtomicAuditEvents,
  readAuditEvents,
} from "../src/status/fileStatusStore.js";
import { AtomicFileSweepJobStore } from "../src/jobs/sweepJobStore.js";

describe("FileStatusStore", () => {
  it("persists audit events as JSONL and serializes bigint metadata", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-dust-audit-"));
    const filePath = join(dir, "audit.jsonl");
    const store = new FileStatusStore(filePath, () => 123);

    const event = store.addEvent("sweep-1", "executing", "Executing quote", {
      quoteId: "quote-1",
      amountRaw: 250n,
    });
    event.metadata.quoteId = "mutated";

    const lines = readFileSync(filePath, "utf8").trim().split(/\r?\n/);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      id: "sweep-1-1",
      timestampUnixSeconds: 123,
      sweepId: "sweep-1",
      type: "executing",
      userVisibleMessage: "Executing quote",
      metadata: {
        quoteId: "quote-1",
        amountRaw: "250",
      },
    });
    expect(store.events("sweep-1")[0]).toMatchObject({
      metadata: {
        quoteId: "quote-1",
        amountRaw: "250",
      },
    });
  });

  it("deep-clones nested metadata and rejects oversized audit payloads", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-dust-audit-bounds-"));
    const filePath = join(dir, "audit.jsonl");
    const store = new FileStatusStore(filePath, () => 123);
    const source = { nested: { code: "original" } };

    const event = store.addEvent("sweep-1", "executing", "Executing quote", source);
    source.nested.code = "source-mutated";
    (event.metadata["nested"] as { code: string }).code = "result-mutated";

    expect(store.events("sweep-1")[0]?.metadata).toEqual({ nested: { code: "original" } });
    expect(() => store.addEvent("sweep-1", "failed", "Failed", {
      oversized: "x".repeat(65_537),
    })).toThrow("bounded size");
  });

  it("coalesces unchanged pending observations and preserves terminal byte capacity", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-dust-audit-capacity-")), "audit.jsonl");
    const store = new FileStatusStore(filePath, () => 123);
    const first = store.addEvent("sweep-capacity", "executing", "Request remains pending", { status: "PENDING" });
    expect(store.addEvent("sweep-capacity", "executing", "Request remains pending", { status: "PENDING" }))
      .toEqual(first);
    expect(store.events("sweep-capacity")).toHaveLength(1);

    let ordinaryCount = 0;
    while (true) {
      try {
        store.addEvent("sweep-capacity", "quote", "Large quote observation", {
          index: ordinaryCount,
          payload: "x".repeat(60_000),
        });
        ordinaryCount += 1;
      } catch (error) {
        expect(error).toMatchObject({ message: expect.stringContaining("byte capacity is reserved") });
        break;
      }
    }
    expect(ordinaryCount).toBeGreaterThan(100);
    expect(store.addEvent("sweep-capacity", "failed", "Terminal summary", {
      reasonCode: "recovery_required",
    })).toMatchObject({ type: "failed" });
  });

  it("continues persisted event sequencing after a process restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-dust-audit-restart-"));
    const filePath = join(dir, "audit.jsonl");
    new FileStatusStore(filePath, () => 123).addEvent("sweep-1", "executing", "Executing");

    const restarted = new FileStatusStore(filePath, () => 124);
    restarted.addEvent("sweep-1", "completed", "Completed");

    expect(readAuditEvents(filePath, "sweep-1").map((event) => event.id)).toEqual([
      "sweep-1-1",
      "sweep-1-2",
    ]);
  });

  it("reads persisted audit events for a specific sweep id", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-dust-audit-"));
    const filePath = join(dir, "audit.jsonl");
    const store = new FileStatusStore(filePath, () => 123);

    store.addEvent("sweep-1", "executing", "Executing", { quoteId: "quote-1" });
    store.addEvent("sweep-2", "failed", "Failed", { quoteId: "quote-2" });

    expect(readAuditEvents(filePath, "sweep-1")).toEqual([
      expect.objectContaining({
        sweepId: "sweep-1",
        type: "executing",
        metadata: { quoteId: "quote-1" },
      }),
    ]);
  });

  it("returns an empty list when the audit file does not exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-dust-audit-"));

    expect(readAuditEvents(join(dir, "missing.jsonl"), "sweep-1")).toEqual([]);
  });

  it("fails closed on malformed persisted JSONL lines", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-dust-audit-"));
    const filePath = join(dir, "audit.jsonl");
    writeFileSync(
      filePath,
      [
        JSON.stringify({
          id: "sweep-1-1",
          timestampUnixSeconds: 123,
          sweepId: "sweep-1",
          type: "executing",
          userVisibleMessage: "Executing",
          metadata: { quoteId: "quote-1" },
        }),
        "{not valid json",
        JSON.stringify({
          id: "sweep-1-2",
          timestampUnixSeconds: 124,
          sweepId: "sweep-1",
          type: "completed",
          userVisibleMessage: "Completed",
          metadata: { quoteId: "quote-1" },
        }),
      ].join("\n"),
      "utf8",
    );

    expect(() => readAuditEvents(filePath, "sweep-1")).toThrow("restore a reviewed backup");
  });
});

describe("AtomicFileStatusStore", () => {
  it("coalesces unchanged pending observations without rewriting a duplicate event", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-state-pending-dedupe-")), "state.json");
    const store = new AtomicFileStatusStore(filePath, () => 123);
    const first = store.addEvent("sweep-1", "executing", "Request remains pending", { status: "PENDING" });
    expect(store.addEvent("sweep-1", "executing", "Request remains pending", { status: "PENDING" }))
      .toEqual(first);
    expect(readAtomicAuditEvents(filePath, "sweep-1")).toHaveLength(1);
  });

  it("fails closed when an atomic snapshot contains an invalid audit event", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-state-corrupt-audit-")), "state.json");
    writeFileSync(filePath, JSON.stringify({ version: 1, jobs: [], audit: [{ id: "missing-fields" }] }), "utf8");

    expect(() => readAtomicAuditEvents(filePath)).toThrow("restore a reviewed backup");
  });

  it("persists audit events in the shared atomic state file without clobbering jobs", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-state-"));
    const filePath = join(dir, "state.json");
    const jobStore = new AtomicFileSweepJobStore(filePath, () => 100);
    const statusStore = new AtomicFileStatusStore(filePath, () => 123);

    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    const event = statusStore.addEvent("sweep-1", "executing", "Executing quote", {
      quoteId: "quote-1",
      amountRaw: 250n,
    });
    event.metadata.quoteId = "mutated";

    expect(readAtomicAuditEvents(filePath, "sweep-1")).toEqual([
      expect.objectContaining({
        id: "sweep-1-1",
        timestampUnixSeconds: 123,
        sweepId: "sweep-1",
        type: "executing",
        metadata: {
          quoteId: "quote-1",
          amountRaw: "250",
        },
      }),
    ]);
    expect(new AtomicFileSweepJobStore(filePath).get("sweep-1")).toMatchObject({
      sweepId: "sweep-1",
      status: "queued",
    });
  });

  it("fails closed on plaintext audit lines when an encryption key is configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-dust-audit-plaintext-downgrade-"));
    const filePath = join(dir, "audit.jsonl");
    new FileStatusStore(filePath, () => 123).addEvent("sweep-1", "executing", "Executing");

    expect(() => readAuditEvents(filePath, "sweep-1", { encryptionKey: "test-local-state-encryption-key" }))
      .toThrow("JSONL payload could not be decrypted");
    expect(() => new FileStatusStore(filePath, () => 123, { encryptionKey: "test-local-state-encryption-key" }))
      .toThrow("JSONL payload could not be decrypted");
  });
});
