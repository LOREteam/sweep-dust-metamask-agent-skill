import { createConfiguredAgentWalletAdapter } from "./agentWallet/agentWalletFactory.js";
import { formatCliError } from "./cli/errorOutput.js";
import {
  previewBenchmarkHelp,
  runLiveReadonlyPreviewBenchmarkCli,
  runLocalPreviewBenchmarkCli,
} from "./cli/previewBenchmark.js";
import { runLiveReadonlyMatrix } from "./cli/liveReadonlyMatrix.js";
import {
  liveReadonlyAllSupportedScanConcurrency,
  liveReadonlyAllSupportedScanTimeoutMs,
  liveReadonlyCliEnv,
  liveReadonlyCommandTimeoutMs,
  liveReadonlyMatrixTimeoutMs,
  liveReadonlyRetryDelayMs,
} from "./liveReadonlyMatrix.js";

try {
  const argv = process.argv.slice(2);
  const liveReadonly = argv.includes("--live-readonly");
  const help = previewBenchmarkHelp(argv, liveReadonly ? "live-readonly" : "local");
  if (help) {
    process.stdout.write(help);
  } else if (liveReadonly) {
    const env = liveReadonlyCliEnv(process.argv, process.env);
    const matrixTimeoutMs = liveReadonlyMatrixTimeoutMs(env);
    const agentWallet = createConfiguredAgentWalletAdapter({
      env,
      commandTimeoutMs: liveReadonlyCommandTimeoutMs(env),
      readOnlyRetryDelayMs: liveReadonlyRetryDelayMs(env),
    });
    process.stdout.write(await runLiveReadonlyPreviewBenchmarkCli(
      () => runLiveReadonlyMatrix({
        env,
        agentWallet,
        maxDurationMs: matrixTimeoutMs,
        allSupportedScanMaxDurationMs: liveReadonlyAllSupportedScanTimeoutMs(env, matrixTimeoutMs),
        allSupportedScanConcurrency: liveReadonlyAllSupportedScanConcurrency(process.argv, env),
      }),
      argv,
    ));
  } else {
    process.stdout.write(await runLocalPreviewBenchmarkCli(argv));
  }
} catch (error) {
  process.stdout.write(`${JSON.stringify(formatCliError(error), null, 2)}\n`);
  process.exitCode = 1;
}
