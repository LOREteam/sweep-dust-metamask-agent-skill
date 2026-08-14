import {
  DEFAULT_TOKEN_REGISTRY_PATH,
  maxTokenRegistryKeyBytes,
} from "../config/tokenRegistry.js";
import { signTokenRegistryFile } from "../config/tokenRegistrySigner.js";
import { SweepDustError } from "../domain/errors.js";
import { readBoundedUtf8File } from "../storage/boundedFile.js";

interface TokenRegistrySignerCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

export function runTokenRegistrySignerCli(input: TokenRegistrySignerCliInput = {}): string {
  const argv = input.argv ?? process.argv;
  const env = input.env ?? process.env;
  const registryPath = stringArg(argv, "--registry") ??
    env["SWEEP_DUST_TOKEN_REGISTRY_PATH"] ??
    DEFAULT_TOKEN_REGISTRY_PATH;
  const signaturePath = stringArg(argv, "--signature") ??
    env["SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH"] ??
    `${registryPath}.sig.json`;
  const privateKeyPath = stringArg(argv, "--private-key") ??
    env["SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH"];

  if (!privateKeyPath) {
    throw new SweepDustError(
      "Token registry signing requires --private-key or SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH",
      "INVARIANT_FAILED",
      { flag: "--private-key" },
    );
  }

  const result = signTokenRegistryFile({
    registryPath,
    signaturePath,
    privateKeyPem: readBoundedUtf8File(privateKeyPath, {
      maxBytes: maxTokenRegistryKeyBytes,
      description: "Token registry private key file",
    }),
  });

  return JSON.stringify({ ok: true, result }, null, 2);
}

function stringArg(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}
