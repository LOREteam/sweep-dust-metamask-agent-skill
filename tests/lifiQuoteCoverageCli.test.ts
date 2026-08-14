import { describe, expect, it } from "vitest";

import type { AgentWalletHost } from "../src/agentWallet/gateway.js";
import { SweepDustError } from "../src/domain/errors.js";
import type { BalanceScanner } from "../src/scanner/scanner.js";
import { runLifiQuoteCoverageCli } from "../src/cli/lifiQuoteCoverage.js";

const account = "0x1111111111111111111111111111111111111111" as const;
const token = "0x2222222222222222222222222222222222222222" as const;

describe("LI.FI quote coverage CLI", () => {
  it("requires explicit external route lookup consent before reading the wallet", async () => {
    let walletReads = 0;
    await expect(runLifiQuoteCoverageCli({
      argv: ["--source-chains", "8453", "--destination-chain", "8453"],
      agentWallet: { walletAddress: async () => { walletReads += 1; return account; } } as unknown as AgentWalletHost,
    })).rejects.toMatchObject({ code: "INVARIANT_FAILED" });
    expect(walletReads).toBe(0);
  });

  it("returns redacted quote-only coverage and rejects execute flags", async () => {
    const scanner: BalanceScanner = {
      scan: async () => [{
        chainId: 8453,
        token,
        symbol: "PRIVATE",
        decimals: 6,
        balanceRaw: 1_000_000n,
        humanAmount: "1",
        usdValue: "1",
        isDust: true,
      }],
    };
    const output = await runLifiQuoteCoverageCli({
      argv: [
        "--allow-external-route-lookup",
        "--sweep-mode", "single-destination",
        "--source-chains", "8453",
        "--destination-chain", "8453",
        "--destination-symbol", "ETH",
        "--max-per-token-usd", "25",
      ],
      agentWallet: { walletAddress: async () => account } as unknown as AgentWalletHost,
      scanner,
      fetch: async () => new Response(JSON.stringify({
        action: { fromChainId: 8453, toChainId: 8453 },
        estimate: { toAmount: "10", toAmountMin: "9" },
      }), { status: 200 }),
    });

    expect(output).toMatchObject({
      mode: "lifi-quote-coverage",
      execute: false,
      redacted: true,
      routeAvailableCount: 1,
    });
    expect(JSON.stringify(output)).not.toContain(token);
    expect(JSON.stringify(output)).not.toContain(account);

    await expect(runLifiQuoteCoverageCli({
      argv: [
        "--allow-external-route-lookup",
        "--execute",
        "--sweep-mode", "single-destination",
        "--source-chains", "8453",
        "--destination-chain", "8453",
        "--destination-symbol", "ETH",
      ],
      agentWallet: { walletAddress: async () => account } as unknown as AgentWalletHost,
      scanner,
    })).rejects.toBeInstanceOf(SweepDustError);
  });
});
