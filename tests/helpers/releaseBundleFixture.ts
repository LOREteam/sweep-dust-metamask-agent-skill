import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
      installTimeExecution: false,
      dynamicDownloads: false,
      telemetry: false,
      remoteSweepService: false,
      filesystem: {
        read: [
          "skill:config/token-registry.json",
          "skill:config/token-registry.json.sig.json",
          "skill:config/token-registry-public.pem",
        ],
        write: ["user-app-data:SweepDust/**"],
      },
      network: {
        metamaskAgentWallet: ["status", "inventory", "quote", "execute", "request-status"],
        externalEvidence: "explicit-read-only-consent",
        externalComparisonProviders: false,
        thirdPartyExecution: false,
      },
      wallet: {
        rawSigning: false,
        rawCalldata: false,
        rawTransactionRequests: false,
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
  const registry = Buffer.from("[]\n", "utf8");
  const keyPair = generateKeyPairSync("ed25519");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "config", "token-registry.json"), registry);
  writeFileSync(
    join(rootDir, "skills", "sweep-dust", "config", "token-registry.json.sig.json"),
    JSON.stringify({
      alg: "ed25519",
      registrySha256: createHash("sha256").update(registry).digest("hex"),
      registryByteLength: registry.byteLength,
      signedAtUnixSeconds: 1,
      signature: sign(null, registry, keyPair.privateKey).toString("base64"),
    }),
    "utf8",
  );
  writeFileSync(
    join(rootDir, "skills", "sweep-dust", "config", "token-registry-public.pem"),
    keyPair.publicKey.export({ type: "spki", format: "pem" }),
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
