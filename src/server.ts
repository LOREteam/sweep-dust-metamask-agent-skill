import "./loadDotenv.js";

import { createUiBootstrapToken, startHttpServer } from "./server/httpServer.js";
import { localLoopbackUrl, openLocalLoopbackBrowser } from "./server/localLoopback.js";

const uiBootstrapToken = createUiBootstrapToken();
const server = startHttpServer(undefined, uiBootstrapToken);
server.once("listening", () => {
  if (process.env["SWEEP_DUST_OPEN_BROWSER"] === "false") {
    return;
  }
  const address = server.address();
  if (typeof address !== "object" || !address) {
    return;
  }
  openLocalLoopbackBrowser(localLoopbackUrl(address.port, uiBootstrapToken));
});
let shuttingDown = false;

function requestShutdown(): void {
  if (shuttingDown) {
    process.exit(1);
  }
  shuttingDown = true;
  const forcedExit = setTimeout(() => process.exit(1), 30_000);
  server.once("sweepDustDrained", () => {
    clearTimeout(forcedExit);
  });
  server.close();
}

process.once("SIGINT", requestShutdown);
process.once("SIGTERM", requestShutdown);
