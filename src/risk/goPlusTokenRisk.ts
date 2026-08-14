const requiredFlagFields = [
  "is_honeypot",
  "cannot_sell_all",
  "is_blacklisted",
  "is_proxy",
  "is_mintable",
  "hidden_owner",
  "selfdestruct",
  "external_call",
  "owner_change_balance",
  "can_take_back_ownership",
  "slippage_modifiable",
  "personal_slippage_modifiable",
  "trading_cooldown",
  "is_open_source",
] as const;

export function hasCompleteGoPlusTokenRisk(risk: Record<string, unknown>): boolean {
  return requiredFlagFields.every((field) => parseGoPlusFlag(risk[field]) !== undefined)
    && parseGoPlusTaxBps(risk["buy_tax"]) !== undefined
    && parseGoPlusTaxBps(risk["sell_tax"]) !== undefined;
}

export function isEnabledGoPlusRiskFlag(value: unknown): boolean {
  return parseGoPlusFlag(value) === true;
}

export function isDisabledGoPlusRiskFlag(value: unknown): boolean {
  return parseGoPlusFlag(value) === false;
}

export function hasUnsafeGoPlusOwnerOrControlRisk(risk: Record<string, unknown>): boolean {
  return [
    "hidden_owner",
    "selfdestruct",
    "external_call",
    "owner_change_balance",
    "can_take_back_ownership",
    "trading_cooldown",
  ].some((field) => parseGoPlusFlag(risk[field]) === true)
    || parseGoPlusFlag(risk["is_open_source"]) === false;
}

export function parseGoPlusTaxBps(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") {
    return undefined;
  }
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return undefined;
  }
  const bps = parsed <= 1 ? parsed * 10_000 : parsed <= 100 ? parsed * 100 : parsed;
  return Math.min(10_000, Math.round(bps));
}

function parseGoPlusFlag(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === "1") {
    return true;
  }
  if (value === false || value === 0 || value === "0") {
    return false;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "yes") {
      return true;
    }
    if (normalized === "false" || normalized === "no") {
      return false;
    }
  }
  return undefined;
}
