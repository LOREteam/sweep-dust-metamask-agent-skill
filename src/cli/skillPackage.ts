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
const guardModeDocumentationRequirements = [
  {
    path: "skills/sweep-dust/SKILL.md",
    markers: [
      "Guard Mode (`server-wallet` + `guard`)",
      "Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)",
      "An expired quote always requires a fresh Preview",
      "prior consent never carries over",
    ],
  },
  {
    path: "skills/sweep-dust/references/contract.md",
    markers: [
      "Guard Mode (`server-wallet` + `guard`)",
      "Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)",
      "fresh exact consent",
      "Prior consent never carries over",
    ],
  },
  {
    path: "skills/sweep-dust/workflows/sweep.md",
    markers: [
      "Guard Mode (`server-wallet` + `guard`)",
      "Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)",
      "fresh exact consent",
      "Prior approval or consent never carries over",
    ],
  },
] as const;
const forbiddenUnsafeExecutionClaims: readonly RegExp[] = [
  /Current package capability:\s*`quote-only`/i,
  /current packaged workflow is\s*`quote-only`/i,
  /does not currently authorize or submit swaps/i,
  /does not request consent,\s*forward a password,\s*wait for MFA,\s*or submit a swap/i,
  /The runtime waits for Guard Mode\/MFA by default/i,
  /paste\s+(?:your\s+|the\s+|raw\s+)?(?:password|mnemonic|private key|seed phrase)\s+(?:into|in)\s+chat/i,
  /store\s+`?MM_PASSWORD`?\s+(?:in|on|to)\s+`?(?:runtime\.env|\.env|disk)`?/i,
  /allows?\s+(?:unencrypted\s+BYOK|beast(?:\s+mode)?)\s+(?:execution|swaps?)/i,
  /auto-?executes?\s+Stage-2/i,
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
  const guardModeDocumentationCheck = verifyGuardModeDocumentationContract(input.packageDir);
  const checks = [...base.checks, exactCheck, guardModeDocumentationCheck];
  return { ...base, ok: checks.every((check) => check.status === "pass"), checks };
}

export function runSkillPackageCli(input: SkillPackageCliInput = {}): string {
  const argv = input.argv ?? process.argv.slice(2);
  const env = input.env ?? process.env;
  const parsedArgs = parseFlagPairs(argv, ["--root", "--out", "--generated-at-unix-seconds"], "Skill package build");
  const rootDir = parsedArgs.get("--root") ?? input.rootDir ?? ".";
  const outputDir = parsedArgs.get("--out") ?? input.outputDir ?? ".release";
  const rawTimestamp = parsedArgs.get("--generated-at-unix-seconds") ?? env["SOURCE_DATE_EPOCH"];
  const generatedAtUnixSeconds = input.generatedAtUnixSeconds ?? parseTimestamp(rawTimestamp);
  const packageInput: SkillPackageInput = { rootDir, outputDir };
  if (generatedAtUnixSeconds !== undefined) {
    packageInput.generatedAtUnixSeconds = generatedAtUnixSeconds;
  }
  return `${JSON.stringify(buildSkillPackage(packageInput), null, 2)}\n`;
}

export function runSkillPackageVerifyCli(input: { argv?: string[] } = {}): string {
  const argv = input.argv ?? process.argv.slice(2);
  const parsedArgs = parseFlagPairs(argv, ["--package", "--bundle", "--root"], "Skill package verification");
  const packageFlag = parsedArgs.get("--package");
  const bundleFlag = parsedArgs.get("--bundle");
  if (packageFlag && bundleFlag) {
    throw new Error("Skill package verification accepts --package or --bundle, not both");
  }
  const packageDir = packageFlag ?? bundleFlag;
  if (!packageDir) {
    throw new Error("Skill package verification requires --package <path>");
  }
  const reviewedRootDir = parsedArgs.get("--root");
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

function verifyGuardModeDocumentationContract(packageDir: string): ReleaseBundleVerifyCheck {
  const manifestPath = join(packageDir, "release-manifest.json");
  if (readManifestExecutionMode(manifestPath) !== releaseArtifactExecutionMode) {
    return {
      id: "skill-package-guard-mode-doc-contract",
      status: "fail",
      message: "Standalone Skill package manifest must declare guard-mode-consent-bound execution.",
    };
  }

  try {
    const missing: string[] = [];
    const unsafe: string[] = [];
    for (const requirement of guardModeDocumentationRequirements) {
      const content = readBoundedUtf8File(join(packageDir, requirement.path), {
        maxBytes: maxSkillPackageMetadataBytes,
        description: "Skill package documentation",
      });
      for (const marker of requirement.markers) {
        if (!content.includes(marker)) {
          missing.push(`${requirement.path}:${marker}`);
        }
      }
      for (const pattern of forbiddenUnsafeExecutionClaims) {
        if (pattern.test(content)) {
          unsafe.push(`${requirement.path}:${pattern.source}`);
        }
      }
    }
    if (missing.length > 0 || unsafe.length > 0) {
      return {
        id: "skill-package-guard-mode-doc-contract",
        status: "fail",
        message: "Guard Mode Skill documentation is missing required safety markers or contains unsafe execution claims.",
      };
    }
  } catch {
    return {
      id: "skill-package-guard-mode-doc-contract",
      status: "fail",
      message: "Guard Mode Skill documentation could not be read safely.",
    };
  }

  return {
    id: "skill-package-guard-mode-doc-contract",
    status: "pass",
    message: "Skill documentation enforces Guard Mode and Encrypted Local BYOK consent-bound execution.",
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

function parseFlagPairs(
  argv: string[],
  allowedFlags: readonly string[],
  label: string,
): Map<string, string> {
  const allowed = new Set(allowedFlags);
  const values = new Map<string, string>();
  if (argv.length % 2 !== 0) {
    throw new Error(`${label} requires --flag <value> arguments`);
  }
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag || !allowed.has(flag) || !value || value.startsWith("--") || values.has(flag)) {
      throw new Error(`${label} accepts only unique ${allowedFlags.join(", ")} arguments`);
    }
    values.set(flag, value);
  }
  return values;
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
