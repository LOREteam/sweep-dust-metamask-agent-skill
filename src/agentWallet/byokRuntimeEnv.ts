import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { SweepDustError } from "../domain/errors.js";

export const existingWalletExecutionMode = "existing-wallet-local-bounded";

export function agentWalletRuntimeEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: {
    forceByokProfile?: boolean;
    cwd?: string;
    platform?: NodeJS.Platform;
    realpath?: (path: string) => string;
  } = {},
): NodeJS.ProcessEnv {
  const explicitByokHome = env["SWEEP_DUST_BYOK_MM_HOME"]?.trim();
  if (
    env["SWEEP_DUST_RUNTIME_KIND"]?.trim() === "skill-bundled"
    && !explicitByokHome
    && options.forceByokProfile !== true
  ) {
    return env;
  }

  const useByokProfile = options.forceByokProfile === true ||
    env["SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE"]?.trim() === existingWalletExecutionMode;
  if (!useByokProfile) {
    return env;
  }

  const cwd = options.cwd ?? process.cwd();
  const platform = options.platform ?? process.platform;
  const byokHome = resolve(cwd, explicitByokHome || ".mm-home-byok");
  const existingHome = env.MM_HOME?.trim();
  const resolvedExistingHome = existingHome ? resolve(cwd, existingHome) : undefined;
  const canonicalize = options.realpath ?? realpathSync.native;
  if (resolvedExistingHome && overlappingProfilePaths(resolvedExistingHome, byokHome, platform)) {
    throwProfileNotIsolated();
  }

  const defaultExistingProfiles = resolvedExistingHome
    ? []
    : defaultMetaMaskProfilePaths(env, cwd, platform);
  for (const defaultProfile of defaultExistingProfiles) {
    if (overlappingProfilePaths(defaultProfile, byokHome, platform)) {
      throwProfileNotIsolated();
    }
  }

  const canonicalByokHome = canonicalProfilePath(byokHome, canonicalize);
  if (resolvedExistingHome && overlappingProfilePaths(
    canonicalProfilePath(resolvedExistingHome, canonicalize),
    canonicalByokHome,
    platform,
  )) {
    throwProfileNotIsolated();
  }

  for (const defaultProfile of defaultExistingProfiles) {
    let canonicalDefaultProfile: string | undefined;
    try {
      canonicalDefaultProfile = canonicalProfilePath(defaultProfile, canonicalize);
    } catch (error) {
      if (isSandboxAccessError(error)) {
        continue;
      }
      throw error;
    }
    if (overlappingProfilePaths(canonicalDefaultProfile, canonicalByokHome, platform)) {
      throwProfileNotIsolated();
    }
  }

  return {
    ...env,
    MM_HOME: canonicalByokHome,
  };
}

function defaultMetaMaskProfilePaths(
  env: NodeJS.ProcessEnv,
  cwd: string,
  platform: NodeJS.Platform,
): string[] {
  const candidates = [env.HOME?.trim(), env.USERPROFILE?.trim(), homedir()]
    .filter((value): value is string => Boolean(value && value.length > 0))
    .map((base) => join(resolve(cwd, base), ".metamask"));
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const candidate of candidates) {
    const key = platform === "win32" ? candidate.toLowerCase() : candidate;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(candidate);
    }
  }
  return unique;
}

function isSandboxAccessError(error: unknown): boolean {
  return error instanceof SweepDustError
    && error.code === "AGENT_WALLET_NOT_READY"
    && (error.details as { blocker?: unknown } | undefined)?.blocker === "byok_profile_isolation_unverified";
}

function throwProfileNotIsolated(): never {
  throw new SweepDustError(
    "Dedicated BYOK profile must differ from the existing Agent Wallet profile",
    "AGENT_WALLET_NOT_READY",
    { blocker: "byok_profile_not_isolated" },
  );
}

function throwProfileIsolationUnverified(): never {
  throw new SweepDustError(
    "Dedicated BYOK profile isolation could not be verified",
    "AGENT_WALLET_NOT_READY",
    { blocker: "byok_profile_isolation_unverified" },
  );
}

function canonicalProfilePath(path: string, canonicalize: (path: string) => string): string {
  let candidate = path;
  const missingSegments: string[] = [];

  while (true) {
    try {
      return resolve(canonicalize(candidate), ...missingSegments);
    } catch (error) {
      if (!isMissingPathError(error)) {
        throwProfileIsolationUnverified();
      }

      const parent = dirname(candidate);
      if (parent === candidate) {
        throwProfileIsolationUnverified();
      }
      missingSegments.unshift(basename(candidate));
      candidate = parent;
    }
  }
}

function isMissingPathError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function overlappingProfilePaths(left: string, right: string, platform: NodeJS.Platform): boolean {
  const comparableLeft = platform === "win32" ? left.toLowerCase() : left;
  const comparableRight = platform === "win32" ? right.toLowerCase() : right;
  if (comparableLeft === comparableRight) {
    return true;
  }
  const leftToRight = relative(comparableLeft, comparableRight);
  const rightToLeft = relative(comparableRight, comparableLeft);
  return isNestedProfilePath(leftToRight) || isNestedProfilePath(rightToLeft);
}

function isNestedProfilePath(relativePath: string): boolean {
  return relativePath.length > 0 &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`) &&
    !isAbsolute(relativePath);
}
