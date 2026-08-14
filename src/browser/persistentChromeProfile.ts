import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { win32 } from "node:path";

export function resolvePersistentChromeUserDataDir(
  env: NodeJS.ProcessEnv = process.env,
  homeDirectory = homedir(),
): string {
  const localAppData = env.LOCALAPPDATA?.trim() || win32.join(homeDirectory, "AppData", "Local");
  return win32.join(localAppData, "Google", "Chrome", "User Data");
}

export const persistentChromeUserDataDir = resolvePersistentChromeUserDataDir();
export const web3PersistentChromeProfileDirectory = "Profile 7";

export interface PersistentChromeProfileLockState {
  userDataDir: string;
  profileDirectory: string;
  busy: boolean;
  processIds: number[];
  detection: "powershell-get-process";
  skipReason?: string;
}

export interface PersistentChromeProfileLockOptions {
  userDataDir?: string;
  profileDirectory?: string;
  runPowerShell?: PowerShellRunner;
}

export type PowerShellRunner = (script: string) => Promise<{ stdout: string }>;

interface ChromeProcessInfo {
  Id?: unknown;
  CommandLine?: unknown;
}

const chromeProbeChildEnvAllowlist = new Set([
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

export function persistentChromeProbeChildEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => chromeProbeChildEnvAllowlist.has(key.toUpperCase())),
  );
}

export async function detectWeb3PersistentChromeProfileLock(
  options: PersistentChromeProfileLockOptions = {},
): Promise<PersistentChromeProfileLockState> {
  return detectPersistentChromeProfileLock({
    userDataDir: persistentChromeUserDataDir,
    profileDirectory: web3PersistentChromeProfileDirectory,
    ...options,
  });
}

export async function detectPersistentChromeProfileLock(
  options: PersistentChromeProfileLockOptions,
): Promise<PersistentChromeProfileLockState> {
  const userDataDir = options.userDataDir ?? persistentChromeUserDataDir;
  const profileDirectory = options.profileDirectory ?? web3PersistentChromeProfileDirectory;
  const runPowerShell = options.runPowerShell ?? defaultPowerShellRunner;
  const stdout = (await runPowerShell(chromeProcessCommandLineScript())).stdout.trim();
  const processes = parseChromeProcessInfo(stdout);
  const profileProcesses = processes.filter((process) =>
    commandLineUsesProfile(process.CommandLine, profileDirectory)
      && commandLineUsesUserDataDirWhenPresent(process.CommandLine, userDataDir)
  );
  const processIds = profileProcesses
    .map((process) => safeProcessId(process.Id))
    .filter((value): value is number => value !== undefined);
  const busy = processIds.length > 0;

  return {
    userDataDir,
    profileDirectory,
    busy,
    processIds,
    detection: "powershell-get-process",
    ...(busy
      ? { skipReason: `Persistent Chrome ${profileDirectory} is already in use; attach to the existing browser or skip this browser smoke.` }
      : {}),
  };
}

function chromeProcessCommandLineScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$items = Get-Process chrome -ErrorAction SilentlyContinue | ForEach-Object {",
    "  $process = Get-CimInstance Win32_Process -Filter \"ProcessId=$($_.Id)\" -ErrorAction SilentlyContinue",
    "  [pscustomobject]@{ Id = $_.Id; CommandLine = $process.CommandLine }",
    "}",
    "$items | ConvertTo-Json -Compress",
  ].join("\n");
}

async function defaultPowerShellRunner(script: string): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
      { env: persistentChromeProbeChildEnv(), windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({ stdout });
      },
    );
  });
}

function parseChromeProcessInfo(stdout: string): ChromeProcessInfo[] {
  if (!stdout) {
    return [];
  }
  const parsed: unknown = JSON.parse(stdout);
  if (Array.isArray(parsed)) {
    return parsed.filter(isChromeProcessInfo);
  }
  return isChromeProcessInfo(parsed) ? [parsed] : [];
}

function isChromeProcessInfo(value: unknown): value is ChromeProcessInfo {
  return !!value && typeof value === "object";
}

function commandLineUsesProfile(commandLine: unknown, profileDirectory: string): boolean {
  if (typeof commandLine !== "string") {
    return false;
  }
  const normalized = commandLine.toLowerCase();
  const profile = escapeRegExp(profileDirectory.toLowerCase());
  return new RegExp(`--profile-directory=(?:"${profile}"|${profile})(?:\\s|$)`).test(normalized);
}

function commandLineUsesUserDataDirWhenPresent(commandLine: unknown, userDataDir: string): boolean {
  if (typeof commandLine !== "string") {
    return false;
  }
  const normalized = commandLine.toLowerCase();
  if (!normalized.includes("--user-data-dir=")) {
    return true;
  }
  return normalized.includes(userDataDir.toLowerCase());
}

function safeProcessId(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
