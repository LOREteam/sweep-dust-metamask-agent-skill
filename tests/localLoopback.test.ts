import { describe, expect, it } from "vitest";

import {
  browserOpenCommandForLocalLoopback,
  localLoopbackBrowserEnv,
  localLoopbackUrl,
} from "../src/server/localLoopback.js";

describe("local loopback browser launcher", () => {
  const bootstrapToken = "a".repeat(43);

  it("uses only a bound IPv4 loopback URL", () => {
    expect(localLoopbackUrl(49152, bootstrapToken)).toBe(
      `http://127.0.0.1:49152/bootstrap?token=${bootstrapToken}`,
    );
    expect(() => localLoopbackUrl(0, bootstrapToken)).toThrow("bound TCP port");
    expect(() => localLoopbackUrl(65_536, bootstrapToken)).toThrow("bound TCP port");
    expect(() => localLoopbackUrl(49152, "short")).toThrow("32-byte bootstrap token");
  });

  it("builds shell-free platform commands and rejects non-loopback URLs", () => {
    const url = localLoopbackUrl(49152, bootstrapToken);
    expect(browserOpenCommandForLocalLoopback("win32", url, { SystemRoot: "C:\\Windows", PATH: "C:\\attacker" })).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", "start", "", url],
    });
    expect(browserOpenCommandForLocalLoopback("win32", url, { PATH: "C:\\attacker" })).toBeUndefined();
    expect(browserOpenCommandForLocalLoopback("darwin", url)).toEqual({ command: "/usr/bin/open", args: [url] });
    expect(browserOpenCommandForLocalLoopback("linux", url)).toEqual({ command: "/usr/bin/xdg-open", args: [url] });
    expect(browserOpenCommandForLocalLoopback("aix", url)).toBeUndefined();
    expect(() => browserOpenCommandForLocalLoopback("win32", "https://example.invalid/")).toThrow("non-loopback");
    expect(() => browserOpenCommandForLocalLoopback("win32", "http://127.0.0.1:49152/")).toThrow("non-loopback");
  });

  it("does not forward wallet or application secrets to the browser process", () => {
    expect(localLoopbackBrowserEnv({
      PATH: "safe-path",
      TEMP: "safe-temp",
      DISPLAY: ":0",
      MM_PASSWORD: "wallet-password",
      MM_MNEMONIC: "wallet-mnemonic",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "state-secret",
      SWEEP_DUST_API_TOKEN: "api-secret",
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "preview-secret",
    })).toEqual({
      PATH: "safe-path",
      TEMP: "safe-temp",
      DISPLAY: ":0",
    });
  });
});
