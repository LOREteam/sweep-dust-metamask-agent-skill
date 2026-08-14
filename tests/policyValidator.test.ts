import { describe, expect, it } from "vitest";

import { SweepDustError } from "../src/domain/errors.js";
import { SUPPORTED_CHAINS } from "../src/config/chains.js";
import type {
  DustBalance,
  HexAddress,
  NormalizedUserSweepRequest,
  TokenPermission,
} from "../src/domain/types.js";
import { buildPolicy } from "../src/policy/policyBuilder.js";
import {
  assertPolicyActive,
  assertPolicyAllowsBalance,
} from "../src/policy/policyValidator.js";

const userAccount = "0x1111111111111111111111111111111111111111" as HexAddress;
const tokenA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as HexAddress;
const tokenB = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress;

describe("policy builder and validator", () => {
  it("rejects missing sweepMode instead of falling back to a hidden destination mode", () => {
    const { sweepMode: _sweepMode, ...legacyRequest } = sweepRequest();

    expect(() => buildPolicy(legacyRequest as NormalizedUserSweepRequest, [], 1_000)).toThrow(
      expect.objectContaining({
        code: "INVARIANT_FAILED",
        details: { field: "sweepMode" },
      }),
    );
  });

  it("builds a policy that allows an included dust token", () => {
    const request = sweepRequest({ maxDustUsdPerToken: "5" });
    const balance = dustBalance({ token: tokenA, usdValue: "4.50", balanceRaw: 123n });
    const policy = buildPolicy(request, [balance], 1_000);

    expect(policy).toMatchObject({
      userAccount,
      recipient: userAccount,
      sourceChainIds: [1, 10],
      destinationChainId: 8453,
      destinationAsset: "native",
      destinationSymbol: "ETH",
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
    });
    expect(policy.tokenPermissions).toEqual([
      {
        chainId: balance.chainId,
        token: balance.token,
        symbol: balance.symbol,
        decimals: balance.decimals,
        maxAmountRaw: balance.balanceRaw,
        maxUsdValue: balance.usdValue,
      },
    ]);

  expect(() => assertPolicyActive(policy, 1_500)).not.toThrow();
  expect(() => assertPolicyAllowsBalance(policy, policy.tokenPermissions[0]!)).not.toThrow();
  });

  it.each(SUPPORTED_CHAINS.filter((chain) => chain.executionSafe).map((chain) => [
    chain.name,
    chain.chainId,
    chain.nativeTokenSymbol,
  ] as const))(
    "builds an explicit single-destination policy for %s without hidden destination defaults",
    (_name, chainId, nativeSymbol) => {
      const policy = buildPolicy(
        sweepRequest({
          destinationChainId: chainId,
          destinationSymbol: nativeSymbol,
          sourceChainIds: [1, 10],
          nativeGasFundingChainIds: [42161],
        }),
        [],
        1_000,
      );

      expect(policy).toMatchObject({
        sweepMode: "single-destination",
        destinationChainId: chainId,
        destinationAsset: "native",
        destinationSymbol: nativeSymbol,
      });
      expect(policy.nativeGasFundingChainIds).toEqual(Array.from(new Set([chainId, 1, 10, 42161])));
    },
  );

  it("builds per-chain-native policy without destination fields or destination gas funding", () => {
    const policy = buildPolicy(
      sweepRequest({
        sweepMode: "per-chain-native",
        sourceChainIds: [59144, 137],
        nativeGasFundingChainIds: [10],
        destinationChainId: 8453,
        destinationAsset: "native",
        destinationSymbol: "ETH",
      }),
      [],
      1_000,
    );

    expect(policy).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: [59144, 137],
      nativeGasFundingChainIds: [59144, 137, 10],
    });
    expect(policy).not.toHaveProperty("destinationChainId");
    expect(policy).not.toHaveProperty("destinationAsset");
    expect(policy).not.toHaveProperty("destinationSymbol");
  });

  it("ignores stale per-chain-native destination fields before deriving gas funding chains", () => {
    const staleRequest = {
      ...sweepRequest({
        sourceChainIds: [59144, 137],
        nativeGasFundingChainIds: [10],
      }),
      sweepMode: "per-chain-native",
      destinationChainId: 8453,
      destinationAsset: "native",
      destinationSymbol: "ETH",
    } as NormalizedUserSweepRequest & {
      destinationChainId: number;
      destinationAsset: "native";
      destinationSymbol: string;
    };

    const policy = buildPolicy(staleRequest, [], 1_000);

    expect(policy).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: [59144, 137],
      nativeGasFundingChainIds: [59144, 137, 10],
    });
    expect(policy.nativeGasFundingChainIds).not.toContain(8453);
    expect(policy).not.toHaveProperty("destinationChainId");
    expect(policy).not.toHaveProperty("destinationAsset");
    expect(policy).not.toHaveProperty("destinationSymbol");
  });

  it("throws POLICY_EXPIRED for expired policies", () => {
    const policy = buildPolicy(sweepRequest({ expiryUnixSeconds: 2_000 }), [], 1_000);

    expect(() => assertPolicyActive(policy, 2_001)).toThrow(SweepDustError);
    expect(() => assertPolicyActive(policy, 2_001)).toThrow(
      expect.objectContaining({ code: "POLICY_EXPIRED" }),
    );
  });

  it("includes 4.9999 but excludes 5.0001 when maxDustUsdPerToken is 5", () => {
    const policy = buildPolicy(
      sweepRequest({ maxDustUsdPerToken: "5" }),
      [
        dustBalance({ token: tokenA, usdValue: "4.9999", balanceRaw: 49999n }),
        dustBalance({ token: tokenB, usdValue: "5.0001", balanceRaw: 50001n }),
      ],
      1_000,
    );

    expect(policy.tokenPermissions.map((permission) => permission.token)).toEqual([tokenA]);

    const tooLargePermission: TokenPermission = {
      ...policy.tokenPermissions[0]!,
      maxAmountRaw: 50000n,
    };
    expect(() => assertPolicyAllowsBalance(policy, tooLargePermission)).toThrow(
      expect.objectContaining({ code: "TOKEN_NOT_ALLOWED" }),
    );
  });

  it("excludes token dust below the configured minimum USD threshold", () => {
    const policy = buildPolicy(
      sweepRequest({ minDustUsdPerToken: "0.50" }),
      [
        dustBalance({ token: tokenA, usdValue: "0.49", balanceRaw: 49n }),
        dustBalance({ token: tokenB, usdValue: "0.50", balanceRaw: 50n }),
      ],
      1_000,
    );

    expect(policy.tokenPermissions.map((permission) => permission.token)).toEqual([tokenB]);
  });

  it("rejects a higher maxUsdValue even when raw amount is allowed", () => {
    const policy = buildPolicy(
      sweepRequest({ maxDustUsdPerToken: "5" }),
      [dustBalance({ token: tokenA, usdValue: "4.99", balanceRaw: 100n })],
      1_000,
    );
    const higherUsdPermission: TokenPermission = {
      ...policy.tokenPermissions[0]!,
      maxAmountRaw: 100n,
      maxUsdValue: "5.00",
    };

    expect(() => assertPolicyAllowsBalance(policy, higherUsdPermission)).toThrow(
      expect.objectContaining({ code: "TOKEN_NOT_ALLOWED" }),
    );
  });

  it("throws when maxDustUsdPerToken is malformed", () => {
    expect(() =>
      buildPolicy(
        sweepRequest({ maxDustUsdPerToken: "1e9" }),
        [dustBalance({ usdValue: "1" })],
        1_000,
      ),
    ).toThrow(expect.objectContaining({ code: "INVARIANT_FAILED" }));
  });

  it("throws when balance usdValue is malformed", () => {
    expect(() =>
      buildPolicy(
        sweepRequest({ maxDustUsdPerToken: "5" }),
        [dustBalance({ usdValue: "1." })],
        1_000,
      ),
    ).toThrow(expect.objectContaining({ code: "INVARIANT_FAILED" }));
  });

  it("treats 5.0 and 5.00 as equal for policy boundaries", () => {
    const policy = buildPolicy(
      sweepRequest({ maxDustUsdPerToken: "5.0" }),
      [dustBalance({ token: tokenA, usdValue: "5.00" })],
      1_000,
    );

    expect(policy.tokenPermissions.map((permission) => permission.token)).toEqual([tokenA]);
  });

  it("does not grant token permissions for placeholder unknown balances", () => {
    const policy = buildPolicy(
      sweepRequest({ maxDustUsdPerToken: "5" }),
      [dustBalance({ token: tokenA, balanceRaw: 0n, decimals: 0, usdValue: "0.10" })],
      1_000,
    );

    expect(policy.tokenPermissions).toEqual([]);
  });

  it("matches token addresses case-insensitively", () => {
    const upperToken = tokenA.toUpperCase() as HexAddress;
    const policy = buildPolicy(
      sweepRequest({ maxDustUsdPerToken: "5" }),
      [dustBalance({ token: tokenA, usdValue: "4", balanceRaw: 100n })],
      1_000,
    );
    const requested: TokenPermission = {
      ...policy.tokenPermissions[0]!,
      token: upperToken,
    };

    expect(() => assertPolicyAllowsBalance(policy, requested)).not.toThrow();
  });
});

function sweepRequest(
  overrides: Record<string, unknown> = {},
): NormalizedUserSweepRequest {
  const common = {
    userAccount,
    sourceChainIds: [1, 10],
    maxDustUsdPerToken: "5",
    minNetProfitUsd: "1",
    maxTotalSweepUsd: "25",
    maxGasAndFeesUsd: "2",
    expiryUnixSeconds: 2_000,
    bridgingAllowed: false,
    riskMode: "safe-only",
  };
  if (overrides["sweepMode"] === "per-chain-native") {
    const {
      destinationChainId: _destinationChainId,
      destinationAsset: _destinationAsset,
      destinationSymbol: _destinationSymbol,
      sweepMode: _sweepMode,
      ...safeOverrides
    } = overrides;
    return { ...common, ...safeOverrides, sweepMode: "per-chain-native" } as NormalizedUserSweepRequest;
  }
  return {
    ...common,
    destinationChainId: 8453,
    destinationAsset: "native",
    destinationSymbol: "ETH",
    ...overrides,
    sweepMode: (overrides["sweepMode"] as "single-destination" | undefined) ?? "single-destination",
  } as NormalizedUserSweepRequest;
}

function dustBalance(overrides: Partial<DustBalance> = {}): DustBalance {
  return {
    chainId: 1,
    token: tokenA,
    symbol: "USDC",
    decimals: 6,
    balanceRaw: 100n,
    humanAmount: "0.0001",
    usdValue: "1",
    isDust: true,
    ...overrides,
  };
}
