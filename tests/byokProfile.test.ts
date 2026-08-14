import { describe, expect, it } from "vitest";

import { inspectByokProfile } from "../src/cli/byokProfile.js";
import type { HexAddress } from "../src/domain/types.js";

const expectedAddress = "0x1234567890abcdef1234567890abcdef12345678" as HexAddress;
const otherAddress = "0x52908400098527886e0f7030069857d2e4169ee7" as HexAddress;

describe("inspectByokProfile", () => {
  it("reports only a fingerprint for a matching active BYOK profile", async () => {
    const result = await inspectByokProfile({
      env: { SWEEP_DUST_EXPECTED_BYOK_ADDRESS: expectedAddress },
      agentWallet: gateway({ activeAddress: expectedAddress, listedAddresses: [expectedAddress] }),
    });

    expect(result).toEqual({
      ok: true,
      walletMode: "byok",
      listedWalletCount: 1,
      expectedFound: true,
      activeMatchesExpected: true,
      activeAddressFingerprint: "0x1234…5678",
    });
    expect(JSON.stringify(result)).not.toContain(expectedAddress);
  });

  it("omits the active address entirely in summary-only mode", async () => {
    const result = await inspectByokProfile({
      env: { SWEEP_DUST_EXPECTED_BYOK_ADDRESS: expectedAddress },
      agentWallet: gateway({ activeAddress: expectedAddress, listedAddresses: [expectedAddress] }),
      summaryOnly: true,
    });

    expect(result.ok).toBe(true);
    expect(result).not.toHaveProperty("activeAddressFingerprint");
  });

  it("stops at a missing listed address without selecting or deriving another account", async () => {
    const result = await inspectByokProfile({
      env: { SWEEP_DUST_EXPECTED_BYOK_ADDRESS: expectedAddress },
      agentWallet: gateway({ activeAddress: otherAddress, listedAddresses: [otherAddress] }),
    });

    expect(result).toMatchObject({
      ok: false,
      expectedFound: false,
      activeMatchesExpected: false,
      blocker: "expected_address_not_listed",
    });
  });
});

function gateway(input: { activeAddress: HexAddress; listedAddresses: HexAddress[] }) {
  return {
    initShow: async () => "walletMode: byok\n",
    walletList: async () => input.listedAddresses.join("\n"),
    walletAddress: async () => input.activeAddress,
  };
}
