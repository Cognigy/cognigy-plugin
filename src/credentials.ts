/**
 * Where the installer keeps the Cognigy API key, and how the engine gets it
 * back.
 *
 * The key goes into the operating system's credential store (secretStore.ts).
 * Whatever used to hold the key itself holds a reference in its place:
 *
 *   COGNIGY_API_KEY_REF = "<store>:<entry>"      e.g. "keychain:default"
 *
 * in `~/.cognigy-plugin/config.json` for the clients that share that file, and
 * in the server's `env` for Claude Desktop, which has its own entry so it can
 * stay on another tenant than the shared file.
 *
 * The key is written to a file unencrypted only when no store works on the
 * machine AND the user agreed (`allowPlaintext`). Files written before this
 * existed still work: the engine reads a plain `COGNIGY_API_KEY` as before, and
 * `cognigy-setup update` moves it into the store.
 */
import { join } from "path";
import {
  SECRET_STORE_LABELS,
  secretStoreFor,
  storeTimedOut,
  type SecretStore,
  type SecretStoreKind,
} from "./secretStore.js";
import {
  readUserConfigFile,
  USER_CONFIG_DIR,
  writeUserConfigFile,
  type UserConfigFile,
} from "./userConfigFile.js";

/** The field (in config.json) and environment variable that hold a reference. */
export const API_KEY_REF_FIELD = "COGNIGY_API_KEY_REF";

/** The entry behind `~/.cognigy-plugin/config.json`, shared by most clients. */
export const SHARED_ENTRY = "default";
/** Claude Desktop's own entry: its connector carries its own URL and key. */
export const DESKTOP_ENTRY = "claude-desktop";

const REF_PATTERN = /^(keychain|dpapi|secret-service):([A-Za-z0-9._-]{1,64})$/;

export function formatKeyRef(kind: SecretStoreKind, entry: string): string {
  return `${kind}:${entry}`;
}

export function parseKeyRef(
  ref: string,
): { kind: SecretStoreKind; entry: string } | null {
  const match = REF_PATTERN.exec(ref.trim());
  return match ? { kind: match[1] as SecretStoreKind, entry: match[2] } : null;
}

/**
 * The API key a reference points at. Throws an Error that says what is wrong;
 * callers add how to fix it.
 */
export function resolveKeyRef(
  ref: string,
  store: SecretStore | null = secretStoreFor(),
): string {
  const parsed = parseKeyRef(ref);
  if (!parsed) {
    throw new Error(`${API_KEY_REF_FIELD} "${ref}" is not a valid reference.`);
  }
  const label = SECRET_STORE_LABELS[parsed.kind];
  if (!store || store.kind !== parsed.kind) {
    throw new Error(
      `The API key was saved in the ${label}, which this machine does not have.`,
    );
  }
  let key: string | null;
  try {
    key = store.get(parsed.entry);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `The API key could not be read from the ${label}: ${reason}.`,
      { cause: error },
    );
  }
  if (!key) {
    throw new Error(`The ${label} has no entry "${parsed.entry}".`);
  }
  return key;
}

export interface SaveOptions {
  /** The user agreed to an unencrypted file when no store works. */
  allowPlaintext?: boolean;
  /** For tests. `null` means "this machine has no store". */
  store?: SecretStore | null;
  /** For tests: the directory that holds config.json. */
  dir?: string;
}

/** No store works and the user has not agreed to an unencrypted file. */
export class NoCredentialStoreError extends Error {
  constructor(readonly reason: string) {
    super(
      `The API key was not saved: no credential store is available (${reason}). ` +
        `Run the installer again with --allow-plaintext to save it unencrypted, ` +
        `or set COGNIGY_API_KEY in your AI client's environment.`,
    );
    this.name = "NoCredentialStoreError";
  }
}

/**
 * Put the key into the store. Returns the reference to write in its place, or
 * null when no store works and the caller may write the key itself
 * (`allowPlaintext`). Throws NoCredentialStoreError otherwise.
 */
export function storeApiKey(
  entry: string,
  apiKey: string,
  options: SaveOptions = {},
): string | null {
  const store = options.store === undefined ? secretStoreFor() : options.store;
  let reason = "this operating system has no supported credential store";
  if (store) {
    try {
      // A second client in the same run finds the key already there.
      let current: string | null = null;
      try {
        current = store.get(entry);
      } catch (error) {
        // A hung tool would hang again. Any other failure: `set` may still
        // work (it replaces an entry that cannot be read), or says why not.
        if (storeTimedOut(error)) throw error;
      }
      if (current !== apiKey) store.set(entry, apiKey);
      return formatKeyRef(store.kind, entry);
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
  }
  if (options.allowPlaintext) return null;
  throw new NoCredentialStoreError(reason);
}

export interface SavedCredentials {
  /** The config.json that was written. */
  file: string;
  storage: SecretStoreKind | "plaintext";
  /** Where things are now, for the installer's output. */
  summary: string;
}

/**
 * Save the credentials most clients share: the key into the store, the URL and
 * the reference into `~/.cognigy-plugin/config.json`.
 */
export function saveCredentials(
  creds: UserConfigFile,
  options: SaveOptions = {},
): SavedCredentials {
  const { COGNIGY_API_KEY: apiKey = "", ...rest } = creds;
  const ref = storeApiKey(SHARED_ENTRY, apiKey, options);
  const dir = options.dir ?? USER_CONFIG_DIR;
  if (!ref) {
    const file = writeUserConfigFile(creds, dir);
    return {
      file,
      storage: "plaintext",
      summary: `API key and URL in ${file}, unencrypted`,
    };
  }
  const file = writeUserConfigFile({ ...rest, [API_KEY_REF_FIELD]: ref }, dir);
  const kind = (parseKeyRef(ref) as { kind: SecretStoreKind }).kind;
  return {
    file,
    storage: kind,
    summary: `API key in the ${SECRET_STORE_LABELS[kind]}, URL in ${file}`,
  };
}

export interface MoveResult {
  /** The file that held the key. */
  file: string;
  moved: boolean;
  /** Where the key is now (moved), or why it stayed (not moved). */
  detail: string;
}

/**
 * Move an unencrypted key out of config.json into the store. Returns null when
 * the file holds no such key. Other fields of the file are kept.
 */
export function moveConfigFileKey(
  options: Pick<SaveOptions, "store" | "dir"> = {},
): MoveResult | null {
  const dir = options.dir ?? USER_CONFIG_DIR;
  const file = join(dir, "config.json");
  const { COGNIGY_API_KEY: apiKey, ...rest } = readUserConfigFile(file);
  if (!apiKey) return null;
  try {
    const ref = storeApiKey(SHARED_ENTRY, apiKey, {
      store: options.store,
    }) as string;
    writeUserConfigFile({ ...rest, [API_KEY_REF_FIELD]: ref }, dir);
    const kind = (parseKeyRef(ref) as { kind: SecretStoreKind }).kind;
    return { file, moved: true, detail: SECRET_STORE_LABELS[kind] };
  } catch (error) {
    return { file, moved: false, detail: reasonOf(error) };
  }
}

/** Whether config.json still holds the key itself. */
export function configFileHasPlainKey(dir: string = USER_CONFIG_DIR): boolean {
  return Boolean(readUserConfigFile(join(dir, "config.json")).COGNIGY_API_KEY);
}

/** Why a save failed, without the advice NoCredentialStoreError adds. */
export function reasonOf(error: unknown): string {
  if (error instanceof NoCredentialStoreError) return error.reason;
  return error instanceof Error ? error.message : String(error);
}

/** Remove an entry from the store. False when there was none. Never throws. */
export function deleteStoredApiKey(
  entry: string,
  store: SecretStore | null = secretStoreFor(),
): boolean {
  try {
    return store ? store.delete(entry) : false;
  } catch {
    return false;
  }
}

/**
 * Where the shared credentials are, in a few words, for `cognigy-setup status`.
 * Reads no secret.
 */
export function describeSharedCredentials(
  file: string = join(USER_CONFIG_DIR, "config.json"),
): string | null {
  const config = readUserConfigFile(file);
  const parsed = config[API_KEY_REF_FIELD]
    ? parseKeyRef(config[API_KEY_REF_FIELD])
    : null;
  if (parsed) return `API key in the ${SECRET_STORE_LABELS[parsed.kind]}`;
  if (config.COGNIGY_API_KEY) return `API key unencrypted in ${file}`;
  return null;
}
