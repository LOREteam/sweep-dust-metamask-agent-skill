import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnSyncMock = vi.hoisted(() => vi.fn(() => ({
  status: 0,
  stdout: "pass",
  stderr: "",
})));

vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawnSync: spawnSyncMock,
}));

import { AtomicFileSweepJobStore, FileSweepJobStore } from "../src/jobs/sweepJobStore.js";
import { AtomicFileStatusStore, FileStatusStore } from "../src/status/fileStatusStore.js";
import {
  assertOwnedDedicatedStateRoot,
  stateRootOwnershipMarkerPath,
} from "../src/storage/privateLocalPath.js";
import { SqliteStatusStore, SqliteSweepJobStore } from "../src/storage/sqliteStores.js";

const temporaryDirectories: string[] = [];

beforeEach(() => {
  spawnSyncMock.mockClear();
});

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("direct persistent store state-root boundary", () => {
  const directStoreFactories = [
    ["legacy job JSONL", (path: string) => new FileSweepJobStore(path)],
    ["atomic job state", (path: string) => new AtomicFileSweepJobStore(path)],
    ["legacy audit JSONL", (path: string) => new FileStatusStore(path)],
    ["atomic audit state", (path: string) => new AtomicFileStatusStore(path)],
    ["SQLite jobs", (path: string) => new SqliteSweepJobStore(path)],
    ["SQLite audit", (path: string) => new SqliteStatusStore(path)],
  ] as const;

  it.each(directStoreFactories)(
    "rejects an unowned non-empty root before %s can inspect, harden, or write",
    (_label, createStore) => {
      const parent = temporaryDirectory();
      const stateRoot = join(parent, "unowned-state");
      const storePath = join(stateRoot, "state.sqlite");
      const siblingPath = join(stateRoot, "unrelated.txt");
      mkdirSync(stateRoot);
      writeFileSync(siblingPath, "untouched", "utf8");

      expect(() => createStore(storePath)).toThrow(/reviewed store|legacy artifact/u);

      expect(spawnSyncMock).not.toHaveBeenCalled();
      expect(existsSync(storePath)).toBe(false);
      expect(existsSync(stateRootOwnershipMarkerPath(stateRoot))).toBe(false);
      expect(readFileSync(siblingPath, "utf8")).toBe("untouched");
    },
  );

  it("rejects filesystem, home, and workspace roots before ACL inspection or writes", () => {
    const uniqueName = `sweep-direct-root-${randomUUID()}.json`;
    const paths = [
      join(parse(tmpdir()).root, uniqueName),
      join(homedir(), uniqueName),
      join(process.cwd(), uniqueName),
    ];

    for (const path of paths) {
      expect(() => new FileStatusStore(path)).toThrow(/dedicated/u);
      expect(existsSync(path)).toBe(false);
    }
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });

  it("rejects a linked state root without touching its target or invoking ACL helpers", () => {
    const parent = temporaryDirectory();
    const target = join(parent, "redirected-state");
    const linkedRoot = join(parent, "state-link");
    const siblingPath = join(target, "unrelated.txt");
    mkdirSync(target);
    writeFileSync(siblingPath, "untouched", "utf8");
    symlinkSync(target, linkedRoot, process.platform === "win32" ? "junction" : "dir");

    expect(() => new FileStatusStore(join(linkedRoot, "audit.jsonl"))).toThrow(/links|reparse/u);

    expect(spawnSyncMock).not.toHaveBeenCalled();
    expect(readFileSync(siblingPath, "utf8")).toBe("untouched");
    expect(existsSync(join(target, "audit.jsonl"))).toBe(false);
    expect(existsSync(stateRootOwnershipMarkerPath(target))).toBe(false);
  });

  it("adopts only an exact legacy file-store artifact and preserves its contents", () => {
    const parent = temporaryDirectory();
    const stateRoot = join(parent, "legacy-state");
    const jobLogPath = join(stateRoot, "jobs.jsonl");
    mkdirSync(stateRoot);
    writeFileSync(jobLogPath, "", "utf8");

    expect(() => new FileSweepJobStore(jobLogPath)).not.toThrow();

    expect(existsSync(stateRootOwnershipMarkerPath(stateRoot))).toBe(true);
    expect(readFileSync(jobLogPath, "utf8")).toBe("");
  });

  it("opens direct SQLite stores inside an explicitly owned root", () => {
    const parent = temporaryDirectory();
    const stateRoot = assertOwnedDedicatedStateRoot(join(parent, "owned-state"));
    const sqlitePath = join(stateRoot, "state.sqlite");

    const jobStore = new SqliteSweepJobStore(sqlitePath);
    jobStore.close();
    const statusStore = new SqliteStatusStore(sqlitePath);
    statusStore.close();

    expect(existsSync(sqlitePath)).toBe(true);
    expect(existsSync(stateRootOwnershipMarkerPath(stateRoot))).toBe(true);
  });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "sweep-direct-store-root-"));
  temporaryDirectories.push(directory);
  return directory;
}
