export const REVIEWED_AGENT_WALLET_CLI_VERSION = "8.0.0";
export const REVIEWED_AGENT_WALLET_CLI_VERSIONS = ["8.0.0", "6.0.0", "6.1.3"] as const;

export function isReviewedAgentWalletCliVersion(
  version: string | undefined,
): version is (typeof REVIEWED_AGENT_WALLET_CLI_VERSIONS)[number] {
  return typeof version === "string"
    && (REVIEWED_AGENT_WALLET_CLI_VERSIONS as readonly string[]).includes(version);
}

export function parseAgentWalletCliVersion(versionOutput: string): string | undefined {
  const packageVersions = [
    ...versionOutput.matchAll(
      /@metamask\/agent-wallet\/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/gu,
    ),
  ].map((match) => match[1]);
  if (packageVersions.length > 0) {
    return packageVersions.length === 1 ? packageVersions[0] : undefined;
  }
  return /^(?:mm\s+)?v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/iu.exec(versionOutput.trim())?.[1];
}
