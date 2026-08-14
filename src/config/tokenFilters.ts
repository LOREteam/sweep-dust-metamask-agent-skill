import { SweepDustError } from "../domain/errors.js";
import type { HexAddress, TokenFilter } from "../domain/types.js";
import { assertSupportedChainId } from "./supportedChains.js";

const tokenFilterPattern = /^(\d+):(0x[0-9a-fA-F]{40})$/;
export const NATIVE_TOKEN_FILTER_ADDRESS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as const;

export function parseTokenFilterList(value: string | undefined, field: string): TokenFilter[] {
  if (!value) {
    return [];
  }
  return normalizeTokenFilters(
    value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
    field,
  );
}

export function normalizeTokenFilters(values: string[], field: string): TokenFilter[] {
  const filters: TokenFilter[] = [];
  const seen = new Set<string>();

  for (const value of values) {
    const match = tokenFilterPattern.exec(value);
    if (!match) {
      throw invalidTokenFilter(field, value);
    }

    const chainId = Number(match[1]);
    if (!Number.isSafeInteger(chainId) || chainId <= 0) {
      throw invalidTokenFilter(field, value);
    }
    assertSupportedChainId(chainId, field);

    const rawToken = match[2];
    if (!rawToken) {
      throw invalidTokenFilter(field, value);
    }
    const token = rawToken.toLowerCase() as HexAddress;
    const key = tokenFilterKey({ chainId, token });
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    filters.push({ chainId, token });
  }

  return filters;
}

export function tokenFilterKey(filter: TokenFilter): string {
  return `${filter.chainId}:${filter.token.toLowerCase()}`;
}

function invalidTokenFilter(field: string, value: string): SweepDustError {
  return new SweepDustError(
    "Invalid token filter; expected chainId:0xTokenAddress",
    "INVARIANT_FAILED",
    { field, value },
  );
}
