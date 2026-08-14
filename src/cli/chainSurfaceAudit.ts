import {
  BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS,
  METAMASK_AGENT_WALLET_BALANCE_CHAIN_IDS,
  METAMASK_AGENT_WALLET_NATIVE_BALANCE_CHAIN_IDS,
  NATIVE_BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS,
  SUPPORTED_CHAIN_IDS,
} from "../config/supportedChains.js";
import { SweepDustError } from "../domain/errors.js";

const AGENT_WALLET_DIAGNOSTIC_ONLY_CHAIN_IDS = [
  97,
  130,
  143,
  204,
  300,
  324,
  998,
  999,
  1301,
  1328,
  1329,
  4326,
  4663,
  46630,
  5000,
  5003,
  5611,
  6343,
  10143,
  43111,
  43113,
  59141,
  80002,
  81457,
  84532,
  421614,
  534351,
  534352,
  560048,
  743111,
  11142220,
  11155111,
  11155420,
  168587773,
  11297108109,
];

export interface ChainSurfaceAgentWallet {
  chainsList(): Promise<string>;
}

export interface ChainSurfaceAuditInput {
  agentWallet: ChainSurfaceAgentWallet;
  configuredChainIds?: number[];
}

export interface ChainSurfaceAuditReport {
  ok: boolean;
  configuredChainCount: number;
  agentWalletChainCount: number;
  configuredBalanceDiscoveryChainCount: number;
  balanceDiscoveryEvidence: "reviewed-local-config";
  missingFromConfig: number[];
  diagnosticOnlyAgentWalletChainIds: number[];
  unclassifiedAgentWalletChainIds: number[];
  missingFromAgentWallet: number[];
  matchedChainIds: number[];
  configuredAgentWalletBalanceDiscoveryChainIds: number[];
  configuredAgentWalletNativeBalanceDiscoveryChainIds: number[];
  configuredRpcNativeBalanceDiscoveryChainIds: number[];
  configuredExternalDiscoveryRequiredChainIds: number[];
  configuredFullyCoveredChainIds: number[];
}

export interface ChainSurfaceAuditFailureReport {
  ok: false;
  code: string;
  nextAction: "refresh-agent-wallet-profile";
  safeHint: string;
  commandArgs?: string[];
  exitCode?: number;
}

export function formatChainSurfaceAuditSummaryOnlyReport(
  report: ChainSurfaceAuditReport | ChainSurfaceAuditFailureReport,
): Record<string, unknown> {
  if ("code" in report) {
    return {
      ok: false,
      code: report.code,
      nextAction: report.nextAction,
      safeHint: report.safeHint,
    };
  }
  return {
    ok: true,
    configuredChainCount: report.configuredChainCount,
    agentWalletChainCount: report.agentWalletChainCount,
    configuredBalanceDiscoveryChainCount: report.configuredBalanceDiscoveryChainCount,
    fullyCoveredChainCount: report.configuredFullyCoveredChainIds.length,
    missingSupportedChainCount: report.missingFromAgentWallet.length,
    unclassifiedExternalChainCount: report.unclassifiedAgentWalletChainIds.length,
    diagnosticOnlyAgentWalletChainCount: report.diagnosticOnlyAgentWalletChainIds.length,
    agentWalletNativeDiscoveryChainCount: report.configuredAgentWalletNativeBalanceDiscoveryChainIds.length,
    rpcNativeDiscoveryChainCount: report.configuredRpcNativeBalanceDiscoveryChainIds.length,
    requiresExternalDiscoveryChainCount: report.configuredExternalDiscoveryRequiredChainIds.length,
    balanceDiscoveryEvidence: report.balanceDiscoveryEvidence,
  };
}

export async function buildChainSurfaceAuditReport(
  input: ChainSurfaceAuditInput,
): Promise<ChainSurfaceAuditReport> {
  const configuredChainIds = uniqueSorted(input.configuredChainIds ?? SUPPORTED_CHAIN_IDS);
  const agentWalletChainIds = parseAgentWalletChainListOutput(await input.agentWallet.chainsList());
  const configured = new Set(configuredChainIds);
  const agentWallet = new Set(agentWalletChainIds);
  const balanceDiscovery = new Set(METAMASK_AGENT_WALLET_BALANCE_CHAIN_IDS);

  const missingFromConfig = agentWalletChainIds.filter((chainId) => !configured.has(chainId));
  const diagnosticOnlyAgentWalletChainIds = missingFromConfig.filter((chainId) =>
    AGENT_WALLET_DIAGNOSTIC_ONLY_CHAIN_IDS.includes(chainId)
  );
  const unclassifiedAgentWalletChainIds = missingFromConfig.filter((chainId) =>
    !AGENT_WALLET_DIAGNOSTIC_ONLY_CHAIN_IDS.includes(chainId)
  );
  const missingFromAgentWallet = configuredChainIds.filter((chainId) => !agentWallet.has(chainId));
  const matchedChainIds = configuredChainIds.filter((chainId) => agentWallet.has(chainId));
  const configuredExternalDiscoveryRequiredChainIds = configuredChainIds.filter((chainId) =>
    BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS.includes(chainId)
  );
  const configuredFullyCoveredChainIds = matchedChainIds.filter((chainId) => balanceDiscovery.has(chainId));

  return {
    ok: missingFromAgentWallet.length === 0 && unclassifiedAgentWalletChainIds.length === 0,
    configuredChainCount: configuredChainIds.length,
    agentWalletChainCount: agentWalletChainIds.length,
    configuredBalanceDiscoveryChainCount: METAMASK_AGENT_WALLET_BALANCE_CHAIN_IDS.length,
    balanceDiscoveryEvidence: "reviewed-local-config",
    missingFromConfig,
    diagnosticOnlyAgentWalletChainIds,
    unclassifiedAgentWalletChainIds,
    missingFromAgentWallet,
    matchedChainIds,
    configuredAgentWalletBalanceDiscoveryChainIds: METAMASK_AGENT_WALLET_BALANCE_CHAIN_IDS,
    configuredAgentWalletNativeBalanceDiscoveryChainIds: METAMASK_AGENT_WALLET_NATIVE_BALANCE_CHAIN_IDS,
    configuredRpcNativeBalanceDiscoveryChainIds: NATIVE_BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS,
    configuredExternalDiscoveryRequiredChainIds,
    configuredFullyCoveredChainIds,
  };
}

export function parseAgentWalletChainListOutput(stdout: string): number[] {
  const chainIds: number[] = [];
  let currentNamespace = "";
  let chainNamespaceColumn = -1;
  let chainIdColumn = -1;

  for (const line of stdout.split(/\r?\n/)) {
    const tableColumns = parseChainTableColumns(line);
    if (tableColumns) {
      chainNamespaceColumn = tableColumns.indexOf("chainNamespace");
      chainIdColumn = tableColumns.indexOf("chainId");
      continue;
    }

    const tableRowChainId = parseChainTableRow(line, chainNamespaceColumn, chainIdColumn);
    if (tableRowChainId !== undefined) {
      chainIds.push(tableRowChainId);
      continue;
    }

    const parsed = parseToonLine(line);
    if (!parsed) {
      continue;
    }
    if (parsed.key === "namespace" || parsed.key === "chainNamespace") {
      currentNamespace = parsed.value.toLowerCase();
      continue;
    }
    if (
      currentNamespace === "eip155" &&
      (parsed.key === "chainId" || parsed.key === "reference" || parsed.key === "id") &&
      /^\d+$/.test(parsed.value)
    ) {
      chainIds.push(Number(parsed.value));
    }
  }

  return uniqueSorted(chainIds);
}

export function chainSurfaceAuditFailureReport(error: unknown): ChainSurfaceAuditFailureReport {
  const details = error instanceof SweepDustError && isRecord(error.details) ? error.details : {};
  const commandArgs = safeCommandArgs(details["args"]);
  const exitCode = safeExitCode(details["exitCode"]);
  return {
    ok: false,
    code: error instanceof SweepDustError ? error.code : "INTERNAL_ERROR",
    nextAction: "refresh-agent-wallet-profile",
    safeHint:
      "MetaMask Agent Wallet read-only chain discovery failed. Re-authenticate or reinitialize the local Agent Wallet profile, then rerun chains:audit.",
    ...(commandArgs.length > 0 ? { commandArgs } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  };
}

function parseChainTableColumns(line: string): string[] | undefined {
  const match = line.match(/chains\[\d+\]\{([^}]+)\}:/);
  const columnList = match?.[1];
  if (!columnList) {
    return undefined;
  }
  return columnList.split(",").map((column) => column.trim());
}

function parseChainTableRow(line: string, chainNamespaceColumn: number, chainIdColumn: number): number | undefined {
  if (chainNamespaceColumn < 0 || chainIdColumn < 0) {
    return undefined;
  }
  const columns = parseCsvLine(line.trim());
  if (columns.length <= Math.max(chainNamespaceColumn, chainIdColumn)) {
    return undefined;
  }
  const namespace = columns[chainNamespaceColumn];
  const chainId = columns[chainIdColumn];
  if (namespace !== "eip155" || !chainId || !/^\d+$/.test(chainId)) {
    return undefined;
  }
  return Number(chainId);
}

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (const char of line) {
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (char === "," && !inQuotes) {
      values.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }

  values.push(current.trim());
  return values;
}

function parseToonLine(line: string): { key: string; value: string } | undefined {
  const separatorIndex = line.indexOf(":");
  if (separatorIndex === -1) {
    return undefined;
  }
  const key = line
    .slice(0, separatorIndex)
    .trim()
    .replace(/^-+\s*/, "");
  const value = line.slice(separatorIndex + 1).trim();
  if (!key || !value) {
    return undefined;
  }
  return { key, value };
}

function uniqueSorted(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function safeCommandArgs(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string =>
      typeof item === "string" &&
      item.length > 0 &&
      item.length <= 80 &&
      /^[a-zA-Z0-9._:-]+$/.test(item)
    )
    .slice(0, 12);
}

function safeExitCode(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
