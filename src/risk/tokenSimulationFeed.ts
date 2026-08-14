import { existsSync } from "node:fs";

import { SUPPORTED_CHAIN_IDS } from "../config/supportedChains.js";
import { SweepDustError } from "../domain/errors.js";
import type { HexAddress } from "../domain/types.js";
import { containsUnsafeLogText } from "../security/redaction.js";
import type { RiskTokenEntry } from "./riskEngine.js";
import { readBoundedJsonFile } from "../storage/boundedFile.js";

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const maxTokenSimulationFeedBytes = 4 * 1024 * 1024;

export function loadTokenSimulationFeedFromEnv(env: NodeJS.ProcessEnv = process.env): RiskTokenEntry[] {
  const feedPath = env["SWEEP_DUST_TOKEN_SIMULATION_FEED_PATH"]?.trim();
  if (!feedPath) {
    return [];
  }
  return parseTokenSimulationFeed(readBoundedJsonFile(feedPath, {
    maxBytes: maxTokenSimulationFeedBytes,
    description: "Token simulation feed file",
  }));
}

export function validateTokenSimulationFeedConfig(env: NodeJS.ProcessEnv = process.env): void {
  const feedPath = env["SWEEP_DUST_TOKEN_SIMULATION_FEED_PATH"]?.trim();
  if (feedPath && !existsSync(feedPath)) {
    throw new SweepDustError("Token simulation feed file does not exist", "INVARIANT_FAILED", {
      feedPath,
    });
  }
}

export function parseTokenSimulationFeed(value: unknown): RiskTokenEntry[] {
  if (!Array.isArray(value)) {
    throw invalidSimulationEntry("Token simulation feed must be a JSON array", value);
  }

  return value.map((entry) => {
    if (!isRecord(entry)) {
      throw invalidSimulationEntry("Invalid token simulation feed entry", entry);
    }

    const chainId = entry["chainId"];
    const token = entry["token"];
    const reasons = entry["reasons"];
    if (
      typeof chainId !== "number" ||
      !Number.isSafeInteger(chainId) ||
      !SUPPORTED_CHAIN_IDS.includes(chainId) ||
      typeof token !== "string" ||
      !evmAddressPattern.test(token) ||
      (reasons !== undefined && !isSafeReasonList(reasons))
    ) {
      throw invalidSimulationEntry("Invalid token simulation feed entry", entry);
    }

    assertOnlyKeys(entry, ["chainId", "token", "transfer", "approval", "sell", "state", "reasons"]);
    const simulation = simulationVerdictFromTrace(entry);
    const level = simulationLevel(simulation);
    return {
      chainId,
      token: token.toLowerCase() as HexAddress,
      level,
      reasons: mergedReasons(reasons, simulation.reasons),
      executableByDefault: simulation.executableByDefault,
      ...(simulation.executionEligibility ? { executionEligibility: simulation.executionEligibility } : {}),
    };
  });
}

function simulationVerdictFromTrace(entry: Record<string, unknown>): {
  level: RiskTokenEntryLevel;
  reasons: string[];
  executableByDefault: boolean;
  executionEligibility?: "AUTO_ELIGIBLE" | "HARD_BLOCKED";
} {
  const reasons: string[] = [];
  const spamReasons: string[] = [];
  const unsellableReasons: string[] = [];
  const suspiciousReasons: string[] = [];
  const stateWarningReasons: string[] = [];
  let hardBlockedApproval = false;
  let hardBlockedState = false;

  const transfer = optionalObject(entry, "transfer");
  if (transfer) {
    assertOnlyKeys(transfer, [
      "reverts",
      "unexpectedRecipient",
      "recipientLossBps",
      "senderLossBps",
      "feeOnTransfer",
      "balanceDrained",
      "externalCall",
      "externalCallTargetUnexpected",
      "supplyMutation",
      "blacklistsRecipient",
      "blacklistsSender",
      "recipientBalanceUnchanged",
      "maxTxAmountExceeded",
      "nativeBalanceDrained",
    ]);
    if (asTrue(transfer["unexpectedRecipient"])) {
      spamReasons.push("Simulation trace: transfer changes an unexpected recipient");
    }
    if (asTrue(transfer["balanceDrained"])) {
      spamReasons.push("Simulation trace: transfer drains wallet balance");
    }
    if (asTrue(transfer["blacklistsRecipient"])) {
      spamReasons.push("Simulation trace: transfer blacklists recipient");
    }
    if (asTrue(transfer["blacklistsSender"])) {
      spamReasons.push("Simulation trace: transfer blacklists sender");
    }
    if (asTrue(transfer["nativeBalanceDrained"])) {
      spamReasons.push("Simulation trace: transfer drains native balance");
    }
    if (asTrue(transfer["recipientBalanceUnchanged"])) {
      spamReasons.push("Simulation trace: transfer recipient balance does not increase");
    }
    if (asTrue(transfer["reverts"])) {
      suspiciousReasons.push("Simulation trace: transfer reverts");
    }
    if (asTrue(transfer["feeOnTransfer"])) {
      suspiciousReasons.push("Simulation trace: fee-on-transfer behavior");
    }
    if (asTrue(transfer["maxTxAmountExceeded"])) {
      suspiciousReasons.push("Simulation trace: transfer exceeds max transaction amount");
    }
    if (asTrue(transfer["externalCall"])) {
      suspiciousReasons.push("Simulation trace: transfer triggers external call");
    }
    if (asTrue(transfer["externalCallTargetUnexpected"])) {
      spamReasons.push("Simulation trace: transfer calls unexpected external target");
    }
    if (asTrue(transfer["supplyMutation"])) {
      suspiciousReasons.push("Simulation trace: transfer mutates total supply");
    }
    const recipientLossBps = optionalBps(transfer, "recipientLossBps");
    if (recipientLossBps > 0) {
      suspiciousReasons.push(`Simulation trace: recipient loses ${recipientLossBps} bps on transfer`);
    }
    const senderLossBps = optionalBps(transfer, "senderLossBps");
    if (senderLossBps > 0) {
      suspiciousReasons.push(`Simulation trace: sender loses ${senderLossBps} bps on transfer`);
    }
  }

  const approval = optionalObject(entry, "approval");
  if (approval) {
    assertOnlyKeys(approval, [
      "reverts",
      "allowanceExpandsBeyondRequested",
      "unexpectedSpender",
      "unlimitedAllowance",
      "externalCall",
      "externalCallTargetUnexpected",
      "cannotRevoke",
      "approvalChangesBalance",
      "allowanceMismatchAfterApprove",
      "nonZeroResetRequired",
      "permitRequired",
      "blacklistsSpender",
      "blacklistsOwner",
      "nativeBalanceDrained",
    ]);
    if (asTrue(approval["allowanceExpandsBeyondRequested"])) {
      hardBlockedApproval = true;
      spamReasons.push("Simulation trace: approval expands beyond requested amount");
    }
    if (asTrue(approval["unexpectedSpender"])) {
      hardBlockedApproval = true;
      spamReasons.push("Simulation trace: approval targets unexpected spender");
    }
    if (asTrue(approval["unlimitedAllowance"])) {
      hardBlockedApproval = true;
      spamReasons.push("Simulation trace: unlimited approval required");
    }
    if (asTrue(approval["externalCall"])) {
      hardBlockedApproval = true;
      suspiciousReasons.push("Simulation trace: approval triggers external call");
    }
    if (asTrue(approval["externalCallTargetUnexpected"])) {
      hardBlockedApproval = true;
      spamReasons.push("Simulation trace: approval calls unexpected external target");
    }
    if (asTrue(approval["cannotRevoke"])) {
      hardBlockedApproval = true;
      unsellableReasons.push("Simulation trace: approval cannot be revoked");
    }
    if (asTrue(approval["approvalChangesBalance"])) {
      hardBlockedApproval = true;
      spamReasons.push("Simulation trace: approval changes token balance");
    }
    if (asTrue(approval["allowanceMismatchAfterApprove"])) {
      hardBlockedApproval = true;
      spamReasons.push("Simulation trace: allowance differs after approval");
    }
    if (asTrue(approval["nonZeroResetRequired"])) {
      hardBlockedApproval = true;
      suspiciousReasons.push("Simulation trace: approval requires nonzero allowance reset");
    }
    if (asTrue(approval["permitRequired"])) {
      hardBlockedApproval = true;
      suspiciousReasons.push("Simulation trace: approval requires permit flow");
    }
    if (asTrue(approval["blacklistsSpender"])) {
      hardBlockedApproval = true;
      spamReasons.push("Simulation trace: approval blacklists spender");
    }
    if (asTrue(approval["blacklistsOwner"])) {
      hardBlockedApproval = true;
      spamReasons.push("Simulation trace: approval blacklists owner");
    }
    if (asTrue(approval["nativeBalanceDrained"])) {
      hardBlockedApproval = true;
      spamReasons.push("Simulation trace: approval drains native balance");
    }
    if (asTrue(approval["reverts"])) {
      hardBlockedApproval = true;
      suspiciousReasons.push("Simulation trace: approval reverts");
    }
  }

  const sell = optionalObject(entry, "sell");
  if (sell) {
    assertOnlyKeys(sell, [
      "reverts",
      "outputReceived",
      "cannotSellAll",
      "buySucceedsSellFails",
      "outputShortfallBps",
      "sellTaxBps",
      "requiresWhitelist",
      "routerBlacklisted",
      "dexPairBlocked",
      "aggregatorBlocked",
      "liquidityUnavailable",
      "blacklistsSeller",
      "maxSellAmountExceeded",
      "unexpectedOutputRecipient",
      "nativeBalanceDrained",
      "unexpectedOutputToken",
      "outputBalanceUnchanged",
      "externalCallTargetUnexpected",
      "inputBalanceDrainedBeyondSellAmount",
      "blacklistsRecipient",
      "supplyMutation",
    ]);
    if (asTrue(sell["externalCallTargetUnexpected"])) {
      spamReasons.push("Simulation trace: sell calls unexpected external target");
    }
    if (asTrue(sell["inputBalanceDrainedBeyondSellAmount"])) {
      spamReasons.push("Simulation trace: sell drains more input than requested");
    }
    if (asTrue(sell["unexpectedOutputToken"])) {
      spamReasons.push("Simulation trace: sell output token differs from requested token");
    }
    if (asTrue(sell["outputBalanceUnchanged"])) {
      unsellableReasons.push("Simulation trace: sell output balance does not increase");
    }
    if (asTrue(sell["unexpectedOutputRecipient"])) {
      spamReasons.push("Simulation trace: sell output goes to unexpected recipient");
    }
    if (asTrue(sell["nativeBalanceDrained"])) {
      spamReasons.push("Simulation trace: sell drains native balance");
    }
    if (asTrue(sell["reverts"])) {
      unsellableReasons.push("Simulation trace: sell reverts");
    }
    if (asTrue(sell["buySucceedsSellFails"])) {
      unsellableReasons.push("Simulation trace: buy succeeds but sell fails");
    }
    if (sell["outputReceived"] !== undefined && typeof sell["outputReceived"] !== "boolean") {
      throw invalidSimulationEntry("Invalid token simulation feed entry", entry);
    }
    if (sell["outputReceived"] === false) {
      unsellableReasons.push("Simulation trace: sell receives no output");
    }
    if (asTrue(sell["cannotSellAll"])) {
      unsellableReasons.push("Simulation trace: cannot sell full balance");
    }
    if (asTrue(sell["requiresWhitelist"])) {
      unsellableReasons.push("Simulation trace: sell requires whitelist");
    }
    if (asTrue(sell["blacklistsSeller"])) {
      unsellableReasons.push("Simulation trace: sell blacklists seller");
    }
    if (asTrue(sell["blacklistsRecipient"])) {
      spamReasons.push("Simulation trace: sell blacklists recipient");
    }
    if (asTrue(sell["supplyMutation"])) {
      suspiciousReasons.push("Simulation trace: sell mutates total supply");
    }
    if (asTrue(sell["maxSellAmountExceeded"])) {
      unsellableReasons.push("Simulation trace: sell exceeds max sell amount");
    }
    if (asTrue(sell["routerBlacklisted"])) {
      unsellableReasons.push("Simulation trace: sell router is blacklisted");
    }
    if (asTrue(sell["dexPairBlocked"])) {
      unsellableReasons.push("Simulation trace: DEX pair is blocked");
    }
    if (asTrue(sell["aggregatorBlocked"])) {
      unsellableReasons.push("Simulation trace: aggregator route is blocked");
    }
    if (asTrue(sell["liquidityUnavailable"])) {
      unsellableReasons.push("Simulation trace: sell liquidity unavailable");
    }
    const outputShortfallBps = optionalBps(sell, "outputShortfallBps");
    if (outputShortfallBps > 0) {
      suspiciousReasons.push(`Simulation trace: sell output shortfall ${outputShortfallBps} bps`);
    }
    const sellTaxBps = optionalBps(sell, "sellTaxBps");
    if (sellTaxBps > 0) {
      suspiciousReasons.push(`Simulation trace: sell tax ${sellTaxBps} bps`);
    }
  }

  const state = optionalObject(entry, "state");
  if (state) {
    assertOnlyKeys(state, [
      "blacklisted",
      "paused",
      "frozen",
      "proxyUpgradeRisk",
      "hiddenOwner",
      "ownerCanChangeBalance",
      "ownerCanTakeBackOwnership",
      "ownerCanChangeBlacklist",
      "ownerCanChangeFees",
      "ownerCanChangeTradingRules",
      "rebasing",
      "supplyMutable",
      "tradingDisabled",
      "transferRestricted",
      "sanctionsRisk",
      "ownerCanMint",
    ]);
    if (asTrue(state["blacklisted"])) {
      spamReasons.push("Simulation trace: token blacklist flag");
    }
    if (asTrue(state["sanctionsRisk"])) {
      spamReasons.push("Simulation trace: sanctions risk");
    }
    if (asTrue(state["ownerCanChangeBlacklist"])) {
      spamReasons.push("Simulation trace: owner can change blacklist");
    }
    if (asTrue(state["paused"])) {
      unsellableReasons.push("Simulation trace: token paused");
    }
    if (asTrue(state["frozen"])) {
      unsellableReasons.push("Simulation trace: account frozen");
    }
    if (asTrue(state["tradingDisabled"])) {
      unsellableReasons.push("Simulation trace: trading disabled");
    }
    if (asTrue(state["transferRestricted"])) {
      unsellableReasons.push("Simulation trace: transfers restricted");
    }
    if (asTrue(state["proxyUpgradeRisk"])) {
      stateWarningReasons.push("Simulation trace: proxy upgrade risk");
      hardBlockedState = true;
    }
    if (asTrue(state["hiddenOwner"])) {
      stateWarningReasons.push("Simulation trace: hidden owner");
      hardBlockedState = true;
    }
    if (asTrue(state["ownerCanChangeBalance"])) {
      suspiciousReasons.push("Simulation trace: owner can change balances");
    }
    if (asTrue(state["ownerCanChangeFees"])) {
      stateWarningReasons.push("Simulation trace: owner can change fees");
      hardBlockedState = true;
    }
    if (asTrue(state["ownerCanChangeTradingRules"])) {
      stateWarningReasons.push("Simulation trace: owner can change trading rules");
      hardBlockedState = true;
    }
    if (asTrue(state["ownerCanTakeBackOwnership"])) {
      stateWarningReasons.push("Simulation trace: owner can take back ownership");
      hardBlockedState = true;
    }
    if (asTrue(state["rebasing"])) {
      stateWarningReasons.push("Simulation trace: rebasing balance behavior");
    }
    if (asTrue(state["supplyMutable"])) {
      stateWarningReasons.push("Simulation trace: mutable token supply");
      hardBlockedState = true;
    }
    if (asTrue(state["ownerCanMint"])) {
      stateWarningReasons.push("Simulation trace: owner can mint");
      hardBlockedState = true;
    }
  }

  reasons.push(...spamReasons, ...unsellableReasons, ...suspiciousReasons, ...stateWarningReasons);
  const warningOnly = spamReasons.length === 0 &&
    unsellableReasons.length === 0 &&
    suspiciousReasons.length === 0 &&
    !hardBlockedState &&
    stateWarningReasons.length > 0;
  return {
    level: spamReasons.length > 0 ? "spam" : unsellableReasons.length > 0 ? "unsellable" : "suspicious",
    reasons: reasons.length > 0 ? reasons : ["Simulation trace: no safe executable verdict"],
    executableByDefault: warningOnly,
    ...(warningOnly
      ? { executionEligibility: "AUTO_ELIGIBLE" as const }
        : hardBlockedApproval || hardBlockedState
        ? { executionEligibility: "HARD_BLOCKED" as const }
        : {}),
  };
}

type RiskTokenEntryLevel = "suspicious" | "spam" | "unsellable";

function simulationLevel(simulation: { level: RiskTokenEntryLevel }): RiskTokenEntryLevel {
  return simulation.level;
}

function mergedReasons(rawReasons: unknown, simulationReasons: string[]): string[] {
  return isSafeReasonList(rawReasons) && rawReasons.length > 0
    ? [...rawReasons, ...simulationReasons].slice(0, 5)
    : simulationReasons.slice(0, 5);
}

function optionalObject(entry: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = entry[key];
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw invalidSimulationEntry("Invalid token simulation feed entry", entry);
  }
  return value;
}

function optionalBps(entry: Record<string, unknown>, key: string): number {
  const value = entry[key];
  if (value === undefined) {
    return 0;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 10_000) {
    throw invalidSimulationEntry("Invalid token simulation feed entry", entry);
  }
  return value;
}

function asTrue(value: unknown): boolean {
  if (value === undefined) {
    return false;
  }
  if (typeof value !== "boolean") {
    throw invalidSimulationEntry("Invalid token simulation feed entry", value);
  }
  return value;
}

function assertOnlyKeys(entry: Record<string, unknown>, allowed: string[]): void {
  const allowedKeys = new Set(allowed);
  const unknown = Object.keys(entry).filter((key) => !allowedKeys.has(key));
  if (unknown.length > 0) {
    throw invalidSimulationEntry("Invalid token simulation feed entry", { unknown });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeReasonList(value: unknown): value is string[] {
  return Array.isArray(value) &&
    value.length <= 5 &&
    value.every((item) =>
      typeof item === "string" &&
      item.trim().length > 0 &&
      item.length <= 160 &&
      !item.includes("<") &&
      !item.includes(">") &&
      !containsUnsafeLogText(item)
    );
}

function invalidSimulationEntry(message: string, entry: unknown): SweepDustError {
  return new SweepDustError(message, "INVARIANT_FAILED", { entry });
}
