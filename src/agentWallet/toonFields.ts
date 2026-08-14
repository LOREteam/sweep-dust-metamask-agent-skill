import { SweepDustError } from "../domain/errors.js";

const maxToonBytes = 256 * 1024;
const maxToonLines = 4_096;
const maxToonFieldValueLength = 1_024;

export function parseUniqueToonFields(
  stdout: string,
  allowedFields: readonly string[],
): Record<string, string> {
  return parseUniqueToonFieldsAtScope(stdout, allowedFields);
}

export function parseUniqueToonDataFields(
  stdout: string,
  allowedFields: readonly string[],
): Record<string, string> {
  return parseUniqueToonFieldsAtScope(stdout, allowedFields, "data");
}

export function parseUniqueToonReadinessFields(
  stdout: string,
  allowedFields: readonly string[],
): Record<string, string> {
  try {
    return parseUniqueToonFields(stdout, allowedFields);
  } catch {
    return parseUniqueToonDataFields(stdout, allowedFields);
  }
}

function parseUniqueToonFieldsAtScope(
  stdout: string,
  allowedFields: readonly string[],
  parentField?: string,
): Record<string, string> {
  if (Buffer.byteLength(stdout, "utf8") > maxToonBytes) {
    throw toonParseError("output");
  }
  const lines = stdout.split(/\r?\n/u);
  if (lines.length > maxToonLines) {
    throw toonParseError("output");
  }

  const allowed = new Set(allowedFields);
  const fields: Record<string, string> = {};
  let parentCount = 0;
  let insideParent = parentField === undefined;
  for (const line of lines) {
    const separator = line.indexOf(":");
    if (separator === -1) {
      continue;
    }
    const rawKey = line.slice(0, separator);
    const key = rawKey.trim();
    if (parentField && rawKey === parentField) {
      parentCount += 1;
      if (parentCount !== 1 || line.slice(separator + 1).trim() !== "") {
        throw toonParseError(parentField);
      }
      insideParent = true;
      continue;
    }
    if (parentField && rawKey === key && insideParent) {
      insideParent = false;
    }
    if (!allowed.has(key)) {
      continue;
    }
    const expectedKey = parentField ? `  ${key}` : key;
    if (!insideParent || rawKey !== expectedKey) {
      throw toonParseError(key);
    }
    if (Object.hasOwn(fields, key)) {
      throw toonParseError(key);
    }
    const value = line.slice(separator + 1).trim();
    if (value.length > maxToonFieldValueLength) {
      throw toonParseError(key);
    }
    fields[key] = value;
  }
  if (parentField && parentCount !== 1) {
    throw toonParseError(parentField);
  }
  return fields;
}

function toonParseError(field: string): SweepDustError {
  return new SweepDustError(
    "MetaMask Agent Wallet output included ambiguous or excessive readiness fields",
    "AGENT_WALLET_PARSE_FAILED",
    { field },
  );
}
