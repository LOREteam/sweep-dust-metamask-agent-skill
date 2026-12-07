import type { DustBalance, RiskLevel, TokenExecutionEligibility, TokenRiskAssessment } from "../domain/types.js";

export type RiskTokenEntry = string | {
  chainId: number;
  token: string;
  level?: RiskLevel;
  reasons?: string[];
  executableByDefault?: boolean;
  executionEligibility?: TokenExecutionEligibility;
};

export interface RiskEngineConfig {
  allowlist: RiskTokenEntry[];
  blocklist: RiskTokenEntry[];
  safetyFeed?: RiskTokenEntry[];
  unknownTokenMode?: "block" | "adaptive";
  adaptiveAdmission?: RiskTokenEntry[];
  requireAdaptiveAdmission?: boolean;
}

export function tokenRiskAllowsQuoteAndExecution(risk: TokenRiskAssessment): boolean {
  return (risk.executionEligibility ?? (risk.executableByDefault ? "AUTO_ELIGIBLE" : "HARD_BLOCKED")) === "AUTO_ELIGIBLE";
}

export class ConservativeRiskEngine {
  private readonly allowlist: Set<string>;
  private readonly blocklist: Set<string>;
  private readonly unknownTokenMode: "block" | "adaptive";
  private readonly curatedAssessments: Map<string, Omit<TokenRiskAssessment, "chainId" | "token">>;
  private readonly safetyFeedAssessments: Map<string, Omit<TokenRiskAssessment, "chainId" | "token">>;
  private readonly adaptiveAdmissionAssessments: Map<string, Omit<TokenRiskAssessment, "chainId" | "token">>;

  constructor(config: RiskEngineConfig) {
    this.allowlist = new Set(config.allowlist.map(toRiskKey));
    this.blocklist = new Set(config.blocklist.map(toRiskKey));
    this.unknownTokenMode = config.unknownTokenMode ?? "block";
    this.curatedAssessments = new Map(
      config.allowlist
        .filter(isCuratedRiskEntry)
        .map((entry) => [toRiskKey(entry), curatedAssessment(entry)]),
    );
    this.safetyFeedAssessments = mergeSafetyFeedAssessments(config.safetyFeed ?? []);
    this.adaptiveAdmissionAssessments = new Map(
      (config.adaptiveAdmission ?? [])
        .filter(isCuratedRiskEntry)
        .map((entry) => [toRiskKey(entry), curatedAssessment(entry)]),
    );
  }

  async assess(balance: DustBalance): Promise<TokenRiskAssessment> {
    const keys = riskKeysForBalance(balance);

    if (hasAnyKey(this.blocklist, keys)) {
      return {
        chainId: balance.chainId,
        token: balance.token,
        level: "spam",
        reasons: ["Token is blocklisted"],
        executableByDefault: false,
      };
    }

    if (hasAnyKey(this.allowlist, keys)) {
      const safetyFeed = firstSafetyFeedDowngrade(this.safetyFeedAssessments, keys);
      if (safetyFeed) {
        return {
          chainId: balance.chainId,
          token: balance.token,
          ...safetyFeed,
        };
      }

      const curated = firstCuratedAssessment(this.curatedAssessments, keys);
      if (curated) {
        if (
          this.unknownTokenMode === "adaptive" &&
          curated.level === "unknown" &&
          !curated.executableByDefault &&
          curated.executionEligibility !== "HARD_BLOCKED"
        ) {
          return this.assessAdaptiveAdmission(balance, keys);
        }
        return {
          chainId: balance.chainId,
          token: balance.token,
          ...curated,
        };
      }

      return {
        chainId: balance.chainId,
        token: balance.token,
        level: "safe",
        reasons: ["Token is allowlisted"],
        executableByDefault: true,
      };
    }

    const safetyFeed = firstSafetyFeedDowngrade(this.safetyFeedAssessments, keys);
    if (safetyFeed) {
      return {
        chainId: balance.chainId,
        token: balance.token,
        ...safetyFeed,
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      };
    }

    if (this.unknownTokenMode === "adaptive") {
      return this.assessAdaptiveAdmission(balance, keys);
    }

    return {
      chainId: balance.chainId,
      token: balance.token,
      level: "unknown",
      reasons: ["Token is not allowlisted"],
      executableByDefault: false,
    };
  }

  private assessAdaptiveAdmission(balance: DustBalance, keys: string[]): TokenRiskAssessment {
    const admission = firstAdaptiveAdmission(this.adaptiveAdmissionAssessments, keys);
    if (admission) {
      if (!tokenRiskAllowsQuoteAndExecution({
        chainId: balance.chainId,
        token: balance.token,
        ...admission,
      })) {
        return {
          chainId: balance.chainId,
          token: balance.token,
          ...admission,
          executableByDefault: false,
          executionEligibility: "HARD_BLOCKED",
        };
      }
      return {
        chainId: balance.chainId,
        token: balance.token,
        ...admission,
      };
    }
    return {
      chainId: balance.chainId,
      token: balance.token,
      level: "unknown",
      reasons: ["Adaptive admission blocked: complete positive provider evidence is unavailable"],
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    };
  }
}

function mergeSafetyFeedAssessments(
  entries: RiskTokenEntry[],
): Map<string, Omit<TokenRiskAssessment, "chainId" | "token">> {
  const assessments = new Map<string, Omit<TokenRiskAssessment, "chainId" | "token">>();
  for (const entry of entries.filter(isCuratedRiskEntry)) {
    const key = toRiskKey(entry);
    const next = curatedAssessment(entry);
    const current = assessments.get(key);
    if (!current) {
      assessments.set(key, next);
      continue;
    }

    const stricter = riskLevelRank(next.level) > riskLevelRank(current.level) ? next : current;
    const executionEligibility = mergeExecutionEligibility(
      effectiveExecutionEligibility(current),
      effectiveExecutionEligibility(next),
    );
    assessments.set(key, {
      level: stricter.level,
      reasons: [...new Set([...current.reasons, ...next.reasons])],
      executableByDefault: executionEligibility === "AUTO_ELIGIBLE"
        ? true
        : current.executableByDefault && next.executableByDefault && stricter.level === "safe",
      ...(executionEligibility ? { executionEligibility } : {}),
    });
  }
  return assessments;
}

function effectiveExecutionEligibility(
  assessment: Omit<TokenRiskAssessment, "chainId" | "token">,
): TokenExecutionEligibility | undefined {
  return assessment.executionEligibility ?? (
    assessment.executableByDefault ? undefined : "HARD_BLOCKED"
  );
}

function mergeExecutionEligibility(
  current: TokenExecutionEligibility | undefined,
  next: TokenExecutionEligibility | undefined,
): TokenExecutionEligibility | undefined {
  if (current === "HARD_BLOCKED" || next === "HARD_BLOCKED") {
    return "HARD_BLOCKED";
  }
  if (current === "TECHNICALLY_UNAVAILABLE" || next === "TECHNICALLY_UNAVAILABLE") {
    return "TECHNICALLY_UNAVAILABLE";
  }
  if (current === "AUTO_ELIGIBLE" || next === "AUTO_ELIGIBLE") {
    return "AUTO_ELIGIBLE";
  }
  return undefined;
}

function riskLevelRank(level: RiskLevel): number {
  switch (level) {
    case "safe": return 0;
    case "unknown": return 1;
    case "suspicious": return 2;
    case "spam": return 3;
    case "unsellable": return 4;
  }
}

function isCuratedRiskEntry(entry: RiskTokenEntry): entry is Exclude<RiskTokenEntry, string> {
  return typeof entry !== "string" &&
    (
      entry.level !== undefined ||
      entry.reasons !== undefined ||
      entry.executableByDefault !== undefined ||
      entry.executionEligibility !== undefined
    );
}

function curatedAssessment(entry: Exclude<RiskTokenEntry, string>): Omit<TokenRiskAssessment, "chainId" | "token"> {
  const level = entry.level ?? "safe";
  const defaultExecutable =
    entry.executionEligibility === "HARD_BLOCKED" || entry.executionEligibility === "TECHNICALLY_UNAVAILABLE"
      ? false
      : level === "safe";
  return {
    level,
    reasons: entry.reasons && entry.reasons.length > 0 ? [...entry.reasons] : [defaultReason(level)],
    executableByDefault: entry.executableByDefault ?? defaultExecutable,
    ...(entry.executionEligibility ? { executionEligibility: entry.executionEligibility } : {}),
  };
}

function firstCuratedAssessment(
  assessments: Map<string, Omit<TokenRiskAssessment, "chainId" | "token">>,
  keys: string[],
): Omit<TokenRiskAssessment, "chainId" | "token"> | undefined {
  for (const key of keys) {
    const assessment = assessments.get(key);
    if (assessment) {
      return {
        ...assessment,
        reasons: [...assessment.reasons],
      };
    }
  }
  return undefined;
}

function firstSafetyFeedDowngrade(
  assessments: Map<string, Omit<TokenRiskAssessment, "chainId" | "token">>,
  keys: string[],
): Omit<TokenRiskAssessment, "chainId" | "token"> | undefined {
  const assessment = firstCuratedAssessment(assessments, keys);
  if (!assessment || (assessment.level === "safe" && assessment.executableByDefault !== false)) {
    return undefined;
  }

  if (assessment.executionEligibility === "AUTO_ELIGIBLE") {
    return assessment;
  }

  return {
    ...assessment,
    executableByDefault: false,
  };
}

function firstAdaptiveAdmission(
  assessments: Map<string, Omit<TokenRiskAssessment, "chainId" | "token">>,
  keys: string[],
): Omit<TokenRiskAssessment, "chainId" | "token"> | undefined {
  return firstCuratedAssessment(assessments, keys);
}

function defaultReason(level: RiskLevel): string {
  return level === "safe" ? "Token is allowlisted" : `Token is curated as ${level}`;
}

function toRiskKey(entry: RiskTokenEntry): string {
  if (typeof entry === "string") {
    return globalRiskKey(entry);
  }

  return chainRiskKey(entry.chainId, entry.token);
}

function riskKeysForBalance(balance: DustBalance): string[] {
  return [chainRiskKey(balance.chainId, balance.token), globalRiskKey(balance.token)];
}

function hasAnyKey(keys: Set<string>, candidates: string[]): boolean {
  return candidates.some((candidate) => keys.has(candidate));
}

function globalRiskKey(token: string): string {
  return `global:${normalizeAddress(token)}`;
}

function chainRiskKey(chainId: number, token: string): string {
  return `${chainId}:${normalizeAddress(token)}`;
}

function normalizeAddress(address: string): string {
  return address.toLowerCase();
}
