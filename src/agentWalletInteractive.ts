import { spawnSync } from "node:child_process";

import {
  resolveCommandEnv,
  resolveCommandInvocation,
  resolveTrustedWindowsSystemHelper,
  type CommandInvocation,
} from "./agentWallet/commandRunner.js";

export interface AgentWalletInteractiveInvocation {
  invocation: CommandInvocation;
  env: NodeJS.ProcessEnv;
}

export interface AgentWalletInteractiveProcess {
  command: string;
  args: string[];
}

export function needsWindowsCommandShell(command: string, platform = process.platform): boolean {
  return platform === "win32" && command.toLowerCase().endsWith(".cmd");
}

export function agentWalletInteractiveProcess(
  invocation: CommandInvocation,
  env: NodeJS.ProcessEnv,
  platform = process.platform,
): AgentWalletInteractiveProcess {
  if (!needsWindowsCommandShell(invocation.command, platform)) {
    return invocation;
  }
  const commandProcessor = resolveTrustedWindowsSystemHelper("cmd.exe", env);
  if (!commandProcessor) {
    throw new Error("Trusted Windows command processor is unavailable");
  }
  const commandLine = `"${[invocation.command, ...invocation.args]
    .map((argument) => `"${argument.replace(/"/gu, '""')}"`)
    .join(" ")}"`;
  return {
    command: commandProcessor,
    args: ["/d", "/s", "/c", commandLine],
  };
}

export function agentWalletInteractiveInvocation(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): AgentWalletInteractiveInvocation {
  const invocation = resolveCommandInvocation("mm", args, env);
  if (!invocation) {
    throw new Error("Reviewed MetaMask Agent Wallet package is unavailable");
  }
  return {
    invocation,
    env: resolveCommandEnv("mm", env),
  };
}

export function runAgentWalletInteractive(args: string[]): void {
  runAgentWalletInteractiveInvocation(agentWalletInteractiveInvocation(args));
}

export function runAgentWalletInteractiveInvocation(
  command: AgentWalletInteractiveInvocation,
): void {
  const processInvocation = agentWalletInteractiveProcess(command.invocation, command.env);
  const result = spawnSync(processInvocation.command, processInvocation.args, {
    env: command.env,
    stdio: "inherit",
    windowsHide: false,
    windowsVerbatimArguments: needsWindowsCommandShell(command.invocation.command),
  });
  if (result.error) {
    throw result.error;
  }
  process.exitCode = result.status ?? 1;
}
