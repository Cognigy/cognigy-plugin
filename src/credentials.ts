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
 * A changed key is saved under a second entry first (`default-2`), and the file
 * is switched to it in one rename. The URL in the file and the key behind its
 * reference therefore always belong together, also when a write fails halfway:
 * a new key is never left behind the old URL.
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

/**
 * In config.json next to a key that is unencrypted on purpose: the user agreed
 * to it, or `cognigy-setup update` found no store to move it to. The engine
 * then does not suggest `update` at every start.
 */
export const API_KEY_STORAGE_FIELD = "COGNIGY_API_KEY_STORAGE";
export const STORAGE_IN_FILE = "file";

/** The two store entries a saved key alternates between (see module docs). */
export function entrySlots(entry: string): [string, string] {
  return [entry, `${entry}-2`];
}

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
  /**
   * The store to use. `null` means "this machine has no working store": the
   * installer passes it after its probe failed, tests pass a fake.
   */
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
 * The store is there but did not take the key (locked, hung, or a value it
 * cannot hold). Never answered with an unencrypted file: that is only for a
 * machine without a working store, which the installer finds out up front.
 */
export class KeyNotSavedError extends Error {
  constructor(
    label: string,
    readonly reason: string,
  ) {
    super(`The API key was not saved in the ${label}: ${reason}.`);
    this.name = "KeyNotSavedError";
  }
}

/** A key that is in the store, but that no file refers to yet. */
export interface StagedKey {
  /** The reference to write next to the URL. */
  ref: string;
  kind: SecretStoreKind;
  /** After the file with `ref` is written: removes the key it replaced. */
  commit(): void;
  /** When that write failed: removes the staged key. The old pair still works. */
  discard(): void;
}

/**
 * Put the key into the store without touching the entry `currentRef` points
 * at, so the file that holds `currentRef` keeps working until it is rewritten.
 * Returns null when no store works and the caller may write the key itself
 * (`allowPlaintext`). Throws NoCredentialStoreError or KeyNotSavedError.
 */
export function stageApiKey(
  entry: string,
  apiKey: string,
  currentRef: string | undefined,
  options: SaveOptions = {},
): StagedKey | null {
  const store = options.store === undefined ? secretStoreFor() : options.store;
  if (!store) {
    if (options.allowPlaintext) return null;
    throw new NoCredentialStoreError(
      "this operating system has no supported credential store",
    );
  }
  const slots = entrySlots(entry);
  const current = currentRef ? parseKeyRef(currentRef) : null;
  const live =
    current && current.kind === store.kind && slots.includes(current.entry)
      ? current.entry
      : null;
  const remove = (slot: string) => {
    try {
      store.delete(slot);
    } catch {
      // A leftover entry no file refers to. `uninstall --purge` removes it.
    }
  };
  try {
    if (live) {
      let saved: string | null = null;
      try {
        saved = store.get(live);
      } catch (error) {
        // A hung tool would hang again. Any other failure: the entry cannot
        // be read (a Windows blob from another machine), so it is replaced.
        if (storeTimedOut(error)) throw error;
      }
      // Same key as before, e.g. the second client of one installer run.
      if (saved === apiKey) {
        return {
          ref: formatKeyRef(store.kind, live),
          kind: store.kind,
          commit: () => undefined,
          discard: () => undefined,
        };
      }
    }
    const target = live === slots[0] ? slots[1] : slots[0];
    store.set(target, apiKey);
    return {
      ref: formatKeyRef(store.kind, target),
      kind: store.kind,
      commit: () => remove(target === slots[0] ? slots[1] : slots[0]),
      discard: () => remove(target),
    };
  } catch (error) {
    throw new KeyNotSavedError(
      store.label,
      error instanceof Error ? error.message : String(error),
    );
  }
}

export interface SavedCredentials {
  /** The config.json that was written. */
  file: string;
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
  const dir = options.dir ?? USER_CONFIG_DIR;
  const current = readUserConfigFile(join(dir, "config.json"));
  const { COGNIGY_API_KEY: apiKey = "", ...rest } = creds;
  const staged = stageApiKey(
    SHARED_ENTRY,
    apiKey,
    current[API_KEY_REF_FIELD],
    options,
  );
  if (!staged) {
    const file = writeUserConfigFile(
      { ...creds, [API_KEY_STORAGE_FIELD]: STORAGE_IN_FILE },
      dir,
    );
    return { file, summary: `API key and URL in ${file}, unencrypted` };
  }
  let file: string;
  try {
    file = writeUserConfigFile(
      { ...rest, [API_KEY_REF_FIELD]: staged.ref },
      dir,
    );
  } catch (error) {
    staged.discard();
    throw error;
  }
  staged.commit();
  return {
    file,
    summary: `API key in the ${SECRET_STORE_LABELS[staged.kind]}, URL in ${file}`,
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
  const rest = readUserConfigFile(file);
  const apiKey = rest.COGNIGY_API_KEY;
  if (!apiKey) return null;
  delete rest.COGNIGY_API_KEY;
  delete rest[API_KEY_STORAGE_FIELD];
  try {
    const staged = stageApiKey(SHARED_ENTRY, apiKey, rest[API_KEY_REF_FIELD], {
      store: options.store,
    }) as StagedKey;
    try {
      writeUserConfigFile({ ...rest, [API_KEY_REF_FIELD]: staged.ref }, dir);
    } catch (error) {
      staged.discard();
      throw error;
    }
    staged.commit();
    return { file, moved: true, detail: SECRET_STORE_LABELS[staged.kind] };
  } catch (error) {
    return { file, moved: false, detail: reasonOf(error) };
  }
}

/** Whether config.json still holds the key itself. */
export function configFileHasPlainKey(dir: string = USER_CONFIG_DIR): boolean {
  return Boolean(readUserConfigFile(join(dir, "config.json")).COGNIGY_API_KEY);
}

/**
 * Note in config.json that its key stays unencrypted because no store works,
 * so the engine stops suggesting `cognigy-setup update` at every start. The
 * next `update` still tries again. Never throws.
 */
export function keepConfigFileKey(dir: string = USER_CONFIG_DIR): void {
  try {
    const config = readUserConfigFile(join(dir, "config.json"));
    if (!config.COGNIGY_API_KEY) return;
    if (config[API_KEY_STORAGE_FIELD] === STORAGE_IN_FILE) return;
    writeUserConfigFile(
      { ...config, [API_KEY_STORAGE_FIELD]: STORAGE_IN_FILE },
      dir,
    );
  } catch {
    // Only the engine's reminder depends on it.
  }
}

/** Why a save failed, without the advice the error classes add. */
export function reasonOf(error: unknown): string {
  if (error instanceof NoCredentialStoreError) return error.reason;
  if (error instanceof KeyNotSavedError) return error.reason;
  return error instanceof Error ? error.message : String(error);
}

export type KeyRemoval = "removed" | "absent" | "failed";

/**
 * Remove a saved key (both of its entries) from the store. "failed" when the
 * store did not answer or refused, so the key may still be there. Never throws.
 */
export function deleteStoredApiKey(
  entry: string,
  store: SecretStore | null = secretStoreFor(),
): KeyRemoval {
  if (!store) return "absent";
  let result: KeyRemoval = "absent";
  for (const slot of entrySlots(entry)) {
    try {
      if (store.delete(slot) && result === "absent") result = "removed";
    } catch (error) {
      result = "failed";
      // A hung tool would hang again.
      if (storeTimedOut(error)) break;
    }
  }
  return result;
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
