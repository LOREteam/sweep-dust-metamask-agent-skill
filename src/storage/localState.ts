import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import {
  isEncryptedJsonEnvelope,
  parseMaybeEncryptedJson,
  serializeMaybeEncryptedJson,
} from "./encryptedJson.js";
import { readBoundedRegularFile } from "./boundedFile.js";
import {
  assertOwnedDedicatedStoreFilePath,
  hardenPrivateLocalPath,
} from "./privateLocalPath.js";

export interface LocalStateSnapshot {
  version: 1;
  jobs: unknown[];
  audit: unknown[];
}

export interface LocalStateOptions {
  encryptionKey?: string;
}

const maxLocalStateFileBytes = 64 * 1024 * 1024;

export function localStateOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): LocalStateOptions {
  const encryptionKey = env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]?.trim();
  if (!encryptionKey) {
    return {};
  }
  assertUsableLocalStateEncryptionKey(encryptionKey);
  return { encryptionKey };
}

export function readLocalState(filePath: string, options: LocalStateOptions = {}): LocalStateSnapshot {
  if (!existsSync(filePath)) {
    return emptyLocalState();
  }

  try {
    const parsed = parseLocalStateSnapshot(readLocalStateText(filePath), options);
    if (!parsed) {
      throw localStateCorruptionError();
    }
    return cloneLocalStateSnapshot(parsed);
  } catch (error) {
    if (isLocalStateEncryptionError(error)) {
      throw error;
    }
    throw localStateCorruptionError();
  }
}

export function writeLocalStateAtomic(
  filePath: string,
  snapshot: LocalStateSnapshot,
  options: LocalStateOptions = {},
): void {
  withLocalStateLock(filePath, () => {
    writeLocalStateSnapshot(filePath, snapshot, options);
  });
}

export function updateLocalStateAtomic(
  filePath: string,
  update: (snapshot: LocalStateSnapshot) => LocalStateSnapshot,
  options: LocalStateOptions = {},
): LocalStateSnapshot {
  return withLocalStateLock(filePath, () => {
    const updated = update(readLocalState(filePath, options));
    writeLocalStateSnapshot(filePath, updated, options);
    return cloneLocalStateSnapshot(updated);
  });
}

export function encryptLocalStateFileInPlace(
  filePath: string,
  options: Required<Pick<LocalStateOptions, "encryptionKey">>,
): boolean {
  assertUsableLocalStateEncryptionKey(options.encryptionKey);
  if (!existsSync(filePath)) {
    return false;
  }

  return withLocalStateLock(filePath, () => {
    const raw = readLocalStateText(filePath);
    const parsed = JSON.parse(raw) as unknown;
    if (isEncryptedJsonEnvelope(parsed, "sweep-dust-local-state") && parsed.version === 2) {
      return false;
    }
    const snapshot = isEncryptedJsonEnvelope(parsed, "sweep-dust-local-state")
      ? parseMaybeEncryptedJson(raw, localStateEncryptionOptions(options))
      : parsed;
    if (!isLocalStateSnapshot(snapshot)) {
      throw new Error("Local state migration requires a valid plaintext atomic snapshot");
    }

    const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    writeBoundedLocalStateTemp(tempPath, `${serializeLocalStateSnapshot(snapshot, options)}\n`);
    try {
      renameSync(tempPath, filePath);
      hardenPrivateLocalPath(filePath, "file");
      fsyncParentDirectory(filePath);
    } catch (error) {
      try {
        unlinkSync(tempPath);
      } catch {
        // The original state is still intact; temp cleanup failure should not mask the root cause.
      }
      throw error;
    }
    return true;
  });
}

function writeLocalStateSnapshot(
  filePath: string,
  snapshot: LocalStateSnapshot,
  options: LocalStateOptions,
): void {
  mkdirSync(dirname(filePath), { recursive: true });
  hardenPrivateLocalPath(dirname(filePath), "directory");
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  writeBoundedLocalStateTemp(tempPath, `${serializeLocalStateSnapshot(snapshot, options)}\n`);
  try {
    backupCurrentLocalState(filePath, options);
    renameSync(tempPath, filePath);
    hardenPrivateLocalPath(filePath, "file");
    fsyncParentDirectory(filePath);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // The original state is still intact; temp cleanup failure should not mask the root cause.
    }
    throw error;
  }
}

function serializeLocalStateSnapshot(snapshot: LocalStateSnapshot, options: LocalStateOptions): string {
  const plaintext = JSON.stringify(snapshot, null, 2);
  if (!options.encryptionKey) {
    return plaintext;
  }
  return serializeMaybeEncryptedJson(snapshot, localStateEncryptionOptions(options));
}

function assertUsableLocalStateEncryptionKey(encryptionKey: string): void {
  if (encryptionKey.trim().length < 16) {
    throw new Error("SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters");
  }
}

function localStateEncryptionOptions(options: LocalStateOptions) {
  if (options.encryptionKey !== undefined) {
    assertUsableLocalStateEncryptionKey(options.encryptionKey);
  }
  return {
    ...(options.encryptionKey !== undefined ? { encryptionKey: options.encryptionKey } : {}),
    format: "sweep-dust-local-state",
    missingKeyMessage: "Local state is encrypted; set SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY to read it",
    wrongKeyMessage: "Local state could not be decrypted with the configured encryption key",
  };
}

function isLocalStateEncryptionError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.message.startsWith("Local state is encrypted") ||
    error.message.startsWith("Local state could not be decrypted") ||
    error.message.startsWith("SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY");
}

function withLocalStateLock<T>(filePath: string, run: () => T): T {
  assertOwnedDedicatedStoreFilePath(filePath);
  mkdirSync(dirname(filePath), { recursive: true });
  hardenPrivateLocalPath(dirname(filePath), "directory");
  const lockPath = localStateLockPath(filePath);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(lockPath, "wx");
    writeFileSync(descriptor, `${process.pid}\n`, "utf8");
    return run();
  } catch (error) {
    if (isFileExistsError(error)) {
      throw new Error(`Local state file is locked by another writer: ${lockPath}`);
    }
    throw error;
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor);
      try {
        unlinkSync(lockPath);
      } catch {
        // A missing lock after a successful write should not hide the write result.
      }
    }
  }
}

function emptyLocalState(): LocalStateSnapshot {
  return {
    version: 1,
    jobs: [],
    audit: [],
  };
}

function isLocalStateSnapshot(value: unknown): value is LocalStateSnapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { version?: unknown }).version === 1 &&
    Array.isArray((value as { jobs?: unknown }).jobs) &&
    Array.isArray((value as { audit?: unknown }).audit)
  );
}

function parseLocalStateSnapshot(value: string, options: LocalStateOptions): LocalStateSnapshot | undefined {
  const parsed = parseMaybeEncryptedJson(value, localStateEncryptionOptions(options));
  return isLocalStateSnapshot(parsed) ? parsed : undefined;
}

function cloneLocalStateSnapshot(snapshot: LocalStateSnapshot): LocalStateSnapshot {
  return {
    version: 1,
    jobs: [...snapshot.jobs],
    audit: [...snapshot.audit],
  };
}

function backupCurrentLocalState(filePath: string, options: LocalStateOptions): void {
  if (!existsSync(filePath)) {
    return;
  }

  try {
    const parsed = parseLocalStateSnapshot(readLocalStateText(filePath), options);
    if (parsed) {
      if (options.encryptionKey) {
        writeBoundedLocalStateFile(
          localStateBackupPath(filePath),
          `${serializeLocalStateSnapshot(parsed, options)}\n`,
        );
      } else {
        copyFileSync(filePath, localStateBackupPath(filePath));
        hardenPrivateLocalPath(localStateBackupPath(filePath), "file");
      }
    }
  } catch (error) {
    if (isLocalStateEncryptionError(error)) {
      throw error;
    }
    // Keep writes available even when the previous snapshot cannot be backed up.
  }
}

function readLocalStateText(path: string): string {
  return readBoundedRegularFile(path, {
    maxBytes: maxLocalStateFileBytes,
    description: "Sweep Dust local state file",
  }).toString("utf8");
}

function writeBoundedLocalStateTemp(path: string, value: string): void {
  assertBoundedLocalStateValue(value);
  const descriptor = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    writeFileSync(descriptor, value, "utf8");
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  hardenPrivateLocalPath(path, "file");
}

function writeBoundedLocalStateFile(path: string, value: string): void {
  assertBoundedLocalStateValue(value);
  writeFileSync(path, value, { encoding: "utf8", mode: 0o600 });
  hardenPrivateLocalPath(path, "file");
}

function assertBoundedLocalStateValue(value: string): void {
  if (Buffer.byteLength(value, "utf8") > maxLocalStateFileBytes) {
    throw new Error(`Sweep Dust local state exceeds ${maxLocalStateFileBytes} bytes`);
  }
}

function localStateCorruptionError(): Error {
  return new Error("Local state is corrupt; restore a reviewed backup before continuing");
}

function fsyncParentDirectory(filePath: string): void {
  if (process.platform === "win32") {
    return;
  }
  const descriptor = openSync(dirname(filePath), constants.O_RDONLY);
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function localStateBackupPath(filePath: string): string {
  return `${filePath}.bak`;
}

function localStateLockPath(filePath: string): string {
  return `${filePath}.lock`;
}

function isFileExistsError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "EEXIST"
  );
}
