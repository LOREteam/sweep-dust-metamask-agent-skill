import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readSafeDotenvFile } from "./config/safeDotenv.js";
import { readBoundedRegularFile } from "./storage/boundedFile.js";
import {
  assertOwnedDedicatedStateRoot,
  hardenPrivateLocalPath,
} from "./storage/privateLocalPath.js";

export interface SkillRuntimeEnvironmentInput {
  runtimeUrl: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDirectory?: string;
}

export interface SkillRuntimeEnvironment {
  skillRoot: string;
  stateRoot: string;
  tokenRegistryPath: string;
  tokenRegistrySignaturePath: string;
  tokenRegistryPublicKeyPath: string;
}

const minimumLocalStateEncryptionKeyLength = 16;
const legacyAdoptionFileNames = [
  "state.sqlite",
  "state.sqlite-wal",
  "state.sqlite-shm",
  "state.json",
  "audit.jsonl",
  "jobs.jsonl",
  "runtime.key",
] as const;
const legacyAdoptionDirectoryNames = ["previews"] as const;
const strippedUntrustedEnvKeys = new Set([
  "SWEEP_DUST_LOCAL_EXECUTION_POLICY",
  "SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT",
  "SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY",
  "MM_MNEMONIC",
  "MM_PRIVATE_KEY",
  "MM_RECOVERY_PHRASE",
  "MM_SEED_PHRASE",
]);

export function configureSkillRuntimeEnvironment(
  input: SkillRuntimeEnvironmentInput,
): SkillRuntimeEnvironment {
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  const homeDirectory = input.homeDirectory ?? homedir();
  const runtimeDirectory = dirname(fileURLToPath(input.runtimeUrl));
  const runtimePath = fileURLToPath(input.runtimeUrl);
  const skillRoot = resolve(runtimeDirectory, "..");

  stripUntrustedSkillRuntimeEnv(env);
  assertValidConfiguredLocalStateEncryptionKey(env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]);

  const configuredStateRoot = env["SWEEP_DUST_HOME"]?.trim() || defaultSkillStateRoot({
    env,
    platform,
    homeDirectory,
  });
  const tokenRegistryPath = join(skillRoot, "config", "token-registry.json");
  const tokenRegistrySignaturePath = `${tokenRegistryPath}.sig.json`;
  const tokenRegistryPublicKeyPath = join(skillRoot, "config", "token-registry-public.pem");

  const legacyAdoption = existingLegacyAdoptionTargets(configuredStateRoot);
  const stateRoot = assertOwnedDedicatedStateRoot(configuredStateRoot, {
    homeDirectory,
    platform,
    ...legacyAdoption,
  });
  const stateRootStats = lstatSync(stateRoot);
  if (!stateRootStats.isDirectory() || stateRootStats.isSymbolicLink()) {
    throw new Error("Sweep Dust state root must be a regular directory");
  }
  hardenPrivateLocalPath(stateRoot, "directory");

  const runtimeEnvPath = join(stateRoot, "runtime.env");
  loadValidatedRuntimeEnv(runtimeEnvPath, env);
  stripUntrustedSkillRuntimeEnv(env);
  assertValidConfiguredLocalStateEncryptionKey(env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]);

  const runtimeHash = runtimeBindingHash(runtimePath);
  const localStateSecret = resolveOrBootstrapLocalStateEncryptionKey(stateRoot, runtimeEnvPath, env);

  env["SWEEP_DUST_TOKEN_REGISTRY_PATH"] = tokenRegistryPath;
  env["SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH"] = tokenRegistrySignaturePath;
  env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"] = tokenRegistryPublicKeyPath;
  env["DOTENV_CONFIG_PATH"] = runtimeEnvPath;
  env["SWEEP_DUST_RUNTIME_KIND"] = "skill-bundled";
  env["SWEEP_DUST_RUNTIME_BINDING_SHA256"] = runtimeHash;
  setDefault(env, "SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE", "auto");
  setDefault(env, "SWEEP_DUST_STATE_PATH", join(stateRoot, "state.json"));
  setDefault(env, "SWEEP_DUST_AUDIT_LOG_PATH", join(stateRoot, "audit.jsonl"));
  setDefault(env, "SWEEP_DUST_JOB_LOG_PATH", join(stateRoot, "jobs.jsonl"));
  setDefault(env, "SWEEP_DUST_SQLITE_PATH", join(stateRoot, "state.sqlite"));
  setDefault(env, "SWEEP_DUST_PREVIEW_SESSION_DIR", join(stateRoot, "previews"));
  setDefault(env, "SWEEP_DUST_STORAGE_KIND", "sqlite");
  setDefault(env, "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY", localStateSecret);
  setDefault(env, "SWEEP_DUST_PREVIEW_INTENT_SECRET", deriveSecret(localStateSecret, "preview-intent"));

  return {
    skillRoot,
    stateRoot,
    tokenRegistryPath,
    tokenRegistrySignaturePath,
    tokenRegistryPublicKeyPath,
  };
}

function stripUntrustedSkillRuntimeEnv(env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (strippedUntrustedEnvKeys.has(upper) || upper.startsWith("SWEEP_DUST_SERVICE_FEE_")) {
      delete env[key];
    }
  }
}

function assertValidConfiguredLocalStateEncryptionKey(value: string | undefined): void {
  const trimmed = value?.trim();
  if (trimmed && trimmed.length < minimumLocalStateEncryptionKeyLength) {
    throw new Error("SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters");
  }
}

function existingLegacyAdoptionTargets(configuredStateRoot: string): {
  legacyArtifactPaths?: readonly string[];
  legacyDirectoryPaths?: readonly string[];
} {
  if (!configuredStateRoot.trim() || configuredStateRoot.includes("\0") || !existsSync(configuredStateRoot)) {
    return {};
  }
  const rootStats = lstatSync(configuredStateRoot);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    return {};
  }
  const legacyArtifactPaths = legacyAdoptionFileNames
    .map((name) => join(configuredStateRoot, name))
    .filter((candidate) => existsSync(candidate));
  const legacyDirectoryPaths = legacyAdoptionDirectoryNames
    .map((name) => join(configuredStateRoot, name))
    .filter((candidate) => existsSync(candidate));
  return {
    ...(legacyArtifactPaths.length > 0 ? { legacyArtifactPaths } : {}),
    ...(legacyDirectoryPaths.length > 0 ? { legacyDirectoryPaths } : {}),
  };
}

function loadValidatedRuntimeEnv(runtimeEnvPath: string, env: NodeJS.ProcessEnv): void {
  const file = readSafeDotenvFile(runtimeEnvPath);
  if (!file.exists) {
    return;
  }
  hardenPrivateLocalPath(runtimeEnvPath, "file");
  for (const [key, value] of Object.entries(file.values)) {
    if (env[key] === undefined || (key === "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY" && env[key]?.trim() === "")) {
      env[key] = value;
    }
  }
}

function resolveOrBootstrapLocalStateEncryptionKey(
  stateRoot: string,
  runtimeEnvPath: string,
  env: NodeJS.ProcessEnv,
): string {
  const configured = env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]?.trim();
  if (configured) {
    return configured;
  }
  const legacyRuntimeKeyPath = join(stateRoot, "runtime.key");
  if (existsSync(legacyRuntimeKeyPath) || isFreshIncompleteRuntimeSecret(legacyRuntimeKeyPath)) {
    return loadExistingRuntimeSecret(legacyRuntimeKeyPath);
  }
  return loadOrCreateRuntimeEnvEncryptionKey(runtimeEnvPath);
}

function loadOrCreateRuntimeEnvEncryptionKey(runtimeEnvPath: string): string {
  const existing = readSafeDotenvFile(runtimeEnvPath);
  const existingKey = existing.exists
    ? existing.values["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]?.trim()
    : undefined;
  if (existingKey) {
    assertValidConfiguredLocalStateEncryptionKey(existingKey);
    hardenPrivateLocalPath(runtimeEnvPath, "file");
    return existingKey;
  }

  const generated = randomBytes(32).toString("hex");
  const entryLine = `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY=${generated}\n`;
  if (!existing.exists) {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);
    let descriptor: number | undefined;
    try {
      descriptor = openSync(runtimeEnvPath, flags, 0o600);
      writeFileSync(descriptor, entryLine, "utf8");
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      hardenPrivateLocalPath(runtimeEnvPath, "file");
      return generated;
    } catch (error) {
      if (descriptor !== undefined) {
        closeSync(descriptor);
      }
      if (!isExistingFileError(error)) {
        throw error;
      }
      const raced = readSafeDotenvFile(runtimeEnvPath);
      const racedKey = raced.exists
        ? raced.values["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]?.trim()
        : undefined;
      if (racedKey) {
        assertValidConfiguredLocalStateEncryptionKey(racedKey);
        hardenPrivateLocalPath(runtimeEnvPath, "file");
        return racedKey;
      }
    }
  }

  const current = readSafeDotenvFile(runtimeEnvPath);
  const preservedLines = current.exists
    ? current.raw
      .split(/\r?\n/u)
      .filter((line) => !/^\s*(?:export\s+)?SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY\s*=/u.test(line))
    : [];
  while (preservedLines.length > 0 && preservedLines[preservedLines.length - 1] === "") {
    preservedLines.pop();
  }
  const nextRaw = `${[...preservedLines, `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY=${generated}`].join("\n")}\n`;
  const temporaryPath = `${runtimeEnvPath}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporaryPath, "wx", 0o600);
    writeFileSync(descriptor, nextRaw, "utf8");
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    hardenPrivateLocalPath(temporaryPath, "file");
    renameSync(temporaryPath, runtimeEnvPath);
    hardenPrivateLocalPath(runtimeEnvPath, "file");
    return generated;
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor);
    }
  }
}

function runtimeBindingHash(path: string): string {
  const bytes = readBoundedRegularFile(path, {
    minBytes: 1,
    maxBytes: 32 * 1024 * 1024,
    description: "Sweep Dust runtime",
  });
  return createHash("sha256").update(bytes).digest("hex");
}

function defaultSkillStateRoot(input: {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  homeDirectory: string;
}): string {
  if (input.platform === "win32") {
    const localAppData = input.env["LOCALAPPDATA"]?.trim() ||
      join(input.homeDirectory, "AppData", "Local");
    return join(localAppData, "SweepDust");
  }
  if (input.platform === "darwin") {
    return join(input.homeDirectory, "Library", "Application Support", "SweepDust");
  }
  const stateHome = input.env["XDG_STATE_HOME"]?.trim() ||
    join(input.homeDirectory, ".local", "state");
  return join(stateHome, "sweep-dust");
}

function setDefault(env: NodeJS.ProcessEnv, key: string, value: string): void {
  if (!env[key]?.trim()) {
    env[key] = value;
  }
}

function loadExistingRuntimeSecret(path: string): string {
  let secret: string;
  try {
    secret = readRuntimeSecret(path);
  } catch (error) {
    if (isFreshIncompleteRuntimeSecret(path)) {
      secret = readRuntimeSecretAfterConcurrentCreate(path);
    } else {
      throw error;
    }
  }
  hardenPrivateLocalPath(path, "file");
  return secret;
}

function isFreshIncompleteRuntimeSecret(path: string): boolean {
  try {
    const stats = lstatSync(path);
    return stats.isFile() &&
      !stats.isSymbolicLink() &&
      stats.size < 43 &&
      Date.now() - stats.mtimeMs <= 5_000;
  } catch {
    return false;
  }
}

function readRuntimeSecretAfterConcurrentCreate(path: string): string {
  let lastError: unknown;
  const waitSignal = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      return readRuntimeSecret(path);
    } catch (error) {
      lastError = error;
      Atomics.wait(waitSignal, 0, 0, 10);
    }
  }
  throw lastError;
}

function readRuntimeSecret(path: string): string {
  const secret = readBoundedRegularFile(path, {
    maxBytes: 128,
    description: "Sweep Dust runtime key file",
  }).toString("utf8").trim();
  if (!/^[A-Za-z0-9_-]{43}$/u.test(secret)) {
    throw new Error("Sweep Dust runtime key file is invalid");
  }
  return secret;
}

function deriveSecret(secret: string, purpose: string): string {
  return createHmac("sha256", secret).update(`sweep-dust:${purpose}`, "utf8").digest("base64url");
}

function isExistingFileError(error: unknown): boolean {
  return isNodeErrorWithCode(error, "EEXIST");
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
