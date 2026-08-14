import "./loadDotenv.js";

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  agentWalletInteractiveInvocation,
  runAgentWalletInteractive,
} from "./agentWalletInteractive.js";
import type { CommandInvocation } from "./agentWallet/commandRunner.js";

export interface AgentWalletLoginInvocation {
  invocation: CommandInvocation;
  env: NodeJS.ProcessEnv;
}

export function agentWalletLoginInvocation(
  env: NodeJS.ProcessEnv = process.env,
): AgentWalletLoginInvocation {
  return agentWalletInteractiveInvocation(["login"], env);
}

function main(): void {
  runAgentWalletInteractive(["login"]);
}

function isDirectEntrypoint(): boolean {
  const entrypoint = process.argv[1];
  return entrypoint !== undefined && pathToFileURL(resolve(entrypoint)).href === import.meta.url;
}

if (isDirectEntrypoint()) {
  main();
}
