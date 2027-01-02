import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from "@jest/globals";

// Mock the on-disk fallback so tests never touch the real ~/.cognigy-plugin.
// Default: empty (behaves as if no fallback file exists).
const readUserConfigFile = jest.fn<() => Record<string, string>>(() => ({}));
jest.unstable_mockModule("../userConfigFile.js", () => ({
  readUserConfigFile,
  writeUserConfigFile: jest.fn(),
  USER_CONFIG_FILE: "/fake/.cognigy-plugin/config.json",
  USER_CONFIG_DIR: "/fake/.cognigy-plugin",
}));

// And the credential store, so no test asks the machine's real keychain.
// Default: this machine has none.
const secretStoreFor = jest.fn<() => unknown>(() => null);
jest.unstable_mockModule("../secretStore.js", () => ({
  secretStoreFor,
  storeTimedOut: () => false,
  SECRET_STORE_LABELS: {
    keychain: "macOS Keychain",
    dpapi: "Windows Data Protection (DPAPI)",
    "secret-service": "Secret Service keyring",
  },
}));

const { loadConfig, loadConfigForEnvironment, normalizeApiBaseUrl } =
  await import("../config.js");
const { memorySecretStore } = await import("./fixtures/memorySecretStore.js");

describe("loadConfig", () => {
  let savedEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    savedEnv = { ...process.env };
    readUserConfigFile.mockReset();
    readUserConfigFile.mockReturnValue({});
    secretStoreFor.mockReset();
    secretStoreFor.mockReturnValue(null);
    delete process.env.COGNIGY_API_KEY_REF;
  });

  afterEach(() => {
    process.env = savedEnv;
  });

  it("throws when COGNIGY_API_BASE_URL is missing", () => {
    delete process.env.COGNIGY_API_BASE_URL;
    process.env.COGNIGY_API_KEY = "test-key";
    expect(() => loadConfig()).toThrow(/COGNIGY_API_BASE_URL is not set/);
  });

  it("throws when COGNIGY_API_KEY is missing", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    delete process.env.COGNIGY_API_KEY;
    expect(() => loadConfig()).toThrow(/COGNIGY_API_KEY is not set/);
  });

  it("normalizes bare UI URL to API URL", () => {
    process.env.COGNIGY_API_BASE_URL = "https://dev.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    const config = loadConfig();
    expect(config.apiBaseUrl).toBe("https://api-dev.cognigy.ai");
  });

  it("keeps already-correct API URL unchanged", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    const config = loadConfig();
    expect(config.apiBaseUrl).toBe("https://api-trial.cognigy.ai");
  });

  it("strips trailing slashes from API URL", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai///";
    process.env.COGNIGY_API_KEY = "test-key";
    const config = loadConfig();
    expect(config.apiBaseUrl).toBe("https://api-trial.cognigy.ai");
  });

  it("derives endpoint URL from API URL", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    const config = loadConfig();
    expect(config.endpointBaseUrl).toBe("https://endpoint-trial.cognigy.ai");
  });

  it("derives webchat URL from API URL", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    const config = loadConfig();
    expect(config.webchatBaseUrl).toBe("https://webchat-trial.cognigy.ai");
  });

  it("derives the Insights URL from the API URL, local cluster included", () => {
    process.env.COGNIGY_API_KEY = "test-key";
    delete process.env.COGNIGY_INSIGHTS_BASE_URL;
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    expect(loadConfig().insightsBaseUrl).toBe(
      "https://insights-api-trial.cognigy.ai",
    );
    process.env.COGNIGY_API_BASE_URL = "http://api.test";
    expect(loadConfig().insightsBaseUrl).toBe("http://insights-api.test");
  });

  it("leaves the Insights URL empty when it cannot be derived, unless overridden", () => {
    process.env.COGNIGY_API_KEY = "test-key";
    process.env.COGNIGY_API_BASE_URL = "https://cognigy.example.com";
    delete process.env.COGNIGY_INSIGHTS_BASE_URL;
    expect(loadConfig().insightsBaseUrl).toBe("");
    process.env.COGNIGY_INSIGHTS_BASE_URL = "https://insights.example.com";
    expect(loadConfig().insightsBaseUrl).toBe("https://insights.example.com");
  });

  it("derives endpoint/static/webchat URLs from a tenant host with a prefixed api- segment", () => {
    process.env.COGNIGY_API_BASE_URL = "https://cognigy-api-na1.nicecxone.com";
    process.env.COGNIGY_API_KEY = "test-key";
    const config = loadConfig();
    expect(config.apiBaseUrl).toBe("https://cognigy-api-na1.nicecxone.com");
    expect(config.endpointBaseUrl).toBe(
      "https://cognigy-endpoint-na1.nicecxone.com",
    );
    expect(config.webchatBaseUrl).toBe(
      "https://cognigy-webchat-na1.nicecxone.com",
    );
    expect(config.staticFilesBaseUrl).toBe(
      "https://cognigy-static-na1.nicecxone.com",
    );
  });

  it("does not match 'api-' occurring mid-segment instead of at a segment boundary", () => {
    process.env.COGNIGY_API_BASE_URL = "https://myapi-dev.example.com";
    process.env.COGNIGY_API_KEY = "test-key";
    const config = loadConfig();
    expect(config.endpointBaseUrl).toBe("https://myapi-dev.example.com");
    expect(config.webchatBaseUrl).toBe("https://myapi-dev.example.com");
    expect(config.staticFilesBaseUrl).toBe("https://myapi-dev.example.com");
  });

  it("derives sibling hosts when 'api' is a whole DNS label (local cluster)", () => {
    // A local cluster has no environment suffix, so its hostnames are
    // api.test / endpoint.test rather than api-dev / endpoint-dev.
    process.env.COGNIGY_API_BASE_URL = "https://api.test";
    process.env.COGNIGY_API_KEY = "test-key";
    const config = loadConfig();
    expect(config.apiBaseUrl).toBe("https://api.test");
    expect(config.endpointBaseUrl).toBe("https://endpoint.test");
    expect(config.webchatBaseUrl).toBe("https://webchat.test");
    expect(config.staticFilesBaseUrl).toBe("https://static.test");
  });

  it("derives sibling hosts when 'api' is the first of several labels", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api.cognigy.local:8443";
    process.env.COGNIGY_API_KEY = "test-key";
    const config = loadConfig();
    expect(config.endpointBaseUrl).toBe("https://endpoint.cognigy.local:8443");
  });

  it("does not treat a label that merely starts with 'api' as the api segment", () => {
    process.env.COGNIGY_API_BASE_URL = "https://apix.example.com";
    process.env.COGNIGY_API_KEY = "test-key";
    const config = loadConfig();
    expect(config.endpointBaseUrl).toBe("https://apix.example.com");
  });

  it("warns at boot when no sibling host can be derived and no override is set", () => {
    process.env.COGNIGY_API_BASE_URL = "https://cognigy.example.com";
    process.env.COGNIGY_API_KEY = "test-key";
    delete process.env.COGNIGY_ENDPOINT_BASE_URL;
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      loadConfig();
      expect(spy).toHaveBeenCalledWith(
        expect.stringContaining("Could not derive the endpoint host"),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("does not warn when the endpoint host is overridden explicitly", () => {
    process.env.COGNIGY_API_BASE_URL = "https://cognigy.example.com";
    process.env.COGNIGY_API_KEY = "test-key";
    process.env.COGNIGY_ENDPOINT_BASE_URL = "https://chat.example.com";
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      loadConfig();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("reads sibling-host overrides from the setup file when credentials come from it", () => {
    delete process.env.COGNIGY_API_BASE_URL;
    delete process.env.COGNIGY_API_KEY;
    delete process.env.COGNIGY_ENDPOINT_BASE_URL;
    readUserConfigFile.mockReturnValue({
      COGNIGY_API_BASE_URL: "https://cognigy.example.com",
      COGNIGY_API_KEY: "file-key",
      COGNIGY_ENDPOINT_BASE_URL: "https://chat.example.com",
    });
    const config = loadConfig();
    expect(config.endpointBaseUrl).toBe("https://chat.example.com");
  });

  it("uses explicit COGNIGY_ENDPOINT_BASE_URL if provided", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    process.env.COGNIGY_ENDPOINT_BASE_URL =
      "https://custom-endpoint.example.com";
    const config = loadConfig();
    expect(config.endpointBaseUrl).toBe("https://custom-endpoint.example.com");
  });

  it("uses explicit COGNIGY_WEBCHAT_BASE_URL if provided", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    process.env.COGNIGY_WEBCHAT_BASE_URL = "https://custom-webchat.example.com";
    const config = loadConfig();
    expect(config.webchatBaseUrl).toBe("https://custom-webchat.example.com");
  });

  it("defaults serverName to cognigy-api-mcp", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    delete process.env.MCP_SERVER_NAME;
    const config = loadConfig();
    expect(config.serverName).toBe("cognigy-api-mcp");
  });

  it("uses custom MCP_SERVER_NAME if provided", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    process.env.MCP_SERVER_NAME = "my-custom-server";
    const config = loadConfig();
    expect(config.serverName).toBe("my-custom-server");
  });

  it("defaults logLevel to info", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    delete process.env.LOG_LEVEL;
    const config = loadConfig();
    expect(config.logLevel).toBe("info");
  });

  it.each(["debug", "warn", "error"] as const)(
    "accepts valid log level: %s",
    (level) => {
      process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
      process.env.COGNIGY_API_KEY = "test-key";
      process.env.LOG_LEVEL = level;
      const config = loadConfig();
      expect(config.logLevel).toBe(level);
    },
  );

  it("falls back to info for invalid LOG_LEVEL", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    process.env.LOG_LEVEL = "verbose";
    const config = loadConfig();
    expect(config.logLevel).toBe("info");
  });

  it("parses RATE_LIMIT_MAX_REQUESTS correctly", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    process.env.RATE_LIMIT_MAX_REQUESTS = "50";
    const config = loadConfig();
    expect(config.rateLimit.maxRequests).toBe(50);
  });

  it("defaults rate limit values when env vars not set", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    delete process.env.RATE_LIMIT_MAX_REQUESTS;
    delete process.env.RATE_LIMIT_WINDOW_MS;
    const config = loadConfig();
    expect(config.rateLimit.maxRequests).toBe(100);
    expect(config.rateLimit.windowMs).toBe(60000);
  });

  it("falls back to defaults for non-numeric rate limit values", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    process.env.RATE_LIMIT_MAX_REQUESTS = "not-a-number";
    process.env.RATE_LIMIT_WINDOW_MS = "abc";
    const config = loadConfig();
    expect(config.rateLimit.maxRequests).toBe(100);
    expect(config.rateLimit.windowMs).toBe(60000);
  });

  it("enables audit attribution by default", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    delete process.env.COGNIGY_DISABLE_AUDIT_ATTRIBUTION;
    expect(loadConfig().auditAttribution).toBe(true);
  });

  it.each(["1", "true", "TRUE", "yes"])(
    "disables audit attribution when COGNIGY_DISABLE_AUDIT_ATTRIBUTION=%s",
    (value) => {
      process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
      process.env.COGNIGY_API_KEY = "test-key";
      process.env.COGNIGY_DISABLE_AUDIT_ATTRIBUTION = value;
      expect(loadConfig().auditAttribution).toBe(false);
    },
  );

  it("keeps audit attribution on for a falsy opt-out value", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
    process.env.COGNIGY_API_KEY = "test-key";
    process.env.COGNIGY_DISABLE_AUDIT_ATTRIBUTION = "false";
    expect(loadConfig().auditAttribution).toBe(true);
  });

  describe("on-disk fallback (setup CLI)", () => {
    it("does not read the fallback file when both env vars are set", () => {
      process.env.COGNIGY_API_BASE_URL = "https://api-dev.cognigy.ai";
      process.env.COGNIGY_API_KEY = "env-key";
      loadConfig();
      expect(readUserConfigFile).not.toHaveBeenCalled();
    });

    it("sources both values from the file when env vars are absent", () => {
      delete process.env.COGNIGY_API_BASE_URL;
      delete process.env.COGNIGY_API_KEY;
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
        COGNIGY_API_KEY: "file-key",
      });
      const config = loadConfig();
      expect(config.apiBaseUrl).toBe("https://api-trial.cognigy.ai");
      expect(config.apiKey).toBe("file-key");
    });

    it("lets an env var take precedence over the file per-field", () => {
      delete process.env.COGNIGY_API_BASE_URL;
      process.env.COGNIGY_API_KEY = "env-key";
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
        COGNIGY_API_KEY: "file-key",
      });
      const config = loadConfig();
      expect(config.apiBaseUrl).toBe("https://api-trial.cognigy.ai"); // from file
      expect(config.apiKey).toBe("env-key"); // env wins
    });

    it("points users at the setup command when nothing is configured", () => {
      delete process.env.COGNIGY_API_BASE_URL;
      delete process.env.COGNIGY_API_KEY;
      expect(() => loadConfig()).toThrow(/setup/);
    });
  });

  describe("API key in the credential store", () => {
    const URL = "https://api-trial.cognigy.ai";

    function storeWith(entry: string, key: string) {
      const store = memorySecretStore();
      store.entries.set(entry, key);
      secretStoreFor.mockReturnValue(store);
      return store;
    }

    it("follows the reference in the setup file", () => {
      delete process.env.COGNIGY_API_BASE_URL;
      delete process.env.COGNIGY_API_KEY;
      storeWith("default", "stored-key");
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: URL,
        COGNIGY_API_KEY_REF: "keychain:default",
      });
      const config = loadConfig();
      expect(config.apiBaseUrl).toBe(URL);
      expect(config.apiKey).toBe("stored-key");
    });

    it("follows a reference in the environment without reading the file", () => {
      // Claude Desktop: its connector's env carries the URL and a reference.
      process.env.COGNIGY_API_BASE_URL = URL;
      delete process.env.COGNIGY_API_KEY;
      process.env.COGNIGY_API_KEY_REF = "keychain:claude-desktop";
      storeWith("claude-desktop", "desktop-key");
      expect(loadConfig().apiKey).toBe("desktop-key");
      expect(readUserConfigFile).not.toHaveBeenCalled();
    });

    it("lets COGNIGY_API_KEY win over any reference, without asking the store", () => {
      process.env.COGNIGY_API_BASE_URL = URL;
      process.env.COGNIGY_API_KEY = "env-key";
      process.env.COGNIGY_API_KEY_REF = "keychain:claude-desktop";
      expect(loadConfig().apiKey).toBe("env-key");
      expect(secretStoreFor).not.toHaveBeenCalled();
    });

    it("says how to fix a reference that leads nowhere", () => {
      delete process.env.COGNIGY_API_BASE_URL;
      delete process.env.COGNIGY_API_KEY;
      secretStoreFor.mockReturnValue(memorySecretStore());
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: URL,
        COGNIGY_API_KEY_REF: "keychain:default",
      });
      expect(() => loadConfig()).toThrow(
        /has no entry "default".*cognigy-setup.*COGNIGY_API_KEY/,
      );
    });

    it("does not fall back to the setup file when the environment's reference fails", () => {
      // The file may hold another tenant's key than the URL in the environment.
      process.env.COGNIGY_API_BASE_URL = URL;
      delete process.env.COGNIGY_API_KEY;
      process.env.COGNIGY_API_KEY_REF = "keychain:claude-desktop";
      secretStoreFor.mockReturnValue(memorySecretStore());
      readUserConfigFile.mockReturnValue({ COGNIGY_API_KEY: "file-key" });
      expect(() => loadConfig()).toThrow(/has no entry "claude-desktop"/);
    });

    it("uses a key the file still holds when its reference fails", () => {
      delete process.env.COGNIGY_API_BASE_URL;
      delete process.env.COGNIGY_API_KEY;
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: URL,
        COGNIGY_API_KEY_REF: "keychain:default",
        COGNIGY_API_KEY: "file-key",
      });
      expect(loadConfig().apiKey).toBe("file-key");
    });

    it("points at the update when a store exists but the file holds the key", () => {
      delete process.env.COGNIGY_API_BASE_URL;
      delete process.env.COGNIGY_API_KEY;
      secretStoreFor.mockReturnValue(memorySecretStore());
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: URL,
        COGNIGY_API_KEY: "file-key",
      });
      const spy = jest.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(loadConfig().apiKey).toBe("file-key");
        const note = String(spy.mock.calls[0]?.[0]);
        expect(note).toMatch(/not encrypted.*cognigy-setup update/);
        expect(note).not.toContain("file-key");
      } finally {
        spy.mockRestore();
      }
    });

    it("stays quiet about a key that is in the file on purpose", () => {
      // The user agreed to it, or the update found no store to move it to.
      delete process.env.COGNIGY_API_BASE_URL;
      delete process.env.COGNIGY_API_KEY;
      secretStoreFor.mockReturnValue(memorySecretStore());
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: URL,
        COGNIGY_API_KEY: "file-key",
        COGNIGY_API_KEY_STORAGE: "file",
      });
      const spy = jest.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(loadConfig().apiKey).toBe("file-key");
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    it("stays quiet about a key in the file where no store exists", () => {
      delete process.env.COGNIGY_API_BASE_URL;
      delete process.env.COGNIGY_API_KEY;
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: URL,
        COGNIGY_API_KEY: "file-key",
      });
      const spy = jest.spyOn(console, "error").mockImplementation(() => {});
      try {
        loadConfig();
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
  });

  // Hosts that don't implement the `userConfig` manifest extension (VS Code,
  // Kiro, …) pass "${user_config.cognigy_api_key}" through verbatim. Those
  // strings are non-empty, so without this handling they both masquerade as
  // real credentials and shadow the on-disk fallback.
  describe("unexpanded userConfig placeholders", () => {
    const BASE_PLACEHOLDER = "${user_config.cognigy_api_base_url}";
    const KEY_PLACEHOLDER = "${user_config.cognigy_api_key}";

    it("treats placeholder env values as unset and reads the file instead", () => {
      process.env.COGNIGY_API_BASE_URL = BASE_PLACEHOLDER;
      process.env.COGNIGY_API_KEY = KEY_PLACEHOLDER;
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
        COGNIGY_API_KEY: "file-key",
      });
      const config = loadConfig();
      expect(config.apiBaseUrl).toBe("https://api-trial.cognigy.ai");
      expect(config.apiKey).toBe("file-key");
    });

    it("does not use a placeholder as the API base URL", () => {
      process.env.COGNIGY_API_BASE_URL = BASE_PLACEHOLDER;
      process.env.COGNIGY_API_KEY = "real-key";
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
      });
      // Previously the placeholder survived normalisation and reached axios as
      // a baseURL, producing ERR_INVALID_URL on the first request.
      expect(loadConfig().apiBaseUrl).toBe("https://api-trial.cognigy.ai");
    });

    it("explains the placeholder in the error when no fallback exists", () => {
      process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
      process.env.COGNIGY_API_KEY = KEY_PLACEHOLDER;
      expect(() => loadConfig()).toThrow(/did not substitute/);
    });

    it("tolerates surrounding whitespace around a placeholder", () => {
      process.env.COGNIGY_API_BASE_URL = `  ${BASE_PLACEHOLDER}  `;
      process.env.COGNIGY_API_KEY = "real-key";
      readUserConfigFile.mockReturnValue({
        COGNIGY_API_BASE_URL: "https://api-trial.cognigy.ai",
      });
      expect(loadConfig().apiBaseUrl).toBe("https://api-trial.cognigy.ai");
    });

    it("keeps real values that merely contain a dollar sign", () => {
      process.env.COGNIGY_API_BASE_URL = "https://api-trial.cognigy.ai";
      process.env.COGNIGY_API_KEY = "ab$c{def}";
      expect(loadConfig().apiKey).toBe("ab$c{def}");
    });
  });
});

describe("loadConfigForEnvironment", () => {
  let savedEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    savedEnv = { ...process.env };
  });

  afterEach(() => {
    process.env = savedEnv;
  });

  const trial = {
    apiBaseUrl: "https://api-trial.cognigy.ai",
    apiKey: "FAKE-KEY-123",
  };

  it("uses the entry's base URL and key, normalising a bare UI URL", () => {
    const config = loadConfigForEnvironment({
      apiBaseUrl: "https://trial.cognigy.ai/",
      apiKey: "FAKE-KEY-123",
    });
    expect(config.apiBaseUrl).toBe("https://api-trial.cognigy.ai");
    expect(config.apiKey).toBe("FAKE-KEY-123");
  });

  it("warns without pointing at variables it ignores when no host can be derived", () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      loadConfigForEnvironment({
        ...trial,
        apiBaseUrl: "https://cognigy.example.com",
      });
      const warning = String(spy.mock.calls[0]?.[0]);
      expect(warning).toContain("Could not derive the endpoint host");
      expect(warning).toContain("cannot set other hosts yet");
      expect(warning).not.toContain("COGNIGY_ENDPOINT_BASE_URL");
    } finally {
      spy.mockRestore();
    }
  });

  it("derives endpoint, webchat and static hosts from the API host", () => {
    const config = loadConfigForEnvironment(trial);
    expect(config.endpointBaseUrl).toBe("https://endpoint-trial.cognigy.ai");
    expect(config.webchatBaseUrl).toBe("https://webchat-trial.cognigy.ai");
    expect(config.staticFilesBaseUrl).toBe("https://static-trial.cognigy.ai");
  });

  it("ignores the credential and host override process variables", () => {
    process.env.COGNIGY_API_BASE_URL = "https://api-stale.cognigy.ai";
    process.env.COGNIGY_API_KEY = "STALE-KEY";
    process.env.COGNIGY_ENDPOINT_BASE_URL = "https://stale-endpoint.example";
    process.env.COGNIGY_WEBCHAT_BASE_URL = "https://stale-webchat.example";
    process.env.COGNIGY_STATIC_FILES_BASE_URL = "https://stale-static.example";

    const config = loadConfigForEnvironment(trial);
    expect(config.apiBaseUrl).toBe("https://api-trial.cognigy.ai");
    expect(config.apiKey).toBe("FAKE-KEY-123");
    expect(config.endpointBaseUrl).toBe("https://endpoint-trial.cognigy.ai");
    expect(config.webchatBaseUrl).toBe("https://webchat-trial.cognigy.ai");
    expect(config.staticFilesBaseUrl).toBe("https://static-trial.cognigy.ai");
  });

  it("still honours the log level and rate-limit variables", () => {
    process.env.LOG_LEVEL = "debug";
    process.env.RATE_LIMIT_MAX_REQUESTS = "7";
    process.env.RATE_LIMIT_WINDOW_MS = "1234";
    const config = loadConfigForEnvironment(trial);
    expect(config.logLevel).toBe("debug");
    expect(config.rateLimit).toEqual({ maxRequests: 7, windowMs: 1234 });
  });
});

describe("normalizeApiBaseUrl", () => {
  it("is exported: maps a bare UI URL to its API host and drops trailing slashes", () => {
    expect(normalizeApiBaseUrl("https://trial.cognigy.ai/")).toBe(
      "https://api-trial.cognigy.ai",
    );
    expect(normalizeApiBaseUrl("https://api-eu.cognigy.ai//")).toBe(
      "https://api-eu.cognigy.ai",
    );
    expect(normalizeApiBaseUrl("https://gateway.example")).toBe(
      "https://gateway.example",
    );
  });
});
