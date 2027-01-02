/**
 * The operating system's credential store, reached through tools the OS ships,
 * so the engine needs no native dependency:
 *
 *   macOS    login keychain          /usr/bin/security
 *   Windows  DPAPI (current user)    Windows PowerShell, ProtectedData
 *   Linux    Secret Service keyring  secret-tool (libsecret)
 *
 * The installer puts the Cognigy API key here instead of in a JSON file, and
 * the files keep a reference (`keychain:default`) in its place. A secret is
 * never passed as a command-line argument, where the process list would show
 * it: it goes in on stdin.
 *
 * What this protects: copies of the home directory (backup, sync, support
 * bundle, disk image) and tools that scan it for secrets. It does not stop code
 * that runs as the logged-in user, which can ask the store the way we do.
 */
import { spawnSync } from "child_process";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { USER_CONFIG_DIR } from "./userConfigFile.js";

export type SecretStoreKind = "keychain" | "dpapi" | "secret-service";

export const SECRET_STORE_LABELS: Record<SecretStoreKind, string> = {
  keychain: "macOS Keychain",
  dpapi: "Windows Data Protection (DPAPI)",
  "secret-service": "Secret Service keyring",
};

/** The service name every entry is filed under. */
export const SECRET_SERVICE = "cognigy-plugin";

/** A store operation that failed. The message never contains a secret. */
export class SecretStoreError extends Error {
  /** The tool hung. Callers skip further calls, which would hang as well. */
  readonly timedOut: boolean;
  constructor(message: string, timedOut = false) {
    super(message);
    this.name = "SecretStoreError";
    this.timedOut = timedOut;
  }
}

/** True for the error of a store whose tool did not answer in time. */
export function storeTimedOut(error: unknown): boolean {
  return error instanceof SecretStoreError && error.timedOut;
}

export interface SecretStore {
  readonly kind: SecretStoreKind;
  /** The store's name for messages, e.g. "macOS Keychain". */
  readonly label: string;
  /** The secret, or null when there is no such entry. Throws SecretStoreError. */
  get(account: string): string | null;
  /** Saves the secret and reads it back to be sure. Throws SecretStoreError. */
  set(account: string, secret: string): void;
  /** Removes the entry. False when there was none. Throws SecretStoreError. */
  delete(account: string): boolean;
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export type Run = (
  command: string,
  args: string[],
  options: { input?: string; timeoutMs: number },
) => RunResult;

const defaultRun: Run = (command, args, { input, timeoutMs }) => {
  const res = spawnSync(command, args, {
    input,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    error: res.error,
  };
};

export interface SecretStoreDeps {
  run?: Run;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Where the Windows store keeps its encrypted file. */
  dir?: string;
}

const ACCOUNT_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
// Printable ASCII without whitespace: what an API key is, and what every
// backend returns unchanged (`security -w` prints anything else as hex).
const SECRET_PATTERN = /^[\x21-\x7e]{1,4096}$/;

function checkAccount(account: string): void {
  if (!ACCOUNT_PATTERN.test(account)) {
    throw new SecretStoreError(`"${account}" is not a valid entry name`);
  }
}

function checkSecret(secret: string): void {
  if (!SECRET_PATTERN.test(secret)) {
    throw new SecretStoreError(
      "the value has characters a credential store cannot hold (spaces, line breaks or non-ASCII)",
    );
  }
}

/** The error for a failed command. */
function failed(res: RunResult, tool: string): SecretStoreError {
  const timedOut =
    (res.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return new SecretStoreError(failure(res, tool), timedOut);
}

/** Why a command failed, in a few words and without its output's secrets. */
function failure(res: RunResult, tool: string): string {
  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return `${tool} is not installed`;
    if (code === "ETIMEDOUT") return `${tool} did not answer in time`;
    return `${tool} could not be started (${code ?? res.error.message})`;
  }
  const line = res.stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  return `${tool} exited ${res.status}${line ? `: ${line.slice(0, 200)}` : ""}`;
}

/** Shared by every backend: save, then read back, so a store that accepts a
 * write it cannot serve (a locked keyring, a broken helper) counts as failed. */
function verified(
  store: SecretStore,
  account: string,
  secret: string,
  write: () => void,
): void {
  checkAccount(account);
  checkSecret(secret);
  write();
  if (store.get(account) !== secret) {
    throw new SecretStoreError(
      `the ${store.label} did not return the saved value`,
    );
  }
}

// --- macOS -----------------------------------------------------------------

const SECURITY = "/usr/bin/security";
const NOT_FOUND = 44; // errSecItemNotFound, as `security` reports it.

function keychainStore(run: Run): SecretStore {
  const timeoutMs = 10_000;
  /** Quotes a value for `security -i`, which reads commands from stdin. */
  const quote = (value: string) =>
    `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const store: SecretStore = {
    kind: "keychain",
    label: SECRET_STORE_LABELS.keychain,
    get(account) {
      checkAccount(account);
      const res = run(
        SECURITY,
        ["find-generic-password", "-a", account, "-s", SECRET_SERVICE, "-w"],
        { timeoutMs },
      );
      if (res.status === NOT_FOUND) return null;
      if (res.status !== 0 || res.error) {
        throw failed(res, "security");
      }
      return res.stdout.replace(/\r?\n$/, "");
    },
    set(account, secret) {
      verified(store, account, secret, () => {
        // `-w <value>` as an argument would show in the process list, so the
        // whole command goes in on stdin. -U updates an existing entry.
        const command =
          `add-generic-password -a ${quote(account)} -s ${quote(SECRET_SERVICE)} ` +
          `-l ${quote(`Cognigy Plugin API key (${account})`)} -U -w ${quote(secret)}\n`;
        const res = run(SECURITY, ["-i"], { input: command, timeoutMs });
        if (res.status !== 0 || res.error) {
          // Without stderr: it could echo the command, and with it the key.
          throw res.error
            ? failed({ ...res, stderr: "" }, "security")
            : new SecretStoreError(
                `security exited ${res.status} while saving`,
              );
        }
      });
    },
    delete(account) {
      if (!ACCOUNT_PATTERN.test(account)) return false;
      const res = run(
        SECURITY,
        ["delete-generic-password", "-a", account, "-s", SECRET_SERVICE],
        { timeoutMs },
      );
      if (res.status === NOT_FOUND) return false;
      if (res.status !== 0 || res.error) throw failed(res, "security");
      return true;
    },
  };
  return store;
}

// --- Windows ---------------------------------------------------------------

/** The file the Windows store keeps: `{ "<account>": "<DPAPI blob, base64>" }`. */
export const DPAPI_FILE_NAME = "secrets.dpapi.json";

// Both scripts read base64 on stdin and write base64 on stdout, so no console
// code page can change a byte. Single quotes only: Node wraps the script in
// double quotes when it builds the command line.
const DPAPI_SCRIPT = (method: "Protect" | "Unprotect") =>
  "$ErrorActionPreference='Stop';" +
  "Add-Type -AssemblyName System.Security;" +
  "$in=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());" +
  `$out=[Security.Cryptography.ProtectedData]::${method}($in,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);` +
  "[Console]::Out.Write([Convert]::ToBase64String($out))";

function dpapiStore(
  run: Run,
  env: NodeJS.ProcessEnv,
  dir: string,
): SecretStore {
  // Windows PowerShell 5.1 by absolute path: it ships with every Windows, and
  // an AI client's PATH need not include it (nor should PATH pick the binary).
  const powershell = join(
    env.SystemRoot || env.windir || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const file = join(dir, DPAPI_FILE_NAME);
  const timeoutMs = 30_000;

  const transform = (method: "Protect" | "Unprotect", base64: string) => {
    const res = run(
      powershell,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        DPAPI_SCRIPT(method),
      ],
      { input: base64, timeoutMs },
    );
    const out = res.stdout.trim();
    if (res.status !== 0 || res.error || !/^[A-Za-z0-9+/]+=*$/.test(out)) {
      // DPAPI ties a blob to one Windows user on one machine.
      if (!res.error && /Cryptograph|Key not valid/i.test(res.stderr)) {
        throw new SecretStoreError(
          "Windows could not decrypt the entry (it was saved by another Windows user or on another machine)",
        );
      }
      // stderr is safe to quote: the value travels on stdin, never in the script.
      throw failed(res, "powershell.exe");
    }
    return out;
  };

  const fsFailure = (action: string, error: unknown) =>
    new SecretStoreError(
      `could not ${action} ${file} (${(error as NodeJS.ErrnoException).code ?? "error"})`,
    );

  const readEntries = (): Record<string, string> => {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      // Only a missing file means "no entries". A file that is there but
      // cannot be read now (locked by a virus scanner, say) still holds the
      // keys: reading it as empty would make the next write drop them.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw fsFailure("read", error);
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "string") out[k] = v;
        }
        return out;
      }
    } catch {
      // Falls through to the error below.
    }
    throw new SecretStoreError(`${file} is not valid JSON`);
  };

  const writeEntries = (entries: Record<string, string>) => {
    // Written whole, then renamed, so a reader never sees half a file.
    const temp = `${file}.${process.pid}.tmp`;
    try {
      if (Object.keys(entries).length === 0) {
        rmSync(file, { force: true });
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(temp, `${JSON.stringify(entries, null, 2)}\n`, {
        mode: 0o600,
      });
      chmodSync(temp, 0o600);
      renameSync(temp, file);
    } catch (error) {
      rmSync(temp, { force: true, recursive: true });
      throw fsFailure("write", error);
    }
  };

  const store: SecretStore = {
    kind: "dpapi",
    label: SECRET_STORE_LABELS.dpapi,
    get(account) {
      checkAccount(account);
      const blob = readEntries()[account];
      if (!blob) return null;
      return Buffer.from(transform("Unprotect", blob), "base64").toString(
        "utf8",
      );
    },
    set(account, secret) {
      verified(store, account, secret, () => {
        const blob = transform(
          "Protect",
          Buffer.from(secret, "utf8").toString("base64"),
        );
        writeEntries({ ...readEntries(), [account]: blob });
      });
    },
    delete(account) {
      const entries = readEntries();
      if (!(account in entries)) return false;
      delete entries[account];
      writeEntries(entries);
      return true;
    },
  };
  return store;
}

// --- Linux -----------------------------------------------------------------

function secretServiceStore(run: Run): SecretStore {
  const tool = "secret-tool";
  // A locked keyring can open an unlock dialog and wait for it.
  const timeoutMs = 15_000;
  const attributes = (account: string) => [
    "service",
    SECRET_SERVICE,
    "account",
    account,
  ];
  const store: SecretStore = {
    kind: "secret-service",
    label: SECRET_STORE_LABELS["secret-service"],
    get(account) {
      checkAccount(account);
      const res = run(tool, ["lookup", ...attributes(account)], { timeoutMs });
      if (res.error) throw failed(res, tool);
      if (res.status === 0) return res.stdout.replace(/\r?\n$/, "") || null;
      // No match: exit 1 and nothing on stderr. Anything else is a failure,
      // usually "no keyring is running".
      if (res.status === 1 && !res.stderr.trim()) return null;
      throw failed(res, tool);
    },
    set(account, secret) {
      verified(store, account, secret, () => {
        const res = run(
          tool,
          [
            "store",
            "--label",
            `Cognigy Plugin API key (${account})`,
            ...attributes(account),
          ],
          { input: secret, timeoutMs },
        );
        if (res.status !== 0 || res.error) {
          throw failed(res, tool);
        }
      });
    },
    delete(account) {
      if (!ACCOUNT_PATTERN.test(account)) return false;
      // Looked up first, so the result says whether there was an entry.
      if (store.get(account) === null) return false;
      const res = run(tool, ["clear", ...attributes(account)], { timeoutMs });
      if (res.status !== 0 || res.error) throw failed(res, tool);
      return true;
    },
  };
  return store;
}

/** The credential store for this platform, or null when there is none. */
export function secretStoreFor(deps: SecretStoreDeps = {}): SecretStore | null {
  const run = deps.run ?? defaultRun;
  const platform = deps.platform ?? process.platform;
  if (platform === "darwin") return keychainStore(run);
  if (platform === "win32") {
    return dpapiStore(
      run,
      deps.env ?? process.env,
      deps.dir ?? USER_CONFIG_DIR,
    );
  }
  if (platform === "linux") return secretServiceStore(run);
  return null;
}

const PROBE_ACCOUNT = "setup-check";

/**
 * Whether the store works on this machine, found out the only reliable way:
 * save a throwaway value, read it back, remove it. Returns the reason when it
 * does not. Never throws.
 */
export function probeSecretStore(
  store: SecretStore | null = secretStoreFor(),
): { ok: true; store: SecretStore } | { ok: false; reason: string } {
  if (!store) {
    return {
      ok: false,
      reason: "this operating system has no supported credential store",
    };
  }
  let hung = false;
  try {
    store.set(PROBE_ACCOUNT, `check-${process.pid}-${Date.now()}`);
    return { ok: true, store };
  } catch (error) {
    hung = storeTimedOut(error);
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    // A tool that hung once would hang again.
    if (!hung) {
      try {
        store.delete(PROBE_ACCOUNT);
      } catch {
        // The throwaway entry stays behind. It holds no secret.
      }
    }
  }
}
