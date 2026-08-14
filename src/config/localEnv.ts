import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { readSafeDotenvFile } from "./safeDotenv.js";

export interface SecretDotenvFileDiagnostics {
  present: boolean;
  keyPresent: boolean;
  empty: boolean;
  configured: boolean;
  parseable?: boolean;
  lineNumber?: number;
  assignmentCount?: number;
  emptyLineNumbers?: number[];
  configuredLineNumbers?: number[];
}

export interface SecretEnvSlotDiagnostics {
  present: boolean;
  empty: boolean;
  configured: boolean;
}

export interface SecretEnvSourceDiagnostics {
  process: SecretEnvSlotDiagnostics;
  dotenv: SecretDotenvFileDiagnostics;
  effectiveSource: "process" | "dotenv" | "none";
}

export interface SecretEnvResolution {
  value?: string;
  source?: "process" | "dotenv";
  dotenvFile: SecretDotenvFileDiagnostics;
  sourceDiagnostics: SecretEnvSourceDiagnostics;
}

export interface RedactedEnvKeyDiagnostics {
  key: string;
  process: SecretEnvSlotDiagnostics;
  dotenv: SecretDotenvFileDiagnostics;
  effectiveSource: "process" | "dotenv" | "none";
  windowsScopes?: Record<WindowsEnvScope, SecretEnvSlotDiagnostics>;
}

export interface RedactedEnvDiagnosticsReport {
  cwd: string;
  dotenv: {
    present: boolean;
    parseable: boolean;
  };
  keys: RedactedEnvKeyDiagnostics[];
}

export type WindowsEnvScope = "Process" | "User" | "Machine";
const windowsEnvDiagnosticChildAllowlist = new Set([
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

export function windowsEnvDiagnosticChildEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => windowsEnvDiagnosticChildAllowlist.has(key.toUpperCase())),
  );
}

export interface RedactedEnvDiagnosticsOptions {
  includeWindowsScopes?: boolean;
  platform?: NodeJS.Platform;
  windowsEnvReader?: (key: string, scope: WindowsEnvScope) => string | null | undefined;
}

export function buildRedactedEnvDiagnostics(
  keys: string[],
  env: NodeJS.ProcessEnv = process.env,
  options: RedactedEnvDiagnosticsOptions = {},
): RedactedEnvDiagnosticsReport {
  const dotenvFile = readDotenvFile();
  return {
    cwd: process.cwd(),
    dotenv: {
      present: dotenvFile.exists,
      parseable: dotenvFile.exists ? Boolean(dotenvFile.values) : false,
    },
    keys: keys.map((key) => {
      const sourceDiagnostics = resolveSecretEnvValue(env, key).sourceDiagnostics;
      return {
        key,
        process: sourceDiagnostics.process,
        dotenv: sourceDiagnostics.dotenv,
        effectiveSource: sourceDiagnostics.effectiveSource,
        ...windowsScopesDiagnostics(key, options),
      };
    }),
  };
}

export function resolveSecretEnvValue(
  env: NodeJS.ProcessEnv,
  key: string,
): SecretEnvResolution {
  const processSlot = processSlotDiagnostics(env, key);
  const dotenvFile = dotenvKeyDiagnostics(key);
  const rawProcessValue = env[key]?.trim();
  if (rawProcessValue) {
    return {
      value: rawProcessValue,
      source: "process",
      dotenvFile,
      sourceDiagnostics: {
        process: processSlot,
        dotenv: dotenvFile,
        effectiveSource: "process",
      },
    };
  }

  const rawDotenvValue = readDotenvKey(key)?.trim();
  if (rawDotenvValue) {
    return {
      value: rawDotenvValue,
      source: "dotenv",
      dotenvFile,
      sourceDiagnostics: {
        process: processSlot,
        dotenv: dotenvFile,
        effectiveSource: "dotenv",
      },
    };
  }

  return {
    dotenvFile,
    sourceDiagnostics: {
      process: processSlot,
      dotenv: dotenvFile,
      effectiveSource: "none",
    },
  };
}

export function dotenvKeyDiagnostics(key: string): SecretDotenvFileDiagnostics {
  const parsed = readDotenvFile();
  if (!parsed.exists) {
    return {
      present: false,
      keyPresent: false,
      empty: false,
      configured: false,
    };
  }
  if (!parsed.values) {
    return {
      present: true,
      keyPresent: false,
      empty: false,
      configured: false,
      parseable: false,
    };
  }

  const assignments = dotenvKeyAssignments(key);
  const keyPresent = Object.prototype.hasOwnProperty.call(parsed.values, key);
  const value = keyPresent ? parsed.values[key]?.trim() ?? "" : "";
  const lineNumber = keyPresent ? effectiveDotenvLineNumber(assignments, value.length > 0) : undefined;
  return {
    present: true,
    keyPresent,
    empty: keyPresent && value.length === 0,
    configured: keyPresent && value.length > 0,
    ...(lineNumber === undefined ? {} : { lineNumber }),
    ...duplicateDotenvAssignmentDiagnostics(assignments),
  };
}

function processSlotDiagnostics(env: NodeJS.ProcessEnv, key: string): SecretEnvSlotDiagnostics {
  const present = Object.prototype.hasOwnProperty.call(env, key);
  const value = env[key]?.trim() ?? "";
  return {
    present,
    empty: present && value.length === 0,
    configured: present && value.length > 0,
  };
}

function windowsScopesDiagnostics(
  key: string,
  options: RedactedEnvDiagnosticsOptions,
): { windowsScopes?: Record<WindowsEnvScope, SecretEnvSlotDiagnostics> } {
  if (!options.includeWindowsScopes || (options.platform ?? process.platform) !== "win32") {
    return {};
  }
  const read = options.windowsEnvReader ?? defaultWindowsEnvReader;
  return {
    windowsScopes: {
      Process: scopedSlotDiagnostics(read(key, "Process")),
      User: scopedSlotDiagnostics(read(key, "User")),
      Machine: scopedSlotDiagnostics(read(key, "Machine")),
    },
  };
}

function defaultWindowsEnvReader(key: string, scope: WindowsEnvScope): string | null | undefined {
  if (!/^[A-Z0-9_]+$/.test(key)) {
    return undefined;
  }
  if (scope === "Process") {
    // The parent process is already reported directly; never forward its secret slot to PowerShell.
    return undefined;
  }
  const command = [
    `$v=[Environment]::GetEnvironmentVariable('${key}','${scope}')`,
    "if ($null -eq $v) { 'missing' } elseif ([string]::IsNullOrWhiteSpace($v)) { 'empty' } else { 'configured' }",
  ].join("; ");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-Command", command], {
    encoding: "utf8",
    env: windowsEnvDiagnosticChildEnv(),
    windowsHide: true,
  });
  if (result.status !== 0) {
    return undefined;
  }
  const status = result.stdout.trim();
  if (status === "configured") {
    return "configured";
  }
  if (status === "empty") {
    return "";
  }
  return undefined;
}

function scopedSlotDiagnostics(rawValue: string | null | undefined): SecretEnvSlotDiagnostics {
  const present = rawValue !== undefined && rawValue !== null;
  const value = rawValue?.trim() ?? "";
  return {
    present,
    empty: present && value.length === 0,
    configured: present && value.length > 0,
  };
}

function readDotenvKey(key: string): string | undefined {
  return readDotenvFile().values?.[key];
}

function readDotenvFile(): { exists: false; values?: undefined } | { exists: true; values?: Record<string, string> } {
  try {
    const file = readSafeDotenvFile();
    return file.exists ? { exists: true, values: file.values } : { exists: false };
  } catch {
    return { exists: true };
  }
}

interface DotenvKeyAssignment {
  lineNumber: number;
  empty: boolean;
}

function dotenvKeyAssignments(key: string): DotenvKeyAssignment[] {
  try {
    const file = readSafeDotenvFile();
    if (!file.exists) {
      return [];
    }
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const keyPattern = new RegExp(`^\\s*(?:export\\s+)?${escapedKey}\\s*=`);
    const lines = file.raw.split(/\r?\n/);
    return lines.flatMap((line, index) => {
      if (!keyPattern.test(line)) {
        return [];
      }
      const separatorIndex = line.indexOf("=");
      const rawValue = separatorIndex === -1 ? "" : line.slice(separatorIndex + 1).trim();
      return [{
        lineNumber: index + 1,
        empty: rawValue.length === 0,
      }];
    });
  } catch {
    return [];
  }
}

function effectiveDotenvLineNumber(assignments: DotenvKeyAssignment[], configured: boolean): number | undefined {
  if (assignments.length === 0) {
    return undefined;
  }
  if (configured) {
    const configuredAssignments = assignments.filter((assignment) => !assignment.empty);
    return configuredAssignments.at(-1)?.lineNumber ?? assignments.at(-1)?.lineNumber;
  }
  return assignments[0]?.lineNumber;
}

function duplicateDotenvAssignmentDiagnostics(
  assignments: DotenvKeyAssignment[],
): Pick<SecretDotenvFileDiagnostics, "assignmentCount" | "emptyLineNumbers" | "configuredLineNumbers"> {
  if (assignments.length <= 1) {
    return {};
  }
  return {
    assignmentCount: assignments.length,
    emptyLineNumbers: assignments.filter((assignment) => assignment.empty).map((assignment) => assignment.lineNumber),
    configuredLineNumbers: assignments.filter((assignment) => !assignment.empty).map((assignment) => assignment.lineNumber),
  };
}
