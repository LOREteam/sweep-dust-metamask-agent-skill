import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import { readBoundedRegularFile, readBoundedUtf8File } from "../storage/boundedFile.js";
import { assertCompiledRuntimeFresh } from "./releaseBundle.js";
import {
  releaseArtifactExecutionMode,
  releaseArtifactRequiresExternalAgentWalletAuthority,
  type ReleaseManifest,
  type ReleaseManifestFile,
} from "./releaseManifest.js";
import {
  verifyReleaseBundle,
  type ReleaseBundleVerifyCheck,
  type ReleaseBundleVerifyReport,
} from "./releaseBundleVerifier.js";

export const SKILL_PACKAGE_FILES = [
  "skills/sweep-dust/SKILL.md",
  "skills/sweep-dust/config/token-registry-public.pem",
  "skills/sweep-dust/config/token-registry.json",
  "skills/sweep-dust/config/token-registry.json.sig.json",
  "skills/sweep-dust/permissions.json",
  "skills/sweep-dust/references/contract.md",
  "skills/sweep-dust/references/safety.md",
  "skills/sweep-dust/runtime/runtime-manifest.json",
  "skills/sweep-dust/runtime/sweep-dust-runtime.mjs",
  "skills/sweep-dust/scripts/sweep-dust.mjs",
  "skills/sweep-dust/workflows/sweep.md",
] as const;
const maxSkillPackageFileBytes = 64 * 1024 * 1024;
const maxSkillPackageMetadataBytes = 4 * 1024 * 1024;
const quoteOnlyDocumentationRequirements = [
  {
    path: "skills/sweep-dust/SKILL.md",
    markers: [
      "Current package capability: `quote-only`",
      "`agent_wallet_execution_authority` blocker",
      "An expired quote always requires a fresh Preview",
      "prior consent never carries over",
    ],
  },
  {
    path: "skills/sweep-dust/references/contract.md",
    markers: [
      "Current package capability: `quote-only`",
      "does not currently authorize or submit swaps",
      "execution-authority blocker before local Preview/consent consumption",
      "Prior consent never carries over",
    ],
  },
  {
    path: "skills/sweep-dust/workflows/sweep.md",
    markers: [
      "current packaged workflow is `quote-only`",
      "does not request consent, forward a password, wait for MFA, or submit a swap",
      "bounded `agent_wallet_execution_authority` blocker",
      "Prior approval or consent never carries over",
    ],
  },
] as const;
const staleActiveExecutionClaims = [
  "forwards the runtime password",
  "only passes its runtime unlock to reviewed swap execute",
  "user completes MetaMask Guard Mode/MFA",
  "The runtime waits for Guard Mode/MFA by default",
  "After explicit approval and successful `consent`, run",
] as const;

export interface SkillPackageInput {
  rootDir?: string;
  outputDir?: string;
  generatedAtUnixSeconds?: number;
}

export interface SkillPackageCliInput extends SkillPackageInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

export interface SkillPackageReport {
  ok: true;
  generatedAtUnixSeconds: number;
  packageName: "sweep-dust";
  packageVersion: string;
  packagePath: string;
  installPath: string;
  manifestPath: string;
  fileCount: number;
  files: string[];
}

export function buildSkillPackage(input: SkillPackageInput = {}): SkillPackageReport {
  const rootDir = input.rootDir ?? ".";
  const outputDir = input.outputDir ?? ".release";
  const generatedAtUnixSeconds = input.generatedAtUnixSeconds ?? Math.floor(Date.now() / 1000);
  assertNonNegativeSafeInteger(generatedAtUnixSeconds);
  const packageVersion = readPackageVersion(join(rootDir, "package.json"));
  assertCompiledRuntimeFresh(rootDir, "Skill package");
  assertExactSkillTree(rootDir);

  const manifest: ReleaseManifest = {
    generatedAtUnixSeconds,
    packageName: "sweep-dust",
    packageVersion,
    executionMode: releaseArtifactExecutionMode,
    requiresExternalAgentWalletAuthority: releaseArtifactRequiresExternalAgentWalletAuthority,
    files: SKILL_PACKAGE_FILES.map((path) => manifestFile(rootDir, path)),
  };
  const packagePath = uniquePackagePath(join(
    outputDir,
    `sweep-dust-skill-${safePathSegment(packageVersion)}-${generatedAtUnixSeconds}`,
  ));

  mkdirSync(packagePath, { recursive: true });
  for (const file of manifest.files) {
    const destination = join(packagePath, file.path);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(rootDir, file.path), destination);
  }
  const manifestPath = join(packagePath, "release-manifest.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const verification = verifySkillPackage({ packageDir: packagePath, reviewedRootDir: rootDir });
  if (!verification.ok) {
    const failed = verification.checks.filter((check) => check.status === "fail").map((check) => check.id);
    throw new Error(`generated Skill package failed verification: ${failed.join(", ")}`);
  }

  return {
    ok: true,
    generatedAtUnixSeconds,
    packageName: "sweep-dust",
    packageVersion,
    packagePath,
    installPath: join(packagePath, "skills", "sweep-dust"),
    manifestPath,
    fileCount: manifest.files.length,
    files: manifest.files.map((file) => file.path),
  };
}

export function skillPackageSourceMatchesAllowlist(rootDir = "."): boolean {
  try {
    assertExactSkillTree(rootDir);
    return true;
  } catch {
    return false;
  }
}

export function verifySkillPackage(input: {
  packageDir: string;
  reviewedRootDir?: string;
}): ReleaseBundleVerifyReport {
  const base = verifyReleaseBundle({
    bundleDir: input.packageDir,
    requireReleaseSbom: false,
    ...(input.reviewedRootDir ? { reviewedRootDir: input.reviewedRootDir } : {}),
  });
  const manifestPaths = readManifestPaths(join(input.packageDir, "release-manifest.json"));
  const expected = [...SKILL_PACKAGE_FILES];
  const exactFiles = manifestPaths.length === expected.length && expected.every((path, index) => path === manifestPaths[index]);
  const exactCheck: ReleaseBundleVerifyCheck = exactFiles
    ? {
      id: "skill-package-exact-files",
      status: "pass",
      message: "Skill package contains only the reviewed standalone Skill files.",
    }
    : {
      id: "skill-package-exact-files",
      status: "fail",
      message: "Skill package manifest differs from the reviewed standalone Skill file allowlist.",
    };
  const quoteOnlyDocumentationCheck = verifyQuoteOnlyDocumentationContract(input.packageDir);
  const checks = [...base.checks, exactCheck, quoteOnlyDocumentationCheck];
  return { ...base, ok: checks.every((check) => check.status === "pass"), checks };
}

export function runSkillPackageCli(input: SkillPackageCliInput = {}): string {
  const argv = input.argv ?? process.argv.slice(2);
  const env = input.env ?? process.env;
  const rootDir = readArg(argv, "--root") ?? input.rootDir ?? ".";
  const outputDir = readArg(argv, "--out") ?? input.outputDir ?? ".release";
  const rawTimestamp = readArg(argv, "--generated-at-unix-seconds") ?? env["SOURCE_DATE_EPOCH"];
  const generatedAtUnixSeconds = input.generatedAtUnixSeconds ?? parseTimestamp(rawTimestamp);
  const packageInput: SkillPackageInput = { rootDir, outputDir };
  if (generatedAtUnixSeconds !== undefined) {
    packageInput.generatedAtUnixSeconds = generatedAtUnixSeconds;
  }
  return `${JSON.stringify(buildSkillPackage(packageInput), null, 2)}\n`;
}

export function runSkillPackageVerifyCli(input: { argv?: string[] } = {}): string {
  const argv = input.argv ?? process.argv.slice(2);
  const packageDir = readArg(argv, "--package") ?? readArg(argv, "--bundle") ?? argv[0];
  if (!packageDir) {
    throw new Error("Skill package verification requires --package <path>");
  }
  const reviewedRootDir = readArg(argv, "--root");
  return `${JSON.stringify(verifySkillPackage({
    packageDir,
    ...(reviewedRootDir ? { reviewedRootDir } : {}),
  }), null, 2)}\n`;
}

function assertExactSkillTree(rootDir: string): void {
  const skillRoot = join(rootDir, "skills", "sweep-dust");
  if (!existsSync(skillRoot) || !lstatSync(skillRoot).isDirectory()) {
    throw new Error("standalone Skill directory is missing; run npm run build first");
  }
  const actual: string[] = [];
  collectRegularFiles(rootDir, skillRoot, actual);
  actual.sort();
  const expected = [...SKILL_PACKAGE_FILES];
  if (actual.length !== expected.length || !expected.every((path, index) => path === actual[index])) {
    throw new Error("standalone Skill tree differs from the reviewed package allowlist");
  }
}

function collectRegularFiles(rootDir: string, directory: string, output: string[]): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error("standalone Skill tree must not contain symbolic links");
    }
    if (entry.isDirectory()) {
      collectRegularFiles(rootDir, path, output);
    } else if (entry.isFile()) {
      output.push(normalizeRelative(rootDir, path));
    } else {
      throw new Error("standalone Skill tree must contain regular files only");
    }
  }
}

function manifestFile(rootDir: string, path: string): ReleaseManifestFile {
  const absolutePath = join(rootDir, path);
  const stat = lstatSync(absolutePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Skill package source is not a regular file: ${path}`);
  }
  const bytes = readBoundedRegularFile(absolutePath, {
    maxBytes: maxSkillPackageFileBytes,
    description: "Skill package source file",
  });
  return {
    path,
    byteLength: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function readManifestPaths(path: string): string[] {
  try {
    const parsed = JSON.parse(readBoundedUtf8File(path, {
      maxBytes: maxSkillPackageMetadataBytes,
      description: "Skill runtime manifest",
    })) as unknown;
    if (!isRecord(parsed) || !Array.isArray(parsed["files"])) {
      return [];
    }
    return parsed["files"].map((file) => isRecord(file) && typeof file["path"] === "string" ? file["path"] : "");
  } catch {
    return [];
  }
}

function verifyQuoteOnlyDocumentationContract(packageDir: string): ReleaseBundleVerifyCheck {
  const manifestPath = join(packageDir, "release-manifest.json");
  if (readManifestExecutionMode(manifestPath) !== "quote-only") {
    return {
      id: "skill-package-quote-only-doc-contract",
      status: "fail",
      message: "Standalone Skill package manifest must declare the reviewed quote-only capability.",
    };
  }

  try {
    const missing: string[] = [];
    const stale: string[] = [];
    for (const requirement of quoteOnlyDocumentationRequirements) {
      const content = readBoundedUtf8File(join(packageDir, requirement.path), {
        maxBytes: maxSkillPackageMetadataBytes,
        description: "Skill package documentation",
      });
      for (const marker of requirement.markers) {
        if (!content.includes(marker)) {
          missing.push(`${requirement.path}:${marker}`);
        }
      }
      for (const claim of staleActiveExecutionClaims) {
        if (content.includes(claim)) {
          stale.push(`${requirement.path}:${claim}`);
        }
      }
    }
    if (missing.length > 0 || stale.length > 0) {
      return {
        id: "skill-package-quote-only-doc-contract",
        status: "fail",
        message: "Quote-only Skill documentation is missing required stop-boundary language or advertises active execution.",
      };
    }
  } catch {
    return {
      id: "skill-package-quote-only-doc-contract",
      status: "fail",
      message: "Quote-only Skill documentation could not be read safely.",
    };
  }

  return {
    id: "skill-package-quote-only-doc-contract",
    status: "pass",
    message: "Skill documentation truthfully limits the current package to Preview and refinement.",
  };
}

function readManifestExecutionMode(path: string): string | undefined {
  try {
    const parsed = JSON.parse(readBoundedUtf8File(path, {
      maxBytes: maxSkillPackageMetadataBytes,
      description: "Skill runtime manifest",
    })) as unknown;
    return isRecord(parsed) && typeof parsed["executionMode"] === "string"
      ? parsed["executionMode"]
      : undefined;
  } catch {
    return undefined;
  }
}

function readPackageVersion(path: string): string {
  try {
    const parsed = JSON.parse(readBoundedUtf8File(path, {
      maxBytes: maxSkillPackageMetadataBytes,
      description: "Skill package metadata",
    })) as unknown;
    if (isRecord(parsed) && typeof parsed["version"] === "string" && parsed["version"].length > 0) {
      return parsed["version"];
    }
  } catch {
    // Report one stable packaging error below.
  }
  throw new Error("package.json must contain a package version before Skill packaging");
}

function readArg(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  if (!value) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

function parseTimestamp(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^(0|[1-9][0-9]*)$/.test(raw)) {
    throw new Error("Skill package timestamp must be a non-negative integer in Unix seconds");
  }
  const parsed = Number(raw);
  assertNonNegativeSafeInteger(parsed);
  return parsed;
}

function assertNonNegativeSafeInteger(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Skill package timestamp must be a non-negative safe integer in Unix seconds");
  }
}

function safePathSegment(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return safe || "unknown";
}

function uniquePackagePath(basePath: string): string {
  if (!existsSync(basePath)) {
    return basePath;
  }
  for (let suffix = 2; suffix < 1_000; suffix += 1) {
    const candidate = `${basePath}-${suffix}`;
    if (!existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Could not create a unique Skill package path for ${basePath}`);
}

function normalizeRelative(rootDir: string, path: string): string {
  return relative(rootDir, path).split(sep).join("/");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
