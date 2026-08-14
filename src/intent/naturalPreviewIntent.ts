import { wordlist as czechBip39Wordlist } from "@scure/bip39/wordlists/czech";
import { wordlist as englishBip39Wordlist } from "@scure/bip39/wordlists/english";
import { wordlist as frenchBip39Wordlist } from "@scure/bip39/wordlists/french";
import { wordlist as italianBip39Wordlist } from "@scure/bip39/wordlists/italian";
import { wordlist as japaneseBip39Wordlist } from "@scure/bip39/wordlists/japanese";
import { wordlist as koreanBip39Wordlist } from "@scure/bip39/wordlists/korean";
import { wordlist as portugueseBip39Wordlist } from "@scure/bip39/wordlists/portuguese";
import { wordlist as simplifiedChineseBip39Wordlist } from "@scure/bip39/wordlists/simplified-chinese";
import { wordlist as spanishBip39Wordlist } from "@scure/bip39/wordlists/spanish";
import { wordlist as traditionalChineseBip39Wordlist } from "@scure/bip39/wordlists/traditional-chinese";

import { SUPPORTED_CHAINS } from "../config/chains.js";
import { SweepDustError } from "../domain/errors.js";
import { containsUnsafeLogText } from "../security/redaction.js";

export const previewNaturalIntentArgument = "--intent";
export const maxPreviewNaturalIntentLength = 280;
const bip39MnemonicWordCounts = [12, 15, 18, 21, 24] as const;
const bip39Wordlists = [
  czechBip39Wordlist,
  englishBip39Wordlist,
  frenchBip39Wordlist,
  italianBip39Wordlist,
  japaneseBip39Wordlist,
  koreanBip39Wordlist,
  portugueseBip39Wordlist,
  simplifiedChineseBip39Wordlist,
  spanishBip39Wordlist,
  traditionalChineseBip39Wordlist,
] as const;
const bip39WordSets = bip39Wordlists.map(
  (wordlist) => new Set(wordlist.map((word) => word.normalize("NFKD").toLowerCase())),
);

export function previewArgumentsFromNaturalIntent(
  intent: string,
  explicitArguments: string[],
): string[] {
  if (containsUnsafeLogText(intent) || looksLikeMnemonicPhrase(intent)) {
    throw new SweepDustError("Natural Preview intent must not contain wallet credentials", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "credential_like_intent",
    });
  }
  const lower = intent.trim().toLowerCase();
  if (!lower) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "empty_intent",
    });
  }

  const nativeIntent = /\b(?:native|gas tokens?|gas coins?)\b/u.test(lower) || /натив|газов(?:ые|ую|ых)?\s+монет/u.test(lower);
  const destinationMatches = destinationChainIdsFromNaturalIntent(lower);
  const leaveInPlaceIntent = /\b(?:leave|keep|stay)\b[\s\S]{0,24}?\b(?:place|source|network|chain)\b/u.test(lower)
    || lower.includes("на месте")
    || lower.includes("оставь");
  const explicitNativeTokenConversionIntent =
    /\b(?:native tokens?|native coins?|gas tokens?)\b|нативк|нативн(?:ые|ую|ых)?\s+монет|газов(?:ые|ую|ых)?\s+монет/u
      .test(lower);
  const perChainNative = /\b(per[-\s]?chain|each chain|each network|source chain|source network)\b/u.test(lower)
    && nativeIntent
    || lower.includes("кажд") && nativeIntent
    || lower.includes("по сет") && nativeIntent
    || leaveInPlaceIntent && nativeIntent
    || destinationMatches.length === 0 && nativeIntent && explicitNativeTokenConversionIntent;
  const sourceChainSelection = sourceChainSelectionFromNaturalIntent(lower);
  if (perChainNative && destinationMatches.length > 0) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "per_chain_native_with_destination",
    });
  }

  const intentArguments = perChainNative
    ? ["--sweep-mode", "per-chain-native", "--source-chains", sourceChainSelection]
    : singleDestinationArguments(destinationMatches, sourceChainSelection);
  intentArguments.push(...settingsArgumentsFromNaturalIntent(lower));
  return nonConflictingNaturalIntentArguments(intentArguments, explicitArguments);
}

function looksLikeMnemonicPhrase(value: string): boolean {
  const words = value.normalize("NFKD").toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
  for (const wordSet of bip39WordSets) {
    for (const wordCount of bip39MnemonicWordCounts) {
      for (let start = 0; start + wordCount <= words.length; start += 1) {
        if (words.slice(start, start + wordCount).every((word) => wordSet.has(word))) {
          return true;
        }
      }
    }
  }
  return false;
}

function singleDestinationArguments(destinationChainIds: number[], sourceChainSelection: string): string[] {
  if (destinationChainIds.length !== 1) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: destinationChainIds.length === 0 ? "missing_destination_chain" : "multiple_destination_chains",
    });
  }
  const chain = SUPPORTED_CHAINS.find((candidate) => candidate.chainId === destinationChainIds[0]);
  if (!chain) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "unsupported_destination_chain",
    });
  }
  return [
    "--sweep-mode", "single-destination",
    "--source-chains", sourceChainSelection,
    "--destination-chain", String(chain.chainId),
    "--destination-symbol", chain.nativeTokenSymbol,
  ];
}

function nonConflictingNaturalIntentArguments(intentArguments: string[], explicitArguments: string[]): string[] {
  const merged: string[] = [];
  for (let index = 0; index < intentArguments.length; index += 2) {
    const flag = intentArguments[index]!;
    const value = intentArguments[index + 1]!;
    const explicitIndex = explicitArguments.indexOf(flag);
    if (explicitIndex < 0) {
      merged.push(flag, value);
      continue;
    }
    if (explicitArguments[explicitIndex + 1] !== value) {
      throw new SweepDustError("Skill intent conflicts with explicit Preview argument", "INVARIANT_FAILED", {
        field: flag,
      });
    }
  }
  return merged;
}

function settingsArgumentsFromNaturalIntent(lowerIntent: string): string[] {
  const settings: string[] = [];
  let maxDustUsd = naturalUsdAmountNear(
    lowerIntent,
    /\b(?:dust|token|tokens|coin|coins|asset|assets)\b|пыл|токен|токены|монет|монеты/u,
    "dust",
  );
  maxDustUsd ??= naturalUsdAmountNear(
    lowerIntent,
    /\b(?:junk|trash)\b|\u043c\u0443\u0441\u043e\u0440|\u0445\u043b\u0430\u043c/u,
    "dust",
  );
  if (maxDustUsd !== undefined) {
    settings.push("--max-dust-usd", maxDustUsd);
  }

  const maxFeeUsd = naturalUsdAmountNear(
    lowerIntent,
    /\b(?:fee|fees|gas|commission|cost)\b|комисс|газ/u,
    "fee",
  );
  if (maxFeeUsd !== undefined) {
    settings.push("--max-fee-per-operation-usd", maxFeeUsd);
  }

  const maxSlippagePercent = naturalPercentNear(
    lowerIntent,
    /\b(?:slippage|price impact)\b|слип|проскальз/u,
  );
  if (maxSlippagePercent !== undefined) {
    settings.push("--max-slippage-percent", maxSlippagePercent);
  }
  if (allowsUneconomicSwaps(lowerIntent)) {
    settings.push("--allow-uneconomic-swaps", "true");
  }
  return settings;
}

function allowsUneconomicSwaps(lowerIntent: string): boolean {
  return /\b(?:swap|sweep|convert|clean|cleanup|dust|junk|trash)\b[\s\S]{0,48}\b(?:anyway|even if fees exceed|not profitable|cleanup over profit)\b/u.test(lowerIntent)
    || /\b(?:anyway|even if fees exceed|not profitable|cleanup over profit)\b[\s\S]{0,48}\b(?:swap|sweep|convert|clean|cleanup|dust|junk|trash)\b/u.test(lowerIntent)
    || /(?:свап|обмен|конверт|собер|пыл|мусор|хлам)[\s\S]{0,64}(?:все равно|всё равно|даже если|невыгод|без прибыли|комисс[\s\S]{0,16}(?:больше|выше))/u.test(lowerIntent)
    || /(?:все равно|всё равно|даже если|невыгод|без прибыли|комисс[\s\S]{0,16}(?:больше|выше))[\s\S]{0,64}(?:свап|обмен|конверт|собер|пыл|мусор|хлам)/u.test(lowerIntent);
}

function naturalUsdAmountNear(
  lowerIntent: string,
  keywordPattern: RegExp,
  kind: "dust" | "fee",
): string | undefined {
  const amount = /(?:\$|usd\s*)?(\d{1,6}(?:[.,]\d{1,6})?)\s*(?:\$|usd)?/u.source;
  const softLimit = "(?:not above|no more than|under|below|less than|up to|max|maximum|<=|≤|до|не выше|меньше|ниже)?";
  const keyword = `(?:${keywordPattern.source})`;
  const before = new RegExp(`${keyword}([\\s\\S]{0,36}?)${softLimit}\\s*${amount}`, "u").exec(lowerIntent);
  const after = new RegExp(`${softLimit}\\s*${amount}([\\s\\S]{0,36}?)${keyword}`, "u").exec(lowerIntent);
  const beforeRaw = before && !naturalAmountGapBelongsToAnotherSetting(kind, before[1] ?? "") ? before[2] : undefined;
  const afterRaw = after && !naturalAmountGapBelongsToAnotherSetting(kind, after[2] ?? "") ? after[1] : undefined;
  const raw = beforeRaw ?? afterRaw;
  if (raw === undefined) {
    return undefined;
  }
  const value = normalizeNaturalDecimal(raw);
  if (kind === "fee" && !/\b(?:operation|transaction|swap|op|tx)\b|операц|транзакц|свап/u.test(lowerIntent)) {
    return value;
  }
  return value;
}

function naturalAmountGapBelongsToAnotherSetting(kind: "dust" | "fee", gap: string): boolean {
  if (kind !== "dust") {
    return false;
  }
  return /\b(?:fee|fees|gas|commission|cost)\b|комисс|газ/u.test(gap);
}

function naturalPercentNear(lowerIntent: string, keywordPattern: RegExp): string | undefined {
  const keyword = `(?:${keywordPattern.source})`;
  const before = new RegExp(`${keyword}[\\s\\S]{0,32}?(?:max|maximum|up to|<=|≤|до|не выше)?\\s*(\\d{1,3}(?:[.,]\\d{1,4})?)\\s*%`, "u")
    .exec(lowerIntent);
  const after = new RegExp(`(?:max|maximum|up to|<=|≤|до|не выше)?\\s*(\\d{1,3}(?:[.,]\\d{1,4})?)\\s*%[\\s\\S]{0,32}?${keyword}`, "u")
    .exec(lowerIntent);
  const raw = before?.[1] ?? after?.[1];
  return raw === undefined ? undefined : normalizeNaturalDecimal(raw);
}

function normalizeNaturalDecimal(raw: string): string {
  const normalized = raw.replace(",", ".");
  return normalized.includes(".")
    ? normalized.replace(/0+$/u, "").replace(/\.$/u, "")
    : normalized;
}

function destinationChainIdsFromNaturalIntent(lowerIntent: string): number[] {
  const matches = new Set<number>();
  for (const region of destinationRegionsFromNaturalIntent(lowerIntent)) {
    for (const chainId of chainIdsFromNaturalRegion(region, { allowTokenLikeNativeAliases: false })) {
      matches.add(chainId);
    }
  }
  return [...matches];
}

function sourceChainSelectionFromNaturalIntent(lowerIntent: string): string {
  const region = sourceRegionFromNaturalIntent(lowerIntent);
  if (!region || /\b(?:all|all-supported|every)\s+(?:chains?|networks?)\b|все[х\s]+сет|кажд/u.test(region)) {
    return "all-supported";
  }
  const sourceChainIds = chainIdsFromNaturalRegion(region, { allowTokenLikeNativeAliases: true });
  return sourceChainIds.length > 0 ? sourceChainIds.join(",") : "all-supported";
}

function destinationRegionsFromNaturalIntent(lowerIntent: string): string[] {
  const regions: string[] = [];
  const destinationIntro = /(?:^|[\s,.;])(?:into|onto|destination|dest|(?<!up\s)to|в|на)\s+/gu;
  for (const match of lowerIntent.matchAll(destinationIntro)) {
    const start = (match.index ?? 0) + match[0].length;
    const endCandidates = [",", ";", "."]
      .map((separator) => lowerIntent.indexOf(separator, start))
      .filter((index) => index >= 0);
    const end = endCandidates.length > 0 ? Math.min(...endCandidates) : lowerIntent.length;
    const region = lowerIntent.slice(start, end);
    if (chainIdsFromNaturalRegion(region, { allowTokenLikeNativeAliases: false }).length > 0) {
      regions.push(region);
    }
  }
  return regions;
}

function sourceRegionFromNaturalIntent(lowerIntent: string): string | undefined {
  const sourceIntro = /(?:^|[\s,.;])(?:from|source|on|из|с|со)\s+/u.exec(lowerIntent);
  if (!sourceIntro) {
    return undefined;
  }
  const start = sourceIntro.index + sourceIntro[0].length;
  const destinationAfterSource = /(?:^|[\s,.;])(?:into|onto|destination|dest|(?<!up\s)to|в|на)\s+/gu;
  destinationAfterSource.lastIndex = start;
  const destinationMatch = destinationAfterSource.exec(lowerIntent);
  const punctuationCandidates = [",", ";", "."]
    .map((separator) => lowerIntent.indexOf(separator, start))
    .filter((index) => index >= 0);
  const endCandidates = [
    ...(destinationMatch ? [destinationMatch.index] : []),
    ...punctuationCandidates,
  ];
  const end = endCandidates.length > 0 ? Math.min(...endCandidates) : lowerIntent.length;
  return lowerIntent.slice(start, end);
}

function chainIdsFromNaturalRegion(
  region: string,
  options: { allowTokenLikeNativeAliases: boolean },
): number[] {
  const matches = new Set<number>();
  const lowerRegion = region.toLowerCase();
  const compactIntent = lowerRegion.replace(/[\s_-]+/gu, "");
  const cyrillicAliases = new Map<number, string[]>([
    [1, ["эфириум"]],
    [137, ["полигон"]],
    [56, ["бинанс", "бск"]],
    [43114, ["аваланч", "авах"]],
    [10, ["оптимизм"]],
    [42220, ["село"]],
    [42161, ["арбитрум"]],
    [8453, ["бейс"]],
    [59144, ["линеа", "линея"]],
  ]);

  for (const chain of SUPPORTED_CHAINS) {
    const aliases = [
      chain.name.toLowerCase(),
      ...chain.aliases,
      ...(cyrillicAliases.get(chain.chainId) ?? []),
    ];
    if (aliases.some((alias) => safeNaturalChainAliasMatch(alias, lowerRegion, compactIntent, options))) {
      matches.add(chain.chainId);
    }
  }
  return [...matches];
}

function safeNaturalChainAliasMatch(
  alias: string,
  lowerIntent: string,
  compactIntent: string,
  options: { allowTokenLikeNativeAliases: boolean },
): boolean {
  const normalizedAlias = alias.trim().toLowerCase();
  if (!normalizedAlias) {
    return false;
  }
  const compactAlias = normalizedAlias.replace(/[\s_-]+/gu, "");
  const chainSpecificShortAliases = new Set(["bsc", "celo", "base", "linea"]);
  const tokenLikeNativeAliases = new Set(["eth", "bnb", "pol", "avax", "celo", "op", "arb"]);
  if (!options.allowTokenLikeNativeAliases && tokenLikeNativeAliases.has(compactAlias)) {
    return false;
  }
  if (compactAlias.length < 4 && !chainSpecificShortAliases.has(compactAlias)) {
    return false;
  }
  if (/^[a-z0-9][a-z0-9\s_-]*[a-z0-9]$/u.test(normalizedAlias)) {
    const escaped = normalizedAlias.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&").replace(/[\s_-]+/gu, "[\\s_-]+");
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "u").test(lowerIntent);
  }
  return compactIntent.includes(compactAlias);
}
