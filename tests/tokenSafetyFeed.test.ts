import { mkdtempSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { HexAddress } from "../src/domain/types.js";
import {
  loadTokenSafetyFeedFromEnv,
  loadTokenSafetyFeedWithEvidenceFromEnv,
  parseTokenSafetyFeed,
  validateTokenSafetyFeedConfig,
} from "../src/risk/tokenSafetyFeed.js";
import { parseTokenSimulationFeed } from "../src/risk/tokenSimulationFeed.js";
import { tokenRiskAllowsQuoteAndExecution } from "../src/risk/riskEngine.js";

describe("token safety feed", () => {
  it("parses chain-scoped feed entries for risk downgrades", () => {
    expect(parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unsellable",
        reasons: ["Safety feed: honeypot detected"],
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unsellable",
        reasons: ["Safety feed: honeypot detected"],
        executableByDefault: false,
      },
    ]);
  });

  it("rejects invalid or executable unsafe feed entries", () => {
    expect(() => parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        executableByDefault: true,
      },
    ])).toThrow(/Invalid token safety feed entry/);
  });

  it("maps hard simulation verdicts to blocks and suspicious verdicts to executable warnings", () => {
    expect(parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        simulation: { maliciousTransfer: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        simulation: { honeypot: true, sellable: false },
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        simulation: { feeOnTransfer: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: ["Simulation: malicious transfer behavior"],
        executableByDefault: false,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "unsellable",
        reasons: ["Simulation: honeypot behavior", "Simulation: sellability check failed"],
        executableByDefault: false,
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        level: "suspicious",
        reasons: ["Simulation: fee-on-transfer behavior"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      },
    ]);
  });

  it("hard-blocks extended simulation verdicts for paused, frozen, high tax, proxy, and approval risks", () => {
    expect(parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        simulation: { approvalExpanding: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        simulation: { paused: true, frozen: true },
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        simulation: { buyTaxBps: 25, sellTaxBps: 125, proxyUpgradeRisk: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: ["Simulation: approval expansion behavior"],
        executableByDefault: false,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "unsellable",
        reasons: ["Simulation: token paused", "Simulation: account frozen"],
        executableByDefault: false,
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        level: "suspicious",
        reasons: [
          "Simulation: sell tax 125 bps",
          "Simulation: proxy upgrade risk",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("hard-blocks privileged owner simulation verdicts", () => {
    expect(parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        simulation: {
          hiddenOwner: true,
          ownerCanChangeBalance: true,
          ownerCanTakeBackOwnership: true,
        },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        simulation: { ownerCanChangeBlacklist: true },
      },
      {
        chainId: 10,
        token: "0x0000000000000000000000000000000000000002",
        simulation: {
          ownerCanChangeFees: true,
          ownerCanChangeTradingRules: true,
        },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: [
          "Simulation: hidden owner",
          "Simulation: owner can change balances",
          "Simulation: owner can take back ownership",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "spam",
        reasons: ["Simulation: owner can change blacklist"],
        executableByDefault: false,
      },
      {
        chainId: 10,
        token: "0x0000000000000000000000000000000000000002",
        level: "suspicious",
        reasons: [
          "Simulation: owner can change fees",
          "Simulation: owner can change trading rules",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("keeps benign rebasing as a warning but hard-blocks mutable supply and owner mint", () => {
    expect(parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        simulation: { rebasing: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        simulation: { supplyMutable: true, ownerCanMint: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: ["Simulation: rebasing balance behavior"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "suspicious",
        reasons: ["Simulation: mutable token supply", "Simulation: owner can mint"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("rejects malformed simulation verdicts", () => {
    expect(() => parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        simulation: { maliciousTransfer: "yes" },
      },
    ])).toThrow(/Invalid token safety feed entry/);
    expect(() => parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        simulation: { unreviewedFlag: true },
      },
    ])).toThrow(/Invalid token safety feed entry/);
    expect(() => parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        simulation: { sellTaxBps: 10_001 },
      },
    ])).toThrow(/Invalid token safety feed entry/);
    expect(() => parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        simulation: { buyTaxBps: "25" },
      },
    ])).toThrow(/Invalid token safety feed entry/);
  });

  it("rejects unsafe reason text before it can reach preview or audit surfaces", () => {
    expect(() => parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: ["provider returned pollingId: abc123"],
      },
    ])).toThrow(/Invalid token safety feed entry/);

    expect(() => parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        reasons: ["simulator copied private key diagnostic"],
        transfer: { reverts: true },
      },
    ])).toThrow(/Invalid token simulation feed entry/);
  });

  it("does not let an explicit safe level override unsafe simulation verdicts", () => {
    expect(parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "safe",
        reasons: ["External feed label says safe"],
        simulation: { honeypot: true, sellable: false },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unsellable",
        reasons: [
          "External feed label says safe",
          "Simulation: honeypot behavior",
          "Simulation: sellability check failed",
        ],
        executableByDefault: false,
      },
    ]);

    expect(() => parseTokenSafetyFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "safe",
        executableByDefault: true,
        simulation: { maliciousTransfer: true },
      },
    ])).toThrow(/Invalid token safety feed entry/);
  });

  it("loads feed entries from SWEEP_DUST_TOKEN_SAFETY_FEED_PATH", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-safety-feed-"));
    const feedPath = join(dir, "feed.json");
    writeFileSync(feedPath, JSON.stringify([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "suspicious",
        reasons: ["Safety feed: suspicious transfer behavior"],
      },
    ]), "utf8");

    await expect(loadTokenSafetyFeedFromEnv({ SWEEP_DUST_TOKEN_SAFETY_FEED_PATH: feedPath })).resolves.toEqual([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "suspicious",
        reasons: ["Safety feed: suspicious transfer behavior"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      },
    ]);
  });

  it("maps bounded simulation trace results into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        transfer: { unexpectedRecipient: true },
        approval: { allowanceExpandsBeyondRequested: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        sell: { reverts: true, outputReceived: false, cannotSellAll: true },
        state: { paused: true, frozen: true },
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        transfer: { feeOnTransfer: true, recipientLossBps: 80 },
        sell: { outputShortfallBps: 125, sellTaxBps: 50 },
        state: { proxyUpgradeRisk: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: [
          "Simulation trace: transfer changes an unexpected recipient",
          "Simulation trace: approval expands beyond requested amount",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "unsellable",
        reasons: [
          "Simulation trace: sell reverts",
          "Simulation trace: sell receives no output",
          "Simulation trace: cannot sell full balance",
          "Simulation trace: token paused",
          "Simulation trace: account frozen",
        ],
        executableByDefault: false,
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        level: "suspicious",
        reasons: [
          "Simulation trace: fee-on-transfer behavior",
          "Simulation trace: recipient loses 80 bps on transfer",
          "Simulation trace: sell output shortfall 125 bps",
          "Simulation trace: sell tax 50 bps",
          "Simulation trace: proxy upgrade risk",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("maps no-op transfer recipient trace edge cases into spam risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        transfer: { recipientBalanceUnchanged: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: ["Simulation trace: transfer recipient balance does not increase"],
        executableByDefault: false,
      },
    ]);
  });

  it("maps malicious transfer, approval, and honeypot trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        transfer: { balanceDrained: true, senderLossBps: 9_500 },
        approval: { unexpectedSpender: true, unlimitedAllowance: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        sell: { buySucceedsSellFails: true, outputShortfallBps: 10_000 },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: [
          "Simulation trace: transfer drains wallet balance",
          "Simulation trace: approval targets unexpected spender",
          "Simulation trace: unlimited approval required",
          "Simulation trace: sender loses 9500 bps on transfer",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "unsellable",
        reasons: [
          "Simulation trace: buy succeeds but sell fails",
          "Simulation trace: sell output shortfall 10000 bps",
        ],
        executableByDefault: false,
      },
    ]);
  });

  it("hard-blocks privileged owner state traces", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        state: {
          hiddenOwner: true,
          ownerCanChangeBalance: true,
          ownerCanTakeBackOwnership: true,
        },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        state: { ownerCanChangeBlacklist: true },
      },
      {
        chainId: 8453,
        token: "0x0000000000000000000000000000000000000001",
        state: { ownerCanChangeFees: true },
      },
      {
        chainId: 10,
        token: "0x0000000000000000000000000000000000000002",
        state: { ownerCanChangeTradingRules: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: [
          "Simulation trace: owner can change balances",
          "Simulation trace: hidden owner",
          "Simulation trace: owner can take back ownership",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "spam",
        reasons: ["Simulation trace: owner can change blacklist"],
        executableByDefault: false,
      },
      {
        chainId: 8453,
        token: "0x0000000000000000000000000000000000000001",
        level: "suspicious",
        reasons: ["Simulation trace: owner can change fees"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
      {
        chainId: 10,
        token: "0x0000000000000000000000000000000000000002",
        level: "suspicious",
        reasons: ["Simulation trace: owner can change trading rules"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("maps rebasing and transfer-hook trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        transfer: { externalCall: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        state: { rebasing: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: ["Simulation trace: transfer triggers external call"],
        executableByDefault: false,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "suspicious",
        reasons: ["Simulation trace: rebasing balance behavior"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      },
    ]);
  });

  it("maps supply mutation and approval-hook trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        transfer: { supplyMutation: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        approval: { externalCall: true },
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        state: { supplyMutable: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: ["Simulation trace: transfer mutates total supply"],
        executableByDefault: false,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "suspicious",
        reasons: ["Simulation trace: approval triggers external call"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        level: "suspicious",
        reasons: ["Simulation trace: mutable token supply"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("hard-blocks dangerous state trace flags even alongside benign rebasing", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        state: {
          proxyUpgradeRisk: true,
          hiddenOwner: true,
          ownerCanChangeFees: true,
          ownerCanChangeTradingRules: true,
          ownerCanTakeBackOwnership: true,
          rebasing: true,
          supplyMutable: true,
          ownerCanMint: true,
        },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: [
          "Simulation trace: proxy upgrade risk",
          "Simulation trace: hidden owner",
          "Simulation trace: owner can change fees",
          "Simulation trace: owner can change trading rules",
          "Simulation trace: owner can take back ownership",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("hard-blocks each dangerous simulation state flag at the quote and execution guard", () => {
    const dangerousStateFlags = [
      "proxyUpgradeRisk",
      "hiddenOwner",
      "ownerCanChangeFees",
      "ownerCanChangeTradingRules",
      "ownerCanTakeBackOwnership",
      "supplyMutable",
      "ownerCanMint",
    ] as const;

    for (const flag of dangerousStateFlags) {
      const entries = parseTokenSimulationFeed([{
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        state: { [flag]: true },
      }]);
      expect(entries, flag).toHaveLength(1);
      const entry = entries[0];

      if (entry && typeof entry !== "string") {
        expect(entry.executableByDefault, flag).toBe(false);
        expect(entry.executionEligibility, flag).toBe("HARD_BLOCKED");
        expect(tokenRiskAllowsQuoteAndExecution({
          chainId: entry.chainId,
          token: entry.token as HexAddress,
          level: entry.level ?? "suspicious",
          reasons: entry.reasons ?? [],
          executableByDefault: entry.executableByDefault ?? false,
          ...(entry.executionEligibility ? { executionEligibility: entry.executionEligibility } : {}),
        }), flag).toBe(false);
      } else {
        throw new Error(`Expected parsed simulation entry for ${flag}`);
      }
    }
  });

  it("maps approval balance mutation and allowance mismatch trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        approval: { approvalChangesBalance: true, allowanceMismatchAfterApprove: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        approval: { nonZeroResetRequired: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: [
          "Simulation trace: approval changes token balance",
          "Simulation trace: allowance differs after approval",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "suspicious",
        reasons: ["Simulation trace: approval requires nonzero allowance reset"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("keeps dangerous approval trace verdicts blocked at the quote and execution guard", () => {
    const entries = parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        approval: { allowanceExpandsBeyondRequested: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        approval: { unexpectedSpender: true, unlimitedAllowance: true },
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        approval: { externalCall: true, nonZeroResetRequired: true, permitRequired: true },
      },
      {
        chainId: 10,
        token: "0x4200000000000000000000000000000000000006",
        approval: { cannotRevoke: true },
      },
    ]);

    expect(entries).toHaveLength(4);
    for (const entry of entries) {
      expect(typeof entry).not.toBe("string");
      if (typeof entry !== "string") {
        expect(entry.executableByDefault).toBe(false);
        expect(entry.executionEligibility).toBe("HARD_BLOCKED");
        expect(tokenRiskAllowsQuoteAndExecution({
          chainId: entry.chainId,
          token: entry.token as HexAddress,
          level: entry.level ?? "suspicious",
          reasons: entry.reasons ?? [],
          executableByDefault: entry.executableByDefault ?? false,
          ...(entry.executionEligibility ? { executionEligibility: entry.executionEligibility } : {}),
        })).toBe(false);
      }
    }
  });

  it("maps restricted trading and revocation trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        approval: { cannotRevoke: true },
        sell: { requiresWhitelist: true },
        state: { tradingDisabled: true, transferRestricted: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        state: { sanctionsRisk: true, ownerCanMint: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unsellable",
        reasons: [
          "Simulation trace: approval cannot be revoked",
          "Simulation trace: sell requires whitelist",
          "Simulation trace: trading disabled",
          "Simulation trace: transfers restricted",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "spam",
        reasons: [
          "Simulation trace: sanctions risk",
          "Simulation trace: owner can mint",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("maps blocked DEX sellability trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        sell: {
          routerBlacklisted: true,
          dexPairBlocked: true,
          liquidityUnavailable: true,
        },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unsellable",
        reasons: [
          "Simulation trace: sell router is blacklisted",
          "Simulation trace: DEX pair is blocked",
          "Simulation trace: sell liquidity unavailable",
        ],
        executableByDefault: false,
      },
    ]);
  });

  it("maps aggregator-specific sell and permit edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        sell: { aggregatorBlocked: true },
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        approval: { permitRequired: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unsellable",
        reasons: ["Simulation trace: aggregator route is blocked"],
        executableByDefault: false,
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        level: "suspicious",
        reasons: ["Simulation trace: approval requires permit flow"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("maps dynamic blacklist trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        transfer: { blacklistsRecipient: true, blacklistsSender: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        sell: { blacklistsSeller: true },
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        approval: { blacklistsSpender: true, blacklistsOwner: true },
        sell: { blacklistsRecipient: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: [
          "Simulation trace: transfer blacklists recipient",
          "Simulation trace: transfer blacklists sender",
        ],
        executableByDefault: false,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "unsellable",
        reasons: ["Simulation trace: sell blacklists seller"],
        executableByDefault: false,
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        level: "spam",
        reasons: [
          "Simulation trace: approval blacklists spender",
          "Simulation trace: approval blacklists owner",
          "Simulation trace: sell blacklists recipient",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("maps anti-whale max transaction trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        transfer: { maxTxAmountExceeded: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        sell: { maxSellAmountExceeded: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: ["Simulation trace: transfer exceeds max transaction amount"],
        executableByDefault: false,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "unsellable",
        reasons: ["Simulation trace: sell exceeds max sell amount"],
        executableByDefault: false,
      },
    ]);
  });

  it("maps malicious sell output trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        sell: { unexpectedOutputRecipient: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        sell: { nativeBalanceDrained: true },
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        sell: { inputBalanceDrainedBeyondSellAmount: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: ["Simulation trace: sell output goes to unexpected recipient"],
        executableByDefault: false,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "spam",
        reasons: ["Simulation trace: sell drains native balance"],
        executableByDefault: false,
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        level: "spam",
        reasons: ["Simulation trace: sell drains more input than requested"],
        executableByDefault: false,
      },
    ]);
  });

  it("maps native balance drain outside sell simulation into spam risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        transfer: { nativeBalanceDrained: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        approval: { nativeBalanceDrained: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: ["Simulation trace: transfer drains native balance"],
        executableByDefault: false,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "spam",
        reasons: ["Simulation trace: approval drains native balance"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("maps sell output mismatch trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        sell: { unexpectedOutputToken: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        sell: { outputBalanceUnchanged: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: ["Simulation trace: sell output token differs from requested token"],
        executableByDefault: false,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "unsellable",
        reasons: ["Simulation trace: sell output balance does not increase"],
        executableByDefault: false,
      },
    ]);
  });

  it("maps sell-side supply mutation trace edge cases into non-executable risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        sell: { supplyMutation: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: ["Simulation trace: sell mutates total supply"],
        executableByDefault: false,
      },
    ]);
  });

  it("maps unexpected external call target trace edge cases into spam risk entries", () => {
    expect(parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        transfer: { externalCallTargetUnexpected: true },
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        approval: { externalCallTargetUnexpected: true },
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        sell: { externalCallTargetUnexpected: true },
      },
    ])).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: ["Simulation trace: transfer calls unexpected external target"],
        executableByDefault: false,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        level: "spam",
        reasons: ["Simulation trace: approval calls unexpected external target"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        level: "spam",
        reasons: ["Simulation trace: sell calls unexpected external target"],
        executableByDefault: false,
      },
    ]);
  });

  it("rejects unsupported simulation trace fields", () => {
    expect(() => parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        calldata: "0xdeadbeef",
      },
    ])).toThrow(/Invalid token simulation feed entry/);
    expect(() => parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        sell: { outputShortfallBps: 10_001 },
      },
    ])).toThrow(/Invalid token simulation feed entry/);
    expect(() => parseTokenSimulationFeed([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        sell: { outputReceived: "false" },
      },
    ])).toThrow(/Invalid token simulation feed entry/);
  });

  it("rejects nested raw provider payload fields without echoing the payload", () => {
    try {
      parseTokenSimulationFeed([
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          approval: {
            unexpectedSpender: true,
            providerRequest: {
              calldata: "0xdeadbeef",
              to: "0x1111111111111111111111111111111111111111",
            },
          },
        },
      ]);
      throw new Error("expected parseTokenSimulationFeed to reject unsafe provider payload");
    } catch (error) {
      expect(error).toMatchObject({
        code: "INVARIANT_FAILED",
        message: "Invalid token simulation feed entry",
        details: { entry: { unknown: ["providerRequest"] } },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("0xdeadbeef");
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain(
        "0x1111111111111111111111111111111111111111",
      );
    }

    try {
      parseTokenSimulationFeed([
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          approval: {
            unexpectedSpender: true,
            setApprovalForAll: {
              operator: "0x1111111111111111111111111111111111111111",
              approved: true,
              calldata: "0x095ea7b3",
            },
          },
        },
      ]);
      throw new Error("expected parseTokenSimulationFeed to reject approval payload");
    } catch (error) {
      expect(error).toMatchObject({
        code: "INVARIANT_FAILED",
        message: "Invalid token simulation feed entry",
        details: { entry: { unknown: ["setApprovalForAll"] } },
      });
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("0x095ea7b3");
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain(
        "0x1111111111111111111111111111111111111111",
      );
    }
  });

  it("loads feed entries from a configured HTTPS safety feed URL", async () => {
    const requests: Array<{ url: string; redirect?: RequestRedirect }> = [];
    const fetchSafetyFeed = async (url: string, init: { redirect?: RequestRedirect }) => {
      requests.push({ url, ...(init.redirect ? { redirect: init.redirect } : {}) });
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            chainId: 59144,
            token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
            level: "spam",
            reasons: ["Remote safety feed: spam token"],
          },
        ],
      };
    };

    await expect(loadTokenSafetyFeedFromEnv(
      { SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "https://safety.example/feed.json" },
      { fetchSafetyFeed },
    )).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "spam",
        reasons: ["Remote safety feed: spam token"],
        executableByDefault: false,
      },
    ]);
    expect(requests).toEqual([{ url: "https://safety.example/feed.json", redirect: "error" }]);
  });

  it("rejects an oversized JSON-only remote safety feed response", async () => {
    await expect(loadTokenSafetyFeedFromEnv(
      { SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "https://safety.example/feed.json" },
      {
        fetchSafetyFeed: async () => ({
          ok: true,
          status: 200,
          json: async () => ["x".repeat(1_100_000)],
        }),
      },
    )).rejects.toThrow("External provider response exceeded the body limit");
  });

  it("streams native response bodies instead of allocating through text()", async () => {
    let textCalled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1_048_577));
        controller.close();
      },
    });
    await expect(loadTokenSafetyFeedFromEnv(
      { SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "https://safety.example/feed.json" },
      {
        fetchSafetyFeed: async () => ({
          ok: true,
          status: 200,
          body,
          text: async () => {
            textCalled = true;
            return "[]";
          },
        }),
      },
    )).rejects.toThrow("External provider response exceeded the body limit");
    expect(textCalled).toBe(false);
  });

  it("aborts an in-flight remote safety feed request", async () => {
    const controller = new AbortController();
    let providerCalls = 0;
    const operation = loadTokenSafetyFeedFromEnv(
      { SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "https://safety.example/feed.json" },
      {
        abortSignal: controller.signal,
        fetchSafetyFeed: async (_url, init) => {
          providerCalls += 1;
          return new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(new Error("provider aborted")), { once: true });
            controller.abort();
          });
        },
      },
    );

    await expect(operation).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "preview_cancelled" },
    });
    expect(providerCalls).toBe(1);
  });

  it("loads GoPlus token security risk downgrades for configured token candidates", async () => {
    const requests: Array<{ url: string; authorization?: string }> = [];
    const fetchSafetyFeed = async (url: string, init: { headers?: Record<string, string> }) => {
      const authorization = init.headers?.authorization;
      requests.push({ url, ...(authorization ? { authorization } : {}) });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 1,
          result: {
            "0x1789e0043623282d5dcc7f213d703c6d8bafbb04": {
              ...safeGoPlusRiskFields(),
              is_honeypot: "1",
            },
          },
        }),
      };
    };

    await expect(loadTokenSafetyFeedFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
      },
      {
        fetchSafetyFeed,
        tokenCandidates: [
          {
            chainId: 59144,
            token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
            symbol: "LINEA",
            decimals: 18,
          },
        ],
      },
    )).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unsellable",
        reasons: ["GoPlus token security: is_honeypot"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
    expect(requests).toEqual([
      {
        url: "https://api.gopluslabs.io/api/v1/token_security/59144?contract_addresses=0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        authorization: "Bearer goplus-token",
      },
    ]);
  });

  it("parses textual GoPlus boolean flags before classifying hard-block risks", async () => {
    const fetchSafetyFeed = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        code: 1,
        result: {
          "0x1789e0043623282d5dcc7f213d703c6d8bafbb04": {
            ...safeGoPlusRiskFields(),
            is_honeypot: "true",
            cannot_sell_all: "yes",
            is_blacklisted: "false",
            is_open_source: "yes",
          },
        },
      }),
    });

    await expect(loadTokenSafetyFeedFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
      },
      {
        fetchSafetyFeed,
        tokenCandidates: [
          {
            chainId: 59144,
            token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
            symbol: "LINEA",
            decimals: 18,
          },
        ],
      },
    )).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unsellable",
        reasons: [
          "GoPlus token security: is_honeypot",
          "GoPlus token security: cannot_sell_all",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it.each(["false", "no"] as const)(
    "parses textual GoPlus is_open_source=%s as an owner/control warning",
    async (isOpenSource) => {
      const fetchSafetyFeed = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          code: 1,
          result: {
            "0x1789e0043623282d5dcc7f213d703c6d8bafbb04": {
              ...safeGoPlusRiskFields(),
              is_open_source: isOpenSource,
            },
          },
        }),
      });

      await expect(loadTokenSafetyFeedFromEnv(
        {
          SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
          SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
        },
        {
          fetchSafetyFeed,
          tokenCandidates: [
            {
              chainId: 59144,
              token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
              symbol: "LINEA",
              decimals: 18,
            },
          ],
        },
      )).resolves.toEqual([
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          level: "suspicious",
          reasons: ["GoPlus token security warning: is_open_source=0"],
          executableByDefault: true,
          executionEligibility: "AUTO_ELIGIBLE",
        },
      ]);
    },
  );

  it("hard-blocks GoPlus high tax and mutable trading controls", async () => {
    const fetchSafetyFeed = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        code: 1,
        result: {
          "0x1789e0043623282d5dcc7f213d703c6d8bafbb04": {
            ...safeGoPlusRiskFields(),
            slippage_modifiable: "1",
            personal_slippage_modifiable: "1",
            trading_cooldown: "1",
            buy_tax: "0.05",
            sell_tax: "0.12",
          },
        },
      }),
    });

    await expect(loadTokenSafetyFeedFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
      },
      {
        fetchSafetyFeed,
        tokenCandidates: [
          {
            chainId: 59144,
            token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
            symbol: "LINEA",
            decimals: 18,
          },
        ],
      },
    )).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: [
          "GoPlus token security: slippage_modifiable",
          "GoPlus token security: personal_slippage_modifiable",
          "GoPlus token security: trading_cooldown",
          "GoPlus token security: buy_tax 500 bps",
          "GoPlus token security: sell_tax 1200 bps",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("hard-blocks GoPlus proxy and mintability flags", async () => {
    const fetchSafetyFeed = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        code: 1,
        result: {
          "0x1789e0043623282d5dcc7f213d703c6d8bafbb04": {
            ...safeGoPlusRiskFields(),
            is_proxy: "1",
            is_mintable: "1",
            is_open_source: "0",
          },
        },
      }),
    });

    await expect(loadTokenSafetyFeedFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
      },
      {
        fetchSafetyFeed,
        tokenCandidates: [
          {
            chainId: 59144,
            token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
            symbol: "LINEA",
            decimals: 18,
          },
        ],
      },
    )).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "suspicious",
        reasons: [
          "GoPlus token security: is_proxy",
          "GoPlus token security: is_mintable",
        ],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("does not let GoPlus token security mark candidates executable when no risk flags are present", async () => {
    const result = await loadTokenSafetyFeedWithEvidenceFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
      },
      {
        fetchSafetyFeed: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            code: 1,
            result: {
              "0x1789e0043623282d5dcc7f213d703c6d8bafbb04": {
                ...safeGoPlusRiskFields(),
              },
            },
          }),
        }),
        tokenCandidates: [
          {
            chainId: 59144,
            token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
            symbol: "LINEA",
            decimals: 18,
          },
        ],
      },
    );

    expect(result.entries).toEqual([]);
    expect([...result.goPlusEvidenceByToken.values()]).toEqual([
      expect.objectContaining({
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        honeypot: false,
        blacklisted: false,
        sourceFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/u),
        evidenceFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/u),
      }),
    ]);
  });

  it("matches complete GoPlus evidence returned under a mixed-case token key", async () => {
    const result = await loadTokenSafetyFeedWithEvidenceFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
      },
      {
        fetchSafetyFeed: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            code: 1,
            result: {
              "0x1789E0043623282d5Dcc7F213D703c6d8BAFbb04": safeGoPlusRiskFields(),
            },
          }),
        }),
        tokenCandidates: [{
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        }],
      },
    );

    expect(result.entries).toEqual([]);
    expect([...result.goPlusEvidenceByToken.values()]).toEqual([
      expect.objectContaining({
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        honeypot: false,
        evidenceFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/u),
      }),
    ]);
  });

  it("hard-blocks unsafe GoPlus evidence returned under a mixed-case token key", async () => {
    await expect(loadTokenSafetyFeedFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
      },
      {
        fetchSafetyFeed: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            code: 1,
            result: {
              "0x1789E0043623282d5Dcc7F213D703c6d8BAFbb04": {
                ...safeGoPlusRiskFields(),
                is_honeypot: "1",
              },
            },
          }),
        }),
        tokenCandidates: [{
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        }],
      },
    )).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unsellable",
        reasons: ["GoPlus token security: is_honeypot"],
        executableByDefault: false,
        executionEligibility: "HARD_BLOCKED",
      },
    ]);
  });

  it("does not reuse incomplete GoPlus evidence returned under a mixed-case token key", async () => {
    const incompleteRisk = safeGoPlusRiskFields();
    delete incompleteRisk.is_proxy;

    const result = await loadTokenSafetyFeedWithEvidenceFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
      },
      {
        fetchSafetyFeed: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            code: 1,
            result: {
              "0x1789E0043623282d5Dcc7F213D703c6d8BAFbb04": incompleteRisk,
            },
          }),
        }),
        tokenCandidates: [{
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        }],
      },
    );

    expect(result.entries).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unknown",
        reasons: ["GoPlus token security warning: incomplete risk evidence"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      },
    ]);
    expect(result.goPlusEvidenceByToken.size).toBe(0);
  });

  it("keeps incomplete GoPlus token security as an executable warning", async () => {
    const incompleteRisk = safeGoPlusRiskFields();
    delete incompleteRisk.is_proxy;

    const result = await loadTokenSafetyFeedWithEvidenceFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
      },
      {
        fetchSafetyFeed: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            code: 1,
            result: {
              "0x1789e0043623282d5dcc7f213d703c6d8bafbb04": incompleteRisk,
            },
          }),
        }),
        tokenCandidates: [{
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        }],
      },
    );

    expect(result.entries).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unknown",
        reasons: ["GoPlus token security warning: incomplete risk evidence"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      },
    ]);
    expect(result.goPlusEvidenceByToken.size).toBe(0);
  });

  it("keeps omitted GoPlus token security as an executable warning", async () => {
    await expect(loadTokenSafetyFeedFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
      },
      {
        fetchSafetyFeed: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            code: 1,
            result: {},
          }),
        }),
        tokenCandidates: [{
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        }],
      },
    )).resolves.toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unknown",
        reasons: ["GoPlus token security warning: omitted requested token security evidence"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      },
    ]);
  });

  it("fails closed when GoPlus token security is enabled without an API token", () => {
    expect(() => validateTokenSafetyFeedConfig({
      SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
    })).toThrow("SWEEP_DUST_GOPLUS_API_TOKEN is required when GoPlus token security is enabled");
  });

  it("rejects a custom GoPlus base URL before the native transport can receive its bearer token", () => {
    expect(() => validateTokenSafetyFeedConfig({
      SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
      SWEEP_DUST_GOPLUS_API_TOKEN: "test-token",
      SWEEP_DUST_GOPLUS_BASE_URL: "https://untrusted.example/api/v1/",
    })).toThrow("must use the official GoPlus token-security base URL with native fetch");
  });

  it("sends the GoPlus bearer token through native fetch only to the official endpoint", async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      expect(url.toString()).toMatch(/^https:\/\/api\.gopluslabs\.io\/api\/v1\/token_security\/59144\?/);
      expect((init?.headers as Record<string, string> | undefined)?.authorization).toBe("Bearer test-token");
      return new Response(JSON.stringify({
        code: 1,
        result: {
          "0x1789e0043623282d5dcc7f213d703c6d8bafbb04": safeGoPlusRiskFields(),
        },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(loadTokenSafetyFeedFromEnv(
        {
          SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
          SWEEP_DUST_GOPLUS_API_TOKEN: "test-token",
        },
        {
          tokenCandidates: [{
            chainId: 59144,
            token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
            symbol: "LINEA",
            decimals: 18,
          }],
        },
      )).resolves.toEqual([]);
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("allows a custom GoPlus endpoint only behind an injected fetch transport", async () => {
    const requests: string[] = [];
    await expect(loadTokenSafetyFeedFromEnv(
      {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "test-token",
        SWEEP_DUST_GOPLUS_BASE_URL: "https://test-provider.invalid/api/v1/",
      },
      {
        fetchSafetyFeed: async (url) => {
          requests.push(url);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              code: 1,
              result: {
                "0x1789e0043623282d5dcc7f213d703c6d8bafbb04": safeGoPlusRiskFields(),
              },
            }),
          };
        },
        tokenCandidates: [{
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        }],
      },
    )).resolves.toEqual([]);
    expect(requests[0]).toMatch(/^https:\/\/test-provider\.invalid\/api\/v1\/token_security\/59144\?/);
  });

  it("rejects non-HTTPS remote safety feed URLs", () => {
    expect(() => validateTokenSafetyFeedConfig({
      SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "http://safety.example/feed.json",
    })).toThrow("SWEEP_DUST_TOKEN_SAFETY_FEED_URL must use https://");
  });

  it("does not treat a configured body SHA as authority for native remote safety-feed fetch", () => {
    expect(() => validateTokenSafetyFeedConfig({
      SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "https://untrusted.example/feed.json",
      SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256: "0".repeat(64),
    })).toThrow("requires an injected fetch transport; native remote safety-feed fetch is disabled");
  });

  it("fails closed when the remote safety feed returns a non-2xx response", async () => {
    await expect(loadTokenSafetyFeedFromEnv(
      { SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "https://safety.example/feed.json" },
      {
        fetchSafetyFeed: async () => ({
          ok: false,
          status: 503,
          json: async () => [],
        }),
      },
    )).rejects.toThrow("Token safety feed URL returned HTTP 503");
  });

  it("verifies the exact response-body SHA for an injected remote safety-feed transport", async () => {
    const body = JSON.stringify([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "unsellable",
      },
    ]);
    const expectedSha256 = createHash("sha256").update(body, "utf8").digest("hex");

    await expect(loadTokenSafetyFeedFromEnv(
      {
        SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "https://safety.example/feed.json",
        SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256: expectedSha256,
      },
      {
        fetchSafetyFeed: async () => ({
          ok: true,
          status: 200,
          text: async () => body,
        }),
      },
    )).resolves.toEqual([
      expect.objectContaining({
        level: "unsellable",
        executableByDefault: false,
      }),
    ]);
  });

  it("fails closed when configured remote safety feed SHA-256 does not match", async () => {
    await expect(loadTokenSafetyFeedFromEnv(
      {
        SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "https://safety.example/feed.json",
        SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256: "0".repeat(64),
      },
      {
        fetchSafetyFeed: async () => ({
          ok: true,
          status: 200,
          text: async () => "[]",
        }),
      },
    )).rejects.toThrow("Token safety feed URL SHA-256 mismatch");
  });

  it("rejects malformed configured remote safety feed SHA-256 values", () => {
    expect(() => validateTokenSafetyFeedConfig({
      SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "https://safety.example/feed.json",
      SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256: "not-a-hash",
    })).toThrow("SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256 must be a 64-character hex string");
  });
});

function safeGoPlusRiskFields(): Record<string, string> {
  return {
    is_honeypot: "0",
    cannot_sell_all: "0",
    is_blacklisted: "0",
    is_proxy: "0",
    is_mintable: "0",
    hidden_owner: "0",
    selfdestruct: "0",
    external_call: "0",
    owner_change_balance: "0",
    can_take_back_ownership: "0",
    slippage_modifiable: "0",
    personal_slippage_modifiable: "0",
    trading_cooldown: "0",
    is_open_source: "1",
    buy_tax: "0",
    sell_tax: "0",
  };
}
