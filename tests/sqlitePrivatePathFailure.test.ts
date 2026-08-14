import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/storage/privateLocalPath.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/storage/privateLocalPath.js")>(),
  hardenPrivateLocalPath: vi.fn(() => {
    throw new Error("sensitive operating-system diagnostic");
  }),
}));

describe("SQLite private path failures", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("reports ACL hardening separately from database corruption without leaking diagnostics", async () => {
    const { createPersistentJobStore } = await import("../src/storage/persistentStores.js");
    const root = mkdtempSync(join(tmpdir(), "sweep-private-path-failure-"));
    const paths = {
      statePath: join(root, "state.json"),
      jobLogPath: join(root, "jobs.jsonl"),
      auditLogPath: join(root, "audit.jsonl"),
      sqlitePath: join(root, "state.sqlite"),
    };

    let failure: unknown;
    try {
      createPersistentJobStore(paths, {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).toMatchObject({
      name: "SweepDustError",
      message: "SQLite private storage permissions could not be verified",
      code: "INVARIANT_FAILED",
      details: {
        storageKind: "sqlite",
        recoveryAction: expect.any(String),
      },
    });
    expect(JSON.stringify(failure)).not.toContain("sensitive operating-system diagnostic");
    expect(JSON.stringify(failure)).not.toContain(paths.sqlitePath);
  });
});
