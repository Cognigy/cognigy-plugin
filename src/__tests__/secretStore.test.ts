import { describe, it, expect, afterEach } from "@jest/globals";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  DPAPI_FILE_NAME,
  probeSecretStore,
  secretStoreFor,
  SecretStoreError,
  storeTimedOut,
  type Run,
  type RunResult,
} from "../secretStore.js";

const tmpDirs: string[] = [];
function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cognigy-secrets-"));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tmpDirs.length)
    rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
});

interface Call {
  command: string;
  args: string[];
  input?: string;
}

const ok = (stdout = ""): RunResult => ({ status: 0, stdout, stderr: "" });

/** A `run` that records every call and answers from `answer`. */
function recorder(answer: (call: Call) => RunResult): {
  run: Run;
  calls: Call[];
} {
  const calls: Call[] = [];
  const run: Run = (command, args, options) => {
    const call = { command, args, input: options.input };
    calls.push(call);
    return answer(call);
  };
  return { run, calls };
}

const SECRET = "0123456789abcdefSECRET";

describe("secretStoreFor", () => {
  it("picks the store by platform, and none where we support none", () => {
    const run = recorder(() => ok()).run;
    expect(secretStoreFor({ platform: "darwin", run })?.kind).toBe("keychain");
    expect(secretStoreFor({ platform: "win32", run })?.kind).toBe("dpapi");
    expect(secretStoreFor({ platform: "linux", run })?.kind).toBe(
      "secret-service",
    );
    expect(secretStoreFor({ platform: "freebsd", run })).toBeNull();
  });
});

describe("macOS keychain store", () => {
  /** Behaves like `security` over one in-memory keychain. */
  function keychain() {
    const items = new Map<string, string>();
    const rec = recorder(({ args, input }) => {
      if (args[0] === "-i") {
        const match = /-a "([^"]+)".* -w "(.*)"\n$/.exec(input ?? "");
        if (!match) return { status: 1, stdout: "", stderr: "bad command" };
        items.set(match[1], match[2].replace(/\\(.)/g, "$1"));
        return ok();
      }
      const account = args[args.indexOf("-a") + 1];
      if (args[0] === "find-generic-password") {
        return items.has(account)
          ? ok(`${items.get(account)}\n`)
          : { status: 44, stdout: "", stderr: "could not be found" };
      }
      return items.delete(account)
        ? ok()
        : { status: 44, stdout: "", stderr: "could not be found" };
    });
    return { ...rec, items };
  }

  it("saves through stdin, never through an argument", () => {
    const { run, calls, items } = keychain();
    const store = secretStoreFor({ platform: "darwin", run })!;
    store.set("default", SECRET);

    expect(items.get("default")).toBe(SECRET);
    const write = calls[0];
    expect(write.command).toBe("/usr/bin/security");
    expect(write.args).toEqual(["-i"]);
    expect(write.input).toContain(`-w "${SECRET}"`);
    for (const call of calls) {
      expect(call.args.join(" ")).not.toContain(SECRET);
    }
  });

  it("escapes quotes and backslashes in the stdin command", () => {
    const { run, items } = keychain();
    const store = secretStoreFor({ platform: "darwin", run })!;
    store.set("default", 'a"b\\c');
    expect(items.get("default")).toBe('a"b\\c');
  });

  it("reads an entry, and returns null when there is none", () => {
    const { run } = keychain();
    const store = secretStoreFor({ platform: "darwin", run })!;
    expect(store.get("default")).toBeNull();
    store.set("default", SECRET);
    expect(store.get("default")).toBe(SECRET);
  });

  it("deletes an entry and reports whether there was one", () => {
    const { run } = keychain();
    const store = secretStoreFor({ platform: "darwin", run })!;
    store.set("default", SECRET);
    expect(store.delete("default")).toBe(true);
    expect(store.delete("default")).toBe(false);
  });

  it("says so when an entry could not be deleted", () => {
    // A locked keychain: the entry may still be there.
    const { run } = recorder(() => ({
      status: 51,
      stdout: "",
      stderr: "User interaction is not allowed.",
    }));
    const store = secretStoreFor({ platform: "darwin", run })!;
    expect(() => store.delete("default")).toThrow(SecretStoreError);
  });

  it("fails when the keychain does not hand the value back", () => {
    // A write that "succeeds" into a keychain we then cannot read.
    const { run } = recorder(({ args }) =>
      args[0] === "-i"
        ? ok()
        : {
            status: 36,
            stdout: "",
            stderr: "User interaction is not allowed.",
          },
    );
    const store = secretStoreFor({ platform: "darwin", run })!;
    expect(() => store.set("default", SECRET)).toThrow(
      /User interaction is not allowed/,
    );
  });

  it("never quotes stderr of a failed write, which could echo the key", () => {
    const { run } = recorder(() => ({
      status: 1,
      stdout: "",
      stderr: `usage: add-generic-password -w "${SECRET}"`,
    }));
    const store = secretStoreFor({ platform: "darwin", run })!;
    let message = "";
    try {
      store.set("default", SECRET);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/exited 1/);
    expect(message).not.toContain(SECRET);
  });
});

describe("Windows DPAPI store", () => {
  /** "Encrypts" by prefixing the base64 text, the way PowerShell would answer. */
  const encrypted = (base64: string) => `ENC${base64}`;
  const fakePowerShell = () =>
    recorder(({ args, input }) => {
      const text = (input ?? "").trim();
      return ok(
        args.join(" ").includes("::Protect(")
          ? encrypted(text)
          : text.replace(/^ENC/, ""),
      );
    });
  const env = { SystemRoot: "C:\\Windows" };

  it("keeps only the encrypted blob in its file", () => {
    const dir = freshDir();
    const { run, calls } = fakePowerShell();
    const store = secretStoreFor({ platform: "win32", run, env, dir })!;
    store.set("default", SECRET);

    const file = readFileSync(join(dir, DPAPI_FILE_NAME), "utf8");
    expect(file).not.toContain(SECRET);
    expect(JSON.parse(file)).toEqual({
      default: encrypted(Buffer.from(SECRET).toString("base64")),
    });
    expect(store.get("default")).toBe(SECRET);

    // Windows PowerShell by absolute path, the value on stdin as base64.
    expect(calls[0].command).toMatch(
      /Windows.System32.WindowsPowerShell.v1\.0.powershell\.exe$/,
    );
    expect(calls[0].args.join(" ")).toContain("ProtectedData]::Protect");
    expect(calls[0].input).toBe(Buffer.from(SECRET).toString("base64"));
    for (const call of calls) {
      expect(call.args.join(" ")).not.toContain(SECRET);
      // Node wraps the script in double quotes on the command line.
      expect(call.args.join(" ")).not.toContain('"');
    }
  });

  it("keeps other entries when one is saved or deleted", () => {
    const dir = freshDir();
    const { run } = fakePowerShell();
    const store = secretStoreFor({ platform: "win32", run, env, dir })!;
    store.set("default", "one");
    store.set("claude-desktop", "two");
    expect(store.get("default")).toBe("one");

    expect(store.delete("default")).toBe(true);
    expect(store.get("default")).toBeNull();
    expect(store.get("claude-desktop")).toBe("two");
    expect(store.delete("default")).toBe(false);

    // The file goes with its last entry.
    store.delete("claude-desktop");
    expect(existsSync(join(dir, DPAPI_FILE_NAME))).toBe(false);
  });

  // A file that is there but cannot be opened, as when a virus scanner holds
  // it. Windows ignores the mode and root ignores it too, so those skip.
  const canDenyRead = process.platform !== "win32" && process.getuid?.() !== 0;
  (canDenyRead ? it : it.skip)(
    "keeps the saved keys when its file cannot be read for a moment",
    () => {
      const dir = freshDir();
      const { run } = fakePowerShell();
      const store = secretStoreFor({ platform: "win32", run, env, dir })!;
      store.set("default", "one");
      store.set("claude-desktop", "two");
      const file = join(dir, DPAPI_FILE_NAME);
      const saved = readFileSync(file, "utf8");

      chmodSync(file, 0o000);
      try {
        expect(() => store.get("default")).toThrow(/could not read/);
        // The installer's check must not write a file with only its own
        // entry, then delete that file with the real keys in it.
        const probe = probeSecretStore(store);
        expect(probe.ok).toBe(false);
        expect(probe.ok === false && probe.reason).toMatch(/could not read/);
        expect(() => store.set("other", "three")).toThrow(/could not read/);
        expect(() => store.delete("default")).toThrow(/could not read/);
      } finally {
        chmodSync(file, 0o600);
      }

      expect(readFileSync(file, "utf8")).toBe(saved);
      expect(store.get("default")).toBe("one");
      expect(store.get("claude-desktop")).toBe("two");
    },
  );

  it("leaves no temporary file behind when the write fails", () => {
    const dir = freshDir();
    const { run } = fakePowerShell();
    const store = secretStoreFor({ platform: "win32", run, env, dir })!;
    // The file is written under this name first: a directory there fails it.
    mkdirSync(join(dir, `${DPAPI_FILE_NAME}.${process.pid}.tmp`));

    expect(() => store.set("default", SECRET)).toThrow(/could not write/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("returns null when there is no file", () => {
    const { run, calls } = fakePowerShell();
    const store = secretStoreFor({
      platform: "win32",
      run,
      env,
      dir: freshDir(),
    })!;
    expect(store.get("default")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("says so when the blob belongs to another user or machine", () => {
    const dir = freshDir();
    writeFileSync(join(dir, DPAPI_FILE_NAME), '{"default":"AAAA"}');
    const { run } = recorder(() => ({
      status: 1,
      stdout: "",
      stderr:
        'Exception calling "Unprotect": "Key not valid for use in specified state."',
    }));
    const store = secretStoreFor({ platform: "win32", run, env, dir })!;
    expect(() => store.get("default")).toThrow(/another Windows user/);
  });

  it("reports a PowerShell that cannot be started", () => {
    const { run } = recorder(() => ({
      status: null,
      stdout: "",
      stderr: "",
      error: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }),
    }));
    const store = secretStoreFor({
      platform: "win32",
      run,
      env,
      dir: freshDir(),
    })!;
    expect(() => store.set("default", SECRET)).toThrow(/not installed/);
  });
});

describe("Linux Secret Service store", () => {
  function keyring() {
    const items = new Map<string, string>();
    const rec = recorder(({ args, input }) => {
      const account = args[args.length - 1];
      if (args[0] === "store") {
        items.set(account, input ?? "");
        return ok();
      }
      if (args[0] === "lookup") {
        return items.has(account)
          ? ok(items.get(account))
          : { status: 1, stdout: "", stderr: "" };
      }
      items.delete(account);
      return ok();
    });
    return { ...rec, items };
  }

  it("saves through stdin and reads the value back", () => {
    const { run, calls } = keyring();
    const store = secretStoreFor({ platform: "linux", run })!;
    store.set("default", SECRET);
    expect(store.get("default")).toBe(SECRET);

    expect(calls[0].command).toBe("secret-tool");
    expect(calls[0].args.slice(0, 1)).toEqual(["store"]);
    expect(calls[0].args.slice(-4)).toEqual([
      "service",
      "cognigy-plugin",
      "account",
      "default",
    ]);
    expect(calls[0].input).toBe(SECRET);
    for (const call of calls) {
      expect(call.args.join(" ")).not.toContain(SECRET);
    }
  });

  it("returns null for a missing entry and deletes an existing one", () => {
    const { run } = keyring();
    const store = secretStoreFor({ platform: "linux", run })!;
    expect(store.get("default")).toBeNull();
    expect(store.delete("default")).toBe(false);
    store.set("default", SECRET);
    expect(store.delete("default")).toBe(true);
    expect(store.get("default")).toBeNull();
  });

  it("says so when an entry could not be deleted", () => {
    const { run } = recorder(({ args }) =>
      args[0] === "lookup"
        ? ok(SECRET)
        : { status: 1, stdout: "", stderr: "secret-tool: keyring is locked" },
    );
    const store = secretStoreFor({ platform: "linux", run })!;
    expect(() => store.delete("default")).toThrow(/keyring is locked/);
  });

  it("reports a missing secret-tool", () => {
    const { run } = recorder(() => ({
      status: null,
      stdout: "",
      stderr: "",
      error: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }),
    }));
    const store = secretStoreFor({ platform: "linux", run })!;
    expect(() => store.get("default")).toThrow(/secret-tool is not installed/);
  });

  it("reports a machine without a running keyring", () => {
    const { run } = recorder(() => ({
      status: 1,
      stdout: "",
      stderr: "secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY\n",
    }));
    const store = secretStoreFor({ platform: "linux", run })!;
    expect(() => store.get("default")).toThrow(/Cannot autolaunch D-Bus/);
  });
});

describe("every store", () => {
  const run = recorder(() => ok()).run;
  const stores = (["darwin", "win32", "linux"] as const).map((platform) =>
    secretStoreFor({ platform, run, dir: tmpdir() })!,
  );

  it("refuses an entry name that could change the command", () => {
    for (const store of stores) {
      expect(() => store.set('x" -s "other', SECRET)).toThrow(SecretStoreError);
      expect(() => store.get("../x")).toThrow(SecretStoreError);
    }
  });

  it("refuses a value it could not return unchanged", () => {
    for (const store of stores) {
      expect(() => store.set("default", "two words")).toThrow(/cannot hold/);
      expect(() => store.set("default", "line\nbreak")).toThrow(/cannot hold/);
      expect(() => store.set("default", "")).toThrow(/cannot hold/);
    }
  });
});

describe("a tool that hangs", () => {
  const hang = () =>
    recorder(() => ({
      status: null,
      stdout: "",
      stderr: "",
      error: Object.assign(new Error("spawnSync ETIMEDOUT"), {
        code: "ETIMEDOUT",
      }),
    }));

  it("is reported as such", () => {
    const { run } = hang();
    const store = secretStoreFor({ platform: "darwin", run })!;
    let error: unknown;
    try {
      store.get("default");
    } catch (caught) {
      error = caught;
    }
    expect((error as Error).message).toMatch(/did not answer in time/);
    expect(storeTimedOut(error)).toBe(true);
  });

  it("is asked once by the installer's check, not again to clean up", () => {
    const { run, calls } = hang();
    const result = probeSecretStore(
      secretStoreFor({ platform: "darwin", run }),
    );
    expect(result).toEqual({
      ok: false,
      reason: "security did not answer in time",
    });
    expect(calls).toHaveLength(1);
  });
});

describe("probeSecretStore", () => {
  it("reports a platform without a store", () => {
    expect(probeSecretStore(null)).toEqual({
      ok: false,
      reason: "this operating system has no supported credential store",
    });
  });

  it("gives the reason when the store does not work, and cleans up", () => {
    const { run, calls } = recorder(() => ({
      status: 1,
      stdout: "",
      stderr: "secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY",
    }));
    const result = probeSecretStore(secretStoreFor({ platform: "linux", run }));
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/D-Bus/);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("passes a store that works but cannot remove the throwaway entry", () => {
    const items = new Map<string, string>();
    const { run } = recorder(({ args, input }) => {
      const account = args[args.length - 1];
      if (args[0] === "store") {
        items.set(account, input ?? "");
        return ok();
      }
      if (args[0] === "lookup") return ok(items.get(account));
      return { status: 1, stdout: "", stderr: "secret-tool: cannot clear" };
    });
    expect(
      probeSecretStore(secretStoreFor({ platform: "linux", run })),
    ).toMatchObject({ ok: true });
  });
});

// The real store of the machine the tests run on. Opt-in, so `npm test` never
// writes to a developer's keychain; CI turns it on for each operating system.
const real = process.env.COGNIGY_TEST_REAL_SECRET_STORE === "1";
(real ? describe : describe.skip)("the real credential store", () => {
  const account = `ci-test-${process.pid}`;

  it("saves, returns, replaces and removes a value", () => {
    const store = secretStoreFor({ dir: freshDir() });
    expect(store).not.toBeNull();
    if (!store) return;
    try {
      expect(store.get(account)).toBeNull();
      store.set(account, SECRET);
      expect(store.get(account)).toBe(SECRET);
      store.set(account, 'replaced-"quoted"\\value$1');
      expect(store.get(account)).toBe('replaced-"quoted"\\value$1');
      expect(store.delete(account)).toBe(true);
      expect(store.get(account)).toBeNull();
      expect(store.delete(account)).toBe(false);
    } finally {
      try {
        store.delete(account);
      } catch {
        // The assertion that failed above is the one to report.
      }
    }
  });

  it("passes the installer's check", () => {
    expect(probeSecretStore(secretStoreFor({ dir: freshDir() }))).toMatchObject(
      { ok: true },
    );
  });
});
