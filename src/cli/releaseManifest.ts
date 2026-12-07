import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";

import { readBoundedRegularFile, readBoundedUtf8File } from "../storage/boundedFile.js";

export interface ReleaseManifestFile {
  path: string;
  byteLength: number;
  sha256: string;
}

export const releaseArtifactExecutionMode = "guard-mode-consent-bound" as const;
export const releaseArtifactRequiresExternalAgentWalletAuthority = true as const;

export interface ReleaseManifest {
  generatedAtUnixSeconds: number;
  packageName: string;
  packageVersion: string;
  executionMode: typeof releaseArtifactExecutionMode;
  requiresExternalAgentWalletAuthority: typeof releaseArtifactRequiresExternalAgentWalletAuthority;
  files: ReleaseManifestFile[];
}

export interface ReleaseManifestInput {
  rootDir?: string;
  generatedAtUnixSeconds?: number;
}

export interface ReleaseManifestCliInput {
  argv?: string[];
  generatedAtUnixSeconds?: number;
}

const ROOT_RELEASE_FILES = ["package.json", "package-lock.json", "tsconfig.json", "README.md", ".env.example"];
const ROOT_RELEASE_DIRS = ["dist/src", "src", "scripts", "skills", "docs", "config"];
const EXCLUDED_DIRS = new Set([
  ".git",
  ".mm-home",
  ".npm-cache",
  ".playwright-mcp",
  ".release",
  ".sweep-dust",
  "node_modules",
  "superpowers",
]);
const maxReleaseSourceFileBytes = 64 * 1024 * 1024;
const maxReleaseSourceFileCount = 4_096;
const maxReleaseSourceDepth = 32;
const maxReleaseMetadataBytes = 4 * 1024 * 1024;

export function buildReleaseManifest(input: ReleaseManifestInput = {}): ReleaseManifest {
  const rootDir = input.rootDir ?? ".";
  assertReleaseRoot(rootDir);
  const sourceRoot = realpathSync(rootDir);
  const packageJsonPath = join(sourceRoot, "package.json");
  if (existsSync(packageJsonPath)) {
    assertContainedReleasePath(sourceRoot, packageJsonPath, "file");
  }
  const packageJson = readPackageMetadata(packageJsonPath);
  const files = collectReleasePaths(sourceRoot).map((path) => fileEntry(sourceRoot, path));

  return {
    generatedAtUnixSeconds: input.generatedAtUnixSeconds ?? Math.floor(Date.now() / 1000),
    packageName: packageJson.name,
    packageVersion: packageJson.version,
    executionMode: releaseArtifactExecutionMode,
    requiresExternalAgentWalletAuthority: releaseArtifactRequiresExternalAgentWalletAuthority,
    files,
  };
}

function assertReleaseRoot(rootDir: string): void {
  if (!existsSync(rootDir)) {
    throw new Error("Release source root does not exist");
  }
  const rootStat = lstatSync(rootDir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || rootStat.nlink < 1) {
    throw new Error("Release source root must be a regular directory, not a symbolic link");
  }
}

export function runReleaseManifestCli(input: ReleaseManifestCliInput = {}): string {
  const argv = input.argv ?? process.argv.slice(2);
  const rootDir = readRootArg(argv);
  const manifestInput: ReleaseManifestInput = { rootDir };
  if (input.generatedAtUnixSeconds !== undefined) {
    manifestInput.generatedAtUnixSeconds = input.generatedAtUnixSeconds;
  }
  return `${JSON.stringify(
    buildReleaseManifest(manifestInput),
    null,
    2,
  )}\n`;
}

function readRootArg(argv: string[]): string {
  const rootIndex = argv.indexOf("--root");
  if (rootIndex === -1) {
    return ".";
  }

  const root = argv[rootIndex + 1];
  if (!root) {
    throw new Error("--root requires a value");
  }
  return root;
}

function collectReleasePaths(rootDir: string): string[] {
  const paths: string[] = [];

  for (const filename of ROOT_RELEASE_FILES) {
    const path = join(rootDir, filename);
    if (existsSync(path) && !isSecretPath(filename)) {
      assertContainedReleasePath(rootDir, path, "file");
      paths.push(path);
    }
  }

  for (const dirname of ROOT_RELEASE_DIRS) {
    const path = join(rootDir, dirname);
    if (existsSync(path)) {
      assertContainedReleasePath(rootDir, path, "directory");
      collectFiles(rootDir, path, paths, 0);
    }
  }

  return paths.sort((a, b) => {
    const left = normalizeRelative(rootDir, a);
    const right = normalizeRelative(rootDir, b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function collectFiles(rootDir: string, dir: string, output: string[], depth: number): void {
  if (depth > maxReleaseSourceDepth) {
    throw new Error("Release source directory depth exceeds the bounded limit");
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const stats = lstatSync(path);
    if (stats.isSymbolicLink()) {
      throw new Error("Release source tree must not contain symbolic links");
    }
    if (entry.isDirectory()) {
      if (!stats.isDirectory()) {
        throw new Error("Release source tree must contain only regular files and directories");
      }
      if (!EXCLUDED_DIRS.has(entry.name) && !isSecretPath(path)) {
        assertContainedReleasePath(rootDir, path, "directory");
        collectFiles(rootDir, path, output, depth + 1);
      }
      continue;
    }

    if (entry.isFile()) {
      if (!stats.isFile() || stats.nlink !== 1) {
        throw new Error("Release source files must be regular, non-hardlinked files");
      }
      if (isSecretPath(path)) {
        continue;
      }
      assertContainedReleasePath(rootDir, path, "file");
      if (output.length >= maxReleaseSourceFileCount) {
        throw new Error("Release source file count exceeds the bounded limit");
      }
      output.push(path);
      continue;
    }
    throw new Error("Release source tree must contain only regular files and directories");
  }
}

function fileEntry(rootDir: string, path: string): ReleaseManifestFile {
  assertContainedReleasePath(rootDir, path, "file");
  const bytes = readBoundedRegularFile(path, {
    maxBytes: maxReleaseSourceFileBytes,
    description: "Release source file",
  });
  return {
    path: normalizeRelative(rootDir, path),
    byteLength: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function assertContainedReleasePath(
  rootDir: string,
  path: string,
  expectedKind: "directory" | "file",
): void {
  const stats = lstatSync(path);
  const kindMatches = expectedKind === "directory" ? stats.isDirectory() : stats.isFile();
  if (!kindMatches || stats.isSymbolicLink() || (expectedKind === "file" && stats.nlink !== 1)) {
    throw new Error("Release source tree must contain only regular files and directories");
  }
  const realPath = realpathSync(path);
  const relativePath = relative(rootDir, realPath);
  if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error("Release source path resolves outside the reviewed root");
  }
}

function readPackageMetadata(packageJsonPath: string): { name: string; version: string } {
  try {
    const parsed = JSON.parse(readBoundedUtf8File(packageJsonPath, {
      maxBytes: maxReleaseMetadataBytes,
      description: "Release package metadata",
    })) as unknown;
    if (isRecord(parsed)) {
      return {
        name: typeof parsed["name"] === "string" ? parsed["name"] : "unknown",
        version: typeof parsed["version"] === "string" ? parsed["version"] : "unknown",
      };
    }
  } catch {
    return { name: "unknown", version: "unknown" };
  }
  return { name: "unknown", version: "unknown" };
}

function isSecretPath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").toLowerCase();
  const name = basename(normalized);
  const isPrivateEnvFile = (name === ".env" || name.startsWith(".env.")) && normalized !== ".env.example";
  return (
    isPrivateEnvFile ||
    name.startsWith("~$") ||
    name === "state.json.bak" ||
    name === "state.json.lock" ||
    normalized.endsWith("docs/agent-progress.md") ||
    (isDocsPath(normalized) && name.startsWith("goal-") && name.endsWith(".md")) ||
    (isDocsPath(normalized) && name === "security-audit-task-list.md") ||
    name.endsWith(".corrupt") ||
    (isDocsPath(normalized) && isDemoArtifactPath(normalized)) ||
    normalized.includes(".corrupt-") ||
    isPrivateKeyPath(normalized) ||
    normalized.includes("mnemonic") ||
    normalized.includes("seed") ||
    normalized.includes("secret")
  );
}

function isPrivateKeyPath(normalizedPath: string): boolean {
  const name = basename(normalizedPath);
  return /(?:^|[-_.])(?:private|secret)(?:[-_.]|$)/i.test(name) &&
    /\.(?:key|pem|p8|p12)$/i.test(name);
}

function isDemoArtifactPath(normalizedPath: string): boolean {
  return normalizedPath.endsWith(".png") ||
    normalizedPath.endsWith(".jpg") ||
    normalizedPath.endsWith(".jpeg") ||
    normalizedPath.endsWith(".webp") ||
    normalizedPath.endsWith(".gif") ||
    normalizedPath.endsWith(".mp4") ||
    normalizedPath.endsWith(".mov") ||
    normalizedPath.endsWith(".webm") ||
    normalizedPath.endsWith(".log");
}

function isDocsPath(normalizedPath: string): boolean {
  return normalizedPath.startsWith("docs/") || normalizedPath.includes("/docs/");
}

function normalizeRelative(rootDir: string, path: string): string {
  return relative(rootDir, path).split(sep).join("/");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
