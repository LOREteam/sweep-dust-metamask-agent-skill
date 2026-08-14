import { isIP } from "node:net";

import { SweepDustError } from "../domain/errors.js";

export interface BoundedHttpOptions {
  maxBytes?: number;
  maxRecords?: number;
  maxDepth?: number;
  maxNumericLength?: number;
}

export interface TextResponseLike {
  body?: ReadableStream<Uint8Array> | null;
  text?: () => Promise<string>;
  json?: () => Promise<unknown>;
}

const defaults = {
  maxBytes: 1_048_576,
  maxRecords: 2_000,
  maxDepth: 32,
  maxNumericLength: 128,
};

export function assertPublicHttpsUrl(value: string | URL, label = "External provider URL"): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new SweepDustError(`${label} is invalid`, "INVARIANT_FAILED", { field: "url" });
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new SweepDustError(
      `${label} must be HTTPS without credentials, query, or fragment`,
      "INVARIANT_FAILED",
      { field: "url" },
    );
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
  if (!isPublicHostname(hostname)) {
    throw new SweepDustError(`${label} must use a public host`, "INVARIANT_FAILED", { field: "url" });
  }
  return url;
}

export async function readBoundedJsonResponse(
  response: TextResponseLike,
  options: BoundedHttpOptions = {},
): Promise<unknown> {
  if (!response.body && !response.text && response.json) {
    const parsed = await response.json();
    assertBoundedJsonValue(parsed, options);
    return parsed;
  }
  const text = await readBoundedTextResponse(response, options);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SweepDustError("External provider returned malformed JSON", "INVARIANT_FAILED");
  }
  assertBoundedJsonValue(parsed, options);
  return parsed;
}

export async function readBoundedTextResponse(
  response: TextResponseLike,
  options: BoundedHttpOptions = {},
): Promise<string> {
  const maxBytes = positiveLimit(options.maxBytes, defaults.maxBytes);
  if (!response.body) {
    if (!response.text) {
      throw new SweepDustError("External provider response body is unreadable", "INVARIANT_FAILED");
    }
    const text = await response.text();
    assertTextBytes(text, maxBytes);
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let totalBytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new SweepDustError("External provider response exceeded the body limit", "INVARIANT_FAILED", {
          maxBytes,
        });
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

export function assertBoundedJsonValue(value: unknown, options: BoundedHttpOptions = {}): void {
  const maxRecords = positiveLimit(options.maxRecords, defaults.maxRecords);
  const maxDepth = positiveLimit(options.maxDepth, defaults.maxDepth);
  const maxNumericLength = positiveLimit(options.maxNumericLength, defaults.maxNumericLength);
  let records = 0;

  const visit = (item: unknown, depth: number): void => {
    if (depth > maxDepth) {
      throw new SweepDustError("External provider response exceeded the nesting limit", "INVARIANT_FAILED", {
        maxDepth,
      });
    }
    if (typeof item === "string" && /^[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i.test(item) && item.length > maxNumericLength) {
      throw new SweepDustError("External provider numeric field exceeded the length limit", "INVARIANT_FAILED", {
        maxNumericLength,
      });
    }
    if (Array.isArray(item)) {
      records += item.length;
      if (records > maxRecords) {
        throw new SweepDustError("External provider response exceeded the record limit", "INVARIANT_FAILED", {
          maxRecords,
        });
      }
      for (const nested of item) {
        visit(nested, depth + 1);
      }
      return;
    }
    if (typeof item === "object" && item !== null) {
      records += 1;
      if (records > maxRecords) {
        throw new SweepDustError("External provider response exceeded the record limit", "INVARIANT_FAILED", {
          maxRecords,
        });
      }
      for (const nested of Object.values(item)) {
        visit(nested, depth + 1);
      }
    }
  };

  visit(value, 0);
}

export async function fetchBoundedJson(
  url: string | URL,
  init: RequestInit = {},
  options: BoundedHttpOptions & { timeoutMs?: number; fetchFn?: typeof fetch } = {},
): Promise<{ response: Response; body: unknown }> {
  const controller = new AbortController();
  const timeoutMs = positiveLimit(options.timeoutMs, 15_000);
  const abortFromCaller = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) {
    abortFromCaller();
  } else {
    init.signal?.addEventListener("abort", abortFromCaller, { once: true });
  }
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await (options.fetchFn ?? fetch)(url, { ...init, redirect: "error", signal: controller.signal });
    return { response, body: await readBoundedJsonResponse(response, options) };
  } finally {
    clearTimeout(timeout);
    init.signal?.removeEventListener("abort", abortFromCaller);
  }
}

function assertTextBytes(text: string, maxBytes: number): void {
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new SweepDustError("External provider response exceeded the body limit", "INVARIANT_FAILED", {
      maxBytes,
    });
  }
}

function positiveLimit(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : fallback;
}

function isPublicHostname(hostname: string): boolean {
  if (
    !hostname || hostname === "localhost" || hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") || hostname.endsWith(".internal") || hostname.endsWith(".home.arpa")
  ) {
    return false;
  }
  const ipVersion = isIP(hostname);
  if (ipVersion === 4) return isPublicIpv4(hostname);
  if (ipVersion === 6) return isPublicIpv6(hostname);
  return hostname.includes(".");
}

function isPublicIpv4(hostname: string): boolean {
  const octets = hostname.split(".").map(Number);
  const [first = -1, second = -1, third = -1] = octets;
  return octets.length === 4 && first > 0 && first < 224 &&
    first !== 10 && first !== 127 &&
    !(first === 100 && second >= 64 && second <= 127) &&
    !(first === 169 && second === 254) &&
    !(first === 172 && second >= 16 && second <= 31) &&
    !(first === 192 && (second === 0 || second === 168)) &&
    !(first === 198 && (second === 18 || second === 19 || (second === 51 && third === 100))) &&
    !(first === 203 && second === 0 && third === 113);
}

function isPublicIpv6(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  const mappedIpv4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(normalized)?.[1];
  if (mappedIpv4) return isPublicIpv4(mappedIpv4);
  return normalized !== "::" && normalized !== "::1" &&
    !normalized.startsWith("fc") && !normalized.startsWith("fd") &&
    !/^fe[89ab]/u.test(normalized) && !normalized.startsWith("ff") &&
    !normalized.startsWith("2001:db8:");
}
