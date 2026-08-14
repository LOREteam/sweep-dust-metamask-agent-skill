import "./loadDotenv.js";

import { createConfiguredAgentWalletAdapter } from "./agentWallet/agentWalletFactory.js";
import { formatCliError } from "./cli/errorOutput.js";
import {
  inspectAgentWalletAddressAlignment,
  type AgentWalletTestWalletSelectorGateway,
} from "./cli/selectAgentWalletTestWallet.js";
import { SweepDustError } from "./domain/errors.js";
import type { HexAddress } from "./domain/types.js";

const addressPattern = /^0x[0-9a-fA-F]{40}$/;

try {
  const [targetAddress] = process.argv.slice(2);
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write([
      "Usage: npm.cmd run operator:agent-wallet:match-address -- <address>",
      "",
      "Compares an operator-provided address with the listed and active Agent Wallet.",
      "Prints only booleans and never changes wallet selection.",
      "",
    ].join("\n"));
  } else if (!targetAddress || process.argv.length !== 3 || !addressPattern.test(targetAddress)) {
    throw new SweepDustError("Expected one valid EVM address", "INVARIANT_FAILED", {
      field: "address",
    });
  } else {
    const agentWallet = createConfiguredAgentWalletAdapter({ env: process.env });
    if (!isWalletInspectionGateway(agentWallet)) {
      throw new SweepDustError("Configured Agent Wallet adapter cannot inspect wallets", "AGENT_WALLET_NOT_READY", {
        adapter: process.env["SWEEP_DUST_AGENT_WALLET_ADAPTER"] ?? "cli",
      });
    }
    const report = await inspectAgentWalletAddressAlignment({
      targetAddress: targetAddress as HexAddress,
      agentWallet,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = report.targetActive ? 0 : 1;
  }
} catch (error) {
  process.stdout.write(`${JSON.stringify(formatCliError(error), null, 2)}\n`);
  process.exitCode = 1;
}

function isWalletInspectionGateway(value: unknown): value is Pick<AgentWalletTestWalletSelectorGateway, "walletAddress" | "walletList"> {
  const candidate = value as Partial<AgentWalletTestWalletSelectorGateway>;
  return typeof candidate.walletAddress === "function" && typeof candidate.walletList === "function";
}
