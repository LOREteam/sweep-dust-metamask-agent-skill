import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  encryptLocalStateFileInPlace,
  readLocalState,
  updateLocalStateAtomic,
  writeLocalStateAtomic,
} from "../src/storage/localState.js";

describe("local atomic state", () => {
  it("rejects a broad workspace state path before creating or hardening artifacts", () => {
    const filePath = join(process.cwd(), "unsafe-local-state.json");

    expect(() => writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [],
      audit: [],
    })).toThrow("Sweep Dust state root must be a dedicated child directory");
    expect(existsSync(filePath)).toBe(false);
    expect(existsSync(join(process.cwd(), ".sweep-dust-state-root"))).toBe(false);
  });

  it("fails closed and preserves a corrupted state file", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-"));
    const filePath = join(dir, "state.json");
    writeFileSync(filePath, "{not valid json", "utf8");

    expect(() => readLocalState(filePath)).toThrow("restore a reviewed backup");
    expect(readFileSync(filePath, "utf8")).toBe("{not valid json");
    expect(readdirSync(dir).filter((name) => name.startsWith("state.json.corrupt-"))).toHaveLength(0);
  });

  it("rejects an oversized state file before reading it into memory", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-oversized-"));
    const filePath = join(dir, "state.json");
    writeFileSync(filePath, "{}", "utf8");
    truncateSync(filePath, 64 * 1024 * 1024 + 1);

    expect(() => readLocalState(filePath)).toThrow("restore a reviewed backup");
    expect(existsSync(filePath)).toBe(true);
  });

  it("requires explicit recovery instead of silently falling back to an older snapshot", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-backup-"));
    const filePath = join(dir, "state.json");

    writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [{ sweepId: "previous-good" }],
      audit: [{ type: "created" }],
    });
    writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [{ sweepId: "newer-good" }],
      audit: [],
    });
    writeFileSync(filePath, "{not valid json", "utf8");

    expect(() => readLocalState(filePath)).toThrow("restore a reviewed backup");
    expect(readLocalState(`${filePath}.bak`)).toEqual({
      version: 1,
      jobs: [{ sweepId: "previous-good" }],
      audit: [{ type: "created" }],
    });
    expect(readFileSync(`${filePath}.bak`, "utf8")).toContain("previous-good");
    expect(existsSync(filePath)).toBe(true);
  });

  it("refuses atomic writes while another writer holds the state lock", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-lock-"));
    const filePath = join(dir, "state.json");
    writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [{ sweepId: "existing" }],
      audit: [],
    });
    writeFileSync(`${filePath}.lock`, "locked", "utf8");

    expect(() =>
      writeLocalStateAtomic(filePath, {
        version: 1,
        jobs: [{ sweepId: "overwritten" }],
        audit: [],
      })
    ).toThrow(/locked/);

    expect(readLocalState(filePath).jobs).toEqual([{ sweepId: "existing" }]);
  });

  it("updates local state inside one locked read-modify-write section", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-update-"));
    const filePath = join(dir, "state.json");
    writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [{ sweepId: "existing" }],
      audit: [],
    });

    const updated = updateLocalStateAtomic(filePath, (state) => ({
      ...state,
      audit: [...state.audit, { id: "event-1" }],
    }));

    expect(updated).toEqual({
      version: 1,
      jobs: [{ sweepId: "existing" }],
      audit: [{ id: "event-1" }],
    });
    expect(readLocalState(filePath)).toEqual(updated);
  });

  it("encrypts atomic state snapshots when a local state encryption key is configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-encrypted-"));
    const filePath = join(dir, "state.json");
    const options = { encryptionKey: "local-state-test-key-123" };

    writeLocalStateAtomic(
      filePath,
      {
        version: 1,
        jobs: [{ sweepId: "sweep-secret" }],
        audit: [{ sweepId: "sweep-secret", type: "executing" }],
      },
      options,
    );

    const raw = readFileSync(filePath, "utf8");
    expect(raw).not.toContain("sweep-secret");
    expect(JSON.parse(raw)).toMatchObject({
      version: 2,
      format: "sweep-dust-local-state",
      encryption: {
        algorithm: "aes-256-gcm",
        kdf: "scrypt",
        n: 16_384,
        r: 8,
        p: 1,
        keyLength: 32,
      },
    });
    expect(readLocalState(filePath, options)).toEqual({
      version: 1,
      jobs: [{ sweepId: "sweep-secret" }],
      audit: [{ sweepId: "sweep-secret", type: "executing" }],
    });
  });

  it("fails closed when encrypted atomic state is read without the configured key", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-encrypted-missing-key-"));
    const filePath = join(dir, "state.json");

    writeLocalStateAtomic(
      filePath,
      {
        version: 1,
        jobs: [{ sweepId: "sweep-secret" }],
        audit: [],
      },
      { encryptionKey: "local-state-test-key-123" },
    );

    expect(() => readLocalState(filePath)).toThrow("Local state is encrypted");
    expect(existsSync(filePath)).toBe(true);
  });

  it("fails closed when encrypted atomic state is read with the wrong key", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-encrypted-wrong-key-"));
    const filePath = join(dir, "state.json");

    writeLocalStateAtomic(
      filePath,
      {
        version: 1,
        jobs: [{ sweepId: "sweep-secret" }],
        audit: [],
      },
      { encryptionKey: "local-state-test-key-123" },
    );

    expect(() =>
      readLocalState(filePath, { encryptionKey: "wrong-local-state-test-key" }),
    ).toThrow("Local state could not be decrypted");
    expect(existsSync(filePath)).toBe(true);
  });

  it("encrypts backup snapshots when replacing encrypted local state", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-encrypted-backup-"));
    const filePath = join(dir, "state.json");
    const options = { encryptionKey: "local-state-test-key-123" };

    writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [{ sweepId: "first-secret" }],
      audit: [],
    }, options);
    writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [{ sweepId: "second-secret" }],
      audit: [],
    }, options);

    const backupRaw = readFileSync(`${filePath}.bak`, "utf8");
    expect(backupRaw).not.toContain("first-secret");
    expect(readLocalState(`${filePath}.bak`, options).jobs).toEqual([{ sweepId: "first-secret" }]);
  });

  it("fails closed on plaintext local state when encryption is configured, and encrypts backup after explicit migration", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-plaintext-backup-migration-"));
    const filePath = join(dir, "state.json");
    const options = { encryptionKey: "local-state-test-key-123" };

    writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [{ sweepId: "plaintext-before-encryption" }],
      audit: [],
    });

    expect(() => readLocalState(filePath, options)).toThrow("Local state could not be decrypted");
    expect(() => writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [{ sweepId: "should-not-overwrite-plaintext" }],
      audit: [],
    }, options)).toThrow("Local state could not be decrypted");

    expect(encryptLocalStateFileInPlace(filePath, options)).toBe(true);
    writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [{ sweepId: "encrypted-after-enable" }],
      audit: [],
    }, options);

    const activeRaw = readFileSync(filePath, "utf8");
    const backupRaw = readFileSync(`${filePath}.bak`, "utf8");
    expect(activeRaw).not.toContain("encrypted-after-enable");
    expect(backupRaw).not.toContain("plaintext-before-encryption");
    expect(readLocalState(`${filePath}.bak`, options).jobs).toEqual([
      { sweepId: "plaintext-before-encryption" },
    ]);
  });

  it("does not overwrite encrypted local state when the configured key is wrong", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-encrypted-overwrite-"));
    const filePath = join(dir, "state.json");

    writeLocalStateAtomic(filePath, {
      version: 1,
      jobs: [{ sweepId: "original-secret" }],
      audit: [],
    }, { encryptionKey: "local-state-test-key-123" });

    const before = readFileSync(filePath, "utf8");
    expect(() =>
      writeLocalStateAtomic(filePath, {
        version: 1,
        jobs: [{ sweepId: "replacement-secret" }],
        audit: [],
      }, { encryptionKey: "wrong-local-state-test-key" }),
    ).toThrow("Local state could not be decrypted");

    expect(readFileSync(filePath, "utf8")).toBe(before);
    expect(readLocalState(filePath, { encryptionKey: "local-state-test-key-123" }).jobs).toEqual([
      { sweepId: "original-secret" },
    ]);
  });

  it("upgrades a readable legacy v1 envelope to salted v2 in place", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-state-v1-upgrade-"));
    const filePath = join(dir, "state.json");
    const encryptionKey = "local-state-test-key-123";
    const snapshot = { version: 1, jobs: [{ sweepId: "legacy-secret" }], audit: [] } as const;
    writeFileSync(filePath, JSON.stringify(legacyLocalStateEnvelope(snapshot, encryptionKey)), "utf8");

    expect(encryptLocalStateFileInPlace(filePath, { encryptionKey })).toBe(true);
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toMatchObject({
      version: 2,
      format: "sweep-dust-local-state",
      encryption: { kdf: "scrypt" },
    });
    expect(readLocalState(filePath, { encryptionKey })).toEqual(snapshot);
    expect(encryptLocalStateFileInPlace(filePath, { encryptionKey })).toBe(false);
  });
});

function legacyLocalStateEnvelope(value: unknown, encryptionKey: string): object {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    createHash("sha256").update(encryptionKey, "utf8").digest(),
    iv,
  );
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(value), "utf8"),
    cipher.final(),
  ]);
  return {
    version: 1,
    format: "sweep-dust-local-state",
    encryption: {
      algorithm: "aes-256-gcm",
      kdf: "sha256",
      iv: iv.toString("base64url"),
      tag: cipher.getAuthTag().toString("base64url"),
    },
    ciphertext: ciphertext.toString("base64url"),
  };
}
