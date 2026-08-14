import { AgentWalletAdapter } from "./agentWalletAdapter.js";
import { SpawnCommandRunner, type CommandRunner } from "./commandRunner.js";
import type { AgentWalletHost } from "./gateway.js";
import {
  NativeAgentWalletAdapter,
  type NativeMetaMaskAgentWalletClient,
} from "./nativeAgentWalletAdapter.js";
import { agentWalletRuntimeEnv } from "./byokRuntimeEnv.js";

export type AgentWalletAdapterMode = "cli" | "native";

export interface CreateAgentWalletAdapterOptions {
  env?: NodeJS.ProcessEnv;
  runner?: CommandRunner;
  nativeClient?: NativeMetaMaskAgentWalletClient;
  commandTimeoutMs?: number;
  readOnlyRetryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  allowControlledCliExecution?: boolean;
}

export function agentWalletAdapterMode(env: NodeJS.ProcessEnv = process.env): AgentWalletAdapterMode {
  const configured = env["SWEEP_DUST_AGENT_WALLET_ADAPTER"]?.trim().toLowerCase();
  return configured === "native" ? "native" : "cli";
}

export function createConfiguredAgentWalletAdapter(
  options: CreateAgentWalletAdapterOptions = {},
): AgentWalletHost {
  if (agentWalletAdapterMode(options.env) === "native") {
    return new NativeAgentWalletAdapter(options.nativeClient);
  }

  const runnerEnv = agentWalletRuntimeEnv(options.env ?? process.env);

  const adapterOptions: {
    readOnlyRetryDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
    allowControlledExecution?: boolean;
    env?: NodeJS.ProcessEnv;
  } = { env: runnerEnv };
  if (options.readOnlyRetryDelayMs !== undefined) {
    adapterOptions.readOnlyRetryDelayMs = options.readOnlyRetryDelayMs;
  }
  if (options.sleep !== undefined) {
    adapterOptions.sleep = options.sleep;
  }
  if (options.allowControlledCliExecution !== undefined) {
    adapterOptions.allowControlledExecution = options.allowControlledCliExecution;
  }
  return new AgentWalletAdapter(
    options.runner ?? new SpawnCommandRunner(
      {
        env: runnerEnv,
        ...(options.commandTimeoutMs === undefined ? {} : { timeoutMs: options.commandTimeoutMs }),
      },
    ),
    adapterOptions,
  );
}
