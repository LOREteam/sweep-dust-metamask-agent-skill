import { existsSync, writeFileSync } from "node:fs";

import {
  loadTokenRegistry,
  parseTokenRegistry,
} from "../config/tokenRegistry.js";
import { SweepDustError } from "../domain/errors.js";
import type { HexAddress, TokenMetadata } from "../domain/types.js";
import { readOperatorJsonArtifact } from "./operatorArtifact.js";

interface TokenCurationDraftCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

interface PrivateCandidateArtifact {
  ok: true;
  generatedAtUnixSeconds: number;
  tokenRegistryHash: string;
  candidateCount: number;
  candidates: PrivateCandidate[];
}

interface PrivateCandidate {
  chainId: number;
  token: HexAddress;
  symbol: string;
  decimals: number;
  discoveredInScenarioIds: string[];
}

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const safeSymbolPattern = /^[A-Za-z0-9._-]{1,32}$/;
const unsafeExecutionKeys = new Set([
  "authorizationList",
  "calldata",
  "calls",
  "data",
  "permit",
  "pollingId",
  "quoteId",
  "recipient",
  "spender",
  "target",
  "transaction",
  "transactionHash",
  "transactionRequest",
  "txHash",
  "userOp",
  "userOperation",
  "value",
]);

export function runTokenCurationDraftCli(input: TokenCurationDraftCliInput = {}): string {
  const argv = input.argv ?? process.argv;
  const env = input.env ?? process.env;
  const inputPath = stringArg(argv, "--input") ?? env["SWEEP_DUST_PRIVATE_CURATION_CANDIDATES_PATH"];
  if (!inputPath) {
    throw new SweepDustError("Token curation draft requires --input or SWEEP_DUST_PRIVATE_CURATION_CANDIDATES_PATH", "INVARIANT_FAILED");
  }

  const artifact = parsePrivateCandidateArtifact(readOperatorJsonArtifact(
    inputPath,
    "Private token curation candidate artifact",
  ));
  const outputPath = stringArg(argv, "--output") ?? env["SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH"];
  if (!outputPath) {
    throw new SweepDustError("Token curation draft requires --output or SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH", "INVARIANT_FAILED");
  }

  const existingTokens = loadExistingTokens(argv, env);
  const existingKeys = new Set(existingTokens.map((token) => `${token.chainId}:${token.token}`));
  const reviewedAt = stringArg(argv, "--reviewed-at") ?? new Date().toISOString().slice(0, 10);
  const reviewer = stringArg(argv, "--reviewer") ?? "local-curation-draft";
  const draft = artifact.candidates
    .filter((candidate) => !existingKeys.has(`${candidate.chainId}:${candidate.token}`))
    .map((candidate): TokenMetadata => ({
      chainId: candidate.chainId,
      token: candidate.token,
      symbol: candidate.symbol,
      decimals: candidate.decimals,
      riskLevel: "unknown",
      riskReasons: ["Private live-readonly curation candidate; not executable until safety review passes"],
      executableByDefault: false,
      governance: {
        reviewedAt,
        reviewer,
        evidence: [
          "Private live-readonly curation candidate; metadata only",
          `sourceRegistryHash:${artifact.tokenRegistryHash}`,
          `scenarioIds:${candidate.discoveredInScenarioIds.join(",")}`,
        ],
        rollbackTrigger: "Keep disabled or remove if token metadata, sellability, or safety evidence cannot be verified",
      },
    }))
    .sort((left, right) =>
      left.chainId - right.chainId ||
      left.symbol.localeCompare(right.symbol) ||
      left.token.localeCompare(right.token)
    );

  const parsedDraft = parseTokenRegistry(draft);
  writeFileSync(outputPath, `${JSON.stringify(parsedDraft, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  return JSON.stringify({
    ok: true,
    result: {
      inputCandidateCount: artifact.candidateCount,
      draftEntryCount: parsedDraft.length,
      skippedExistingCount: artifact.candidateCount - parsedDraft.length,
      outputWritten: true,
    },
  }, null, 2);
}

function loadExistingTokens(argv: string[], env: NodeJS.ProcessEnv): TokenMetadata[] {
  const registryPath = stringArg(argv, "--registry") ?? env["SWEEP_DUST_TOKEN_REGISTRY_PATH"];
  if (!registryPath || !existsSync(registryPath)) {
    return [];
  }
  return loadTokenRegistry(registryPath);
}

function parsePrivateCandidateArtifact(value: unknown): PrivateCandidateArtifact {
  rejectExecutionShapedFields(value);
  if (!isRecord(value) || value["ok"] !== true || !Array.isArray(value["candidates"])) {
    throw new SweepDustError("Invalid private curation candidate artifact", "INVARIANT_FAILED");
  }
  const tokenRegistryHash = value["tokenRegistryHash"];
  const generatedAtUnixSeconds = value["generatedAtUnixSeconds"];
  const candidateCount = value["candidateCount"];
  if (
    typeof tokenRegistryHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(tokenRegistryHash) ||
    typeof generatedAtUnixSeconds !== "number" ||
    !Number.isSafeInteger(generatedAtUnixSeconds) ||
    typeof candidateCount !== "number" ||
    !Number.isSafeInteger(candidateCount) ||
    candidateCount < 0
  ) {
    throw new SweepDustError("Invalid private curation candidate artifact metadata", "INVARIANT_FAILED");
  }
  const candidates = value["candidates"].map(parsePrivateCandidate);
  if (candidateCount !== candidates.length) {
    throw new SweepDustError("Private curation candidate count mismatch", "INVARIANT_FAILED");
  }
  return {
    ok: true,
    generatedAtUnixSeconds,
    tokenRegistryHash,
    candidateCount,
    candidates,
  };
}

function parsePrivateCandidate(value: unknown): PrivateCandidate {
  if (!isRecord(value)) {
    throw new SweepDustError("Invalid private curation candidate", "INVARIANT_FAILED");
  }
  const chainId = value["chainId"];
  const token = value["token"];
  const symbol = value["symbol"];
  const decimals = value["decimals"];
  const discoveredInScenarioIds = value["discoveredInScenarioIds"];
  if (
    typeof chainId !== "number" ||
    !Number.isSafeInteger(chainId) ||
    chainId <= 0 ||
    typeof token !== "string" ||
    !evmAddressPattern.test(token) ||
    typeof symbol !== "string" ||
    !safeSymbolPattern.test(symbol) ||
    typeof decimals !== "number" ||
    !Number.isSafeInteger(decimals) ||
    decimals < 0 ||
    decimals > 36 ||
    !Array.isArray(discoveredInScenarioIds) ||
    discoveredInScenarioIds.some((scenarioId) => typeof scenarioId !== "string" || !/^[A-Za-z0-9._:-]{1,96}$/.test(scenarioId))
  ) {
    throw new SweepDustError("Invalid private curation candidate", "INVARIANT_FAILED");
  }
  return {
    chainId,
    token: token.toLowerCase() as HexAddress,
    symbol,
    decimals,
    discoveredInScenarioIds: [...new Set(discoveredInScenarioIds)].sort(),
  };
}

function rejectExecutionShapedFields(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      rejectExecutionShapedFields(item);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (unsafeExecutionKeys.has(key)) {
      throw new SweepDustError("Private curation candidate artifact contains execution-shaped fields", "INVARIANT_FAILED");
    }
    rejectExecutionShapedFields(nested);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArg(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}
