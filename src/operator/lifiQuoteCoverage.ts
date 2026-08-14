import { SweepDustError } from "../domain/errors.js";
import type { HexAddress } from "../domain/types.js";
import { fetchBoundedJson } from "../security/boundedHttp.js";

const nativeTokenAddress = "0x0000000000000000000000000000000000000000";
const defaultBaseUrl = "https://li.quest/";
const officialBaseUrl = new URL(defaultBaseUrl);
const maxCandidates = 100;

export interface LifiQuoteCoverageCandidate {
  chainId: number;
  token: HexAddress;
  amountRaw: string;
}

export interface LifiQuoteCoverageInput {
  userAddress: HexAddress;
  destinationChainId: number;
  candidates: LifiQuoteCoverageCandidate[];
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  concurrency?: number;
  fetch?: typeof fetch;
}

export interface LifiQuoteCoverageReport {
  provider: "lifi";
  execution: "quote-only";
  privacy: {
    sendsWalletAddress: true;
    sendsCandidateTokenAddresses: true;
    sendsCandidateRawAmounts: true;
    sendsTransactionData: false;
  };
  candidateCount: number;
  attemptedCount: number;
  routeAvailableCount: number;
  routeUnavailableCount: number;
  providerErrorCount: number;
  providerErrorCounts: {
    rateLimited: number;
    unavailable: number;
    invalidResponse: number;
  };
  skippedRawBalanceCount: number;
  apiKeyConfigured: boolean;
}

type CoverageOutcome = "available" | "unavailable" | "rate_limited" | "provider_unavailable" | "invalid_response";

export async function runLifiQuoteCoverage(input: LifiQuoteCoverageInput): Promise<LifiQuoteCoverageReport> {
  const candidates = uniqueCandidates(input.candidates);
  const baseUrl = safeHttpsBaseUrl(input.baseUrl ?? defaultBaseUrl);
  const usesNativeFetch = input.fetch === undefined;
  const officialOrigin = isExactOfficialBaseUrl(baseUrl);
  if (usesNativeFetch && !officialOrigin) {
    throw new SweepDustError(
      "Native LI.FI quote coverage fetch requires the exact reviewed provider origin",
      "INVARIANT_FAILED",
      { field: "baseUrl" },
    );
  }
  if (input.apiKey?.trim() && !officialOrigin) {
    throw new SweepDustError(
      "LI.FI API credentials may only be sent to the exact reviewed provider origin",
      "INVARIANT_FAILED",
      { field: "baseUrl" },
    );
  }
  const timeoutMs = boundedInteger(input.timeoutMs, 8_000, 1_000, 30_000);
  const concurrency = boundedInteger(input.concurrency, 2, 1, 4);
  const fetchFn = input.fetch ?? fetch;
  const validCandidates = candidates.filter((candidate) => isPositiveUint(candidate.amountRaw));
  const outcomes = await mapWithConcurrency(validCandidates, concurrency, async (candidate) => {
    try {
      const url = quoteUrl(baseUrl, input.userAddress, input.destinationChainId, candidate);
      const headers: Record<string, string> = { accept: "application/json" };
      if (input.apiKey?.trim()) {
        headers["x-lifi-api-key"] = input.apiKey.trim();
      }
      const { response, body } = await fetchBoundedJson(url, {
        method: "GET",
        headers,
        redirect: "error",
      }, {
        timeoutMs,
        fetchFn,
        maxBytes: 256 * 1024,
        maxRecords: 200,
        maxDepth: 20,
      });
      if (response.status === 429) {
        return "rate_limited" as const;
      }
      if (response.status >= 500) {
        return "provider_unavailable" as const;
      }
      return response.ok && isMatchingExecutableQuote(body, candidate, input.destinationChainId)
        ? "available" as const
        : "unavailable" as const;
    } catch (error) {
      return error instanceof SweepDustError ? "invalid_response" as const : "provider_unavailable" as const;
    }
  });

  return {
    provider: "lifi",
    execution: "quote-only",
    privacy: {
      sendsWalletAddress: true,
      sendsCandidateTokenAddresses: true,
      sendsCandidateRawAmounts: true,
      sendsTransactionData: false,
    },
    candidateCount: candidates.length,
    attemptedCount: validCandidates.length,
    routeAvailableCount: count(outcomes, "available"),
    routeUnavailableCount: count(outcomes, "unavailable"),
    providerErrorCount: count(outcomes, "rate_limited") + count(outcomes, "provider_unavailable") + count(outcomes, "invalid_response"),
    providerErrorCounts: {
      rateLimited: count(outcomes, "rate_limited"),
      unavailable: count(outcomes, "provider_unavailable"),
      invalidResponse: count(outcomes, "invalid_response"),
    },
    skippedRawBalanceCount: candidates.length - validCandidates.length,
    apiKeyConfigured: Boolean(input.apiKey?.trim()),
  };
}

function quoteUrl(
  baseUrl: URL,
  userAddress: HexAddress,
  destinationChainId: number,
  candidate: LifiQuoteCoverageCandidate,
): URL {
  const url = new URL("v1/quote", baseUrl);
  url.searchParams.set("fromChain", String(candidate.chainId));
  url.searchParams.set("toChain", String(destinationChainId));
  url.searchParams.set("fromToken", candidate.token);
  url.searchParams.set("toToken", nativeTokenAddress);
  url.searchParams.set("fromAmount", candidate.amountRaw);
  url.searchParams.set("fromAddress", userAddress);
  url.searchParams.set("toAddress", userAddress);
  return url;
}

function isMatchingExecutableQuote(
  value: unknown,
  candidate: LifiQuoteCoverageCandidate,
  destinationChainId: number,
): boolean {
  if (!isRecord(value) || !isRecord(value["action"]) || !isRecord(value["estimate"])) {
    return false;
  }
  const action = value["action"];
  const estimate = value["estimate"];
  return action["fromChainId"] === candidate.chainId &&
    action["toChainId"] === destinationChainId &&
    isPositiveUint(estimate["toAmount"]) &&
    isPositiveUint(estimate["toAmountMin"]);
}

function uniqueCandidates(candidates: LifiQuoteCoverageCandidate[]): LifiQuoteCoverageCandidate[] {
  if (candidates.length > maxCandidates) {
    throw new SweepDustError("LI.FI quote coverage candidate limit exceeded", "INVARIANT_FAILED", { maxCandidates });
  }
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    if (!Number.isSafeInteger(candidate.chainId) || candidate.chainId <= 0 || !isAddress(candidate.token)) {
      throw new SweepDustError("LI.FI quote coverage candidate is invalid", "INVARIANT_FAILED");
    }
    const key = `${candidate.chainId}:${candidate.token.toLowerCase()}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function safeHttpsBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new SweepDustError("LI.FI base URL is invalid", "INVARIANT_FAILED");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new SweepDustError("LI.FI base URL must be HTTPS without credentials, query, or fragment", "INVARIANT_FAILED");
  }
  return url.pathname.endsWith("/") ? url : new URL(`${url.pathname}/`, url);
}

function isExactOfficialBaseUrl(url: URL): boolean {
  return url.href === officialBaseUrl.href;
}

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < min || result > max) {
    throw new SweepDustError("LI.FI quote coverage limit is invalid", "INVARIANT_FAILED");
  }
  return result;
}

function isPositiveUint(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9][0-9]*)$/.test(value) && value !== "0";
}

function isAddress(value: string): value is HexAddress {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(outcomes: CoverageOutcome[], expected: CoverageOutcome): number {
  return outcomes.filter((outcome) => outcome === expected).length;
}

async function mapWithConcurrency<Input, Output>(
  values: Input[],
  concurrency: number,
  mapper: (value: Input) => Promise<Output>,
): Promise<Output[]> {
  const output = new Array<Output>(values.length);
  let next = 0;
  const worker = async () => {
    while (next < values.length) {
      const index = next;
      next += 1;
      output[index] = await mapper(values[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(values.length, concurrency) }, worker));
  return output;
}
