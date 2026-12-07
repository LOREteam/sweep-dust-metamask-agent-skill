import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export interface AgentWalletProfileExecutionLock {
  release(): void;
}

const maxLockFileBytes = 64;

export function acquireAgentWalletProfileExecutionLock(mmHome: string): AgentWalletProfileExecutionLock {
  if (!isAbsolute(mmHome)) {
    throw new Error("Agent Wallet profile lock requires an absolute MM_HOME");
  }
  const resolvedHome = resolve(mmHome);
  const homeMetadata = lstatSync(resolvedHome);
  const canonicalHome = realpathSync(resolvedHome);
  if (
    !homeMetadata.isDirectory()
    || homeMetadata.isSymbolicLink()
    || !sameCanonicalLockPath(canonicalHome, resolvedHome)
  ) {
    throw new Error("Agent Wallet profile lock requires a canonical non-linked MM_HOME");
  }
  const lockPath = join(canonicalHome, ".sweep-dust-mm-profile.lock");
  const descriptor = openExclusiveProfileLock(lockPath);
  let identity: BigIntStats;
  try {
    writeFileSync(descriptor, `${process.pid}\n`, "utf8");
    fsyncSync(descriptor);
    identity = fstatSync(descriptor, { bigint: true });
    if (!identity.isFile() || identity.isSymbolicLink() || identity.nlink !== 1n) {
      throw new Error("Agent Wallet profile lock is not a private regular file");
    }
  } catch (error) {
    closeSync(descriptor);
    try { unlinkSync(lockPath); } catch { /* Preserve the original error. */ }
    throw error;
  }
  closeSync(descriptor);
  let released = false;
  return {
    release(): void {
      if (released) return;
      const current = lstatSync(lockPath, { bigint: true });
      if (
        !current.isFile() || current.isSymbolicLink()
        || current.dev !== identity.dev || current.ino !== identity.ino
      ) {
        throw new Error("Agent Wallet profile lock identity changed before release");
      }
      unlinkSync(lockPath);
      released = true;
    },
  };
}

function openExclusiveProfileLock(lockPath: string): number {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return openSync(lockPath, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      if (attempt === 0 && tryCleanupStaleProfileLock(lockPath)) {
        continue;
      }
      throw new Error("MetaMask Agent Wallet profile is already in use by another Sweep Dust process");
    }
  }
  throw new Error("MetaMask Agent Wallet profile is already in use by another Sweep Dust process");
}

function tryCleanupStaleProfileLock(lockPath: string): boolean {
  let existing: BigIntStats;
  try {
    existing = lstatSync(lockPath, { bigint: true });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
  if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1n || existing.size > BigInt(maxLockFileBytes)) {
    return false;
  }
  let readFd: number | undefined;
  let content = "";
  try {
    readFd = openSync(lockPath, "r");
    const fdStats = fstatSync(readFd, { bigint: true });
    if (
      !fdStats.isFile()
      || fdStats.isSymbolicLink()
      || fdStats.nlink !== 1n
      || fdStats.dev !== existing.dev
      || fdStats.ino !== existing.ino
      || fdStats.size > BigInt(maxLockFileBytes)
    ) {
      return false;
    }
    const buffer = Buffer.alloc(maxLockFileBytes);
    const bytesRead = readSync(readFd, buffer, 0, buffer.byteLength, 0);
    content = buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return false;
  } finally {
    if (readFd !== undefined) {
      try { closeSync(readFd); } catch { /* Ignore close errors on read-only lock inspection. */ }
    }
  }

  const pidMatch = /^([1-9]\d{0,9})\r?\n?$/u.exec(content);
  if (!pidMatch?.[1]) {
    return false;
  }
  const pid = Number(pidMatch[1]);
  if (!Number.isSafeInteger(pid) || pid <= 0 || isProcessAlive(pid)) {
    return false;
  }

  try {
    const current = lstatSync(lockPath, { bigint: true });
    if (
      !current.isFile()
      || current.isSymbolicLink()
      || current.nlink !== 1n
      || current.dev !== existing.dev
      || current.ino !== existing.ino
      || current.mtimeNs !== existing.mtimeNs
    ) {
      return false;
    }
    unlinkSync(lockPath);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function sameCanonicalLockPath(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}
