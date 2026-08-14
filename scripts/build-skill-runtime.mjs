import { copyFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillDir = join(rootDir, "skills", "sweep-dust");
const runtimeDir = join(skillDir, "runtime");
const configDir = join(skillDir, "config");
const runtimePath = join(runtimeDir, "sweep-dust-runtime.mjs");
const registryPath = join(configDir, "token-registry.json");
const registrySignaturePath = `${registryPath}.sig.json`;
const registryPublicKeyPath = join(configDir, "token-registry-public.pem");
const packageJson = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));
const requiredNode = packageJson.engines?.node;
const requiredNodeMatch = /^>=(\d+)\.(\d+)(?:\.\d+)?$/u.exec(requiredNode ?? "");
if (!requiredNodeMatch) {
  throw new Error("package.json engines.node must be an exact minimum such as >=22.18");
}
const esbuildNodeTarget = `node${requiredNodeMatch[1]}.${requiredNodeMatch[2]}`;

mkdirSync(runtimeDir, { recursive: true, mode: 0o755 });
mkdirSync(configDir, { recursive: true, mode: 0o755 });

await build({
  entryPoints: [join(rootDir, "src", "skillRuntime.ts")],
  outfile: runtimePath,
  bundle: true,
  platform: "node",
  format: "esm",
  target: esbuildNodeTarget,
  packages: "bundle",
  sourcemap: false,
  legalComments: "none",
  minify: false,
  treeShaking: true,
  charset: "ascii",
  banner: {
    js: "import { createRequire as __sweepDustCreateRequire } from 'node:module'; const require = __sweepDustCreateRequire(import.meta.url);",
  },
  logLevel: "warning",
});

copyFileSync(join(rootDir, "config", "token-registry.json"), registryPath);
copyFileSync(join(rootDir, "config", "token-registry.json.sig.json"), registrySignaturePath);
copyFileSync(join(rootDir, "config", "token-registry-public.pem"), registryPublicKeyPath);

if (process.platform !== "win32") {
  chmodSync(runtimePath, 0o755);
}

assertBundledRuntimeSurface(runtimePath);

const artifactPaths = [runtimePath, registryPath, registrySignaturePath, registryPublicKeyPath];
const manifest = {
  schemaVersion: 1,
  entrypoint: "runtime/sweep-dust-runtime.mjs",
  node: requiredNode,
  agentWalletHost: "metamask-agent-wallet-cli",
  installTimeExecution: false,
  telemetry: false,
  remoteSweepService: false,
  files: artifactPaths.map((path) => ({
    path: normalizePath(relative(skillDir, path)),
    byteLength: readFileSync(path).byteLength,
    sha256: sha256(path),
  })),
};

writeFileSync(
  join(runtimeDir, "runtime-manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  { encoding: "utf8", mode: 0o644 },
);

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function normalizePath(path) {
  return path.replaceAll("\\", "/");
}

function assertBundledRuntimeSurface(path) {
  const runtime = readFileSync(path, "utf8");
  const forbiddenMarkers = [
    "https://api.relay.link",
    "src/quotes/externalQuoteProviders.ts",
    "RelayQuoteProvider",
    "JumperQuoteProvider",
    "BungeeQuoteProvider",
  ];
  const found = forbiddenMarkers.filter((marker) => runtime.includes(marker));
  if (found.length > 0) {
    throw new Error(`Standalone skill runtime contains operator-only provider code: ${found.join(", ")}`);
  }
}
