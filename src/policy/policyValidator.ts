import { SweepDustError } from "../domain/errors.js";
import type { SweepPolicy, TokenPermission } from "../domain/types.js";
import { compareDecimalStrings } from "../planner/profitability.js";

export function assertPolicyActive(
  policy: SweepPolicy,
  nowUnixSeconds: number,
): void {
  if (nowUnixSeconds < policy.expiry.validAfterUnixSeconds) {
    throw new SweepDustError("Policy is not active yet", "POLICY_NOT_ACTIVE", {
      nowUnixSeconds,
      validAfterUnixSeconds: policy.expiry.validAfterUnixSeconds,
    });
  }

  if (nowUnixSeconds > policy.expiry.validUntilUnixSeconds) {
    throw new SweepDustError("Policy has expired", "POLICY_EXPIRED", {
      nowUnixSeconds,
      validUntilUnixSeconds: policy.expiry.validUntilUnixSeconds,
    });
  }
}

export function assertPolicyAllowsBalance(
  policy: SweepPolicy,
  tokenPermission: TokenPermission,
): void {
  const allowed = policy.tokenPermissions.find(
    (permission) =>
      permission.chainId === tokenPermission.chainId &&
      permission.token.toLowerCase() === tokenPermission.token.toLowerCase(),
  );

  if (!allowed) {
    throw tokenNotAllowed("Token is not allowed by policy", tokenPermission);
  }

  if (tokenPermission.maxAmountRaw > allowed.maxAmountRaw) {
    throw tokenNotAllowed("Token amount exceeds policy allowance", tokenPermission, {
      allowedMaxAmountRaw: allowed.maxAmountRaw.toString(),
    });
  }

  if (compareDecimalStrings(tokenPermission.maxUsdValue, allowed.maxUsdValue) > 0) {
    throw tokenNotAllowed("Token USD value exceeds policy allowance", tokenPermission, {
      allowedMaxUsdValue: allowed.maxUsdValue,
      requestedMaxUsdValue: tokenPermission.maxUsdValue,
    });
  }
}

function tokenNotAllowed(
  message: string,
  tokenPermission: TokenPermission,
  details: Record<string, unknown> = {},
): SweepDustError {
  return new SweepDustError(message, "TOKEN_NOT_ALLOWED", {
    chainId: tokenPermission.chainId,
    token: tokenPermission.token,
    requestedMaxAmountRaw: tokenPermission.maxAmountRaw.toString(),
    requestedMaxUsdValue: tokenPermission.maxUsdValue,
    ...details,
  });
}
