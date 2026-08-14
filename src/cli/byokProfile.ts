import { SweepDustError } from "../domain/errors.js";
import type { HexAddress } from "../domain/types.js";
import { parseUniqueToonReadinessFields } from "../agentWallet/toonFields.js";
import { parseEvmAddresses } from "./selectAgentWalletTestWallet.js";

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/u;

export interface ByokProfileGateway {
  initShow(): Promise<string>;
  walletList(): Promise<string>;
  walletAddress(): Promise<HexAddress>;
}

export interface ByokProfileInspection {
  ok: boolean;
  walletMode: string;
  listedWalletCount: number;
  expectedFound: boolean;
  activeMatchesExpected: boolean;
  activeAddressFingerprint?: string;
  blocker?: "expected_address_missing" | "expected_address_invalid" | "wallet_mode_not_byok" | "expected_address_not_listed" | "active_address_mismatch";
}

export async function inspectByokProfile(input: {
  env: NodeJS.ProcessEnv;
  agentWallet: ByokProfileGateway;
  summaryOnly?: boolean;
}): Promise<ByokProfileInspection> {
  const expectedAddress = input.env.SWEEP_DUST_EXPECTED_BYOK_ADDRESS?.trim();
  if (!expectedAddress) {
    return profileBlocker("expected_address_missing");
  }
  if (!evmAddressPattern.test(expectedAddress)) {
    return profileBlocker("expected_address_invalid");
  }

  const initFields = parseUniqueToonReadinessFields(await input.agentWallet.initShow(), ["walletMode"]);
  const walletMode = initFields.walletMode?.toLowerCase() ?? "unknown";
  if (walletMode !== "byok") {
    return profileBlocker("wallet_mode_not_byok", walletMode);
  }

  const [listed, activeAddress] = await Promise.all([
    input.agentWallet.walletList(),
    input.agentWallet.walletAddress(),
  ]);
  const expected = expectedAddress.toLowerCase();
  const listedAddresses = parseEvmAddresses(listed).map((address) => address.toLowerCase());
  const expectedFound = listedAddresses.includes(expected);
  if (!expectedFound) {
    return profileBlocker("expected_address_not_listed", walletMode, listedAddresses.length);
  }

  const activeMatchesExpected = activeAddress.toLowerCase() === expected;
  const common = {
    ok: activeMatchesExpected,
    walletMode,
    listedWalletCount: listedAddresses.length,
    expectedFound: true,
    activeMatchesExpected,
  };
  if (!activeMatchesExpected) {
    return { ...common, blocker: "active_address_mismatch" };
  }
  return {
    ...common,
    ...(input.summaryOnly ? {} : { activeAddressFingerprint: fingerprint(activeAddress) }),
  };
}

function profileBlocker(
  blocker: NonNullable<ByokProfileInspection["blocker"]>,
  walletMode = "unknown",
  listedWalletCount = 0,
): ByokProfileInspection {
  return {
    ok: false,
    walletMode,
    listedWalletCount,
    expectedFound: false,
    activeMatchesExpected: false,
    blocker,
  };
}

function fingerprint(address: HexAddress): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function assertByokProfileReady(report: ByokProfileInspection): void {
  if (!report.ok) {
    throw new SweepDustError("BYOK profile does not match the expected existing wallet", "AGENT_WALLET_NOT_READY", {
      blocker: report.blocker ?? "active_address_mismatch",
    });
  }
}
