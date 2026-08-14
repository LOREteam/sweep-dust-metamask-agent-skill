import "./loadDotenv.js";

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  agentWalletInteractiveInvocation,
  runAgentWalletInteractiveInvocation,
  type AgentWalletInteractiveInvocation,
} from "./agentWalletInteractive.js";
import { agentWalletRuntimeEnv } from "./agentWallet/byokRuntimeEnv.js";

/** Authenticate only inside the dedicated local BYOK profile. */
export function agentWalletLoginByokLocalInvocation(
  env: NodeJS.ProcessEnv = process.env,
): AgentWalletInteractiveInvocation {
  return agentWalletInteractiveInvocation(
    ["login"],
    agentWalletRuntimeEnv(env, { forceByokProfile: true }),
  );
}

function main(): void {
  runAgentWalletInteractiveInvocation(agentWalletLoginByokLocalInvocation());
}

function isDirectEntrypoint(): boolean {
  const entrypoint = process.argv[1];
  return entrypoint !== undefined && pathToFileURL(resolve(entrypoint)).href === import.meta.url;
}

if (isDirectEntrypoint()) {
  main();
}
