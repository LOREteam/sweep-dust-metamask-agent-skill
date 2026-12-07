import { describe, expect, it } from "vitest";

import type {
  DustBalance,
  HexAddress,
  NormalizedQuote,
  SweepPlan,
  SweepPolicy,
} from "../src/domain/types.js";
import { validateExecutableSweepPlan } from "../src/executor/executionPlanValidator.js";

const userAccount = "0x1111111111111111111111111111111111111111" as HexAddress;
const tokenA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as HexAddress;
const tokenB = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress;

describe("execution plan validator", () => {
  it("accepts a strict MetaMask Agent Wallet quote-id-only swap plan", () => {
    expect(() => validateExecutableSweepPlan(sweepPlan(), 1_500)).not.toThrow();
  });

  it("accepts per-chain-native swaps that buy each source chain native token", () => {
    expect(() => validateExecutableSweepPlan(perChainNativePlan(), 1_500)).not.toThrow();
  });

  it("rejects executable policies without an explicit sweep mode", () => {
    const plan = sweepPlan();
    delete (plan.policy as Partial<SweepPolicy>).sweepMode;

    expect(() => validateExecutableSweepPlan(plan, 1_500))
      .toThrow("Executable sweep policy mode is invalid");
  });

  it("rejects per-chain-native swaps whose quote does not buy source-chain native token", () => {
    const plan = perChainNativePlan();
    const polygonSwap = plan.steps[1] as Extract<SweepPlan["steps"][number], { type: "swap" }>;
    polygonSwap.quote.buySymbol = "ETH";

    expect(() => validateExecutableSweepPlan(plan, 1_500))
      .toThrow("Per-chain native swap symbol must match its source chain");
  });

  it("accepts a valid all-quotes selection binding", () => {
    const plan = sweepPlan({
      steps: [swapStep({
        quote: normalizedQuote({
          selection: validQuoteSelection(),
          gasEconomics: validNativeGasEconomics(),
        }),
      })],
    });

    expect(() => validateExecutableSweepPlan(plan, 1_500)).not.toThrow();
  });

  it("rejects a native-paid quote whose network fee is not priced in USD", () => {
    const plan = sweepPlan({
      steps: [swapStep({
        quote: normalizedQuote({
          selection: validQuoteSelection(),
          gasEconomics: {
            ...validNativeGasEconomics(),
            feeUsdCoverage: "network-fee-unpriced",
            networkFee: {
              amount: "0.00001",
              symbol: "ETH",
            },
          },
        }),
      })],
    });

    expect(() => validateExecutableSweepPlan(plan, 1_500)).toThrow(
      "native fee coverage is invalid",
    );
  });

  it("accepts a native-paid quote whose provider returned complete USD fees without native fee amount", () => {
    const { networkFee: _networkFee, ...providerPricedNativeGas } = validNativeGasEconomics();
    const plan = sweepPlan({
      steps: [swapStep({
        quote: normalizedQuote({
          estimatedFeesUsd: "0.08",
          selection: validQuoteSelection(),
          gasEconomics: {
            ...providerPricedNativeGas,
            feeUsdCoverage: "complete",
          },
        }),
      })],
    });

    expect(() => validateExecutableSweepPlan(plan, 1_500)).not.toThrow();
  });

  it.each([
    ["fee-token chain", { feeToken: { ...validGaslessEconomics().feeToken!, chainId: 10 } }],
    ["fee-token amount", { feeToken: { ...validGaslessEconomics().feeToken!, amountRaw: "11" } }],
    ["fee-token USD", { feeToken: { ...validGaslessEconomics().feeToken!, usd: "0.02" } }],
    ["fee-token identity", { feeToken: { ...validGaslessEconomics().feeToken!, assetHash: "invalid" } }],
    [
      "service-fee token identity",
      { serviceFeeToken: { ...validGaslessEconomics().serviceFeeToken!, assetHash: "d".repeat(64) } },
    ],
    ["source asset identity", { sourceAssetHash: "d".repeat(64) }],
    ["source split", { totalSourceAmountRaw: "101" }],
    ["payment mode", { paymentMode: "native" }],
    ["fee coverage", { feeUsdCoverage: "network-fee-unpriced" }],
  ])("rejects gas economics drift in %s", (_label, overrides) => {
    const plan = sweepPlan({
      steps: [swapStep({
        quote: normalizedQuote({
          selection: validQuoteSelection(),
          gasEconomics: {
            ...validGaslessEconomics(),
            ...overrides,
          } as NonNullable<NormalizedQuote["gasEconomics"]>,
        }),
      })],
    });

    let received: unknown;
    try {
      validateExecutableSweepPlan(plan, 1_500);
    } catch (error) {
      received = error;
    }
    expect(received).toMatchObject({
      code: "EXECUTION_FAILED",
      details: { validation: "execution-plan", check: "quote_gas_economics" },
    });
  });

  it("accepts gas-included service fees that are priced without a separate service fee token", () => {
    const { serviceFeeToken: _serviceFeeToken, ...gasEconomicsWithoutServiceFeeToken } = validGaslessEconomics();
    const plan = sweepPlan({
      steps: [swapStep({
        quote: normalizedQuote({
          estimatedFeesUsd: "0.09",
          selection: validQuoteSelection(),
          gasEconomics: gasEconomicsWithoutServiceFeeToken,
        }),
      })],
    });

    expect(() => validateExecutableSweepPlan(plan, 1_500)).not.toThrow();
  });

  it("accepts a valid gasless relay fee token that differs from the source asset", () => {
    const plan = sweepPlan({
      steps: [swapStep({
        quote: normalizedQuote({
          selection: validQuoteSelection(),
          gasEconomics: {
            ...validGaslessEconomics(),
            feeToken: {
              chainId: 1,
              symbol: "ETH",
              decimals: 18,
              amountRaw: "10000000000000000",
              amount: "0.01",
              usd: "0.01",
              assetHash: "d".repeat(64),
            },
          },
        }),
      })],
    });

    expect(() => validateExecutableSweepPlan(plan, 1_500)).not.toThrow();
  });

  it.each([
    ["candidate count", { candidateCount: 0 }],
    ["selected index", { selectedIndex: 6 }],
    ["candidate hash", { candidateSetHash: "invalid" }],
    ["route hash", { selectedRouteHash: "invalid" }],
    ["strategy", { appliedStrategy: [] }],
  ])("rejects invalid all-quotes selection %s", (_label, overrides) => {
    const plan = sweepPlan({
      steps: [swapStep({
        quote: normalizedQuote({
          selection: {
            ...validQuoteSelection(),
            ...overrides,
          } as NonNullable<NormalizedQuote["selection"]>,
        }),
      })],
    });

    let received: unknown;
    try {
      validateExecutableSweepPlan(plan, 1_500);
    } catch (error) {
      received = error;
    }
    expect(received).toMatchObject({
      code: "EXECUTION_FAILED",
      details: { validation: "execution-plan", check: "quote_selection" },
    });
  });

  it("accepts a selected all-quotes index inside the reviewed candidate set", () => {
    const plan = sweepPlan({
      steps: [swapStep({
        quote: normalizedQuote({
          selection: {
            ...validQuoteSelection(),
            candidateCount: 2,
            selectedIndex: 1,
          },
          gasEconomics: validNativeGasEconomics(),
        }),
      })],
    });

    expect(() => validateExecutableSweepPlan(plan, 1_500)).not.toThrow();
  });

  it("accepts two source-native consolidation swaps followed by one minimum-output bridge without double-counting selected value", () => {
    expect(() => validateExecutableSweepPlan(sourceNativeConsolidationPlan(), 1_500)).not.toThrow();
  });

  it("rejects a source-native consolidation bridge whose amount differs from reviewed minimum swap outputs", () => {
    const plan = sourceNativeConsolidationPlan();
    const bridge = plan.steps[2] as Extract<SweepPlan["steps"][number], { type: "native_bridge" }>;
    bridge.amountHuman = "0.000000000000000299";
    bridge.quote.sellAmountHuman = bridge.amountHuman;
    bridge.quote.sellAmountRaw = 299n;

    expect(() => validateExecutableSweepPlan(plan, 1_500))
      .toThrow("Consolidation bridge amount must equal the reviewed minimum source-native output");
  });

  it("rejects executable plans that carry third-party transaction calldata", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        steps: [
          swapStep({
            quote: normalizedQuote({
              target: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress,
              data: "0xabcdef",
              selector: "0xabcdef12",
            }),
          }),
        ],
      }), 1_500)
    ).toThrow("Executable Agent Wallet quotes must not carry raw transaction calldata");
  });

  it("rejects injected provider transaction requests", () => {
    const quote = normalizedQuote() as unknown as Record<string, unknown>;
    quote["providerRequest"] = { method: "eth_sendTransaction" };

    expect(() => validateExecutableSweepPlan(
      sweepPlan({
        steps: [swapStep({ quote: quote as unknown as ReturnType<typeof normalizedQuote> })],
      }),
      1_000,
    )).toThrow("Executable Agent Wallet quotes must not carry raw transaction calldata");
  });

  it("rejects quote-only or non-Agent-Wallet providers before executeQuote is called", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        steps: [
          swapStep({
            quote: normalizedQuote({
              provider: "relay.link" as unknown as NormalizedQuote["provider"],
            }),
          }),
        ],
      }), 1_500)
    ).toThrow("Executable quote provider must be MetaMask Agent Wallet");
  });

  it("rejects an unknown persisted step type instead of treating it as a native bridge", () => {
    const plan = sweepPlan() as unknown as Record<string, unknown>;
    plan["steps"] = [{
      ...(swapStep() as unknown as Record<string, unknown>),
      type: "future_unreviewed_step",
    }];

    expect(() => validateExecutableSweepPlan(plan as unknown as SweepPlan, 1_500))
      .toThrow("Executable plan step type is invalid");
  });

  it("rejects malformed persisted policy and quote scalar types fail-closed", () => {
    const badPolicy = sweepPlan() as unknown as Record<string, unknown>;
    badPolicy["policy"] = { ...sweepPolicy(), sourceChainIds: "1" };
    expect(() => validateExecutableSweepPlan(badPolicy as unknown as SweepPlan, 1_500))
      .toThrow("Executable sweep policy source chains are invalid");

    const badQuote = normalizedQuote() as unknown as Record<string, unknown>;
    badQuote["sellAmountRaw"] = "1";
    expect(() => validateExecutableSweepPlan(sweepPlan({
      steps: [swapStep({ quote: badQuote as unknown as NormalizedQuote })],
    }), 1_500)).toThrow("Executable quote sell amount shape is invalid");
  });

  it("rejects expired quotes before execution", () => {
    let received: unknown;
    try {
      validateExecutableSweepPlan(sweepPlan({
        steps: [
          swapStep({
            quote: normalizedQuote({ expiresAtUnixSeconds: 1_500 }),
          }),
        ],
      }), 1_500)
    } catch (error) {
      received = error;
    }
    expect(received).toMatchObject({
      message: "Executable quote has expired",
      details: { validation: "execution-plan", check: "quote_expired" },
    });
  });

  it.each([
    ["expected output", { valueRaw: 0n }],
    ["minimum output", { minBuyAmountRaw: 0n }],
  ])("rejects zero %s before execution with bounded diagnostics", (_label, quoteOverride) => {
    let received: unknown;
    try {
      validateExecutableSweepPlan(sweepPlan({
        steps: [
          swapStep({
            quote: normalizedQuote(quoteOverride),
          }),
        ],
      }), 1_500);
    } catch (error) {
      received = error;
    }

    expect(received).toMatchObject({
      message: expect.stringContaining("positive"),
      details: { validation: "execution-plan", check: "invalid" },
    });
    expect(JSON.stringify(received)).not.toContain("quote-");
    expect(JSON.stringify(received)).not.toContain("0x");
  });

  it("rejects a minimum output below the quote's reviewed slippage", () => {
    expect(() => validateExecutableSweepPlan(sweepPlan({
      expectedDestinationAmountRaw: 100n,
      steps: [
        swapStep({
          quote: normalizedQuote({
            valueRaw: 100n,
            minBuyAmountRaw: 1n,
            slippagePercent: "1",
          }),
        }),
      ],
    }), 1_500)).toThrow("minimum output exceeds reviewed slippage");
  });

  it("rejects swaps whose quote does not match the swept balance", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        steps: [
          swapStep({
            quote: normalizedQuote({
              sellToken: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress,
            }),
          }),
        ],
      }), 1_500)
    ).toThrow("Swap quote sell token must match the balance token");
  });

  it.each([
    ["raw amount", { maxAmountRaw: 99n, maxUsdValue: "3" }],
    ["USD value", { maxAmountRaw: 100n, maxUsdValue: "2" }],
  ])("rejects a swap exceeding the reviewed token permission %s", (_label, permission) => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({
          tokenPermissions: [{
            chainId: 1,
            token: tokenA,
            symbol: "USDC",
            decimals: 6,
            ...permission,
          }],
        }),
      }), 1_500)
    ).toThrow("Executable swap exceeds reviewed token permission");
  });

  it.each([
    ["unresolved raw balance", { rawBalanceState: "unavailable" }],
    ["unverified execution evidence", { executionEvidenceState: "unverified" }],
    ["invalid decimals", { decimals: 37 }],
  ] as const)("rejects executable balances with %s", (_label, balancePatch) => {
    expect(() => validateExecutableSweepPlan(sweepPlan({
      steps: [swapStep({ balance: dustBalance(balancePatch) })],
    }), 1_500)).toThrow(/resolved raw balance|verified balance evidence|balance decimals/u);
  });

  it.each([
    ["symbol", { symbol: "DAI" }],
    ["decimals", { decimals: 18 }],
  ] as const)("rejects a reviewed token permission with mismatched %s", (_label, permissionPatch) => {
    expect(() => validateExecutableSweepPlan(sweepPlan({
      policy: sweepPolicy({
        tokenPermissions: [{
          chainId: 1,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "3",
          ...permissionPatch,
        }],
      }),
    }), 1_500)).toThrow(/reviewed token permission/u);
  });

  it("rejects duplicate reviewed token permissions", () => {
    const permission = sweepPolicy().tokenPermissions[0]!;
    expect(() => validateExecutableSweepPlan(sweepPlan({
      policy: sweepPolicy({ tokenPermissions: [permission, { ...permission }] }),
    }), 1_500)).toThrow("exactly one reviewed token permission");
  });
  it("rejects bridge steps that do not route to the policy destination chain", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({ sourceChainIds: [1, 10], destinationChainId: 10 }),
        steps: [
          {
            type: "bridge",
            sourceChainId: 1,
            destinationChainId: 8453,
            balance: dustBalance({ chainId: 1 }),
            quote: normalizedQuote({ chainId: 1 }),
          },
        ],
      }), 1_500)
    ).toThrow("Bridge destination chain must match the policy destination chain");
  });

  it("rejects native gas routes whose quote is not native-to-native", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({ sourceChainIds: [1, 10], destinationChainId: 1 }),
        steps: [
          {
            type: "gas_top_up",
            sourceChainId: 1,
            destinationChainId: 10,
            fromSymbol: "ETH",
            toSymbol: "ETH",
            amountHuman: "0.001",
            estimatedUsdValue: "2",
            quote: normalizedQuote({
              chainId: 1,
              sellToken: tokenA,
              sellSymbol: "ETH",
              buyToken: "native",
              buySymbol: "ETH",
              sellAmountHuman: "0.001",
            }),
          },
        ],
      }), 1_500)
    ).toThrow("Native route quote must sell native gas");
  });

  it("allows gas top-up routes funded from the policy destination chain", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({ sourceChainIds: [42161], destinationChainId: 59144 }),
        steps: [
          nativeRouteStep({
            type: "gas_top_up",
            sourceChainId: 59144,
            destinationChainId: 42161,
            amountHuman: "0.001",
            estimatedUsdValue: "2",
            quote: normalizedQuote({
              chainId: 59144,
              sellToken: "native",
              sellSymbol: "ETH",
              buyToken: "native",
              buySymbol: "ETH",
              sellAmountRaw: nativeRaw("0.001"),
              sellAmountHuman: "0.001",
              agentWalletQuoteId: "quote-gas-top-up",
            }),
          }),
        ],
      }), 1_500)
    ).not.toThrow();
  });

  it("allows gas top-up routes funded from reviewed native gas funding chains", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({
          sourceChainIds: [59144],
          nativeGasFundingChainIds: [42161, 59144, 8453],
          destinationChainId: 42161,
        }),
        steps: [
          nativeRouteStep({
            type: "gas_top_up",
            sourceChainId: 8453,
            destinationChainId: 59144,
            amountHuman: "0.001",
            estimatedUsdValue: "2",
            quote: normalizedQuote({
              chainId: 8453,
              sellToken: "native",
              sellSymbol: "ETH",
              buyToken: "native",
              buySymbol: "ETH",
              sellAmountRaw: nativeRaw("0.001"),
              sellAmountHuman: "0.001",
              agentWalletQuoteId: "quote-funded-gas-top-up",
            }),
          }),
        ],
      }), 1_500)
    ).not.toThrow();
  });

  it("rejects a gas top-up whose pre-execution target does not preserve dependent fees", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({ sourceChainIds: [42161], destinationChainId: 59144 }),
        steps: [
          nativeRouteStep({
            type: "gas_top_up",
            sourceChainId: 59144,
            destinationChainId: 42161,
            targetReserveUsd: "0.53",
            postExecutionReserveUsd: "0.50",
            dependentFeesUsd: "0.04",
            quote: normalizedQuote({
              chainId: 59144,
              sellToken: "native",
              sellSymbol: "ETH",
              buyToken: "native",
              buySymbol: "ETH",
              sellAmountRaw: nativeRaw("0.001"),
              sellAmountHuman: "0.001",
              agentWalletQuoteId: "quote-invalid-reserve-breakdown",
            }),
          }),
        ],
      }), 1_500)
    ).toThrow("pre-execution target must preserve dependent fees");
  });

  it("rejects gas top-up routes whose target chain is not a selected source chain", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({ sourceChainIds: [42161], destinationChainId: 59144 }),
        steps: [
          nativeRouteStep({
            type: "gas_top_up",
            sourceChainId: 59144,
            destinationChainId: 8453,
            quote: normalizedQuote({
              chainId: 59144,
              sellToken: "native",
              sellSymbol: "ETH",
              buyToken: "native",
              buySymbol: "ETH",
              sellAmountHuman: "0.001",
              agentWalletQuoteId: "quote-bad-gas-top-up",
            }),
          }),
        ],
      }), 1_500)
    ).toThrow("Native gas top-up target chain must be selected by policy");
  });

  it("rejects native surplus bridges that do not route to the policy destination chain", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({ sourceChainIds: [42161, 8453], destinationChainId: 59144 }),
        steps: [
          nativeRouteStep({
            type: "native_bridge",
            sourceChainId: 42161,
            destinationChainId: 8453,
            quote: normalizedQuote({
              chainId: 42161,
              sellToken: "native",
              sellSymbol: "ETH",
              buyToken: "native",
              buySymbol: "ETH",
              sellAmountHuman: "0.001",
              agentWalletQuoteId: "quote-bad-native-bridge",
            }),
          }),
        ],
      }), 1_500)
    ).toThrow("Native surplus bridge destination chain must match the policy destination chain");
  });

  it("rejects native routes whose raw quote amount does not match the human route amount", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({ sourceChainIds: [1, 10], destinationChainId: 1 }),
        steps: [
          nativeRouteStep({
            quote: normalizedQuote({
              chainId: 1,
              sellToken: "native",
              sellSymbol: "ETH",
              buyToken: "native",
              buySymbol: "ETH",
              sellAmountHuman: "0.001",
              sellAmountRaw: 999n,
              agentWalletQuoteId: "quote-bad-native-raw",
            }),
          }),
        ],
      }), 1_500)
    ).toThrow("Native route quote raw amount must match the route amount");
  });

  it("rejects duplicate Agent Wallet quote ids", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        steps: [
          swapStep({ quote: normalizedQuote({ agentWalletQuoteId: "quote-1" }) }),
          swapStep({ quote: normalizedQuote({ agentWalletQuoteId: "quote-1" }) }),
        ],
      }), 1_500)
    ).toThrow("Executable quote id must be unique inside a sweep plan");
  });

  it("rejects duplicate token assets even when quote ids differ", () => {
    expect(() => validateExecutableSweepPlan(sweepPlan({
      steps: [
        swapStep({ quote: normalizedQuote({ agentWalletQuoteId: "quote-1" }) }),
        swapStep({ quote: normalizedQuote({ agentWalletQuoteId: "quote-2" }) }),
      ],
    }), 1_500)).toThrow("duplicate token asset steps");
  });

  it("rejects duplicate gas top-up targets", () => {
    expect(() => validateExecutableSweepPlan(sweepPlan({
      policy: sweepPolicy({ sourceChainIds: [1, 10], destinationChainId: 1 }),
      steps: [
        nativeRouteStep({ quote: normalizedQuote({
          chainId: 1,
          sellToken: "native",
          sellSymbol: "ETH",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: nativeRaw("0.001"),
          sellAmountHuman: "0.001",
          agentWalletQuoteId: "quote-gas-1",
        }) }),
        nativeRouteStep({ quote: normalizedQuote({
          chainId: 1,
          sellToken: "native",
          sellSymbol: "ETH",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: nativeRaw("0.001"),
          sellAmountHuman: "0.001",
          agentWalletQuoteId: "quote-gas-2",
        }) }),
      ],
    }), 1_500)).toThrow("duplicate native gas top-up targets");
  });

  it("rejects duplicate native bridge sources", () => {
    const bridge = (quoteId: string) => nativeRouteStep({
      type: "native_bridge",
      sourceChainId: 10,
      destinationChainId: 1,
      quote: normalizedQuote({
        chainId: 10,
        sellToken: "native",
        sellSymbol: "ETH",
        buyToken: "native",
        buySymbol: "ETH",
        sellAmountRaw: nativeRaw("0.001"),
        sellAmountHuman: "0.001",
        agentWalletQuoteId: quoteId,
      }),
    });
    expect(() => validateExecutableSweepPlan(sweepPlan({
      policy: sweepPolicy({ sourceChainIds: [10], destinationChainId: 1 }),
      steps: [bridge("quote-bridge-1"), bridge("quote-bridge-2")],
    }), 1_500)).toThrow("duplicate native bridge sources");
  });

  it("rejects Agent Wallet quote ids that could be parsed as CLI flags", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        steps: [
          swapStep({ quote: normalizedQuote({ agentWalletQuoteId: "--help" }) }),
        ],
      }), 1_500)
    ).toThrow("Executable quote id is not safe to submit");
  });

  it("rejects executable quotes that carry a raw approval spender", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        steps: [
          swapStep({
            quote: normalizedQuote({
              requiresApproval: true,
              spender: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            }),
          }),
        ],
      }), 1_500)
    ).toThrow("raw transaction calldata");
  });

  it("accepts plans whose aggregate value exceeds the deprecated total sweep cap", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({ maxTotalSweepUsd: "1.00" }),
        steps: [
          swapStep({
            balance: dustBalance({ usdValue: "2.10" }),
            quote: normalizedQuote(),
          }),
        ],
      }), 1_500)
    ).not.toThrow();
  });

  it("rejects tampered plans that exceed the policy fee cap", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({ maxGasAndFeesUsd: "0.01" }),
        steps: [
          swapStep({
            quote: normalizedQuote({ estimatedFeesUsd: "0.09" }),
          }),
        ],
      }), 1_500)
    ).toThrow("Executable step exceeds the policy per-operation gas and fee USD cap");
  });

  it("rejects a zero-net step even when its fee stays inside the cap", () => {
    expect(() =>
      validateExecutableSweepPlan(sweepPlan({
        policy: sweepPolicy({ minNetProfitUsd: "0" }),
        steps: [
          swapStep({
            balance: dustBalance({ usdValue: "0.09" }),
            quote: normalizedQuote({ estimatedFeesUsd: "0.09" }),
          }),
        ],
      }), 1_500)
    ).toThrow("Executable step has no positive net value after estimated fees");
  });

  it("classifies batch fee USD cap violations as fee_cap", () => {
    const plan = sweepPlan({
      policy: sweepPolicy({
        maxTotalFeesUsd: "0.10",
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
        ],
      }),
      steps: [
        swapStep({
          quote: normalizedQuote({ agentWalletQuoteId: "quote-1", estimatedFeesUsd: "0.06" }),
        }),
        swapStep({
          balance: dustBalance({ token: tokenB, symbol: "DAI" }),
          quote: normalizedQuote({
            agentWalletQuoteId: "quote-2",
            sellToken: tokenB,
            sellSymbol: "DAI",
            estimatedFeesUsd: "0.06",
          }),
        }),
      ],
    });

    expect(() => validateExecutableSweepPlan(plan, 1_500)).toThrow(expect.objectContaining({
      code: "EXECUTION_FAILED",
      message: "Executable plan exceeds the policy batch fee USD cap",
      details: expect.objectContaining({ check: "fee_cap" }),
    }));
  });

  it("rejects swapping an ERC-20 destination token onto itself on the destination chain", () => {
    const plan = sweepPlan({
      policy: sweepPolicy({
        destinationChainId: 1,
        destinationAsset: tokenA,
        destinationSymbol: "USDC",
      }),
      steps: [
        swapStep({
          quote: normalizedQuote({
            buyToken: tokenA,
            buySymbol: "USDC",
          }),
        }),
      ],
    });

    expect(() => validateExecutableSweepPlan(plan, 1_500)).toThrow(expect.objectContaining({
      code: "EXECUTION_FAILED",
      details: expect.objectContaining({ check: "route" }),
    }));
  });

  it("rejects native surplus bridges when destinationAsset is an ERC-20 token", () => {
    const plan = sweepPlan({
      policy: sweepPolicy({
        sourceChainIds: [1, 10],
        destinationChainId: 10,
        destinationAsset: tokenB,
        destinationSymbol: "DAI",
      }),
      steps: [
        nativeRouteStep({
          type: "native_bridge",
          sourceChainId: 1,
          destinationChainId: 10,
        }),
      ],
    });

    expect(() => validateExecutableSweepPlan(plan, 1_500)).toThrow(expect.objectContaining({
      code: "EXECUTION_FAILED",
      details: expect.objectContaining({ check: "route" }),
    }));
  });

  it("rejects out-of-scope, duplicate, or gas-top-up-conflicting localGasSufficiencyChainIds", () => {
    const outOfScope = sweepPlan({
      localGasSufficiencyChainIds: [59144],
    });
    expect(() => validateExecutableSweepPlan(outOfScope, 1_500)).toThrow(expect.objectContaining({
      code: "EXECUTION_FAILED",
    }));

    const duplicate = sweepPlan({
      policy: sweepPolicy({ sourceChainIds: [1] }),
      localGasSufficiencyChainIds: [1, 1],
    });
    expect(() => validateExecutableSweepPlan(duplicate, 1_500)).toThrow(expect.objectContaining({
      code: "EXECUTION_FAILED",
    }));

    const conflictingTopUp = sweepPlan({
      policy: sweepPolicy({
        sourceChainIds: [1, 10],
        nativeGasFundingChainIds: [1, 10],
        destinationChainId: 1,
      }),
      localGasSufficiencyChainIds: [10],
      steps: [
        nativeRouteStep({
          type: "gas_top_up",
          sourceChainId: 1,
          destinationChainId: 10,
        }),
        swapStep({
          chainId: 10,
          balance: dustBalance({ chainId: 10 }),
          quote: normalizedQuote({ chainId: 10 }),
        }),
      ],
    });
    expect(() => validateExecutableSweepPlan(conflictingTopUp, 1_500)).toThrow(expect.objectContaining({
      code: "EXECUTION_FAILED",
    }));
  });
});

function sweepPlan(overrides: Partial<SweepPlan> = {}): SweepPlan {
  return {
    policy: sweepPolicy(),
    steps: [swapStep()],
    skipped: [],
    expectedDestinationAmountRaw: 1n,
    expectedNetProfitUsd: "1.00",
    ...overrides,
  };
}

function sourceNativeConsolidationPlan(): SweepPlan {
  const firstBalance = dustBalance({ chainId: 10, token: tokenA, usdValue: "2.10" });
  const secondBalance = dustBalance({
    chainId: 10,
    token: tokenB,
    balanceRaw: 200n,
    humanAmount: "0.0002",
    usdValue: "2.20",
  });
  return sweepPlan({
    policy: sweepPolicy({
      sourceChainIds: [10],
      nativeGasFundingChainIds: [10, 8453],
      destinationChainId: 8453,
      maxTotalSweepUsd: "4.30",
      tokenPermissions: [
        {
          chainId: 10,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "2.10",
        },
        {
          chainId: 10,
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
        chainId: 10,
        balance: firstBalance,
        quote: normalizedQuote({
          chainId: 10,
          sellToken: tokenA,
          sellAmountRaw: 100n,
          sellAmountHuman: firstBalance.humanAmount,
          minBuyAmountRaw: 100n,
          valueRaw: 101n,
          agentWalletQuoteId: "consolidation-swap-1",
        }),
      },
      {
        type: "swap",
        routeRole: "source_native_consolidation",
        chainId: 10,
        balance: secondBalance,
        quote: normalizedQuote({
          chainId: 10,
          sellToken: tokenB,
          sellAmountRaw: 200n,
          sellAmountHuman: secondBalance.humanAmount,
          minBuyAmountRaw: 200n,
          valueRaw: 202n,
          agentWalletQuoteId: "consolidation-swap-2",
        }),
      },
      {
        type: "native_bridge",
        routeRole: "source_native_consolidation",
        sourceChainId: 10,
        destinationChainId: 8453,
        fromSymbol: "ETH",
        toSymbol: "ETH",
        amountHuman: "0.0000000000000003",
        estimatedUsdValue: "4.12",
        quote: normalizedQuote({
          chainId: 10,
          sellToken: "native",
          sellSymbol: "ETH",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: 300n,
          sellAmountHuman: "0.0000000000000003",
          minBuyAmountRaw: 280n,
          valueRaw: 290n,
          estimatedFeesUsd: "0.05",
          agentWalletQuoteId: "consolidation-bridge",
        }),
      },
    ],
    expectedDestinationAmountRaw: 290n,
    expectedNetProfitUsd: "4.07",
  });
}

function perChainNativePlan(): SweepPlan {
  const lineaBalance = dustBalance({
    chainId: 59144,
    token: tokenA,
    balanceRaw: 100n,
    humanAmount: "0.0001",
    usdValue: "2.10",
  });
  const polygonBalance = dustBalance({
    chainId: 137,
    token: tokenB,
    balanceRaw: 200n,
    humanAmount: "0.0002",
    usdValue: "2.20",
  });

  return sweepPlan({
    policy: sweepPolicy({
      sweepMode: "per-chain-native",
      sourceChainIds: [59144, 137],
      nativeGasFundingChainIds: [59144, 137],
      maxTotalSweepUsd: "5",
      tokenPermissions: [
        {
          chainId: 59144,
          token: tokenA,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 100n,
          maxUsdValue: "2.10",
        },
        {
          chainId: 137,
          token: tokenB,
          symbol: "USDC",
          decimals: 6,
          maxAmountRaw: 200n,
          maxUsdValue: "2.20",
        },
      ],
    }),
    steps: [
      swapStep({
        chainId: 59144,
        balance: lineaBalance,
        quote: normalizedQuote({
          chainId: 59144,
          sellToken: tokenA,
          sellAmountRaw: 100n,
          sellAmountHuman: lineaBalance.humanAmount,
          buyToken: "native",
          buySymbol: "ETH",
          agentWalletQuoteId: "linea-per-chain-native",
        }),
      }),
      swapStep({
        chainId: 137,
        balance: polygonBalance,
        quote: normalizedQuote({
          chainId: 137,
          sellToken: tokenB,
          sellAmountRaw: 200n,
          sellAmountHuman: polygonBalance.humanAmount,
          buyToken: "native",
          buySymbol: "POL",
          agentWalletQuoteId: "polygon-per-chain-native",
        }),
      }),
    ],
    expectedNetProfitUsd: "4.12",
  });
}

function sweepPolicy(overrides: Record<string, unknown> = {}): SweepPolicy {
  const common = {
    userAccount,
    recipient: userAccount,
    sourceChainIds: [1],
    nativeGasFundingChainIds: [1],
    tokenPermissions: [{
      chainId: 1,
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
  if (overrides["sweepMode"] === "per-chain-native") {
    const {
      destinationChainId: _destinationChainId,
      destinationAsset: _destinationAsset,
      destinationSymbol: _destinationSymbol,
      ...safeOverrides
    } = overrides;
    return {
      ...common,
      ...safeOverrides,
      sweepMode: "per-chain-native",
    } as SweepPolicy;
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

function swapStep(overrides: Partial<SweepPlan["steps"][number]> = {}): SweepPlan["steps"][number] {
  return {
    type: "swap",
    chainId: 1,
    balance: dustBalance(),
    quote: normalizedQuote(),
    ...overrides,
  } as SweepPlan["steps"][number];
}

function nativeRouteStep(
  overrides: Partial<Extract<SweepPlan["steps"][number], { type: "gas_top_up" | "native_bridge" }>> = {},
): Extract<SweepPlan["steps"][number], { type: "gas_top_up" | "native_bridge" }> {
  return {
    type: "gas_top_up",
    sourceChainId: 1,
    destinationChainId: 10,
    fromSymbol: "ETH",
    toSymbol: "ETH",
    amountHuman: "0.001",
    estimatedUsdValue: "2",
    quote: normalizedQuote({
      chainId: 1,
      sellToken: "native",
      sellSymbol: "ETH",
      buyToken: "native",
      buySymbol: "ETH",
      sellAmountRaw: nativeRaw("0.001"),
      sellAmountHuman: "0.001",
    }),
    ...overrides,
  };
}

function nativeRaw(amountHuman: string): bigint {
  const [integerPart = "0", fractionPart = ""] = amountHuman.split(".", 2);
  return BigInt(`${integerPart}${fractionPart.slice(0, 18).padEnd(18, "0")}`);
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

function validQuoteSelection(): NonNullable<NormalizedQuote["selection"]> {
  return {
    mode: "all-quotes",
    candidateCount: 6,
    selectedIndex: 0,
    candidateSetHash: "a".repeat(64),
    selectedRouteHash: "b".repeat(64),
    appliedStrategy: ["cost", "speed"],
  };
}

function validNativeGasEconomics(): NonNullable<NormalizedQuote["gasEconomics"]> {
  return {
    paymentMode: "native",
    gasSponsored: false,
    gasIncluded: false,
    gasIncluded7702: false,
    sourceAssetHash: "c".repeat(64),
    totalSourceAmountRaw: "100",
    swapSourceAmountRaw: "100",
    feeUsdCoverage: "complete",
    serviceFeeUsd: "0.08",
    gaslessRelayFeeUsd: "0",
    networkFee: {
      amount: "0.00001",
      symbol: "ETH",
      usd: "0.01",
    },
  };
}

function validGaslessEconomics(): NonNullable<NormalizedQuote["gasEconomics"]> {
  return {
    paymentMode: "gasless-relay",
    gasSponsored: false,
    gasIncluded: true,
    gasIncluded7702: true,
    sourceAssetHash: "c".repeat(64),
    totalSourceAmountRaw: "100",
    swapSourceAmountRaw: "90",
    feeUsdCoverage: "complete",
    serviceFeeUsd: "0.08",
    gaslessRelayFeeUsd: "0.01",
    serviceFeeToken: {
      chainId: 1,
      symbol: "USDC",
      decimals: 2,
      amountRaw: "8",
      amount: "0.08",
      usd: "0.08",
      assetHash: "c".repeat(64),
    },
    feeToken: {
      chainId: 1,
      symbol: "USDC",
      decimals: 2,
      amountRaw: "10",
      amount: "0.1",
      usd: "0.01",
      assetHash: "c".repeat(64),
    },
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
