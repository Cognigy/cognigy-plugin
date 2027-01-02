import { describe, it, expect, afterEach } from "@jest/globals";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  API_KEY_REF_FIELD,
  API_KEY_STORAGE_FIELD,
  configFileHasPlainKey,
  deleteStoredApiKey,
  describeSharedCredentials,
  formatKeyRef,
  keepConfigFileKey,
  KeyNotSavedError,
  moveConfigFileKey,
  NoCredentialStoreError,
  parseKeyRef,
  resolveKeyRef,
  saveCredentials,
  SHARED_ENTRY,
  stageApiKey,
} from "../credentials.js";
import { SecretStoreError } from "../secretStore.js";
import { memorySecretStore } from "./fixtures/memorySecretStore.js";

const tmpDirs: string[] = [];
function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cognigy-creds-"));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tmpDirs.length)
    rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
});

const CREDS = {
  COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
  COGNIGY_API_KEY: "secret-key",
};

describe("key references", () => {
  it("round-trips store and entry", () => {
    expect(formatKeyRef("keychain", "default")).toBe("keychain:default");
    expect(parseKeyRef("dpapi:claude-desktop")).toEqual({
      kind: "dpapi",
      entry: "claude-desktop",
    });
    expect(parseKeyRef(" secret-service:default ")).toEqual({
      kind: "secret-service",
      entry: "default",
    });
  });

  it("rejects anything else", () => {
    for (const bad of [
      "",
      "default",
      "vault:default",
      "keychain:",
      "keychain:a b",
    ]) {
      expect(parseKeyRef(bad)).toBeNull();
    }
  });
});

describe("resolveKeyRef", () => {
  it("returns the key the reference points at", () => {
    const store = memorySecretStore();
    store.entries.set("default", "secret-key");
    expect(resolveKeyRef("keychain:default", store)).toBe("secret-key");
  });

  it("says what is wrong, without the key", () => {
    const store = memorySecretStore();
    expect(() => resolveKeyRef("nonsense", store)).toThrow(/not a valid/);
    expect(() => resolveKeyRef("keychain:default", store)).toThrow(
      /has no entry "default"/,
    );
    // A home directory copied to another operating system.
    expect(() => resolveKeyRef("dpapi:default", store)).toThrow(
      /this machine does not have/,
    );
    expect(() => resolveKeyRef("keychain:default", null)).toThrow(
      /this machine does not have/,
    );
    expect(() =>
      resolveKeyRef(
        "keychain:default",
        memorySecretStore({ failWith: "the keychain is locked" }),
      ),
    ).toThrow(/could not be read.*the keychain is locked/);
  });
});

describe("stageApiKey", () => {
  it("saves the key and returns the reference to write in its place", () => {
    const store = memorySecretStore({ kind: "secret-service" });
    const staged = stageApiKey("default", "secret-key", undefined, { store });
    expect(staged).toMatchObject({
      ref: "secret-service:default",
      kind: "secret-service",
    });
    expect(store.entries.get("default")).toBe("secret-key");
  });

  it("does not write again when the key is already there", () => {
    const store = memorySecretStore();
    const first = stageApiKey("default", "secret-key", undefined, { store });
    const again = stageApiKey("default", "secret-key", first?.ref, { store });
    expect(again?.ref).toBe("keychain:default");
    expect(store.writes).toBe(1);
    // Nothing was staged, so neither outcome may remove the key in use.
    again?.commit();
    again?.discard();
    expect(store.entries.get("default")).toBe("secret-key");
  });

  it("saves a changed key next to the one in use, which stays until the commit", () => {
    const store = memorySecretStore();
    store.entries.set("default", "old-key");

    const staged = stageApiKey("default", "new-key", "keychain:default", {
      store,
    });
    expect(staged?.ref).toBe("keychain:default-2");
    expect(store.entries.get("default")).toBe("old-key");
    expect(store.entries.get("default-2")).toBe("new-key");

    staged?.commit();
    expect([...store.entries]).toEqual([["default-2", "new-key"]]);

    // The next change goes back to the first entry.
    const next = stageApiKey("default", "newer-key", staged?.ref, { store });
    expect(next?.ref).toBe("keychain:default");
    next?.commit();
    expect([...store.entries]).toEqual([["default", "newer-key"]]);
  });

  it("removes only the staged key when the file could not be written", () => {
    const store = memorySecretStore();
    store.entries.set("default", "old-key");
    const staged = stageApiKey("default", "new-key", "keychain:default", {
      store,
    });
    staged?.discard();
    expect([...store.entries]).toEqual([["default", "old-key"]]);
  });

  it("throws without a store", () => {
    expect(() =>
      stageApiKey("default", "k", undefined, { store: null }),
    ).toThrow(NoCredentialStoreError);
  });

  it("returns null without a store once the user agreed to a file", () => {
    expect(
      stageApiKey("default", "k", undefined, {
        store: null,
        allowPlaintext: true,
      }),
    ).toBeNull();
  });

  it("never answers a store that failed with an unencrypted file", () => {
    const locked = memorySecretStore({ failWith: "the keyring is locked" });
    for (const allowPlaintext of [false, true]) {
      let thrown: unknown;
      try {
        stageApiKey("default", "k", undefined, {
          store: locked,
          allowPlaintext,
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(KeyNotSavedError);
      expect((thrown as Error).message).toBe(
        "The API key was not saved in the test store: the keyring is locked.",
      );
    }
  });

  it("says why a value the store cannot hold was not saved", () => {
    const store = {
      ...memorySecretStore(),
      set() {
        throw new SecretStoreError("the value has characters it cannot hold");
      },
    };
    expect(() =>
      stageApiKey("default", "key with space", undefined, {
        store,
        allowPlaintext: true,
      }),
    ).toThrow(/not saved in the test store: the value has characters/);
  });

  it("replaces an entry it cannot read", () => {
    // e.g. a Windows blob copied from another machine.
    const inner = memorySecretStore();
    inner.entries.set("default", "unreadable");
    const store = {
      ...inner,
      get(entry: string) {
        if (entry === "default") throw new Error("could not decrypt");
        return inner.get(entry);
      },
    };
    const staged = stageApiKey("default", "k", "keychain:default", { store });
    expect(staged?.ref).toBe("keychain:default-2");
    staged?.commit();
    expect([...inner.entries]).toEqual([["default-2", "k"]]);
  });

  it("does not ask a hung store a second time", () => {
    let calls = 0;
    const store = {
      ...memorySecretStore(),
      get(): string | null {
        calls += 1;
        throw new SecretStoreError("security did not answer in time", true);
      },
      set() {
        calls += 1;
      },
    };
    expect(() =>
      stageApiKey("default", "k", "keychain:default", { store }),
    ).toThrow(/did not answer in time/);
    expect(calls).toBe(1);
  });

  it("starts over when the reference names another store", () => {
    // A home directory copied from a Windows machine.
    const store = memorySecretStore();
    const staged = stageApiKey("default", "k", "dpapi:default", { store });
    expect(staged?.ref).toBe("keychain:default");
  });

  it("still uses the store when the user agreed to a file", () => {
    const store = memorySecretStore();
    expect(
      stageApiKey("default", "k", undefined, { store, allowPlaintext: true })
        ?.ref,
    ).toBe("keychain:default");
  });
});

describe("saveCredentials", () => {
  it("writes the URL and a reference, never the key", () => {
    const dir = freshDir();
    const store = memorySecretStore();
    const saved = saveCredentials(CREDS, { store, dir });

    expect(saved.summary).toMatch(/API key in the macOS Keychain/);
    const text = readFileSync(saved.file, "utf8");
    expect(text).not.toContain("secret-key");
    expect(JSON.parse(text)).toEqual({
      COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
      [API_KEY_REF_FIELD]: "keychain:default",
    });
    expect(store.entries.get(SHARED_ENTRY)).toBe("secret-key");
  });

  it("saves once for the several clients of one installer run", () => {
    const dir = freshDir();
    const store = memorySecretStore();
    saveCredentials(CREDS, { store, dir });
    saveCredentials(CREDS, { store, dir });
    expect(store.writes).toBe(1);
    expect([...store.entries]).toEqual([["default", "secret-key"]]);
  });

  it("switches URL and key together when both change", () => {
    const dir = freshDir();
    const store = memorySecretStore();
    saveCredentials(CREDS, { store, dir });
    const saved = saveCredentials(
      {
        COGNIGY_API_BASE_URL: "https://api.customer.example",
        COGNIGY_API_KEY: "customer-key",
      },
      { store, dir },
    );
    expect(JSON.parse(readFileSync(saved.file, "utf8"))).toEqual({
      COGNIGY_API_BASE_URL: "https://api.customer.example",
      [API_KEY_REF_FIELD]: "keychain:default-2",
    });
    expect([...store.entries]).toEqual([["default-2", "customer-key"]]);
  });

  it("keeps the old URL with the old key when the file cannot be written", () => {
    const dir = freshDir();
    const store = memorySecretStore();
    const { file } = saveCredentials(CREDS, { store, dir });
    const before = readFileSync(file, "utf8");
    // The file is written under this name first: a directory there fails it.
    mkdirSync(`${file}.${process.pid}.tmp`);
    mkdirSync(join(`${file}.${process.pid}.tmp`, "in-the-way"));

    expect(() =>
      saveCredentials(
        {
          COGNIGY_API_BASE_URL: "https://api.customer.example",
          COGNIGY_API_KEY: "customer-key",
        },
        { store, dir },
      ),
    ).toThrow();

    // A client that starts now still sends the old key to the old URL.
    expect(readFileSync(file, "utf8")).toBe(before);
    expect([...store.entries]).toEqual([["default", "secret-key"]]);
    expect(resolveKeyRef(JSON.parse(before)[API_KEY_REF_FIELD], store)).toBe(
      "secret-key",
    );
  });

  it("writes nothing when there is no store and no consent", () => {
    const dir = freshDir();
    expect(() => saveCredentials(CREDS, { store: null, dir })).toThrow(
      NoCredentialStoreError,
    );
    expect(configFileHasPlainKey(dir)).toBe(false);
    expect(describeSharedCredentials(join(dir, "config.json"))).toBeNull();
  });

  it("writes nothing when the store fails, also with consent to a file", () => {
    const dir = freshDir();
    expect(() =>
      saveCredentials(CREDS, {
        store: memorySecretStore({ failWith: "the keyring is locked" }),
        dir,
        allowPlaintext: true,
      }),
    ).toThrow(KeyNotSavedError);
    expect(existsSync(join(dir, "config.json"))).toBe(false);
  });

  it("writes the key itself only with consent, and says so", () => {
    const dir = freshDir();
    const saved = saveCredentials(CREDS, {
      store: null,
      dir,
      allowPlaintext: true,
    });
    expect(saved.summary).toMatch(/unencrypted/);
    // Marked as agreed to, so the engine does not suggest `update` for it.
    expect(JSON.parse(readFileSync(saved.file, "utf8"))).toEqual({
      ...CREDS,
      [API_KEY_STORAGE_FIELD]: "file",
    });
    expect(describeSharedCredentials(saved.file)).toMatch(/unencrypted/);
  });
});

describe("moveConfigFileKey", () => {
  it("moves the key into the store and keeps the other fields", () => {
    const dir = freshDir();
    const file = join(dir, "config.json");
    writeFileSync(
      file,
      JSON.stringify({
        ...CREDS,
        COGNIGY_ENDPOINT_BASE_URL: "https://endpoint.example",
        [API_KEY_STORAGE_FIELD]: "file",
      }),
    );
    const store = memorySecretStore();

    expect(moveConfigFileKey({ store, dir })).toEqual({
      file,
      moved: true,
      detail: "macOS Keychain",
    });
    expect(store.entries.get(SHARED_ENTRY)).toBe("secret-key");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
      COGNIGY_ENDPOINT_BASE_URL: "https://endpoint.example",
      [API_KEY_REF_FIELD]: "keychain:default",
    });
    expect(describeSharedCredentials(file)).toBe(
      "API key in the macOS Keychain",
    );
  });

  it("has nothing to do when the file holds no key", () => {
    const dir = freshDir();
    expect(moveConfigFileKey({ store: memorySecretStore(), dir })).toBeNull();
    saveCredentials(CREDS, { store: memorySecretStore(), dir });
    expect(moveConfigFileKey({ store: memorySecretStore(), dir })).toBeNull();
  });

  it("leaves the file as it is when the store fails", () => {
    const dir = freshDir();
    const file = join(dir, "config.json");
    writeFileSync(file, JSON.stringify(CREDS));
    const result = moveConfigFileKey({
      store: memorySecretStore({ failWith: "the keyring is locked" }),
      dir,
    });
    expect(result).toEqual({
      file,
      moved: false,
      detail: "the keyring is locked",
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(CREDS);
  });
});

describe("keepConfigFileKey", () => {
  it("marks a key that stays in the file, and nothing else", () => {
    const dir = freshDir();
    const file = join(dir, "config.json");
    keepConfigFileKey(dir);
    expect(existsSync(file)).toBe(false);

    writeFileSync(file, JSON.stringify(CREDS));
    keepConfigFileKey(dir);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      ...CREDS,
      [API_KEY_STORAGE_FIELD]: "file",
    });
    // The next update still finds the key and tries to move it.
    expect(configFileHasPlainKey(dir)).toBe(true);
  });

  it("leaves a file alone that holds a reference", () => {
    const dir = freshDir();
    const { file } = saveCredentials(CREDS, {
      store: memorySecretStore(),
      dir,
    });
    const before = readFileSync(file, "utf8");
    keepConfigFileKey(dir);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});

describe("deleteStoredApiKey", () => {
  it("removes both entries of a key and says whether there was one", () => {
    const store = memorySecretStore();
    store.entries.set("default", "k");
    store.entries.set("default-2", "k2");
    store.entries.set("claude-desktop", "other");
    expect(deleteStoredApiKey("default", store)).toBe("removed");
    expect([...store.entries.keys()]).toEqual(["claude-desktop"]);
    expect(deleteStoredApiKey("default", store)).toBe("absent");
    expect(deleteStoredApiKey("default", null)).toBe("absent");
  });

  it("reports a store that did not let go of the key, and never throws", () => {
    const locked = memorySecretStore({ failWith: "the keyring is locked" });
    expect(deleteStoredApiKey("default", locked)).toBe("failed");
  });

  it("does not ask a hung store a second time", () => {
    let calls = 0;
    const store = {
      ...memorySecretStore(),
      delete(): boolean {
        calls += 1;
        throw new SecretStoreError("security did not answer in time", true);
      },
    };
    expect(deleteStoredApiKey("default", store)).toBe("failed");
    expect(calls).toBe(1);
  });
});
