import "./loadDotenv.js";

import { createConfiguredAgentWalletAdapter } from "./agentWallet/agentWalletFactory.js";
import { SweepDustError } from "./domain/errors.js";
import {
  buildChainSurfaceAuditReport,
  chainSurfaceAuditFailureReport,
  formatChainSurfaceAuditSummaryOnlyReport,
  type ChainSurfaceAgentWallet,
} from "./cli/chainSurfaceAudit.js";

try {
  const agentWallet = createConfiguredAgentWalletAdapter({ env: process.env });
  if (!hasChainSurface(agentWallet)) {
    throw new SweepDustError("Configured Agent Wallet adapter does not expose chain discovery", "AGENT_WALLET_NOT_READY", {
      adapter: process.env["SWEEP_DUST_AGENT_WALLET_ADAPTER"] ?? "cli",
    });
  }
  const report = await buildChainSurfaceAuditReport({
    agentWallet,
  });
  const output = process.argv.includes("--summary-only")
    ? formatChainSurfaceAuditSummaryOnlyReport(report)
    : report;
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
} catch (error) {
  const report = chainSurfaceAuditFailureReport(error);
  const output = process.argv.includes("--summary-only")
    ? formatChainSurfaceAuditSummaryOnlyReport(report)
    : report;
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  process.exitCode = 1;
}

function hasChainSurface(value: unknown): value is ChainSurfaceAgentWallet {
  return typeof (value as { chainsList?: unknown }).chainsList === "function";
}
