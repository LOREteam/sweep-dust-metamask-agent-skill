import "./loadDotenv.js";

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { createConfiguredAgentWalletAdapter } from "./agentWallet/agentWalletFactory.js";
import { agentWalletRuntimeEnv } from "./agentWallet/byokRuntimeEnv.js";
import { formatCliError } from "./cli/errorOutput.js";
import { inspectByokProfile } from "./cli/byokProfile.js";
import { SweepDustError } from "./domain/errors.js";

export async function runInspectByokWallet(
  argv = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ exitCode: number; output: string }> {
  if (argv.some((argument) => argument !== "--summary-only")) {
    throw new SweepDustError("Usage: agent-wallet:inspect-byok [--summary-only]", "INVARIANT_FAILED");
  }
  const runtimeEnv = agentWalletRuntimeEnv(env, { forceByokProfile: true });
  const agentWallet = createConfiguredAgentWalletAdapter({ env: runtimeEnv });
  if (!isByokProfileGateway(agentWallet)) {
    throw new SweepDustError("Configured Agent Wallet adapter cannot inspect the BYOK profile", "AGENT_WALLET_NOT_READY");
  }
  const report = await inspectByokProfile({
    env: runtimeEnv,
    agentWallet,
    summaryOnly: argv.includes("--summary-only"),
  });
  return { exitCode: report.ok ? 0 : 2, output: JSON.stringify(report, null, 2) };
}

function isByokProfileGateway(
  value: unknown,
): value is Parameters<typeof inspectByokProfile>[0]["agentWallet"] {
  const candidate = value as Partial<Parameters<typeof inspectByokProfile>[0]["agentWallet"]>;
  return typeof candidate.initShow === "function" &&
    typeof candidate.walletList === "function" &&
    typeof candidate.walletAddress === "function";
}

async function main(): Promise<void> {
  try {
    const result = await runInspectByokWallet();
    process.stdout.write(`${result.output}\n`);
    process.exitCode = result.exitCode;
  } catch (error) {
    process.stdout.write(`${JSON.stringify(formatCliError(error), null, 2)}\n`);
    process.exitCode = 1;
  }
}

function isDirectEntrypoint(): boolean {
  const entrypoint = process.argv[1];
  return entrypoint !== undefined && pathToFileURL(resolve(entrypoint)).href === import.meta.url;
}

if (isDirectEntrypoint()) {
  void main();
}
