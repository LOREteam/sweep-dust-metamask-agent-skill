import { describe, expect, it } from "vitest";

import type {
  AgentWalletExecuteBinding,
  AgentWalletExecuteOptions,
  AgentWalletExecutionGateway,
} from "../src/agentWallet/gateway.js";
import { CommandPreSpawnRejectedError } from "../src/agentWallet/commandRunner.js";
import { SweepDustError } from "../src/domain/errors.js";
import type {
  AgentWalletPendingRequest,
  DustBalance,
  HexAddress,
  NativeBalance,
  NormalizedQuote,
  SweepPlan,
  SweepPolicy,
} from "../src/domain/types.js";
import { SweepExecutor, type SweepExecutionCheckpoint } from "../src/executor/executor.js";
import { acquireSweepJobExecutionLease } from "../src/jobs/sweepJobExecutionLease.js";
import { InMemorySweepJobStore } from "../src/jobs/sweepJobStore.js";
import { buildSweepExecutionGroups } from "../src/planner/planner.js";
import { InMemoryStatusStore } from "../src/status/statusStore.js";

const userAccount = "0x1111111111111111111111111111111111111111" as HexAddress;
const tokenA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as HexAddress;
const tokenB = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress;

type PreSubmitBindingMutation = (
  plan: SweepPlan,
  step: SweepPlan["steps"][number],
) => void;

const preSubmitBindingMutations: ReadonlyArray<readonly [string, PreSubmitBindingMutation]> = [
  ["amount", (_plan, step) => {
    if (step.type !== "swap") {
      throw new Error("amount mutation requires a swap step");
    }
    step.balance.balanceRaw = 99n;
    step.quote.sellAmountRaw = 99n;
  }],
  ["source", (_plan, step) => {
    if (step.type !== "swap") {
      throw new Error("source mutation requires a swap step");
    }
    step.chainId = 10;
  }],
  ["destination", (_plan, step) => {
    step.quote.buySymbol = "WETH";
  }],
  ["provider", (_plan, step) => {
    step.quote.provider = "relay.link" as NormalizedQuote["provider"];
  }],
  ["route", (_plan, step) => {
    if (step.type !== "swap") {
      throw new Error("route mutation requires a swap step");
    }
    step.routeRole = "source_native_consolidation";
  }],
  ["slippage", (_plan, step) => {
    step.quote.slippagePercent = "0.75";
  }],
  ["fee", (_plan, step) => {
    step.quote.estimatedFeesUsd = "0.10";
  }],
  ["quote handle", (_plan, step) => {
    step.quote.agentWalletQuoteId = "quote-mutated";
  }],
];

class FakeAgentWallet implements AgentWalletExecutionGateway {
  readonly calls: Array<[string, string]> = [];
  readonly executeBindings: AgentWalletExecuteBinding[] = [];
  walletAddressCalls = 0;
  walletAddressResults: HexAddress[] = [];
  walletAddressHook?: () => void | Promise<void>;
  executeQuoteHook?: (options?: AgentWalletExecuteOptions) => void | Promise<void>;
  executeResults: Array<AgentWalletPendingRequest | Error> = [];
  watchResults: Array<AgentWalletPendingRequest | string> = [];
  swapStatusResults: string[] = [];

  async walletAddress(): Promise<HexAddress> {
    this.walletAddressCalls += 1;
    await this.walletAddressHook?.();
    return this.walletAddressResults.shift() ?? userAccount;
  }

  async executeQuote(
    quoteId: string,
    binding: AgentWalletExecuteBinding,
    options?: AgentWalletExecuteOptions,
  ): Promise<AgentWalletPendingRequest> {
    this.calls.push(["executeQuote", quoteId]);
    this.executeBindings.push(binding);
    await this.executeQuoteHook?.(options);
    const result = this.executeResults.shift();
    if (!result) {
      throw new Error("No executeQuote result configured");
    }
    if (result instanceof Error) {
      throw result;
    }
    return result;
  }

  async watchRequest(pollingId: string): Promise<AgentWalletPendingRequest> {
    this.calls.push(["watchRequest", pollingId]);
    const result = this.watchResults.shift();
    if (!result) {
      throw new Error("No watchRequest result configured");
    }
    return result as AgentWalletPendingRequest;
  }

  async swapStatus(quoteId: string): Promise<string> {
    this.calls.push(["swapStatus", quoteId]);
    return this.swapStatusResults.shift() ?? "status: COMPLETED\n";
  }
}

describe("SweepExecutor", () => {
  it("awaits the full async guard and rechecks the execution lease after it", async () => {
    let nowUnixSeconds = 1_000;
    const jobStore = new InMemorySweepJobStore(() => nowUnixSeconds);
    jobStore.create({
      sweepId: "sweep-async-lease-fence",
      mode: "execute",
      userAccount,
      sourceChainIds: [1],
    });
    const lease = acquireSweepJobExecutionLease({
      jobStore,
      sweepId: "sweep-async-lease-fence",
      purpose: "execution",
      currentUnixSeconds: () => nowUnixSeconds,
    });
    let releaseGuard!: () => void;
    const guardRelease = new Promise<void>((resolve) => {
      releaseGuard = resolve;
    });
    let markGuardStarted!: () => void;
    const guardStarted = new Promise<void>((resolve) => {
      markGuardStarted = resolve;
    });
    let postGuardSubmissionCount = 0;
    const wallet = lease.bindAgentWallet({
      async executeQuote(
        _quoteId: string,
        _binding: AgentWalletExecuteBinding,
        options?: AgentWalletExecuteOptions,
      ): Promise<AgentWalletPendingRequest> {
        await options?.assertCanExecute?.();
        postGuardSubmissionCount += 1;
        return pendingRequest();
      },
    });

    const submission = wallet.executeQuote("quote-lease", executeBinding(), {
      assertCanExecute: async () => {
        markGuardStarted();
        await guardRelease;
      },
    });
    await guardStarted;
    nowUnixSeconds += 31;
    releaseGuard();

    await expect(submission).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "execution_lease_lost" },
    });
    expect(postGuardSubmissionCount).toBe(0);
  });

  it("returns partially_completed and stores awaiting_mfa event when MFA is not awaited", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "AWAITING_MFA", intent: "Approve swap" }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    expect(result).toMatchObject({
      status: "partially_completed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      skipped: [],
      errors: [],
      assetOutcomes: [
        expect.objectContaining({
          status: "submitted",
          chainId: 1,
          symbol: "USDC",
          stepType: "swap",
          targetChainId: 1,
          targetSymbol: "ETH",
          estimatedUsdValue: "2.10",
          estimatedFeesUsd: "0.09",
        }),
      ],
    });
    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
    expect(statusStore.events("sweep-1")).toEqual([
      expect.objectContaining({ id: "sweep-1-1", type: "executing" }),
      expect.objectContaining({
        id: "sweep-1-2",
        type: "awaiting_mfa",
        userVisibleMessage: expect.stringContaining("Approve swap"),
        metadata: expect.objectContaining({ pollingId: "poll-1", intent: "Approve swap" }),
      }),
    ]);
  });

  it("keeps skipped plan assets in the per-asset execution report without submitting them", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "COMPLETED", intent: "Swap completed" }),
    ];
    fake.swapStatusResults = [
      "status: COMPLETED\ntransactionHash: 0x" + "a".repeat(64) + "\n",
    ];
    const plan = sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance({ chainId: 1, token: tokenA, symbol: "USDC", usdValue: "2.10" }),
        quote: normalizedQuote({ agentWalletQuoteId: "quote-1", chainId: 1, sellToken: tokenA, sellSymbol: "USDC" }),
      }],
      skipped: [{
        chainId: 10,
        token: tokenB,
        symbol: "DAI",
        reason: "Quote unavailable: MetaMask Agent Wallet route unsupported",
        code: "no_quote",
        diagnosticCode: "no_quote_route_unsupported",
        admission: "TECHNICALLY_UNAVAILABLE",
      }],
    });
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const result = await executor.execute("sweep-skipped-report", plan, 1_500, true, executeBindingForPlan(plan));

    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["swapStatus", "quote-1"],
    ]);
    expect(result.assetOutcomes).toEqual([
      expect.objectContaining({
        status: "skipped",
        chainId: 10,
        symbol: "DAI",
        reasonCode: "no_quote_route_unsupported",
        reason: "Quote unavailable: MetaMask Agent Wallet route unsupported",
      }),
      expect.objectContaining({
        status: "completed",
        chainId: 1,
        symbol: "USDC",
        stepType: "swap",
        targetChainId: 1,
        targetSymbol: "ETH",
      }),
    ]);
  });

  it.each(["PENDING", "BROADCASTED", "APPROVED"] as const)(
    "does not count watched non-terminal %s requests as completed",
    async (status) => {
      const fake = new FakeAgentWallet();
      fake.executeResults = [
        pendingRequest({ pollingId: "poll-1", status, intent: "Submit swap" }),
      ];
      fake.watchResults = [
        pendingRequest({ pollingId: "poll-1", status, intent: "Still processing" }),
      ];
      const statusStore = new InMemoryStatusStore();
      const executor = new SweepExecutor(fake, statusStore);

      const result = await executor.execute("sweep-non-terminal", sweepPlan(), 1_500, true, executeBinding());

      expect(result).toMatchObject({
        status: "partially_completed",
        agentWalletQuoteIds: ["quote-1"],
        pollingIds: ["poll-1"],
        transactionHashes: [],
        errors: [],
        executionGroupTotalCount: 1,
        executionGroupCompletedCount: 0,
        executionGroupFailedCount: 0,
        executionGroupRemainingCount: 1,
        assetOutcomes: [
          expect.objectContaining({
            status: "submitted",
            chainId: 1,
            symbol: "USDC",
            stepType: "swap",
            targetChainId: 1,
            targetSymbol: "ETH",
          }),
        ],
      });
      expect(fake.calls).toEqual([
        ["executeQuote", "quote-1"],
        ["watchRequest", "poll-1"],
      ]);
      expect(statusStore.events("sweep-non-terminal").map((event) => event.type)).toEqual([
        "executing",
        "executing",
      ]);
    },
  );

  it("records a watched transition to AWAITING_MFA separately from ordinary pending states", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "PENDING", intent: "Submitted swap" }),
    ];
    fake.watchResults = [
      pendingRequest({ pollingId: "poll-1", status: "AWAITING_MFA", intent: "Approve swap" }),
    ];
    const requestStatuses: Array<SweepExecutionCheckpoint["requestStatus"]> = [];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(
      fake,
      statusStore,
      undefined,
      {},
      (checkpoint) => {
        if (checkpoint.phase === "submitted") {
          requestStatuses.push(checkpoint.requestStatus);
        }
      },
    );

    const result = await executor.execute("sweep-mfa-transition", sweepPlan(), 1_500, true, executeBinding());

    expect(result.status).toBe("partially_completed");
    expect(requestStatuses).toEqual(["PENDING", "AWAITING_MFA"]);
    expect(statusStore.events("sweep-mfa-transition").at(-1)).toMatchObject({
      type: "awaiting_mfa",
      metadata: expect.objectContaining({ status: "AWAITING_MFA" }),
    });
  });

  it("persists execution checkpoints before submit and immediately after receiving a polling id", async () => {
    const sequence: string[] = [];
    const checkpoints: SweepExecutionCheckpoint[] = [];
    const gateway: AgentWalletExecutionGateway = {
      walletAddress: async () => userAccount,
      executeQuote: async () => {
        sequence.push("execute");
        return pendingRequest({ pollingId: "poll-1", status: "AWAITING_MFA" });
      },
      watchRequest: async () => {
        throw new Error("watch should not run");
      },
      swapStatus: async () => {
        throw new Error("status should not run");
      },
    };
    const executor = new SweepExecutor(
      gateway,
      new InMemoryStatusStore(),
      undefined,
      {},
      (checkpoint) => {
        checkpoints.push(checkpoint);
        sequence.push(`${checkpoint.phase}:${checkpoint.quoteId}:${checkpoint.pollingId ?? "none"}`);
      },
    );

    await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    expect(sequence).toEqual([
      "before_submit:quote-1:none",
      "execute",
      "submitted:quote-1:poll-1",
    ]);
    expect(checkpoints).toEqual([
      expect.objectContaining({
        phase: "before_submit",
        stepType: "swap",
        quoteExpiresAtUnixSeconds: 2_000,
        executionGroupChainId: 1,
        executionGroupStepCount: 1,
        postExecutionSourceBalanceCheck: {
          chainId: 1,
          token: tokenA,
          beforeBalanceRaw: "100",
          sellAmountRaw: "100",
        },
      }),
      expect.objectContaining({
        phase: "submitted",
        stepType: "swap",
        quoteExpiresAtUnixSeconds: 2_000,
        executionGroupChainId: 1,
        executionGroupStepCount: 1,
        postExecutionSourceBalanceCheck: {
          chainId: 1,
          token: tokenA,
          beforeBalanceRaw: "100",
          sellAmountRaw: "100",
        },
      }),
    ]);
  });

  it("persists a fresh destination native baseline before a cross-chain submit", async () => {
    const checkpoints: SweepExecutionCheckpoint[] = [];
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-gas", status: "AWAITING_MFA", intent: "Bridge gas" }),
    ];
    const plan = gasTopUpDependentBridgePlan();
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      {
        scanNativeBalances: async () => [nativeBalance({
          chainId: 42161,
          amountRaw: "100",
          usdValue: "1",
        })],
      },
      {},
      (checkpoint) => { checkpoints.push(checkpoint); },
      { requireDestinationNativeBalanceBaseline: true },
    );

    const result = await executor.execute(
      "sweep-destination-baseline",
      plan,
      1_500,
      false,
      executeBindingForPlan(plan),
    );

    expect(result.status).toBe("partially_completed");
    expect(checkpoints).toEqual([
      expect.objectContaining({
        phase: "before_submit",
        postExecutionDestinationBalanceCheck: {
          chainId: 42161,
          beforeBalanceRaw: "100",
          minimumIncreaseRaw: "250000000000000",
        },
      }),
      expect.objectContaining({
        phase: "submitted",
        postExecutionDestinationBalanceCheck: {
          chainId: 42161,
          beforeBalanceRaw: "100",
          minimumIncreaseRaw: "250000000000000",
        },
      }),
    ]);
    expect(fake.calls).toEqual([
      ["executeQuote", "quote-gas"],
    ]);
  });

  it("does not submit when a required destination native baseline is unavailable", async () => {
    const fake = new FakeAgentWallet();
    const plan = gasTopUpDependentBridgePlan();
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      { scanNativeBalances: async () => [nativeBalance({ chainId: 42161 })] },
      {},
      undefined,
      { requireDestinationNativeBalanceBaseline: true },
    );

    const result = await executor.execute(
      "sweep-destination-baseline-unavailable",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(result).toMatchObject({
      status: "failed",
      errors: ["destination_balance_baseline_unavailable"],
      assetOutcomes: [expect.objectContaining({
        status: "failed",
        reasonCode: "destination_balance_baseline_unavailable",
      })],
    });
    expect(fake.calls).toEqual([]);
  });

  it("continues with the next source network after a terminal failure and preserves completed hashes", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "FAILED", intent: "Swap failed" }),
      pendingRequest({ pollingId: "poll-2", status: "COMPLETED", intent: "Swap completed" }),
    ];
    fake.swapStatusResults = [
      "status: COMPLETED\ntransactionHash: 0x" + "2".repeat(64) + "\n",
    ];
    const policy = sweepPolicy({
      sourceChainIds: [1, 10],
      destinationChainId: 10,
      tokenPermissions: [
        {
          chainId: 1,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
        },
        {
          chainId: 10,
          token: tokenB,
          symbol: "DAI",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
        },
      ],
      expiry: {
        validAfterUnixSeconds: 1_000,
        validUntilUnixSeconds: 2_000,
        maxExecutions: 2,
      },
    });
    const plan = sweepPlan({
      policy,
      steps: [
        {
          type: "bridge",
          sourceChainId: 1,
          destinationChainId: 10,
          balance: dustBalance(),
          quote: normalizedQuote({ agentWalletQuoteId: "quote-1" }),
        },
        {
          type: "swap",
          chainId: 10,
          balance: dustBalance({ chainId: 10, token: tokenB, symbol: "DAI" }),
          quote: normalizedQuote({
            agentWalletQuoteId: "quote-2",
            chainId: 10,
            sellToken: tokenB,
            sellSymbol: "DAI",
          }),
        },
      ],
    });
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const result = await executor.execute("sweep-groups", plan, 1_500, true, executeBindingForPlan(plan));

    expect(result).toMatchObject({
      status: "partially_completed",
      transactionHashes: [("0x" + "2".repeat(64)) as `0x${string}`],
      errors: ["agent_wallet_execution_failed"],
      executionStateUncertain: false,
      executionGroupTotalCount: 2,
      executionGroupCompletedCount: 1,
      executionGroupFailedCount: 1,
      executionGroupRemainingCount: 0,
      assetOutcomes: [
        expect.objectContaining({
          status: "failed",
          chainId: 1,
          symbol: "USDC",
          stepType: "bridge",
          targetChainId: 10,
          targetSymbol: "ETH",
          reasonCode: "agent_wallet_execution_failed",
        }),
        expect.objectContaining({
          status: "completed",
          chainId: 10,
          symbol: "DAI",
          stepType: "swap",
          targetChainId: 10,
          targetSymbol: "ETH",
        }),
      ],
    });
    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["executeQuote", "quote-2"],
      ["swapStatus", "quote-2"],
    ]);
  });

  it("stops before the next submission when the active Agent Wallet changes", async () => {
    const changedWallet = "0x2222222222222222222222222222222222222222" as HexAddress;
    const fake = new FakeAgentWallet();
    fake.walletAddressResults = [userAccount, userAccount, userAccount, changedWallet];
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "COMPLETED", intent: "Swap completed" }),
    ];
    fake.swapStatusResults = [
      "status: COMPLETED\ntransactionHash: 0x" + "3".repeat(64) + "\n",
    ];
    const policy = sweepPolicy({
      sourceChainIds: [1],
      destinationChainId: 1,
      tokenPermissions: [
        {
          chainId: 1,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
        },
        {
          chainId: 1,
          token: tokenB,
          symbol: "DAI",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
        },
      ],
      expiry: {
        validAfterUnixSeconds: 1_000,
        validUntilUnixSeconds: 2_000,
        maxExecutions: 2,
      },
    });
    const plan = sweepPlan({
      policy,
      steps: [
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance(),
          quote: normalizedQuote({ agentWalletQuoteId: "quote-1" }),
        },
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance({ token: tokenB, symbol: "DAI" }),
          quote: normalizedQuote({
            agentWalletQuoteId: "quote-2",
            sellToken: tokenB,
            sellSymbol: "DAI",
          }),
        },
      ],
    });
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const result = await executor.execute(
      "sweep-wallet-switch",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(result.status).toBe("partially_completed");
    expect(fake.walletAddressCalls).toBe(4);
    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["swapStatus", "quote-1"],
    ]);
    expect(fake.executeBindings).toHaveLength(1);
  });

  it("marks submission unknown when the active wallet changes after execute returns", async () => {
    const changedWallet = "0x2222222222222222222222222222222222222222" as HexAddress;
    const fake = new FakeAgentWallet();
    fake.walletAddressResults = [userAccount, userAccount, changedWallet];
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "COMPLETED", intent: "Swap completed" }),
    ];
    const checkpointPhases: string[] = [];
    const policy = sweepPolicy({
      sourceChainIds: [1],
      destinationChainId: 1,
      tokenPermissions: [
        {
          chainId: 1,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
        },
        {
          chainId: 1,
          token: tokenB,
          symbol: "DAI",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
        },
      ],
      expiry: {
        validAfterUnixSeconds: 1_000,
        validUntilUnixSeconds: 2_000,
        maxExecutions: 2,
      },
    });
    const plan = sweepPlan({
      policy,
      steps: [
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance(),
          quote: normalizedQuote({ agentWalletQuoteId: "quote-1" }),
        },
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance({ token: tokenB, symbol: "DAI" }),
          quote: normalizedQuote({
            agentWalletQuoteId: "quote-2",
            sellToken: tokenB,
            sellSymbol: "DAI",
          }),
        },
      ],
    });
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      {},
      (checkpoint) => {
        checkpointPhases.push(checkpoint.phase);
      },
    );

    const result = await executor.execute(
      "sweep-post-execute-wallet-switch",
      plan,
      1_500,
      false,
      executeBindingForPlan(plan),
    );

    expect(checkpointPhases).toEqual(["before_submit", "submitted"]);
    expect(fake.walletAddressCalls).toBe(3);
    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
    expect(result).toMatchObject({
      status: "failed",
      executionStateUncertain: true,
      agentWalletQuoteIds: ["quote-1"],
      completedAgentWalletQuoteIds: [],
      errors: ["submission_state_unknown"],
    });
    expect(result.assetOutcomes).toEqual([
      expect.objectContaining({
        status: "failed",
        symbol: "USDC",
        reasonCode: "submission_state_unknown",
      }),
    ]);
  });

  it("stops later source networks when submission state is uncertain", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [new Error("submit transport failed")];
    const policy = sweepPolicy({
      sourceChainIds: [1, 10],
      destinationChainId: 10,
      tokenPermissions: [
        {
          chainId: 1,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
        },
        {
          chainId: 10,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
        },
      ],
      expiry: {
        validAfterUnixSeconds: 1_000,
        validUntilUnixSeconds: 2_000,
        maxExecutions: 2,
      },
    });
    const plan = sweepPlan({
      policy,
      steps: [
        {
          type: "bridge",
          sourceChainId: 1,
          destinationChainId: 10,
          balance: dustBalance(),
          quote: normalizedQuote({ agentWalletQuoteId: "quote-1" }),
        },
        {
          type: "swap",
          chainId: 10,
          balance: dustBalance({ chainId: 10 }),
          quote: normalizedQuote({ agentWalletQuoteId: "quote-2", chainId: 10 }),
        },
      ],
    });
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const result = await executor.execute("sweep-uncertain", plan, 1_500, true, executeBindingForPlan(plan));

    expect(result).toMatchObject({
      status: "failed",
      executionStateUncertain: true,
      executionGroupTotalCount: 2,
      executionGroupCompletedCount: 0,
      executionGroupFailedCount: 0,
      executionGroupRemainingCount: 2,
    });
    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
  });

  it("does not call Agent Wallet when the pre-submit checkpoint cannot be persisted", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [pendingRequest()];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      {},
      () => {
        throw new Error("checkpoint storage unavailable");
      },
    );

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    expect(result).toMatchObject({ status: "failed" });
    expect(fake.calls).toEqual([]);
  });

  it("rechecks the active wallet after the pre-submit checkpoint", async () => {
    const changedWallet = "0x2222222222222222222222222222222222222222" as HexAddress;
    const fake = new FakeAgentWallet();
    fake.walletAddressResults = [userAccount];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      {},
      (checkpoint) => {
        if (checkpoint.phase === "before_submit") {
          fake.walletAddressResults = [changedWallet];
        }
      },
    );

    const result = await executor.execute(
      "sweep-wallet-checkpoint-switch",
      sweepPlan(),
      1_500,
      false,
      executeBinding(),
    );

    expect(result).toMatchObject({ status: "failed", executionStateUncertain: false });
    expect(fake.walletAddressCalls).toBe(1);
    expect(fake.calls).toEqual([]);
  });

  it("rechecks the active wallet after the async pre-submit hook", async () => {
    const changedWallet = "0x2222222222222222222222222222222222222222" as HexAddress;
    const fake = new FakeAgentWallet();
    fake.walletAddressResults = [userAccount];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      {},
      undefined,
      {},
      async () => {
        fake.walletAddressResults = [changedWallet];
      },
    );

    const result = await executor.execute(
      "sweep-wallet-pre-submit-hook-switch",
      sweepPlan(),
      1_500,
      false,
      executeBinding(),
    );

    expect(result).toMatchObject({ status: "failed", executionStateUncertain: false });
    expect(fake.walletAddressCalls).toBe(2);
    expect(fake.calls).toEqual([]);
  });

  it("keeps execution uncertain when the submitted checkpoint cannot be persisted", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [pendingRequest({ pollingId: "poll-1", status: "PENDING" })];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      {},
      (checkpoint) => {
        if (checkpoint.phase === "submitted") {
          throw new Error("submitted checkpoint unavailable");
        }
      },
    );

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    expect(result).toMatchObject({
      status: "failed",
      executionStateUncertain: true,
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });
    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
  });

  it("keeps execution recoverable when terminal transaction evidence cannot be read", async () => {
    const gateway: AgentWalletExecutionGateway = {
      walletAddress: async () => userAccount,
      executeQuote: async () => pendingRequest({ pollingId: "poll-1", status: "COMPLETED" }),
      watchRequest: async () => {
        throw new Error("watch should not run");
      },
      swapStatus: async () => {
        throw new Error("status unavailable");
      },
    };
    const executor = new SweepExecutor(gateway, new InMemoryStatusStore());

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    expect(result).toMatchObject({
      status: "failed",
      executionStateUncertain: true,
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });
  });

  it.each(["PENDING", "BROADCASTED", "APPROVED"] as const)(
    "does not complete when the follow-up swap status is still non-terminal %s",
    async (status) => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "COMPLETED", intent: "Swap completed" }),
    ];
    fake.swapStatusResults = [`status: ${status}\n`];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    expect(result).toMatchObject({
      status: "failed",
      executionStateUncertain: true,
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      transactionHashes: [],
      errors: ["agent_wallet_execution_failed"],
    });
    expect(statusStore.events("sweep-1")).not.toContainEqual(
      expect.objectContaining({ type: "completed" }),
    );
    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["swapStatus", "quote-1"],
    ]);
    },
  );

  it("keeps a submitted pending request uncertain when its audit event cannot be persisted", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [pendingRequest({ pollingId: "poll-1", status: "PENDING" })];
    const backingStore = new InMemoryStatusStore();
    let eventCount = 0;
    const statusStore = {
      addEvent: (...args: Parameters<InMemoryStatusStore["addEvent"]>) => {
        eventCount += 1;
        if (eventCount === 2) {
          throw new Error("audit unavailable");
        }
        return backingStore.addEvent(...args);
      },
      events: (sweepId: string) => backingStore.events(sweepId),
    };
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    expect(result).toMatchObject({
      status: "failed",
      executionStateUncertain: true,
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });
    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
  });

  it("passes reviewed execute binding context to Agent Wallet execution", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "AWAITING_MFA", intent: "Approve swap" }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);
    const binding = executeBinding();

    await executor.execute("sweep-1", sweepPlan(), 1_500, false, binding);

    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
    expect(fake.executeBindings).toEqual([binding]);
  });

  it.each([
    ["destination", { destinationChainId: 8453 }],
    ["source scope", { sourceChainIds: [1, 10] }],
    ["selected preview value", { maxTotalSweepUsd: "24" }],
    ["fee cap", { maxGasAndFeesUsd: "1" }],
    ["token permission", { tokenPermissions: [] }],
    ["maximum slippage", { maxSlippagePercent: "0.4" }],
    ["quote strategy", { quoteStrategy: ["cost", "speed"] }],
  ] as const)("rejects a mismatched execute binding for %s before submit", async (_label, overrides) => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [pendingRequest()];
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const result = await executor.execute(
      "sweep-1",
      sweepPlan(),
      1_500,
      false,
      executeBinding(overrides as Partial<AgentWalletExecuteBinding>),
    );

    expect(result.status).toBe("failed");
    expect(fake.calls).toEqual([]);
  });

  it.each([
    ["unapproved source chain", () => sweepPlan({
      steps: [{
        type: "swap",
        chainId: 10,
        balance: dustBalance({ chainId: 10 }),
        quote: normalizedQuote({ chainId: 10 }),
      }],
    })],
    ["wrong bridge destination", () => sweepPlan({
      policy: sweepPolicy({ sourceChainIds: [1, 10], destinationChainId: 10 }),
      steps: [{
        type: "bridge",
        sourceChainId: 1,
        destinationChainId: 8453,
        balance: dustBalance(),
        quote: normalizedQuote(),
      }],
    })],
    ["token amount above reviewed permission", () => sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance({ balanceRaw: 101n, humanAmount: "0.000101" }),
        quote: normalizedQuote({ sellAmountRaw: 101n, sellAmountHuman: "0.000101" }),
      }],
    })],
    ["per-operation fee cap", () => sweepPlan({
      policy: sweepPolicy({ maxGasAndFeesUsd: "0.01" }),
    })],
    ["expired quote", () => sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ expiresAtUnixSeconds: 1_500 }),
      }],
    })],
    ["raw calldata injection", () => sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ data: "0xabcdef" }),
      }],
    })],
    ["duplicate quote handle", () => sweepPlan({
      steps: [
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance(),
          quote: normalizedQuote(),
        },
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance(),
          quote: normalizedQuote(),
        },
      ],
    })],
  ])("fails closed before executeQuote for %s", async (_scenario, createPlan) => {
    const fake = new FakeAgentWallet();
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-negative", createPlan(), 1_500, true, executeBinding());

    expect(result.status).toBe("failed");
    expect(fake.calls).toEqual([]);
    expect(statusStore.events("sweep-negative")).toContainEqual(
      expect.objectContaining({ type: "failed" }),
    );
  });

  it("redacts unsafe Agent Wallet intent text before storing awaiting MFA events", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({
        pollingId: "poll-1",
        status: "AWAITING_MFA",
        intent: "Approve swap with private key hunter2 and quoteId quote-secret",
      }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    expect(result).toMatchObject({
      status: "partially_completed",
      pollingIds: ["poll-1"],
      errors: [],
    });
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("hunter2");
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("quote-secret");
    expect(statusStore.events("sweep-1")[1]).toMatchObject({
      type: "awaiting_mfa",
      userVisibleMessage: "Awaiting MFA approval: [redacted]",
      metadata: expect.objectContaining({ intent: "[redacted]" }),
    });
  });

  it("redacts Agent Wallet intent text that embeds quote identifiers", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({
        pollingId: "poll-1",
        status: "AWAITING_MFA",
        intent: "Execute swap quote quote-1",
      }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    const awaitingMfa = statusStore.events("sweep-1")[1]!;
    expect(awaitingMfa.userVisibleMessage).not.toContain("quote-1");
    expect(awaitingMfa.metadata.intent).not.toBe("Execute swap quote quote-1");
    expect(awaitingMfa).toMatchObject({
      type: "awaiting_mfa",
      userVisibleMessage: "Awaiting MFA approval: [redacted]",
      metadata: expect.objectContaining({ intent: "[redacted]" }),
    });
  });

  it("fails closed without watching or storing unsafe polling ids returned by executeQuote", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "--help", status: "AWAITING_MFA", intent: "Approve swap" }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: [],
      errors: ["agent_wallet_execution_failed"],
    });
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("--help");
  });

  it("waits for MFA, checks terminal confirmation, and returns completed", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "AWAITING_MFA", intent: "Approve swap" }),
    ];
    fake.watchResults = [
      pendingRequest({ pollingId: "poll-1", status: "CONFIRMED", intent: "Confirmed" }),
    ];
    fake.swapStatusResults = [
      `ok: true
data:
  quoteId: quote-1
  status: COMPLETE
  transactions[3]:
    - kind: approval
      status: confirmed
      txHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    - kind: trade
      status: confirmed
      txHash: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
    - kind: receive
      status: confirmed
      txHash: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
`,
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(
      fake,
      statusStore,
    );

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["watchRequest", "poll-1"],
      ["swapStatus", "quote-1"],
    ]);
    expect(result).toMatchObject({
      status: "completed",
      transactionHashes: [
        "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      ],
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      skipped: [],
      errors: [],
    });
    expect(statusStore.events("sweep-1").at(-1)).toMatchObject({
      type: "completed",
      metadata: {
        transactionHashes: [
          "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        ],
      },
    });
  });

  it("preserves terminal success and reports a failed final audit write", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "COMPLETED", intent: "Swap completed" }),
    ];
    fake.swapStatusResults = [
      "status: COMPLETED\ntransactionHash: 0x" + "a".repeat(64) + "\n",
    ];
    const backingStore = new InMemoryStatusStore();
    const statusStore = {
      addEvent: (...args: Parameters<InMemoryStatusStore["addEvent"]>) => {
        if (args[1] === "completed") {
          throw new Error("audit unavailable");
        }
        return backingStore.addEvent(...args);
      },
      events: (sweepId: string) => backingStore.events(sweepId),
    };
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(result).toMatchObject({
      status: "completed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      transactionHashes: [("0x" + "a".repeat(64)) as `0x${string}`],
      errors: ["audit_persistence_failed"],
      executionStateUncertain: false,
    });
    expect(backingStore.events("sweep-1")).not.toContainEqual(
      expect.objectContaining({ type: "completed" }),
    );
  });

  it("does not treat APPROVED as terminal success", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "APPROVED", intent: "Approved" }),
    ];
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    expect(result).toMatchObject({ status: "partially_completed", errors: [] });
    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
  });

  it("revalidates quote expiry immediately before submission", async () => {
    const fake = new FakeAgentWallet();
    const times = [0, 2_000];
    const executor = new SweepExecutor(fake, new InMemoryStatusStore(), undefined, {
      nowMs: () => times.shift() ?? 2_000,
    });

    const plan = sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ expiresAtUnixSeconds: 1_501 }),
      }],
    });
    const result = await executor.execute(
      "sweep-1",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(result).toMatchObject({ status: "failed", errors: ["agent_wallet_quote_expired"] });
    expect(fake.calls).toEqual([]);
  });

  it("blocks a quote that expires while the pre-submit checkpoint is persisted", async () => {
    const fake = new FakeAgentWallet();
    let elapsedMilliseconds = 0;
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      { nowMs: () => elapsedMilliseconds },
      (checkpoint) => {
        if (checkpoint.phase === "before_submit") {
          elapsedMilliseconds = 2_000;
        }
      },
    );
    const plan = sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ expiresAtUnixSeconds: 1_501 }),
      }],
    });

    const result = await executor.execute(
      "sweep-checkpoint-expiry",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(result).toMatchObject({ status: "failed", errors: ["agent_wallet_quote_expired"] });
    expect(fake.walletAddressCalls).toBe(0);
    expect(fake.calls).toEqual([]);
  });

  it("blocks a quote that expires while the active wallet is read", async () => {
    const fake = new FakeAgentWallet();
    let elapsedMilliseconds = 0;
    fake.walletAddressHook = () => {
      elapsedMilliseconds = 2_000;
    };
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      { nowMs: () => elapsedMilliseconds },
    );
    const plan = sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ expiresAtUnixSeconds: 1_501 }),
      }],
    });

    const result = await executor.execute(
      "sweep-wallet-read-expiry",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(result).toMatchObject({ status: "failed", errors: ["agent_wallet_quote_expired"] });
    expect(fake.walletAddressCalls).toBe(1);
    expect(fake.calls).toEqual([]);
  });

  it("blocks a quote that expires during the async pre-submit revalidation hook", async () => {
    const fake = new FakeAgentWallet();
    let elapsedMilliseconds = 0;
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      { nowMs: () => elapsedMilliseconds },
      undefined,
      {},
      async () => {
        await Promise.resolve();
        elapsedMilliseconds = 2_000;
      },
    );
    const plan = sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ expiresAtUnixSeconds: 1_501 }),
      }],
    });

    const result = await executor.execute(
      "sweep-pre-submit-hook-expiry",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(result).toMatchObject({
      status: "failed",
      errors: ["agent_wallet_quote_expired"],
      executionStateUncertain: false,
      assetOutcomes: [expect.objectContaining({
        status: "failed",
        reasonCode: "agent_wallet_quote_expired",
      })],
    });
    expect(result.assetOutcomes).toHaveLength(1);
    expect(fake.walletAddressCalls).toBe(2);
    expect(fake.calls).toEqual([]);
    expect(fake.executeBindings).toEqual([]);
  });

  it("blocks a policy that expires during the final active-wallet read", async () => {
    const fake = new FakeAgentWallet();
    let elapsedMilliseconds = 0;
    fake.walletAddressHook = () => {
      if (fake.walletAddressCalls === 2) {
        elapsedMilliseconds = 2_000;
      }
    };
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      { nowMs: () => elapsedMilliseconds },
    );
    const policy = sweepPolicy({
      expiry: {
        validAfterUnixSeconds: 1_000,
        validUntilUnixSeconds: 1_501,
        maxExecutions: 1,
      },
    });
    const plan = sweepPlan({
      policy,
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ expiresAtUnixSeconds: 3_000 }),
      }],
    });

    const result = await executor.execute(
      "sweep-final-wallet-read-policy-expiry",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(result).toMatchObject({
      status: "failed",
      errors: ["agent_wallet_policy_rejected"],
      executionStateUncertain: false,
      assetOutcomes: [expect.objectContaining({
        status: "failed",
        reasonCode: "agent_wallet_policy_rejected",
      })],
    });
    expect(result.assetOutcomes).toHaveLength(1);
    expect(fake.walletAddressCalls).toBe(2);
    expect(fake.calls).toEqual([]);
    expect(fake.executeBindings).toEqual([]);
  });

  it("revalidates policy expiry before every later submission", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "COMPLETED" }),
      pendingRequest({ pollingId: "poll-2", status: "COMPLETED" }),
    ];
    fake.swapStatusResults = ["status: COMPLETED\n"];
    const times = [0, 0, 0, 0, 0, 501_000];
    const executor = new SweepExecutor(fake, new InMemoryStatusStore(), undefined, {
      nowMs: () => times.shift() ?? 501_000,
    });
    const policy = sweepPolicy({
      tokenPermissions: [
        {
          chainId: 1,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
        },
        {
          chainId: 1,
          token: tokenB,
          symbol: "DAI",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
        },
      ],
      expiry: {
        validAfterUnixSeconds: 1_000,
        validUntilUnixSeconds: 2_000,
        maxExecutions: 2,
      },
    });
    const plan = sweepPlan({
      policy,
      steps: [
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance(),
          quote: normalizedQuote({ agentWalletQuoteId: "quote-1", expiresAtUnixSeconds: 3_000 }),
        },
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance({ token: tokenB, symbol: "DAI" }),
          quote: normalizedQuote({
            agentWalletQuoteId: "quote-2",
            sellToken: tokenB,
            sellSymbol: "DAI",
            expiresAtUnixSeconds: 3_000,
          }),
        },
      ],
    });

    const result = await executor.execute(
      "sweep-policy-expiry",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(result).toMatchObject({
      status: "partially_completed",
      errors: ["agent_wallet_policy_rejected"],
    });
    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["swapStatus", "quote-1"],
    ]);
  });

  it("does not move execution time before consent activation when the injected clock regresses", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [pendingRequest({ pollingId: "poll-1", status: "AWAITING_MFA" })];
    const times = [5_000, 4_000];
    const executor = new SweepExecutor(fake, new InMemoryStatusStore(), undefined, {
      nowMs: () => times.shift() ?? 4_000,
    });
    const policy = sweepPolicy({
      expiry: {
        validAfterUnixSeconds: 1_499,
        validUntilUnixSeconds: 2_000,
        maxExecutions: 1,
      },
    });
    const plan = sweepPlan({
      policy,
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ expiresAtUnixSeconds: 2_000 }),
      }],
    });

    const result = await executor.execute(
      "sweep-clock",
      plan,
      1_499,
      false,
      executeBindingForPlan(plan),
    );

    expect(result.status).toBe("partially_completed");
    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
  });

  it("rejects with POLICY_EXPIRED before execution", async () => {
    const fake = new FakeAgentWallet();
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
    );

    await expect(executor.execute("sweep-1", sweepPlan(), 2_001, true, executeBinding())).rejects.toMatchObject({
      code: "POLICY_EXPIRED",
    });
    expect(fake.calls).toEqual([]);
  });

  it("returns failed with failed audit event when executeQuote throws", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      new SweepDustError("execution exploded with secret --quote-id quote-secret", "EXECUTION_FAILED"),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: [],
      pollingIds: [],
      errors: ["agent_wallet_execution_failed"],
    });
    expect(statusStore.events("sweep-1")).toEqual([
      expect.objectContaining({ type: "executing" }),
      expect.objectContaining({
        type: "failed",
        userVisibleMessage: "MetaMask Agent Wallet execution failed",
        metadata: expect.objectContaining({ error: "agent_wallet_execution_failed" }),
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain("quote-secret");
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("quote-secret");
  });

  it("classifies execution failures caused by missing native gas without leaking diagnostics", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
        stderr: "insufficient funds for gas * price + value\nquoteId: quote-secret\nprivate key hunter2",
      }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: [],
      pollingIds: [],
      errors: ["insufficient_native_gas"],
    });
    expect(statusStore.events("sweep-1")).toContainEqual(
      expect.objectContaining({
        type: "failed",
        metadata: expect.objectContaining({ error: "insufficient_native_gas" }),
      }),
    );
    expect(JSON.stringify(result)).not.toContain("quote-secret");
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("hunter2");
  });

  it("classifies cannot-sell execution failures without leaking provider diagnostics", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
        code: "CANNOT_SELL",
        stderr: "Provider says cannot sell this token\nquoteId: quote-secret\ncalldata 0xdeadbeef",
      }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: [],
      pollingIds: [],
      errors: ["agent_wallet_cannot_sell"],
    });
    expect(statusStore.events("sweep-1")).toContainEqual(
      expect.objectContaining({
        type: "failed",
        metadata: expect.objectContaining({ error: "agent_wallet_cannot_sell" }),
      }),
    );
    expect(JSON.stringify(result)).not.toContain("quote-secret");
    expect(JSON.stringify(result)).not.toContain("0xdeadbeef");
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("quote-secret");
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("0xdeadbeef");
  });

  it.each([
    ["wrong bridge destination", sweepPlan({
      policy: sweepPolicy({ sourceChainIds: [1, 10], destinationChainId: 10 }),
      steps: [{
        type: "bridge",
        sourceChainId: 1,
        destinationChainId: 8453,
        balance: dustBalance(),
        quote: normalizedQuote(),
      }],
    })],
    ["raw calldata", sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ data: "0xdeadbeef" }),
      }],
    })],
    ["non-Agent-Wallet provider", sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ provider: "relay.link" as unknown as NormalizedQuote["provider"] }),
      }],
    })],
    ["expired quote", sweepPlan({
      steps: [{
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote({ expiresAtUnixSeconds: 1_500 }),
      }],
    })],
    ["per-token raw cap", sweepPlan({
      policy: sweepPolicy({ tokenPermissions: [{
        chainId: 1,
        token: tokenA,
        symbol: "USDC",
        decimals: 6,
        maxAmountRaw: 99n,
        maxUsdValue: "3",
      }] }),
    })],
    ["per-token USD cap", sweepPlan({
      policy: sweepPolicy({ tokenPermissions: [{
        chainId: 1,
        token: tokenA,
        symbol: "USDC",
        decimals: 6,
        maxAmountRaw: 100n,
        maxUsdValue: "2",
      }] }),
    })],
    ["fee cap", sweepPlan({ policy: sweepPolicy({ maxGasAndFeesUsd: "0.01" }) })],
  ])("never calls executeQuote for a tampered %s plan", async (_label, plan) => {
    const fake = new FakeAgentWallet();
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const result = await executor.execute("negative-plan", plan, 1_500, true, executeBindingForPlan(plan));

    expect(fake.calls).toEqual([]);
    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: [],
      pollingIds: [],
    });
  });
  it("fails closed before calling executeQuote when the plan carries raw calldata or approval spender", async () => {
    const fake = new FakeAgentWallet();
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute(
      "sweep-1",
      sweepPlan({
        steps: [
          {
            type: "swap",
            chainId: 1,
            balance: dustBalance(),
            quote: normalizedQuote({
              requiresApproval: true,
              spender: tokenB,
              target: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress,
              data: "0xabcdef",
            }),
          },
        ],
      }),
      1_500,
      true,
      executeBinding(),
    );

    expect(fake.calls).toEqual([]);
    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: [],
      pollingIds: [],
      errors: ["agent_wallet_execution_failed"],
    });
    expect(statusStore.events("sweep-1")).toContainEqual(
      expect.objectContaining({
        type: "failed",
        metadata: expect.objectContaining({ error: "agent_wallet_execution_failed" }),
      }),
    );
  });

  it("fails closed before calling executeQuote when a quote carries only an approval spender", async () => {
    const fake = new FakeAgentWallet();
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const plan = sweepPlan({
      steps: [
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance(),
          quote: normalizedQuote({
            requiresApproval: true,
            spender: tokenB,
          }),
        },
      ],
    });

    const result = await executor.execute("sweep-approval-spender", plan, 1_500, true, executeBindingForPlan(plan));

    expect(fake.calls).toEqual([]);
    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: [],
      pollingIds: [],
      errors: ["agent_wallet_execution_failed"],
    });
  });

  it("returns failed when executeQuote returns FAILED without throwing", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "FAILED", intent: "Swap failed" }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      errors: ["agent_wallet_execution_failed"],
    });
    expect(statusStore.events("sweep-1")).toContainEqual(
      expect.objectContaining({
        type: "failed",
        userVisibleMessage: "MetaMask Agent Wallet execution failed",
      }),
    );
  });

  it("returns failed when executeQuote returns REJECTED without throwing", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({
        pollingId: "poll-1",
        status: "REJECTED",
        intent: "Rejected with secret quote-secret",
      }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      errors: ["agent_wallet_execution_failed"],
    });
    expect(JSON.stringify(result)).not.toContain("quote-secret");
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("quote-secret");
  });

  it("returns partially_completed when executeQuote returns PENDING directly without waiting", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "PENDING", intent: "Still pending" }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
    expect(result).toMatchObject({
      status: "partially_completed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      errors: [],
    });
    expect(statusStore.events("sweep-1")).toContainEqual(
      expect.objectContaining({
        type: "executing",
        userVisibleMessage: "Agent Wallet request is still pending",
      }),
    );
  });

  it.each(["BROADCASTED", "APPROVED"] as const)(
    "does not count direct %s Agent Wallet requests as terminal success without waiting",
    async (status) => {
      const fake = new FakeAgentWallet();
      fake.executeResults = [
        pendingRequest({ pollingId: "poll-1", status, intent: `${status} swap` }),
      ];
      const statusStore = new InMemoryStatusStore();
      const executor = new SweepExecutor(fake, statusStore);

      const result = await executor.execute("sweep-1", sweepPlan(), 1_500, false, executeBinding());

      expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
      expect(result).toMatchObject({
        status: "partially_completed",
        agentWalletQuoteIds: ["quote-1"],
        pollingIds: ["poll-1"],
        transactionHashes: [],
        errors: [],
      });
      expect(statusStore.events("sweep-1")).toContainEqual(
        expect.objectContaining({
          type: "executing",
          userVisibleMessage: "Agent Wallet request is still pending",
          metadata: expect.objectContaining({ status }),
        }),
      );
    },
  );

  it("redacts unsafe watched intent text before storing still-pending events", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "PENDING", intent: "Broadcasted swap" }),
    ];
    fake.watchResults = [
      pendingRequest({
        pollingId: "poll-1",
        status: "PENDING",
        intent: "Still pending with bearer token-secret and quoteId quote-secret",
      }),
    ];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(result.status).toBe("partially_completed");
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("token-secret");
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("quote-secret");
    expect(statusStore.events("sweep-1").at(-1)).toMatchObject({
      type: "executing",
      metadata: expect.objectContaining({ intent: "[redacted]" }),
    });
  });

  it("waits for broadcasted Agent Wallet requests and treats confirmed as completed", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({
        pollingId: "poll-1",
        status: "BROADCASTED" as AgentWalletPendingRequest["status"],
        intent: "Broadcasted swap",
      }),
    ];
    fake.watchResults = [
      pendingRequest({
        pollingId: "poll-1",
        status: "CONFIRMED" as AgentWalletPendingRequest["status"],
        intent: "Confirmed swap",
      }),
    ];
    fake.swapStatusResults = [
      `status: COMPLETED
txHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
`,
    ];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
    );

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["watchRequest", "poll-1"],
      ["swapStatus", "quote-1"],
    ]);
    expect(result).toMatchObject({
      status: "completed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      errors: [],
    });
  });

  it("does not complete a source group when a later asset remains pending after an earlier terminal success", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "COMPLETED", intent: "First swap completed" }),
      pendingRequest({ pollingId: "poll-2", status: "BROADCASTED", intent: "Second swap broadcasted" }),
    ];
    fake.watchResults = [
      pendingRequest({ pollingId: "poll-2", status: "BROADCASTED", intent: "Still broadcasted" }),
    ];
    fake.swapStatusResults = [
      `status: COMPLETED
txHash: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
`,
    ];
    const plan = sweepPlan({
      steps: [
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance({ chainId: 1, token: tokenA, symbol: "USDC", usdValue: "2.10" }),
          quote: normalizedQuote({ agentWalletQuoteId: "quote-1", chainId: 1, sellToken: tokenA, sellSymbol: "USDC" }),
        },
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance({ chainId: 1, token: tokenB, symbol: "DAI", usdValue: "1.25" }),
          quote: normalizedQuote({
            agentWalletQuoteId: "quote-2",
            chainId: 1,
            sellToken: tokenB,
            sellSymbol: "DAI",
            estimatedFeesUsd: "0.04",
          }),
        },
      ],
      policy: sweepPolicy({
        sourceChainIds: [1],
        expiry: {
          validAfterUnixSeconds: 1_000,
          validUntilUnixSeconds: 2_000,
          maxExecutions: 2,
        },
        tokenPermissions: [
          { chainId: 1, token: tokenA, symbol: "USDC", decimals: 6, maxAmountRaw: 100n, maxUsdValue: "3" },
          { chainId: 1, token: tokenB, symbol: "DAI", decimals: 6, maxAmountRaw: 100n, maxUsdValue: "2" },
        ],
      }),
    });
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const result = await executor.execute("sweep-mixed-source-group", plan, 1_500, true, executeBindingForPlan(plan));

    expect(result.errors).toEqual([]);
    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["swapStatus", "quote-1"],
      ["executeQuote", "quote-2"],
      ["watchRequest", "poll-2"],
    ]);
    expect(result).toMatchObject({
      status: "partially_completed",
      transactionHashes: ["0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
      agentWalletQuoteIds: ["quote-1", "quote-2"],
      pollingIds: ["poll-1", "poll-2"],
      errors: [],
      executionGroupTotalCount: 1,
      executionGroupCompletedCount: 0,
      executionGroupFailedCount: 0,
      executionGroupRemainingCount: 1,
      assetOutcomes: [
        expect.objectContaining({ status: "completed", symbol: "USDC" }),
        expect.objectContaining({ status: "submitted", symbol: "DAI" }),
      ],
    });
  });

  it("returns failed when Agent Wallet request expires", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({
        pollingId: "poll-1",
        status: "EXPIRED" as AgentWalletPendingRequest["status"],
        intent: "Expired swap",
      }),
    ];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
    );

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      errors: ["agent_wallet_execution_failed"],
    });
  });

  it("returns failed when watched MFA request is rejected before any completed step", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "AWAITING_MFA", intent: "Approve swap" }),
    ];
    fake.watchResults = ["status: REJECTED\nintent: User rejected MFA\n"];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
    );

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["watchRequest", "poll-1"],
    ]);
    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      errors: ["agent_wallet_execution_failed"],
    });
  });

  it("rejects untyped watched request text and keeps execution state uncertain", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "PENDING", intent: "Submitted swap" }),
    ];
    fake.watchResults = ["status: PENDING\n"];
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(result).toMatchObject({
      status: "failed",
      executionStateUncertain: true,
      errors: ["agent_wallet_execution_failed"],
    });
  });

  it("returns failed when watched MFA request fails", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "AWAITING_MFA", intent: "Approve swap" }),
    ];
    fake.watchResults = ["status: FAILED\nintent: failure with secret quote-secret\n"];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(fake, statusStore);

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["watchRequest", "poll-1"],
    ]);
    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      errors: ["agent_wallet_execution_failed"],
    });
    expect(JSON.stringify(result)).not.toContain("quote-secret");
    expect(JSON.stringify(statusStore.events("sweep-1"))).not.toContain("quote-secret");
  });

  it("returns failed and never watches MFA when polling id is missing", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "", status: "AWAITING_MFA", intent: "Approve swap" }),
    ];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
    );

    const result = await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: [],
      errors: ["Missing polling id for MFA request"],
    });
  });

  it("returns partially_completed when second step execution fails", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "COMPLETED" }),
      new Error("second step failed\nwith   noisy    whitespace"),
    ];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
    );

    const plan = sweepPlan({
        policy: sweepPolicy({
          tokenPermissions: [
            {
              chainId: 1,
              token: tokenA,
              symbol: "USDC",
              decimals: 6,
              maxAmountRaw: 100n,
              maxUsdValue: "3",
            },
            {
              chainId: 1,
              token: tokenB,
              symbol: "DAI",
              decimals: 6,
              maxAmountRaw: 100n,
              maxUsdValue: "3",
            },
          ],
        }),
        steps: [
          {
            type: "swap",
            chainId: 1,
            balance: dustBalance(),
            quote: normalizedQuote({ agentWalletQuoteId: "quote-1" }),
          },
          {
            type: "swap",
            chainId: 1,
            balance: dustBalance({ token: tokenB, symbol: "DAI" }),
            quote: normalizedQuote({
              agentWalletQuoteId: "quote-2",
              sellToken: tokenB,
              sellSymbol: "DAI",
            }),
          },
      ],
    });
    const result = await executor.execute(
      "sweep-1",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["swapStatus", "quote-1"],
      ["executeQuote", "quote-2"],
    ]);
    expect(result).toMatchObject({
      status: "partially_completed",
      agentWalletQuoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      errors: ["agent_wallet_execution_failed"],
      assetOutcomes: [
        expect.objectContaining({
          status: "completed",
          chainId: 1,
          symbol: "USDC",
          stepType: "swap",
          targetChainId: 1,
          targetSymbol: "ETH",
          estimatedUsdValue: "2.10",
          estimatedFeesUsd: "0.09",
        }),
        expect.objectContaining({
          status: "failed",
          chainId: 1,
          symbol: "DAI",
          stepType: "swap",
          targetChainId: 1,
          targetSymbol: "ETH",
          estimatedUsdValue: "2.10",
          estimatedFeesUsd: "0.09",
          reasonCode: "agent_wallet_execution_failed",
        }),
      ],
    });
    expect(JSON.stringify(result)).not.toContain("second step failed");
    expect(JSON.stringify(result)).not.toContain("noisy");
  });

  it("runs the pre-submit revalidation hook for each step and blocks a drifted second submission", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-1", status: "COMPLETED" }),
    ];
    const checkedQuoteIds: string[] = [];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      {},
      undefined,
      {},
      ({ step, stepIndex }) => {
        checkedQuoteIds.push(step.quote.agentWalletQuoteId);
        if (stepIndex === 1) {
          throw new SweepDustError(
            "Current token balance no longer matches the reviewed Preview",
            "PREVIEW_INTENT_INVALID",
            { check: "fresh_token_balance", reasonCode: "balance_or_value_changed" },
          );
        }
      },
    );
    const plan = sweepPlan({
      policy: sweepPolicy({
        tokenPermissions: [
          {
            chainId: 1,
            token: tokenA,
            symbol: "USDC",
            decimals: 6,
            maxAmountRaw: 100n,
            maxUsdValue: "3",
          },
          {
            chainId: 1,
            token: tokenB,
            symbol: "DAI",
            decimals: 6,
            maxAmountRaw: 100n,
            maxUsdValue: "3",
          },
        ],
      }),
      steps: [
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance(),
          quote: normalizedQuote({ agentWalletQuoteId: "quote-1" }),
        },
        {
          type: "swap",
          chainId: 1,
          balance: dustBalance({ token: tokenB, symbol: "DAI" }),
          quote: normalizedQuote({
            agentWalletQuoteId: "quote-2",
            sellToken: tokenB,
            sellSymbol: "DAI",
          }),
        },
      ],
    });

    const result = await executor.execute(
      "sweep-1",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(checkedQuoteIds).toEqual(["quote-1", "quote-2"]);
    expect(fake.calls).toEqual([
      ["executeQuote", "quote-1"],
      ["swapStatus", "quote-1"],
    ]);
    expect(result).toMatchObject({
      status: "partially_completed",
      completedAgentWalletQuoteIds: ["quote-1"],
      errors: ["agent_wallet_execution_failed"],
      assetOutcomes: [
        expect.objectContaining({ status: "completed", symbol: "USDC" }),
        expect.objectContaining({ status: "failed", symbol: "DAI" }),
      ],
    });
  });

  it("isolates a step-local pre-submit balance drift to its execution group", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-2", status: "COMPLETED", intent: "Swap completed" }),
    ];
    fake.swapStatusResults = [
      "status: COMPLETED\ntransactionHash: 0x" + "4".repeat(64) + "\n",
    ];
    const checkedQuoteIds: string[] = [];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      {},
      undefined,
      {},
      ({ step }) => {
        checkedQuoteIds.push(step.quote.agentWalletQuoteId);
        if (step.quote.agentWalletQuoteId === "quote-1") {
          throw new SweepDustError(
            "Current token balance no longer matches the reviewed Preview",
            "PREVIEW_INTENT_INVALID",
            { check: "fresh_token_balance", reasonCode: "balance_or_value_changed" },
          );
        }
      },
    );
    const plan = twoExecutionGroupPlan();

    const result = await executor.execute(
      "sweep-local-group-drift",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(checkedQuoteIds).toEqual(["quote-1", "quote-2"]);
    expect(fake.calls).toEqual([
      ["executeQuote", "quote-2"],
      ["swapStatus", "quote-2"],
    ]);
    expect(result).toMatchObject({
      status: "partially_completed",
      agentWalletQuoteIds: ["quote-2"],
      completedAgentWalletQuoteIds: ["quote-2"],
      errors: ["agent_wallet_execution_failed"],
      executionGroupTotalCount: 2,
      executionGroupCompletedCount: 1,
      executionGroupFailedCount: 1,
      executionGroupRemainingCount: 0,
      assetOutcomes: [
        expect.objectContaining({ status: "failed", symbol: "USDC" }),
        expect.objectContaining({ status: "completed", symbol: "DAI" }),
      ],
    });
  });

  it("aborts every remaining group on a global pre-submit registry drift", async () => {
    const fake = new FakeAgentWallet();
    const checkedQuoteIds: string[] = [];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      {},
      undefined,
      {},
      ({ step }) => {
        checkedQuoteIds.push(step.quote.agentWalletQuoteId);
        throw new SweepDustError(
          "Token registry changed after the reviewed Preview",
          "PREVIEW_INTENT_INVALID",
          { check: "fresh_token_registry", reasonCode: "registry_changed" },
        );
      },
    );
    const plan = twoExecutionGroupPlan();

    const result = await executor.execute(
      "sweep-global-registry-drift",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(checkedQuoteIds).toEqual(["quote-1"]);
    expect(fake.calls).toEqual([]);
    expect(result).toMatchObject({
      status: "failed",
      agentWalletQuoteIds: [],
      completedAgentWalletQuoteIds: [],
      errors: ["agent_wallet_execution_failed"],
      executionGroupTotalCount: 2,
      executionGroupCompletedCount: 0,
      executionGroupFailedCount: 1,
      executionGroupRemainingCount: 1,
      assetOutcomes: [
        expect.objectContaining({ status: "failed", symbol: "USDC" }),
      ],
    });
  });

  it("rechecks the active wallet after the pre-submit hook and before executeQuote", async () => {
    const changedWallet = "0x2222222222222222222222222222222222222222" as HexAddress;
    const fake = new FakeAgentWallet();
    fake.walletAddressResults = [userAccount];
    let activeWallet = userAccount;
    fake.walletAddressHook = () => {
      fake.walletAddressResults = [activeWallet];
    };
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      {},
      undefined,
      {},
      async () => {
        await Promise.resolve();
        activeWallet = changedWallet;
      },
    );

    const result = await executor.execute(
      "sweep-pre-submit-wallet-switch",
      sweepPlan(),
      1_500,
      false,
      executeBinding(),
    );

    expect(result).toMatchObject({
      status: "failed",
      executionStateUncertain: false,
      errors: ["agent_wallet_execution_failed"],
      agentWalletQuoteIds: [],
    });
    expect(fake.walletAddressCalls).toBe(2);
    expect(fake.calls).toEqual([]);
    expect(fake.executeBindings).toEqual([]);
  });

  it.each(preSubmitBindingMutations)(
    "fails closed without submission or retry when the pre-submit hook mutates the %s binding",
    async (_label, mutate) => {
      const fake = new FakeAgentWallet();
      const plan = sweepPlan();
      let preSubmitCalls = 0;
      const executor = new SweepExecutor(
        fake,
        new InMemoryStatusStore(),
        undefined,
        {},
        undefined,
        {},
        async ({ plan: currentPlan, step }) => {
          preSubmitCalls += 1;
          await Promise.resolve();
          mutate(currentPlan, step);
        },
      );

      const result = await executor.execute(
        "sweep-pre-submit-binding-mutation",
        plan,
        1_500,
        false,
        executeBindingForPlan(plan),
      );

      expect(preSubmitCalls).toBe(1);
      expect(fake.walletAddressCalls).toBe(2);
      expect(fake.calls).toEqual([]);
      expect(fake.executeBindings).toEqual([]);
      expect(result).toMatchObject({
        status: "failed",
        executionStateUncertain: false,
        errors: [expect.stringMatching(/^agent_wallet_(?:execution_failed|policy_rejected)$/u)],
        agentWalletQuoteIds: [],
        completedAgentWalletQuoteIds: [],
        pollingIds: [],
      });
    },
  );

  it("keeps submission state certain when the queued command rejects before spawn", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      new CommandPreSpawnRejectedError(new SweepDustError(
        "Execution lease was lost while the command waited in the queue",
        "INVARIANT_FAILED",
        { check: "execution_lease" },
      )),
    ];
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());

    const result = await executor.execute(
      "sweep-queued-pre-spawn-rejection",
      sweepPlan(),
      1_500,
      false,
      executeBinding(),
    );

    expect(fake.calls).toEqual([["executeQuote", "quote-1"]]);
    expect(result).toMatchObject({
      status: "failed",
      executionStateUncertain: false,
      errors: ["agent_wallet_execution_failed"],
      agentWalletQuoteIds: [],
    });
  });

  it.each([
    ["quote expiry", "quote_expiry"],
    ["active account", "active_account"],
    ["token registry", "fresh_token_registry"],
    ["token balance", "fresh_token_balance"],
    ["token risk", "fresh_token_risk"],
    ["native reserve", "fresh_native_balance"],
    ["network fee", "fresh_native_network_fee"],
    ["profitability", "fresh_profitability"],
  ] as const)(
    "revalidates queued %s drift and proves no password read or spawn",
    async (_label, drift) => {
      const changedWallet = "0x2222222222222222222222222222222222222222" as HexAddress;
      const fake = new FakeAgentWallet();
      const plan = sweepPlan();
      if (drift === "quote_expiry") {
        plan.steps[0]!.quote.expiresAtUnixSeconds = 1_600;
      }
      fake.walletAddressResults = drift === "active_account"
        ? [userAccount, userAccount, changedWallet]
        : [userAccount, userAccount, userAccount];
      let currentNowMs = 0;
      let drifted = false;
      let preSubmitCalls = 0;
      let passwordReads = 0;
      let spawnCalls = 0;
      let markQueued!: () => void;
      const queued = new Promise<void>((resolve) => {
        markQueued = resolve;
      });
      let releaseQueue!: () => void;
      const queueRelease = new Promise<void>((resolve) => {
        releaseQueue = resolve;
      });
      fake.executeQuoteHook = async (options) => {
        markQueued();
        await queueRelease;
        try {
          await options?.assertCanExecute?.();
        } catch (error) {
          throw new CommandPreSpawnRejectedError(error);
        }
        passwordReads += 1;
        spawnCalls += 1;
      };
      const executor = new SweepExecutor(
        fake,
        new InMemoryStatusStore(),
        undefined,
        { nowMs: () => currentNowMs },
        undefined,
        {},
        () => {
          preSubmitCalls += 1;
          if (drifted && drift.startsWith("fresh_")) {
            throw new SweepDustError(
              `Fresh execution state rejected ${drift}`,
              "PREVIEW_INTENT_INVALID",
              { check: drift },
            );
          }
        },
      );

      const resultPromise = executor.execute(
        `sweep-queued-${drift}`,
        plan,
        1_500,
        false,
        executeBindingForPlan(plan),
      );
      await queued;
      drifted = true;
      if (drift === "quote_expiry") {
        currentNowMs = 101_000;
      }
      releaseQueue();
      const result = await resultPromise;

      expect(passwordReads).toBe(0);
      expect(spawnCalls).toBe(0);
      expect(preSubmitCalls).toBe(drift === "quote_expiry" ? 1 : 2);
      expect(result).toMatchObject({
        status: "failed",
        executionStateUncertain: false,
        agentWalletQuoteIds: [],
      });
      expect(result.errors).not.toContain("submission_state_unknown");
    },
  );

  it("pauses after a native gas top-up when the target chain reserve is not visible yet", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-gas", status: "COMPLETED", intent: "Bridge gas" }),
      pendingRequest({ pollingId: "poll-dust", status: "COMPLETED", intent: "Sweep dust" }),
    ];
    fake.swapStatusResults = ["status: COMPLETED\n"];
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(
      fake,
      statusStore,
      {
        scanNativeBalances: async () => [
          nativeBalance({ chainId: 42161, amount: "0.0001", usdValue: "0.20" }),
        ],
      },
    );

    const plan = sweepPlan({
        policy: sweepPolicy({ sourceChainIds: [42161, 59144], destinationChainId: 59144 }),
        steps: [
          gasTopUpStep({
            sourceChainId: 59144,
            destinationChainId: 42161,
            targetReserveUsd: "0.50",
            quote: normalizedQuote({
              agentWalletQuoteId: "quote-gas",
              chainId: 59144,
              sellToken: "native",
              sellSymbol: "ETH",
              buyToken: "native",
              buySymbol: "ETH",
              sellAmountHuman: "0.00025",
              sellAmountRaw: 250_000_000_000_000n,
              valueRaw: 250_000_000_000_000n,
            }),
          }),
          {
            type: "bridge",
            sourceChainId: 42161,
            destinationChainId: 59144,
            balance: dustBalance({ chainId: 42161 }),
            quote: normalizedQuote({
              agentWalletQuoteId: "quote-dust",
              chainId: 42161,
              sellSymbol: "USDC",
            }),
          },
      ],
    });
    const result = await executor.execute(
      "sweep-1",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(fake.calls).toEqual([
      ["executeQuote", "quote-gas"],
      ["swapStatus", "quote-gas"],
    ]);
    expect(result).toMatchObject({
      status: "partially_completed",
      agentWalletQuoteIds: ["quote-gas"],
      errors: ["native_gas_top_up_not_ready"],
    });
    expect(statusStore.events("sweep-1")).toContainEqual(
      expect.objectContaining({
        type: "executing",
        userVisibleMessage: "Native gas top-up is not ready on the target chain yet",
        metadata: expect.objectContaining({
          targetChainId: 42161,
          requiredUsdValue: "0.50",
          currentUsdValue: "0.20",
        }),
      }),
    );
  });

  it("pauses dependent execution when no native gas readiness scanner is available", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-gas", status: "COMPLETED", intent: "Bridge gas" }),
      pendingRequest({ pollingId: "poll-dust", status: "COMPLETED", intent: "Sweep dust" }),
    ];
    fake.swapStatusResults = ["status: COMPLETED\n"];
    const executor = new SweepExecutor(fake, new InMemoryStatusStore());
    const plan = sweepPlan({
      policy: sweepPolicy({ sourceChainIds: [42161, 59144], destinationChainId: 59144 }),
      steps: [
        gasTopUpStep({
          sourceChainId: 59144,
          destinationChainId: 42161,
          targetReserveUsd: "0.50",
          quote: normalizedQuote({
            agentWalletQuoteId: "quote-gas",
            chainId: 59144,
            sellToken: "native",
            sellSymbol: "ETH",
            buyToken: "native",
            buySymbol: "ETH",
            sellAmountHuman: "0.00025",
            sellAmountRaw: 250_000_000_000_000n,
            valueRaw: 250_000_000_000_000n,
          }),
        }),
        {
          type: "bridge",
          sourceChainId: 42161,
          destinationChainId: 59144,
          balance: dustBalance({ chainId: 42161 }),
          quote: normalizedQuote({
            agentWalletQuoteId: "quote-dust",
            chainId: 42161,
            sellSymbol: "USDC",
          }),
        },
      ],
    });

    const result = await executor.execute("sweep-no-readiness", plan, 1_500, true, executeBindingForPlan(plan));

    expect(fake.calls).toEqual([
      ["executeQuote", "quote-gas"],
      ["swapStatus", "quote-gas"],
    ]);
    expect(result).toMatchObject({
      status: "partially_completed",
      errors: ["native_gas_top_up_not_ready"],
    });
  });

  it("waits for native gas top-up readiness before submitting the dependent dust quote", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-gas", status: "COMPLETED", intent: "Bridge gas" }),
      pendingRequest({ pollingId: "poll-dust", status: "COMPLETED", intent: "Sweep dust" }),
    ];
    fake.swapStatusResults = ["status: COMPLETED\n", "status: COMPLETED\n"];
    const statusStore = new InMemoryStatusStore();
    const scannedUsdValues = ["0.20", "0.45", "0.55"];
    const scanCalls: number[] = [];
    const executor = new SweepExecutor(
      fake,
      statusStore,
      {
        scanNativeBalances: async (_account, chainIds) => {
          scanCalls.push(chainIds[0] ?? 0);
          return [
            nativeBalance({
              chainId: 42161,
              amount: "0.00025",
              usdValue: scannedUsdValues.shift() ?? "0.55",
            }),
          ];
        },
      },
      { nativeGasReadinessMaxAttempts: 3, nativeGasReadinessDelayMs: 0 },
    );

    const plan = sweepPlan({
        policy: sweepPolicy({ sourceChainIds: [42161, 59144], destinationChainId: 59144 }),
        steps: [
          gasTopUpStep({
            sourceChainId: 59144,
            destinationChainId: 42161,
            targetReserveUsd: "0.50",
            quote: normalizedQuote({
              agentWalletQuoteId: "quote-gas",
              chainId: 59144,
              sellToken: "native",
              sellSymbol: "ETH",
              buyToken: "native",
              buySymbol: "ETH",
              sellAmountHuman: "0.00025",
              sellAmountRaw: 250_000_000_000_000n,
              valueRaw: 250_000_000_000_000n,
            }),
          }),
          {
            type: "bridge",
            sourceChainId: 42161,
            destinationChainId: 59144,
            balance: dustBalance({ chainId: 42161 }),
            quote: normalizedQuote({
              agentWalletQuoteId: "quote-dust",
              chainId: 42161,
              sellSymbol: "USDC",
            }),
          },
      ],
    });
    const result = await executor.execute(
      "sweep-1",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(scanCalls).toEqual([42161, 42161, 42161]);
    expect(fake.calls).toEqual([
      ["executeQuote", "quote-gas"],
      ["swapStatus", "quote-gas"],
      ["executeQuote", "quote-dust"],
      ["swapStatus", "quote-dust"],
    ]);
    expect(result).toMatchObject({
      status: "completed",
      agentWalletQuoteIds: ["quote-gas", "quote-dust"],
      errors: [],
    });
    const waitEvents = statusStore.events("sweep-1").filter((event) =>
      event.userVisibleMessage === "Waiting for native gas top-up on the target chain"
    );
    expect(waitEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "executing",
          userVisibleMessage: "Waiting for native gas top-up on the target chain",
          metadata: expect.objectContaining({
            sourceChainId: 59144,
            targetChainId: 42161,
            attempt: 1,
            maxAttempts: 3,
            delayMs: 0,
            requiredUsdValue: "0.50",
            currentUsdValue: "0.20",
          }),
        }),
        expect.objectContaining({
          type: "executing",
          userVisibleMessage: "Waiting for native gas top-up on the target chain",
          metadata: expect.objectContaining({
            sourceChainId: 59144,
            targetChainId: 42161,
            attempt: 2,
            maxAttempts: 3,
            delayMs: 0,
            requiredUsdValue: "0.50",
            currentUsdValue: "0.45",
          }),
        }),
      ]),
    );
    expect(JSON.stringify(waitEvents)).not.toContain("quote-gas");
    expect(JSON.stringify(waitEvents)).not.toContain("poll-gas");
  });

  it("does not submit a consolidation bridge before the reviewed native amount is visible", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-local-a", status: "COMPLETED" }),
      pendingRequest({ pollingId: "poll-local-b", status: "COMPLETED" }),
      pendingRequest({ pollingId: "poll-bridge", status: "COMPLETED" }),
    ];
    fake.swapStatusResults = ["status: COMPLETED\n", "status: COMPLETED\n"];
    const executor = new SweepExecutor(fake, new InMemoryStatusStore(), {
      scanNativeBalances: async () => [nativeBalance({
        chainId: 42161,
        amount: "0.000000000000000299",
        amountRaw: "299",
      })],
    });
    const plan = sourceNativeConsolidationPlan();

    const result = await executor.execute(
      "sweep-consolidation-not-ready",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(fake.calls).toEqual([
      ["executeQuote", "consolidation-local-a"],
      ["swapStatus", "consolidation-local-a"],
      ["executeQuote", "consolidation-local-b"],
      ["swapStatus", "consolidation-local-b"],
    ]);
    expect(result).toMatchObject({
      status: "partially_completed",
      errors: ["native_consolidation_not_ready"],
      agentWalletQuoteIds: ["consolidation-local-a", "consolidation-local-b"],
    });
  });

  it("keeps batch-ready consolidation sequential and skips the bridge when a local swap fails", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-local-a", status: "COMPLETED" }),
      pendingRequest({ pollingId: "poll-local-b", status: "FAILED" }),
      pendingRequest({ pollingId: "poll-bridge", status: "COMPLETED" }),
    ];
    fake.swapStatusResults = ["status: COMPLETED\n"];
    const executor = new SweepExecutor(fake, new InMemoryStatusStore(), {
      scanNativeBalances: async () => {
        throw new Error("bridge readiness should not run after local swap failure");
      },
    });
    const plan = sourceNativeConsolidationPlan();
    expect(buildSweepExecutionGroups(plan)).toEqual([
      expect.objectContaining({
        sourceChainId: 42161,
        batchCandidateStepCount: 2,
        batchStatus: "ready_when_supported",
        currentExecutionMode: "sequential",
      }),
    ]);

    const result = await executor.execute(
      "sweep-consolidation-local-failure",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(fake.calls).toEqual([
      ["executeQuote", "consolidation-local-a"],
      ["swapStatus", "consolidation-local-a"],
      ["executeQuote", "consolidation-local-b"],
    ]);
    expect(result).toMatchObject({
      status: "partially_completed",
      errors: ["agent_wallet_execution_failed"],
      agentWalletQuoteIds: ["consolidation-local-a", "consolidation-local-b"],
      completedAgentWalletQuoteIds: ["consolidation-local-a"],
      executionGroupTotalCount: 1,
      executionGroupCompletedCount: 0,
      executionGroupFailedCount: 1,
      executionGroupRemainingCount: 0,
    });
  });

  it("returns partially_completed when a multi-step consolidation group fails before submission after step 1 completed", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [pendingRequest({ pollingId: "poll-local-a", status: "COMPLETED" })];
    fake.swapStatusResults = ["status: COMPLETED\n"];
    let nowMs = 0;
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      undefined,
      { nowMs: () => nowMs },
    );
    const plan = sourceNativeConsolidationPlan();
    plan.steps[1]!.quote.expiresAtUnixSeconds = 1_505;
    let callCount = 0;
    const originalExecuteQuote = fake.executeQuote.bind(fake);
    fake.executeQuote = async (quoteId, binding, options) => {
      callCount += 1;
      const response = await originalExecuteQuote(quoteId, binding, options);
      if (callCount === 1) {
        nowMs = 6_000;
      }
      return response;
    };

    const result = await executor.execute(
      "sweep-consolidation-partial-expiry",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(result).toMatchObject({
      status: "partially_completed",
      completedAgentWalletQuoteIds: ["consolidation-local-a"],
      errors: ["agent_wallet_quote_expired"],
      executionGroupTotalCount: 1,
      executionGroupCompletedCount: 0,
      executionGroupFailedCount: 1,
      executionGroupRemainingCount: 0,
    });
  });

  it("submits one consolidation bridge after the reviewed native amount becomes visible", async () => {
    const fake = new FakeAgentWallet();
    fake.executeResults = [
      pendingRequest({ pollingId: "poll-local-a", status: "COMPLETED" }),
      pendingRequest({ pollingId: "poll-local-b", status: "COMPLETED" }),
      pendingRequest({ pollingId: "poll-bridge", status: "COMPLETED" }),
    ];
    fake.swapStatusResults = [
      "status: COMPLETED\n",
      "status: COMPLETED\n",
      "status: COMPLETED\n",
    ];
    const scannedRawAmounts = ["100", "299", "300"];
    const executor = new SweepExecutor(
      fake,
      new InMemoryStatusStore(),
      {
        scanNativeBalances: async () => [nativeBalance({
          chainId: 42161,
          amount: "0",
          amountRaw: scannedRawAmounts.shift() ?? "300",
        })],
      },
      { nativeGasReadinessMaxAttempts: 3, nativeGasReadinessDelayMs: 0 },
    );
    const plan = sourceNativeConsolidationPlan();

    const result = await executor.execute(
      "sweep-consolidation-ready",
      plan,
      1_500,
      true,
      executeBindingForPlan(plan),
    );

    expect(scannedRawAmounts).toEqual([]);
    expect(fake.calls).toEqual([
      ["executeQuote", "consolidation-local-a"],
      ["swapStatus", "consolidation-local-a"],
      ["executeQuote", "consolidation-local-b"],
      ["swapStatus", "consolidation-local-b"],
      ["executeQuote", "consolidation-bridge"],
      ["swapStatus", "consolidation-bridge"],
    ]);
    expect(result).toMatchObject({
      status: "completed",
      errors: [],
      agentWalletQuoteIds: [
        "consolidation-local-a",
        "consolidation-local-b",
        "consolidation-bridge",
      ],
    });
  });

  it("does not include quote ids in user-visible execution event messages", async () => {
    const fake = new FakeAgentWallet();
    const statusStore = new InMemoryStatusStore();
    const executor = new SweepExecutor(
      fake,
      statusStore,
    );

    await executor.execute("sweep-1", sweepPlan(), 1_500, true, executeBinding());

    const messages = statusStore.events("sweep-1").map((event) => event.userVisibleMessage);
    expect(messages).toContain("Executing swap quote");
    expect(messages.join("\n")).not.toContain("quote-1");
  });
});

describe("InMemoryStatusStore", () => {
  it("does not allow returned events to mutate stored top-level fields or metadata", () => {
    const store = new InMemoryStatusStore();
    const added = store.addEvent("sweep-1", "executing", "Executing", { quoteId: "quote-1" });
    added.userVisibleMessage = "mutated";
    added.metadata.quoteId = "mutated";

    const [firstRead] = store.events("sweep-1");
    expect(firstRead).toMatchObject({
      userVisibleMessage: "Executing",
      metadata: { quoteId: "quote-1" },
    });

    firstRead!.type = "failed";
    firstRead!.metadata.quoteId = "changed-again";

    expect(store.events("sweep-1")[0]).toMatchObject({
      type: "executing",
      metadata: { quoteId: "quote-1" },
    });
  });
});

function pendingRequest(
  overrides: Partial<AgentWalletPendingRequest> = {},
): AgentWalletPendingRequest {
  return {
    pollingId: "poll-1",
    status: "COMPLETED",
    intent: "Execute swap",
    ...overrides,
  };
}

function sweepPlan(overrides: Partial<SweepPlan> = {}): SweepPlan {
  return {
    policy: sweepPolicy(),
    steps: [
      {
        type: "swap",
        chainId: 1,
        balance: dustBalance(),
        quote: normalizedQuote(),
      },
    ],
    skipped: [],
    expectedDestinationAmountRaw: 1n,
    expectedNetProfitUsd: "1.00",
    ...overrides,
  };
}

function twoExecutionGroupPlan(): SweepPlan {
  const policy = sweepPolicy({
    sourceChainIds: [1, 10],
    destinationChainId: 10,
    tokenPermissions: [
      {
        chainId: 1,
        token: tokenA,
        symbol: "USDC",
        decimals: 6,
        maxAmountRaw: 100n,
        maxUsdValue: "3",
      },
      {
        chainId: 10,
        token: tokenB,
        symbol: "DAI",
        decimals: 6,
        maxAmountRaw: 100n,
        maxUsdValue: "3",
      },
    ],
    expiry: {
      validAfterUnixSeconds: 1_000,
      validUntilUnixSeconds: 2_000,
      maxExecutions: 2,
    },
  });
  return sweepPlan({
    policy,
    steps: [
      {
        type: "bridge",
        sourceChainId: 1,
        destinationChainId: 10,
        balance: dustBalance(),
        quote: normalizedQuote({ agentWalletQuoteId: "quote-1" }),
      },
      {
        type: "swap",
        chainId: 10,
        balance: dustBalance({ chainId: 10, token: tokenB, symbol: "DAI" }),
        quote: normalizedQuote({
          agentWalletQuoteId: "quote-2",
          chainId: 10,
          sellToken: tokenB,
          sellSymbol: "DAI",
        }),
      },
    ],
  });
}

function sweepPolicy(overrides: Record<string, unknown> = {}): SweepPolicy {
  const sourceChainIds = (overrides["sourceChainIds"] as number[] | undefined) ?? [1];
  const isPerChainNative = overrides["sweepMode"] === "per-chain-native";
  const destinationChainId = (overrides["destinationChainId"] as number | undefined) ?? 1;
  const common = {
    userAccount,
    recipient: userAccount,
    sourceChainIds,
    nativeGasFundingChainIds: (overrides["nativeGasFundingChainIds"] as number[] | undefined) ?? Array.from(new Set([
      ...(isPerChainNative ? [] : [destinationChainId]),
      ...sourceChainIds,
    ])),
    tokenPermissions: [{
      chainId: sourceChainIds[0] ?? 1,
      token: tokenA,
      symbol: "USDC",
      decimals: 6,
      maxAmountRaw: 100n,
      maxUsdValue: "3",
    }],
    routerPermissions: [],
    bridgePermissions: [],
    maxTotalSweepUsd: "25",
    maxGasAndFeesUsd: "2",
    minNetProfitUsd: "1",
    expiry: {
      validAfterUnixSeconds: 1_000,
      validUntilUnixSeconds: 2_000,
      maxExecutions: 1,
    },
  };
  if (isPerChainNative) {
    const {
      destinationChainId: _destinationChainId,
      destinationAsset: _destinationAsset,
      destinationSymbol: _destinationSymbol,
      sweepMode: _sweepMode,
      ...safeOverrides
    } = overrides;
    return { ...common, ...safeOverrides, sweepMode: "per-chain-native" } as SweepPolicy;
  }
  return {
    ...common,
    destinationChainId,
    destinationAsset: "native",
    destinationSymbol: "ETH",
    ...overrides,
    sweepMode: (overrides["sweepMode"] as "single-destination" | undefined) ?? "single-destination",
  } as SweepPolicy;
}

function dustBalance(overrides: Partial<DustBalance> = {}): DustBalance {
  return {
    chainId: 1,
    token: tokenA,
    symbol: "USDC",
    decimals: 6,
    balanceRaw: 100n,
    humanAmount: "0.0001",
    usdValue: "2.10",
    isDust: true,
    ...overrides,
  };
}

function normalizedQuote(overrides: Partial<NormalizedQuote> = {}): NormalizedQuote {
  const quote: NormalizedQuote = {
    provider: "metamask-agent-wallet",
    chainId: 1,
    sellToken: tokenA,
    sellSymbol: "USDC",
    buyToken: "native",
    buySymbol: "ETH",
    sellAmountRaw: 100n,
    sellAmountHuman: "0.0001",
    minBuyAmountRaw: 1n,
    estimatedFeesUsd: "0.09",
    valueRaw: 1n,
    estimatedGasRaw: 1n,
    expiresAtUnixSeconds: 2_000,
    agentWalletQuoteId: "quote-1",
    slippagePercent: "0.5",
    raw: "{}",
    ...overrides,
  };
  if (overrides.valueRaw !== undefined && overrides.minBuyAmountRaw === undefined) {
    quote.minBuyAmountRaw = overrides.valueRaw;
  }
  return quote;
}

function executeBinding(overrides: Partial<AgentWalletExecuteBinding> = {}): AgentWalletExecuteBinding {
  return {
    previewIntentHash: "a".repeat(64),
    tokenRegistryHash: "b".repeat(64),
    executionProvider: "metamask-agent-wallet",
    serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
    userAccount,
    recipient: userAccount,
    sweepMode: "single-destination",
    policyExpiresAtUnixSeconds: 2_000,
    sourceChainIds: [1],
    nativeGasFundingChainIds: [1],
    destinationChainId: 1,
    destinationAsset: "native",
    destinationSymbol: "ETH",
    tokenPermissions: [{
      chainId: 1,
      token: tokenA,
      maxAmountRaw: "100",
      maxUsdValue: "3",
    }],
    nativeGasReserveUsd: "0.50",
    maxTotalSweepUsd: "25",
    maxDustUsdPerToken: "3",
    maxGasAndFeesUsd: "2",
    allowUneconomicSwaps: false,
    slippagePercent: "0.5",
    maxSlippagePercent: "1",
    quoteStrategy: [],
    ...overrides,
  };
}

function executeBindingForPlan(
  plan: SweepPlan,
  overrides: Partial<AgentWalletExecuteBinding> = {},
): AgentWalletExecuteBinding {
  if (plan.policy.sweepMode === "per-chain-native") {
    return executeBinding({
      userAccount: plan.policy.userAccount,
      recipient: plan.policy.recipient,
      sweepMode: "per-chain-native",
      policyExpiresAtUnixSeconds: plan.policy.expiry.validUntilUnixSeconds,
      sourceChainIds: [...plan.policy.sourceChainIds],
      nativeGasFundingChainIds: [...plan.policy.nativeGasFundingChainIds],
      tokenPermissions: plan.policy.tokenPermissions.map((permission) => ({
        chainId: permission.chainId,
        token: permission.token,
        maxAmountRaw: permission.maxAmountRaw.toString(),
        maxUsdValue: permission.maxUsdValue,
      })),
      maxTotalSweepUsd: plan.policy.maxTotalSweepUsd,
      quoteStrategy: [...(plan.policy.quoteStrategy ?? [])],
      maxGasAndFeesUsd: plan.policy.maxGasAndFeesUsd,
      ...overrides,
    });
  }
  return executeBinding({
    userAccount: plan.policy.userAccount,
    recipient: plan.policy.recipient,
    sweepMode: "single-destination",
    policyExpiresAtUnixSeconds: plan.policy.expiry.validUntilUnixSeconds,
    sourceChainIds: [...plan.policy.sourceChainIds],
    nativeGasFundingChainIds: [...plan.policy.nativeGasFundingChainIds],
    destinationChainId: plan.policy.destinationChainId,
    destinationAsset: plan.policy.destinationAsset,
    destinationSymbol: plan.policy.destinationSymbol,
    tokenPermissions: plan.policy.tokenPermissions.map((permission) => ({
      chainId: permission.chainId,
      token: permission.token,
      maxAmountRaw: permission.maxAmountRaw.toString(),
      maxUsdValue: permission.maxUsdValue,
    })),
    maxTotalSweepUsd: plan.policy.maxTotalSweepUsd,
    quoteStrategy: [...(plan.policy.quoteStrategy ?? [])],
    maxGasAndFeesUsd: plan.policy.maxGasAndFeesUsd,
    ...overrides,
  });
}

function gasTopUpStep(
  overrides: Partial<Extract<SweepPlan["steps"][number], { type: "gas_top_up" }>> = {},
): Extract<SweepPlan["steps"][number], { type: "gas_top_up" }> {
  return {
    type: "gas_top_up",
    sourceChainId: 59144,
    destinationChainId: 42161,
    fromSymbol: "ETH",
    toSymbol: "ETH",
    amountHuman: "0.00025",
    estimatedUsdValue: "0.50",
    targetReserveUsd: "0.50",
    quote: normalizedQuote({
      agentWalletQuoteId: "quote-gas",
      chainId: 59144,
      sellToken: "native",
      sellSymbol: "ETH",
      buyToken: "native",
      buySymbol: "ETH",
    }),
    ...overrides,
  };
}

function gasTopUpDependentBridgePlan(): SweepPlan {
  return sweepPlan({
    policy: sweepPolicy({ sourceChainIds: [42161, 59144], destinationChainId: 59144 }),
    steps: [
      gasTopUpStep({
        sourceChainId: 59144,
        destinationChainId: 42161,
        targetReserveUsd: "0.50",
        quote: normalizedQuote({
          agentWalletQuoteId: "quote-gas",
          chainId: 59144,
          sellToken: "native",
          sellSymbol: "ETH",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountHuman: "0.00025",
          sellAmountRaw: 250_000_000_000_000n,
          valueRaw: 250_000_000_000_000n,
        }),
      }),
      {
        type: "bridge",
        sourceChainId: 42161,
        destinationChainId: 59144,
        balance: dustBalance({ chainId: 42161 }),
        quote: normalizedQuote({
          agentWalletQuoteId: "quote-dust",
          chainId: 42161,
          sellSymbol: "USDC",
        }),
      },
    ],
  });
}

function sourceNativeConsolidationPlan(): SweepPlan {
  const firstBalance = dustBalance({ chainId: 42161, token: tokenA, balanceRaw: 100n });
  const secondBalance = dustBalance({
    chainId: 42161,
    token: tokenB,
    balanceRaw: 200n,
    usdValue: "2.20",
  });
  return sweepPlan({
    policy: sweepPolicy({
      sourceChainIds: [42161],
      destinationChainId: 59144,
      tokenPermissions: [
        {
          chainId: 42161,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "2.10",
        },
        {
          chainId: 42161,
          token: tokenB,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 200n,
          maxUsdValue: "2.20",
        },
      ],
    }),
    steps: [
      {
        type: "swap",
        routeRole: "source_native_consolidation",
        chainId: 42161,
        balance: firstBalance,
        quote: normalizedQuote({
          agentWalletQuoteId: "consolidation-local-a",
          chainId: 42161,
          sellToken: tokenA,
          sellAmountRaw: 100n,
          sellAmountHuman: firstBalance.humanAmount,
          minBuyAmountRaw: 100n,
          valueRaw: 100n,
        }),
      },
      {
        type: "swap",
        routeRole: "source_native_consolidation",
        chainId: 42161,
        balance: secondBalance,
        quote: normalizedQuote({
          agentWalletQuoteId: "consolidation-local-b",
          chainId: 42161,
          sellToken: tokenB,
          sellAmountRaw: 200n,
          sellAmountHuman: secondBalance.humanAmount,
          minBuyAmountRaw: 200n,
          valueRaw: 200n,
        }),
      },
      {
        type: "native_bridge",
        routeRole: "source_native_consolidation",
        sourceChainId: 42161,
        destinationChainId: 59144,
        fromSymbol: "ETH",
        toSymbol: "ETH",
        amountHuman: "0.0000000000000003",
        estimatedUsdValue: "4.12",
        quote: normalizedQuote({
          agentWalletQuoteId: "consolidation-bridge",
          chainId: 42161,
          sellToken: "native",
          sellSymbol: "ETH",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: 300n,
          sellAmountHuman: "0.0000000000000003",
          minBuyAmountRaw: 290n,
          valueRaw: 290n,
          estimatedFeesUsd: "0.05",
        }),
      },
    ],
    expectedDestinationAmountRaw: 290n,
    expectedNetProfitUsd: "4.07",
  });
}

function nativeBalance(overrides: Partial<NativeBalance> = {}): NativeBalance {
  return {
    chainId: 42161,
    symbol: "ETH",
    amount: "0.001",
    usdValue: "2",
    assetId: "eip155:42161/slip44:60",
    ...overrides,
  };
}
