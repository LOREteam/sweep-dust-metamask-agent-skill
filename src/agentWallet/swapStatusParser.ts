import { SweepDustError } from "../domain/errors.js";
import type { AgentWalletPendingRequest, HexData } from "../domain/types.js";

const swapStatuses = new Set<AgentWalletPendingRequest["status"]>([
  "PENDING",
  "AWAITING_MFA",
  "BROADCASTED",
  "APPROVED",
  "CONFIRMED",
  "REJECTED",
  "FAILED",
  "EXPIRED",
  "COMPLETED",
]);
const maxStatusOutputBytes = 256 * 1024;
const maxStatusOutputLines = 4_096;
const statusLinePattern = /^(?:status|requestStatus|swapStatus):[ \t]*([A-Za-z_]+)[ \t]*$/iu;
const nestedDataStatusLinePattern = /^ {2}(?:status|requestStatus|swapStatus):[ \t]*([A-Za-z_]+)[ \t]*$/iu;

export function parseSwapStatusState(swapStatusOutput: string): AgentWalletPendingRequest["status"] {
  const statuses = statusValuesAtReviewedScope(swapStatusOutput)
    .map((status) => status.toUpperCase())
    .map((status) =>
      status === "COMPLETE"
        ? "COMPLETED"
        : status === "SUBMITTED"
          ? "BROADCASTED"
          : status
    );
  const uniqueStatuses = [...new Set(statuses)];
  if (
    statuses.length === 0 ||
    uniqueStatuses.length !== 1 ||
    statuses.some((status) => !swapStatuses.has(status as AgentWalletPendingRequest["status"]))
  ) {
    throw new SweepDustError(
      "MetaMask Agent Wallet swap status output did not include one supported status",
      "AGENT_WALLET_PARSE_FAILED",
      { field: "status" },
    );
  }
  return uniqueStatuses[0] as AgentWalletPendingRequest["status"];
}

function statusValuesAtReviewedScope(output: string): string[] {
  if (Buffer.byteLength(output, "utf8") > maxStatusOutputBytes) {
    return [];
  }
  const lines = output.split(/\r?\n/u);
  if (lines.length > maxStatusOutputLines) {
    return [];
  }
  const rootStatuses = lines.flatMap((line) => statusLinePattern.exec(line)?.[1] ?? []);

  const dataStatuses: string[] = [];
  let dataSections = 0;
  let insideData = false;
  for (const line of lines) {
    if (line === "data:") {
      dataSections += 1;
      insideData = true;
      continue;
    }
    if (insideData && line.trim() && line === line.trimStart()) {
      insideData = false;
    }
    if (!insideData) {
      continue;
    }
    const match = nestedDataStatusLinePattern.exec(line);
    if (match?.[1]) {
      dataStatuses.push(match[1]);
    }
  }
  if (dataSections > 1) {
    return [];
  }
  return dataSections === 1 ? [...rootStatuses, ...dataStatuses] : rootStatuses;
}

export function parseTransactionHashes(swapStatusOutput: string): HexData[] {
  if (Buffer.byteLength(swapStatusOutput, "utf8") > maxStatusOutputBytes) {
    return [];
  }
  const lines = swapStatusOutput.split(/\r?\n/u);
  if (lines.length > maxStatusOutputLines) {
    return [];
  }
  const hashes: HexData[] = [];
  for (const match of swapStatusOutput.matchAll(
    /\b(?:txHash|transactionHash|hash):[ \t]*(0x[0-9a-fA-F]{64})\b/g,
  )) {
    hashes.push(match[1] as HexData);
  }
  return hashes;
}

export function addUniqueTransactionHashes(target: HexData[], swapStatusOutput: string): void {
  const seen = new Set(target);
  for (const hash of parseTransactionHashes(swapStatusOutput)) {
    if (!seen.has(hash)) {
      target.push(hash);
      seen.add(hash);
    }
  }
}
