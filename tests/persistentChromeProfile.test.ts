import { describe, expect, it } from "vitest";

import {
  detectWeb3PersistentChromeProfileLock,
  persistentChromeProbeChildEnv,
  persistentChromeUserDataDir,
  resolvePersistentChromeUserDataDir,
  web3PersistentChromeProfileDirectory,
} from "../src/browser/persistentChromeProfile.js";

describe("persistent Chrome Profile 7 guard", () => {
  it("does not forward wallet or application secrets to the Chrome lock probe", () => {
    expect(persistentChromeProbeChildEnv({
      SystemRoot: "C:\\Windows",
      PATH: "safe-path",
      TEMP: "safe-temp",
      MM_PASSWORD: "wallet-password",
      MM_MNEMONIC: "wallet-mnemonic",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "state-secret",
      SWEEP_DUST_API_TOKEN: "api-secret",
    })).toEqual({
      SystemRoot: "C:\\Windows",
      PATH: "safe-path",
      TEMP: "safe-temp",
    });
  });

  it("derives the Chrome user data directory from the current Windows profile", () => {
    expect(resolvePersistentChromeUserDataDir(
      { LOCALAPPDATA: "D:\\Users\\alice\\AppData\\Local" },
      "D:\\Users\\fallback",
    )).toBe("D:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\User Data");
    expect(resolvePersistentChromeUserDataDir({}, "D:\\Users\\fallback"))
      .toBe("D:\\Users\\fallback\\AppData\\Local\\Google\\Chrome\\User Data");
  });

  it("uses PowerShell Get-Process detection instead of tasklist", async () => {
    let script = "";

    await detectWeb3PersistentChromeProfileLock({
      runPowerShell: async (value) => {
        script = value;
        return { stdout: "" };
      },
    });

    expect(script).toContain("Get-Process chrome");
    expect(script).toContain("Get-CimInstance Win32_Process");
    expect(script.toLowerCase()).not.toContain("tasklist");
  });

  it("reports Profile 7 as busy when an active Chrome command line uses it", async () => {
    const state = await detectWeb3PersistentChromeProfileLock({
      runPowerShell: async () => ({
        stdout: JSON.stringify([
          {
            Id: 101,
            CommandLine:
              `chrome.exe --user-data-dir="${persistentChromeUserDataDir}" --profile-directory="${web3PersistentChromeProfileDirectory}"`,
          },
          {
            Id: 202,
            CommandLine: "chrome.exe --profile-directory=\"Profile 6\"",
          },
        ]),
      }),
    });

    expect(state).toEqual({
      userDataDir: persistentChromeUserDataDir,
      profileDirectory: web3PersistentChromeProfileDirectory,
      busy: true,
      processIds: [101],
      detection: "powershell-get-process",
      skipReason:
        "Persistent Chrome Profile 7 is already in use; attach to the existing browser or skip this browser smoke.",
    });
  });

  it("ignores other Chrome profiles", async () => {
    const state = await detectWeb3PersistentChromeProfileLock({
      runPowerShell: async () => ({
        stdout: JSON.stringify({
          Id: 202,
          CommandLine: "chrome.exe --profile-directory=\"Profile 6\"",
        }),
      }),
    });

    expect(state.busy).toBe(false);
    expect(state.processIds).toEqual([]);
    expect(state.skipReason).toBeUndefined();
  });
});
