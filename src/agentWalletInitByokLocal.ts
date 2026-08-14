import "./loadDotenv.js";

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  agentWalletInteractiveInvocation,
  runAgentWalletInteractiveInvocation,
  type AgentWalletInteractiveInvocation,
} from "./agentWalletInteractive.js";
import { agentWalletRuntimeEnv } from "./agentWallet/byokRuntimeEnv.js";

/** Local-only recovery path. MetaMask owns the protected credential prompt. */
export function agentWalletInitByokLocalInvocation(
  env: NodeJS.ProcessEnv = process.env,
): AgentWalletInteractiveInvocation {
  return agentWalletInteractiveInvocation(
    ["init", "--wallet", "byok"],
    agentWalletRuntimeEnv(env, { forceByokProfile: true }),
  );
}

function main(): void {
  runAgentWalletInteractiveInvocation(agentWalletInitByokLocalInvocation());
}

function isDirectEntrypoint(): boolean {
  const entrypoint = process.argv[1];
  return entrypoint !== undefined && pathToFileURL(resolve(entrypoint)).href === import.meta.url;
}

if (isDirectEntrypoint()) {
  main();
}
