import { describe, expect, it } from "vitest";

import {
  containsAgentWalletIdentifierText,
  containsUnsafeLogText,
} from "../src/security/redaction.js";

describe("containsUnsafeLogText", () => {
  it("detects credential assignment strings without flagging ordinary token wording", () => {
    expect(containsUnsafeLogText("provider failed with token=live-provider-token")).toBe(true);
    expect(containsUnsafeLogText("provider failed with api token: live-provider-token")).toBe(true);
    expect(containsUnsafeLogText("provider failed with Authorization: Bearer live-provider-token")).toBe(true);
    expect(containsUnsafeLogText("Token registry loaded")).toBe(false);
    expect(containsUnsafeLogText("requestId=req-private-123")).toBe(true);
  });

  it("detects wallet-address-shaped text in unsafe logs", () => {
    expect(containsUnsafeLogText("wallet 0x1111111111111111111111111111111111111111")).toBe(true);
  });

  it("detects local Preview session tokens as unsafe log text", () => {
    expect(containsUnsafeLogText(
      "Preview session preview_abcdefghijklmnopqrstuvwxyzABCDEFGH1234567890 must stay local",
    )).toBe(true);
  });
});

describe("containsAgentWalletIdentifierText", () => {
  it("detects bounded quote, polling, and request identifiers without flagging ordinary status text", () => {
    expect(containsAgentWalletIdentifierText("Approve request req-private-123")).toBe(true);
    expect(containsAgentWalletIdentifierText("Quote id quote-private-123 is pending")).toBe(true);
    expect(containsAgentWalletIdentifierText("Polling poll-private-123 continues")).toBe(true);
    expect(containsAgentWalletIdentifierText("requestId=req-private-123")).toBe(true);
    expect(containsAgentWalletIdentifierText("request_id: req-private-123")).toBe(true);
    expect(containsAgentWalletIdentifierText("Agent Wallet request is pending")).toBe(false);
  });
});
