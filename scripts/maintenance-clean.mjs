#!/usr/bin/env node
import { readdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nowMs = Date.now();

const disposableRootDirectories = [
  ".tmp",
  ".next",
  "artifacts",
  "cache",
  "coverage",
  "out",
  "build",
  "typechain-types",
];

const neverCleanRootDirectories = new Set([
  ".git",
  ".mm-home",
  ".npm-cache",
  ".sweep-dust",
  "dist",
  "node_modules",
  "skills",
]);

const options = parseArguments(process.argv.slice(2));
const plan = await buildCleanupPlan(options);

if (options.apply) {
  for (const item of plan.items) {
    await rm(item.path, { recursive: true, force: true });
  }
}

const summary = {
  ok: true,
  dryRun: !options.apply,
  deleted: options.apply,
  itemCount: plan.items.length,
  estimatedBytes: plan.estimatedBytes,
  estimatedMiB: Math.round((plan.estimatedBytes / 1024 / 1024) * 10) / 10,
  keepReleaseCount: options.keepReleaseCount,
  minAgeHours: options.minAgeHours,
  items: plan.items.map((item) => ({
    path: item.relativePath,
    reason: item.reason,
    estimatedBytes: item.estimatedBytes,
  })),
  skipped: plan.skipped,
};

if (options.json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`${summary.dryRun ? "Dry run" : "Deleted"} ${summary.itemCount} disposable item(s), estimated ${summary.estimatedMiB} MiB.`);
  for (const item of summary.items) {
    console.log(`- ${item.path} (${item.reason}, ${formatBytes(item.estimatedBytes)})`);
  }
  if (summary.skipped.length > 0) {
    console.log("Skipped protected paths:");
    for (const skipped of summary.skipped) {
      console.log(`- ${skipped.path}: ${skipped.reason}`);
    }
  }
  if (summary.dryRun) {
    console.log("Run with --apply to delete only the listed allowlisted items.");
  }
}

function parseArguments(args) {
  const parsed = {
    apply: false,
    json: false,
    keepReleaseCount: 2,
    minAgeHours: 1,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--apply") {
      parsed.apply = true;
      continue;
    }
    if (arg === "--json") {
      parsed.json = true;
      continue;
    }
    if (arg === "--keep-release-count") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("--keep-release-count requires a value");
      }
      const count = Number(value);
      if (!Number.isSafeInteger(count) || count < 0 || count > 10) {
        throw new Error("--keep-release-count must be an integer from 0 to 10");
      }
      parsed.keepReleaseCount = count;
      index += 1;
      continue;
    }
    if (arg === "--min-age-hours") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("--min-age-hours requires a value");
      }
      const hours = Number(value);
      if (!Number.isFinite(hours) || hours < 0 || hours > 168) {
        throw new Error("--min-age-hours must be a number from 0 to 168");
      }
      parsed.minAgeHours = hours;
      index += 1;
      continue;
    }
    throw new Error(`Unknown maintenance cleanup argument: ${arg}`);
  }
  return parsed;
}

async function buildCleanupPlan(options) {
  const items = [];
  const skipped = [];

  for (const directoryName of disposableRootDirectories) {
    const path = resolve(repositoryRoot, directoryName);
    if (!existsSync(path)) {
      continue;
    }
    assertSafeRepositoryChild(path);
    if (neverCleanRootDirectories.has(directoryName)) {
      skipped.push({ path: directoryName, reason: "protected" });
      continue;
    }
    const info = await stat(path);
    if (!isOldEnough(info, options.minAgeHours)) {
      skipped.push({
        path: directoryName,
        reason: `younger than ${options.minAgeHours} hour cleanup age`,
      });
      continue;
    }
    items.push({
      path,
      relativePath: directoryName,
      reason: "generated disposable directory",
      estimatedBytes: await pathSize(path),
    });
  }

  items.push(...await releaseItemsToClean(options.keepReleaseCount, options.minAgeHours));

  return {
    items,
    skipped,
    estimatedBytes: items.reduce((total, item) => total + item.estimatedBytes, 0),
  };
}

async function releaseItemsToClean(keepReleaseCount, minAgeHours) {
  const releaseRoot = resolve(repositoryRoot, ".release");
  if (!existsSync(releaseRoot)) {
    return [];
  }
  assertSafeRepositoryChild(releaseRoot);
  const entries = await readdir(releaseRoot, { withFileTypes: true });
  const releases = [];
  for (const entry of entries) {
    const path = resolve(releaseRoot, entry.name);
    assertSafeRepositoryChild(path);
    const info = await stat(path);
    releases.push({ path, name: entry.name, mtimeMs: info.mtimeMs, info });
  }
  const keep = new Set();
  const byFamily = new Map();
  for (const release of releases) {
    const family = releaseArtifactFamily(release.name);
    byFamily.set(family, [...(byFamily.get(family) ?? []), release]);
  }
  for (const familyReleases of byFamily.values()) {
    familyReleases.sort((left, right) => right.mtimeMs - left.mtimeMs || right.name.localeCompare(left.name));
    for (const release of familyReleases.slice(0, keepReleaseCount)) {
      keep.add(release.path);
    }
  }
  return Promise.all(releases.filter((entry) => !keep.has(entry.path) && isOldEnough(entry.info, minAgeHours)).map(async (entry) => ({
    path: entry.path,
    relativePath: `.release/${entry.name}`,
    reason: `old release artifact; keeping newest ${keepReleaseCount} per artifact family`,
    estimatedBytes: await pathSize(entry.path),
  })));
}

function releaseArtifactFamily(name) {
  return name
    .replace(/-\d{10,}(?:\.sig\.json)?$/u, "")
    .replace(/\.sig\.json$/u, "");
}

async function pathSize(path) {
  const info = await stat(path);
  if (!info.isDirectory()) {
    return info.size;
  }
  let total = 0;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    total += await pathSize(resolve(path, entry.name));
  }
  return total;
}

function assertSafeRepositoryChild(path) {
  const root = repositoryRoot;
  const resolved = resolve(path);
  const rel = relative(root, resolved);
  if (!rel || rel.startsWith("..") || rel.includes(`..${sep}`) || resolved === root) {
    throw new Error(`Refusing to clean unsafe path: ${path}`);
  }
}

function isOldEnough(info, minAgeHours) {
  return nowMs - info.mtimeMs >= minAgeHours * 60 * 60 * 1000;
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GiB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}
