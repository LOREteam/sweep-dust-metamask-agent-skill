import {
  doctorHelp,
  formatDoctorOfflineSummaryOnlyReport,
  formatDoctorSummaryOnlyReport,
  parseDoctorCliArgs,
  runDoctorReport,
} from "./cli/doctor.js";

try {
  const options = parseDoctorCliArgs(process.argv.slice(2));
  if (options.help) {
    console.log(doctorHelp());
  } else {
    if (!options.offline) {
      await import("./loadDotenv.js");
    }
    const report = await runDoctorReport({ offline: options.offline });
    const output = options.offline && options.summaryOnly
      ? formatDoctorOfflineSummaryOnlyReport(report)
      : options.summaryOnly
        ? formatDoctorSummaryOnlyReport(report)
        : report;
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = report.ok ? 0 : 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
