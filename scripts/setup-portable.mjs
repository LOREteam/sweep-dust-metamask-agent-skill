import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  unlinkSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const previewIntentSecretKey = "SWEEP_DUST_PREVIEW_INTENT_SECRET";

export function runPortableSetup({ rootDir, platform = process.platform } = {}) {
  if (platform === "win32") {
    throw new Error("setup:portable is for macOS/Linux; run npm run setup:windows on Windows");
  }

  const resolvedRoot = resolve(rootDir ?? defaultRootDir());
  const envExamplePath = join(resolvedRoot, ".env.example");
  const envPath = join(resolvedRoot, ".env");
  assertRegularFile(envExamplePath, ".env.example");

  let createdEnv = false;
  if (!existsSync(envPath)) {
    const envText = withPreviewIntentSecret(readFileSync(envExamplePath, "utf8"));
    createdEnv = writePrivateFileWithoutReplacing(envPath, envText);
  }
  if (!createdEnv) {
    assertRegularFile(envPath, ".env");
    chmodSync(envPath, 0o600);
  }

  for (const directoryName of [".sweep-dust", ".mm-home"]) {
    ensurePrivateDirectory(join(resolvedRoot, directoryName));
  }

  return {
    createdEnv,
    protectedStateDirectories: 2,
    platform,
  };
}

function defaultRootDir() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

function withPreviewIntentSecret(envText) {
  const pattern = new RegExp(`^${previewIntentSecretKey}=.*$`, "m");
  if (!pattern.test(envText)) {
    throw new Error(`.env.example must define ${previewIntentSecretKey}`);
  }
  return envText.replace(pattern, `${previewIntentSecretKey}=${randomBytes(32).toString("hex")}`);
}

function assertRegularFile(path, label) {
  if (!existsSync(path)) {
    throw new Error(`${label} is missing`);
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`${label} must be a regular file`);
  }
}

function writePrivateFileWithoutReplacing(path, contents) {
  const temporaryPath = `${path}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    writeFileSync(temporaryPath, contents, { encoding: "utf8", mode: 0o600, flag: "wx" });
    chmodSync(temporaryPath, 0o600);
    try {
      linkSync(temporaryPath, path);
    } catch (error) {
      if (error && typeof error === "object" && error.code === "EEXIST") {
        return false;
      }
      throw error;
    }
    chmodSync(path, 0o600);
    return true;
  } catch (error) {
    throw error;
  } finally {
    if (existsSync(temporaryPath)) {
      unlinkSync(temporaryPath);
    }
  }
}

function ensurePrivateDirectory(path) {
  if (!existsSync(path)) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
  }
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("Local state path must be a regular directory");
  }
  chmodSync(path, 0o700);
}

function main() {
  const rootIndex = process.argv.indexOf("--root");
  const rootDir = rootIndex === -1 ? undefined : process.argv[rootIndex + 1];
  if (rootIndex !== -1 && !rootDir) {
    throw new Error("--root requires a value");
  }
  const report = runPortableSetup({ rootDir });
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}
