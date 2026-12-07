import { SweepDustError } from "../domain/errors.js";
import { parseSkillSkipCategoryCounts } from "./skillSkipCategories.js";

const maxPublicPreviewAssetRows = 512;
const rawEvmAddressPattern = /0x[0-9a-fA-F]{40}/gu;
const forbiddenPreviewFields = new Set([
  "address",
  "calldata",
  "consentproof",
  "executionplanhash",
  "hashes",
  "pollingid",
  "pollingids",
  "previewhash",
  "previewintenttoken",
  "proof",
  "quotehandle",
  "quoteid",
  "quoteids",
  "raw",
  "rawcalldata",
  "sourceaddress",
  "sessionid",
  "sessiontoken",
  "token",
  "tokenaddress",
  "tokenregistryhash",
  "transactionhash",
  "txhash",
  "useraccount",
  "walletaddress",
]);
const publicPreviewTopLevelFields = [
  "skill",
  "summary",
  "advanced",
  "consent",
  "inventoryParity",
  "assets",
  "inventory",
  "refinement",
  "runtime",
] as const;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function formatSkillRuntimePreviewOutput(result: unknown): Record<string, unknown> {
  const response = requiredRecord(result, "Preview response");
  const summary = requiredRecord(response["summary"], "Preview summary");
  const consent = requiredRecord(response["consent"], "Preview consent binding");
  if (Object.keys(consent).length === 0) {
    throw incompleteReviewSurface("Preview consent binding is empty");
  }
  const previewIntent = requiredRecord(response["previewIntent"], "Preview review binding");
  if (
    previewIntent["binding"] !== "local-encrypted-preview-session" ||
    count(previewIntent["expiresAtUnixSeconds"]) === undefined
  ) {
    throw incompleteReviewSurface("Preview review binding is missing or invalid");
  }
  assertCompleteAssetReview(response["assets"]);

  const output: Record<string, unknown> = { mode: "preview" };
  for (const field of publicPreviewTopLevelFields) {
    if (response[field] !== undefined) {
      output[field] = cloneRedactedPreviewValue(response[field]);
    }
  }
  output.previewIntent = {
    expiresAtUnixSeconds: previewIntent["expiresAtUnixSeconds"],
    binding: previewIntent["binding"],
  };
  return output;
}

export function formatSkillRuntimePreviewSummaryOutput(result: unknown): Record<string, unknown> {
  const response = record(result);
  const summary = record(response?.["summary"]);
  const fees = record(summary?.["fees"]);
  const skippedByCategory = parseSkillSkipCategoryCounts(summary?.["skippedByCategory"]);
  const output: Record<string, unknown> = {
    mode: "preview-summary",
    reviewComplete: false,
    consentEligible: false,
    sweepMode: text(summary?.["sweepMode"]),
    executableOperations: count(summary?.["operationCount"]),
    skippedItems: count(summary?.["skippedCount"]),
    skippedGroups: count(summary?.["skippedGroups"]),
    ...(skippedByCategory ? { skippedByCategory } : {}),
    destination: text(summary?.["expectedResult"]),
    nextAction: "Run ordinary Preview and review its complete asset and consent binding before issuing consent.",
  };
  const estimatedTotalUsd = text(fees?.["estimatedTotalUsd"]);
  const maxAllowedPerOperationUsd = text(fees?.["maxAllowedPerOperationUsd"]);
  const serviceFeeUsd = text(fees?.["sweepDustServiceFeeUsd"]);
  if (estimatedTotalUsd !== undefined || maxAllowedPerOperationUsd !== undefined || serviceFeeUsd !== undefined) {
    output.fees = {
      ...(estimatedTotalUsd === undefined ? {} : { estimatedTotalUsd }),
      ...(maxAllowedPerOperationUsd === undefined ? {} : { maxAllowedPerOperationUsd }),
      ...(serviceFeeUsd === undefined ? {} : { serviceFeeUsd }),
    };
  }
  return output;
}

function assertCompleteAssetReview(value: unknown): void {
  const assets = requiredRecord(value, "Preview asset review");
  const totalCount = count(assets["totalCount"]);
  const displayedCount = count(assets["displayedCount"]);
  const hiddenCount = count(assets["hiddenCount"]);
  if (
    totalCount === undefined ||
    displayedCount !== totalCount ||
    hiddenCount !== 0 ||
    assets["truncated"] !== false ||
    totalCount > maxPublicPreviewAssetRows
  ) {
    throw incompleteReviewSurface("Preview asset review is incomplete");
  }
  const groups = assets["groups"];
  if (!Array.isArray(groups)) {
    throw incompleteReviewSurface("Preview asset groups are missing");
  }
  let rowCount = 0;
  for (const group of groups) {
    const rows = record(group)?.["assets"];
    if (!Array.isArray(rows)) {
      throw incompleteReviewSurface("Preview asset rows are missing");
    }
    rowCount += rows.length;
  }
  if (rowCount !== totalCount) {
    throw incompleteReviewSurface("Preview asset row count does not match the reviewed total");
  }
}

function cloneRedactedPreviewValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(rawEvmAddressPattern, "[redacted-address]");
  }
  if (Array.isArray(value)) {
    return value.map(cloneRedactedPreviewValue);
  }
  const source = record(value);
  if (!source) {
    return value;
  }
  const output: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(source)) {
    if (forbiddenPreviewFields.has(key.toLowerCase())) {
      continue;
    }
    output[key] = cloneRedactedPreviewValue(nested);
  }
  return output;
}

function requiredRecord(value: unknown, label: string): Record<string, unknown> {
  const parsed = record(value);
  if (!parsed) {
    throw incompleteReviewSurface(`${label} is missing`);
  }
  return parsed;
}

function incompleteReviewSurface(message: string): SweepDustError {
  return new SweepDustError(message, "INVARIANT_FAILED", {
    check: "complete_public_preview_review_surface",
  });
}
