import { lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const runRootPrefix = "sweep-test-run-";
const tempEnvironmentKeys = ["TEMP", "TMP", "TMPDIR"] as const;
type TestTempRootIdentity = NonNullable<ReturnType<typeof lstatSync>>;

interface OwnedTestTempRoot {
  root: string;
  cleanup: () => Promise<void>;
}

export default function setup(): () => Promise<void> {
  return createOwnedTestTempRoot(resolve(tmpdir()), process.env).cleanup;
}

export function createOwnedTestTempRoot(
  baseTempRoot: string,
  env: NodeJS.ProcessEnv,
): OwnedTestTempRoot {
  const canonicalBase = resolve(baseTempRoot);
  const root = mkdtempSync(join(canonicalBase, runRootPrefix));
  const identity = lstatSync(root, { bigint: true });
  if (!identity.isDirectory() || identity.isSymbolicLink()) {
    throw new Error("Vitest temporary root is not a private directory");
  }

  const previousEnvironment = new Map<string, string | undefined>();
  for (const key of tempEnvironmentKeys) {
    previousEnvironment.set(key, env[key]);
    env[key] = root;
  }
  env.SWEEP_DUST_TEST_TEMP_ROOT = root;

  let cleaned = false;
  return {
    root,
    cleanup: async () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      for (const key of tempEnvironmentKeys) {
        const previous = previousEnvironment.get(key);
        if (previous === undefined) {
          delete env[key];
        } else {
          env[key] = previous;
        }
      }
      delete env.SWEEP_DUST_TEST_TEMP_ROOT;

      if (dirname(root) !== canonicalBase || !basename(root).startsWith(runRootPrefix)) {
        throw new Error("Vitest temporary root escaped its owned parent");
      }

      await removeOwnedTestTempRoot(root, identity);
    },
  };
}

async function removeOwnedTestTempRoot(
  root: string,
  identity: TestTempRootIdentity,
): Promise<void> {
  const retryableCodes = new Set(["EBUSY", "ENOTEMPTY", "EPERM"]);
  for (let attempt = 0; attempt <= 20; attempt += 1) {
    let current: TestTempRootIdentity;
    try {
      current = lstatSync(root, { bigint: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw error;
    }
    if (
      !current.isDirectory()
      || current.isSymbolicLink()
      || current.dev !== identity.dev
      || current.ino !== identity.ino
    ) {
      throw new Error("Vitest temporary root identity changed before cleanup");
    }
    try {
      rmSync(root, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !retryableCodes.has(code) || attempt === 20) {
        throw error;
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
    }
  }
}
