import {
  DEFAULT_TOKEN_REGISTRY_PATH,
  loadTokenRegistryWithMetadata,
  readTokenRegistryPublicKeyFile,
  tokenRegistryRiskSummary,
} from "../config/tokenRegistry.js";
import { SweepDustError } from "../domain/errors.js";

interface TokenRegistryVerifierCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

export function runTokenRegistryVerifierCli(input: TokenRegistryVerifierCliInput = {}): string {
  const argv = input.argv ?? process.argv;
  const env = input.env ?? process.env;
  const registryPath = stringArg(argv, "--registry") ??
    env["SWEEP_DUST_TOKEN_REGISTRY_PATH"] ??
    DEFAULT_TOKEN_REGISTRY_PATH;
  const signaturePath = stringArg(argv, "--signature") ??
    env["SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH"] ??
    `${registryPath}.sig.json`;
  const publicKeyPath = stringArg(argv, "--public-key") ??
    env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"];
  const publicKeyPem = publicKeyPath
    ? readTokenRegistryPublicKeyFile(publicKeyPath)
    : env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY"];

  if (!publicKeyPem) {
    throw new SweepDustError(
      "Token registry verification requires --public-key, SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH, or SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY",
      "INVARIANT_FAILED",
      { flag: "--public-key" },
    );
  }

  const loaded = loadTokenRegistryWithMetadata(registryPath, {
    publicKeyPem,
    signaturePath,
  });

  return JSON.stringify({
    ok: true,
    result: {
      metadata: loaded.metadata,
      riskSummary: tokenRegistryRiskSummary(loaded.tokens),
    },
  }, null, 2);
}

function stringArg(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}
