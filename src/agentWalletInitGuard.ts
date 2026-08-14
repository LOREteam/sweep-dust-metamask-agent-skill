import "./loadDotenv.js";

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  agentWalletInteractiveInvocation,
  runAgentWalletInteractive,
  type AgentWalletInteractiveInvocation,
} from "./agentWalletInteractive.js";

export function agentWalletInitGuardInvocation(
  env: NodeJS.ProcessEnv = process.env,
): AgentWalletInteractiveInvocation {
  return agentWalletInteractiveInvocation(["init", "--wallet", "server-wallet", "--mode", "guard"], env);
}

function main(): void {
  runAgentWalletInteractive(["init", "--wallet", "server-wallet", "--mode", "guard"]);
}

function isDirectEntrypoint(): boolean {
  const entrypoint = process.argv[1];
  return entrypoint !== undefined && pathToFileURL(resolve(entrypoint)).href === import.meta.url;
}

if (isDirectEntrypoint()) {
  main();
}
