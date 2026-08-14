import { describe, expect, it } from "vitest";

import {
  InMemoryStatusStore,
  maxAuditEventsPerSweep,
  reservedAuditSecuritySlots,
  reservedAuditTerminalSlots,
} from "../src/status/statusStore.js";

describe("audit capacity and terminal reservation", () => {
  it("coalesces unchanged pending observations", () => {
    const store = new InMemoryStatusStore();

    const first = store.addEvent("sweep-pending", "executing", "Request remains pending", {
      status: "PENDING",
    });
    const duplicate = store.addEvent("sweep-pending", "executing", "Request remains pending", {
      status: "PENDING",
    });

    expect(duplicate).toEqual(first);
    expect(store.events("sweep-pending")).toHaveLength(1);
  });

  it("reserves independent security and terminal slots after ordinary audit pressure", () => {
    const store = new InMemoryStatusStore();
    const ordinaryLimit = maxAuditEventsPerSweep - reservedAuditSecuritySlots - reservedAuditTerminalSlots;
    for (let index = 0; index < ordinaryLimit; index += 1) {
      store.addEvent("sweep-flood", "quote", "Quote observation", { index });
    }
    expect(() => store.addEvent("sweep-flood", "quote", "Ordinary overflow")).toThrow(
      "capacity is reserved",
    );

    for (let index = 0; index < reservedAuditSecuritySlots; index += 1) {
      store.addEvent("sweep-flood", "risk", "Security observation", { index });
    }
    expect(() => store.addEvent("sweep-flood", "risk", "Security overflow")).toThrow(
      "capacity is reserved",
    );

    for (let index = 0; index < reservedAuditTerminalSlots; index += 1) {
      store.addEvent("sweep-flood", "failed", "Terminal observation", { index });
    }
    expect(store.events("sweep-flood")).toHaveLength(maxAuditEventsPerSweep);
    expect(() => store.addEvent("sweep-flood", "completed", "Terminal overflow")).toThrow(
      "capacity is reserved",
    );
  });

  it("reserves byte capacity for security and terminal records", () => {
    const store = new InMemoryStatusStore();
    let ordinaryCount = 0;
    while (true) {
      try {
        store.addEvent("sweep-byte-flood", "quote", "Large quote observation", {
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
    expect(store.addEvent("sweep-byte-flood", "risk", "Security summary", {
      reasonCode: "provider_unavailable",
    })).toMatchObject({ type: "risk" });
    expect(store.addEvent("sweep-byte-flood", "failed", "Terminal summary", {
      reasonCode: "recovery_required",
    })).toMatchObject({ type: "failed" });
  });
});
