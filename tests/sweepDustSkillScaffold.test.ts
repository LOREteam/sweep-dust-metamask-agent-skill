import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { REVIEWED_AGENT_WALLET_CLI_VERSION } from "../src/config/agentWalletCliContract.js";
import { loadTokenRegistryWithMetadata } from "../src/config/tokenRegistry.js";
import { StaticDemoScanner } from "../src/scanner/scanner.js";
import { LocalPreviewSessionStore } from "../src/skills/localPreviewSessionStore.js";
import { runSkillRuntimeCommand, type SkillRuntimePreviewDependencies } from "../src/skills/skillRuntimeCli.js";

describe("Sweep Dust Agent Skill scaffold", () => {
  const skillRoot = join(process.cwd(), "skills", "sweep-dust");

  it("is packaged in the MetaMask agent-skills shape with Guard Mode + Encrypted BYOK contract", () => {
    const skillPath = join(skillRoot, "SKILL.md");
    const contractPath = join(skillRoot, "references", "contract.md");
    const safetyPath = join(skillRoot, "references", "safety.md");
    const workflowPath = join(skillRoot, "workflows", "sweep.md");
    const permissionsPath = join(skillRoot, "permissions.json");

    expect(existsSync(skillPath)).toBe(true);
    expect(existsSync(contractPath)).toBe(true);
    expect(existsSync(safetyPath)).toBe(true);
    expect(existsSync(workflowPath)).toBe(true);
    expect(existsSync(permissionsPath)).toBe(true);
    expect(existsSync(join(skillRoot, "package.json"))).toBe(false);

    const skill = readFileSync(skillPath, "utf8");
    const contract = readFileSync(contractPath, "utf8");
    const safety = readFileSync(safetyPath, "utf8");
    const workflow = readFileSync(workflowPath, "utf8");
    const permissions = JSON.parse(readFileSync(permissionsPath, "utf8")) as Record<string, unknown>;

    expect(skill).toContain("name: sweep-dust");
    expect(skill).toContain("references/contract.md");
    expect(skill).toContain("references/safety.md");
    expect(skill).toContain("workflows/sweep.md");
    expect(skill).toContain("MetaMask Agent Wallet");
    expect(skill).toContain("Guard Mode (`server-wallet` + `guard`)");
    expect(skill).toContain("Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)");
    expect(skill).toContain("8 Public Commands");
    expect(skill).toContain("512-row `assets` cap");
    expect(skill).toContain("4-stage `skill.flow`");
    expect(skill).toContain("concurrency `4`");

    for (const command of ["preflight", "inventory", "preview", "refine", "consent", "execute", "status"]) {
      expect(contract).toContain(`scripts/sweep-dust.mjs ${command}`);
    }
    expect(contract).toContain("--preflight");
    expect(contract).toContain("8 public commands");
    expect(contract).toContain("--destination-token");
    expect(contract).toContain("--max-total-fees-usd");
    expect(contract).toContain("--allow-uneconomic-swaps` defaults to `false`");
    expect(contract).toContain("runtime.env");
    expect(contract).toContain("stage2_target_conversion_requires_fresh_preview");
    expect(contract).toContain("fresh exact consent");

    expect(safety).toContain("Do not accept raw calldata");
    expect(safety).toContain("GoPlus hard-danger verdicts");
    expect(safety).toContain("warning-tier");
    expect(safety).toContain("chain by chain");
    expect(safety).toContain("Guard Mode (`server-wallet` + `guard`)");
    expect(safety).toContain("Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)");

    expect(workflow).toContain("scripts/sweep-dust.mjs inventory");
    expect(workflow).toContain("scripts/sweep-dust.mjs consent");
    expect(workflow).toContain("scripts/sweep-dust.mjs execute --consent-proof <proof>");
    expect(workflow).toContain("512-row `assets` cap");
    expect(workflow).toContain("stage2_target_conversion_requires_fresh_preview");

    // Cross-shell single-line examples: no backslash line continuations in skill docs.
    for (const doc of [skill, contract, workflow]) {
      expect(doc).not.toMatch(/\\\r?\n/);
    }

    expect(permissions).toMatchObject({
      schemaVersion: 1,
      runtime: "local-skill-bundle",
      executionMode: "guard-mode-execution",
      installTimeExecution: false,
      dynamicDownloads: false,
      telemetry: false,
      remoteSweepService: false,
      wallet: {
        rawSigning: false,
        rawCalldata: false,
        rawTransactionRequests: false,
        guardModeOrEncryptedByok: true,
        quoteHandleExecution: "fresh-exact-consent",
      },
      network: {
        publicEvmRpc: "curated-same-chain-readonly-metadata-and-balance",
        coingeckoNativePrice: "curated-mainnet-native-usd-readonly",
        externalEvidence: "explicit-read-only-consent",
        externalComparisonProviders: false,
        thirdPartyExecution: false,
      },
    });
  });

  it("pins Skill package metadata and preflight in the upstream MetaMask agent-skills style", () => {
    const skill = readFileSync(join(skillRoot, "SKILL.md"), "utf8");

    expect(skill).toContain("metadata:");
    expect(skill).toContain("author:");
    expect(skill).toContain("version: \"0.1.0\"");
    expect(skill).toContain(`cliVersion: "${REVIEWED_AGENT_WALLET_CLI_VERSION}"`);
    expect(skill).toContain("## Preflight");
    expect(skill).toContain("scripts/sweep-dust.mjs preflight");
    expect(skill).toContain("scripts/sweep-dust.mjs --preflight");
    expect(skill).toContain("## Command Discovery");
    expect(skill).toContain("guess flags from memory");
    expect(skill).toContain("maximum slippage");
    expect(skill).toContain("maximum fee per operation");
    expect(skill).toContain("## Credential Safety");
    expect(skill).toContain("Never store, log, display, or ask the user to paste private keys, mnemonics, recovery phrases, passwords, or auth tokens");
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
      "512-row cap",
      "displayedCount === totalCount",
      "hiddenCount === 0",
      "truncated === false",
    ]) {
      expect(contract).toContain(field);
    }

    expect(contract).toContain("Guard Mode (`server-wallet` + `guard`)");
    expect(contract).toContain("Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)");
    expect(contract).toContain("Every displayed ERC-20 or native row has `assetType`");
    expect(contract).toContain("expectedReceive` and `minimumReceive`");
    expect(contract).toContain("safe `executionGroups`");
  });

  it("documents the complete sweep workflow over the Skill contract", () => {
    const workflow = readFileSync(join(skillRoot, "workflows", "sweep.md"), "utf8");

    for (const phrase of [
      "scripts/sweep-dust.mjs inventory",
      "scripts/sweep-dust.mjs refine",
      "inventoryParity",
      "blockedDiagnosticDetails",
      "blockedReasonExplanations",
      "readOnlyRawBalanceUnavailable",
      "--preview-intent-token",
      "guard-mode-consent-bound",
      "Guard Mode (`server-wallet` + `guard`)",
      "Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)",
      "fresh exact consent",
      "non-atomic",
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
    expect(skill).toContain("Use only the 8 bundled public commands");
    expect(workflow).toContain("Use only the 8 bundled public commands");
    expect(safety).toContain("Use only the 8 bundled public commands");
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
    expect(workflow).toContain("sequentially per source group and is non-atomic");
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
    expect(packageReadme).toContain("guard-mode-consent-bound");
    expect(packageReadme).toContain("sweep-dust");
    expect(packageReadme).toContain("skills/sweep-dust/SKILL.md");
    expect(packageReadme).toContain("references/");
    expect(packageReadme).toContain("workflows/");
    expect(packageReadme).toContain("npx skills add");
    expect(packageReadme).toContain("without a separate Sweep Dust server");
    expect(packageReadme).toContain("MetaMask Agent Wallet boundary");
  });

  const scaffoldTempDirs: string[] = [];
  afterEach(() => {
    for (const dir of scaffoldTempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("executes documented inventory, preview --intent, and refine CLI flag forms without parser rejections", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-skill-doc-parity-"));
    scaffoldTempDirs.push(dir);
    const sessionDir = join(dir, "sessions");
    const runtimeBindingHash = "a".repeat(64);
    const encryptionKey = "doc-parity-encryption-key-32-chars";
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: encryptionKey,
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "doc-parity-preview-intent-secret-32",
      SWEEP_DUST_PREVIEW_SESSION_DIR: sessionDir,
      SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
      SWEEP_DUST_RUNTIME_BINDING_SHA256: runtimeBindingHash,
      SWEEP_DUST_RUNTIME_KIND: "skill-bundled",
    };
    const sessionStore = new LocalPreviewSessionStore({
      directory: sessionDir,
      encryptionKey,
      runtimeBindingHash,
    });
    const scanner = new StaticDemoScanner();
    const agentWallet = {
      authStatus: async () => "authenticated: true\nstatus: authenticated\n",
      initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
      walletAddress: async () => "0x1111111111111111111111111111111111111111",
      walletBalance: async () => ({ chains: [] }),
      probeControlledExecutionCapability: async () => ({
        cliVersion: REVIEWED_AGENT_WALLET_CLI_VERSION,
        cliMajor: 8,
        quoteIdExecute: true,
        pollingIdWatch: true,
        quoteIdStatus: true,
        strategySupported: true,
        allQuotesSupported: true,
        gasTokenTransferSupported: true,
        smarterSwapRouting: false,
        gaslessSwap: false,
        atomicMultiTokenBatch: false,
        approvalManagedByProvider: true,
        allowanceCleanupSupported: true,
      }),
      quoteSwap: async (input: { fromToken: string; toToken: string; amount: string; fromChainId: number; toChainId: number; slippagePercent?: string }) => ({
        provider: "metamask-agent-wallet" as const,
        quoteId: "q_doc_parity_1",
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        fromToken: input.fromToken,
        toToken: input.toToken,
        fromSymbol: input.fromToken,
        toSymbol: input.toToken,
        amount: input.amount,
        expectedOutput: "0.0006",
        minimumOutput: "0.00059",
        valueRaw: 600_000_000_000_000n,
        minBuyAmountRaw: 590_000_000_000_000n,
        estimatedFeesUsd: "0.10",
        slippagePercent: input.slippagePercent ?? "0.5",
        approvalRequired: false,
        approvalManagedByProvider: true,
        allowanceCleanupSupported: true,
        quotedAtUnixSeconds: 1_800_000_000,
        expiresAtUnixSeconds: 1_800_000_300,
      }),
      executeQuote: async () => {
        throw new Error("should not execute");
      },
      watchRequest: async () => {
        throw new Error("should not watch");
      },
      swapStatus: async () => "status: COMPLETED\n",
      getActiveAddress: async () => "0x1111111111111111111111111111111111111111",
    };
    const tokenRegistry = loadTokenRegistryWithMetadata();
    const deps = {
      env,
      nowUnixSeconds: 1_800_000_000,
      sessionStore,
      scanner,
      agentWallet: agentWallet as unknown as Exclude<SkillRuntimePreviewDependencies["agentWallet"], undefined>,
      tokenRegistry,
    };

    const inventoryRes = await runSkillRuntimeCommand([
      "inventory",
      "--sweep-mode", "per-chain-native",
      "--source-chains", "8453",
      "--max-per-token-usd", "100",
      "--max-slippage", "0.5",
      "--max-fee-per-operation-usd", "1",
      "--allow-uneconomic-swaps", "false",
    ], deps);
    expect(inventoryRes).toMatchObject({
      summary: { sweepMode: "per-chain-native" },
      inventory: { executionAllowed: false },
    });

    const progressEvents: unknown[] = [];
    const refineRes = await runSkillRuntimeCommand([
      "refine",
      "--max-total-fees-usd", "10",
      "--progress-jsonl",
    ], { ...deps, onProgress: (event) => progressEvents.push(event) });
    expect(refineRes).toMatchObject({
      summary: { sweepMode: "per-chain-native", caps: { maxTotalFeesUsd: "10" } },
      refinement: { selectionMode: "exclude" },
    });

    const previewIntentRes = await runSkillRuntimeCommand([
      "preview",
      "--intent", "swap all dust into native tokens on each chain",
      "--allow-external-token-risk-lookup",
      "--max-per-token-usd", "100",
      "--max-slippage", "0.5",
      "--max-fee-per-operation-usd", "1",
      "--allow-uneconomic-swaps", "false",
    ], deps);
    expect(previewIntentRes).toMatchObject({
      summary: { sweepMode: "per-chain-native" },
    });
  });
});
