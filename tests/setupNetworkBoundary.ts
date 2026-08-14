import { syncBuiltinESMExports } from "node:module";
import net, { Socket } from "node:net";

const networkBoundaryEnvironmentKey = "SWEEP_DUST_TEST_NETWORK_BOUNDARY";
const networkBoundaryValue = "loopback-only";
const installedMarker = Symbol.for("sweep-dust.test-network-boundary-installed");

type BoundaryGlobal = typeof globalThis & {
  [installedMarker]?: boolean;
};

export class TestExternalNetworkBlockedError extends Error {
  readonly code = "SWEEP_DUST_TEST_EXTERNAL_NETWORK_BLOCKED";

  constructor() {
    super("External network access is disabled in ordinary tests");
    this.name = "TestExternalNetworkBlockedError";
  }
}

export function isTestLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === "localhost"
    || normalized === "127.0.0.1"
    || normalized === "::1"
    || normalized === "[::1]"
    || normalized === "::ffff:127.0.0.1";
}

function assertLoopbackUrl(input: Parameters<typeof fetch>[0]): void {
  const rawUrl = typeof input === "string"
    ? input
    : input instanceof URL
      ? input.href
      : input.url;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return;
  }
  if (
    (parsed.protocol === "http:" || parsed.protocol === "https:")
    && !isTestLoopbackHost(parsed.hostname)
  ) {
    throw new TestExternalNetworkBlockedError();
  }
}

function socketTargetHost(args: unknown[]): string | undefined {
  const first = args[0];
  if (typeof first === "number") {
    return typeof args[1] === "string" ? args[1] : "localhost";
  }
  if (typeof first === "string") {
    return undefined;
  }
  if (first && typeof first === "object") {
    const options = first as { host?: unknown; path?: unknown };
    if (typeof options.path === "string") {
      return undefined;
    }
    return typeof options.host === "string" ? options.host : "localhost";
  }
  return undefined;
}

export function installTestNetworkBoundary(): void {
  const boundaryGlobal = globalThis as BoundaryGlobal;
  if (boundaryGlobal[installedMarker]) {
    return;
  }
  boundaryGlobal[installedMarker] = true;
  process.env[networkBoundaryEnvironmentKey] = networkBoundaryValue;

  const originalFetch = globalThis.fetch;
  if (typeof originalFetch === "function") {
    globalThis.fetch = ((input, init) => {
      try {
        assertLoopbackUrl(input);
      } catch (error) {
        return Promise.reject(error);
      }
      return originalFetch(input, init);
    }) as typeof fetch;
  }

  const originalConnect = Socket.prototype.connect;
  Socket.prototype.connect = function guardedConnect(this: Socket, ...args: unknown[]) {
    const host = socketTargetHost(args);
    if (host !== undefined && !isTestLoopbackHost(host)) {
      throw new TestExternalNetworkBlockedError();
    }
    return Reflect.apply(originalConnect, this, args) as Socket;
  } as typeof Socket.prototype.connect;

  const originalNetConnect = net.connect;
  const guardedNetConnect = function guardedNetConnect(...args: unknown[]): Socket {
    const host = socketTargetHost(args);
    if (host !== undefined && !isTestLoopbackHost(host)) {
      throw new TestExternalNetworkBlockedError();
    }
    return Reflect.apply(originalNetConnect, net, args) as Socket;
  } as typeof net.connect;
  net.connect = guardedNetConnect;
  net.createConnection = guardedNetConnect as typeof net.createConnection;
  syncBuiltinESMExports();
}

installTestNetworkBoundary();
