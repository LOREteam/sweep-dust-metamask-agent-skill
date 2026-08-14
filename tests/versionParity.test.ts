import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { SWEEP_DUST_VERSION } from "../src/config/productVersion.js";
import { MINIMUM_NODE_RANGE } from "../src/config/runtimeRequirements.js";
import { apiContract } from "../src/server/apiContract.js";
import { skillSweepDustDescriptor } from "../src/skills/sweepDustSkill.js";

describe("public version parity", () => {
  it("keeps package, API, Skill descriptor, and installable Skill metadata aligned", () => {
    const packageJson = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      version?: unknown;
      engines?: { node?: unknown };
    };
    const skillMarkdown = readFileSync(join(process.cwd(), "skills", "sweep-dust", "SKILL.md"), "utf8");

    expect(packageJson.version).toBe(SWEEP_DUST_VERSION);
    expect(packageJson.engines?.node).toBe(MINIMUM_NODE_RANGE);
    expect(apiContract.version).toBe(SWEEP_DUST_VERSION);
    expect(skillSweepDustDescriptor()).toMatchObject({ version: SWEEP_DUST_VERSION });
    expect(skillMarkdown).toContain(`version: "${SWEEP_DUST_VERSION}"`);
  });
});
