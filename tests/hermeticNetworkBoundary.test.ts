import { createServer } from "node:http";
import { connect } from "node:net";

import { describe, expect, it } from "vitest";

import {
  TestExternalNetworkBlockedError,
  isTestLoopbackHost,
} from "./setupNetworkBoundary.js";

describe("Vitest hermetic network boundary", () => {
  it("is installed in every test worker", () => {
    expect(process.env.SWEEP_DUST_TEST_NETWORK_BOUNDARY).toBe("loopback-only");
  });

  it("rejects external fetch and TCP targets before creating a socket", async () => {
    await expect(fetch("https://example.invalid/no-network")).rejects.toMatchObject({
      code: "SWEEP_DUST_TEST_EXTERNAL_NETWORK_BLOCKED",
    });
    expect(() => connect({ host: "203.0.113.1", port: 443 })).toThrow(
      TestExternalNetworkBlockedError,
    );
  });

  it("allows only explicit loopback host forms", () => {
    expect(isTestLoopbackHost("localhost")).toBe(true);
    expect(isTestLoopbackHost("127.0.0.1")).toBe(true);
    expect(isTestLoopbackHost("::1")).toBe(true);
    expect(isTestLoopbackHost("example.invalid")).toBe(false);
    expect(isTestLoopbackHost("127.0.0.2")).toBe(false);
  });

  it("keeps loopback HTTP available to integration tests", async () => {
    const server = createServer((_request, response) => {
      response.end("loopback-ok");
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (address === null || typeof address === "string") {
        throw new Error("Loopback test server did not expose a TCP port");
      }
      const response = await fetch(`http://127.0.0.1:${address.port}/health`);
      expect(await response.text()).toBe("loopback-ok");
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });
});
