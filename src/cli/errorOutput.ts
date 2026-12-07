import { SweepDustError } from "../domain/errors.js";
import {
  containsAgentWalletIdentifierText,
  containsUnsafeLogText,
} from "../security/redaction.js";

export interface CliErrorOutput {
  ok: false;
  code: string;
  error: string;
}

export function formatCliError(error: unknown): CliErrorOutput {
  return {
    ok: false,
    code: error instanceof SweepDustError ? error.code : "INTERNAL_ERROR",
    error: sanitizeCliErrorMessage(error),
  };
}

export function formatCliErrorJson(error: unknown): string {
  return `${JSON.stringify(formatCliError(error), null, 2)}\n`;
}

function sanitizeCliErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!containsUnsafeLogText(message) && !containsAgentWalletIdentifierText(message)) {
    return message;
  }
  if (error instanceof SweepDustError) {
    return `${error.code} failed with sensitive details redacted`;
  }
  return "Internal error with sensitive details redacted";
}
