import { existsSync } from "node:fs";

import { parse as parseDotenv } from "dotenv";

import { readBoundedUtf8File } from "../storage/boundedFile.js";

export const maxWorkspaceDotenvBytes = 64 * 1_024;

const forbiddenWorkspaceDotenvKeys = new Set([
  "MM_MNEMONIC",
  "MM_PASSWORD",
  "MM_PRIVATE_KEY",
  "MM_RECOVERY_PHRASE",
  "MM_SEED_PHRASE",
]);
const reviewedWorkspaceDotenvPrivateKeyPathKeys = new Set([
  "SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH",
]);
const forbiddenWorkspaceDotenvKeyPattern = /(?:^|_)(?:MNEMONIC|PASSWORD|PASSPHRASE|PRIVATE_KEY|RECOVERY_PHRASE|SEED_PHRASE)(?:_|$)/u;

function isForbiddenWorkspaceDotenvKey(key: string): boolean {
  if (forbiddenWorkspaceDotenvKeys.has(key)) {
    return true;
  }
  // A reviewed filesystem location is configuration, not wallet key material.
  // Keep the shipped registry-signing path usable while rejecting inline keys.
  if (reviewedWorkspaceDotenvPrivateKeyPathKeys.has(key)) {
    return false;
  }
  return forbiddenWorkspaceDotenvKeyPattern.test(key);
}

export type SafeDotenvFile =
  | { exists: false }
  | { exists: true; raw: string; values: Record<string, string> };

export function readSafeDotenvFile(path = ".env"): SafeDotenvFile {
  if (!existsSync(path)) {
    return { exists: false };
  }
  const raw = readBoundedUtf8File(path, {
    maxBytes: maxWorkspaceDotenvBytes,
    description: "Workspace dotenv file",
  });
  const values = parseDotenv(raw);
  const forbiddenKeys = Object.keys(values)
    .map((key) => key.trim().toUpperCase())
    .filter(isForbiddenWorkspaceDotenvKey);
  if (forbiddenKeys.length > 0) {
    throw new Error(
      `Workspace dotenv must not contain wallet credential keys: ${[...new Set(forbiddenKeys)].join(", ")}`,
    );
  }
  return { exists: true, raw, values };
}

export function loadSafeDotenv(
  path = ".env",
  env: NodeJS.ProcessEnv = process.env,
): void {
  const file = readSafeDotenvFile(path);
  if (!file.exists) {
    return;
  }
  for (const [key, value] of Object.entries(file.values)) {
    if (env[key] === undefined) {
      env[key] = value;
    }
  }
}
