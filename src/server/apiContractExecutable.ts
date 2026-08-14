import { apiContract } from "./apiContract.js";

type JsonObject = Record<string, unknown>;

const schemaDraft202012 = "https://json-schema.org/draft/2020-12/schema";
const executableContractId = "https://sweep-dust.local/api-contract.schema.json";

/**
 * Converts the public contract registry into a standalone Draft 2020-12 schema.
 * `optionalProperties` is a legacy registry annotation; executable schemas use
 * standard `properties` and `$defs` without weakening unknown-field checks.
 */
export function executableApiContractSchema(schemaName: string): JsonObject {
  const rawSchemas = apiContract.schemas as unknown as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(rawSchemas, schemaName)) {
    throw new Error("API contract references an unknown schema");
  }

  const definitions = normalizeSchemaValue(rawSchemas) as JsonObject;
  const previewRequest = definitions["previewSweepRequest"];
  const sweepSettings = definitions["sweepSettings"];
  if (isRecord(previewRequest) && isRecord(sweepSettings)) {
    previewRequest["properties"] = {
      ...recordOrEmpty(sweepSettings["properties"]),
      ...recordOrEmpty(previewRequest["properties"]),
    };
  }

  return {
    $schema: schemaDraft202012,
    $id: `${executableContractId}/${encodeURIComponent(schemaName)}`,
    $defs: definitions,
    $ref: `#/$defs/${escapeJsonPointerToken(schemaName)}`,
  };
}

export function apiContractSchemaNames(): string[] {
  return Object.keys(apiContract.schemas).sort();
}

function normalizeSchemaValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeSchemaValue(entry));
  }
  if (!isRecord(value)) {
    return value;
  }

  const normalized: JsonObject = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "optionalProperties" || key === "executionAuthority") {
      continue;
    }
    if (key === "$ref" && typeof entry === "string") {
      normalized[key] = entry.replace(/^#\/schemas\//u, "#/$defs/");
      continue;
    }
    normalized[key] = normalizeSchemaValue(entry);
  }

  const optionalProperties = normalizeSchemaValue(value["optionalProperties"]);
  if (isRecord(optionalProperties)) {
    normalized["properties"] = {
      ...recordOrEmpty(normalized["properties"]),
      ...optionalProperties,
    };
  }
  if (
    normalized["type"] === undefined
    && (
      normalized["properties"] !== undefined
      || normalized["required"] !== undefined
      || normalized["unevaluatedProperties"] !== undefined
    )
  ) {
    normalized["type"] = "object";
  }
  return normalized;
}

function recordOrEmpty(value: unknown): JsonObject {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeJsonPointerToken(value: string): string {
  return value.replace(/~/gu, "~0").replace(/\//gu, "~1");
}
