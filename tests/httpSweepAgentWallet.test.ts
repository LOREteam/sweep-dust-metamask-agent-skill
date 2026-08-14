import { describe, expect, it } from "vitest";

import type { AgentWalletHost } from "../src/agentWallet/gateway.js";
import { selectHttpSweepAgentWallet } from "../src/server/httpServer.js";

describe("selectHttpSweepAgentWallet", () => {
  const host = {} as AgentWalletHost;

  it("keeps execute on the uncached host so every submission rechecks the active wallet", () => {
    expect(selectHttpSweepAgentWallet("execute", host)).toBe(host);
  });

  it.each(["dry-run", "quote"] as const)(
    "keeps read-only %s work on the live host so quote account checks cannot be cached",
    (mode) => {
      expect(selectHttpSweepAgentWallet(mode, host)).toBe(host);
    },
  );
});
