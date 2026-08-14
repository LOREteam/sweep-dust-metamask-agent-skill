import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { readBoundedRegularFile } from "../storage/boundedFile.js";
import { buildReleaseManifest, type ReleaseManifest } from "./releaseManifest.js";
import { buildReleaseSbomText, releaseSbomFileName } from "./releaseSbom.js";

export interface ReleaseBundle {
  ok: true;
  generatedAtUnixSeconds: number;
  packageName: string;
  packageVersion: string;
  packagePath: string;
  manifestPath: string;
  fileCount: number;
  files: string[];
}

export interface ReleaseBundleInput {
  rootDir?: string;
  outputDir?: string;
  generatedAtUnixSeconds?: number;
}

export interface ReleaseBundleCliInput extends ReleaseBundleInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

export function buildReleaseBundle(input: ReleaseBundleInput = {}): ReleaseBundle {
  const rootDir = input.rootDir ?? ".";
  const outputDir = input.outputDir ?? ".release";
  assertCompiledRuntimePresent(rootDir);
  assertCompiledRuntimeFresh(rootDir);
  const manifestInput: { rootDir: string; generatedAtUnixSeconds?: number } = { rootDir };
  if (input.generatedAtUnixSeconds !== undefined) {
    manifestInput.generatedAtUnixSeconds = input.generatedAtUnixSeconds;
  }
  const manifest = buildReleaseManifest(manifestInput);
  const sbomText = buildReleaseSbomText({
    rootDir,
    generatedAtUnixSeconds: manifest.generatedAtUnixSeconds,
  });
  const sbomBytes = Buffer.from(sbomText, "utf8");
  if (manifest.files.some((file) => file.path === releaseSbomFileName)) {
    throw new Error("Release source tree must not pre-populate the generated SBOM path");
  }
  manifest.files.push({
    path: releaseSbomFileName,
    byteLength: sbomBytes.byteLength,
    sha256: createHash("sha256").update(sbomBytes).digest("hex"),
  });
  manifest.files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const packagePath = uniquePackagePath(join(
    outputDir,
    `${safePathSegment(manifest.packageName)}-${safePathSegment(manifest.packageVersion)}-${manifest.generatedAtUnixSeconds}`,
  ));

  mkdirSync(packagePath, { recursive: true });
  for (const file of manifest.files) {
    const destination = join(packagePath, file.path);
    mkdirSync(dirname(destination), { recursive: true });
    if (file.path === releaseSbomFileName) {
      writeFileSync(destination, sbomBytes);
    } else {
      const sourceBytes = readBoundedRegularFile(join(rootDir, file.path), {
        maxBytes: 64 * 1024 * 1024,
        description: "Release source file",
      });
      const sourceHash = createHash("sha256").update(sourceBytes).digest("hex");
      if (sourceBytes.byteLength !== file.byteLength || sourceHash !== file.sha256) {
        throw new Error(`Release source changed after manifest creation: ${file.path}`);
      }
      writeFileSync(destination, sourceBytes);
    }
  }

  const manifestPath = join(packagePath, "release-manifest.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  return bundleReport(manifest, packagePath, manifestPath);
}

export function runReleaseBundleCli(input: ReleaseBundleCliInput = {}): string {
  const argv = input.argv ?? process.argv.slice(2);
  const env = input.env ?? process.env;
  const rootDir = readArg(argv, "--root") ?? ".";
  const outputDir = readArg(argv, "--out") ?? ".release";
  const bundleInput: ReleaseBundleInput = { rootDir, outputDir };
  const generatedAtUnixSeconds = input.generatedAtUnixSeconds ?? readReproducibleTimestamp(argv, env);
  if (generatedAtUnixSeconds !== undefined) {
    bundleInput.generatedAtUnixSeconds = generatedAtUnixSeconds;
  }
  return `${JSON.stringify(buildReleaseBundle(bundleInput), null, 2)}\n`;
}

function assertCompiledRuntimePresent(rootDir: string): void {
  if (!existsSync(join(rootDir, "dist", "src", "server.js"))) {
    throw new Error("release bundle requires compiled output at dist/src/server.js; run npm run build first");
  }
  const requiredSkillRuntimePaths = [
    "skills/sweep-dust/scripts/sweep-dust.mjs",
    "skills/sweep-dust/runtime/sweep-dust-runtime.mjs",
    "skills/sweep-dust/runtime/runtime-manifest.json",
    "skills/sweep-dust/config/token-registry.json",
    "skills/sweep-dust/config/token-registry.json.sig.json",
    "skills/sweep-dust/permissions.json",
  ];
  const missingPaths = requiredSkillRuntimePaths.filter((path) => !existsSync(join(rootDir, path)));
  if (missingPaths.length > 0) {
    throw new Error(
      `release bundle requires standalone skill runtime artifacts: ${missingPaths.join(", ")}; run npm run build first`,
    );
  }
}

export function assertCompiledRuntimeFresh(rootDir: string, artifactName = "release bundle"): void {
  const sourceRoot = join(rootDir, "src");
  const runtimeRoot = join(rootDir, "dist", "src");
  const sourceFiles = listFiles(sourceRoot, ".ts").filter((path) => !path.endsWith(".d.ts"));
  const staleOrMissing = sourceFiles.filter((sourcePath) => {
    const runtimePath = join(runtimeRoot, relative(sourceRoot, sourcePath).replace(/\.ts$/u, ".js"));
    return !existsSync(runtimePath) || statSync(runtimePath).mtimeMs < statSync(sourcePath).mtimeMs;
  });
  if (sourceFiles.length === 0 || staleOrMissing.length > 0) {
    throw new Error(`${artifactName} requires current compiled output; run npm run build first`);
  }
}

function listFiles(rootDir: string, extension: string): string[] {
  if (!existsSync(rootDir)) {
    return [];
  }
  const output: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error("release source tree must not contain symbolic links");
      }
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile() && path.endsWith(extension)) {
        output.push(path);
      }
    }
  };
  visit(rootDir);
  return output;
}

function bundleReport(manifest: ReleaseManifest, packagePath: string, manifestPath: string): ReleaseBundle {
  return {
    ok: true,
    generatedAtUnixSeconds: manifest.generatedAtUnixSeconds,
    packageName: manifest.packageName,
    packageVersion: manifest.packageVersion,
    packagePath,
    manifestPath,
    fileCount: manifest.files.length,
    files: manifest.files.map((file) => file.path),
  };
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

function readReproducibleTimestamp(argv: string[], env: NodeJS.ProcessEnv): number | undefined {
  const raw = readArg(argv, "--generated-at-unix-seconds") ?? env["SOURCE_DATE_EPOCH"];
  if (raw === undefined) {
    return undefined;
  }
  if (!/^(0|[1-9][0-9]*)$/.test(raw)) {
    throw new Error("release bundle timestamp must be a non-negative integer in Unix seconds");
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error("release bundle timestamp must be a safe integer in Unix seconds");
  }
  return parsed;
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
  throw new Error(`Could not create a unique release bundle path for ${basePath}`);
}
