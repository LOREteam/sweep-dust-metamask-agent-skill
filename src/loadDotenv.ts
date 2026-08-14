import { loadSafeDotenv } from "./config/safeDotenv.js";

const sqliteExperimentalWarning = "SQLite is an experimental feature and might change at any time";
const warningListeners = process.listeners("warning");
process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning" && warning.message === sqliteExperimentalWarning) {
    return;
  }
  for (const listener of warningListeners) {
    listener.call(process, warning);
  }
});

loadSafeDotenv();
