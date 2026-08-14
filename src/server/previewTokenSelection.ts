import { randomUUID } from "node:crypto";
import { NATIVE_TOKEN_FILTER_ADDRESS } from "../config/tokenFilters.js";
import { SweepDustError } from "../domain/errors.js";
import type { SweepPlan, TokenFilter } from "../domain/types.js";
import { publicTokenFingerprint } from "../security/publicIdentifier.js";

export interface PreviewTokenSelectionItem {
  id: string;
  chainId: number;
  assetKind: "erc20" | "native";
  tokenFingerprint: string;
  symbol: string;
  amountHuman: string;
  valueUsd: string;
  admission: "AUTO_ELIGIBLE";
  selected: true;
}

export interface PreviewTokenSelection {
  selectionContextId: string;
  expiresAtUnixSeconds: number;
  tokens: PreviewTokenSelectionItem[];
}

interface PreviewTokenSelectionRecord {
  scopeKey: string;
  expiresAt: number;
  filtersById: Map<string, TokenFilter>;
  invalidatesRetainedPreviewKey?: string;
}

export interface CreatePreviewTokenSelectionInput {
  plan: SweepPlan;
  scopeKey: string;
  expiresAt: number;
  invalidatesRetainedPreviewKey?: string;
}

export interface ResolvePreviewTokenSelectionInput {
  selectionContextId: string;
  selectedTokenIds: string[];
  scopeKey: string;
  now?: number;
}

export interface ResolvedPreviewTokenSelection {
  filters: TokenFilter[];
  invalidatesRetainedPreviewKey?: string;
}

/** Keeps token addresses private while a user narrows one read-only preview. */
export class PreviewTokenSelectionStore {
  private readonly records = new Map<string, PreviewTokenSelectionRecord>();

  public constructor(private readonly maxRecords = 50) {}

  public create(input: CreatePreviewTokenSelectionInput): PreviewTokenSelection {
    this.prune(Date.now());
    while (this.records.size >= this.maxRecords) {
      const oldest = this.records.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.records.delete(oldest);
    }

    const filtersById = new Map<string, TokenFilter>();
    const tokens: PreviewTokenSelectionItem[] = [];
    const seen = new Set<string>();

    for (const step of input.plan.steps) {
      if (step.type !== "swap" && step.type !== "bridge" && step.type !== "native_bridge") {
        continue;
      }

      const selectable = step.type === "native_bridge"
        ? {
          chainId: step.sourceChainId,
          assetKind: "native" as const,
          token: NATIVE_TOKEN_FILTER_ADDRESS,
          symbol: step.fromSymbol,
          amountHuman: step.amountHuman,
          valueUsd: step.estimatedUsdValue,
        }
        : {
          chainId: step.balance.chainId,
          assetKind: "erc20" as const,
          token: step.balance.token,
          symbol: step.balance.symbol,
          amountHuman: step.balance.humanAmount,
          valueUsd: step.balance.usdValue,
        };
      const dedupeKey = `${selectable.chainId}:${selectable.token}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);

      const id = `selection-token-${randomUUID()}`;
      filtersById.set(id, { chainId: selectable.chainId, token: selectable.token });
      tokens.push({
        id,
        chainId: selectable.chainId,
        assetKind: selectable.assetKind,
        tokenFingerprint: publicTokenFingerprint(selectable.chainId, selectable.token),
        symbol: selectable.symbol,
        amountHuman: selectable.amountHuman,
        valueUsd: selectable.valueUsd,
        admission: "AUTO_ELIGIBLE",
        selected: true,
      });
    }

    const selectionContextId = `selection-${randomUUID()}`;
    this.records.set(selectionContextId, {
      scopeKey: input.scopeKey,
      expiresAt: input.expiresAt,
      filtersById,
      ...(input.invalidatesRetainedPreviewKey ? {
        invalidatesRetainedPreviewKey: input.invalidatesRetainedPreviewKey,
      } : {}),
    });

    return {
      selectionContextId,
      expiresAtUnixSeconds: Math.floor(input.expiresAt / 1000),
      tokens,
    };
  }

  public resolve(input: ResolvePreviewTokenSelectionInput): TokenFilter[] {
    return this.resolveWithMetadata(input).filters;
  }

  public resolveWithMetadata(input: ResolvePreviewTokenSelectionInput): ResolvedPreviewTokenSelection {
    const now = input.now ?? Date.now();
    this.prune(now);
    const record = this.records.get(input.selectionContextId);
    if (!record || record.scopeKey !== input.scopeKey || record.expiresAt <= now) {
      throw new SweepDustError("Preview token selection is unavailable. Create a fresh Preview.", "PREVIEW_INTENT_INVALID");
    }

    const selectedIds = [...new Set(input.selectedTokenIds)];
    if (selectedIds.length === 0) {
      throw new SweepDustError("Select at least one token, then create a fresh Preview.", "INVARIANT_FAILED");
    }

    const filters: TokenFilter[] = [];
    for (const id of selectedIds) {
      const filter = record.filtersById.get(id);
      if (!filter) {
        throw new SweepDustError("Preview token selection is unavailable. Create a fresh Preview.", "PREVIEW_INTENT_INVALID");
      }
      filters.push(filter);
    }
    this.records.delete(input.selectionContextId);
    return {
      filters,
      ...(record.invalidatesRetainedPreviewKey ? {
        invalidatesRetainedPreviewKey: record.invalidatesRetainedPreviewKey,
      } : {}),
    };
  }

  private prune(now: number): void {
    for (const [id, record] of this.records) {
      if (record.expiresAt <= now) {
        this.records.delete(id);
      }
    }
  }
}
