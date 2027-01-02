import { describe, it, expect, afterAll, jest } from "@jest/globals";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

// A tmp dir stands in for ~/.cognigy-plugin so the install never touches the
// real home dir. Created here so the mock factory (hoisted) can close over it.
const FAKE_HOME = mkdtempSync(join(tmpdir(), "cognigy-deskhome-"));

const runNpm = jest.fn(() => ({ status: 0, error: undefined }));

jest.unstable_mockModule("../install/npmRunner.js", () => ({
  runNpm,
  resolveNpmCli: () => null,
  quoteWinArgs: (a: string[]) => a,
}));
jest.unstable_mockModule("../install/desktopLauncher.js", () => ({
  USER_HOME_DIR: FAKE_HOME,
  DESKTOP_LAUNCHER_FILE: join(FAKE_HOME, "desktop-launch.mjs"),
  writeDesktopLauncher: () => join(FAKE_HOME, "desktop-launch.mjs"),
}));

const {
  describeDesktopCredentials,
  desktopConfigHasPlainKey,
  installClaudeDesktop,
  moveDesktopConfigKey,
  scrubDesktopBackup,
  uninstallClaudeDesktop,
  ENGINE_PREFIX,
  purgeUserHome,
} = await import("../install/claudeDesktop.js");
const { KeyNotSavedError, NoCredentialStoreError } =
  await import("../credentials.js");
const { memorySecretStore } = await import("./fixtures/memorySecretStore.js");

const tmpDirs: string[] = [FAKE_HOME];
function freshConfigPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "cognigy-deskcfg-"));
  tmpDirs.push(dir);
  return join(dir, "claude_desktop_config.json");
}
afterAll(() => {
  while (tmpDirs.length)
    rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
});

const CREDS = {
  COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
  COGNIGY_API_KEY: "secret-key",
};

describe("installClaudeDesktop", () => {
  it("installs the engine into the per-user prefix and writes a 0600 config", () => {
    const configPath = freshConfigPath();
    const store = memorySecretStore();
    const result = installClaudeDesktop(CREDS, configPath, { store });

    // Engine install ran against the per-user prefix.
    expect(runNpm).toHaveBeenCalled();
    const args = (runNpm.mock.calls[0] as unknown as [string[]])[0];
    expect(args).toContain("install");
    expect(args).toContain("@cognigy/plugin-engine@latest");
    expect(args).toContain(ENGINE_PREFIX);

    // Config written with our server entry, owner-only.
    const cfg = JSON.parse(readFileSync(configPath, "utf8"));
    expect(cfg.mcpServers.Cognigy.args).toEqual([
      join(FAKE_HOME, "desktop-launch.mjs"),
    ]);
    // The key is in the credential store; the file holds a reference to it.
    expect(cfg.mcpServers.Cognigy.env).toEqual({
      COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
      COGNIGY_API_KEY_REF: "keychain:claude-desktop",
    });
    expect(readFileSync(configPath, "utf8")).not.toContain("secret-key");
    expect(store.entries.get("claude-desktop")).toBe("secret-key");
    expect(result.keyLocation).toBe("API key in the macOS Keychain");
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(result.backupPath).toBeUndefined();
  });

  it("refuses to write the key into the file without consent", () => {
    const configPath = freshConfigPath();
    expect(() =>
      installClaudeDesktop(CREDS, configPath, { store: null }),
    ).toThrow(NoCredentialStoreError);
    expect(existsSync(configPath)).toBe(false);
  });

  it("writes the key into the file where no store works and the user agreed", () => {
    const configPath = freshConfigPath();
    const result = installClaudeDesktop(CREDS, configPath, {
      store: null,
      allowPlaintext: true,
    });
    const cfg = JSON.parse(readFileSync(configPath, "utf8"));
    expect(cfg.mcpServers.Cognigy.env).toEqual(CREDS);
    expect(result.keyLocation).toMatch(/unencrypted/);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
  });

  it("backs up an existing config and preserves other servers", () => {
    const configPath = freshConfigPath();
    writeFileSync(
      configPath,
      JSON.stringify({ mcpServers: { other: { command: "x", args: [] } } }),
    );

    const result = installClaudeDesktop(CREDS, configPath, {
      store: memorySecretStore(),
    });

    expect(result.backupPath).toBe(`${configPath}.bak`);
    expect(existsSync(result.backupPath as string)).toBe(true);
    const cfg = JSON.parse(readFileSync(configPath, "utf8"));
    expect(cfg.mcpServers.other).toEqual({ command: "x", args: [] });
    expect(cfg.mcpServers.Cognigy).toBeDefined();
  });

  it("keeps the first pristine backup across re-runs", () => {
    const configPath = freshConfigPath();
    const original = JSON.stringify({
      mcpServers: { other: { command: "x" } },
    });
    writeFileSync(configPath, original);

    const store = memorySecretStore();
    installClaudeDesktop(CREDS, configPath, { store }); // backs up the pristine original
    installClaudeDesktop(CREDS, configPath, { store }); // must NOT clobber the .bak

    const backup = JSON.parse(readFileSync(`${configPath}.bak`, "utf8"));
    expect(backup.mcpServers.Cognigy).toBeUndefined(); // still the pristine file
    expect(backup.mcpServers.other).toEqual({ command: "x" });
  });

  it("never writes the key into the file when the store fails", () => {
    // Consent to a file is for a machine without a store, not for a store
    // that is locked or refused the value.
    const configPath = freshConfigPath();
    expect(() =>
      installClaudeDesktop(CREDS, configPath, {
        store: memorySecretStore({ failWith: "the keychain is locked" }),
        allowPlaintext: true,
      }),
    ).toThrow(KeyNotSavedError);
    expect(existsSync(configPath)).toBe(false);
  });

  it("switches URL and key together on a re-install for another tenant", () => {
    const configPath = freshConfigPath();
    const store = memorySecretStore();
    installClaudeDesktop(CREDS, configPath, { store });
    installClaudeDesktop(
      {
        COGNIGY_API_BASE_URL: "https://api.customer.example",
        COGNIGY_API_KEY: "customer-key",
      },
      configPath,
      { store },
    );

    const cfg = JSON.parse(readFileSync(configPath, "utf8"));
    expect(cfg.mcpServers.Cognigy.env).toEqual({
      COGNIGY_API_BASE_URL: "https://api.customer.example",
      COGNIGY_API_KEY_REF: "keychain:claude-desktop-2",
    });
    expect([...store.entries]).toEqual([["claude-desktop-2", "customer-key"]]);
  });

  // Root writes to a read-only file anyway.
  (process.getuid?.() === 0 ? it.skip : it)(
    "keeps the old URL with the old key when the config cannot be written",
    () => {
      const configPath = freshConfigPath();
      const store = memorySecretStore();
      installClaudeDesktop(CREDS, configPath, { store });
      const before = readFileSync(configPath, "utf8");

      chmodSync(configPath, 0o400);
      try {
        expect(() =>
          installClaudeDesktop(
            {
              COGNIGY_API_BASE_URL: "https://api.customer.example",
              COGNIGY_API_KEY: "customer-key",
            },
            configPath,
            { store },
          ),
        ).toThrow();
      } finally {
        chmodSync(configPath, 0o600);
      }

      // Desktop still starts the engine with the old URL and the old key.
      expect(readFileSync(configPath, "utf8")).toBe(before);
      expect([...store.entries]).toEqual([["claude-desktop", "secret-key"]]);
    },
  );

  it("keeps the API key out of the backup it makes", () => {
    // A config from an installer before the credential store, never backed up:
    // the first re-install would copy the key into the .bak.
    const configPath = freshConfigPath();
    writeFileSync(
      configPath,
      JSON.stringify({
        preferences: { theme: "dark" },
        mcpServers: {
          other: { command: "x", env: { COGNIGY_API_KEY: "not-ours" } },
          Cognigy: { command: "/abs/node", args: [], env: { ...CREDS } },
        },
      }),
    );

    const result = installClaudeDesktop(CREDS, configPath, {
      store: memorySecretStore(),
    });

    const backupText = readFileSync(result.backupPath as string, "utf8");
    expect(backupText).not.toContain("secret-key");
    const backup = JSON.parse(backupText);
    expect(backup.preferences).toEqual({ theme: "dark" });
    expect(backup.mcpServers.other.env.COGNIGY_API_KEY).toBe("not-ours");
    expect(backup.mcpServers.Cognigy.env).toEqual({
      COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
    });
    expect(statSync(result.backupPath as string).mode & 0o777).toBe(0o600);
    expect(readFileSync(configPath, "utf8")).not.toContain("secret-key");
  });

  it("removes the API key from a backup an earlier installer made", () => {
    const configPath = freshConfigPath();
    const legacy = JSON.stringify({
      mcpServers: { Cognigy: { command: "/abs/node", env: { ...CREDS } } },
    });
    writeFileSync(configPath, legacy);
    writeFileSync(`${configPath}.bak`, legacy);

    installClaudeDesktop(CREDS, configPath, { store: memorySecretStore() });

    expect(readFileSync(`${configPath}.bak`, "utf8")).not.toContain(
      "secret-key",
    );
  });

  it("throws when the engine install fails", () => {
    runNpm.mockReturnValueOnce({ status: 1, error: undefined });
    expect(() =>
      installClaudeDesktop(CREDS, freshConfigPath(), {
        store: memorySecretStore(),
      }),
    ).toThrow(/Failed to install/);
  });
});

describe("moveDesktopConfigKey", () => {
  /** A config as an installer from before the credential store wrote it. */
  function legacyConfig(): string {
    const configPath = freshConfigPath();
    writeFileSync(
      configPath,
      JSON.stringify({
        preferences: { theme: "dark" },
        mcpServers: {
          other: { command: "x", env: { COGNIGY_API_KEY: "not-ours" } },
          Cognigy: {
            command: "/abs/node",
            args: ["/abs/launch.mjs"],
            env: { ...CREDS, COGNIGY_LOG_LEVEL: "debug" },
          },
        },
      }),
    );
    return configPath;
  }

  it("moves our entry's key into the store and keeps everything else", () => {
    const configPath = legacyConfig();
    const store = memorySecretStore();
    expect(desktopConfigHasPlainKey(configPath)).toBe(true);

    expect(moveDesktopConfigKey(configPath, { store })).toEqual({
      file: configPath,
      moved: true,
      detail: "macOS Keychain",
    });

    expect(store.entries.get("claude-desktop")).toBe("secret-key");
    const cfg = JSON.parse(readFileSync(configPath, "utf8"));
    expect(cfg.mcpServers.Cognigy).toEqual({
      command: "/abs/node",
      args: ["/abs/launch.mjs"],
      env: {
        COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
        COGNIGY_LOG_LEVEL: "debug",
        COGNIGY_API_KEY_REF: "keychain:claude-desktop",
      },
    });
    expect(cfg.preferences).toEqual({ theme: "dark" });
    expect(cfg.mcpServers.other.env.COGNIGY_API_KEY).toBe("not-ours");
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(desktopConfigHasPlainKey(configPath)).toBe(false);
    // Nothing left to move.
    expect(moveDesktopConfigKey(configPath, { store })).toBeNull();
  });

  it("leaves the file as it is when the store fails", () => {
    const configPath = legacyConfig();
    const before = readFileSync(configPath, "utf8");
    const result = moveDesktopConfigKey(configPath, {
      store: memorySecretStore({ failWith: "the keychain is locked" }),
    });
    expect(result).toEqual({
      file: configPath,
      moved: false,
      detail: "the keychain is locked",
    });
    expect(readFileSync(configPath, "utf8")).toBe(before);
  });

  it("has nothing to do without our entry or without a file", () => {
    const store = memorySecretStore();
    const configPath = freshConfigPath();
    expect(moveDesktopConfigKey(configPath, { store })).toBeNull();
    writeFileSync(configPath, JSON.stringify({ mcpServers: { other: {} } }));
    expect(moveDesktopConfigKey(configPath, { store })).toBeNull();
    writeFileSync(configPath, "{ not json");
    expect(moveDesktopConfigKey(configPath, { store })).toBeNull();
    expect(store.writes).toBe(0);
  });
});

describe("scrubDesktopBackup", () => {
  it("removes our key from the backup and keeps the rest", () => {
    const configPath = freshConfigPath();
    writeFileSync(
      `${configPath}.bak`,
      JSON.stringify({
        mcpServers: {
          other: { command: "x" },
          Cognigy: { command: "/abs/node", env: { ...CREDS } },
        },
      }),
    );

    expect(scrubDesktopBackup(configPath)).toBe(true);
    const backup = JSON.parse(readFileSync(`${configPath}.bak`, "utf8"));
    expect(backup.mcpServers.other).toEqual({ command: "x" });
    expect(backup.mcpServers.Cognigy.env).toEqual({
      COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
    });
    // Nothing left to remove.
    expect(scrubDesktopBackup(configPath)).toBe(false);
  });

  it("leaves a backup without our key, or without a backup, alone", () => {
    const configPath = freshConfigPath();
    expect(scrubDesktopBackup(configPath)).toBe(false);
    const original = '{ "mcpServers": { "other": { "command": "x" } } }';
    writeFileSync(`${configPath}.bak`, original);
    expect(scrubDesktopBackup(configPath)).toBe(false);
    writeFileSync(`${configPath}.bak`, "{ not json");
    expect(scrubDesktopBackup(configPath)).toBe(false);
    expect(readFileSync(`${configPath}.bak`, "utf8")).toBe("{ not json");
  });
});

describe("describeDesktopCredentials", () => {
  it("says where the connector's key is, without reading it", () => {
    const configPath = freshConfigPath();
    expect(describeDesktopCredentials(configPath)).toBeNull();

    installClaudeDesktop(CREDS, configPath, { store: memorySecretStore() });
    expect(describeDesktopCredentials(configPath)).toBe(
      "API key in the macOS Keychain",
    );

    installClaudeDesktop(CREDS, configPath, {
      store: null,
      allowPlaintext: true,
    });
    expect(describeDesktopCredentials(configPath)).toBe(
      `API key unencrypted in ${configPath}`,
    );
  });
});

describe("uninstallClaudeDesktop", () => {
  it("removes the connector's key from the store with the connector", () => {
    const configPath = freshConfigPath();
    const store = memorySecretStore();
    installClaudeDesktop(CREDS, configPath, { store });
    expect(store.entries.has("claude-desktop")).toBe(true);

    const result = uninstallClaudeDesktop(configPath, false, { store });
    expect(result.removedEntry).toBe(true);
    expect(result.storedKey).toBe("removed");
    expect(store.entries.has("claude-desktop")).toBe(false);
  });

  it("reports a key the store did not let go of", () => {
    const configPath = freshConfigPath();
    installClaudeDesktop(CREDS, configPath, { store: memorySecretStore() });
    const result = uninstallClaudeDesktop(configPath, false, {
      store: memorySecretStore({ failWith: "the keychain is locked" }),
    });
    expect(result.removedEntry).toBe(true);
    expect(result.storedKey).toBe("failed");
  });

  it("leaves the store alone when there was no connector", () => {
    const configPath = freshConfigPath();
    writeFileSync(configPath, JSON.stringify({ mcpServers: {} }));
    const store = memorySecretStore();
    store.entries.set("claude-desktop", "k");
    const result = uninstallClaudeDesktop(configPath, false, { store });
    expect(result.storedKey).toBe("absent");
    expect(store.entries.has("claude-desktop")).toBe(true);
  });
});

describe("purgeUserHome", () => {
  // Runs last on purpose: it deletes the fake ~/.cognigy-plugin the install
  // tests above write into.
  it("deletes ~/.cognigy-plugin and reports whether anything was there", () => {
    mkdirSync(FAKE_HOME, { recursive: true });
    writeFileSync(join(FAKE_HOME, "config.json"), "{}");

    expect(purgeUserHome()).toBe(true);
    expect(existsSync(FAKE_HOME)).toBe(false);
    expect(purgeUserHome()).toBe(false); // already gone
  });
});
