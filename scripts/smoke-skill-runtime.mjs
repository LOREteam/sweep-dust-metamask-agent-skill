import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let temporaryRoot = mkdtempSync(join(tmpdir(), "sweep-dust-standalone-stage-"));

try {
  const portableRoot = join(dirname(temporaryRoot), `sweep dust standalone-\u0442\u0435\u0441\u0442-${basename(temporaryRoot)}`);
  cpSync(join(rootDir, "skills", "sweep-dust"), join(temporaryRoot, "sweep-dust"), { recursive: true });
  // Node 24 on Windows can silently skip cpSync into a Unicode destination.
  renameSync(temporaryRoot, portableRoot);
  temporaryRoot = portableRoot;
  const installedSkillDir = join(temporaryRoot, "sweep-dust");
  const fakeExecuteCountPath = join(temporaryRoot, "fake-execute-count.log");
  const fakeReadOnlyProbePath = join(temporaryRoot, "fake-read-only-probe.log");
  const guardFakeMmPath = writeReviewedFakeAgentWalletCli(
    temporaryRoot,
    "guard",
    fakeMmSource(fakeExecuteCountPath, fakeReadOnlyProbePath, "server-wallet"),
  );
  const byokFakeMmPath = writeReviewedFakeAgentWalletCli(
    temporaryRoot,
    "byok",
    fakeMmSource(fakeExecuteCountPath, fakeReadOnlyProbePath, "byok"),
  );

  const coldStartStateRoot = join(temporaryRoot, "state");
  const result = spawnSync(
    process.execPath,
    [
      join(installedSkillDir, "scripts", "sweep-dust.mjs"),
      "preflight",
      "--offline",
    ],
    {
      cwd: temporaryRoot,
      encoding: "utf8",
      env: coldStartEnvironment(coldStartStateRoot),
      timeout: 30_000,
      windowsHide: true,
    },
  );

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const failure = parseBoundedPublicFailure(result.stderr);
    throw new Error(
      `standalone skill runtime exited with status ${String(result.status)} (${failure.code}: ${failure.error})`,
    );
  }
  const output = JSON.parse(result.stdout);
  if (
    !isRecord(output) ||
    output["mode"] !== "preflight" ||
    output["ready"] !== true ||
    output["execute"] !== false ||
    !isRecord(output["boundaries"]) ||
    output["boundaries"]["serverRequired"] !== false ||
    output["boundaries"]["externalComparisonProviders"] !== false
  ) {
    throw new Error("standalone skill runtime did not return the skill-only preflight contract");
  }
  const runtimeEnvPath = join(coldStartStateRoot, "runtime.env");
  if (!existsSync(runtimeEnvPath)) {
    throw new Error("standalone skill runtime did not bootstrap runtime.env on cold start");
  }
  const runtimeEnvMatch = /^SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY=([a-f0-9]{64})$/mu.exec(
    readFileSync(runtimeEnvPath, "utf8"),
  );
  if (!runtimeEnvMatch) {
    throw new Error("standalone skill runtime did not persist a 64-hex key in runtime.env");
  }
  const bootstrappedKey = runtimeEnvMatch[1];
  if (`${result.stdout}\n${result.stderr}`.includes(bootstrappedKey)) {
    throw new Error("standalone skill runtime leaked the bootstrapped local state key");
  }

  const secondColdStart = spawnSync(
    process.execPath,
    [
      join(installedSkillDir, "scripts", "sweep-dust.mjs"),
      "preflight",
      "--offline",
    ],
    {
      cwd: temporaryRoot,
      encoding: "utf8",
      env: coldStartEnvironment(coldStartStateRoot),
      timeout: 30_000,
      windowsHide: true,
    },
  );
  if (secondColdStart.status !== 0) {
    throw new Error("standalone skill runtime failed on second cold-start preflight");
  }
  const secondRuntimeEnvMatch = /^SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY=([a-f0-9]{64})$/mu.exec(
    readFileSync(runtimeEnvPath, "utf8"),
  );
  if (!secondRuntimeEnvMatch || secondRuntimeEnvMatch[1] !== bootstrappedKey) {
    throw new Error("standalone skill runtime did not reuse the persisted runtime.env key");
  }

  const rejectedPreviewStateRoot = join(temporaryRoot, "rejected-preview-state");
  const untrustedPreviewArgumentValue = "private-unreviewed-preview-value";
  const rejectedPreviewDispatch = spawnSync(
    process.execPath,
    [
      join(installedSkillDir, "scripts", "sweep-dust.mjs"),
      "preview",
      "--state-path", untrustedPreviewArgumentValue,
    ],
    {
      cwd: temporaryRoot,
      encoding: "utf8",
      env: coldStartEnvironment(rejectedPreviewStateRoot),
      timeout: 30_000,
      windowsHide: true,
    },
  );
  const rejectedPreviewError = parseJsonStderr(rejectedPreviewDispatch.stderr);
  if (
    rejectedPreviewDispatch.status !== 1 ||
    !isRecord(rejectedPreviewError) ||
    rejectedPreviewError["code"] !== "INVARIANT_FAILED" ||
    rejectedPreviewError["error"] !== "Unknown bundled skill Preview argument" ||
    JSON.stringify(rejectedPreviewError).includes(untrustedPreviewArgumentValue) ||
    existsSync(join(rejectedPreviewStateRoot, "state.sqlite")) ||
    existsSync(join(rejectedPreviewStateRoot, "previews"))
  ) {
    throw new Error("standalone skill runtime did not reject an unreviewed Preview argument safely");
  }

  const previewStateRoot = join(temporaryRoot, "preview-state");
  const previewResult = spawnSync(
    process.execPath,
    [
      join(installedSkillDir, "scripts", "sweep-dust.mjs"),
      "preview",
      "--intent", "collect dust from Base into Base ETH",
      "--allow-external-token-risk-lookup",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ],
    {
      cwd: temporaryRoot,
      encoding: "utf8",
      env: smokeEnvironment(previewStateRoot, guardFakeMmPath),
      timeout: 30_000,
      windowsHide: true,
    },
  );
  if (previewResult.error) {
    throw previewResult.error;
  }
  if (previewResult.status !== 0) {
    throw new Error(`standalone skill Preview exited with status ${String(previewResult.status)}: ${previewResult.stderr}`);
  }
  const previewOutput = JSON.parse(previewResult.stdout);
  const previewSummary = isRecord(previewOutput) ? previewOutput["summary"] : undefined;
  if (
    !isRecord(previewOutput) ||
    previewOutput["mode"] !== "preview" ||
    !isRecord(previewSummary) ||
    previewSummary["operationCount"] !== 1 ||
    previewSummary["sweepMode"] !== "single-destination" ||
    previewSummary["quotePlanReady"] !== true ||
    previewSummary["executionAuthorityVerified"] !== true ||
    previewSummary["submissionReady"] !== true ||
    !isRecord(previewSummary["fees"])
  ) {
    throw new Error(`standalone skill runtime did not return the mocked Preview contract: ${JSON.stringify(previewSummary ?? {})}`);
  }
  const serializedPreview = JSON.stringify(previewOutput);
  for (const forbidden of [
    "smoke-private-quote-handle",
    "quoteId",
    "pollingId",
    "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "calldata",
  ]) {
    if (serializedPreview.includes(forbidden)) {
      throw new Error(`standalone skill Preview exposed forbidden value ${forbidden}`);
    }
  }
  const previewSessionDirectory = join(previewStateRoot, "previews");
  const previewSessionFiles = readdirSync(previewSessionDirectory).filter((name) => name.endsWith(".json"));
  if (previewSessionFiles.length !== 1) {
    throw new Error("standalone skill Preview did not create exactly one encrypted session");
  }
  const encryptedSession = readFileSync(join(previewSessionDirectory, previewSessionFiles[0]), "utf8");
  for (const forbidden of [
    "smoke-private-quote-handle",
    "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  ]) {
    if (encryptedSession.includes(forbidden)) {
      throw new Error("standalone skill Preview session stored private material in plaintext");
    }
  }

  const consentProof = runStandaloneConsent({
    skillScriptPath: join(installedSkillDir, "scripts", "sweep-dust.mjs"),
    cwd: temporaryRoot,
    stateRoot: previewStateRoot,
    fakeMmPath: guardFakeMmPath,
  });

  const byokStateRoot = join(temporaryRoot, "byok-preview-state");
  const byokPreviewResult = spawnSync(
    process.execPath,
    [
      join(installedSkillDir, "scripts", "sweep-dust.mjs"),
      "preview",
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ],
    {
      cwd: temporaryRoot,
      encoding: "utf8",
      env: smokeEnvironment(byokStateRoot, byokFakeMmPath),
      timeout: 30_000,
      windowsHide: true,
    },
  );
  if (byokPreviewResult.error || byokPreviewResult.status !== 0) {
    throw new Error(`standalone skill BYOK Preview failed: ${byokPreviewResult.stderr}`);
  }
  const byokConsentProof = runStandaloneConsent({
    skillScriptPath: join(installedSkillDir, "scripts", "sweep-dust.mjs"),
    cwd: temporaryRoot,
    stateRoot: byokStateRoot,
    fakeMmPath: byokFakeMmPath,
  });
  const byokExecuteResult = spawnSync(
    process.execPath,
    [
      join(installedSkillDir, "scripts", "sweep-dust.mjs"),
      "execute",
      "--consent-proof", byokConsentProof,
      "--idempotency-key", "standalone-smoke-byok-no-tty",
    ],
    {
      cwd: temporaryRoot,
      encoding: "utf8",
      env: smokeEnvironment(byokStateRoot, byokFakeMmPath),
      timeout: 30_000,
      windowsHide: true,
    },
  );
  if (byokExecuteResult.error) {
    throw byokExecuteResult.error;
  }
  const byokFailure = parseBoundedPublicFailure(byokExecuteResult.stderr || byokExecuteResult.stdout);
  if (
    byokExecuteResult.status !== 1 ||
    byokFailure.code !== "AGENT_WALLET_NOT_READY" ||
    byokFailure.error !==
      "Encrypted BYOK execution requires local runtime unlock. Run this execute command directly in your terminal to unlock locally."
  ) {
    throw new Error(
      `standalone skill non-TTY BYOK execute did not fail closed safely (${byokFailure.code}: ${byokFailure.error})`,
    );
  }
  const serializedExecute = `${byokExecuteResult.stdout}\n${byokExecuteResult.stderr}`;
  for (const forbidden of [
    consentProof,
    byokConsentProof,
    "MM_PASSWORD",
    "smoke-private-quote-handle",
    "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    `0x${"b".repeat(64)}`,
    "calldata",
  ]) {
    if (serializedExecute.includes(forbidden)) {
      throw new Error("standalone skill fail-closed execute exposed private material");
    }
  }

  const tamperedStateRoot = join(temporaryRoot, "tampered-preview-state");
  const tamperedPreviewResult = spawnSync(
    process.execPath,
    [
      join(installedSkillDir, "scripts", "sweep-dust.mjs"),
      "preview",
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ],
    {
      cwd: temporaryRoot,
      encoding: "utf8",
      env: smokeEnvironment(tamperedStateRoot, guardFakeMmPath),
      timeout: 30_000,
      windowsHide: true,
    },
  );
  if (tamperedPreviewResult.error) {
    throw tamperedPreviewResult.error;
  }
  if (tamperedPreviewResult.status !== 0) {
    throw new Error(`standalone skill tamper Preview failed before the negative check: ${tamperedPreviewResult.stderr}`);
  }
  const tamperedPreviewOutput = JSON.parse(tamperedPreviewResult.stdout);
  if (!isRecord(tamperedPreviewOutput) || tamperedPreviewOutput["mode"] !== "preview") {
    throw new Error("standalone skill tamper setup did not return the Preview contract");
  }
  const tamperedConsentProof = runStandaloneConsent({
    skillScriptPath: join(installedSkillDir, "scripts", "sweep-dust.mjs"),
    cwd: temporaryRoot,
    stateRoot: tamperedStateRoot,
    fakeMmPath: guardFakeMmPath,
  });
  const tamperedSessionDirectory = join(tamperedStateRoot, "previews");
  const tamperedSessionFiles = readdirSync(tamperedSessionDirectory).filter((name) => name.endsWith(".json"));
  if (tamperedSessionFiles.length !== 1) {
    throw new Error("standalone skill tamper Preview did not create exactly one session");
  }
  const tamperedSessionPath = join(tamperedSessionDirectory, tamperedSessionFiles[0]);
  writeFileSync(tamperedSessionPath, `${readFileSync(tamperedSessionPath, "utf8")}tampered`, "utf8");
  const tamperedExecuteResult = spawnSync(
    process.execPath,
    [
      join(installedSkillDir, "scripts", "sweep-dust.mjs"),
      "execute",
      "--consent-proof", tamperedConsentProof,
      "--idempotency-key", "standalone-smoke-tampered",
    ],
    {
      cwd: temporaryRoot,
      encoding: "utf8",
      env: smokeEnvironment(tamperedStateRoot, guardFakeMmPath),
      timeout: 30_000,
      windowsHide: true,
    },
  );
  const tamperedExecuteError = parseJsonStderr(tamperedExecuteResult.stderr);
  if (
    tamperedExecuteResult.status !== 1 ||
    !isRecord(tamperedExecuteError) ||
    tamperedExecuteError["code"] !== "PREVIEW_INTENT_INVALID"
  ) {
    throw new Error("standalone skill runtime did not reject the tampered execute before spawn");
  }

  const fakeExecuteCount = existsSync(fakeExecuteCountPath)
    ? readFileSync(fakeExecuteCountPath, "utf8").trim().split(/\r?\n/u).filter(Boolean).length
    : 0;
  if (fakeExecuteCount !== 0) {
    throw new Error("standalone skill runtime spawned a blocked mocked execute");
  }
  const readOnlyProbeResults = existsSync(fakeReadOnlyProbePath)
    ? readFileSync(fakeReadOnlyProbePath, "utf8").trim().split(/\r?\n/u).filter(Boolean)
    : [];
  if (readOnlyProbeResults.length === 0 || readOnlyProbeResults.some((item) => item !== "clean")) {
    throw new Error("standalone skill runtime did not preserve credential-free read-only capability probing");
  }

  const legacyDispatch = spawnSync(
    process.execPath,
    [join(installedSkillDir, "scripts", "sweep-dust.mjs"), "--dry-run", "--demo-account"],
    {
      cwd: temporaryRoot,
      encoding: "utf8",
      env: coldStartEnvironment(join(temporaryRoot, "state")),
      timeout: 30_000,
      windowsHide: true,
    },
  );
  const legacyError = JSON.parse(legacyDispatch.stderr || "{}");
  if (
    legacyDispatch.status !== 1 ||
    !isRecord(legacyError) ||
    legacyError["code"] !== "INVARIANT_FAILED" ||
    legacyError["error"] !== "Unknown bundled skill runtime command"
  ) {
    throw new Error("standalone skill runtime still exposes the legacy application CLI fallback");
  }
  const serialized = JSON.stringify(output);
  for (const forbidden of ["quoteId", "pollingId", "privateKey", "calldata"]) {
    if (serialized.includes(forbidden)) {
      throw new Error(`standalone skill runtime exposed forbidden field ${forbidden}`);
    }
  }

  const refineDispatch = spawnSync(
    process.execPath,
    [join(installedSkillDir, "scripts", "sweep-dust.mjs"), "refine"],
    {
      cwd: temporaryRoot,
      encoding: "utf8",
      env: coldStartEnvironment(join(temporaryRoot, "state")),
      timeout: 30_000,
      windowsHide: true,
    },
  );
  const refineError = JSON.parse(refineDispatch.stderr || "{}");
  if (
    refineDispatch.status !== 1 ||
    !isRecord(refineError) ||
    refineError["code"] !== "PREVIEW_INTENT_INVALID" ||
    refineError["error"] !== "Bundled skill refine requires exactly one active local Preview session or --preview-intent-token"
  ) {
    throw new Error("standalone skill runtime did not route the refine command through the bundled command contract");
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    installShape: "skill-directory-only",
    execute: false,
    nodeModulesRequired: false,
    legacyCliIncluded: false,
    externalComparisonProvidersIncluded: false,
    coldStartKeyBootstrapped: true,
    executionAuthorityVerified: true,
    submissionReady: true,
    mockedPreview: true,
    mockedPreviewAssetCount: 2,
    encryptedPreviewSession: true,
    consentProofBound: true,
    nonTtyByokBlocked: true,
    readOnlyCapabilityProbe: true,
    readOnlyCredentialsForwarded: false,
    executeFailClosed: true,
    fakeExecuteCalls: fakeExecuteCount,
    boundedExecuteError: true,
    executeSecretsExposed: false,
    tamperedExecuteRejectedBeforeSpawn: true,
    strictCommandArguments: true,
  })}\n`);
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

function coldStartEnvironment(stateRoot) {
  const env = {
    SWEEP_DUST_HOME: stateRoot,
  };
  for (const key of [
    "PATH",
    "Path",
    "SystemRoot",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "NODE_ENV",
    "SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL",
    "SWEEP_DUST_TEST_TEMP_ROOT",
  ]) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }
  return env;
}

function smokeEnvironment(stateRoot, fakeMmPath) {
  const ordinaryMmHome = `${stateRoot}-ordinary-mm-home`;
  if (fakeMmPath) {
    mkdirSync(ordinaryMmHome, { recursive: true });
  }
  const env = {
    ...coldStartEnvironment(stateRoot),
    ...(fakeMmPath ? {
      MM_CLI_PATH: fakeMmPath,
      MM_HOME: ordinaryMmHome,
    } : {}),
  };
  return env;
}

function writeReviewedFakeAgentWalletCli(root, name, source) {
  const packageRoot = join(root, `${name}-fake-agent-wallet`, "node_modules", "@metamask", "agent-wallet");
  const entryPoint = join(packageRoot, "dist", "index.js");
  mkdirSync(dirname(entryPoint), { recursive: true });
  writeFileSync(
    join(packageRoot, "package.json"),
    JSON.stringify({ name: "@metamask/agent-wallet", version: "8.0.0" }),
    "utf8",
  );
  writeFileSync(entryPoint, source, "utf8");
  return entryPoint;
}

function fakeMmSource(executeCountPath, readOnlyProbePath, walletMode) {
  const completedOutput = "status: COMPLETED\nintent: standalone mocked swap\n";
  const initShowOutput = walletMode === "byok"
    ? "walletMode: byok\ntradingMode: guard\nmnemonicEncrypted: true\n"
    : "walletMode: server-wallet\ntradingMode: guard\n";
  return `const { appendFileSync } = require("node:fs");\n` +
    `const args = process.argv.slice(2);\n` +
    `const command = args.slice(0, 2).join(" ");\n` +
    `if (args[0] === "--version") {\n` +
    `  process.stdout.write("@metamask/agent-wallet/8.0.0\\n");\n` +
    `} else if (command === "auth status") {\n` +
    `  process.stdout.write("status: AUTHENTICATED\\n");\n` +
    `} else if (command === "init show") {\n` +
    `  process.stdout.write(${JSON.stringify(initShowOutput)});\n` +
    `} else if (command === "wallet address") {\n` +
    `  process.stdout.write("ok: true\\ndata:\\n  address: 0x" + "a".repeat(40) + "\\n");\n` +
    `} else if (command === "wallet balance" && args.includes("--chain-ids") && !args.includes("--chain")) {\n` +
    `  process.stdout.write(JSON.stringify({ ok: true, data: { chains: [{ chainId: 8453, tokens: [{ token: "USDC", amount: "1.25", usdValue: "1.25", assetId: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", name: "USD Coin", type: "erc20", decimals: 6, amountRaw: "1250000" }, { token: "ETH", amount: "0.01", usdValue: "20", assetId: "eip155:8453/slip44:60", name: "Ether", type: "native", amountRaw: "10000000000000000" }] }] } }));\n` +
    `} else if (command === "swap quote" && args.includes("--help")) {\n` +
    `  process.stdout.write(JSON.stringify({ ok: true, data: { command: { id: "swap quote", usage: "mm swap quote --from <token> --to <token> --amount <amount> --from-chain-id <chain-id> [--to-chain-id <chain-id>] [--slippage <percent>] [--strategy <strategy>] [--all-quotes]", flags: [{ long: "--from" }, { long: "--to" }, { long: "--amount" }, { long: "--from-chain-id" }, { long: "--to-chain-id" }, { long: "--slippage" }, { long: "--strategy" }, { long: "--all-quotes" }] }, globalFlags: [{ long: "--toon" }] } }));\n` +
    `} else if (args[0] === "transfer" && args.includes("--help")) {\n` +
    `  process.stdout.write(JSON.stringify({ ok: true, data: { command: { id: "transfer", usage: "mm transfer --to <address> --amount <value> --chain-id <id> --token <asset> [--wallet-timeout <seconds>]", flags: [{ long: "--to" }, { long: "--amount" }, { long: "--chain-id" }, { long: "--token" }, { long: "--wallet-timeout" }] }, globalFlags: [{ long: "--toon" }] } }));\n` +
    `} else if (command === "swap quote" && args.includes("--from-chain-id") && !args.includes("--from-chain") && !args.includes("--to-chain")) {\n` +
    `  const slippage = Number(args[args.indexOf("--slippage") + 1]);\n` +
    `  const quote = { quoteId: "smoke-private-quote-handle", srcChainId: 8453, destChainId: 8453, srcAssetAmount: "1250000", destAssetAmount: "500000000000000", minDestAssetAmount: "497500000000000", srcAsset: { address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", assetId: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", chainId: 8453, symbol: "USDC", decimals: 6 }, destAsset: { assetId: "eip155:8453/slip44:60", chainId: 8453, symbol: "ETH", decimals: 18 }, feeData: { metabridge: { usd: "0.01" } }, gasSponsored: false, gasIncluded: false, gasIncluded7702: false, networkFee: { amount: "0.00001", symbol: "ETH" }, slippage, requiresApproval: true };\n` +
    `  const alternative = { ...quote, quoteId: "smoke-private-alternative-handle", destAssetAmount: "499000000000000", minDestAssetAmount: "496000000000000", feeData: { metabridge: { usd: "0.02" } } };\n` +
    `  process.stdout.write(JSON.stringify({ ok: true, data: { quoteId: quote.quoteId, quote, allQuotes: [quote, alternative], strategy: ["cost", "speed"], warnings: [] } }));\n` +
    `} else if (command === "swap execute" && args.includes("--help")) {\n` +
    `  appendFileSync(${JSON.stringify(readOnlyProbePath)}, process.env.MM_PASSWORD ? "credential-present\\n" : "clean\\n", "utf8");\n` +
    `  process.stdout.write(JSON.stringify({ ok: true, data: { command: { id: "swap execute", usage: "mm swap execute --quote-id <id> [--wallet-timeout <seconds>]", flags: [{ long: "--quote-id" }, { long: "--wallet-timeout" }] }, globalFlags: [{ long: "--toon" }] } }));\n` +
    `} else if (args.slice(0, 3).join(" ") === "wallet requests watch" && args.includes("--help")) {\n` +
    `  process.stdout.write(JSON.stringify({ ok: true, data: { command: { id: "wallet requests watch", usage: "mm wallet requests watch <polling-id> [--wallet-timeout <seconds>]", flags: [{ long: "--wallet-timeout" }] }, globalFlags: [{ long: "--toon" }] } }));\n` +
    `} else if (command === "swap status" && args.includes("--help")) {\n` +
    `  process.stdout.write(JSON.stringify({ ok: true, data: { command: { id: "swap status", usage: "mm swap status --quote-id <id>", flags: [{ long: "--quote-id" }] }, globalFlags: [{ long: "--toon" }] } }));\n` +
    `} else if (command === "swap execute" && args.includes("--quote-id") && args[args.indexOf("--wallet-timeout") + 1] === "600") {\n` +
    `  appendFileSync(${JSON.stringify(executeCountPath)}, process.env.MM_PASSWORD ? "credential-present\\n" : "spawned\\n", "utf8");\n` +
    `  process.stdout.write(${JSON.stringify(completedOutput)});\n` +
    `} else if (command === "swap status") {\n` +
    `  process.stdout.write("status: COMPLETED\\ntransactionHash: 0x" + "b".repeat(64) + "\\n");\n` +
    `} else {\n` +
    `  process.stderr.write("unexpected fake mm command");\n` +
    `  process.exitCode = 2;\n` +
    `}\n`;
}

function runStandaloneConsent(input) {
  const tokenArguments = input.previewIntentToken
    ? ["--preview-intent-token", input.previewIntentToken]
    : [];
  const result = spawnSync(
    process.execPath,
    [
      input.skillScriptPath,
      "consent",
      ...tokenArguments,
      "--confirm", "EXECUTE_REAL_SWAPS",
    ],
    {
      cwd: input.cwd,
      encoding: "utf8",
      env: smokeEnvironment(input.stateRoot, input.fakeMmPath),
      timeout: 30_000,
      windowsHide: true,
    },
  );
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`standalone consent failed (${String(result.status)}): ${result.stderr}`);
  }
  const output = JSON.parse(result.stdout || "{}");
  if (
    !isRecord(output) ||
    output["mode"] !== "consent" ||
    typeof output["consentProof"] !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/u.test(output["consentProof"])
  ) {
    throw new Error("standalone consent did not return a bounded one-time proof");
  }
  if (input.previewIntentToken && JSON.stringify(output).includes(input.previewIntentToken)) {
    throw new Error("standalone consent echoed the Preview token");
  }
  return output["consentProof"];
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonStderr(value) {
  const normalized = (value || "{}").trim();
  const objectStart = normalized.indexOf("{");
  const objectEnd = normalized.lastIndexOf("}");
  if (objectStart >= 0 && objectEnd >= objectStart) {
    return JSON.parse(normalized.slice(objectStart, objectEnd + 1));
  }
  return JSON.parse(normalized);
}

function parseBoundedPublicFailure(value) {
  try {
    const parsed = parseJsonStderr(value);
    return {
      code: typeof parsed?.code === "string" ? parsed.code.slice(0, 64) : "UNCLASSIFIED",
      error: typeof parsed?.error === "string" ? parsed.error.slice(0, 160) : "No public error was returned",
    };
  } catch {
    return { code: "UNCLASSIFIED", error: "No public error was returned" };
  }
}
