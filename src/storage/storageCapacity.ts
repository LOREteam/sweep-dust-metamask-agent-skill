import { existsSync, lstatSync, statfsSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const minimumFreeStorageBytesForExecution = 128 * 1024 * 1024;

export interface StorageCapacityReport {
  status: "pass" | "block" | "unavailable";
  minimumFreeBytes: number;
  availableBytes?: number;
  databaseBytes?: number;
}

export function inspectStorageCapacity(sqlitePath: string): StorageCapacityReport {
  const minimumFreeBytes = minimumFreeStorageBytesForExecution;
  try {
    const directory = nearestExistingDirectory(dirname(resolve(sqlitePath)));
    if (!directory) {
      return { status: "unavailable", minimumFreeBytes };
    }
    const stats = statfsSync(directory, { bigint: true });
    const availableBytes = boundedByteCount(stats.bavail * stats.bsize);
    const databaseBytes = existingRegularFileBytes(sqlitePath);
    return {
      status: availableBytes >= minimumFreeBytes ? "pass" : "block",
      minimumFreeBytes,
      availableBytes,
      ...(databaseBytes === undefined ? {} : { databaseBytes }),
    };
  } catch {
    return { status: "unavailable", minimumFreeBytes };
  }
}

export function storageCapacityBlocker(report: StorageCapacityReport): string | undefined {
  if (report.status === "block") {
    return "Real execution requires at least 128 MiB of free local storage";
  }
  if (report.status === "unavailable") {
    return "Real execution requires verifying free local storage capacity";
  }
  return undefined;
}

function nearestExistingDirectory(start: string): string | undefined {
  let current = start;
  while (true) {
    if (existsSync(current)) {
      return lstatSync(current).isDirectory() ? current : undefined;
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

function existingRegularFileBytes(path: string): number | undefined {
  if (!existsSync(path)) {
    return undefined;
  }
  const stats = lstatSync(path, { bigint: true });
  if (!stats.isFile()) {
    return undefined;
  }
  return boundedByteCount(stats.size);
}

function boundedByteCount(value: bigint): number {
  if (value < 0n) {
    throw new RangeError("Storage byte count is negative");
  }
  return value > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(value);
}
