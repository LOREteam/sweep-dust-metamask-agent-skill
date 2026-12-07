import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  agentWalletExecutionAuthorityBlocker,
  agentWalletExecutionAuthorityReasonCode,
  agentWalletExecutionAuthorityRecoveryAction,
} from "../src/agentWallet/executionAuthority.js";
import {
  buildDoctorReport,
  doctorHelp,
  formatDoctorOfflineSummaryOnlyReport,
  formatDoctorSummaryOnlyReport,
  nodeRuntimeCheck,
  parseDoctorCliArgs,
  runDoctorReport,
} from "../src/cli/doctor.js";
import { runTokenRegistrySignerCli } from "../src/cli/tokenRegistrySigner.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("buildDoctorReport", () => {
  it("parses a deterministic offline summary CLI without accepting hidden flags", () => {
    expect(parseDoctorCliArgs(["--offline", "--summary-only"])).toEqual({
      offline: true,
      summaryOnly: true,
      help: false,
    });
    expect(() => parseDoctorCliArgs(["--offline", "--offline"])).toThrow(/unique/);
    expect(() => parseDoctorCliArgs(["--network"])).toThrow(/accepts only/);
    expect(doctorHelp()).toContain("without loading .env or invoking Agent Wallet CLI/network probes");
  });

  it("runs offline without invoking the Agent Wallet runner and separates local from external blockers", async () => {
    let commandCalls = 0;
    const report = await runDoctorReport({
      offline: true,
      env: {},
      commandRunner: {
        run: async () => {
          commandCalls += 1;
          throw new Error("offline doctor must not spawn mm");
        },
      },
    });
    const summary = formatDoctorOfflineSummaryOnlyReport(report);

    expect(commandCalls).toBe(0);
    expect(summary).toMatchObject({
      ok: false,
      mode: "offline",
      submissionReady: false,
      externalBlockers: [
        "agent-wallet-execution-authority",
        "fresh-terminal-canary-evidence",
        "independent-final-bundle-review",
        "cross-platform-runtime-evidence",
      ],
      probesPerformed: { envFile: false, agentWalletCli: false, network: false },
    });
    expect(summary).toHaveProperty("offlineFixable");
    expect(JSON.stringify(summary)).not.toContain("SWEEP_DUST");
    expect(JSON.stringify(summary)).not.toContain("MM_PASSWORD");
    expect(JSON.stringify(summary)).not.toContain(process.cwd());
  });

  it("formats summary-only output without details or live execute guard names", () => {
    const summary = formatDoctorSummaryOnlyReport({
      ok: false,
      checks: [
        { id: "agent-wallet-cli-health", status: "block", message: "failed", details: { raw: "secret" } },
        { id: "storage", status: "warn", message: "warn", details: { path: "private" } },
        { id: "node-runtime", status: "pass", message: "pass" },
      ],
      live: {
        ready: false,
        status: "block",
        nextAction: "refresh-agent-wallet-session",
        missing: ["SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET"],
        empty: [],
        invalid: [],
        storageBlockerCount: 0,
      },
    });

    expect(summary).toEqual({
      ok: false,
      checkCounts: { pass: 1, warn: 1, block: 1 },
      blockerCount: 1,
      warningCount: 1,
      blockingCheckIds: ["agent-wallet-cli-health"],
      live: {
        ready: false,
        status: "block",
        nextAction: "refresh-agent-wallet-session",
        storageBlockerCount: 0,
      },
    });
    expect(JSON.stringify(summary)).not.toContain("SWEEP_DUST");
    expect(JSON.stringify(summary)).not.toContain("secret");
    expect(JSON.stringify(summary)).not.toContain("testPrivateKey");
  });

  it("blocks Node runtimes that do not support node:sqlite", () => {
    expect(nodeRuntimeCheck("20.18.0")).toMatchObject({
      id: "node-runtime",
      status: "block",
      message: "Node.js runtime must support node:sqlite and verified backup",
      details: {
        requiredNode: ">=22.18",
        currentMajor: 20,
        currentMinor: 18,
      },
    });
    expect(nodeRuntimeCheck("22.15.0")).toMatchObject({ status: "block" });
    expect(nodeRuntimeCheck("22.18.0")).toMatchObject({ status: "pass" });
    expect(nodeRuntimeCheck("22.17.9")).toMatchObject({ status: "block" });
    expect(nodeRuntimeCheck("24.16.0")).toMatchObject({ status: "pass" });
  });

  it("reports local setup readiness without exposing secret env values", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = createReviewedAgentWalletCli(dir);
    const mmHome = join(dir, ".mm-home");
    const statePath = join(dir, "state.json");
    writeFileSync(registryPath, "[]", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STATE_PATH: statePath,
      SWEEP_DUST_JOB_LOG_PATH: join(dir, "jobs.jsonl"),
      SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
      SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "super-secret",
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "agent-wallet-adapter", status: "pass" }),
      expect.objectContaining({ id: "mm-cli-path", status: "pass" }),
      expect.objectContaining({ id: "mm-home", status: "pass" }),
      expect.objectContaining({ id: "token-registry", status: "pass" }),
      expect.objectContaining({
        id: "storage",
        status: "pass",
        details: expect.objectContaining({
          capacity: {
            status: "pass",
            minimumFreeMiB: 128,
            availableAtLeastMinimum: true,
            storageFilePresent: false,
          },
        }),
      }),
    ]));
    expect(JSON.stringify(report)).not.toContain("super-secret");
  });

  it("blocks a missing dedicated BYOK profile even when the server-wallet profile exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-byok-home-"));
    const registryPath = join(dir, "tokens.json");
    const serverWalletHome = join(dir, ".mm-home");
    const missingByokHome = join(dir, ".mm-home-byok");
    writeFileSync(registryPath, "[]", "utf8");
    mkdirSync(serverWalletHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: createReviewedAgentWalletCli(dir),
      MM_HOME: serverWalletHome,
      SWEEP_DUST_BYOK_MM_HOME: missingByokHome,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
    });
    const profileCheck = report.checks.find((check) => check.id === "mm-home");

    expect(profileCheck).toEqual({
      id: "mm-home",
      status: "block",
      message: "Dedicated BYOK Agent Wallet profile directory was not found",
      details: { profileKind: "byok" },
    });
    expect(JSON.stringify(profileCheck)).not.toContain(missingByokHome);
  });

  it("reports Agent Wallet, native fallback, and metadata inventory readiness without an external discovery URL", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-discovery-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      AVALANCHE_RPC_URL: "https://rpc.example/secret-provider-key",
      SWEEP_DUST_NATIVE_PRICE_USD_AVAX: "6.25",
    });

    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
          id: "read-only-discovery",
          status: "pass",
          message: "Read-only inventory coverage is configured",
          details: expect.objectContaining({
            executionBoundary: "MetaMask Agent Wallet",
            agentWalletBalanceDiscoveryChainCount: 9,
            externalDiscoveryRequiredChainIds: [],
            nativeRpcRequiredChainIds: [43114, 42220],
            nativeReadyChainIds: [43114, 42220],
            erc20MetadataRpcReadyChainIds: expect.arrayContaining([1, 10, 137, 43114, 42220, 8453]),
          erc20MetadataRpcFallbackChainIds: expect.arrayContaining([1, 10, 137, 42220, 8453]),
          erc20MetadataRpcEnvNames: expect.arrayContaining(["ETHEREUM_RPC_URL", "BASE_RPC_URL"]),
          erc20MetadataExtraRpcEnvPrefix: "SWEEP_DUST_ERC20_METADATA_RPC_URLS_",
        }),
      }),
    ]));
    const discoveryCheck = report.checks.find((check) => check.id === "read-only-discovery");
    expect(discoveryCheck?.details?.nativeMissingPriceEnvNames).not.toContain("SWEEP_DUST_NATIVE_PRICE_USD_CELO");
    expect(JSON.stringify(report)).not.toContain("secret-provider-key");
    expect(JSON.stringify(report)).not.toContain("SWEEP_DUST_ERC20_DISCOVERY_URL");
  });

  it.each([
    ["absent", undefined],
    ["present", "https://balances.example/discover"],
    ["unsafe", "http://user:pass@balances.example/discover?token=secret"],
  ])("ignores an %s unused external discovery URL for product inventory readiness", (_case, discoveryUrl) => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-discovery-unsafe-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const env = {
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
    };
    const baseline = buildDoctorReport(env);
    const report = buildDoctorReport({
      ...env,
      ...(discoveryUrl ? { SWEEP_DUST_ERC20_DISCOVERY_URL: discoveryUrl } : {}),
    });
    const baselineCheck = baseline.checks.find((check) => check.id === "read-only-discovery");
    const discoveryCheck = report.checks.find((check) => check.id === "read-only-discovery");

    expect(discoveryCheck).toEqual(baselineCheck);
    expect(discoveryCheck).toMatchObject({
      id: "read-only-discovery",
      status: "pass",
      message: "Read-only inventory coverage is configured",
    });
    const serialized = JSON.stringify(discoveryCheck);
    expect(serialized).not.toContain("SWEEP_DUST_ERC20_DISCOVERY_URL");
    expect(serialized).not.toContain("balances.example");
    expect(serialized).not.toContain("user:pass");
    expect(serialized).not.toContain("token=secret");
  });

  it("blocks native Agent Wallet adapter mode until a typed native client is available", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-native-adapter-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_AGENT_WALLET_ADAPTER: "native",
    });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "agent-wallet-adapter",
        status: "block",
        details: {
          mode: "native",
          configured: false,
        },
      }),
    ]));
  });

  it("warns and falls back to CLI mode for unknown Agent Wallet adapter values", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-unknown-adapter-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_AGENT_WALLET_ADAPTER: "sdk",
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "agent-wallet-adapter",
        status: "warn",
        details: { mode: "cli" },
      }),
    ]));
    expect(JSON.stringify(report)).not.toContain("sdk");
  });

  it("reports missing controlled live execute guards without exposing configured values", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-live-execute-missing-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const jobLogPath = join(dir, "jobs.jsonl");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    writeFileSync(jobLogPath, JSON.stringify({ sweepId: "legacy-job-secret" }) + "\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STATE_PATH: join(dir, "state.json"),
      SWEEP_DUST_JOB_LOG_PATH: jobLogPath,
      SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
      SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "live-execute-readiness",
        status: "warn",
        details: expect.objectContaining({
          missing: expect.arrayContaining([
            "SWEEP_DUST_STORAGE_KIND",
            "SWEEP_DUST_LIVE_EXECUTE_CONSENT",
            "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET",
          ]),
          invalid: [],
          storageBlockers: [
            "Real execution requires encrypted local storage",
            "Real execution requires migrating plaintext storage artifacts with storage:migrate",
          ],
          storageSetup: {
            requiredStorageKind: "sqlite",
            migrationDryRunCommand: "npm.cmd run storage:migrate",
            migrationApplyCommand: "npm.cmd run storage:migrate -- --apply",
            sqliteCheckpointDryRunCommand: "npm.cmd run storage:migrate -- --checkpoint-sqlite",
            sqliteCheckpointApplyCommand: "npm.cmd run storage:migrate -- --apply --checkpoint-sqlite",
            privateAclDryRunCommand: "npm.cmd run storage:migrate -- --harden-private-acl",
            privateAclApplyCommand: "npm.cmd run storage:migrate -- --apply --harden-private-acl",
            encryptionKeyEnv: "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY",
            encryptionKeyMinimumLength: 16,
          },
          executionBoundary: "MetaMask Agent Wallet",
          requiredGuards: expect.arrayContaining([
            "SWEEP_DUST_STORAGE_KIND",
            "SWEEP_DUST_LIVE_EXECUTE_CONSENT",
            "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET",
          ]),
        }),
      }),
    ]));
    expect(report.live).toMatchObject({
      ready: false,
      status: "warn",
      missing: expect.arrayContaining([
        "SWEEP_DUST_STORAGE_KIND",
        "SWEEP_DUST_LIVE_EXECUTE_CONSENT",
        "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET",
      ]),
      empty: [],
      invalid: [],
      storageBlockerCount: 2,
      sourceWalletExecutionMode: "guard-mode",
    });
    expect(JSON.stringify(report)).not.toContain("testPrivateKey");
  });

  it("reports token registry executable governance as aggregate setup metadata", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-registry-governance-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, JSON.stringify([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ]), "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
    });

    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "token-registry",
        status: "pass",
        details: expect.objectContaining({
          governedExecutableMetadata: false,
          governanceFindingCount: 4,
        }),
      }),
    ]));
    expect(JSON.stringify(report)).not.toContain("1789e004");
  });

  it("reports token registry signature verification from a configured public key path", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-registry-signature-"));
    const registryPath = join(dir, "tokens.json");
    const signaturePath = join(dir, "tokens.sig.json");
    const privateKeyPath = join(dir, "registry-private.pem");
    const publicKeyPath = join(dir, "registry-public.pem");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(privateKeyPath, privateKey.export({ type: "pkcs8", format: "pem" }).toString(), "utf8");
    writeFileSync(publicKeyPath, publicKey.export({ type: "spki", format: "pem" }).toString(), "utf8");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);
    runTokenRegistrySignerCli({
      argv: [
        "node",
        "src/signTokenRegistry.ts",
        "--registry",
        registryPath,
        "--signature",
        signaturePath,
        "--private-key",
        privateKeyPath,
      ],
      env: {},
    });

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH: signaturePath,
      SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY: "",
      SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH: publicKeyPath,
    });

    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "token-registry",
        status: "pass",
        details: expect.objectContaining({
          signatureVerified: true,
          publicKeyFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      }),
    ]));
  });

  it("keeps configured live execute guards blocked until execution authority is verified", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-live-execute-ready-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      SWEEP_DUST_STATE_PATH: statePath,
      SWEEP_DUST_JOB_LOG_PATH: jobLogPath,
      SWEEP_DUST_AUDIT_LOG_PATH: auditLogPath,
      SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
      SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
      SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
      SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "base",
      SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "base",
      SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "5",
      SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
      SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD: "0",
    });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "live-execute-readiness",
        status: "block",
        message: agentWalletExecutionAuthorityBlocker,
        details: expect.objectContaining({
          executionBoundary: "MetaMask Agent Wallet",
          requiredGuards: expect.arrayContaining([
            "SWEEP_DUST_STORAGE_KIND",
            "SWEEP_DUST_LIVE_EXECUTE_CONSENT",
            "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET",
          ]),
          storageBlockers: [],
          guardsConfigured: true,
          executionAuthorityVerified: false,
          authorityReasonCode: agentWalletExecutionAuthorityReasonCode,
          authorityRecoveryAction: agentWalletExecutionAuthorityRecoveryAction,
        }),
      }),
    ]));
    expect(report.live).toMatchObject({
      ready: false,
      status: "block",
      nextAction: "install-verified-agent-wallet-bundle",
      storageBlockerCount: 0,
    });
    const readiness = report.checks.find((check) => check.id === "live-execute-readiness");
    expect(readiness?.details).toEqual(expect.objectContaining({
      requiredGuards: expect.arrayContaining(["SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD"]),
    }));
    expect(JSON.stringify(report)).not.toContain("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(JSON.stringify(report)).not.toContain("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    expect(readiness?.details).toEqual(expect.objectContaining({
      requiredGuards: expect.not.arrayContaining([
        "SWEEP_DUST_LIVE_EXECUTE_MAX_FEES_USD",
        "SWEEP_DUST_LIVE_EXECUTE_MAX_TOTAL_USD",
      ]),
    }));
  });

  it("recognizes explicit BYOK consent without bypassing execution authority", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-byok-live-execute-ready-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      SWEEP_DUST_STATE_PATH: statePath,
      SWEEP_DUST_JOB_LOG_PATH: jobLogPath,
      SWEEP_DUST_AUDIT_LOG_PATH: auditLogPath,
      SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      SWEEP_DUST_LIVE_EXECUTE_REQUIRE_GUARD_MODE: "false",
      SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
      SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
      SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
      SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
      SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "base",
      SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "base",
      SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "5",
      SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
    });

    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "live-execute-readiness",
        status: "block",
        message: agentWalletExecutionAuthorityBlocker,
        details: expect.objectContaining({
          sourceWalletExecutionMode: "existing-wallet-local-bounded",
          guardsConfigured: true,
          executionAuthorityVerified: false,
          requiredGuards: expect.arrayContaining([
            "SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT",
          ]),
        }),
      }),
    ]));
    expect(JSON.stringify(report)).not.toContain("I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE");
  });

  it("requires Guard Mode for controlled live execute unless local BYOK testing explicitly opts out", () => {
    const report = buildDoctorReport({
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
    });

    expect(report.live).toMatchObject({
      ready: false,
      invalid: expect.arrayContaining(["SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE"]),
      sourceWalletExecutionMode: "existing-wallet-local-bounded",
    });
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "live-execute-readiness",
      status: "warn",
      details: expect.objectContaining({ requireGuardMode: true }),
    }));
  });
  it("keeps controlled live execute readiness blocked when local storage has plaintext artifacts", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-live-execute-storage-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    writeFileSync(jobLogPath, JSON.stringify({ sweepId: "legacy-job-secret" }) + "\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      SWEEP_DUST_STATE_PATH: statePath,
      SWEEP_DUST_JOB_LOG_PATH: jobLogPath,
      SWEEP_DUST_AUDIT_LOG_PATH: auditLogPath,
      SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
      SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
      SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
      SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "base",
      SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "base",
      SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "5",
      SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "live-execute-readiness",
        status: "warn",
        message: "Controlled live execute is not ready",
        details: expect.objectContaining({
          missing: [],
          invalid: [],
          storageBlockers: ["Real execution requires migrating plaintext storage artifacts with storage:migrate"],
        }),
      }),
    ]));
    expect(report.live).toMatchObject({
      ready: false,
      status: "warn",
      nextAction: "harden-storage",
      storageBlockerCount: 1,
    });
    expect(JSON.stringify(report)).not.toContain("legacy-job-secret");
  });

  it("reports excessively long controlled live execute decimal guards as invalid without exposing values", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-live-execute-long-decimal-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    const longDecimal = "0.000000000000000000000000000000001";
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildDoctorReport({
        MM_CLI_PATH: mmCliPath,
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_STATE_PATH: statePath,
        SWEEP_DUST_JOB_LOG_PATH: jobLogPath,
        SWEEP_DUST_AUDIT_LOG_PATH: auditLogPath,
        SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "base",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "base",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: longDecimal,
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
      });

      expect(report.ok).toBe(true);
      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "live-execute-readiness",
          status: "warn",
          details: expect.objectContaining({
            invalid: ["SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD"],
          }),
        }),
      ]));
      expect(report.live).toMatchObject({
        ready: false,
        status: "warn",
        nextAction: "fix-invalid-guards",
      });
      expect(JSON.stringify(report)).not.toContain(longDecimal);
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("accepts controlled live execute decimal guards up to the runner hard cap", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-live-execute-cap-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildDoctorReport({
        MM_CLI_PATH: mmCliPath,
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_STATE_PATH: statePath,
        SWEEP_DUST_JOB_LOG_PATH: jobLogPath,
        SWEEP_DUST_AUDIT_LOG_PATH: auditLogPath,
        SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "base",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "base",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "100",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "25",
      });

      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "live-execute-readiness",
          status: "block",
          message: agentWalletExecutionAuthorityBlocker,
          details: expect.objectContaining({
            guardsConfigured: true,
            executionAuthorityVerified: false,
          }),
        }),
      ]));
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("rejects controlled live execute decimal guards above the runner hard cap", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-live-execute-cap-high-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildDoctorReport({
        MM_CLI_PATH: mmCliPath,
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_STATE_PATH: statePath,
        SWEEP_DUST_JOB_LOG_PATH: jobLogPath,
        SWEEP_DUST_AUDIT_LOG_PATH: auditLogPath,
        SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "base",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "base",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "100.01",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "25",
      });

      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "live-execute-readiness",
          status: "warn",
          details: expect.objectContaining({
            invalid: ["SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD"],
            invalidGuardReasons: {
              SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "exceeds_live_execute_hard_cap_100",
            },
            liveExecuteGuardHardCaps: {
              maxDustUsd: 100,
              maxFeePerOperationUsd: 25,
            },
          }),
        }),
      ]));
      expect(JSON.stringify(report)).not.toContain("100.01");
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("blocks when required local setup is missing", () => {
    const previousCwd = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-missing-"));

    try {
      process.chdir(dir);
      const report = buildDoctorReport({});

      expect(report.ok).toBe(false);
      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "mm-home", status: "block" }),
      ]));
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("rejects a workspace-local MetaMask Agent Wallet CLI when MM_CLI_PATH is unset", () => {
    const previousCwd = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-mm-discover-"));
    const registryPath = join(dir, "tokens.json");
    const mmHome = join(dir, ".mm-home");
    const mmBin = join(dir, ".npm-cache", "_npx", "cache-id", "node_modules", ".bin");
    writeFileSync(join(dir, "package.json"), '{"name":"sweep-dust-agent-wallet-mvp"}', "utf8");
    writeFileSync(registryPath, "[]", "utf8");
    mkdirSync(mmHome);
    mkdirSync(mmBin, { recursive: true });
    writeFileSync(join(mmBin, "mm.cmd"), "@echo off\n", "utf8");

    try {
      process.chdir(dir);
      const report = buildDoctorReport({
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      });

      expect(report.ok).toBe(false);
      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "mm-cli-path",
          status: "block",
          message: "Reviewed MetaMask Agent Wallet package was not found",
        }),
      ]));
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("rejects a PATH CLI instead of treating it as trusted", () => {
    const previousCwd = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-mm-path-priority-"));
    const registryPath = join(dir, "tokens.json");
    const mmHome = join(dir, ".mm-home");
    const pathBin = join(dir, "path-bin");
    const cacheBin = join(dir, ".npm-cache", "_npx", "cache-id", "node_modules", ".bin");
    const executableName = process.platform === "win32" ? "mm.cmd" : "mm";
    writeFileSync(registryPath, "[]", "utf8");
    mkdirSync(mmHome);
    mkdirSync(pathBin, { recursive: true });
    mkdirSync(cacheBin, { recursive: true });
    writeFileSync(join(pathBin, executableName), "", "utf8");
    writeFileSync(join(cacheBin, executableName), "", "utf8");

    try {
      process.chdir(dir);
      const report = buildDoctorReport({
        PATH: pathBin,
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      });

      expect(report.ok).toBe(false);
      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "mm-cli-path",
          status: "block",
          message: "Reviewed MetaMask Agent Wallet package was not found",
        }),
      ]));
      expect(JSON.stringify(report)).not.toContain("0x19e7");
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("reports an empty MM_CLI_PATH without falling back to workspace discovery", () => {
    const previousCwd = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-mm-empty-discover-"));
    const registryPath = join(dir, "tokens.json");
    const mmHome = join(dir, ".mm-home");
    const mmBin = join(dir, ".npm-cache", "_npx", "cache-id", "node_modules", ".bin");
    writeFileSync(join(dir, "package.json"), '{"name":"sweep-dust-agent-wallet-mvp"}', "utf8");
    writeFileSync(registryPath, "[]", "utf8");
    mkdirSync(mmHome);
    mkdirSync(mmBin, { recursive: true });
    writeFileSync(join(mmBin, "mm.cmd"), "@echo off\n", "utf8");

    try {
      process.chdir(dir);
      const report = buildDoctorReport({
        MM_CLI_PATH: "   ",
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      });

      expect(report.ok).toBe(false);
      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "mm-cli-path",
          status: "block",
          message: "Reviewed MetaMask Agent Wallet package was not found",
          details: {
            envPresent: true,
            empty: true,
          },
        }),
      ]));
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("reports empty controlled live execute guards separately from absent guards", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-live-execute-empty-guards-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildDoctorReport({
        MM_CLI_PATH: mmCliPath,
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_STATE_PATH: join(dir, "state.json"),
        SWEEP_DUST_JOB_LOG_PATH: join(dir, "jobs.jsonl"),
        SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
        SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: " ",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "",
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "5",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
      });

      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "live-execute-readiness",
          status: "warn",
          details: expect.objectContaining({
            missing: expect.arrayContaining([
              "SWEEP_DUST_SWEEP_MODE",
              "SWEEP_DUST_LIVE_EXECUTE_CONSENT",
              "SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID",
            ]),
            empty: expect.arrayContaining([
              "SWEEP_DUST_LIVE_EXECUTE_CONSENT",
              "SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID",
            ]),
            invalid: [],
          }),
        }),
      ]));
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("reports an invalid explicit live execute sweep mode", () => {
    const report = buildDoctorReport({
      SWEEP_DUST_SWEEP_MODE: "collect-somewhere",
    });

    expect(report.live).toMatchObject({
      ready: false,
      invalid: expect.arrayContaining(["SWEEP_DUST_SWEEP_MODE"]),
    });
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "live-execute-readiness",
        status: "warn",
        details: expect.objectContaining({
          invalid: expect.arrayContaining(["SWEEP_DUST_SWEEP_MODE"]),
        }),
      }),
    ]));
  });

  it("reports supported scenario ids for invalid live execute scenario guard", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-invalid-scenario-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildDoctorReport({
        MM_CLI_PATH: mmCliPath,
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_STATE_PATH: join(dir, "state.json"),
        SWEEP_DUST_JOB_LOG_PATH: join(dir, "jobs.jsonl"),
        SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
        SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "bad-secret-scenario",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "5",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
      });

      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "live-execute-readiness",
          status: "warn",
          details: expect.objectContaining({
            invalid: ["SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID"],
            supportedScenarioIds: ["live-execute-custom-route"],
            scenarioIdRecoveryAction: "set_supported_live_execute_scenario_id",
          }),
        }),
      ]));
      expect(JSON.stringify(report)).not.toContain("bad-secret-scenario");
    } finally {
      process.chdir(previousCwd);
    }
  });
  it("requires explicit custom live execute route guards", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-custom-live-execute-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildDoctorReport({
        MM_CLI_PATH: mmCliPath,
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_STATE_PATH: join(dir, "state.json"),
        SWEEP_DUST_JOB_LOG_PATH: join(dir, "jobs.jsonl"),
        SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
        SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "5",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
      });

      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "live-execute-readiness",
          status: "warn",
          details: expect.objectContaining({
            missing: expect.arrayContaining([
              "SWEEP_DUST_SWEEP_MODE",
              "SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS",
              "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN",
              "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL",
            ]),
          }),
        }),
      ]));
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("accepts all-supported as a custom live execute source-chain allowlist alias", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-custom-live-execute-all-supported-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildDoctorReport({
        MM_CLI_PATH: mmCliPath,
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_STATE_PATH: join(dir, "state.json"),
        SWEEP_DUST_JOB_LOG_PATH: join(dir, "jobs.jsonl"),
        SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
        SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "all-supported",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "5",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
      });

      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "live-execute-readiness",
          status: "block",
          message: agentWalletExecutionAuthorityBlocker,
          details: expect.objectContaining({
            storageBlockers: [],
            guardsConfigured: true,
            executionAuthorityVerified: false,
          }),
        }),
      ]));
      expect(report.live).toMatchObject({
        ready: false,
        status: "block",
        nextAction: "install-verified-agent-wallet-bundle",
        invalid: [],
      });
    } finally {
      process.chdir(previousCwd);
    }
  });
  it("blocks when the configured token registry cannot be loaded", () => {
    const report = buildDoctorReport({
      MM_CLI_PATH: "missing-mm.cmd",
      MM_HOME: "missing-mm-home",
      SWEEP_DUST_TOKEN_REGISTRY_PATH: "missing-token-registry.json",
    });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "token-registry", status: "block" }),
    ]));
  });

  it("warns when the atomic state lock file is present", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-lock-"));
    const registryPath = join(dir, "tokens.json");
    const statePath = join(dir, "state.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    writeFileSync(`${statePath}.lock`, "999999", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STATE_PATH: statePath,
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage",
        status: "warn",
        details: expect.objectContaining({
          kind: "atomic-state",
          statePath,
          lockPath: `${statePath}.lock`,
        }),
      }),
    ]));
    expect(JSON.stringify(report)).not.toContain("999999");
  });

  it("blocks when storage kind is unsupported instead of falling back silently", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-storage-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STORAGE_KIND: "postgres",
    });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage",
        status: "block",
        message: "Unsupported SWEEP_DUST_STORAGE_KIND: postgres",
      }),
    ]));
  });

  it("reports SQLite storage metadata when configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-sqlite-"));
    const registryPath = join(dir, "tokens.json");
    const sqlitePath = join(dir, "state.sqlite");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_SQLITE_PATH: sqlitePath,
      SWEEP_DUST_STATE_PATH: statePath,
      SWEEP_DUST_JOB_LOG_PATH: jobLogPath,
      SWEEP_DUST_AUDIT_LOG_PATH: auditLogPath,
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage",
        status: "pass",
        message: "Using SQLite storage",
        details: expect.objectContaining({
          kind: "sqlite",
          sqlitePath,
          sqliteIntegrity: "missing",
          privatePermissions: "missing",
          encrypted: false,
          hardening: expect.objectContaining({
            sqliteWalPresent: false,
            sqliteShmPresent: false,
            sqliteJournalPresent: false,
            atomicBackup: "missing",
            legacyJobLog: "missing",
            legacyAuditLog: "missing",
            warnings: [],
          }),
        }),
      }),
    ]));
  });

  it("blocks live readiness when the configured SQLite database fails a read-only integrity check", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-sqlite-corrupt-"));
    const registryPath = join(dir, "tokens.json");
    const sqlitePath = join(dir, "state.sqlite");
    const mmCliPath = createReviewedAgentWalletCli(dir);
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(sqlitePath, "not a sqlite database with private payload", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_SQLITE_PATH: sqlitePath,
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "storage",
      status: "block",
      message: "SQLite storage integrity check failed",
      details: expect.objectContaining({ sqliteIntegrity: "fail" }),
    }));
    expect(report.live).toMatchObject({
      ready: false,
      status: "block",
      nextAction: "harden-storage",
    });
    expect(JSON.stringify(report)).not.toContain("private payload");
  });

  it("warns about SQLite WAL, SHM, rollback journal, and sidecar metadata files without reading their contents", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-sqlite-hardening-"));
    const registryPath = join(dir, "tokens.json");
    const sqlitePath = join(dir, "state.sqlite");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    writeFileSync(`${sqlitePath}-wal`, "wal metadata with quote-secret", "utf8");
    writeFileSync(`${sqlitePath}-shm`, "shm metadata", "utf8");
    writeFileSync(`${sqlitePath}-journal`, "journal metadata with polling-secret", "utf8");
    writeFileSync(`${sqlitePath}.lock`, "sqlite lock metadata with quote-secret", "utf8");
    writeFileSync(`${sqlitePath}-index-secret`, "sqlite index metadata with polling-secret", "utf8");
    writeFileSync(`${sqlitePath}.corrupt-secret`, "sqlite corrupt metadata with quote-secret", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_SQLITE_PATH: sqlitePath,
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage",
        status: "warn",
        details: expect.objectContaining({
          hardening: expect.objectContaining({
            sqliteWalPresent: true,
            sqliteShmPresent: true,
            sqliteJournalPresent: true,
            sqliteLockPresent: true,
            sqliteIndexArtifactCount: 1,
            sqliteCorruptArtifactCount: 1,
            warnings: expect.arrayContaining(["SQLite WAL/SHM/journal metadata files present"]),
          }),
        }),
      }),
    ]));
    expect(JSON.stringify(report)).toContain("SQLite sidecar lock/index metadata files present");
    expect(JSON.stringify(report)).not.toContain("quote-secret");
    expect(JSON.stringify(report)).not.toContain("polling-secret");
    expect(JSON.stringify(report)).not.toContain("wal metadata");
    expect(JSON.stringify(report)).not.toContain("journal metadata with polling-secret");
    expect(JSON.stringify(report)).not.toContain("sqlite lock metadata");
    expect(JSON.stringify(report)).not.toContain("sqlite index metadata");
    expect(JSON.stringify(report)).not.toContain("sqlite corrupt metadata");
  });

  it("warns about plaintext legacy and corrupt atomic artifacts", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-storage-hardening-"));
    const registryPath = join(dir, "tokens.json");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    writeFileSync(`${statePath}.bak`, JSON.stringify({ version: 1, jobs: [{ sweepId: "backup-secret" }], audit: [] }), "utf8");
    writeFileSync(`${statePath}.corrupt-test`, "corrupt secret", "utf8");
    writeFileSync(jobLogPath, JSON.stringify({ sweepId: "job-secret" }) + "\n", "utf8");
    writeFileSync(auditLogPath, JSON.stringify({ sweepId: "audit-secret" }) + "\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STATE_PATH: statePath,
      SWEEP_DUST_JOB_LOG_PATH: jobLogPath,
      SWEEP_DUST_AUDIT_LOG_PATH: auditLogPath,
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage",
        status: "warn",
        details: expect.objectContaining({
          hardening: expect.objectContaining({
            atomicBackup: "plaintext",
            atomicCorruptArtifactCount: 1,
            legacyJobLog: "plaintext",
            legacyAuditLog: "plaintext",
          }),
        }),
      }),
    ]));
    expect(JSON.stringify(report)).not.toContain("backup-secret");
    expect(JSON.stringify(report)).not.toContain("job-secret");
    expect(JSON.stringify(report)).not.toContain("audit-secret");
  });

  it("warns about plaintext storage artifacts even when encryption is not configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-plaintext-no-key-"));
    const registryPath = join(dir, "tokens.json");
    const statePath = join(dir, "state.json");
    const jobLogPath = join(dir, "jobs.jsonl");
    const auditLogPath = join(dir, "audit.jsonl");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    writeFileSync(`${statePath}.bak`, JSON.stringify({ version: 1, jobs: [{ sweepId: "backup-secret" }], audit: [] }), "utf8");
    writeFileSync(jobLogPath, JSON.stringify({ sweepId: "job-secret" }) + "\n", "utf8");
    writeFileSync(auditLogPath, JSON.stringify({ sweepId: "audit-secret" }) + "\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STATE_PATH: statePath,
      SWEEP_DUST_JOB_LOG_PATH: jobLogPath,
      SWEEP_DUST_AUDIT_LOG_PATH: auditLogPath,
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage",
        status: "warn",
        details: expect.objectContaining({
          hardening: expect.objectContaining({
            encryptionConfigured: false,
            atomicBackup: "plaintext",
            legacyJobLog: "plaintext",
            legacyAuditLog: "plaintext",
            warnings: expect.arrayContaining([
              "plaintext atomic backup remains on disk",
              "plaintext legacy job log remains on disk",
              "plaintext legacy audit log remains on disk",
            ]),
          }),
        }),
      }),
    ]));
    expect(JSON.stringify(report)).not.toContain("backup-secret");
    expect(JSON.stringify(report)).not.toContain("job-secret");
    expect(JSON.stringify(report)).not.toContain("audit-secret");
  });

  it("reports encrypted atomic state metadata without exposing the key", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-encrypted-state-"));
    const registryPath = join(dir, "tokens.json");
    const statePath = join(dir, "state.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_STATE_PATH: statePath,
      SWEEP_DUST_JOB_LOG_PATH: join(dir, "jobs.jsonl"),
      SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
      SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage",
        status: "pass",
        details: expect.objectContaining({
          kind: "atomic-state",
          statePath,
          encrypted: true,
        }),
      }),
    ]));
    expect(JSON.stringify(report)).not.toContain("local-state-test-key-123");
  });

  it("blocks weak local state encryption keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-weak-state-key-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "short",
    });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage",
        status: "block",
        message: "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters",
      }),
    ]));
  });

  it("blocks weak configured local API tokens without exposing the value", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-weak-api-token-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_API_TOKEN: "short-token",
    });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "api-token",
        status: "block",
        message: "SWEEP_DUST_API_TOKEN must be at least 32 characters",
      }),
    ]));
    expect(JSON.stringify(report)).not.toContain("short-token");
  });

  it("blocks unsafe token safety feed URL configuration", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-safety-feed-url-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "http://safety.example/feed.json",
    });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "token-safety-feed",
        status: "block",
        message: "SWEEP_DUST_TOKEN_SAFETY_FEED_URL must use https://",
      }),
    ]));
  });

  it("reports GoPlus token security as configured when enabled safely", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-goplus-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
      SWEEP_DUST_GOPLUS_API_TOKEN: "goplus-token",
    });

    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "token-safety-feed",
        status: "pass",
        message: "Token safety feed configuration is valid",
      }),
    ]));
    expect(JSON.stringify(report)).not.toContain("goplus-token");
  });

  it("does not report GoPlus token security as configured when explicitly disabled", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-goplus-disabled-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = buildDoctorReport({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "false",
    });

    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "token-safety-feed",
        status: "warn",
        message: "No token safety feed is configured",
      }),
    ]));
  });

  it("passes explicit env to agentWalletExecutionAuthority in offline doctor report", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-doctor-explicit-authority-"));
    const registryPath = join(dir, "tokens.json");
    const mmCliPath = createReviewedAgentWalletCli(dir);
    const mmHome = join(dir, ".mm-home");
    writeFileSync(registryPath, "[]", "utf8");
    mkdirSync(mmHome);

    const report = await runDoctorReport({
      offline: true,
      env: safeTestEnv({
        MM_CLI_PATH: mmCliPath,
        MM_HOME: mmHome,
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
        SWEEP_DUST_RUNTIME_KIND: "skill-bundled",
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "guard-mode",
      }),
    });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-execution-authority",
      status: "pass",
    }));
  });
});

function createReviewedAgentWalletCli(root: string): string {
  const bin = join(root, "node_modules", ".bin");
  const packageRoot = join(root, "node_modules", "@metamask", "agent-wallet");
  const shim = join(bin, process.platform === "win32" ? "mm.cmd" : "mm");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(packageRoot, "dist"), { recursive: true });
  writeFileSync(shim, "@echo off\n", "utf8");
  writeFileSync(
    join(packageRoot, "package.json"),
    '{"name":"@metamask/agent-wallet","version":"8.0.0"}',
    "utf8",
  );
  writeFileSync(join(packageRoot, "dist", "index.js"), "module.exports = {};\n", "utf8");
  return shim;
}
