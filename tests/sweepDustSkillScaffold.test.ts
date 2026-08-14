import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { REVIEWED_AGENT_WALLET_CLI_VERSION } from "../src/config/agentWalletCliContract.js";

describe("Sweep Dust Agent Skill scaffold", () => {
  const skillRoot = join(process.cwd(), "skills", "sweep-dust");

  it("is packaged in the MetaMask agent-skills shape", () => {
    const skillPath = join(skillRoot, "SKILL.md");
    const contractPath = join(skillRoot, "references", "contract.md");
    const safetyPath = join(skillRoot, "references", "safety.md");
    const workflowPath = join(skillRoot, "workflows", "sweep.md");

    expect(existsSync(skillPath)).toBe(true);
    expect(existsSync(contractPath)).toBe(true);
    expect(existsSync(safetyPath)).toBe(true);
    expect(existsSync(workflowPath)).toBe(true);
    expect(existsSync(join(skillRoot, "package.json"))).toBe(false);

    const skill = readFileSync(skillPath, "utf8");
    const contract = readFileSync(contractPath, "utf8");
    const safety = readFileSync(safetyPath, "utf8");
    const workflow = readFileSync(workflowPath, "utf8");

    expect(skill).toContain("name: sweep-dust");
    expect(skill).toContain("references/contract.md");
    expect(skill).toContain("references/safety.md");
    expect(skill).toContain("workflows/sweep.md");
    expect(skill).toContain("MetaMask Agent Wallet");

    for (const command of ["preflight", "inventory", "preview", "refine", "status"]) {
      expect(contract).toContain(`scripts/sweep-dust.mjs ${command}`);
    }
    expect(contract).toContain("The parser recognizes `preflight`, `inventory`, `preview`, `refine`, `consent`, `execute`, and `status`");
    expect(contract).toContain("`agent_wallet_execution_authority`");
    expect(contract).toContain("Preview and registry hashes");
    expect(contract).toContain("never user-entered fields");

    expect(safety).toContain("Do not accept raw calldata");
    expect(safety).toContain("GoPlus hard-danger verdicts");
    expect(safety).toContain("warning-tier");
    expect(safety).toContain("chain by chain");

    expect(workflow).toContain("scripts/sweep-dust.mjs inventory");
    expect(workflow).toContain("Current Stop Boundary");
    expect(workflow).toContain("quote-only");
  });
  it("pins Skill package metadata and preflight in the upstream MetaMask agent-skills style", () => {
    const skill = readFileSync(join(skillRoot, "SKILL.md"), "utf8");

    expect(skill).toContain("metadata:");
    expect(skill).toContain("author:");
    expect(skill).toContain("version: \"0.1.0\"");
    expect(skill).toContain(`cliVersion: "${REVIEWED_AGENT_WALLET_CLI_VERSION}"`);
    expect(skill).toContain("## Preflight");
    expect(skill).toContain("mm --version");
    expect(skill).toContain("scripts/sweep-dust.mjs --preflight");
    expect(skill).toContain(
      `Preview requires CLI \`${REVIEWED_AGENT_WALLET_CLI_VERSION}\``,
    );
    expect(skill).toContain("Any other version remains unsupported until compatibility tests approve it");
    expect(skill).toContain("## Command Discovery");
    expect(skill).toContain("guess flags from memory");
    expect(skill).toContain("## Output Rules");
    expect(skill).toContain("ordinary flow");
    expect(skill).toContain("maximum slippage, and maximum fee per operation");
    expect(skill).toContain("Do not expose quote ids, polling ids, transaction hashes");
    expect(skill).toContain("## Credential Safety");
    expect(skill).toContain("Never store, log, or display private keys, mnemonics, passwords, or auth tokens");
  });

  it("documents the complete Skill preview, inventory parity, and execute contract fields", () => {
    const contract = readFileSync(join(skillRoot, "references", "contract.md"), "utf8");

    for (const field of [
      "skill",
      "summary",
      "consent",
      "inventoryParity",
      "previewIntent",
      "blockedDiagnosticCounts",
      "blockedDiagnosticDetails",
      "blockedReasonGroups",
      "blockedReasonExplanations",
      "readOnlyRawBalanceUnavailable",
      "redacted: true",
      "agent_wallet_execution_authority",
    ]) {
      expect(contract).toContain(field);
    }

    expect(contract).toContain("Ordinary UI controls");
    expect(contract).toContain("Advanced/Operator details");
    expect(contract).toContain("does not return the internal plan");
    expect(contract).toContain("does not expose token addresses, wallet addresses, raw reasons");
    expect(contract).toContain("Sanitized token symbols are display-only labels");
    expect(contract).toContain("Every displayed ERC-20 or native row has `assetType`");
    expect(contract).toContain("complete review surface through the shared 512-row cap");
    expect(contract).toContain("displayedCount");
    expect(contract).toContain("hiddenCount");
    expect(contract).toContain("`truncated` must be false");
    expect(contract).toContain("non-address token fingerprint");
    expect(contract).toContain("expected and minimum native output");
    expect(contract).toContain("safe `executionGroups`");
  });

  it("documents the complete sweep workflow over the Skill contract", () => {
    const workflow = readFileSync(join(skillRoot, "workflows", "sweep.md"), "utf8");

    for (const phrase of [
      "scripts/sweep-dust.mjs inventory",
      "bundled `refine`",
      "inventoryParity",
      "blockedDiagnosticDetails",
      "blockedReasonExplanations",
      "readOnlyRawBalanceUnavailable",
      "--preview-intent-token",
      "agent_wallet_execution_authority",
      "quote-only",
      "does not request consent, forward a password, wait for MFA, or submit a swap",
      "quoted Preview and consent become stale",
      "sequential and non-atomic",
      "no raw calldata",
      "no quote ids",
      "ordinary flow",
      "Prior approval or consent never carries over",
    ]) {
      expect(workflow).toContain(phrase);
    }
  });

  it("keeps Skill execution inside the bundled runtime and forbids direct Agent Wallet commands", () => {
    const skill = readFileSync(join(skillRoot, "SKILL.md"), "utf8");
    const workflow = readFileSync(join(skillRoot, "workflows", "sweep.md"), "utf8");
    const safety = readFileSync(join(skillRoot, "references", "safety.md"), "utf8");

    for (const document of [skill, workflow, safety]) {
      expect(document).toContain("Do not call `mm swap`, `mm execute`, or any Agent Wallet execute command directly");
    }
    expect(skill).toContain("Use only bundled `preflight`, `inventory`, `preview`, and `refine` for the current product flow");
    expect(workflow).toContain("Use only bundled `preflight`, `inventory`, `preview`, and `refine` for the current product flow");
    expect(safety).toContain("Use only the bundled `preflight`, `inventory`, `preview`, `refine`, `consent`, `execute`, and `status` commands");
    expect(safety).toContain("token mappings and quote handles stay encrypted inside local runtime state and the Agent Wallet boundary");
  });
  it("documents the production safety boundary for Skill execution", () => {
    const safety = readFileSync(join(skillRoot, "references", "safety.md"), "utf8");

    for (const phrase of [
      "previewHash",
      "tokenRegistryHash",
      "previewIntentToken",
      "consentProof",
      "ordinary UI/Skill flow",
      "resolves the active Preview token internally",
      "idempotencyKey",
      "EXECUTE_REAL_SWAPS",
      "External comparison-provider adapters are not included in the installable Skill runtime or the current MVP",
      "raw Agent Wallet output",
      "quote ids",
      "polling ids",
      "transaction hashes",
      "native gas reserve",
      "Missing liquidity evidence",
      "Missing raw balance",
      "missing decimals",
      "read-only evidence",
      "stale consent",
    ]) {
      expect(safety).toContain(phrase);
    }
  });
  it("documents chain-by-chain partial failure semantics without monolithic failure wording", () => {
    const apiContract = readFileSync(join(process.cwd(), "docs", "api-contract.md"), "utf8");
    const workflow = readFileSync(join(skillRoot, "workflows", "sweep.md"), "utf8");

    expect(apiContract).toContain("failure on one selected source chain is recorded");
    expect(apiContract).toContain("the next source chain may still be attempted");
    expect(apiContract).toContain("previewSummary.summaryLimit");
    expect(apiContract).toContain("zero per-step rows and zero per-skipped-asset rows");
    expect(apiContract).not.toContain("execution failure stops the sequence");
    expect(workflow).toContain("future behavior, not a current package capability");
    expect(workflow).toContain("Execution remains sequential and non-atomic");
  });

  it("documents the MetaMask agent-skills command routing shape and demo path", () => {
    const skill = readFileSync(join(skillRoot, "SKILL.md"), "utf8");
    const demo = readFileSync(join(process.cwd(), "docs", "demo-script.md"), "utf8");
    const skillDoc = readFileSync(join(process.cwd(), "docs", "sweep-dust-skill.md"), "utf8");
    const readme = readFileSync(join(process.cwd(), "README.md"), "utf8");

    expect(skill).toContain("## Command Routing");
    expect(skill).toContain("## Workflows");
    expect(skill).toContain("## Safety Rules");

    expect(demo).toContain("## Demo Flow");
    expect(demo).toContain("quote-only planning flow");
    expect(demo).toContain("quotePlanReady: true");
    expect(demo).toContain("executionAuthorityVerified: false");
    expect(demo).toContain("submissionReady: false");
    expect(demo).toContain("End the demo at review");

    expect(skillDoc).toContain("applied slippage");
    expect(skillDoc).toContain("ordinary flow");
    expect(skillDoc).toContain("without retyping the bound fields");
    expect(skillDoc).toContain("max slippage");
    expect(skillDoc).toContain("execution provider: `metamask-agent-wallet`");
    expect(skillDoc).toContain("serviceFee.enabled:false");
    expect(skillDoc).toContain("readOnlyRawBalanceUnavailable");
    expect(skillDoc).toContain("Do not show external executor choices");
    expect(readme).toContain("MVP charges no additional Sweep Dust service fee");
    expect(demo).toContain("Do not call an execute endpoint or `mm swap execute` during this demo");
    expect(demo).toContain("fresh bounded consent");
  });
  it("includes a package index that mirrors the MetaMask agent-skills repository entry point", () => {
    const packageReadme = readFileSync(join(process.cwd(), "skills", "README.md"), "utf8");

    expect(packageReadme).toContain("MetaMask Agent CLI Skills");
    expect(packageReadme).toContain(`@metamask/agent-wallet\` \`${REVIEWED_AGENT_WALLET_CLI_VERSION}\``);
    expect(packageReadme).toContain("current package is quote-only");
    expect(packageReadme).toContain("sweep-dust");
    expect(packageReadme).toContain("skills/sweep-dust/SKILL.md");
    expect(packageReadme).toContain("references/");
    expect(packageReadme).toContain("workflows/");
    expect(packageReadme).toContain("npx skills add");
    expect(packageReadme).toContain("without a separate Sweep Dust server");
    expect(packageReadme).toContain("MetaMask Agent Wallet boundary");
  });
});
