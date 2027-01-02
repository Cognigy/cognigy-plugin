/**
 * Install the Cognigy MCP server into the standalone Claude Desktop app.
 *
 * Desktop launches MCP servers by command from claude_desktop_config.json. It
 * has no keychain and no `${user_config}` interpolation, so the server's `env`
 * is the only way to hand it credentials. The API key itself goes into the
 * operating system's credential store (credentials.ts) and `env` carries a
 * reference to it. Only where no store works, and the user agreed, is the key
 * written into the file itself, which is tightened to 0600 either way.
 *
 * Rather than point the config at `npx` (which GUI apps' minimal PATH often
 * can't resolve) or at the versioned engine's dist/index.js (which would freeze
 * the version), we point it at an absolute node + our Desktop launcher, which
 * auto-updates the engine on every boot. See desktopLauncher.ts.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import {
  API_KEY_REF_FIELD,
  deleteStoredApiKey,
  DESKTOP_ENTRY,
  parseKeyRef,
  reasonOf,
  stageApiKey,
  type KeyRemoval,
  type MoveResult,
  type SaveOptions,
  type StagedKey,
} from "../credentials.js";
import { SECRET_STORE_LABELS } from "../secretStore.js";
import type { UserConfigFile } from "../userConfigFile.js";
import {
  DESKTOP_LAUNCHER_FILE,
  USER_HOME_DIR,
  writeDesktopLauncher,
} from "./desktopLauncher.js";
import { ENGINE_PREFIX, installLauncherEngine } from "./launcherEngine.js";

const PKG = "@cognigy/plugin-engine";
export { ENGINE_PREFIX };
/** mcpServers key for our entry. Capitalized so Desktop shows "Cognigy". */
export const SERVER_KEY = "Cognigy";

export interface DesktopServerEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/**
 * Resolve the platform's claude_desktop_config.json path. `env` and `home` are
 * injectable for testing; defaults read the real process.
 */
export function resolveDesktopConfigPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (platform === "win32") {
    const appData = env.APPDATA || join(home, "AppData", "Roaming");
    return join(appData, "Claude", "claude_desktop_config.json");
  }
  if (platform === "darwin") {
    return join(
      home,
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json",
    );
  }
  // Linux and anything else.
  return join(home, ".config", "claude-desktop", "claude_desktop_config.json");
}

/**
 * Build the `mcpServers.cognigy` entry: absolute node + launcher + creds env.
 * With `keyRef` the env carries that reference into the credential store; with
 * none it carries the key itself.
 */
export function buildDesktopServerEntry(
  creds: UserConfigFile,
  nodePath: string = process.execPath,
  launcherPath: string = DESKTOP_LAUNCHER_FILE,
  keyRef: string | null = null,
): DesktopServerEntry {
  return {
    command: nodePath,
    args: [launcherPath],
    env: {
      COGNIGY_API_BASE_URL: creds.COGNIGY_API_BASE_URL ?? "",
      ...(keyRef
        ? { [API_KEY_REF_FIELD]: keyRef }
        : { COGNIGY_API_KEY: creds.COGNIGY_API_KEY ?? "" }),
    },
  };
}

/**
 * Merge our server entry into existing config text, preserving every other
 * server and top-level key. `existingText` is the raw file contents (or null
 * when the file is absent). A malformed/non-object file is treated as empty so
 * we never throw — but callers should back it up first. Returns pretty JSON.
 */
export function mergeDesktopConfig(
  existingText: string | null,
  entry: DesktopServerEntry,
): string {
  let root: Record<string, unknown> = {};
  if (existingText && existingText.trim()) {
    try {
      const parsed: unknown = JSON.parse(existingText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        root = parsed as Record<string, unknown>;
      }
    } catch {
      // Malformed — start fresh (caller has backed the original up).
    }
  }
  const existingServers = root.mcpServers;
  const servers: Record<string, unknown> =
    existingServers &&
    typeof existingServers === "object" &&
    !Array.isArray(existingServers)
      ? (existingServers as Record<string, unknown>)
      : {};
  root.mcpServers = { ...servers, [SERVER_KEY]: entry };
  return `${JSON.stringify(root, null, 2)}\n`;
}

export interface DesktopInstallResult {
  configPath: string;
  backupPath?: string;
  launcherPath: string;
  enginePrefix: string;
  /** Where the API key is now, for the installer's output. */
  keyLocation: string;
}

/** Our entry's `env` in a Desktop config text, or null when there is none. */
function cognigyEnv(text: string | null): {
  root: Record<string, unknown>;
  env: Record<string, unknown>;
} | null {
  if (!text) return null;
  try {
    const root = JSON.parse(text) as {
      mcpServers?: Record<string, { env?: Record<string, unknown> }>;
    };
    const env = root?.mcpServers?.[SERVER_KEY]?.env;
    if (!env || typeof env !== "object") return null;
    return { root: root as Record<string, unknown>, env };
  } catch {
    return null;
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

/**
 * Write a Desktop config, owner-only. In place and not through a rename: the
 * file is the user's and may be a symlink into their dotfiles.
 */
function writeDesktopConfig(configPath: string, text: string): void {
  writeFileSync(configPath, text, { mode: 0o600 });
  // Owner-only either way: without a credential store the key is in here.
  chmodSync(configPath, 0o600);
}

/**
 * `text` without the API key in our entry, or null when it holds none. For
 * the backup: it keeps the user's own settings, never our key.
 */
function withoutPlainKey(text: string | null): string | null {
  const found = cognigyEnv(text);
  if (!found || typeof found.env.COGNIGY_API_KEY !== "string") return null;
  delete found.env.COGNIGY_API_KEY;
  return `${JSON.stringify(found.root, null, 2)}\n`;
}

/**
 * Remove our API key from `claude_desktop_config.json.bak`. An installer from
 * before the credential store could copy a config that already held the key
 * into that backup, where it would outlive the move into the store. True when
 * a key was removed. Never throws.
 */
export function scrubDesktopBackup(
  configPath: string = resolveDesktopConfigPath(),
): boolean {
  const backupPath = `${configPath}.bak`;
  try {
    const scrubbed = withoutPlainKey(readText(backupPath));
    if (scrubbed === null) return false;
    writeDesktopConfig(backupPath, scrubbed);
    return true;
  } catch {
    return false;
  }
}

/**
 * Full Desktop install: install the engine into the per-user prefix, write the
 * launcher, then merge the server entry into claude_desktop_config.json
 * (backing up any existing file first). Throws on a hard failure, and when
 * the key can be saved neither in a credential store nor, without the user's
 * consent, in the file.
 */
export function installClaudeDesktop(
  creds: UserConfigFile,
  configPath: string = resolveDesktopConfigPath(),
  save: SaveOptions = {},
): DesktopInstallResult {
  // 1. Install the engine into the per-user prefix (avoids global perms).
  installLauncherEngine();

  // 2. Write the auto-updating launcher.
  const launcherPath = writeDesktopLauncher();

  // 3. Read the existing config, before anything changes.
  mkdirSync(dirname(configPath), { recursive: true });
  const existingText = existsSync(configPath)
    ? readFileSync(configPath, "utf-8")
    : null;
  const currentRef = cognigyEnv(existingText)?.env[API_KEY_REF_FIELD];

  // 4. The key into the credential store, next to the one in use. Null: no
  //    store, and the user agreed to a file.
  const staged = stageApiKey(
    DESKTOP_ENTRY,
    creds.COGNIGY_API_KEY ?? "",
    typeof currentRef === "string" ? currentRef : undefined,
    save,
  );

  // 5. Back up the existing config, then merge our server entry into it. Only
  //    after that write is the key the old entry used removed.
  let backupPath: string | undefined;
  try {
    if (existingText !== null) {
      backupPath = `${configPath}.bak`;
      // Keep the first backup pristine: a re-run's config already contains our
      // merged entry, so overwriting .bak would discard the user's original.
      if (!existsSync(backupPath)) {
        const scrubbed = withoutPlainKey(existingText);
        if (scrubbed === null) copyFileSync(configPath, backupPath);
        else writeDesktopConfig(backupPath, scrubbed);
      } else {
        scrubDesktopBackup(configPath);
      }
    }
    writeDesktopConfig(
      configPath,
      mergeDesktopConfig(
        existingText,
        buildDesktopServerEntry(
          creds,
          process.execPath,
          launcherPath,
          staged?.ref ?? null,
        ),
      ),
    );
  } catch (error) {
    staged?.discard();
    throw error;
  }
  staged?.commit();

  return {
    configPath,
    backupPath,
    launcherPath,
    enginePrefix: ENGINE_PREFIX,
    keyLocation: staged
      ? `API key in the ${SECRET_STORE_LABELS[staged.kind]}`
      : `API key in ${configPath}, unencrypted`,
  };
}

/** Whether our entry in claude_desktop_config.json still holds the key itself. */
export function desktopConfigHasPlainKey(
  configPath: string = resolveDesktopConfigPath(),
): boolean {
  const apiKey = cognigyEnv(readText(configPath))?.env.COGNIGY_API_KEY;
  return typeof apiKey === "string" && apiKey !== "";
}

/**
 * Where Claude Desktop's API key is, in a few words, for `cognigy-setup
 * status`. Null without our entry or without a key in it. Reads no secret.
 */
export function describeDesktopCredentials(
  configPath: string = resolveDesktopConfigPath(),
): string | null {
  const env = cognigyEnv(readText(configPath))?.env;
  if (!env) return null;
  const ref = env[API_KEY_REF_FIELD];
  const parsed = typeof ref === "string" ? parseKeyRef(ref) : null;
  if (parsed) return `API key in the ${SECRET_STORE_LABELS[parsed.kind]}`;
  if (env.COGNIGY_API_KEY) return `API key unencrypted in ${configPath}`;
  return null;
}

/**
 * Move an unencrypted key out of our entry in claude_desktop_config.json into
 * the credential store, leaving a reference in its place. Returns null when
 * the entry holds no such key. Everything else in the file is kept.
 */
export function moveDesktopConfigKey(
  configPath: string = resolveDesktopConfigPath(),
  options: Pick<SaveOptions, "store"> = {},
): MoveResult | null {
  const found = cognigyEnv(readText(configPath));
  const apiKey = found?.env.COGNIGY_API_KEY;
  if (!found || typeof apiKey !== "string" || !apiKey) return null;
  const { root, env } = found;
  try {
    const currentRef = env[API_KEY_REF_FIELD];
    const staged = stageApiKey(
      DESKTOP_ENTRY,
      apiKey,
      typeof currentRef === "string" ? currentRef : undefined,
      { store: options.store },
    ) as StagedKey;
    try {
      delete env.COGNIGY_API_KEY;
      env[API_KEY_REF_FIELD] = staged.ref;
      writeDesktopConfig(configPath, `${JSON.stringify(root, null, 2)}\n`);
    } catch (error) {
      staged.discard();
      throw error;
    }
    staged.commit();
    return {
      file: configPath,
      moved: true,
      detail: SECRET_STORE_LABELS[staged.kind],
    };
  } catch (error) {
    return { file: configPath, moved: false, detail: reasonOf(error) };
  }
}

/** Path to the engine package.json inside the per-user Desktop prefix. */
const ENGINE_PKG_JSON = join(
  ENGINE_PREFIX,
  "node_modules",
  ...PKG.split("/"),
  "package.json",
);

/** Version of the engine installed for Desktop, or null if none present. */
export function installedDesktopEngineVersion(): string | null {
  try {
    return (
      (
        JSON.parse(readFileSync(ENGINE_PKG_JSON, "utf-8")) as {
          version?: string;
        }
      ).version ?? null
    );
  } catch {
    return null;
  }
}

/** True when claude_desktop_config.json currently carries our server entry. */
export function desktopHasCognigyEntry(
  configPath: string = resolveDesktopConfigPath(),
): boolean {
  try {
    const root = JSON.parse(readFileSync(configPath, "utf-8")) as {
      mcpServers?: Record<string, unknown>;
    };
    return Boolean(root.mcpServers && SERVER_KEY in root.mcpServers);
  } catch {
    return false;
  }
}

/**
 * Remove our server entry from existing config text, preserving everything
 * else. Returns the new JSON text and whether an entry was actually removed.
 * A malformed/absent file yields no change.
 */
export function removeDesktopServerEntry(existingText: string | null): {
  text: string | null;
  removed: boolean;
} {
  if (!existingText || !existingText.trim())
    return { text: null, removed: false };
  let root: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(existingText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { text: existingText, removed: false };
    root = parsed as Record<string, unknown>;
  } catch {
    return { text: existingText, removed: false };
  }
  const servers = root.mcpServers;
  if (
    !servers ||
    typeof servers !== "object" ||
    Array.isArray(servers) ||
    !(SERVER_KEY in (servers as Record<string, unknown>))
  ) {
    return { text: existingText, removed: false };
  }
  delete (servers as Record<string, unknown>)[SERVER_KEY];
  return { text: `${JSON.stringify(root, null, 2)}\n`, removed: true };
}

export interface DesktopUninstallResult {
  configPath: string;
  removedEntry: boolean;
  removedEngine: boolean;
  /** What happened to the connector's key in the credential store. */
  storedKey: KeyRemoval;
}

/**
 * Delete ~/.cognigy-plugin — the credentials file, the Desktop launcher and the
 * engine prefix. Shared by every client (the engine falls back to the creds
 * file when env vars are absent), so this is a global purge, not a per-client
 * step. Returns whether anything was there to delete.
 */
export function purgeUserHome(): boolean {
  if (!existsSync(USER_HOME_DIR)) return false;
  rmSync(USER_HOME_DIR, { recursive: true, force: true });
  return true;
}

/**
 * Remove the Cognigy connector from claude_desktop_config.json (leaving every
 * other server intact) and, when `purgeEngine` is set, delete the per-user
 * engine prefix + launcher under ~/.cognigy-plugin. Does not touch the app.
 */
export function uninstallClaudeDesktop(
  configPath: string = resolveDesktopConfigPath(),
  purgeEngine = false,
  options: Pick<SaveOptions, "store"> = {},
): DesktopUninstallResult {
  let removedEntry = false;
  if (existsSync(configPath)) {
    const { text, removed } = removeDesktopServerEntry(
      readFileSync(configPath, "utf-8"),
    );
    if (removed && text) writeDesktopConfig(configPath, text);
    removedEntry = removed;
  }
  // The connector's key has no other user: it leaves with the connector.
  const storedKey = removedEntry
    ? deleteStoredApiKey(DESKTOP_ENTRY, options.store)
    : "absent";

  const removedEngine = purgeEngine ? purgeUserHome() : false;

  return { configPath, removedEntry, removedEngine, storedKey };
}
