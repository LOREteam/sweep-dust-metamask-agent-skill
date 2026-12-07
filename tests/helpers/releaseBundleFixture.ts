import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function createBundleRoot(options: { readme?: string } = {}): string {
  const rootDir = mkdtempSync(join(tmpdir(), "sweep-release-verify-"));
  writeFileSync(join(rootDir, "package.json"), JSON.stringify({ name: "sweep", version: "1.2.3" }), "utf8");
  writeFileSync(join(rootDir, "package-lock.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "tsconfig.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "README.md"), options.readme ?? "# Sweep\n", "utf8");
  writeFileSync(join(rootDir, ".env.example"), "MM_CLI_PATH=\n", "utf8");

  mkdirSync(join(rootDir, "src"));
  writeFileSync(join(rootDir, "src", "index.ts"), "export {};\n", "utf8");
  mkdirSync(join(rootDir, "dist", "src"), { recursive: true });
  writeFileSync(join(rootDir, "dist", "src", "index.js"), "export {};\n", "utf8");
  writeFileSync(join(rootDir, "dist", "src", "server.js"), "export {};\n", "utf8");

  mkdirSync(join(rootDir, "skills", "sweep-dust", "scripts"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "runtime"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "config"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "references"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "workflows"), { recursive: true });
  writeFileSync(join(rootDir, "skills", "sweep-dust", "SKILL.md"), "# Sweep Dust\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "references", "contract.md"), "# Contract\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "references", "safety.md"), "# Safety\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "workflows", "sweep.md"), "# Workflow\n", "utf8");
  writeFileSync(
    join(rootDir, "skills", "sweep-dust", "permissions.json"),
    JSON.stringify({
      schemaVersion: 1,
      runtime: "local-skill-bundle",
      executionMode: "guard-mode-execution",
      installTimeExecution: false,
      dynamicDownloads: false,
      telemetry: false,
      remoteSweepService: false,
      filesystem: {
        read: [
          "skill:runtime/sweep-dust-runtime.mjs",
          "skill:runtime/runtime-manifest.json",
          "skill:config/token-registry.json",
          "skill:config/token-registry.json.sig.json",
          "skill:config/token-registry-public.pem",
          "skill-state:runtime.env",
          "skill-state:SweepDust/**",
        ],
        write: [
          "user-app-data:SweepDust/**",
          "xdg-state:sweep-dust/**",
          "skill-state:runtime.env",
        ],
      },
      environment: {
        read: [
          "SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE",
          "SWEEP_DUST_HOME",
          "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY",
          "SWEEP_DUST_PREVIEW_INTENT_SECRET",
          "MM_CLI_PATH",
          "MM_HOME",
        ],
        volatileInMemoryOnly: ["MM_PASSWORD"],
        stripChildEnv: true,
      },
      network: {
        metamaskAgentWallet: [
          "auth-status",
          "init-show",
          "wallet-address",
          "wallet-balance",
          "token-assets",
          "chains-list",
          "swap-quote",
          "swap-execute",
          "request-watch",
          "swap-status",
        ],
        publicEvmRpc: "curated-same-chain-readonly-metadata-and-balance",
        coingeckoNativePrice: "curated-mainnet-native-usd-readonly",
        externalEvidence: "explicit-read-only-consent",
        externalComparisonProviders: false,
        thirdPartyExecution: false,
      },
      wallet: {
        rawSigning: false,
        rawCalldata: false,
        rawTransactionRequests: false,
        guardModeOrEncryptedByok: true,
        quoteHandleExecution: "fresh-exact-consent",
      },
      publicOutputProhibitions: [
        "wallet-address",
        "token-address",
        "quote-id",
        "polling-id",
        "transaction-hash",
        "calldata",
        "raw-provider-diagnostics",
        "credentials",
        "env-value",
        "preview-hash",
        "token-registry-hash",
        "preview-session-token",
        "quote-handle",
      ],
    }),
    "utf8",
  );
  writeFileSync(
    join(rootDir, "skills", "sweep-dust", "scripts", "sweep-dust.mjs"),
    "#!/usr/bin/env node\n\nawait import(\"../runtime/sweep-dust-runtime.mjs\");\n",
    "utf8",
  );
  writeFileSync(join(rootDir, "skills", "sweep-dust", "runtime", "sweep-dust-runtime.mjs"), "export {};\n", "utf8");
  copyFileSync(
    join(process.cwd(), "config", "token-registry.json"),
    join(rootDir, "skills", "sweep-dust", "config", "token-registry.json"),
  );
  copyFileSync(
    join(process.cwd(), "config", "token-registry.json.sig.json"),
    join(rootDir, "skills", "sweep-dust", "config", "token-registry.json.sig.json"),
  );
  copyFileSync(
    join(process.cwd(), "config", "token-registry-public.pem"),
    join(rootDir, "skills", "sweep-dust", "config", "token-registry-public.pem"),
  );
  const runtimeManifestFiles = [
    "runtime/sweep-dust-runtime.mjs",
    "config/token-registry.json",
    "config/token-registry.json.sig.json",
    "config/token-registry-public.pem",
  ].map((path) => {
    const bytes = readFileSync(join(rootDir, "skills", "sweep-dust", ...path.split("/")));
    return {
      path,
      byteLength: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  });
  writeFileSync(
    join(rootDir, "skills", "sweep-dust", "runtime", "runtime-manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      entrypoint: "runtime/sweep-dust-runtime.mjs",
      node: ">=22.18.0",
      agentWalletHost: "metamask-agent-wallet-cli",
      installTimeExecution: false,
      telemetry: false,
      remoteSweepService: false,
      files: runtimeManifestFiles,
    }),
    "utf8",
  );

  return rootDir;
}

export function updateOuterManifestFile(bundleDir: string, relativePath: string): void {
  const manifestPath = join(bundleDir, "release-manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string; byteLength: number; sha256: string }>;
  };
  const entry = manifest.files.find((file) => file.path === relativePath);
  if (!entry) {
    throw new Error(`Missing outer manifest entry: ${relativePath}`);
  }
  const bytes = readFileSync(join(bundleDir, ...relativePath.split("/")));
  entry.byteLength = bytes.byteLength;
  entry.sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
}
