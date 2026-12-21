import { describe, it, expect, afterEach } from "@jest/globals";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  API_KEY_REF_FIELD,
  configFileHasPlainKey,
  deleteStoredApiKey,
  describeSharedCredentials,
  formatKeyRef,
  moveConfigFileKey,
  NoCredentialStoreError,
  parseKeyRef,
  resolveKeyRef,
  saveCredentials,
  SHARED_ENTRY,
  storeApiKey,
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

describe("storeApiKey", () => {
  it("saves the key and returns the reference to write in its place", () => {
    const store = memorySecretStore({ kind: "secret-service" });
    expect(storeApiKey("default", "secret-key", { store })).toBe(
      "secret-service:default",
    );
    expect(store.entries.get("default")).toBe("secret-key");
  });

  it("does not write again when the key is already there", () => {
    const store = memorySecretStore();
    storeApiKey("default", "secret-key", { store });
    storeApiKey("default", "secret-key", { store });
    expect(store.writes).toBe(1);
    storeApiKey("default", "other-key", { store });
    expect(store.writes).toBe(2);
  });

  it("throws without a working store, and names the reason", () => {
    expect(() => storeApiKey("default", "k", { store: null })).toThrow(
      NoCredentialStoreError,
    );
    const locked = memorySecretStore({ failWith: "the keyring is locked" });
    expect(() => storeApiKey("default", "k", { store: locked })).toThrow(
      /the keyring is locked.*--allow-plaintext/,
    );
  });

  it("replaces an entry it cannot read", () => {
    // e.g. a Windows blob copied from another machine.
    let readable = false;
    const inner = memorySecretStore();
    const store = {
      ...inner,
      get(entry: string) {
        if (!readable) throw new Error("could not decrypt");
        return inner.get(entry);
      },
      set(entry: string, secret: string) {
        inner.set(entry, secret);
        readable = true;
      },
    };
    expect(storeApiKey("default", "k", { store })).toBe("keychain:default");
    expect(inner.entries.get("default")).toBe("k");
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
    expect(() => storeApiKey("default", "k", { store })).toThrow(
      /did not answer in time/,
    );
    expect(calls).toBe(1);
  });

  it("returns null without a working store once the user agreed to a file", () => {
    expect(
      storeApiKey("default", "k", { store: null, allowPlaintext: true }),
    ).toBeNull();
  });

  it("still prefers the store when the user agreed to a file", () => {
    const store = memorySecretStore();
    expect(storeApiKey("default", "k", { store, allowPlaintext: true })).toBe(
      "keychain:default",
    );
  });
});

describe("saveCredentials", () => {
  it("writes the URL and a reference, never the key", () => {
    const dir = freshDir();
    const store = memorySecretStore();
    const saved = saveCredentials(CREDS, { store, dir });

    expect(saved.storage).toBe("keychain");
    expect(saved.summary).toMatch(/API key in the macOS Keychain/);
    const text = readFileSync(saved.file, "utf8");
    expect(text).not.toContain("secret-key");
    expect(JSON.parse(text)).toEqual({
      COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
      [API_KEY_REF_FIELD]: "keychain:default",
    });
    expect(store.entries.get(SHARED_ENTRY)).toBe("secret-key");
  });

  it("writes nothing when there is no store and no consent", () => {
    const dir = freshDir();
    expect(() => saveCredentials(CREDS, { store: null, dir })).toThrow(
      NoCredentialStoreError,
    );
    expect(configFileHasPlainKey(dir)).toBe(false);
    expect(describeSharedCredentials(join(dir, "config.json"))).toBeNull();
  });

  it("writes the key itself only with consent, and says so", () => {
    const dir = freshDir();
    const saved = saveCredentials(CREDS, {
      store: null,
      dir,
      allowPlaintext: true,
    });
    expect(saved.storage).toBe("plaintext");
    expect(saved.summary).toMatch(/unencrypted/);
    expect(JSON.parse(readFileSync(saved.file, "utf8"))).toEqual(CREDS);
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

describe("deleteStoredApiKey", () => {
  it("removes the entry and never throws", () => {
    const store = memorySecretStore();
    store.entries.set("default", "k");
    expect(deleteStoredApiKey("default", store)).toBe(true);
    expect(deleteStoredApiKey("default", store)).toBe(false);
    expect(deleteStoredApiKey("default", null)).toBe(false);
  });
});
