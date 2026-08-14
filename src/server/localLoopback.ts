import { spawn } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

const browserLauncherEnvAllowlist = new Set([
  "APPDATA",
  "COMSPEC",
  "DBUS_SESSION_BUS_ADDRESS",
  "DESKTOP_SESSION",
  "DISPLAY",
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOCALAPPDATA",
  "PATH",
  "PATHEXT",
  "SHELL",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USER",
  "USERNAME",
  "USERPROFILE",
  "WAYLAND_DISPLAY",
  "WINDIR",
  "XAUTHORITY",
  "XDG_CURRENT_DESKTOP",
  "XDG_RUNTIME_DIR",
]);

export function localLoopbackUrl(port: number, uiBootstrapToken: string): string {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Loopback browser URL requires a bound TCP port.");
  }
  if (!/^[A-Za-z0-9_-]{43}$/u.test(uiBootstrapToken)) {
    throw new Error("Loopback browser URL requires a 32-byte bootstrap token.");
  }
  return `http://127.0.0.1:${port}/bootstrap?token=${encodeURIComponent(uiBootstrapToken)}`;
}

export function browserOpenCommandForLocalLoopback(
  platform: NodeJS.Platform,
  url: string,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[] } | undefined {
  const parsed = new URL(url);
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.pathname !== "/bootstrap" ||
    parsed.hash ||
    !/^[A-Za-z0-9_-]{43}$/u.test(parsed.searchParams.get("token") ?? "") ||
    [...parsed.searchParams.entries()].length !== 1
  ) {
    throw new Error("Refusing to open a non-loopback browser URL.");
  }
  if (!parsed.port) {
    throw new Error("Refusing to open a loopback URL without a port.");
  }

  if (platform === "win32") {
    const systemRoot = Object.entries(env).find(([key]) => key.toUpperCase() === "SYSTEMROOT")?.[1]
      ?? Object.entries(env).find(([key]) => key.toUpperCase() === "WINDIR")?.[1];
    if (!systemRoot || !isAbsolute(systemRoot)) {
      return undefined;
    }
    return { command: resolve(systemRoot, "System32", "cmd.exe"), args: ["/d", "/s", "/c", "start", "", url] };
  }
  if (platform === "darwin") {
    return { command: "/usr/bin/open", args: [url] };
  }
  if (platform === "linux") {
    return { command: "/usr/bin/xdg-open", args: [url] };
  }
  return undefined;
}

export function localLoopbackBrowserEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => browserLauncherEnvAllowlist.has(key.toUpperCase())),
  );
}

export function openLocalLoopbackBrowser(url: string): boolean {
  const command = browserOpenCommandForLocalLoopback(process.platform, url);
  if (!command) {
    return false;
  }
  if (!trustedRegularHelper(command.command)) {
    return false;
  }
  try {
    const child = spawn(command.command, command.args, {
      detached: true,
      env: localLoopbackBrowserEnv(),
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function trustedRegularHelper(path: string): boolean {
  if (!isAbsolute(path)) {
    return false;
  }
  try {
    const metadata = lstatSync(path);
    return metadata.isFile() && !metadata.isSymbolicLink() && realpathSync(path) === path;
  } catch {
    return false;
  }
}
