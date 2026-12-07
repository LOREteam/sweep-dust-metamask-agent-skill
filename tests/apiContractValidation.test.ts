import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import { apiContract } from "../src/server/apiContract.js";
import { maxPreviewNaturalIntentLength } from "../src/intent/naturalPreviewIntent.js";
import {
  apiContractSchemaNames,
  executableApiContractSchema,
} from "../src/server/apiContractExecutable.js";
import {
  handleHttpRequest,
  parseSweepHttpRequest,
} from "../src/server/httpServer.js";

const baseSweepRequest = {
  sweepMode: "single-destination",
  sourceChainIds: [59144],
  destinationChainId: 59144,
  destinationToken: "native",
  destinationSymbol: "ETH",
  minDustUsdPerToken: "0.05",
  maxDustUsdPerToken: "5",
  minNetProfitUsd: "0",
  maxTotalSweepUsd: "20",
  maxGasAndFeesUsd: "3",
};

describe("executable Draft 2020-12 API contract", () => {
  it("resolves and compiles every published endpoint and schema reference", () => {
    const ajv = createAjv();
    const schemaNames = new Set(apiContractSchemaNames());

    for (const endpoint of Object.values(apiContract.endpoints)) {
      for (const schemaName of [
        "requestSchema" in endpoint ? endpoint.requestSchema : undefined,
        endpoint.responseSchema,
        "pathParamsSchema" in endpoint ? endpoint.pathParamsSchema : undefined,
      ]) {
        if (schemaName !== undefined) {
          expect(schemaNames.has(schemaName), `${endpoint.method} ${endpoint.path}: ${schemaName}`).toBe(true);
        }
      }
    }

    for (const schemaName of schemaNames) {
      expect(() => ajv.compile(executableApiContractSchema(schemaName)), schemaName).not.toThrow();
    }
  });

  it("validates representative real success and sanitized error responses", async () => {
    const health = await handleHttpRequest({
      method: "GET",
      path: "/health",
      body: undefined,
      tokenRegistry: [],
    });
    const missing = await handleHttpRequest({
      method: "GET",
      path: "/not-a-real-route",
      body: undefined,
      tokenRegistry: [],
    });

    expect(health.statusCode).toBe(200);
    expect(validate("healthResponse", JSON.parse(health.body))).toBe(true);
    expect(missing.statusCode).toBe(404);
    expect(validate("httpErrorResponse", JSON.parse(missing.body))).toBe(true);
  });

  it.each([
    ["single destination", baseSweepRequest, true],
    [
      "per-chain native",
      {
        ...baseSweepRequest,
        sweepMode: "per-chain-native",
        destinationChainId: undefined,
        destinationToken: undefined,
        destinationSymbol: undefined,
      },
      true,
    ],
    ["unknown field", { ...baseSweepRequest, unreviewedProviderPayload: true }, false],
    [
      "single destination without destination",
      {
        ...baseSweepRequest,
        destinationChainId: undefined,
        destinationToken: undefined,
        destinationSymbol: undefined,
      },
      false,
    ],
    [
      "per-chain native with destination",
      { ...baseSweepRequest, sweepMode: "per-chain-native" },
      false,
    ],
  ])("keeps Preview schema and runtime parser aligned for %s", (_label, request, accepted) => {
    const body = withoutUndefined(request as Record<string, unknown>);
    const schemaAccepted = validate("previewSweepRequest", body);
    const parserAccepted = parserAccepts(body);

    expect(schemaAccepted).toBe(accepted);
    expect(parserAccepted).toBe(accepted);
  });

  it("accepts natural Preview limits but rejects natural intent on execute surfaces", () => {
    const naturalPreview = {
      intent: "collect dust from all chains into Linea ETH",
      maxDustUsdPerToken: "75",
      maxFeePerOperationUsd: "0.25",
      maxSlippagePercent: "6",
    };
    expect(validate("previewSweepRequest", naturalPreview)).toBe(true);
    expect(parserAccepts(naturalPreview)).toBe(true);

    expect(validate("executeSweepRequest", {
      ...baseSweepRequest,
      intent: naturalPreview.intent,
      previewIntentToken: "p".repeat(32),
      consent: "EXECUTE_REAL_SWAPS",
    })).toBe(false);
  });

  it("aligns previewSweepRequest intent maxLength with maxPreviewNaturalIntentLength (500)", () => {
    const prefix = "collect dust from all chains into Linea ETH ";
    const validMaxIntent = prefix + "a".repeat(maxPreviewNaturalIntentLength - prefix.length);
    const overLimitIntent = `${validMaxIntent}a`;

    expect(maxPreviewNaturalIntentLength).toBe(500);
    expect(validate("previewSweepRequest", { intent: validMaxIntent })).toBe(true);
    expect(validate("previewSweepRequest", { intent: overLimitIntent })).toBe(false);
  });
});

function createAjv(): Ajv2020 {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictRequired: false,
    allowUnionTypes: true,
  });
  ajv.addKeyword({ keyword: "hardMaximumUsd", schemaType: "string" });
  return ajv;
}

function validate(schemaName: string, value: unknown): boolean {
  const validator: ValidateFunction = createAjv().compile(executableApiContractSchema(schemaName));
  return validator(value);
}

function parserAccepts(value: Record<string, unknown>): boolean {
  try {
    parseSweepHttpRequest("preview", value);
    return true;
  } catch {
    return false;
  }
}

function withoutUndefined(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}
