import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { AgentWalletAdapter } from "../src/agentWallet/agentWalletAdapter.js";
import { SweepDustError } from "../src/domain/errors.js";
import type { AgentWalletPendingRequest } from "../src/domain/types.js";
import {
  recoverSweepJobOnce,
  submitSweepJobRecovery,
} from "../src/jobs/sweepJobRecovery.js";
import {
  AtomicFileSweepJobStore,
  InMemorySweepJobStore,
  type SweepJob,
  type SweepJobStore,
} from "../src/jobs/sweepJobStore.js";
import { InMemoryStatusStore } from "../src/status/statusStore.js";
import { SqliteSweepJobStore } from "../src/storage/sqliteStores.js";

describe("recoverSweepJobOnce", () => {
  it("refuses recovery through a second SQLite connection while execute owns the lease", async () => {
    const sqlitePath = join(mkdtempSync(join(tmpdir(), "sweep-recovery-lease-")), "state.sqlite");
    const executeStore = new SqliteSweepJobStore(sqlitePath);
    const recoveryStore = new SqliteSweepJobStore(sqlitePath);
    const calls: string[] = [];
    executeStore.create({
      sweepId: "live-execute",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    executeStore.update("live-execute", { status: "running" });
    expect(executeStore.acquireExecutionLease?.({
      sweepId: "live-execute",
      ownerToken: "a".repeat(43),
      nowUnixSeconds: 100,
      ttlSeconds: 30,
    })).toBe(true);

    await expect(recoverSweepJobOnce({
      sweepId: "live-execute",
      jobStore: recoveryStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async () => {
          calls.push("watch");
          throw new Error("wallet must not be called");
        },
        swapStatus: async () => {
          calls.push("status");
          throw new Error("wallet must not be called");
        },
      },
      currentUnixSeconds: () => 101,
    })).rejects.toMatchObject({
      code: "RECOVERY_NOT_POSSIBLE",
      details: { stage: "execution_lease_active" },
    });
    expect(calls).toEqual([]);
    expect(recoveryStore.get("live-execute")?.status).toBe("running");

    executeStore.close();
    recoveryStore.close();
  });

  it("persists awaiting MFA and pending recovery across restarts without another submission", async () => {
    const previousAclOverride = process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL;
    process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL = "1";
    try {
      const filePath = join(mkdtempSync(join(tmpdir(), "sweep-recovery-restart-")), "state.json");
      const initialStore = new AtomicFileSweepJobStore(filePath, () => 1_000);
      initialStore.create({
        sweepId: "restart-recovery",
        mode: "execute",
        userAccount: "0x1111111111111111111111111111111111111111",
        sourceChainIds: [59144],
        destinationChainId: 59144,
        destinationSymbol: "ETH",
      });
      initialStore.update("restart-recovery", {
        status: "awaiting_mfa",
        quoteIds: ["quote-1"],
        pollingIds: ["poll-1"],
        executionAttempts: [{
          quoteId: "quote-1",
          pollingId: "poll-1",
          executionGroupChainId: 59144,
          executionGroupStepCount: 1,
          stepType: "swap",
          postExecutionSourceBalanceCheck: {
            chainId: 59144,
            token: "0x2222222222222222222222222222222222222222",
            beforeBalanceRaw: "1000",
            sellAmountRaw: "900",
          },
          phase: "submitted",
          quoteExpiresAtUnixSeconds: 2_000,
        }],
        chainExecutionTotalCount: 1,
        chainExecutionCompletedCount: 0,
        chainExecutionFailedCount: 0,
        chainExecutionRemainingCount: 1,
      });
      const calls: string[] = [];

      const awaiting = await recoverSweepJobOnce({
        sweepId: "restart-recovery",
        jobStore: new AtomicFileSweepJobStore(filePath, () => 1_001),
        statusStore: new InMemoryStatusStore(),
        agentWallet: {
          walletAddress: async () => verifiedRecoveryAccount,
          watchRequest: async (pollingId) => {
            calls.push(`awaiting:${pollingId}`);
            return { pollingId, status: "AWAITING_MFA", intent: "Approve swap" };
          },
          swapStatus: async () => {
            throw new Error("swap status must not run while MFA is pending");
          },
        },
      });
      expect(awaiting.job.status).toBe("awaiting_mfa");

      const pending = await recoverSweepJobOnce({
        sweepId: "restart-recovery",
        jobStore: new AtomicFileSweepJobStore(filePath, () => 1_002),
        statusStore: new InMemoryStatusStore(),
        agentWallet: {
          walletAddress: async () => verifiedRecoveryAccount,
          watchRequest: async (pollingId) => {
            calls.push(`pending:${pollingId}`);
            return { pollingId, status: "PENDING", intent: "Execute swap" };
          },
          swapStatus: async () => {
            throw new Error("swap status must not run while request is pending");
          },
        },
      });
      expect(pending.job.status).toBe("running");

      const completed = await recoverSweepJobOnce({
        sweepId: "restart-recovery",
        jobStore: new AtomicFileSweepJobStore(filePath, () => 1_003),
        statusStore: new InMemoryStatusStore(),
        agentWallet: {
          walletAddress: async () => verifiedRecoveryAccount,
          watchRequest: async (pollingId) => {
            calls.push(`completed:${pollingId}`);
            return completedRequest(pollingId);
          },
          swapStatus: async (quoteId) => {
            calls.push(`status:${quoteId}`);
            return "status: COMPLETED\ntransactionHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n";
          },
        },
        balanceReader: {
          tokenBalanceRaw: async () => 100n,
        },
        postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
      });
      expect(completed.job).toMatchObject({
        status: "completed",
        creditedRecoveryPollingIds: ["poll-1"],
        creditedRecoveryQuoteIds: ["quote-1"],
        chainExecutionCompletedCount: 1,
        chainExecutionRemainingCount: 0,
      });

      const replayed = await recoverSweepJobOnce({
        sweepId: "restart-recovery",
        jobStore: new AtomicFileSweepJobStore(filePath, () => 1_004),
        statusStore: new InMemoryStatusStore(),
        agentWallet: {
          walletAddress: async () => verifiedRecoveryAccount,
          watchRequest: async () => {
            throw new Error("terminal recovery must not watch again");
          },
          swapStatus: async () => {
            throw new Error("terminal recovery must not poll again");
          },
        },
      });
      expect(replayed.job.status).toBe("completed");
      expect(calls).toEqual([
        "awaiting:poll-1",
        "pending:poll-1",
        "completed:poll-1",
        "status:quote-1",
      ]);
    } finally {
      if (previousAclOverride === undefined) {
        delete process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL;
      } else {
        process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL = previousAclOverride;
      }
    }
  });

  it("recovers a persisted native bridge only after destination balance growth", async () => {
    const previousAclOverride = process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL;
    process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL = "1";
    try {
      const filePath = join(mkdtempSync(join(tmpdir(), "sweep-destination-recovery-")), "state.json");
      const initialStore = new AtomicFileSweepJobStore(filePath, () => 1_000);
      initialStore.create({
        sweepId: "destination-recovery",
        mode: "execute",
        userAccount: "0x1111111111111111111111111111111111111111",
        sourceChainIds: [42161],
        destinationChainId: 59144,
        destinationSymbol: "ETH",
      });
      initialStore.update("destination-recovery", {
        status: "running",
        quoteIds: ["quote-bridge"],
        pollingIds: ["poll-bridge"],
        executionAttempts: [{
          quoteId: "quote-bridge",
          pollingId: "poll-bridge",
          executionGroupChainId: 42161,
          executionGroupStepCount: 1,
          stepType: "native_bridge",
          postExecutionDestinationBalanceCheck: {
            chainId: 59144,
            beforeBalanceRaw: "100",
            minimumIncreaseRaw: "1",
          },
          phase: "submitted",
          quoteExpiresAtUnixSeconds: 2_000,
        }],
        chainExecutionTotalCount: 1,
        chainExecutionCompletedCount: 0,
        chainExecutionFailedCount: 0,
        chainExecutionRemainingCount: 1,
      });
      const calls: string[] = [];

      const recovered = await recoverSweepJobOnce({
        sweepId: "destination-recovery",
        jobStore: new AtomicFileSweepJobStore(filePath, () => 1_001),
        statusStore: new InMemoryStatusStore(),
        agentWallet: {
          walletAddress: async () => verifiedRecoveryAccount,
          watchRequest: async (pollingId) => {
            calls.push(`watch:${pollingId}`);
            return completedRequest(pollingId);
          },
          swapStatus: async (quoteId) => {
            calls.push(`status:${quoteId}`);
            return "status: COMPLETED\ntransactionHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n";
          },
        },
        balanceReader: {
          scanNativeBalances: async () => [{
            chainId: 59144,
            symbol: "ETH",
            amount: "0",
            amountRaw: "101",
            usdValue: "0",
            assetId: "eip155:59144/slip44:60",
          }],
        },
        postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
      });

      expect(recovered.job).toMatchObject({
        status: "completed",
        creditedRecoveryPollingIds: ["poll-bridge"],
        creditedRecoveryQuoteIds: ["quote-bridge"],
        chainExecutionCompletedCount: 1,
        chainExecutionRemainingCount: 0,
      });
      expect(calls).toEqual(["watch:poll-bridge", "status:quote-bridge"]);
      expect(new AtomicFileSweepJobStore(filePath, () => 1_002).get("destination-recovery")?.status)
        .toBe("completed");

      const replayed = await recoverSweepJobOnce({
        sweepId: "destination-recovery",
        jobStore: new AtomicFileSweepJobStore(filePath, () => 1_003),
        statusStore: new InMemoryStatusStore(),
        agentWallet: {
          walletAddress: async () => verifiedRecoveryAccount,
          watchRequest: async () => { throw new Error("terminal job must not watch again"); },
          swapStatus: async () => { throw new Error("terminal job must not poll again"); },
        },
      });
      expect(replayed.job.status).toBe("completed");
    } finally {
      if (previousAclOverride === undefined) {
        delete process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL;
      } else {
        process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL = previousAclOverride;
      }
    }
  });

  it.each([
    {
      name: "unavailable",
      currentBalanceRaw: undefined,
      expectedError: "post_execution_balance_unavailable",
    },
    {
      name: "unchanged",
      currentBalanceRaw: 1_000n,
      expectedError: "post_execution_balance_not_reduced",
    },
  ])("fails recovered terminal swap when source balance is $name", async ({
    currentBalanceRaw,
    expectedError,
  }) => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    const token = "0x2222222222222222222222222222222222222222" as const;
    jobStore.create({
      sweepId: `post-balance-${expectedError}`,
      mode: "execute",
      userAccount: "0x1111111111111111111111111111111111111111",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update(`post-balance-${expectedError}`, {
      status: "running",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [{
        quoteId: "quote-1",
        pollingId: "poll-1",
        executionGroupChainId: 59144,
        executionGroupStepCount: 1,
        stepType: "swap",
        postExecutionSourceBalanceCheck: {
          chainId: 59144,
          token,
          beforeBalanceRaw: "1000",
          sellAmountRaw: "900",
        },
        phase: "submitted",
        quoteExpiresAtUnixSeconds: 2_000,
      }],
      chainExecutionTotalCount: 1,
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 1,
    });
    let balanceReads = 0;

    const recovered = await recoverSweepJobOnce({
      sweepId: `post-balance-${expectedError}`,
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async () =>
          "status: COMPLETED\ntransactionHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
      },
      balanceReader: {
        tokenBalanceRaw: async () => {
          balanceReads += 1;
          return currentBalanceRaw;
        },
      },
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
    });

    expect(recovered.job).toMatchObject({
      status: "failed",
      errors: [expectedError],
      creditedRecoveryQuoteIds: [],
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 1,
      chainExecutionRemainingCount: 0,
    });
    expect(balanceReads).toBe(1);
    const serializedEvents = JSON.stringify(statusStore.events(`post-balance-${expectedError}`));
    expect(serializedEvents).not.toContain(token);
    expect(serializedEvents).not.toContain("1000");
    expect(serializedEvents).toContain(expectedError);
  });

  it("re-verifies an already credited terminal quote before completing recovery", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "credited-terminal-without-proof",
      mode: "execute",
      userAccount: "0x1111111111111111111111111111111111111111",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("credited-terminal-without-proof", {
      status: "running",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      creditedRecoveryQuoteIds: ["quote-1"],
      executionAttempts: [{
        quoteId: "quote-1",
        pollingId: "poll-1",
        executionGroupChainId: 59144,
        executionGroupStepCount: 1,
        stepType: "swap",
        postExecutionSourceBalanceCheck: {
          chainId: 59144,
          token: "0x2222222222222222222222222222222222222222",
          beforeBalanceRaw: "1000",
          sellAmountRaw: "900",
        },
        phase: "submitted",
        quoteExpiresAtUnixSeconds: 2_000,
      }],
      chainExecutionTotalCount: 1,
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 0,
    });
    let balanceReads = 0;

    const recovered = await recoverSweepJobOnce({
      sweepId: "credited-terminal-without-proof",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async () => "status: COMPLETED\n",
      },
      balanceReader: {
        tokenBalanceRaw: async () => {
          balanceReads += 1;
          return 1_000n;
        },
      },
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
    });

    expect(recovered.job).toMatchObject({
      status: "failed",
      errors: ["post_execution_balance_not_reduced"],
    });
    expect(balanceReads).toBe(1);
  });

  it("fails closed for a legacy quote-only terminal checkpoint without balance bindings", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "quote-only-crash",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("quote-only-crash", {
      status: "running",
      quoteIds: ["quote-1"],
      pollingIds: [],
    });
    const calls: string[] = [];

    const recovered = await recoverSweepJobOnce({
      sweepId: "quote-only-crash",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async () => {
          calls.push("watch");
          throw new Error("quote-only recovery must not watch without a polling id");
        },
        swapStatus: async (quoteId) => {
          calls.push(`status:${quoteId}`);
          return "status: COMPLETED\ntransactionHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n";
        },
      },
    });

    expect(calls).toEqual(["status:quote-1"]);
    expect(recovered.job).toMatchObject({
      status: "failed",
      errors: ["post_execution_balance_unavailable"],
      creditedRecoveryQuoteIds: [],
      chainExecutionCompletedCount: 0,
      chainExecutionRemainingCount: 0,
    });
  });

  it("fails closed for a legacy polling terminal checkpoint without balance bindings", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "polling-only-crash",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("polling-only-crash", {
      status: "running",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });

    const recovered = await recoverSweepJobOnce({
      sweepId: "polling-only-crash",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async () => "status: COMPLETED\n",
      },
    });

    expect(recovered.job).toMatchObject({
      status: "failed",
      errors: ["post_execution_balance_unavailable"],
      creditedRecoveryQuoteIds: [],
      chainExecutionCompletedCount: 0,
      chainExecutionRemainingCount: 0,
    });
  });

  it("does not credit a quote-only completed recovery twice", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "quote-only-idempotent-recovery",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("quote-only-idempotent-recovery", {
      status: "running",
      quoteIds: ["quote-1"],
      pollingIds: [],
    });
    const input = {
      sweepId: "quote-only-idempotent-recovery",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async () => {
          throw new Error("quote-only recovery must not watch without a polling id");
        },
        swapStatus: async () => "status: COMPLETED\ntransactionHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
      },
    };

    const first = await recoverSweepJobOnce(input);
    const second = await recoverSweepJobOnce(input);

    expect(first.job).toMatchObject({
      status: "failed",
      errors: ["post_execution_balance_unavailable"],
      creditedRecoveryQuoteIds: [],
      chainExecutionCompletedCount: 0,
      chainExecutionRemainingCount: 0,
    });
    expect(second.job).toMatchObject({
      status: "failed",
      errors: ["post_execution_balance_unavailable"],
      creditedRecoveryQuoteIds: [],
      chainExecutionCompletedCount: 0,
      chainExecutionRemainingCount: 0,
    });
  });

  it("keeps a quote-only pending checkpoint active for another status refresh", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "quote-only-pending",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("quote-only-pending", {
      status: "running",
      quoteIds: ["quote-1"],
    });

    const recovered = await recoverSweepJobOnce({
      sweepId: "quote-only-pending",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async () => {
          throw new Error("watch should not run");
        },
        swapStatus: async () => "status: PENDING\n",
      },
    });

    expect(recovered.job).toMatchObject({
      status: "running",
      errors: ["agent_wallet_polling_id_unavailable"],
    });
  });

  it("does not complete a job while any persisted quote remains pending", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "mixed-terminal-status",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("mixed-terminal-status", {
      status: "running",
      quoteIds: ["quote-1", "quote-2"],
      pollingIds: ["poll-1", "poll-2"],
      executionAttempts: [
        { quoteId: "quote-1", pollingId: "poll-1", executionGroupChainId: 59144, executionGroupStepCount: 2 },
        { quoteId: "quote-2", pollingId: "poll-2", executionGroupChainId: 59144, executionGroupStepCount: 2 },
      ],
    });

    const recovered = await recoverSweepJobOnce({
      sweepId: "mixed-terminal-status",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async (quoteId) => quoteId === "quote-1" ? "status: COMPLETED\n" : "status: PENDING\n",
      },
    });

    expect(recovered.job).toMatchObject({
      status: "running",
      chainExecutionCompletedCount: 0,
      chainExecutionRemainingCount: 1,
    });
  });

  it("credits one completed execution group instead of one chain per request", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "multi-step-one-group",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144, 42161],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("multi-step-one-group", {
      status: "running",
      quoteIds: ["quote-1", "quote-2"],
      pollingIds: ["poll-1", "poll-2"],
      executionAttempts: [
        { quoteId: "quote-1", pollingId: "poll-1", executionGroupChainId: 59144, executionGroupStepCount: 2 },
        { quoteId: "quote-2", pollingId: "poll-2", executionGroupChainId: 59144, executionGroupStepCount: 2 },
      ],
    });

    const recovered = await recoverSweepJobOnce({
      sweepId: "multi-step-one-group",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async () => "status: COMPLETED\n",
      },
    });

    expect(recovered.job).toMatchObject({
      status: "failed",
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 1,
      chainExecutionRemainingCount: 1,
      errors: ["partial_execution_requires_fresh_preview"],
      creditedRecoveryQuoteIds: ["quote-1", "quote-2"],
    });
  });

  it("does not credit a completed request in a mixed terminal recovery without balance proof", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "mixed-source-outcomes",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144, 42161],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    jobStore.update("mixed-source-outcomes", {
      status: "running",
      quoteIds: ["quote-1", "quote-2"],
      pollingIds: ["poll-1", "poll-2"],
      executionAttempts: [
        { quoteId: "quote-1", pollingId: "poll-1", executionGroupChainId: 59144, executionGroupStepCount: 1 },
        { quoteId: "quote-2", pollingId: "poll-2", executionGroupChainId: 42161, executionGroupStepCount: 1 },
      ],
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 2,
    });
    const statusCalls: string[] = [];

    const recovered = await recoverSweepJobOnce({
      sweepId: "mixed-source-outcomes",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => ({
          pollingId,
          status: pollingId === "poll-1" ? "FAILED" : "COMPLETED",
          intent: "Recover reviewed source-network route",
        }),
        swapStatus: async (quoteId) => {
          statusCalls.push(quoteId);
          return "status: COMPLETED\n";
        },
      },
    });

    expect(statusCalls).toEqual([]);
    expect(recovered.job).toMatchObject({
      status: "failed",
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 1,
      chainExecutionRemainingCount: 1,
      creditedRecoveryQuoteIds: [],
      errors: ["wallet_request_failed"],
    });
  });

  it("verifies and credits a confirmed group before failing a mixed terminal recovery", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "mixed-verified-outcomes",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144, 42161],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    jobStore.update("mixed-verified-outcomes", {
      status: "running",
      quoteIds: ["quote-confirmed", "quote-failed"],
      pollingIds: ["poll-confirmed", "poll-failed"],
      executionAttempts: [
        verifiedSwapAttempt("quote-confirmed", "poll-confirmed", 59144),
        verifiedSwapAttempt("quote-failed", "poll-failed", 42161),
      ],
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 2,
    });
    const statusCalls: string[] = [];
    let balanceReads = 0;

    const recovered = await recoverSweepJobOnce({
      sweepId: "mixed-verified-outcomes",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => ({
          pollingId,
          status: pollingId === "poll-confirmed" ? "CONFIRMED" : "FAILED",
          intent: "Recover reviewed source-network route",
        }),
        swapStatus: async (quoteId) => {
          statusCalls.push(quoteId);
          if (quoteId !== "quote-confirmed") {
            throw new Error("failed request quote must not be polled again");
          }
          return "status: COMPLETED\ntxHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n";
        },
      },
      balanceReader: {
        tokenBalanceRaw: async () => {
          balanceReads += 1;
          return 100n;
        },
      },
    });

    expect(statusCalls).toEqual(["quote-confirmed"]);
    expect(balanceReads).toBe(1);
    expect(recovered.job).toMatchObject({
      status: "failed",
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 1,
      chainExecutionRemainingCount: 0,
      creditedRecoveryQuoteIds: ["quote-confirmed"],
      errors: ["wallet_request_failed"],
    });
  });

  it("completes a single chain only after every reviewed group step is terminal", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "complete-multi-step-group",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("complete-multi-step-group", {
      status: "running",
      quoteIds: ["quote-1", "quote-2"],
      pollingIds: ["poll-1", "poll-2"],
      executionAttempts: [
        { quoteId: "quote-1", pollingId: "poll-1", executionGroupChainId: 59144, executionGroupStepCount: 2 },
        { quoteId: "quote-2", pollingId: "poll-2", executionGroupChainId: 59144, executionGroupStepCount: 2 },
      ],
    });

    const recovered = await recoverSweepJobOnce({
      sweepId: "complete-multi-step-group",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async () => "status: COMPLETED\n",
      },
    });

    expect(recovered.job).toMatchObject({
      status: "completed",
      chainExecutionCompletedCount: 1,
      chainExecutionRemainingCount: 0,
    });
  });

  it("bounds concurrent quote status recovery for large persisted attempts", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const quoteIds = Array.from({ length: 12 }, (_, index) => `quote-${index + 1}`);
    jobStore.create({
      sweepId: "bounded-quote-recovery",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: quoteIds.map((_, index) => index + 1),
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("bounded-quote-recovery", {
      status: "running",
      quoteIds,
      executionAttempts: quoteIds.map((quoteId, index) => ({
        quoteId,
        executionGroupChainId: index + 1,
        executionGroupStepCount: 1,
      })),
    });
    let active = 0;
    let peak = 0;

    const recovered = await recoverSweepJobOnce({
      sweepId: "bounded-quote-recovery",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async () => {
          throw new Error("watch should not run");
        },
        swapStatus: async () => {
          active += 1;
          peak = Math.max(peak, active);
          await Promise.resolve();
          active -= 1;
          return "status: COMPLETED\n";
        },
      },
    });

    expect(peak).toBe(4);
    expect(recovered.job).toMatchObject({
      status: "completed",
      chainExecutionCompletedCount: 12,
      chainExecutionRemainingCount: 0,
    });
  });

  it("rejects a legacy checkpoint without a persisted account before wallet inspection", async () => {
    const jobStore = singleRecoverableJob("missing-recovery-account");
    jobStore.update("missing-recovery-account", { userAccount: "pending" });
    const statusStore = new InMemoryStatusStore();
    const calls: string[] = [];

    await expect(recoverSweepJobOnce({
      sweepId: "missing-recovery-account",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => {
          calls.push("account");
          return verifiedRecoveryAccount;
        },
        watchRequest: async () => {
          calls.push("watch");
          throw new Error("watch must not run without a persisted account");
        },
        swapStatus: async () => {
          calls.push("status");
          throw new Error("status must not run without a persisted account");
        },
      },
    })).rejects.toMatchObject({
      code: "RECOVERY_NOT_POSSIBLE",
      details: { stage: "recovery_account_binding_unavailable" },
    });
    expect(calls).toEqual([]);
    expect(statusStore.events("missing-recovery-account")).toEqual([]);
  });

  it("keeps recovery active when the restart account differs before status inspection", async () => {
    const jobStore = singleRecoverableJob("restart-account-mismatch");
    const statusStore = new InMemoryStatusStore();
    const calls: string[] = [];

    const recovered = await recoverSweepJobOnce({
      sweepId: "restart-account-mismatch",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => {
          calls.push("account");
          return changedRecoveryAccount;
        },
        watchRequest: async () => {
          calls.push("watch");
          throw new Error("watch must not run for a mismatched account");
        },
        swapStatus: async () => {
          calls.push("status");
          throw new Error("status must not run for a mismatched account");
        },
      },
    });

    expect(calls).toEqual(["account"]);
    expect(recovered.job).toMatchObject({
      status: "awaiting_mfa",
      creditedRecoveryPollingIds: [],
      creditedRecoveryQuoteIds: [],
      errors: ["active_account_changed_during_recovery"],
    });
    expect(JSON.stringify(statusStore.events("restart-account-mismatch")))
      .not.toContain(changedRecoveryAccount);
  });

  it("does not credit or inspect quote status when the account changes across watch", async () => {
    const jobStore = singleRecoverableJob("watch-account-drift");
    const calls: string[] = [];
    let accountReads = 0;

    const recovered = await recoverSweepJobOnce({
      sweepId: "watch-account-drift",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => {
          calls.push("account");
          accountReads += 1;
          return accountReads === 1 ? verifiedRecoveryAccount : changedRecoveryAccount;
        },
        watchRequest: async (pollingId) => {
          calls.push("watch");
          return completedRequest(pollingId);
        },
        swapStatus: async () => {
          calls.push("status");
          throw new Error("status must not run after watch account drift");
        },
      },
    });

    expect(calls).toEqual(["account", "watch", "account"]);
    expect(recovered.job).toMatchObject({
      status: "awaiting_mfa",
      creditedRecoveryPollingIds: [],
      creditedRecoveryQuoteIds: [],
      errors: ["active_account_changed_during_recovery"],
    });
  });

  it("does not credit or read balances when the account changes across swap status", async () => {
    const jobStore = singleRecoverableJob("status-account-drift");
    const calls: string[] = [];
    let accountReads = 0;

    const recovered = await recoverSweepJobOnce({
      sweepId: "status-account-drift",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => {
          calls.push("account");
          accountReads += 1;
          return accountReads <= 3 ? verifiedRecoveryAccount : changedRecoveryAccount;
        },
        watchRequest: async (pollingId) => {
          calls.push("watch");
          return completedRequest(pollingId);
        },
        swapStatus: async () => {
          calls.push("status");
          return "status: COMPLETED\n";
        },
      },
      balanceReader: {
        tokenBalanceRaw: async () => {
          calls.push("balance");
          throw new Error("balance must not run after status account drift");
        },
      },
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
    });

    expect(calls).toEqual(["account", "watch", "account", "account", "status", "account"]);
    expect(recovered.job).toMatchObject({
      status: "awaiting_mfa",
      creditedRecoveryPollingIds: [],
      creditedRecoveryQuoteIds: [],
      errors: ["active_account_changed_during_recovery"],
    });
  });

  it("still credits terminal status with balance proof when the account remains bound", async () => {
    const jobStore = singleRecoverableJob("stable-recovery-account");
    const calls: string[] = [];

    const recovered = await recoverSweepJobOnce({
      sweepId: "stable-recovery-account",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => {
          calls.push("account");
          return verifiedRecoveryAccount;
        },
        watchRequest: async (pollingId) => {
          calls.push("watch");
          return completedRequest(pollingId);
        },
        swapStatus: async () => {
          calls.push("status");
          return "status: COMPLETED\n";
        },
      },
      balanceReader: {
        tokenBalanceRaw: async () => {
          calls.push("balance");
          return 100n;
        },
      },
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
    });

    expect(calls).toEqual([
      "account",
      "watch",
      "account",
      "account",
      "status",
      "account",
      "balance",
      "account",
    ]);
    expect(recovered.job).toMatchObject({
      status: "completed",
      creditedRecoveryPollingIds: ["poll-1"],
      creditedRecoveryQuoteIds: ["quote-1"],
      chainExecutionCompletedCount: 1,
      chainExecutionRemainingCount: 0,
      errors: [],
    });
  });

  it("watches existing polling ids and marks the job completed without executing a quote", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      userAccount: verifiedRecoveryAccount,
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [verifiedSwapAttempt("quote-1", "poll-1", 59144)],
    });
    const calls: string[] = [];

    const result = await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => {
          calls.push(`watch:${pollingId}`);
          return completedRequest(pollingId);
        },
        swapStatus: async (quoteId) => {
          calls.push(`status:${quoteId}`);
          return `status: COMPLETED
txHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
`;
        },
      },
      balanceReader: verifiedRecoveryBalanceReader,
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
    });

    expect(result.job).toMatchObject({
      status: "completed",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
    });
    expect(calls).toEqual(["watch:poll-1", "status:quote-1"]);
    expect(statusStore.events("sweep-1")).toContainEqual(
      expect.objectContaining({ type: "completed" }),
    );
  });

  it("fails partial recovery closed when remaining source chains require a fresh Preview", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144, 42161],
      destinationChainId: 10,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      userAccount: verifiedRecoveryAccount,
      quoteIds: ["quote-59144"],
      pollingIds: ["poll-59144"],
      executionAttempts: [verifiedSwapAttempt("quote-59144", "poll-59144", 59144)],
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 2,
    });

    const result = await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async () => `status: COMPLETED
txHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
        `,
      },
      balanceReader: verifiedRecoveryBalanceReader,
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
    });

    expect(result.job).toMatchObject({
      status: "failed",
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 1,
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      errors: ["partial_execution_requires_fresh_preview"],
    });
    expect(statusStore.events("sweep-1")).not.toContainEqual(
      expect.objectContaining({ type: "completed" }),
    );
    expect(statusStore.events("sweep-1")).toContainEqual(
      expect.objectContaining({ type: "failed" }),
    );
  });

  it("does not credit the same recovered request twice", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144, 42161],
      destinationChainId: 10,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      userAccount: verifiedRecoveryAccount,
      quoteIds: ["quote-59144"],
      pollingIds: ["poll-59144"],
      executionAttempts: [verifiedSwapAttempt("quote-59144", "poll-59144", 59144)],
    });
    const input = {
      sweepId: "sweep-1",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId: string) => completedRequest(pollingId),
        swapStatus: async () => "status: COMPLETED\n",
      },
      balanceReader: verifiedRecoveryBalanceReader,
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
    };

    await recoverSweepJobOnce(input);
    const repeated = await recoverSweepJobOnce(input);

    expect(repeated.job).toMatchObject({
      status: "failed",
      chainExecutionCompletedCount: 1,
      chainExecutionRemainingCount: 1,
      creditedRecoveryPollingIds: ["poll-59144"],
      errors: ["partial_execution_requires_fresh_preview"],
    });
  });

  it("does not recount a group already completed by the normal runner", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "normal-runner-credit",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144, 42161],
      destinationChainId: 10,
      destinationSymbol: "ETH",
    });
    jobStore.update("normal-runner-credit", {
      status: "running",
      quoteIds: ["quote-59144"],
      pollingIds: ["poll-59144"],
      executionAttempts: [verifiedSwapAttempt("quote-59144", "poll-59144", 59144)],
      creditedRecoveryQuoteIds: ["quote-59144"],
      balanceVerifiedRecoveryQuoteIds: ["quote-59144"],
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 1,
    });

    const recovered = await recoverSweepJobOnce({
      sweepId: "normal-runner-credit",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async () => "status: COMPLETED\n",
      },
    });

    expect(recovered.job).toMatchObject({
      status: "failed",
      creditedRecoveryQuoteIds: ["quote-59144"],
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 1,
      errors: ["partial_execution_requires_fresh_preview"],
    });
  });
  it("keeps the job awaiting MFA when the existing wallet request is still pending", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      userAccount: verifiedRecoveryAccount,
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [verifiedSwapAttempt("quote-1", "poll-1", 59144)],
    });

    const result = await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => ({
          pollingId,
          status: "AWAITING_MFA",
          intent: "Approve 1 LINEA for swap on Linea",
        }),
        swapStatus: async () => {
          throw new Error("swapStatus should not run while MFA is pending");
        },
      },
      balanceReader: verifiedRecoveryBalanceReader,
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
    });

    expect(result.job).toMatchObject({
      status: "awaiting_mfa",
      errors: [],
    });
    expect(result.diagnostics).toMatchObject({
      recoveryAction: "approve_mfa",
      needsAttention: true,
    });
  });

  it.each(["PENDING", "BROADCASTED"] as const)(
    "keeps %s wallet requests active without asking for another MFA approval",
    async (requestStatus) => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const calls: string[] = [];
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      userAccount: verifiedRecoveryAccount,
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [verifiedSwapAttempt("quote-1", "poll-1", 59144)],
    });

    const result = await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      nowUnixSeconds: 1_100,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => {
          calls.push(`watch:${pollingId}`);
          return {
            pollingId,
            status: requestStatus,
            intent: "Swap 0.007617 USDC for ETH on Linea via openocean",
          };
        },
        swapStatus: async (quoteId) => {
          calls.push(`status:${quoteId}`);
          return "status: COMPLETED\n";
        },
      },
    });

    expect(result.job).toMatchObject({
      status: "running",
      errors: [],
    });
    expect(result.diagnostics).toMatchObject({
      recoveryAction: "wait",
      needsAttention: false,
      recoveryHint: expect.stringContaining("Keep polling"),
    });
    expect(calls).toEqual(["watch:poll-1"]);
    },
  );

  it("treats confirmed wallet requests as successful during recovery", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const calls: string[] = [];
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      userAccount: verifiedRecoveryAccount,
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [verifiedSwapAttempt("quote-1", "poll-1", 59144)],
    });

    const result = await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => {
          calls.push(`watch:${pollingId}`);
          return {
            pollingId,
            status: "CONFIRMED",
            intent: "Swap confirmed",
          };
        },
        swapStatus: async (quoteId) => {
          calls.push(`status:${quoteId}`);
          return `status: COMPLETED
txHash: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
`;
        },
      },
      balanceReader: verifiedRecoveryBalanceReader,
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
    });

    expect(result.job).toMatchObject({
      status: "completed",
      transactionHashes: ["0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
    });
    expect(calls).toEqual(["watch:poll-1", "status:quote-1"]);
  });

  it("rejects recovery when an active job has no polling ids", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", { status: "running" });

    await expect(
      recoverSweepJobOnce({
        sweepId: "sweep-1",
        jobStore,
        statusStore: new InMemoryStatusStore(),
        agentWallet: fakeRecoveryWallet(),
      }),
    ).rejects.toMatchObject({
      code: "RECOVERY_NOT_POSSIBLE",
    } satisfies Partial<SweepDustError>);
  });

  it("rejects recovery when wallet polling ids exist without persisted quote ids", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    const calls: string[] = [];
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      pollingIds: ["poll-1"],
    });

    await expect(
      recoverSweepJobOnce({
        sweepId: "sweep-1",
        jobStore,
        statusStore,
        agentWallet: {
          walletAddress: async () => verifiedRecoveryAccount,
          watchRequest: async (pollingId) => {
            calls.push(`watch:${pollingId}`);
            return completedRequest(pollingId);
          },
          swapStatus: async (quoteId) => {
            calls.push(`status:${quoteId}`);
            return "status: COMPLETED\n";
          },
        },
      }),
    ).rejects.toMatchObject({
      code: "RECOVERY_NOT_POSSIBLE",
    } satisfies Partial<SweepDustError>);

    expect(calls).toEqual([]);
    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "awaiting_mfa",
      quoteIds: [],
      pollingIds: ["poll-1"],
    });
    expect(statusStore.events("sweep-1")).not.toContainEqual(
      expect.objectContaining({ type: "completed" }),
    );
  });

  it.each(["--help", "poll/1", "poll;1"] as const)(
    "rejects unsafe persisted wallet id %j before calling Agent Wallet recovery commands",
    async (unsafePollingId) => {
      const jobStore = unsafeRecoveryJobStore(unsafePollingId);
    const statusStore = new InMemoryStatusStore();
    const calls: string[] = [];

    await expect(
      recoverSweepJobOnce({
        sweepId: "sweep-1",
        jobStore,
        statusStore,
        agentWallet: {
          walletAddress: async () => verifiedRecoveryAccount,
          watchRequest: async (pollingId) => {
            calls.push(`watch:${pollingId}`);
            return completedRequest(pollingId);
          },
          swapStatus: async (quoteId) => {
            calls.push(`status:${quoteId}`);
            return "status: COMPLETED\n";
          },
        },
      }),
    ).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
    } satisfies Partial<SweepDustError>);

    expect(calls).toEqual([]);
    expect(statusStore.events("sweep-1")).toEqual([]);
    },
  );

  it("redacts raw wallet errors from recovery audit metadata", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });

    const result = await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async () => {
          throw new Error("wallet failed with mnemonic alpha beta gamma and password hunter2");
        },
        swapStatus: async () => "status: COMPLETED\n",
      },
    });

    expect(result.job).toMatchObject({
      status: "awaiting_mfa",
      errors: ["agent_wallet_recovery_failed"],
    });
    const recoveryEvent = statusStore.events("sweep-1").find((event) => event.type === "executing");
    const serialized = JSON.stringify(recoveryEvent);
    expect(serialized).not.toContain("mnemonic");
    expect(serialized).not.toContain("alpha beta gamma");
    expect(serialized).not.toContain("hunter2");
  });

  it("redacts unsafe watched intent text before persisting recovery audit metadata", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });

    const result = await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => ({
          pollingId,
          status: "AWAITING_MFA",
          intent: "Approve with private key hunter2 and quoteId quote-secret",
        }),
        swapStatus: async () => {
          throw new Error("swapStatus should not run while MFA is pending");
        },
      },
    });

    expect(result.job).toMatchObject({ status: "awaiting_mfa" });
    const serialized = JSON.stringify(statusStore.events("sweep-1"));
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).toContain("\"intent\":\"[redacted]\"");
  });

  it("redacts request identifiers embedded in otherwise safe watched intent text", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "sweep-identifier-redaction",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-identifier-redaction", {
      status: "awaiting_mfa",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });

    await recoverSweepJobOnce({
      sweepId: "sweep-identifier-redaction",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => ({
          pollingId,
          status: "AWAITING_MFA",
          intent: "Approve request req-private-123",
        }),
        swapStatus: async () => {
          throw new Error("swapStatus should not run while MFA is pending");
        },
      },
    });

    const serialized = JSON.stringify(statusStore.events("sweep-identifier-redaction"));
    expect(serialized).not.toContain("req-private-123");
    expect(serialized).toContain("\"intent\":\"[redacted]\"");
  });

  it("does not include polling ids in rejected recovery error codes", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });

    const result = await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => ({
          pollingId,
          status: "REJECTED",
          intent: "Rejected swap",
        }),
        swapStatus: async () => {
          throw new Error("swapStatus should not run after rejection");
        },
      },
    });

    expect(result.job).toMatchObject({
      status: "failed",
      errors: ["wallet_request_rejected"],
    });
    expect(JSON.stringify(result.job.errors)).not.toContain("poll-1");
  });

  it("does not include polling ids in failed recovery error codes", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });

    const result = await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => ({
          pollingId,
          status: "FAILED",
          intent: "Failed swap",
        }),
        swapStatus: async () => {
          throw new Error("swapStatus should not run after failure");
        },
      },
    });

    expect(result.job).toMatchObject({
      status: "failed",
      errors: ["wallet_request_failed"],
    });
    expect(JSON.stringify(result.job.errors)).not.toContain("poll-1");
  });

  it("keeps recovery active without persisting unsafe returned wallet request ids", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });

    const result = await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async () => ({
          pollingId: "--help",
          status: "AWAITING_MFA",
          intent: "Approve swap",
        }),
        swapStatus: async () => {
          throw new Error("swapStatus should not run after unsafe polling id");
        },
      },
    });

    expect(result.job).toMatchObject({
      status: "awaiting_mfa",
      errors: ["agent_wallet_recovery_failed"],
    });
    const serialized = JSON.stringify(statusStore.events("sweep-1"));
    expect(serialized).not.toContain("--help");
    expect(serialized).toContain("agent_wallet_recovery_failed");
  });

  it("does not persist raw swap status output during successful recovery", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      userAccount: verifiedRecoveryAccount,
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [verifiedSwapAttempt("quote-1", "poll-1", 59144)],
    });

    await recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async () => `status: COMPLETED
txHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
debugSecret: should-not-persist
`,
      },
      balanceReader: verifiedRecoveryBalanceReader,
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
    });

    const completedEvent = statusStore.events("sweep-1").find((event) => event.type === "completed");
    const serialized = JSON.stringify(completedEvent);
    expect(serialized).toContain("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(serialized).not.toContain("debugSecret");
    expect(serialized).not.toContain("should-not-persist");
    expect(completedEvent?.metadata).toMatchObject({
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
    });
  });
});

describe("submitSweepJobRecovery", () => {
  it("returns immediately and schedules recovery work", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const scheduled: Promise<unknown>[] = [];
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      userAccount: verifiedRecoveryAccount,
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [verifiedSwapAttempt("quote-1", "poll-1", 59144)],
    });

    const response = submitSweepJobRecovery({
      sweepId: "sweep-1",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async () => "status: COMPLETED\n",
      },
      balanceReader: verifiedRecoveryBalanceReader,
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
      schedule: (task) => {
        scheduled.push(task());
      },
    });

    expect(response.job).toMatchObject({ status: "awaiting_mfa" });
    expect(response.scheduled).toBe(true);
    await Promise.all(scheduled);
    expect(jobStore.get("sweep-1")).toMatchObject({ status: "completed" });
  });

  it("keeps recovered terminal state when optional status-store cleanup fails", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const scheduled: Promise<unknown>[] = [];
    const statusStore = Object.assign(new InMemoryStatusStore(), {
      close: () => {
        throw new Error("close failed");
      },
    });
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: verifiedRecoveryAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      userAccount: verifiedRecoveryAccount,
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [verifiedSwapAttempt("quote-1", "poll-1", 59144)],
    });

    submitSweepJobRecovery({
      sweepId: "sweep-1",
      jobStore,
      statusStore,
      agentWallet: {
        walletAddress: async () => verifiedRecoveryAccount,
        watchRequest: async (pollingId) => completedRequest(pollingId),
        swapStatus: async () => "status: COMPLETED\n",
      },
      balanceReader: verifiedRecoveryBalanceReader,
      postBalanceVerifyOptions: { maxAttempts: 1, delayMs: 0 },
      schedule: (task) => scheduled.push(task()),
    });

    await expect(Promise.all(scheduled)).resolves.toBeDefined();
    expect(jobStore.get("sweep-1")).toMatchObject({ status: "completed" });
  });

  it("rejects unsafe persisted wallet ids before scheduling recovery work", () => {
    const jobStore = unsafeRecoveryJobStore("poll/1");
    const scheduled: Array<() => Promise<void>> = [];

    expect(() =>
      submitSweepJobRecovery({
        sweepId: "sweep-1",
        jobStore,
        statusStore: new InMemoryStatusStore(),
        agentWallet: fakeRecoveryWallet(),
        schedule: (task) => {
          scheduled.push(task);
        },
      }),
    ).toThrow(SweepDustError);
    expect(scheduled).toEqual([]);
  });
});

function completedRequest(pollingId: string): AgentWalletPendingRequest {
  return {
    pollingId,
    status: "COMPLETED",
    intent: "Swap LINEA to ETH",
  };
}

const verifiedRecoveryAccount = "0x1111111111111111111111111111111111111111" as const;
const changedRecoveryAccount = "0x3333333333333333333333333333333333333333" as const;
const verifiedRecoveryBalanceReader = {
  tokenBalanceRaw: async () => 100n,
};

function singleRecoverableJob(sweepId: string): InMemorySweepJobStore {
  const jobStore = new InMemorySweepJobStore(() => 1_000);
  jobStore.create({
    sweepId,
    mode: "execute",
    userAccount: verifiedRecoveryAccount,
    sourceChainIds: [59144],
    destinationChainId: 59144,
    destinationSymbol: "ETH",
  });
  jobStore.update(sweepId, {
    status: "awaiting_mfa",
    quoteIds: ["quote-1"],
    pollingIds: ["poll-1"],
    executionAttempts: [verifiedSwapAttempt("quote-1", "poll-1", 59144)],
    chainExecutionTotalCount: 1,
    chainExecutionCompletedCount: 0,
    chainExecutionFailedCount: 0,
    chainExecutionRemainingCount: 1,
  });
  return jobStore;
}

function verifiedSwapAttempt(quoteId: string, pollingId: string, chainId: number) {
  return {
    quoteId,
    pollingId,
    executionGroupChainId: chainId,
    executionGroupStepCount: 1,
    stepType: "swap" as const,
    postExecutionSourceBalanceCheck: {
      chainId,
      token: "0x2222222222222222222222222222222222222222" as const,
      beforeBalanceRaw: "1000",
      sellAmountRaw: "900",
    },
    phase: "submitted" as const,
    quoteExpiresAtUnixSeconds: 2_000,
  };
}

function fakeRecoveryWallet(): Pick<
  AgentWalletAdapter,
  "walletAddress" | "watchRequest" | "swapStatus"
> {
  return {
    walletAddress: async () => verifiedRecoveryAccount,
    watchRequest: async (pollingId) => completedRequest(pollingId),
    swapStatus: async () => "status: COMPLETED\n",
  };
}

function unsafeRecoveryJobStore(pollingId = "--help"): SweepJobStore {
  const unsafeJob: SweepJob = {
    sweepId: "sweep-1",
    mode: "execute",
    status: "awaiting_mfa",
    userAccount: verifiedRecoveryAccount,
    sourceChainIds: [59144],
    destinationChainId: 59144,
    destinationSymbol: "ETH",
    transactionHashes: [],
    quoteIds: ["quote-1"],
    pollingIds: [pollingId],
    errors: [],
    createdAtUnixSeconds: 1_000,
    updatedAtUnixSeconds: 1_000,
  };
  return {
    create: () => {
      throw new Error("create should not be called");
    },
    reserveExecution: () => {
      throw new Error("reserveExecution should not be called");
    },
    update: () => {
      throw new Error("update should not be called");
    },
    get: () => ({ ...unsafeJob, quoteIds: [...unsafeJob.quoteIds], pollingIds: [...unsafeJob.pollingIds] }),
    findByIdempotencyKey: () => undefined,
    findByPreviewIntentHash: () => undefined,
    findActive: () => undefined,
    list: () => [{ ...unsafeJob, quoteIds: [...unsafeJob.quoteIds], pollingIds: [...unsafeJob.pollingIds] }],
    summary: () => ({
      total: 1,
      byStatus: { queued: 0, running: 0, awaiting_mfa: 1, completed: 0, failed: 0, cancelled: 0 },
      latestUpdatedAtUnixSeconds: unsafeJob.updatedAtUnixSeconds,
    }),
  };
}
