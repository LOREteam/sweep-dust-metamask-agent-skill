import { describe, expect, it } from "vitest";

import type { DustBalance, HexAddress } from "../src/domain/types.js";
import { ConservativeRiskEngine } from "../src/risk/riskEngine.js";

const allowlistedToken = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as HexAddress;
const blocklistedToken = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress;
const unknownToken = "0xcccccccccccccccccccccccccccccccccccccccc" as HexAddress;

describe("ConservativeRiskEngine", () => {
  it("marks global allowlisted tokens safe and executable by default", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [allowlistedToken],
      blocklist: [],
    });

    await expect(engine.assess(dustBalance({ token: allowlistedToken }))).resolves.toEqual({
      chainId: 1,
      token: allowlistedToken,
      level: "safe",
      reasons: ["Token is allowlisted"],
      executableByDefault: true,
    });
  });

  it("marks global blocklisted tokens spam and not executable by default", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [],
      blocklist: [blocklistedToken],
    });

    await expect(engine.assess(dustBalance({ token: blocklistedToken }))).resolves.toEqual({
      chainId: 1,
      token: blocklistedToken,
      level: "spam",
      reasons: ["Token is blocklisted"],
      executableByDefault: false,
    });
  });

  it("marks unlisted tokens unknown and not executable by default", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [],
      blocklist: [],
    });

    await expect(engine.assess(dustBalance({ token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "unknown",
      reasons: ["Token is not allowlisted"],
      executableByDefault: false,
    });
  });

  it("keeps adaptive unknown tokens blocked without complete positive admission evidence", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [],
      blocklist: [],
      unknownTokenMode: "adaptive",
    });

    await expect(engine.assess(dustBalance({ token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "unknown",
      reasons: ["Adaptive admission blocked: complete positive provider evidence is unavailable"],
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });
  });

  it("uses positive adaptive admission evidence when present and blocks tokens without it", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [],
      blocklist: [],
      unknownTokenMode: "adaptive",
      requireAdaptiveAdmission: true,
      adaptiveAdmission: [
        {
          chainId: 1,
          token: unknownToken,
          level: "safe",
          reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
          executableByDefault: true,
        },
      ],
    });

    await expect(engine.assess(dustBalance({ token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "safe",
      reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
      executableByDefault: true,
    });
    await expect(engine.assess(dustBalance({ token: "0xdddddddddddddddddddddddddddddddddddddddd" }))).resolves.toEqual({
      chainId: 1,
      token: "0xdddddddddddddddddddddddddddddddddddddddd",
      level: "unknown",
      reasons: ["Adaptive admission blocked: complete positive provider evidence is unavailable"],
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });
  });

  it("returns non-executable adaptive admission verdicts when evidence blocks execution", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [],
      blocklist: [],
      unknownTokenMode: "adaptive",
      requireAdaptiveAdmission: true,
      adaptiveAdmission: [
        {
          chainId: 1,
          token: unknownToken,
          level: "suspicious",
          reasons: ["Adaptive admission blocked: GoPlus reports proxy risk"],
          executableByDefault: false,
        },
      ],
    });

    await expect(engine.assess(dustBalance({ token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "suspicious",
      reasons: ["Adaptive admission blocked: GoPlus reports proxy risk"],
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });
  });

  it("admits benign warning-tier adaptive evidence when it is explicitly auto eligible", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [],
      blocklist: [],
      unknownTokenMode: "adaptive",
      adaptiveAdmission: [{
        chainId: 1,
        token: unknownToken,
        level: "suspicious",
        reasons: ["Adaptive admission warning: incomplete security coverage"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      }],
    });

    await expect(engine.assess(dustBalance({ token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "suspicious",
      reasons: ["Adaptive admission warning: incomplete security coverage"],
      executableByDefault: true,
      executionEligibility: "AUTO_ELIGIBLE",
    });
  });

  it("keeps safety feed downgrades authoritative for adaptively admitted tokens", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [],
      blocklist: [],
      unknownTokenMode: "adaptive",
      safetyFeed: [
        {
          chainId: 1,
          token: unknownToken,
          level: "unsellable",
          reasons: ["Safety feed: honeypot detected"],
        },
      ],
    });

    await expect(engine.assess(dustBalance({ token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "unsellable",
      reasons: ["Safety feed: honeypot detected"],
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });
  });

  it("does not let warning-tier safety evidence admit an unknown token", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [],
      blocklist: [],
      unknownTokenMode: "adaptive",
      safetyFeed: [{
        chainId: 1,
        token: unknownToken,
        level: "suspicious",
        reasons: ["GoPlus token security warning: owner mint risk"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      }],
    });

    await expect(engine.assess(dustBalance({ token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "suspicious",
      reasons: ["GoPlus token security warning: owner mint risk"],
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });
  });

  it("keeps explicit dangerous safety evidence hard-blocked when merged with safe labels", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [unknownToken],
      blocklist: [],
      safetyFeed: [
        {
          chainId: 1,
          token: unknownToken,
          level: "safe",
          reasons: ["Local feed: reviewed token identity"],
          executableByDefault: true,
        },
        {
          chainId: 1,
          token: unknownToken,
          level: "suspicious",
          reasons: ["GoPlus token security: owner mint risk"],
          executableByDefault: false,
          executionEligibility: "HARD_BLOCKED",
        },
      ],
    });

    await expect(engine.assess(dustBalance({ token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "suspicious",
      reasons: [
        "Local feed: reviewed token identity",
        "GoPlus token security: owner mint risk",
      ],
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });
  });

  it("keeps hard-block safety evidence authoritative over warning-tier evidence", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [unknownToken],
      blocklist: [],
      safetyFeed: [
        {
          chainId: 1,
          token: unknownToken,
          level: "suspicious",
          reasons: ["GoPlus token security warning: mutable fee risk"],
          executableByDefault: true,
          executionEligibility: "AUTO_ELIGIBLE",
        },
        {
          chainId: 1,
          token: unknownToken,
          level: "unsellable",
          reasons: ["Simulation: cannot sell all"],
          executableByDefault: false,
          executionEligibility: "HARD_BLOCKED",
        },
      ],
    });

    await expect(engine.assess(dustBalance({ token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "unsellable",
      reasons: [
        "GoPlus token security warning: mutable fee risk",
        "Simulation: cannot sell all",
      ],
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });
  });

  it("does not let warning-tier auto eligibility override an implicit unsellable block", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [unknownToken],
      blocklist: [],
      safetyFeed: [
        {
          chainId: 1,
          token: unknownToken,
          level: "suspicious",
          reasons: ["Provider warning: incomplete metadata"],
          executableByDefault: true,
          executionEligibility: "AUTO_ELIGIBLE",
        },
        {
          chainId: 1,
          token: unknownToken,
          level: "unsellable",
          reasons: ["Simulation: cannot sell"],
          executableByDefault: false,
        },
      ],
    });

    await expect(engine.assess(dustBalance({ token: unknownToken }))).resolves.toMatchObject({
      level: "unsellable",
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });
  });

  it("matches configured token addresses case-insensitively", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [allowlistedToken.toUpperCase()],
      blocklist: [blocklistedToken.toUpperCase()],
    });

    await expect(engine.assess(dustBalance({ token: allowlistedToken }))).resolves.toMatchObject({
      level: "safe",
      reasons: ["Token is allowlisted"],
    });
    await expect(engine.assess(dustBalance({ token: blocklistedToken }))).resolves.toMatchObject({
      level: "spam",
      reasons: ["Token is blocklisted"],
    });
  });

  it("marks chain-scoped allowlisted tokens safe only on the matching chain", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [{ chainId: 1, token: allowlistedToken }],
      blocklist: [],
    });

    await expect(engine.assess(dustBalance({ chainId: 1, token: allowlistedToken }))).resolves.toMatchObject({
      chainId: 1,
      token: allowlistedToken,
      level: "safe",
      reasons: ["Token is allowlisted"],
      executableByDefault: true,
    });
    await expect(engine.assess(dustBalance({ chainId: 10, token: allowlistedToken }))).resolves.toMatchObject({
      chainId: 10,
      token: allowlistedToken,
      level: "unknown",
      reasons: ["Token is not allowlisted"],
      executableByDefault: false,
    });
  });

  it("uses blocklist when the same chain and token are both allowlisted and blocklisted", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [{ chainId: 1, token: allowlistedToken }],
      blocklist: [{ chainId: 1, token: allowlistedToken }],
    });

    await expect(engine.assess(dustBalance({ chainId: 1, token: allowlistedToken }))).resolves.toEqual({
      chainId: 1,
      token: allowlistedToken,
      level: "spam",
      reasons: ["Token is blocklisted"],
      executableByDefault: false,
    });
  });

  it("honors curated non-executable risk metadata from allowlist entries", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [
        {
          chainId: 1,
          token: allowlistedToken,
          level: "suspicious",
          reasons: ["Curated as suspicious"],
          executableByDefault: false,
        },
      ],
      blocklist: [],
    });

    await expect(engine.assess(dustBalance({ chainId: 1, token: allowlistedToken }))).resolves.toEqual({
      chainId: 1,
      token: allowlistedToken,
      level: "suspicious",
      reasons: ["Curated as suspicious"],
      executableByDefault: false,
    });
  });

  it("treats string entries as explicit global risk entries", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [allowlistedToken],
      blocklist: [blocklistedToken],
    });

    await expect(engine.assess(dustBalance({ chainId: 1, token: allowlistedToken }))).resolves.toMatchObject({
      chainId: 1,
      level: "safe",
    });
    await expect(engine.assess(dustBalance({ chainId: 10, token: allowlistedToken }))).resolves.toMatchObject({
      chainId: 10,
      level: "safe",
    });
    await expect(engine.assess(dustBalance({ chainId: 10, token: blocklistedToken }))).resolves.toMatchObject({
      chainId: 10,
      level: "spam",
    });
  });

  it("downgrades allowlisted tokens when a safety feed reports unsafe risk", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [allowlistedToken],
      blocklist: [],
      safetyFeed: [
        {
          chainId: 1,
          token: allowlistedToken,
          level: "unsellable",
          reasons: ["Safety feed: honeypot detected"],
        },
      ],
    });

    await expect(engine.assess(dustBalance({ chainId: 1, token: allowlistedToken }))).resolves.toEqual({
      chainId: 1,
      token: allowlistedToken,
      level: "unsellable",
      reasons: ["Safety feed: honeypot detected"],
      executableByDefault: false,
    });
  });

  it("downgrades allowlisted tokens when a safety feed explicitly disables execution", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [allowlistedToken],
      blocklist: [],
      safetyFeed: [
        {
          chainId: 1,
          token: allowlistedToken,
          level: "safe",
          reasons: ["Safety feed: liquidity is temporarily too thin"],
          executableByDefault: false,
        },
      ],
    });

    await expect(engine.assess(dustBalance({ chainId: 1, token: allowlistedToken }))).resolves.toEqual({
      chainId: 1,
      token: allowlistedToken,
      level: "safe",
      reasons: ["Safety feed: liquidity is temporarily too thin"],
      executableByDefault: false,
    });
  });

  it("keeps the strictest safety verdict when later feeds repeat the same token", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [allowlistedToken],
      blocklist: [],
      safetyFeed: [
        {
          chainId: 1,
          token: allowlistedToken,
          level: "unsellable",
          reasons: ["Simulation: honeypot detected"],
          executableByDefault: false,
        },
        {
          chainId: 1,
          token: allowlistedToken,
          level: "safe",
          reasons: ["Remote feed says safe"],
          executableByDefault: true,
        },
      ],
    });

    await expect(engine.assess(dustBalance({ chainId: 1, token: allowlistedToken }))).resolves.toEqual({
      chainId: 1,
      token: allowlistedToken,
      level: "unsellable",
      reasons: ["Simulation: honeypot detected", "Remote feed says safe"],
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });
  });

  it("does not let a safety feed upgrade unknown tokens into executable tokens", async () => {
    const engine = new ConservativeRiskEngine({
      allowlist: [],
      blocklist: [],
      safetyFeed: [
        {
          chainId: 1,
          token: unknownToken,
          level: "safe",
          reasons: ["External feed says safe"],
          executableByDefault: true,
        },
      ],
    });

    await expect(engine.assess(dustBalance({ chainId: 1, token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "unknown",
      reasons: ["Token is not allowlisted"],
      executableByDefault: false,
    });
  });

  it("consults adaptiveAdmissionAssessments for metadata-only curated unknown stubs only in adaptive mode", async () => {
    const stubEntry = {
      chainId: 1,
      token: unknownToken,
      level: "unknown" as const,
      reasons: ["Metadata-only canonical candidate"],
      executableByDefault: false,
    };
    const positiveAdmission = {
      chainId: 1,
      token: unknownToken,
      level: "safe" as const,
      reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
      executableByDefault: true,
    };

    const safeOnlyEngine = new ConservativeRiskEngine({
      allowlist: [stubEntry],
      blocklist: [],
      unknownTokenMode: "block",
      adaptiveAdmission: [positiveAdmission],
    });
    await expect(safeOnlyEngine.assess(dustBalance({ token: unknownToken }))).resolves.toMatchObject({
      level: "unknown",
      executableByDefault: false,
    });

    const adaptiveAdmittedEngine = new ConservativeRiskEngine({
      allowlist: [stubEntry],
      blocklist: [],
      unknownTokenMode: "adaptive",
      adaptiveAdmission: [positiveAdmission],
    });
    await expect(adaptiveAdmittedEngine.assess(dustBalance({ token: unknownToken }))).resolves.toEqual({
      chainId: 1,
      token: unknownToken,
      level: "safe",
      reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
      executableByDefault: true,
    });

    const adaptiveWithoutEvidenceEngine = new ConservativeRiskEngine({
      allowlist: [stubEntry],
      blocklist: [],
      unknownTokenMode: "adaptive",
    });
    await expect(adaptiveWithoutEvidenceEngine.assess(dustBalance({ token: unknownToken }))).resolves.toMatchObject({
      level: "unknown",
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });

    const blocklistedEngine = new ConservativeRiskEngine({
      allowlist: [stubEntry],
      blocklist: [{ chainId: 1, token: unknownToken }],
      unknownTokenMode: "adaptive",
      adaptiveAdmission: [positiveAdmission],
    });
    await expect(blocklistedEngine.assess(dustBalance({ token: unknownToken }))).resolves.toMatchObject({
      level: "spam",
      executableByDefault: false,
    });

    const curatedHardBlockedEngine = new ConservativeRiskEngine({
      allowlist: [{ ...stubEntry, executionEligibility: "HARD_BLOCKED" }],
      blocklist: [],
      unknownTokenMode: "adaptive",
      adaptiveAdmission: [positiveAdmission],
    });
    await expect(curatedHardBlockedEngine.assess(dustBalance({ token: unknownToken }))).resolves.toMatchObject({
      level: "unknown",
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    });

    const safetyFeedDowngradedEngine = new ConservativeRiskEngine({
      allowlist: [stubEntry],
      blocklist: [],
      safetyFeed: [{
        chainId: 1,
        token: unknownToken,
        level: "unsellable",
        reasons: ["Safety feed: honeypot"],
        executableByDefault: false,
      }],
      unknownTokenMode: "adaptive",
      adaptiveAdmission: [positiveAdmission],
    });
    await expect(safetyFeedDowngradedEngine.assess(dustBalance({ token: unknownToken }))).resolves.toMatchObject({
      level: "unsellable",
      executableByDefault: false,
    });
  });
});

function dustBalance(overrides: Partial<DustBalance> = {}): DustBalance {
  return {
    chainId: 1,
    token: unknownToken,
    symbol: "USDC",
    decimals: 6,
    balanceRaw: 1n,
    humanAmount: "1",
    usdValue: "1",
    isDust: true,
    ...overrides,
  };
}
