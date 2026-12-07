import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { buildCliPreflight, cliPreflightExitCode, formatCliPreflightSummaryOnlyReport } from "../src/cli/preflight.js";
import { agentWalletExecutionAuthorityBlocker } from "../src/agentWallet/executionAuthority.js";
import type { HexAddress } from "../src/domain/types.js";
import { InMemorySweepJobStore } from "../src/jobs/sweepJobStore.js";

describe("buildCliPreflight", () => {
  it("keeps execution blocked when wallet setup is ready but bundle authority is unverified", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);

    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore,
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_000,
      tokenRegistryHash: "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53",
      tokenRegistrySignatureVerified: true,
    });

    expect(result).toMatchObject({
      mode: "preflight",
      ready: false,
      tokenRegistryHash: "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53",
      generatedAtUnixSeconds: 1000,
      durationMs: expect.any(Number),
      blockers: [agentWalletExecutionAuthorityBlocker],
      checks: expect.arrayContaining([
        expect.objectContaining({ id: "execution-authority", status: "block" }),
        expect.objectContaining({ id: "agent-wallet", status: "pass" }),
        expect.objectContaining({ id: "storage", status: "pass" }),
        expect.objectContaining({ id: "active-job", status: "pass" }),
        expect.objectContaining({ id: "quote-providers", status: "pass" }),
      ]),
      quoteProviders: expect.arrayContaining([
        expect.objectContaining({
          provider: "metamask-agent-wallet",
          executionMode: "quote-only",
          capabilitySummary: {
            reviewedCliMajor: 5,
            quoteHandlesReady: true,
            statusPollingReady: true,
            sequentialFallback: true,
            experimentalExecutionDisabled: true,
            experimentalCapabilitiesAdvertised: false,
          },
          capabilities: expect.objectContaining({
            cliMajor: 5,
            quoteStrategy: true,
            allQuotes: true,
            transferGasToken: true,
            smarterSwapRouting: false,
            gaslessSwap: false,
            atomicMultiTokenBatch: false,
            integratorServiceFee: false,
            approvalManagedByProvider: false,
            allowanceCleanupSupported: false,
          }),
        }),
      ]),
    });
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "quote-providers",
      details: expect.objectContaining({
        capabilitySummary: {
          reviewedCliMajor: 5,
          quoteHandlesReady: true,
          statusPollingReady: true,
          sequentialFallback: true,
          experimentalExecutionDisabled: true,
          experimentalCapabilitiesAdvertised: false,
        },
      }),
    }));
    expect(result).not.toHaveProperty("walletAddress");
  });

  it("formats compact preflight without internal bindings or raw capability details", async () => {
    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_000,
      tokenRegistryHash: "1f40fc92da241694750979ee6cf582f2d5d7d28e18335de05abc54d0560e0f53",
      tokenRegistrySignatureVerified: true,
    });

    const compact = formatCliPreflightSummaryOnlyReport(result);
    const serialized = JSON.stringify(compact);

    expect(compact).toEqual({
      mode: "preflight",
      ready: false,
      checkCounts: { pass: 5, block: 1 },
      blockerCount: 1,
      warningCount: 0,
      provider: "metamask-agent-wallet",
      agentWallet: {
        ready: true,
        quoteHandlesReady: true,
        statusPollingReady: true,
        sequentialFallback: true,
        experimentalExecutionDisabled: true,
        experimentalCapabilitiesAdvertised: false,
      },
      storage: { ready: true },
      tokenRegistry: { ready: true },
      activeJob: { blocking: false },
      recommendedAction: "Fix blockers, then rerun Preflight.",
    });
    expect(serialized).not.toContain("tokenRegistryHash");
    expect(serialized).not.toContain("1f40fc92");
    expect(serialized).not.toContain("capabilities");
    expect(serialized).not.toContain("details");
    expect(serialized).not.toContain("walletAddress");
    expect(serialized).not.toContain("activeSweepId");
  });

  it("passes with the reviewed data-wrapped auth and init shapes", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        authStatus: async () => "ok: true\ndata:\n  authenticated: true\n  summary:\n    signedInAs: private-user\n",
        initShow: async () => "ok: true\ndata:\n  walletMode: server-wallet\n  tradingMode: guard\n",
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_010,
      tokenRegistrySignatureVerified: true,
    });

    expect(result).toMatchObject({
      ready: false,
      blockers: [agentWalletExecutionAuthorityBlocker],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "agent-wallet",
          status: "pass",
          details: expect.objectContaining({
            authenticated: true,
            walletMode: "server-wallet",
            tradingMode: "guard",
          }),
        }),
      ]),
    });
    expect(JSON.stringify(result)).not.toContain("private-user");
  });

  it("blocks when the reviewed Agent Wallet quote capability is unavailable", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        executionCapabilities: async () => {
          throw new Error("quote help incompatible");
        },
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_025,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(false);
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "quote-providers",
      status: "block",
    }));
    expect(result.quoteProviders).toEqual([
      expect.objectContaining({
        configured: false,
        executionMode: "unavailable",
        capabilitySummary: {
          reviewedCliMajor: null,
          quoteHandlesReady: false,
          statusPollingReady: false,
          sequentialFallback: true,
          experimentalExecutionDisabled: true,
          experimentalCapabilitiesAdvertised: false,
        },
      }),
    ]);
  });

  it("blocks partial Agent Wallet capability snapshots without exposing raw capability fields", async () => {
    const partialCapabilities = {
      cliMajor: 5,
      quoteIdExecute: true,
      pollingIdWatch: true,
      quoteStrategy: true,
      allQuotes: true,
      transferGasToken: true,
      smarterSwapRouting: false,
      gaslessSwap: false,
      atomicMultiTokenBatch: false,
      integratorServiceFee: false,
    };

    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        executionCapabilities: async () => partialCapabilities as never,
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_026,
      tokenRegistrySignatureVerified: true,
    });
    const serialized = JSON.stringify(result);

    expect(result.ready).toBe(false);
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "quote-providers",
      status: "block",
    }));
    expect(result.quoteProviders).toEqual([
      expect.objectContaining({
        configured: false,
        executionMode: "unavailable",
        capabilitySummary: {
          reviewedCliMajor: null,
          quoteHandlesReady: false,
          statusPollingReady: false,
          sequentialFallback: true,
          experimentalExecutionDisabled: true,
          experimentalCapabilitiesAdvertised: false,
        },
      }),
    ]);
    expect(serialized).not.toContain("quoteIdStatus");
    expect(serialized).not.toContain("partialCapabilities");
  });

  it("keeps unreviewed batch capability advertised but disabled in public preflight", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        executionCapabilities: async () => ({
          ...readyExecutionCapabilities(),
          atomicMultiTokenBatch: true,
        }) as never,
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_026,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(false);
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "quote-providers",
      status: "pass",
      details: expect.objectContaining({
        capabilitySummary: expect.objectContaining({
          sequentialFallback: true,
          experimentalExecutionDisabled: true,
          experimentalCapabilitiesAdvertised: true,
        }),
      }),
    }));
    expect(result.quoteProviders).toEqual([
      expect.objectContaining({
        configured: true,
        executionMode: "quote-only",
        capabilitySummary: expect.objectContaining({
          experimentalCapabilitiesAdvertised: true,
        }),
        capabilities: expect.objectContaining({
          atomicMultiTokenBatch: false,
          gaslessSwap: false,
          smarterSwapRouting: false,
        }),
      }),
    ]);
  });

  it("keeps unreviewed gasless swap capability advertised but disabled in public preflight", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        executionCapabilities: async () => ({
          ...readyExecutionCapabilities(),
          gaslessSwap: true,
        }) as never,
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_027,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(false);
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "quote-providers",
      status: "pass",
    }));
    expect(result.quoteProviders).toEqual([
      expect.objectContaining({
        configured: true,
        executionMode: "quote-only",
        capabilitySummary: expect.objectContaining({
          experimentalCapabilitiesAdvertised: true,
        }),
        capabilities: expect.objectContaining({
          gaslessSwap: false,
        }),
      }),
    ]);
  });

  it("keeps unreviewed smarter swap routing advertised but disabled in public preflight", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        executionCapabilities: async () => ({
          ...readyExecutionCapabilities(),
          smarterSwapRouting: true,
        }) as never,
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_028,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(false);
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "quote-providers",
      status: "pass",
    }));
    expect(result.quoteProviders).toEqual([
      expect.objectContaining({
        configured: true,
        executionMode: "quote-only",
        capabilitySummary: expect.objectContaining({
          experimentalCapabilitiesAdvertised: true,
        }),
        capabilities: expect.objectContaining({
          smarterSwapRouting: false,
        }),
      }),
    ]);
  });

  it("blocks when Agent Wallet advertises unreviewed integrator service fee execution", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        executionCapabilities: async () => ({
          ...readyExecutionCapabilities(),
          integratorServiceFee: true,
        }) as never,
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_029,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(false);
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "quote-providers",
      status: "block",
    }));
    expect(result.quoteProviders).toEqual([
      expect.objectContaining({
        configured: false,
        executionMode: "unavailable",
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain("integratorServiceFee");
  });

  it("passes encrypted BYOK preflight only when existing-wallet local execution is explicitly enabled", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        MM_PASSWORD: "local-byok-password",
      },
      nowUnixSeconds: 1_050,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(false);
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet",
      status: "pass",
      message: "MetaMask Agent Wallet is ready for existing-wallet local execution",
      details: expect.objectContaining({
        walletMode: "byok",
        tradingMode: "",
        executionBoundary: "existing-wallet-local-bounded",
      }),
    }));
  });

  it("blocks encrypted BYOK preflight when the expected address differs from mm wallet address", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        walletAddress: async () => "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as HexAddress,
        initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        SWEEP_DUST_EXPECTED_BYOK_ADDRESS: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        MM_PASSWORD: "local-byok-password",
      },
      nowUnixSeconds: 1_060,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(false);
    expect(result.blockers).toContain("Expected BYOK address does not match the active Agent Wallet.");
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet",
      status: "block",
      blockers: ["Expected BYOK address does not match the active Agent Wallet."],
    }));
  });

  it("blocks encrypted BYOK preflight when mm wallet address is not a valid active EVM address", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        walletAddress: async () => "not-an-evm-address" as HexAddress,
        initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        MM_PASSWORD: "local-byok-password",
      },
      nowUnixSeconds: 1_065,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(false);
    expect(result.blockers).toContain("Active Agent Wallet address must be a valid 0x-prefixed 40-hex address.");
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet",
      status: "block",
      blockers: ["Active Agent Wallet address must be a valid 0x-prefixed 40-hex address."],
    }));
  });

  it("blocks encrypted BYOK preflight when the runtime unlock is missing", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
      },
      nowUnixSeconds: 1_075,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(false);
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet",
      status: "block",
      blockers: expect.arrayContaining([
        "Encrypted BYOK runtime unlock is required for execution",
      ]),
    }));
  });

  it("does not present server-wallet as the owner of existing Sweep Dust assets", async () => {
    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        MM_PASSWORD: "local-byok-password",
      },
      nowUnixSeconds: 1_075,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(false);
    expect(result.blockers).toContain("Sweep Dust requires the existing BYOK wallet that owns the assets.");
  });

  it("blocks when Agent Wallet is not ready or another job is active", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "active-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("active-sweep", { status: "awaiting_mfa" });

    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        authStatus: async () => "authenticated: false\n",
        initShow: async () => "walletMode: eoa\ntradingMode: manual\n",
      },
      jobStore,
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_100,
      tokenRegistrySignatureVerified: true,
    });

    expect(result).toMatchObject({
      mode: "preflight",
      ready: false,
      activeSweepId: "active-sweep",
      generatedAtUnixSeconds: 1100,
      activeJobDiagnostics: {
        sweepId: "active-sweep",
        status: "awaiting_mfa",
        needsAttention: true,
        recoveryAction: "approve_mfa",
        recoveryHint: expect.stringContaining("Approve the pending MetaMask Guard Mode request"),
      },
      blockers: expect.arrayContaining([
        "Agent Wallet is not authenticated",
        "Wallet mode must be server-wallet or server",
        "Trading mode must be guard",
        "A sweep job is already active",
      ]),
    });
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet",
      status: "block",
      details: expect.objectContaining({
        authenticated: false,
        walletMode: "eoa",
        tradingMode: "manual",
        executionBoundary: "guard-mode",
      }),
    }));
    expect(result.checks).toContainEqual(expect.objectContaining({ id: "storage", status: "pass" }));
    expect(result.checks).toContainEqual(expect.objectContaining({
      id: "active-job",
      status: "block",
      activeSweepId: "active-sweep",
      recoveryAction: "approve_mfa",
      recoveryHint: expect.stringContaining("Approve the pending MetaMask Guard Mode request"),
    }));
  });

  it("recommends Guard Mode setup without exposing the current wallet mode", async () => {
    const result = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        initShow: async () => "walletMode: byok\ntradingMode: manual\n",
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_100,
      tokenRegistrySignatureVerified: true,
    });
    const summary = formatCliPreflightSummaryOnlyReport(result);
    const serialized = JSON.stringify(summary);

    expect(summary).toMatchObject({
      ready: false,
      recommendedAction: "Set up MetaMask Agent Wallet in Guard Mode, then rerun Preflight.",
    });
    expect(serialized).not.toContain("byok");
    expect(serialized).not.toContain("manual");
  });

  it("blocks when SQLite is selected but plaintext storage artifacts remain", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-preflight-storage-hardening-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    writeFileSync(paths.jobLogPath, `${JSON.stringify({ sweepId: "legacy-job" })}\n`, "utf8");

    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      storagePaths: paths,
      nowUnixSeconds: 1_050,
      tokenRegistrySignatureVerified: true,
    });

    expect(result).toMatchObject({
      ready: false,
      blockers: ["Real execution requires migrating plaintext storage artifacts with storage:migrate"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "block",
          message: "Real execution requires hardened local storage",
        }),
      ]),
    });
  });

  it("reads Agent Wallet readiness sequentially to avoid CLI session contention", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const guardedWallet = contentionSensitiveAgentWallet();

    const result = await buildCliPreflight({
      agentWallet: guardedWallet,
      jobStore,
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_000,
      tokenRegistrySignatureVerified: true,
    });

    expect(result).toMatchObject({
      ready: false,
      checks: expect.arrayContaining([
        expect.objectContaining({ id: "agent-wallet", status: "pass" }),
      ]),
    });
    expect(result).not.toHaveProperty("walletAddress");
  });

  it("returns a blocked checklist quickly when Agent Wallet status is slow", async () => {
    let observedSignal: AbortSignal | undefined;
    const result = await buildCliPreflight({
      agentWallet: {
        walletAddress: async (options) => {
          observedSignal = options?.signal;
          return await new Promise<HexAddress>((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        },
        authStatus: async () => "authenticated: true\n",
        initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
        executionCapabilities: async () => readyExecutionCapabilities(),
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS: "5",
      },
      nowUnixSeconds: 1_200,
      nowMilliseconds: () => 1_200_000,
      timeoutRunner: immediateTimeoutRunner,
      tokenRegistrySignatureVerified: true,
    });

    expect(observedSignal?.aborted).toBe(true);
    expect(result.durationMs).toBe(0);
    expect(result).toMatchObject({
      ready: false,
      generatedAtUnixSeconds: 1_200,
      blockers: ["Agent Wallet status is unavailable"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "agent-wallet",
          status: "block",
          message: "Agent Wallet status is unavailable",
        }),
      ]),
    });
    expect(formatCliPreflightSummaryOnlyReport(result)).toMatchObject({
      recommendedAction: "Reconnect MetaMask Agent Wallet, then rerun Preflight.",
    });
  });

  it("returns a non-zero automation exit code only when preflight is blocked", () => {
    expect(cliPreflightExitCode({ ready: true })).toBe(0);
    expect(cliPreflightExitCode({ ready: false })).toBe(2);
  });

  it("blocks when storage kind is unsupported instead of falling back silently", async () => {
    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "postgres",
      },
      nowUnixSeconds: 1_300,
      tokenRegistrySignatureVerified: true,
    });

    expect(result).toMatchObject({
      ready: false,
      blockers: ["Unsupported SWEEP_DUST_STORAGE_KIND: postgres"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "block",
          message: "Unsupported SWEEP_DUST_STORAGE_KIND: postgres",
        }),
      ]),
    });
  });

  it("blocks when local state encryption key is too weak", async () => {
    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "short",
      },
      nowUnixSeconds: 1_350,
      tokenRegistrySignatureVerified: true,
    });

    expect(result).toMatchObject({
      ready: false,
      blockers: ["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "block",
          message: "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters",
        }),
      ]),
    });
  });

  it("blocks execute preflight when atomic storage is configured", async () => {
    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_360,
      tokenRegistrySignatureVerified: true,
    });

    expect(result).toMatchObject({
      ready: false,
      blockers: ["Real execution requires SWEEP_DUST_STORAGE_KIND=sqlite"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "block",
          message: "Real execution requires SQLite storage",
        }),
      ]),
    });
    expect(JSON.stringify(result)).not.toContain("local-state-test-key-123");
  });

  it("passes storage preflight when SQLite storage is configured", async () => {
    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_400,
      tokenRegistrySignatureVerified: true,
    });

    expect(result).toMatchObject({
      ready: false,
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "storage",
          status: "pass",
          message: "Using hardened SQLite storage",
        }),
      ]),
    });
  });

  it("blocks execute preflight when strict mode requires a verified signed token registry", async () => {
    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "true",
      },
      tokenRegistrySignatureVerified: false,
      nowUnixSeconds: 1_410,
    });

    expect(result).toMatchObject({
      ready: false,
      blockers: ["Real execution requires a verified signed token registry"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "token-registry",
          status: "block",
          message: "Real execution requires a verified signed token registry",
        }),
      ]),
    });
  });

  it("passes execute preflight when strict mode has a verified signed token registry", async () => {
    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "true",
      },
      tokenRegistrySignatureVerified: true,
      nowUnixSeconds: 1_420,
    });

    expect(result).toMatchObject({
      ready: false,
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "token-registry",
          status: "pass",
          message: "Token registry signature and executable metadata are verified",
        }),
      ]),
    });
  });

  it("blocks execute preflight when executable token metadata is not governed", async () => {
    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "true",
      },
      tokenRegistrySignatureVerified: true,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ],
      nowUnixSeconds: 1_430,
    });

    expect(result).toMatchObject({
      ready: false,
      blockers: ["Real execution requires governed executable token registry metadata"],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "token-registry",
          status: "block",
          message: "Real execution requires governed executable token registry metadata",
        }),
      ]),
    });
  });

  it("ignores removed comparison provider environment configuration", async () => {
    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_COMPARE_PROVIDERS: "relay",
        RELAY_API_BASE_URL: "https://relay-secret@relay.example",
      },
      nowUnixSeconds: 1_450,
      tokenRegistrySignatureVerified: true,
    });

    expect(result).toMatchObject({
      ready: false,
      blockers: [agentWalletExecutionAuthorityBlocker],
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "quote-providers",
          status: "pass",
        }),
      ]),
    });
    expect(JSON.stringify(result)).not.toContain("relay-secret");
  });

  it("passes explicit input.env to agentWalletExecutionAuthority in skill-bundled mode", async () => {
    const cliRoot = mkdtempSync(join(tmpdir(), "sweep-preflight-skill-cli-"));
    const packageRoot = join(cliRoot, "node_modules", "@metamask", "agent-wallet");
    const entryPoint = join(packageRoot, "dist", "index.js");
    mkdirSync(dirname(entryPoint), { recursive: true });
    writeFileSync(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: "@metamask/agent-wallet", version: "8.0.0" }),
      "utf8",
    );
    writeFileSync(entryPoint, "module.exports = {};\n", "utf8");

    const result = await buildCliPreflight({
      agentWallet: readyAgentWallet(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        MM_CLI_PATH: entryPoint,
        SWEEP_DUST_RUNTIME_KIND: "skill-bundled",
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "guard-mode",
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      },
      nowUnixSeconds: 1_460,
      tokenRegistrySignatureVerified: true,
    });

    expect(result.ready).toBe(true);
    expect(result.blockers).toEqual([]);
  });

  it("falls back to on-disk mnemonic.json when init show omits mnemonicEncrypted", async () => {
    const root = mkdtempSync(join(tmpdir(), "sweep-preflight-byok-disk-"));
    const byokHome = join(root, "byok");
    mkdirSync(join(byokHome, ".metamask"), { recursive: true });
    writeFileSync(
      join(byokHome, ".metamask", "mnemonic.json"),
      JSON.stringify({ data: { encrypted: true } }),
      "utf8",
    );

    const passed = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        initShow: async () => "walletMode: byok\ntradingMode:\n",
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        SWEEP_DUST_BYOK_MM_HOME: byokHome,
        MM_PASSWORD: "local-byok-password",
      },
      nowUnixSeconds: 1_470,
      tokenRegistrySignatureVerified: true,
    });

    expect(passed.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet",
      status: "pass",
    }));

    writeFileSync(
      join(byokHome, ".metamask", "mnemonic.json"),
      JSON.stringify({ data: { encrypted: "false" } }),
      "utf8",
    );
    const blocked = await buildCliPreflight({
      agentWallet: {
        ...readyAgentWallet(),
        initShow: async () => "walletMode: byok\ntradingMode:\n",
      },
      jobStore: new InMemorySweepJobStore(() => 1_000),
      env: {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        SWEEP_DUST_BYOK_MM_HOME: byokHome,
        MM_PASSWORD: "local-byok-password",
      },
      nowUnixSeconds: 1_471,
      tokenRegistrySignatureVerified: true,
    });

    expect(blocked.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet",
      status: "block",
      blockers: expect.arrayContaining([
        "Sweep Dust execution requires an encrypted BYOK mnemonic",
      ]),
    }));
  });
});

function readyAgentWallet() {
  return {
    walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
    authStatus: async () => "authenticated: true\n",
    initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
    executionCapabilities: async () => readyExecutionCapabilities(),
  };
}

function readyExecutionCapabilities() {
  return {
    cliMajor: 5 as const,
    quoteIdExecute: true as const,
    pollingIdWatch: true as const,
    quoteIdStatus: true as const,
    quoteStrategy: true as const,
    allQuotes: true as const,
    transferGasToken: true as const,
    smarterSwapRouting: false as const,
    gaslessSwap: false as const,
    atomicMultiTokenBatch: false as const,
    integratorServiceFee: false as const,
    approvalManagedByProvider: false as const,
    allowanceCleanupSupported: false as const,
  };
}

function contentionSensitiveAgentWallet() {
  let inFlight = 0;
  const run = async <T>(value: T): Promise<T> => {
    if (inFlight > 0) {
      throw new Error("concurrent mm command");
    }
    inFlight += 1;
    await Promise.resolve();
    inFlight -= 1;
    return value;
  };
  return {
    walletAddress: async () => run("0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress),
    authStatus: async () => run("authenticated: true\n"),
    initShow: async () => run("walletMode: server-wallet\ntradingMode: guard\n"),
    executionCapabilities: async () => run(readyExecutionCapabilities()),
  };
}

async function immediateTimeoutRunner<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  _timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  void operation(controller.signal).catch(() => undefined);
  controller.abort();
  await Promise.resolve();
  throw new Error("deterministic timeout");
}
