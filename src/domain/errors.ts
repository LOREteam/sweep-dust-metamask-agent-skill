export type SweepDustErrorCode =
  | "INVARIANT_FAILED"
  | "AGENT_WALLET_UNAVAILABLE"
  | "AGENT_WALLET_COMMAND_FAILED"
  | "AGENT_WALLET_PARSE_FAILED"
  | "AGENT_WALLET_NOT_READY"
  | "API_TOKEN_INVALID"
  | "ORIGIN_NOT_ALLOWED"
  | "RATE_LIMITED"
  | "ACTIVE_JOB_EXISTS"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "PREVIEW_INTENT_REQUIRED"
  | "PREVIEW_INTENT_INVALID"
  | "PREVIEW_INTENT_EXPIRED"
  | "PREVIEW_INTENT_REPLAYED"
  | "RECOVERY_NOT_POSSIBLE"
  | "SUBMISSION_STATE_UNKNOWN"
  | "STALE_JOB_CANCEL_NOT_ALLOWED"
  | "NO_EXECUTABLE_STEPS"
  | "POLICY_NOT_ACTIVE"
  | "POLICY_EXPIRED"
  | "TOKEN_NOT_ALLOWED"
  | "EXECUTION_FAILED";

export class SweepDustError extends Error {
  constructor(
    message: string,
    readonly code: SweepDustErrorCode,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "SweepDustError";
  }
}

export function invariant(
  condition: unknown,
  message: string,
  code: SweepDustErrorCode = "INVARIANT_FAILED",
): asserts condition {
  if (!condition) {
    throw new SweepDustError(message, code);
  }
}
