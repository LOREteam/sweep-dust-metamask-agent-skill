import { configureSkillRuntimeEnvironment } from "./skillRuntimeEnvironment.js";

configureSkillRuntimeEnvironment({ runtimeUrl: import.meta.url });

const [{ runSkillRuntimeCommand }, { formatSkillRuntimePreviewOutput: formatWholeBatchPreviewOutput }, { formatCliError }, { SweepDustError }] = await Promise.all([
  import("./skills/skillRuntimeCli.js"),
  import("./skills/skillRuntimeOutput.js"),
  import("./cli/errorOutput.js"),
  import("./domain/errors.js"),
]);
try {
  const rawArgs = process.argv.slice(2);
  const runtimeArgs = rawArgs[0] === "--preflight"
    ? ["preflight", ...rawArgs.slice(1)]
    : rawArgs;
  const progressJsonl = runtimeArgs.includes("--progress-jsonl");
  const result = await runSkillRuntimeCommand(runtimeArgs, {
    ...(progressJsonl
      ? {
        onProgress: (event) => {
          process.stderr.write(`${JSON.stringify({ type: "sweep_progress", ...event }, jsonReplacer)}\n`);
        },
      }
      : {}),
  });
  const previewCommand =
    runtimeArgs[0] === "preview" ||
    runtimeArgs[0] === "refine" ||
    runtimeArgs[0] === "inventory";
  const output = previewCommand
    ? formatWholeBatchPreviewOutput(result)
    : result;
  process.stdout.write(`${JSON.stringify(output, jsonReplacer, 2)}\n`);
} catch (error) {
  process.stderr.write(`${JSON.stringify(formatCliError(error), jsonReplacer, 2)}\n`);
  process.exitCode = error instanceof SweepDustError ? 1 : 1;
}

function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}
