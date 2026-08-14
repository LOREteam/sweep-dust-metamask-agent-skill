import { SweepDustError } from "../domain/errors.js";

export const agentWalletQuoteCriteria = ["cost", "speed", "impact", "output"] as const;

export type AgentWalletQuoteCriterion = typeof agentWalletQuoteCriteria[number];
export type AgentWalletQuoteStrategy = AgentWalletQuoteCriterion[];

const quoteCriteria = new Set<string>(agentWalletQuoteCriteria);

export function parseAgentWalletQuoteStrategy(
  value: string,
  field = "quoteStrategy",
): AgentWalletQuoteStrategy {
  if (value === "provider-default") {
    return [];
  }
  const strategy = value.split(",").map((criterion) => criterion.trim());
  if (
    strategy.length === 0
    || strategy.length > agentWalletQuoteCriteria.length
    || strategy.some((criterion) => !quoteCriteria.has(criterion))
    || new Set(strategy).size !== strategy.length
  ) {
    throw new SweepDustError("Invalid Agent Wallet quote strategy", "INVARIANT_FAILED", { field });
  }
  return strategy as AgentWalletQuoteStrategy;
}

export function isAgentWalletQuoteStrategy(value: unknown): value is AgentWalletQuoteStrategy {
  return Array.isArray(value)
    && value.length <= agentWalletQuoteCriteria.length
    && value.every((criterion) => typeof criterion === "string" && quoteCriteria.has(criterion))
    && new Set(value).size === value.length;
}

export function agentWalletQuoteStrategyArgument(
  strategy: readonly AgentWalletQuoteCriterion[] | undefined,
): string | undefined {
  return strategy && strategy.length > 0 ? strategy.join(",") : undefined;
}
