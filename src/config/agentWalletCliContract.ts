export const REVIEWED_AGENT_WALLET_CLI_VERSION = "5.2.0";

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
