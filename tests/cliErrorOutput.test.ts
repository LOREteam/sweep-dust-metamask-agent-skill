import { describe, expect, it } from "vitest";

import { formatCliError, formatCliErrorJson } from "../src/cli/errorOutput.js";
import { SweepDustError } from "../src/domain/errors.js";

describe("formatCliError", () => {
  it("returns SweepDustError codes without leaking details", () => {
    const output = formatCliError(
      new SweepDustError(
        "Agent Wallet command failed: private key hunter2",
        "AGENT_WALLET_COMMAND_FAILED",
        {
          stdout: "mnemonic alpha beta gamma",
          stderr: "password hunter2",
          field: "agentWallet",
        },
      ),
    );

    const serialized = JSON.stringify(output);
    expect(output).toEqual({
      ok: false,
      code: "AGENT_WALLET_COMMAND_FAILED",
      error: "AGENT_WALLET_COMMAND_FAILED failed with sensitive details redacted",
    });
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("mnemonic");
    expect(serialized).not.toContain("private key");
    expect(serialized).not.toContain("agentWallet");
  });

  it("redacts secret-like generic error messages", () => {
    const output = formatCliError(new Error("unexpected mnemonic alpha hunter2"));

    expect(output).toEqual({
      ok: false,
      code: "INTERNAL_ERROR",
      error: "Internal error with sensitive details redacted",
    });
  });

  it("redacts credential-shaped generic error messages", () => {
    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.signature";
    const output = formatCliError(
      new Error(
        `provider failed with ${["s", "k", "_live_", "1234567890abcdef"].join("")} ${jwt} 0x${"a".repeat(64)}`,
      ),
    );

    const serialized = JSON.stringify(output);
    expect(output).toEqual({
      ok: false,
      code: "INTERNAL_ERROR",
      error: "Internal error with sensitive details redacted",
    });
    expect(serialized).not.toContain("sk_live");
    expect(serialized).not.toContain("eyJhbGci");
    expect(serialized).not.toContain("aaaaaaaa");
  });

  it("preserves non-sensitive SweepDustError messages but never emits structured details", () => {
    const output = formatCliError(
      new SweepDustError("Unsupported chain id", "INVARIANT_FAILED", {
        field: "sourceChainIds",
        value: 1,
      }),
    );

    expect(output).toEqual({
      ok: false,
      code: "INVARIANT_FAILED",
      error: "Unsupported chain id",
    });
    expect(output).not.toHaveProperty("field");
    expect(output).not.toHaveProperty("value");
  });

  it("formats non-sensitive generic and unknown errors without details", () => {
    expect(formatCliError(new Error("plain failure"))).toEqual({
      ok: false,
      code: "INTERNAL_ERROR",
      error: "plain failure",
    });
    expect(formatCliError("plain string failure")).toEqual({
      ok: false,
      code: "INTERNAL_ERROR",
      error: "plain string failure",
    });
  });

  it("serializes CLI errors as JSON instead of object string coercion", () => {
    const output = formatCliErrorJson(new SweepDustError("Unsupported chain id", "INVARIANT_FAILED"));

    expect(output).toContain('"ok": false');
    expect(output).toContain('"code": "INVARIANT_FAILED"');
    expect(output).not.toContain("[object Object]");
    expect(JSON.parse(output)).toEqual({
      ok: false,
      code: "INVARIANT_FAILED",
      error: "Unsupported chain id",
    });
  });

  it("redacts Agent Wallet prose identifiers while preserving safe BYOK terminal unlock guidance", () => {
    for (const leaky of [
      "Quote id quote-private-123 failed",
      "Polling poll-private-123 stalled",
      "Approve request req-private-123 rejected",
    ]) {
      const formatted = formatCliError(new SweepDustError(leaky, "AGENT_WALLET_COMMAND_FAILED"));
      expect(formatted).toEqual({
        ok: false,
        code: "AGENT_WALLET_COMMAND_FAILED",
        error: "AGENT_WALLET_COMMAND_FAILED failed with sensitive details redacted",
      });
    }

    const safeMessage =
      "Encrypted BYOK execution requires local runtime unlock. Run this execute command directly in your terminal to unlock locally.";
    expect(formatCliError(new SweepDustError(safeMessage, "AGENT_WALLET_NOT_READY"))).toEqual({
      ok: false,
      code: "AGENT_WALLET_NOT_READY",
      error: safeMessage,
    });
  });
});
