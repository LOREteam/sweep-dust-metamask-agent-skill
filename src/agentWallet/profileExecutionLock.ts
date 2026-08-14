import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export interface AgentWalletProfileExecutionLock {
  release(): void;
}

export function acquireAgentWalletProfileExecutionLock(mmHome: string): AgentWalletProfileExecutionLock {
  if (!isAbsolute(mmHome)) {
    throw new Error("Agent Wallet profile lock requires an absolute MM_HOME");
  }
  const resolvedHome = resolve(mmHome);
  const homeMetadata = lstatSync(resolvedHome);
  if (!homeMetadata.isDirectory() || homeMetadata.isSymbolicLink() || realpathSync(resolvedHome) !== resolvedHome) {
    throw new Error("Agent Wallet profile lock requires a canonical non-linked MM_HOME");
  }
  const lockPath = join(resolvedHome, ".sweep-dust-mm-profile.lock");
  let descriptor: number;
  try {
    descriptor = openSync(lockPath, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("MetaMask Agent Wallet profile is already in use by another Sweep Dust process");
    }
    throw error;
  }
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
