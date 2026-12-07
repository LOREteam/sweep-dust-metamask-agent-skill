import { describe, expect, it } from "vitest";

import type {
  DustBalance,
  HexAddress,
  NormalizedQuote,
  SweepPlan,
  SweepPolicy,
  TokenRiskAssessment,
} from "../src/domain/types.js";
import { decimalToRawAmountExact, parseUint256DecimalString } from "../src/domain/decimal.js";
import {
  addDecimalStrings,
  compareDecimalStrings,
  expectedNetUsd,
  multiplyDecimalByPercent,
  subtractDecimalStrings,
} from "../src/planner/profitability.js";
import {
  buildSweepExecutionGroups,
  createSweepPlan,
  type PlanningCandidate,
} from "../src/planner/planner.js";
import { SUPPORTED_CHAIN_IDS } from "../src/config/supportedChains.js";

const userAccount = "0x1111111111111111111111111111111111111111" as HexAddress;
const tokenA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as HexAddress;

describe("planner", () => {
  it("includes a profitable safe quote", () => {
    const policy = sweepPolicy({ destinationChainId: 1, minNetProfitUsd: "1" });
    const candidate = planningCandidate({
      balance: dustBalance({ chainId: 1, token: tokenA, usdValue: "2.10" }),
      quote: normalizedQuote({ chainId: 1, sellToken: tokenA, estimatedFeesUsd: "0.09" }),
    });

    const plan = createSweepPlan(policy, [candidate]);

    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({
      type: "swap",
      chainId: 1,
      balance: candidate.balance,
      quote: candidate.quote,
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.expectedDestinationAmountRaw).toBe(0n);
    expect(plan.expectedNetProfitUsd).toBe("2.01");
  });

  it("skips unsafe risk with code risk", () => {
    const candidate = planningCandidate({
      risk: tokenRisk({ level: "spam", executableByDefault: false, executionEligibility: "HARD_BLOCKED" }),
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        chainId: candidate.balance.chainId,
        token: candidate.balance.token,
        symbol: candidate.balance.symbol,
        code: "risk",
        reason: expect.stringContaining("spam"),
        admission: "HARD_BLOCKED",
      }),
    ]);
  });

  it("does not label technically unavailable risk evidence as hard-blocked", () => {
    const candidate = planningCandidate({
      risk: tokenRisk({
        level: "unknown",
        executableByDefault: false,
        executionEligibility: "TECHNICALLY_UNAVAILABLE",
        reasons: ["Positive execution evidence is unavailable"],
      }),
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "risk",
        diagnosticCode: "risk_not_executable",
        admission: "TECHNICALLY_UNAVAILABLE",
      }),
    ]);
  });

  it("skips missing quote with code no_quote", () => {
    const candidate = planningCandidate({ quote: undefined });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        token: candidate.balance.token,
      }),
    ]);
  });

  it("preserves bounded policy failure diagnostics from planning candidates", () => {
    const candidate = planningCandidate({
      policyFailureReason: "Token USD value exceeds per-token dust cap",
      policyFailureDiagnosticCode: "policy_dust_max",
      quote: undefined,
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "policy",
        reason: "Token USD value exceeds per-token dust cap",
        diagnosticCode: "policy_dust_max",
      }),
    ]);
  });

  it("allows pre-quote balance diagnostics to use a non-policy skip code", () => {
    const candidate = planningCandidate({
      policyFailureCode: "unsupported",
      policyFailureReason: "Token raw balance is zero after read-only balance resolution",
      policyFailureDiagnosticCode: "balance_zero_raw",
      quote: undefined,
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "unsupported",
        reason: "Token raw balance is zero after read-only balance resolution",
        diagnosticCode: "balance_zero_raw",
      }),
    ]);
  });

  it("preserves raw balance unavailable as a bounded unsupported diagnostic", () => {
    const candidate = planningCandidate({
      policyFailureCode: "unsupported",
      policyFailureReason: "Token raw balance is unavailable after read-only balance resolution",
      policyFailureDiagnosticCode: "balance_raw_unavailable",
      quote: undefined,
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "unsupported",
        reason: "Token raw balance is unavailable after read-only balance resolution",
        diagnosticCode: "balance_raw_unavailable",
      }),
    ]);
  });

  it("uses a safe quote failure reason when a quote attempt failed", () => {
    const candidate = planningCandidate({
      quote: undefined,
      quoteFailureReason: "Quote unavailable: MetaMask quote timeout",
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        token: candidate.balance.token,
        reason: "Quote unavailable: MetaMask quote timeout",
      }),
    ]);
  });

  it("maps bounded Agent Wallet quote failure codes to no-quote diagnostics", () => {
    const candidate = planningCandidate({
      quote: undefined,
      quoteFailureReason: "Quote unavailable: MetaMask Agent Wallet quote failed",
      quoteFailureCode: "agent_wallet_route_unsupported",
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        token: candidate.balance.token,
        diagnosticCode: "no_quote_route_unsupported",
      }),
    ]);
  });

  it("maps Agent Wallet quote validation failures to a bounded validation diagnostic", () => {
    const candidate = planningCandidate({
      quote: undefined,
      quoteFailureReason: "Quote unavailable: MetaMask Agent Wallet validation failed",
      quoteFailureCode: "agent_wallet_quote_validation_failed",
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        diagnosticCode: "no_quote_agent_wallet_validation_failed",
      }),
    ]);
  });

  it.each([
    ["agent_wallet_quote_amount_validation_failed", "no_quote_agent_wallet_amount_validation_failed"],
    ["agent_wallet_quote_source_amount_validation_failed", "no_quote_agent_wallet_source_amount_validation_failed"],
    ["agent_wallet_quote_destination_amount_validation_failed", "no_quote_agent_wallet_destination_amount_validation_failed"],
    ["agent_wallet_quote_token_validation_failed", "no_quote_agent_wallet_token_validation_failed"],
    ["agent_wallet_quote_option_validation_failed", "no_quote_agent_wallet_option_validation_failed"],
    ["agent_wallet_quote_route_validation_failed", "no_quote_agent_wallet_route_validation_failed"],
    ["agent_wallet_quote_fee_validation_failed", "no_quote_agent_wallet_fee_validation_failed"],
    ["agent_wallet_quote_fee_usd_validation_failed", "no_quote_agent_wallet_fee_usd_validation_failed"],
    ["agent_wallet_quote_network_fee_validation_failed", "no_quote_agent_wallet_network_fee_validation_failed"],
    ["agent_wallet_quote_network_fee_amount_validation_failed", "no_quote_agent_wallet_network_fee_amount_validation_failed"],
    ["agent_wallet_quote_network_fee_symbol_validation_failed", "no_quote_agent_wallet_network_fee_symbol_validation_failed"],
    ["agent_wallet_quote_network_fee_shape_validation_failed", "no_quote_agent_wallet_network_fee_shape_validation_failed"],
    ["agent_wallet_quote_gas_breakdown_validation_failed", "no_quote_agent_wallet_gas_breakdown_validation_failed"],
    ["agent_wallet_quote_fee_token_validation_failed", "no_quote_agent_wallet_fee_token_validation_failed"],
    ["agent_wallet_quote_slippage_validation_failed", "no_quote_agent_wallet_slippage_validation_failed"],
    ["agent_wallet_quote_output_validation_failed", "no_quote_agent_wallet_output_validation_failed"],
    ["agent_wallet_quote_security_warning", "no_quote_agent_wallet_security_warning"],
    ["agent_wallet_quote_expired", "no_quote_agent_wallet_quote_expired"],
    ["agent_wallet_cannot_sell", "no_quote_agent_wallet_cannot_sell"],
  ] as const)("maps Agent Wallet %s to %s", (quoteFailureCode, diagnosticCode) => {
    const candidate = planningCandidate({
      quote: undefined,
      quoteFailureReason: "Quote unavailable: MetaMask Agent Wallet validation failed",
      quoteFailureCode,
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        diagnosticCode,
      }),
    ]);
  });

  it("maps Agent Wallet identity-unverified quote failures to a bounded diagnostic", () => {
    const candidate = planningCandidate({
      quote: undefined,
      quoteFailureReason: "Quote unavailable: MetaMask Agent Wallet did not verify exact token identity",
      quoteFailureCode: "agent_wallet_quote_identity_unverified",
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        diagnosticCode: "no_quote_agent_wallet_identity_unverified",
      }),
    ]);
  });

  it("maps Agent Wallet missing quote handles to a bounded diagnostic", () => {
    const candidate = planningCandidate({
      quote: undefined,
      quoteFailureReason: "Quote unavailable: MetaMask Agent Wallet quote handle missing",
      quoteFailureCode: "agent_wallet_quote_handle_missing",
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        diagnosticCode: "no_quote_agent_wallet_quote_handle_missing",
      }),
    ]);
  });


  it("maps Agent Wallet quote command failures to a bounded command diagnostic", () => {
    const candidate = planningCandidate({
      quote: undefined,
      quoteFailureReason: "Quote unavailable: MetaMask Agent Wallet command failed",
      quoteFailureCode: "agent_wallet_quote_command_failed",
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        diagnosticCode: "no_quote_agent_wallet_command_failed",
      }),
    ]);
  });

  it("maps Agent Wallet quote command exceptions to a bounded exception diagnostic", () => {
    const candidate = planningCandidate({
      quote: undefined,
      quoteFailureReason: "Quote unavailable: MetaMask Agent Wallet command exception",
      quoteFailureCode: "agent_wallet_quote_command_exception",
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        diagnosticCode: "no_quote_agent_wallet_command_exception",
      }),
    ]);
  });
  it("maps unclassified Agent Wallet quote failures to a bounded failed diagnostic", () => {
    const candidate = planningCandidate({
      quote: undefined,
      quoteFailureReason: "Quote unavailable: MetaMask Agent Wallet quote failed",
      quoteFailureCode: "agent_wallet_quote_failed",
    });

    const plan = createSweepPlan(sweepPolicy(), [candidate]);

    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        diagnosticCode: "no_quote_agent_wallet_failed",
      }),
    ]);
  });

  it("skips below threshold with code not_profitable", () => {
    const candidate = planningCandidate({
      balance: dustBalance({ usdValue: "1.00" }),
      quote: normalizedQuote({ estimatedFeesUsd: "0.25" }),
    });

    const plan = createSweepPlan(sweepPolicy({ minNetProfitUsd: "0.80" }), [candidate]);

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "not_profitable",
        reason: expect.stringContaining("0.75"),
      }),
    ]);
  });

  it("skips a zero-net dust route even when the configured minimum is zero", () => {
    const candidate = planningCandidate({
      balance: dustBalance({ usdValue: "0.25" }),
      quote: normalizedQuote({ estimatedFeesUsd: "0.25" }),
    });

    const plan = createSweepPlan(sweepPolicy({ minNetProfitUsd: "0" }), [candidate]);

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "not_profitable",
        reason: expect.stringContaining("no positive value"),
      }),
    ]);
  });

  it("allows zero-net dust routes only with explicit cleanup-over-profit policy", () => {
    const candidate = planningCandidate({
      balance: dustBalance({ usdValue: "0.25" }),
      quote: normalizedQuote({ estimatedFeesUsd: "0.25" }),
    });

    const plan = createSweepPlan(sweepPolicy({
      allowUneconomicSwaps: true,
      maxGasAndFeesUsd: "1",
      minNetProfitUsd: "0",
    }), [candidate]);

    expect(plan.steps).toHaveLength(1);
    expect(plan.skipped).toEqual([]);
    expect(plan.expectedNetProfitUsd).toBe("0");
  });

  it("uses a bridge step when source and destination chains differ", () => {
    const policy = sweepPolicy({ destinationChainId: 8453 });
    const candidate = planningCandidate({
      balance: dustBalance({ chainId: 1 }),
      quote: normalizedQuote({ chainId: 1 }),
    });

    const plan = createSweepPlan(policy, [candidate]);

    expect(plan.steps).toEqual([
      expect.objectContaining({
        type: "bridge",
        sourceChainId: 1,
        destinationChainId: 8453,
        balance: candidate.balance,
        quote: candidate.quote,
      }),
    ]);
  });

  it("keeps per-chain-native token routes on the source chain without bridge steps", () => {
    const policy = sweepPolicy({
      sweepMode: "per-chain-native",
      sourceChainIds: [1],
    });
    const candidate = planningCandidate({
      balance: dustBalance({ chainId: 1 }),
      quote: normalizedQuote({
        chainId: 1,
        buyToken: "native",
        buySymbol: "ETH",
      }),
    });

    const plan = createSweepPlan(policy, [candidate]);

    expect(plan.steps).toEqual([
      expect.objectContaining({
        type: "swap",
        chainId: 1,
        balance: candidate.balance,
        quote: candidate.quote,
      }),
    ]);
    expect(plan.steps.some((step) => step.type === "bridge" || step.type === "native_bridge")).toBe(false);
    expect(buildSweepExecutionGroups(plan)).toEqual([
      expect.objectContaining({
        sourceChainId: 1,
        destinationChainId: 1,
        tokenStepCount: 1,
        nativeBridgeStepCount: 0,
      }),
    ]);
  });

  it.each(SUPPORTED_CHAIN_IDS)(
    "keeps per-chain-native source %i independent from stale destination fields",
    (sourceChainId) => {
      const staleDestinationChainId = SUPPORTED_CHAIN_IDS.find((chainId) => chainId !== sourceChainId) ?? 8453;
      const policy = sweepPolicy({
        sweepMode: "per-chain-native",
        sourceChainIds: [sourceChainId],
        destinationChainId: staleDestinationChainId,
        destinationAsset: "native",
        destinationSymbol: "ETH",
      });
      const candidate = planningCandidate({
        balance: dustBalance({ chainId: sourceChainId }),
        quote: normalizedQuote({ chainId: sourceChainId }),
      });

      const plan = createSweepPlan(policy, [candidate]);

      expect(plan.policy).not.toHaveProperty("destinationChainId");
      expect(plan.steps).toEqual([
        expect.objectContaining({ type: "swap", chainId: sourceChainId }),
      ]);
      expect(plan.steps.some((step) => step.type === "bridge" || step.type === "native_bridge")).toBe(false);
      expect(buildSweepExecutionGroups(plan)).toEqual([
        expect.objectContaining({
          sourceChainId,
          destinationChainId: sourceChainId,
          currentExecutionMode: "sequential",
        }),
      ]);
    },
  );

  it("keeps all-supported per-chain-native groups local to each source chain", () => {
    const staleDestinationChainId = SUPPORTED_CHAIN_IDS.find((chainId) => chainId !== SUPPORTED_CHAIN_IDS[0]) ?? 8453;
    const candidates = SUPPORTED_CHAIN_IDS.map((sourceChainId) =>
      planningCandidate({
        balance: dustBalance({
          chainId: sourceChainId,
          token: `0x${sourceChainId.toString(16).padStart(40, "0")}` as HexAddress,
          symbol: `DUST${sourceChainId}`,
        }),
        quote: normalizedQuote({ chainId: sourceChainId }),
      })
    );

    const plan = createSweepPlan(sweepPolicy({
      sweepMode: "per-chain-native",
      sourceChainIds: SUPPORTED_CHAIN_IDS,
      destinationChainId: staleDestinationChainId,
      destinationAsset: "native",
      destinationSymbol: "ETH",
    }), candidates);
    const groups = buildSweepExecutionGroups(plan);

    expect(plan.policy).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: SUPPORTED_CHAIN_IDS,
    });
    expect(plan.policy).not.toHaveProperty("destinationChainId");
    expect(plan.steps.map((step) => step.type)).toEqual(SUPPORTED_CHAIN_IDS.map(() => "swap"));
    expect(groups).toHaveLength(SUPPORTED_CHAIN_IDS.length);
    expect(groups.map((group) => group.sourceChainId)).toEqual(SUPPORTED_CHAIN_IDS);
    expect(groups.map((group) => group.destinationChainId)).toEqual(SUPPORTED_CHAIN_IDS);
    expect(groups.every((group) => group.currentExecutionMode === "sequential")).toBe(true);
    expect(groups.filter((group) => group.destinationChainId === staleDestinationChainId)).toEqual([
      expect.objectContaining({ sourceChainId: staleDestinationChainId }),
    ]);
  });

  it.each(SUPPORTED_CHAIN_IDS.flatMap((sourceChainId) =>
    SUPPORTED_CHAIN_IDS.map((destinationChainId) => [sourceChainId, destinationChainId] as const),
  ))("plans the expected route for source %i and destination %i", (sourceChainId, destinationChainId) => {
    const candidate = planningCandidate({
      balance: dustBalance({ chainId: sourceChainId }),
      quote: normalizedQuote({ chainId: sourceChainId }),
    });

    const [step] = createSweepPlan(
      sweepPolicy({ sourceChainIds: [sourceChainId], destinationChainId }),
      [candidate],
    ).steps;

    expect(step).toEqual(sourceChainId === destinationChainId
      ? expect.objectContaining({ type: "swap", chainId: sourceChainId })
      : expect.objectContaining({ type: "bridge", sourceChainId, destinationChainId }));
  });

  it.each(SUPPORTED_CHAIN_IDS)(
    "binds all-supported single-destination groups to explicit destination %i",
    (destinationChainId) => {
      const candidates = SUPPORTED_CHAIN_IDS.map((sourceChainId) =>
        planningCandidate({
          balance: dustBalance({
            chainId: sourceChainId,
            token: `0x${sourceChainId.toString(16).padStart(40, "0")}` as HexAddress,
            symbol: `DUST${sourceChainId}`,
          }),
          quote: normalizedQuote({ chainId: sourceChainId }),
        })
      );

      const plan = createSweepPlan(
        sweepPolicy({ sourceChainIds: SUPPORTED_CHAIN_IDS, destinationChainId }),
        candidates,
      );
      const groups = buildSweepExecutionGroups(plan);

      expect(plan.policy).toMatchObject({
        sweepMode: "single-destination",
        sourceChainIds: SUPPORTED_CHAIN_IDS,
        destinationChainId,
      });
      expect(groups).toHaveLength(SUPPORTED_CHAIN_IDS.length);
      expect(groups.map((group) => group.sourceChainId)).toEqual(SUPPORTED_CHAIN_IDS);
      expect(groups.every((group) => group.destinationChainId === destinationChainId)).toBe(true);
      expect(plan.steps.map((step) => step.type)).toEqual(
        SUPPORTED_CHAIN_IDS.map((sourceChainId) => sourceChainId === destinationChainId ? "swap" : "bridge"),
      );
      expect(JSON.stringify(groups)).not.toContain(destinationChainId === 8453 ? '"destinationChainId":1' : '"destinationChainId":8453');
    },
  );

  it("rejects single-destination planning without an explicit destination chain", () => {
    const {
      destinationChainId: _destinationChainId,
      ...unsafePolicy
    } = sweepPolicy({
      sweepMode: "single-destination",
      sourceChainIds: [42161],
      destinationChainId: 59144,
    }) as SweepPolicy & { destinationChainId?: number };

    expect(() => createSweepPlan(
      unsafePolicy as SweepPolicy,
      [planningCandidate({ balance: dustBalance({ chainId: 42161 }) })],
    )).toThrow("single-destination sweep requires an explicit destination chain");
  });

  it("skips quoted candidates outside the selected source chains", () => {
    const selected = planningCandidate({
      balance: dustBalance({ chainId: 59144, token: indexedTokenAddress(1), symbol: "LINEA" }),
      quote: normalizedQuote({ chainId: 59144, sellToken: indexedTokenAddress(1) }),
    });
    const outside = planningCandidate({
      balance: dustBalance({ chainId: 8453, token: indexedTokenAddress(2), symbol: "BASE" }),
      quote: normalizedQuote({ chainId: 8453, sellToken: indexedTokenAddress(2) }),
    });

    const plan = createSweepPlan(
      sweepPolicy({ sourceChainIds: [59144], destinationChainId: 59144 }),
      [outside, selected],
    );

    expect(plan.steps).toEqual([
      expect.objectContaining({ type: "swap", chainId: 59144 }),
    ]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        chainId: 8453,
        code: "policy",
        diagnosticCode: "policy_source_chain",
      }),
    ]);
    expect(plannedTokenAddresses(plan)).toEqual([indexedTokenAddress(1)]);
  });

  it("does not skip otherwise executable steps by aggregate sweep value", () => {
    const firstToken = tokenA;
    const secondToken = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress;
    const first = planningCandidate({
      balance: dustBalance({ token: firstToken, symbol: "USDC", usdValue: "2.00" }),
      quote: normalizedQuote({ sellToken: firstToken, sellSymbol: "USDC", estimatedFeesUsd: "0.10" }),
    });
    const second = planningCandidate({
      balance: dustBalance({ token: secondToken, symbol: "DAI", usdValue: "2.00" }),
      quote: normalizedQuote({ sellToken: secondToken, sellSymbol: "DAI", estimatedFeesUsd: "0.10" }),
    });

    const plan = createSweepPlan(
      sweepPolicy({ maxTotalSweepUsd: "3.00", maxGasAndFeesUsd: "2.00", minNetProfitUsd: "0" }),
      [first, second],
    );

    expect(plan.steps).toHaveLength(2);
    expect(plan.steps[0]).toMatchObject({ balance: { token: firstToken } });
    expect(plan.steps[1]).toMatchObject({ balance: { token: secondToken } });
    expect(plan.skipped).toEqual([]);
    expect(plan.expectedNetProfitUsd).toBe("3.8");
  });

  it("keeps plan order stable when provider inventory order changes", () => {
    const firstToken = tokenA;
    const secondToken = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress;
    const first = planningCandidate({
      balance: dustBalance({ token: firstToken, symbol: "USDC", usdValue: "2.00" }),
      quote: normalizedQuote({ sellToken: firstToken, sellSymbol: "USDC", estimatedFeesUsd: "0.10" }),
    });
    const second = planningCandidate({
      balance: dustBalance({ token: secondToken, symbol: "DAI", usdValue: "2.00" }),
      quote: normalizedQuote({ sellToken: secondToken, sellSymbol: "DAI", estimatedFeesUsd: "0.10" }),
    });
    const policy = sweepPolicy({ maxTotalSweepUsd: "3.00", maxGasAndFeesUsd: "2.00", minNetProfitUsd: "0" });

    const forward = createSweepPlan(policy, [first, second]);
    const reversed = createSweepPlan(policy, [second, first]);

    expect(plannedTokenAddresses(forward)).toEqual([firstToken, secondToken]);
    expect(plannedTokenAddresses(reversed)).toEqual([firstToken, secondToken]);
    expect(reversed.skipped.map((item) => item.token)).toEqual(forward.skipped.map((item) => item.token));
  });

  it("keeps a 50-plus-token multi-chain plan stable across deterministic inventory permutations", () => {
    const chainIds = [42161, 8453, 59144];
    const tokenCount = 60;
    const candidates = Array.from({ length: tokenCount }, (_, index) => {
      const chainId = chainIds[index % chainIds.length]!;
      const token = indexedTokenAddress(index + 1);
      const usdValue = `${1 + (index % 4)}.${String(index % 10).padStart(2, "0")}`;
      const estimatedFeesUsd = `0.${String(5 + (index % 5)).padStart(2, "0")}`;
      return planningCandidate({
        balance: dustBalance({
          chainId,
          token,
          symbol: `TOKEN${index + 1}`,
          usdValue,
        }),
        quote: normalizedQuote({
          chainId,
          sellToken: token,
          sellSymbol: `TOKEN${index + 1}`,
          estimatedFeesUsd,
          agentWalletQuoteId: `quote-${index + 1}`,
        }),
      });
    });
    const policy = sweepPolicy({
      sourceChainIds: chainIds,
      nativeGasFundingChainIds: chainIds,
      destinationChainId: 8453,
      maxTotalSweepUsd: "31.50",
      maxGasAndFeesUsd: "0.08",
      minNetProfitUsd: "0",
    });
    const baseline = planProjection(createSweepPlan(policy, candidates));

    for (let seed = 1; seed <= 40; seed += 1) {
      const shuffled = deterministicShuffle(candidates, seed);
      expect(planProjection(createSweepPlan(policy, shuffled))).toEqual(baseline);
    }

    expect(candidates.map((candidate) => candidate.balance.token)).toEqual(
      Array.from({ length: tokenCount }, (_, index) => indexedTokenAddress(index + 1)),
    );
  });

  it("skips a step whose fee exceeds the per-operation cap", () => {
    const candidate = planningCandidate({
      balance: dustBalance({ usdValue: "5.00" }),
      quote: normalizedQuote({ estimatedFeesUsd: "1.25" }),
    });

    const plan = createSweepPlan(
      sweepPolicy({ maxTotalSweepUsd: "10.00", maxGasAndFeesUsd: "1.00", minNetProfitUsd: "0" }),
      [candidate],
    );

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        code: "policy",
        reason: expect.stringContaining("per-operation fee cap"),
      }),
    ]);
    expect(plan.expectedNetProfitUsd).toBe("0");
  });

  it("allows multiple steps when each fee is within the per-operation cap", () => {
    const firstToken = tokenA;
    const secondToken = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress;
    const plan = createSweepPlan(
      sweepPolicy({ maxTotalSweepUsd: "10.00", maxGasAndFeesUsd: "0.10", minNetProfitUsd: "0" }),
      [
        planningCandidate({
          balance: dustBalance({ token: firstToken, symbol: "USDC", usdValue: "2.00" }),
          quote: normalizedQuote({ sellToken: firstToken, sellSymbol: "USDC", estimatedFeesUsd: "0.10" }),
        }),
        planningCandidate({
          balance: dustBalance({ token: secondToken, symbol: "DAI", usdValue: "2.00" }),
          quote: normalizedQuote({ sellToken: secondToken, sellSymbol: "DAI", estimatedFeesUsd: "0.10" }),
        }),
      ],
    );

    expect(plan.steps).toHaveLength(2);
    expect(plan.skipped).toEqual([]);
  });

  it("groups reviewed steps in source-policy order and marks same-chain swaps as batch candidates", () => {
    const secondToken = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress;
    const plan = createSweepPlan(
      sweepPolicy({
        sourceChainIds: [42161, 8453],
        destinationChainId: 8453,
        maxTotalSweepUsd: "10",
        minNetProfitUsd: "0",
      }),
      [
        planningCandidate({
          balance: dustBalance({ chainId: 8453, token: tokenA, symbol: "USDC" }),
          quote: normalizedQuote({ chainId: 8453, sellToken: tokenA, sellSymbol: "USDC" }),
        }),
        planningCandidate({
          balance: dustBalance({ chainId: 8453, token: secondToken, symbol: "DAI" }),
          quote: normalizedQuote({ chainId: 8453, sellToken: secondToken, sellSymbol: "DAI" }),
        }),
        planningCandidate({
          balance: dustBalance({ chainId: 42161, token: secondToken, symbol: "ARB" }),
          quote: normalizedQuote({ chainId: 42161, sellToken: secondToken, sellSymbol: "ARB" }),
        }),
      ],
    );

    expect(buildSweepExecutionGroups(plan)).toEqual([
      expect.objectContaining({
        id: "source-chain:42161",
        sourceChainId: 42161,
        stepIndexes: [0],
        tokenStepCount: 1,
        batchCandidateStepCount: 0,
        batchStatus: "not_applicable",
        currentExecutionMode: "sequential",
      }),
      expect.objectContaining({
        id: "source-chain:8453",
        sourceChainId: 8453,
        stepIndexes: [1, 2],
        tokenStepCount: 2,
        batchCandidateStepCount: 2,
        batchStatus: "ready_when_supported",
        currentExecutionMode: "sequential",
      }),
    ]);
  });

  it("uses exact decimal profitability without numeric coercion", () => {
    expect(expectedNetUsd({ grossUsd: "2.10", estimatedFeesUsd: "0.09" })).toBe("2.01");
    expect(compareDecimalStrings("2.01", "2.001")).toBe(1);
    expect(compareDecimalStrings("2.010", "2.01")).toBe(0);
  });

  it("preserves decimal invariants across common token scales", () => {
    const values = [
      "0",
      "1",
      "0.000001",
      "123.456789",
      "0.00000001",
      "987654.12345678",
      "0.000000000000000001",
      "42.123456789012345678",
    ];

    for (const left of values) {
      for (const right of values) {
        const sum = addDecimalStrings(left, right);
        expect(compareDecimalStrings(sum, left)).toBeGreaterThanOrEqual(0);
        expect(compareDecimalStrings(sum, right)).toBeGreaterThanOrEqual(0);
        expect(subtractDecimalStrings(sum, right)).toBe(normalizeDecimal(left));
        expect(compareDecimalStrings(left, right) + compareDecimalStrings(right, left)).toBe(0);
      }
    }
  });

  it.each([
    ["1", "25", "0.25"],
    ["0.000001", "25", "0.00000025"],
    ["1.23456789", "0.5", "0.00617283945"],
    ["0.000000000000000001", "100", "0.000000000000000001"],
  ])("multiplies %s by %s percent exactly", (value, percent, expected) => {
    expect(multiplyDecimalByPercent(value, percent)).toBe(expected);
  });

  it("rejects unbounded decimal strings at the arithmetic boundary", () => {
    const oversized = "1".repeat(129);

    expect(() => compareDecimalStrings(oversized, "1")).toThrow(/Invalid non-negative decimal/);
    expect(() => addDecimalStrings("1", oversized)).toThrow(/Invalid non-negative decimal/);
    expect(() => subtractDecimalStrings(oversized, "1")).toThrow(/Invalid non-negative decimal/);
    expect(() => multiplyDecimalByPercent("1", oversized)).toThrow(/Invalid non-negative decimal/);
  });

  it("converts human amounts to uint256 raw units without silent truncation", () => {
    expect(decimalToRawAmountExact("1.25", 6)).toBe(1_250_000n);
    expect(decimalToRawAmountExact("1.2500000", 6)).toBe(1_250_000n);
    expect(decimalToRawAmountExact("0.000000000000000001", 18)).toBe(1n);
    expect(decimalToRawAmountExact("0.0000000000000000001", 18)).toBeUndefined();
    expect(decimalToRawAmountExact("1.0000001", 6)).toBeUndefined();
    expect(decimalToRawAmountExact((1n << 256n).toString(), 0)).toBeUndefined();
    expect(decimalToRawAmountExact("1", 256)).toBeUndefined();
    expect(parseUint256DecimalString(((1n << 256n) - 1n).toString())).toBe((1n << 256n) - 1n);
    expect(parseUint256DecimalString((1n << 256n).toString())).toBeUndefined();
    expect(parseUint256DecimalString("1.0")).toBeUndefined();
  });

  it("skips candidates that would exceed policy.maxTotalFeesUsd and skips swapping ERC-20 destination onto itself", () => {
    const tokenB = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as const;
    const tokenC = "0xcccccccccccccccccccccccccccccccccccccccc" as const;
    const policy = {
      userAccount: "0x1111111111111111111111111111111111111111" as const,
      recipient: "0x1111111111111111111111111111111111111111" as const,
      sweepMode: "single-destination" as const,
      sourceChainIds: [1],
      nativeGasFundingChainIds: [1],
      destinationChainId: 1,
      destinationAsset: tokenA,
      destinationSymbol: "USDC",
      tokenPermissions: [
        {
          chainId: 1,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "2.10",
        },
        {
          chainId: 1,
          token: tokenB,
          symbol: "DAI",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "2.10",
        },
        {
          chainId: 1,
          token: tokenC,
          symbol: "UNI",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "2.10",
        },
      ],
      routerPermissions: [],
      bridgePermissions: [],
      maxTotalSweepUsd: "10",
      maxGasAndFeesUsd: "0.20",
      maxTotalFeesUsd: "0.10",
      minNetProfitUsd: "0",
      expiry: {
        validAfterUnixSeconds: 1_000,
        validUntilUnixSeconds: 2_000,
        maxExecutions: 1,
      },
    };

    const plan = createSweepPlan(policy, [
      {
        balance: dustBalance({ token: tokenA, symbol: "USDC" }),
        risk: tokenRisk({ token: tokenA }),
        quote: normalizedQuote({ agentWalletQuoteId: "q-self", buyToken: tokenA, buySymbol: "USDC", estimatedFeesUsd: "0.01" }),
      },
      {
        balance: dustBalance({ token: tokenB, symbol: "DAI" }),
        risk: tokenRisk({ token: tokenB }),
        quote: normalizedQuote({ agentWalletQuoteId: "q-b", sellToken: tokenB, sellSymbol: "DAI", buyToken: tokenA, buySymbol: "USDC", estimatedFeesUsd: "0.06" }),
      },
      {
        balance: dustBalance({ token: tokenC, symbol: "UNI" }),
        risk: tokenRisk({ token: tokenC }),
        quote: normalizedQuote({ agentWalletQuoteId: "q-c", sellToken: tokenC, sellSymbol: "UNI", buyToken: tokenA, buySymbol: "USDC", estimatedFeesUsd: "0.06" }),
      },
    ]);

    expect(plan.steps.map((step) => step.quote.agentWalletQuoteId)).toEqual(["q-b"]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        token: tokenA,
        code: "unsupported",
        diagnosticCode: "unsupported",
      }),
      expect.objectContaining({
        token: tokenC,
        code: "policy",
        diagnosticCode: "policy_fee_cap",
      }),
    ]);
  });
});

function normalizeDecimal(value: string): string {
  const [integer = "0", fraction = ""] = value.split(".", 2);
  const normalizedInteger = integer.replace(/^0+/u, "") || "0";
  const normalizedFraction = fraction.replace(/0+$/u, "");
  return normalizedFraction ? `${normalizedInteger}.${normalizedFraction}` : normalizedInteger;
}

function planningCandidate(
  overrides: Partial<PlanningCandidate> = {},
): PlanningCandidate {
  const balance = overrides.balance ?? dustBalance();
  return {
    balance,
    risk: overrides.risk ?? tokenRisk({ chainId: balance.chainId, token: balance.token }),
    ...(overrides.policyFailureReason ? { policyFailureReason: overrides.policyFailureReason } : {}),
    ...(overrides.policyFailureDiagnosticCode
      ? { policyFailureDiagnosticCode: overrides.policyFailureDiagnosticCode }
      : {}),
    ...(overrides.policyFailureCode ? { policyFailureCode: overrides.policyFailureCode } : {}),
    ...(overrides.quoteFailureReason ? { quoteFailureReason: overrides.quoteFailureReason } : {}),
    ...(overrides.quoteFailureCode ? { quoteFailureCode: overrides.quoteFailureCode } : {}),
    ...("quote" in overrides
      ? { quote: overrides.quote }
      : { quote: normalizedQuote({ chainId: balance.chainId, sellToken: balance.token }) }),
  };
}

function sweepPolicy(overrides: Record<string, unknown> = {}): SweepPolicy {
  const isPerChainNative = overrides["sweepMode"] === "per-chain-native";
  const common = {
    userAccount,
    recipient: userAccount,
    sourceChainIds: [1, 10],
    nativeGasFundingChainIds: [1, 10],
    tokenPermissions: [],
    routerPermissions: [],
    bridgePermissions: [],
    maxTotalSweepUsd: "25",
    maxGasAndFeesUsd: "2",
    minNetProfitUsd: "1",
    allowUneconomicSwaps: false,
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
    destinationChainId: 1,
    destinationAsset: "native",
    destinationSymbol: "ETH",
    ...overrides,
    sweepMode: (overrides["sweepMode"] as "single-destination" | undefined) ?? "single-destination",
  } as SweepPolicy;
}

function plannedTokenAddresses(plan: SweepPlan): HexAddress[] {
  return plan.steps.flatMap((step) => "balance" in step ? [step.balance.token] : []);
}

function planProjection(plan: SweepPlan): unknown {
  return {
    steps: plan.steps.map((step) => ({
      type: step.type,
      chainId: "chainId" in step ? step.chainId : step.sourceChainId,
      token: "balance" in step ? step.balance.token : "native",
    })),
    skipped: plan.skipped.map((item) => ({
      chainId: item.chainId,
      token: item.token,
      code: item.code,
      diagnosticCode: item.diagnosticCode,
    })),
    expectedNetProfitUsd: plan.expectedNetProfitUsd,
  };
}

function indexedTokenAddress(index: number): HexAddress {
  return `0x${index.toString(16).padStart(40, "0")}` as HexAddress;
}

function deterministicShuffle<T>(values: readonly T[], seed: number): T[] {
  const output = [...values];
  let state = seed >>> 0;
  for (let index = output.length - 1; index > 0; index -= 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const target = state % (index + 1);
    [output[index], output[target]] = [output[target]!, output[index]!];
  }
  return output;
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

function tokenRisk(
  overrides: Partial<TokenRiskAssessment> = {},
): TokenRiskAssessment {
  return {
    chainId: 1,
    token: tokenA,
    level: "safe",
    reasons: [],
    executableByDefault: true,
    ...overrides,
  };
}

function normalizedQuote(overrides: Partial<NormalizedQuote> = {}): NormalizedQuote {
  return {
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
    raw: "{}",
    ...overrides,
  };
}
