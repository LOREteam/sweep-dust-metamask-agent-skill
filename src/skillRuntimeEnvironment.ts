import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

export function configureSkillRuntimeEnvironment(
  input: SkillRuntimeEnvironmentInput,
): SkillRuntimeEnvironment {
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  const homeDirectory = input.homeDirectory ?? homedir();
  const runtimeDirectory = dirname(fileURLToPath(input.runtimeUrl));
  const runtimePath = fileURLToPath(input.runtimeUrl);
  const skillRoot = resolve(runtimeDirectory, "..");
  const configuredStateRoot = env["SWEEP_DUST_HOME"]?.trim() || defaultSkillStateRoot({
    env,
    platform,
    homeDirectory,
  });
  const tokenRegistryPath = join(skillRoot, "config", "token-registry.json");
  const tokenRegistrySignaturePath = `${tokenRegistryPath}.sig.json`;
  const tokenRegistryPublicKeyPath = join(skillRoot, "config", "token-registry-public.pem");

  const stateRoot = assertOwnedDedicatedStateRoot(configuredStateRoot, {
    homeDirectory,
    platform,
  });
  const stateRootStats = lstatSync(stateRoot);
  if (!stateRootStats.isDirectory() || stateRootStats.isSymbolicLink()) {
    throw new Error("Sweep Dust state root must be a regular directory");
  }
  hardenPrivateLocalPath(stateRoot, "directory");

  const localStateSecret = env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]?.trim() ||
    loadOrCreateRuntimeSecret(join(stateRoot, "runtime.key"));

  env["SWEEP_DUST_TOKEN_REGISTRY_PATH"] = tokenRegistryPath;
  env["SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH"] = tokenRegistrySignaturePath;
  env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"] = tokenRegistryPublicKeyPath;
  setDefault(env, "SWEEP_DUST_STATE_PATH", join(stateRoot, "state.json"));
  setDefault(env, "SWEEP_DUST_AUDIT_LOG_PATH", join(stateRoot, "audit.jsonl"));
  setDefault(env, "SWEEP_DUST_JOB_LOG_PATH", join(stateRoot, "jobs.jsonl"));
  setDefault(env, "SWEEP_DUST_SQLITE_PATH", join(stateRoot, "state.sqlite"));
  setDefault(env, "SWEEP_DUST_PREVIEW_SESSION_DIR", join(stateRoot, "previews"));
  setDefault(env, "DOTENV_CONFIG_PATH", join(stateRoot, "runtime.env"));
  setDefault(env, "SWEEP_DUST_RUNTIME_KIND", "skill-bundled");
  env["SWEEP_DUST_RUNTIME_BINDING_SHA256"] = runtimeBindingHash(runtimePath);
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

function loadOrCreateRuntimeSecret(path: string): string {
  try {
    hardenPrivateLocalPath(path, "file");
    return readRuntimeSecret(path);
  } catch (error) {
    if (isFreshIncompleteRuntimeSecret(path)) {
      return readRuntimeSecretAfterConcurrentCreate(path);
    }
    if (!isMissingFileError(error)) {
      throw error;
    }
  }

  const secret = randomBytes(32).toString("base64url");
  const temporaryPath = `${path}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  let descriptor: number | undefined;
  let linked = false;
  try {
    descriptor = openSync(temporaryPath, "wx", 0o600);
    writeFileSync(descriptor, `${secret}\n`, "utf8");
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    hardenPrivateLocalPath(temporaryPath, "file");
    try {
      linkSync(temporaryPath, path);
      linked = true;
      // The hard link publishes without replacing an existing key. Drop the
      // staging name before the bounded reader verifies the published file so
      // the runtime key is never accepted while it still has multiple links.
      rmSync(temporaryPath, { force: true });
    } catch (error) {
      if (!isExistingFileError(error)) {
        throw error;
      }
    }
    hardenPrivateLocalPath(path, "file");
    if (!linked && isFreshIncompleteRuntimeSecret(path)) {
      return readRuntimeSecretAfterConcurrentCreate(path);
    }
    return readRuntimeSecret(path);
  } catch (error) {
    if (linked) {
      rmSync(path, { force: true });
    }
    throw error;
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor);
    }
    rmSync(temporaryPath, { force: true });
  }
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

function isMissingFileError(error: unknown): boolean {
  return isNodeErrorWithCode(error, "ENOENT");
}

function isExistingFileError(error: unknown): boolean {
  return isNodeErrorWithCode(error, "EEXIST");
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
