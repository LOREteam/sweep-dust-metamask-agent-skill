import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";

import { readBoundedUtf8File } from "./boundedFile.js";

export type PrivateLocalPathKind = "directory" | "file";
export type PrivateLocalPathSecurityState = "missing" | "pass" | "fail" | "unavailable";

const windowsAclScript = [
  "$ErrorActionPreference = 'Stop'",
  "$path = $env:SWEEP_DUST_PRIVATE_PATH",
  "$kind = $env:SWEEP_DUST_PRIVATE_PATH_KIND",
  "if ([string]::IsNullOrWhiteSpace($path)) { throw 'Private path is missing' }",
  "if ($kind -ne 'directory' -and $kind -ne 'file') { throw 'Private path kind is invalid' }",
  "$item = Get-Item -LiteralPath $path -Force",
  "if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse points are not allowed' }",
  "$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()",
  "$allowed = @($identity.User.Value, 'S-1-5-18', 'S-1-5-32-544')",
  "foreach ($current in @($item)) {",
  "  $currentKind = if ($current.PSIsContainer) { 'directory' } else { 'file' }",
  "  $acl = if ($currentKind -eq 'directory') { [System.IO.Directory]::GetAccessControl($current.FullName) } else { [System.IO.File]::GetAccessControl($current.FullName) }",
  "  $acl.SetAccessRuleProtection($true, $false)",
  "  foreach ($existing in @($acl.Access)) { [void]$acl.RemoveAccessRuleSpecific($existing) }",
  "  $acl.SetOwner($identity.User)",
  "  $inheritance = if ($currentKind -eq 'directory') { [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit } else { [System.Security.AccessControl.InheritanceFlags]::None }",
  "  foreach ($sidValue in $allowed) {",
  "    $sid = [System.Security.Principal.SecurityIdentifier]::new($sidValue)",
  "    $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($sid, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritance, [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Allow)",
  "    [void]$acl.AddAccessRule($rule)",
  "  }",
  "  if ($currentKind -eq 'directory') { [System.IO.Directory]::SetAccessControl($current.FullName, $acl) } else { [System.IO.File]::SetAccessControl($current.FullName, $acl) }",
  "  $verified = if ($currentKind -eq 'directory') { [System.IO.Directory]::GetAccessControl($current.FullName) } else { [System.IO.File]::GetAccessControl($current.FullName) }",
  "  if (-not $verified.AreAccessRulesProtected) { throw 'ACL inheritance is still enabled' }",
  "  $seen = @{}",
  "  foreach ($rule in @($verified.Access)) {",
  "    if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { throw 'Unexpected deny rule' }",
  "    $sidValue = $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value",
  "    if ($allowed -notcontains $sidValue) { throw 'Unexpected ACL principal' }",
  "    $seen[$sidValue] = $true",
  "  }",
  "  foreach ($sidValue in $allowed) { if (-not $seen.ContainsKey($sidValue)) { throw 'Required ACL principal is missing' } }",
  "}",
].join("\n");

const windowsAclInspectionScript = [
  "$ErrorActionPreference = 'Stop'",
  "$path = $env:SWEEP_DUST_PRIVATE_PATH",
  "$item = Get-Item -LiteralPath $path -Force",
  "$valid = (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0) -and $item.PSIsContainer",
  "$acl = [System.IO.Directory]::GetAccessControl($item.FullName)",
  "$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()",
  "$allowed = @($identity.User.Value, 'S-1-5-18', 'S-1-5-32-544')",
  "$owner = ([System.Security.Principal.NTAccount]$acl.Owner).Translate([System.Security.Principal.SecurityIdentifier]).Value",
  "$valid = $valid -and $acl.AreAccessRulesProtected -and ($allowed -contains $owner)",
  "$seen = @{}",
  "foreach ($rule in @($acl.Access)) {",
  "  $sid = $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value",
  "  if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow -or $allowed -notcontains $sid) { $valid = $false }",
  "  $seen[$sid] = $true",
  "}",
  "foreach ($sid in $allowed) { if (-not $seen.ContainsKey($sid)) { $valid = $false } }",
  "if ($valid) { [Console]::Out.Write('pass') } else { [Console]::Out.Write('fail') }",
].join("\n");
const hardenedDirectories = new Map<string, { device: bigint; inode: bigint }>();
const testAclBypassEnv = "SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL";
const testForceAclVerificationEnv = "SWEEP_DUST_TEST_FORCE_PRIVATE_ACL_VERIFICATION";
const windowsAclChildEnvAllowlist = new Set([
  "COMSPEC",
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "USERNAME",
  "USERPROFILE",
  "WINDIR",
]);

export function privateLocalPathChildEnv(
  env: NodeJS.ProcessEnv,
  path: string,
  kind?: PrivateLocalPathKind,
): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(
      Object.entries(env).filter(([key]) => windowsAclChildEnvAllowlist.has(key.toUpperCase())),
    ),
    SWEEP_DUST_PRIVATE_PATH: path,
    ...(kind ? { SWEEP_DUST_PRIVATE_PATH_KIND: kind } : {}),
  };
}

/** Applies owner-only Unix modes or an equivalent verified Windows ACL. */
export function hardenPrivateLocalPath(path: string, kind: PrivateLocalPathKind): void {
  const stats = lstatSync(path);
  const expectedType = kind === "directory" ? stats.isDirectory() : stats.isFile();
  if (!expectedType || stats.isSymbolicLink()) {
    throw new Error("Private local path must be a regular file or directory");
  }

  const resolvedPath = resolve(path);
  if (kind === "directory") {
    assertPrivateDirectoryIsNotBroad(resolvedPath);
  }
  if (process.platform !== "win32") {
    chmodSync(path, kind === "directory" ? 0o700 : 0o600);
    return;
  }

  if (isTestPrivateAclBypassAllowed(resolvedPath)) {
    if (kind === "directory") {
      const stats = lstatSync(resolvedPath, { bigint: true });
      rememberHardenedDirectory(resolvedPath, stats);
    }
    return;
  }
  if (kind === "directory" && isHardenedDirectory(resolvedPath)) {
    return;
  }
  if (kind === "directory") {
    const beforeInspection = lstatSync(resolvedPath, { bigint: true });
    if (inspectPrivateLocalDirectorySecurity(resolvedPath) === "pass") {
      const afterInspection = lstatSync(resolvedPath, { bigint: true });
      if (
        afterInspection.isDirectory() &&
        !afterInspection.isSymbolicLink() &&
        beforeInspection.dev === afterInspection.dev &&
        beforeInspection.ino === afterInspection.ino
      ) {
        rememberHardenedDirectory(resolvedPath, afterInspection);
        return;
      }
    }
  }

  const systemRoot = process.env["SystemRoot"]?.trim() || process.env["WINDIR"]?.trim();
  if (!systemRoot || !isAbsolute(systemRoot)) {
    throw new Error("Windows private ACL hardening is unavailable");
  }
  const powershellPath = join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  let result = runWindowsAclHardening(powershellPath, path, kind);
  if (result.error || result.status !== 0) {
    result = runWindowsAclHardening(powershellPath, path, kind);
  }
  if (result.error || result.status !== 0) {
    if (isTestPrivateAclBypassAllowed(resolvedPath)) {
      return;
    }
    throw new Error("Windows private ACL hardening could not be verified");
  }
  if (kind === "directory") {
    const hardenedStats = lstatSync(resolvedPath, { bigint: true });
    rememberHardenedDirectory(resolvedPath, hardenedStats);
  }
}

const stateRootMarkerName = ".sweep-dust-state-root";
const stateRootMarkerContents = "sweep-dust-state-root-v1\n";

export interface StateRootBoundaryOptions {
  homeDirectory?: string;
  legacyArtifactPaths?: readonly string[];
  legacyDirectoryPaths?: readonly string[];
  workspaceDirectory?: string;
  platform?: NodeJS.Platform;
}

export class StateRootBoundaryError extends Error {
  readonly code = "SWEEP_DUST_STATE_ROOT_BOUNDARY";

  constructor(message: string) {
    super(message);
    this.name = "StateRootBoundaryError";
  }
}

/** Claims a fresh dedicated state directory or verifies an existing claimed one. */
export function assertOwnedDedicatedStateRoot(
  path: string,
  options: StateRootBoundaryOptions = {},
): string {
  const stateRoot = canonicalAbsolutePath(path);
  assertPrivateDirectoryIsNotBroad(stateRoot, options);
  assertExistingPathChainHasNoLinks(stateRoot);

  if (!existsSync(stateRoot)) {
    const parent = dirname(stateRoot);
    if (!existsSync(parent)) {
    throw stateRootBoundaryError("Sweep Dust state root parent must already exist");
    }
    assertRegularDirectory(parent, "Sweep Dust state root parent");
    mkdirSync(stateRoot, { recursive: false, mode: 0o700 });
    claimUnmarkedStateRoot(stateRoot, options);
  } else {
    assertRegularDirectory(stateRoot, "Sweep Dust state root");
    if (existsSync(stateRootOwnershipMarkerPath(stateRoot))) {
      verifyOwnershipMarker(stateRoot);
    } else {
      claimUnmarkedStateRoot(stateRoot, options);
    }
  }

  return stateRoot;
}

/**
 * Establishes the ownership boundary for a direct store before it can create,
 * harden, inspect, or open the configured path. A pre-marker directory is
 * adopted only when it is empty or contains exactly this regular store file.
 */
export function assertOwnedDedicatedStoreFilePath(
  filePath: string,
  legacyArtifactPaths?: readonly string[],
): string {
  const resolvedFilePath = canonicalAbsolutePath(filePath);
  assertOwnedDedicatedStateRoot(dirname(resolvedFilePath), {
    legacyArtifactPaths: legacyArtifactPaths ?? [resolvedFilePath],
  });
  return resolvedFilePath;
}

export function stateRootOwnershipMarkerPath(stateRoot: string): string {
  return resolve(stateRoot, stateRootMarkerName);
}

function assertPrivateDirectoryIsNotBroad(
  path: string,
  options: StateRootBoundaryOptions = {},
): void {
  const platform = options.platform ?? process.platform;
  const resolvedPath = canonicalAbsolutePath(path);
  const home = canonicalAbsolutePath(options.homeDirectory ?? homedir());
  const workspace = canonicalAbsolutePath(options.workspaceDirectory ?? process.cwd());
  const filesystemRoot = canonicalAbsolutePath(parse(resolvedPath).root);
  if (
    pathsEqual(resolvedPath, filesystemRoot, platform) ||
    sameOrContains(home, resolvedPath, platform) ||
    sameOrContains(workspace, resolvedPath, platform)
  ) {
    throw stateRootBoundaryError("Sweep Dust state root must be a dedicated child directory");
  }

  if (platform === "win32") {
    for (const configuredSystemPath of [
      process.env["SystemRoot"],
      process.env["WINDIR"],
      process.env["ProgramData"],
      process.env["ProgramFiles"],
      process.env["ProgramFiles(x86)"],
    ]) {
      if (configuredSystemPath?.trim() && sameOrContains(resolvedPath, canonicalAbsolutePath(configuredSystemPath), platform)) {
        throw stateRootBoundaryError("Sweep Dust state root must not use a Windows system directory");
      }
    }
  } else {
    for (const systemPath of ["/bin", "/boot", "/dev", "/etc", "/lib", "/proc", "/run", "/sbin", "/sys", "/usr", "/var"]) {
      if (sameOrContains(resolvedPath, systemPath, platform)) {
        throw stateRootBoundaryError("Sweep Dust state root must not use a system directory");
      }
    }
  }
}

function assertExistingPathChainHasNoLinks(path: string): void {
  let current = path;
  while (true) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) {
      throw stateRootBoundaryError("Sweep Dust state root path must not contain links or reparse points");
    }
    const parent = dirname(current);
    if (parent === current) {
      return;
    }
    current = parent;
  }
}

function assertRegularDirectory(path: string, label: string): void {
  const stats = lstatSync(path);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw stateRootBoundaryError(`${label} must be a regular directory`);
  }
}

function claimUnmarkedStateRoot(
  stateRoot: string,
  options: StateRootBoundaryOptions,
): void {
  const platform = options.platform ?? process.platform;
  const actualNames = readdirSync(stateRoot);
  if (actualNames.length === 0) {
    completeStateRootClaim(stateRoot, [], [], platform);
    return;
  }

  const reviewedPaths = options.legacyArtifactPaths ?? [];
  const reviewedDirectories = options.legacyDirectoryPaths ?? [];
  const reviewedNames = new Set<string>();
  for (const artifactPath of reviewedPaths) {
    const resolvedArtifactPath = canonicalAbsolutePath(artifactPath);
    if (!pathsEqual(dirname(resolvedArtifactPath), stateRoot, platform)) {
      throw stateRootBoundaryError("Reviewed Sweep Dust legacy artifacts must be direct state root children");
    }
    const artifactName = normalizedPathName(basename(resolvedArtifactPath), platform);
    if (
      artifactName === normalizedPathName(stateRootMarkerName, platform) ||
      artifactName === normalizedPathName("runtime.env", platform) ||
      reviewedNames.has(artifactName)
    ) {
      throw stateRootBoundaryError("Reviewed Sweep Dust legacy artifact paths are invalid");
    }
    if (!existsSync(resolvedArtifactPath)) {
      throw stateRootBoundaryError("Reviewed Sweep Dust legacy artifact is missing");
    }
    const artifact = lstatSync(resolvedArtifactPath);
    if (!artifact.isFile() || artifact.isSymbolicLink()) {
      throw stateRootBoundaryError("Reviewed Sweep Dust legacy artifacts must be regular files");
    }
    reviewedNames.add(artifactName);
  }
  for (const directoryPath of reviewedDirectories) {
    const resolvedDirectoryPath = canonicalAbsolutePath(directoryPath);
    if (!pathsEqual(dirname(resolvedDirectoryPath), stateRoot, platform)) {
      throw stateRootBoundaryError("Reviewed Sweep Dust legacy directories must be direct state root children");
    }
    const directoryName = normalizedPathName(basename(resolvedDirectoryPath), platform);
    if (
      directoryName === normalizedPathName(stateRootMarkerName, platform) ||
      directoryName === normalizedPathName("runtime.env", platform) ||
      reviewedNames.has(directoryName)
    ) {
      throw stateRootBoundaryError("Reviewed Sweep Dust legacy directory paths are invalid");
    }
    if (!existsSync(resolvedDirectoryPath)) {
      throw stateRootBoundaryError("Reviewed Sweep Dust legacy directory is missing");
    }
    const directory = lstatSync(resolvedDirectoryPath);
    if (!directory.isDirectory() || directory.isSymbolicLink()) {
      throw stateRootBoundaryError("Reviewed Sweep Dust legacy directories must be regular directories");
    }
    reviewedNames.add(directoryName);
  }

  const actualNameSet = new Set(actualNames.map((name) => normalizedPathName(name, platform)));
  if (
    reviewedNames.size === 0 ||
    actualNameSet.size !== reviewedNames.size ||
    [...actualNameSet].some((name) => !reviewedNames.has(name))
  ) {
    throw stateRootBoundaryError(
      "Existing Sweep Dust state root is not dedicated: it contains artifacts outside the exact reviewed store paths",
    );
  }

  completeStateRootClaim(stateRoot, reviewedPaths, reviewedDirectories, platform);
}

function normalizedPathName(name: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? name.toLowerCase() : name;
}

function completeStateRootClaim(
  stateRoot: string,
  reviewedArtifactPaths: readonly string[],
  reviewedDirectoryPaths: readonly string[],
  platform: NodeJS.Platform,
): void {
  const markerIdentity = createOwnershipMarker(stateRoot);
  try {
    const expectedNames = new Set([
      normalizedPathName(stateRootMarkerName, platform),
      ...reviewedArtifactPaths.map((path) => normalizedPathName(basename(path), platform)),
      ...reviewedDirectoryPaths.map((path) => normalizedPathName(basename(path), platform)),
    ]);
    const finalNames = readdirSync(stateRoot).map((name) => normalizedPathName(name, platform));
    if (
      finalNames.length !== expectedNames.size ||
      finalNames.some((name) => !expectedNames.has(name))
    ) {
      throw stateRootBoundaryError("Sweep Dust state root changed while ownership was being established");
    }
    for (const artifactPath of reviewedArtifactPaths) {
      const artifact = lstatSync(artifactPath);
      if (!artifact.isFile() || artifact.isSymbolicLink()) {
        throw stateRootBoundaryError("Reviewed Sweep Dust legacy artifacts must remain regular files");
      }
    }
    for (const directoryPath of reviewedDirectoryPaths) {
      const directory = lstatSync(directoryPath);
      if (!directory.isDirectory() || directory.isSymbolicLink()) {
        throw stateRootBoundaryError("Reviewed Sweep Dust legacy directories must remain regular directories");
      }
    }
    verifyOwnershipMarker(stateRoot);
  } catch (error) {
    removeMarkerIfUnchanged(stateRoot, markerIdentity);
    throw error;
  }
}

function createOwnershipMarker(stateRoot: string): { device: number; inode: number } {
  const markerPath = stateRootOwnershipMarkerPath(stateRoot);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
    (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);
  const descriptor = openSync(markerPath, flags, 0o600);
  try {
    writeFileSync(descriptor, stateRootMarkerContents, "utf8");
    fsyncSync(descriptor);
    const opened = fstatSync(descriptor);
    const marker = lstatSync(markerPath);
    if (!opened.isFile() || !marker.isFile() || marker.isSymbolicLink() ||
      opened.dev !== marker.dev || opened.ino !== marker.ino) {
      throw stateRootBoundaryError("Sweep Dust state root ownership marker is unsafe");
    }
    return { device: opened.dev, inode: opened.ino };
  } finally {
    closeSync(descriptor);
  }
}

function removeMarkerIfUnchanged(
  stateRoot: string,
  identity: { device: number; inode: number },
): void {
  const markerPath = stateRootOwnershipMarkerPath(stateRoot);
  try {
    const marker = lstatSync(markerPath);
    if (marker.isFile() && !marker.isSymbolicLink() &&
      marker.dev === identity.device && marker.ino === identity.inode) {
      unlinkSync(markerPath);
    }
  } catch {
    // A failed claim remains fail-closed even if its marker cannot be cleaned up.
  }
}

function verifyOwnershipMarker(stateRoot: string): void {
  const markerPath = stateRootOwnershipMarkerPath(stateRoot);
  if (!existsSync(markerPath)) {
    throw stateRootBoundaryError("Existing Sweep Dust state root is not dedicated to this application");
  }
  try {
    if (readBoundedUtf8File(markerPath, {
      minBytes: stateRootMarkerContents.length,
      maxBytes: stateRootMarkerContents.length,
      description: "Sweep Dust state root ownership marker",
    }) !== stateRootMarkerContents) {
      throw stateRootBoundaryError("Sweep Dust state root ownership marker is invalid");
    }
  } catch {
    throw stateRootBoundaryError("Sweep Dust state root ownership marker is invalid");
  }
}

function canonicalAbsolutePath(path: string): string {
  if (!path.trim() || path.includes("\0")) {
    throw stateRootBoundaryError("Sweep Dust state root path is invalid");
  }
  return resolve(path);
}

function sameOrContains(path: string, ancestor: string, platform: NodeJS.Platform): boolean {
  const child = relative(ancestor, path);
  return child === "" || (!child.startsWith("..") && !isAbsolute(child));
}

function pathsEqual(left: string, right: string, platform: NodeJS.Platform): boolean {
  return platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function stateRootBoundaryError(message: string): StateRootBoundaryError {
  return new StateRootBoundaryError(message);
}

function rememberHardenedDirectory(
  path: string,
  stats: { dev: bigint; ino: bigint },
): void {
  hardenedDirectories.set(path.toLowerCase(), {
    device: stats.dev,
    inode: stats.ino,
  });
}

function runWindowsAclHardening(
  powershellPath: string,
  path: string,
  kind: PrivateLocalPathKind,
) {
  return spawnSync(powershellPath, [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    windowsAclScript,
  ], {
    encoding: "utf8",
    env: privateLocalPathChildEnv(process.env, path, kind),
    timeout: 10_000,
    maxBuffer: 64 * 1024,
  });
}

function isTestPrivateAclBypassAllowed(path: string): boolean {
  if (process.env.NODE_ENV !== "test") {
    return false;
  }
  if (process.env[testForceAclVerificationEnv] === "1") {
    return false;
  }
  const ownedTestRoot = process.env["SWEEP_DUST_TEST_TEMP_ROOT"]?.trim();
  if (ownedTestRoot && isAbsolute(ownedTestRoot)) {
    try {
      const resolvedOwnedRoot = resolve(ownedTestRoot);
      const rootStats = lstatSync(resolvedOwnedRoot);
      const pathStats = lstatSync(path);
      const realOwnedRoot = realpathSync(resolvedOwnedRoot);
      const realPath = realpathSync(path);
      const ownedRelativePath = relative(realOwnedRoot, realPath);
      if (
        rootStats.isDirectory() &&
        !rootStats.isSymbolicLink() &&
        (pathStats.isDirectory() || pathStats.isFile()) &&
        !pathStats.isSymbolicLink() &&
        basename(realOwnedRoot).startsWith("sweep-test-run-") &&
        ownedRelativePath !== "" &&
        !ownedRelativePath.startsWith("..") &&
        !isAbsolute(ownedRelativePath)
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  if (process.env[testAclBypassEnv] !== "1") {
    return false;
  }
  const temporaryRoot = resolve(tmpdir());
  const relativePath = relative(temporaryRoot, path);
  if (relativePath === "" || relativePath.startsWith("..") || isAbsolute(relativePath)) {
    return false;
  }
  const firstSegment = relativePath.split(/[\\/]/)[0] ?? "";
  return /^sweep-[A-Za-z0-9._-]+$/.test(firstSegment);
}

/** Verifies the private state-directory boundary without changing filesystem permissions. */
export function inspectPrivateLocalDirectorySecurity(path: string): PrivateLocalPathSecurityState {
  if (!existsSync(path)) {
    return "missing";
  }
  try {
    const stats = lstatSync(path);
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      return "fail";
    }
    if (process.platform !== "win32") {
      return (stats.mode & 0o077) === 0 ? "pass" : "fail";
    }
    if (isTestPrivateAclBypassAllowed(resolve(path))) {
      return "pass";
    }
    const systemRoot = process.env["SystemRoot"]?.trim() || process.env["WINDIR"]?.trim();
    if (!systemRoot || !isAbsolute(systemRoot)) {
      return "unavailable";
    }
    const result = spawnSync(join(
      systemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ), [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      windowsAclInspectionScript,
    ], {
      encoding: "utf8",
      env: privateLocalPathChildEnv(process.env, path),
      timeout: 10_000,
      maxBuffer: 4 * 1024,
    });
    if (result.error || result.status !== 0) {
      return "unavailable";
    }
    const state = result.stdout.trim();
    return state === "pass" || state === "fail" ? state : "unavailable";
  } catch {
    return "unavailable";
  }
}

function isHardenedDirectory(path: string): boolean {
  const normalizedPath = path.toLowerCase();
  for (const [directory, identity] of hardenedDirectories) {
    try {
      const stats = lstatSync(directory, { bigint: true });
      if (!stats.isDirectory() || stats.isSymbolicLink() || stats.dev !== identity.device || stats.ino !== identity.inode) {
        hardenedDirectories.delete(directory);
        continue;
      }
    } catch {
      hardenedDirectories.delete(directory);
      continue;
    }
    if (directory === normalizedPath) {
      return true;
    }
  }
  return false;
}
