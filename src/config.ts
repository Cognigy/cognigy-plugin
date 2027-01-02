/**
 * Configuration for NiCE Cognigy Plugin
 */
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import {
  API_KEY_REF_FIELD,
  API_KEY_STORAGE_FIELD,
  resolveKeyRef,
  STORAGE_IN_FILE,
} from "./credentials.js";
import type { EnvironmentEntry } from "./environmentsFile.js";
import { secretStoreFor } from "./secretStore.js";
import {
  readUserConfigFile,
  USER_CONFIG_FILE,
  type UserConfigFile,
} from "./userConfigFile.js";

export interface Config {
  apiBaseUrl: string;
  endpointBaseUrl: string;
  webchatBaseUrl: string;
  staticFilesBaseUrl: string;
  /** service-insights-api, for goal results. */
  insightsBaseUrl: string;
  apiKey: string;
  serverName: string;
  serverVersion: string;
  logLevel: "debug" | "info" | "warn" | "error";
  /**
   * Whether to declare plugin-performed actions as the `agent-plugin` actor in
   * Cognigy's audit events (see utils/actorContext.ts). On by default.
   */
  auditAttribution: boolean;
  rateLimit: {
    maxRequests: number;
    windowMs: number;
  };
}

const __dirname = dirname(fileURLToPath(import.meta.url));

function getPackageVersion(): string {
  try {
    const packageJsonPath = join(__dirname, "..", "package.json");
    const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
      version?: string;
    };
    return packageJson.version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const PACKAGE_VERSION = getPackageVersion();

/**
 * Normalise the API base URL so it always points to the API host.
 * Users may supply the bare UI URL (e.g. https://dev.cognigy.ai) instead of the
 * API URL (https://api-dev.cognigy.ai).  We detect this and prepend "api-".
 */
export function normalizeApiBaseUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (
      !url.hostname.startsWith("api-") &&
      url.hostname.endsWith(".cognigy.ai")
    ) {
      url.hostname = `api-${url.hostname}`;
      return url.toString().replace(/\/+$/, "");
    }
  } catch {
    // fall through
  }
  return raw.replace(/\/+$/, "");
}

/**
 * The "api" word of a Cognigy API hostname, wherever a deployment puts it:
 * a leading segment ("api-dev.cognigy.ai"), a segment after a tenant prefix
 * ("cognigy-api-na1.nicecxone.com"), or a whole DNS label ("api.test", the
 * shape a local cluster uses because its hostnames have no environment
 * suffix to hang a hyphen on). The lookbehind/lookahead keep "myapi-dev" and
 * "rapid.example" untouched — "api" must be bounded on both sides.
 */
const API_HOST_SEGMENT = /(^|-)api(?=[-.])/;

/**
 * Derive a sibling base URL from the API base URL by swapping the "api"
 * segment of the hostname for another one (e.g. "endpoint", "static"):
 * api-dev.cognigy.ai -> endpoint-dev.cognigy.ai,
 * cognigy-api-na1.nicecxone.com -> cognigy-endpoint-na1.nicecxone.com,
 * api.test -> endpoint.test. A hostname with no such segment is returned as
 * is — callers must then rely on the explicit COGNIGY_*_BASE_URL overrides.
 */
function deriveHostBaseUrl(apiBaseUrl: string, replacement: string): string {
  try {
    const url = new URL(apiBaseUrl);
    url.hostname = url.hostname.replace(API_HOST_SEGMENT, `$1${replacement}`);
    // `host`, not `hostname`: a local cluster often listens on a non-default
    // port, and the sibling services sit behind the same ingress port.
    return `${url.protocol}//${url.host}`;
  } catch {
    // Not a parseable URL: fall back to a host-scoped replace on the
    // scheme://host portion only, leaving any path/query untouched.
    const schemeMatch = apiBaseUrl.match(/^([a-z]+:\/\/)([^/?#]*)(.*)$/i);
    if (!schemeMatch) return apiBaseUrl;
    const [, scheme, host, rest] = schemeMatch;
    return `${scheme}${host.replace(API_HOST_SEGMENT, `$1${replacement}`)}${rest}`;
  }
}

/** True when derivation found no "api" segment to swap. */
function hostDerivationFailed(apiBaseUrl: string): boolean {
  try {
    return !API_HOST_SEGMENT.test(new URL(apiBaseUrl).hostname);
  } catch {
    return true;
  }
}

/**
 * Derive the endpoint base URL from the API base URL.
 * Pattern: https://api-{env}.cognigy.ai -> https://endpoint-{env}.cognigy.ai
 */
function deriveEndpointBaseUrl(apiBaseUrl: string): string {
  return deriveHostBaseUrl(apiBaseUrl, "endpoint");
}

/**
 * Derive the static-files base URL from the API base URL.
 * Pattern: https://api-{env}.cognigy.ai -> https://static-{env}.cognigy.ai
 */
function deriveStaticFilesBaseUrl(apiBaseUrl: string): string {
  return deriveHostBaseUrl(apiBaseUrl, "static");
}

/**
 * Derive the Insights API base URL from the API base URL.
 * Pattern: https://api-{env}.cognigy.ai -> https://insights-api-{env}.cognigy.ai
 */
function deriveInsightsBaseUrl(apiBaseUrl: string): string {
  return deriveHostBaseUrl(apiBaseUrl, "insights-api");
}

/**
 * Derive the webchat demo base URL from the API base URL.
 * Pattern: https://api-{env}.cognigy.ai -> https://webchat-{env}.cognigy.ai
 */
function deriveWebchatBaseUrl(apiBaseUrl: string): string {
  return deriveHostBaseUrl(apiBaseUrl, "webchat");
}

/**
 * True for a value that is nothing but an unexpanded `${...}` placeholder.
 *
 * `userConfig` is a Claude Code extension to the plugin manifest: Claude Code
 * prompts for the values and substitutes them into `mcpServers.*.env`. Hosts
 * that only implement the portable subset (VS Code / Copilot, Kiro, …) copy
 * the manifest text through verbatim, so the engine receives the literal
 * "${user_config.cognigy_api_key}". Those strings are non-empty, which means
 * that without this check they (a) reach axios as a real base URL and fail with
 * ERR_INVALID_URL, and (b) shadow the on-disk fallback written by the setup CLI.
 *
 * Deliberately anchored to the whole (trimmed) value: a real API key or URL is
 * never entirely wrapped in `${…}`, so this cannot discard a genuine credential.
 */
function isUnexpandedPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith("${") && trimmed.endsWith("}");
}

/** An env value, or undefined when absent or an unexpanded placeholder. */
function usableEnv(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return isUnexpandedPlaceholder(value) ? undefined : value;
}

/**
 * Extra sentence for the "not set" errors when the host handed us a
 * placeholder. Without it the message reads as "not set" to someone looking
 * straight at a manifest that plainly does set it.
 */
function placeholderHint(raw: string | undefined): string {
  if (!raw || !isUnexpandedPlaceholder(raw)) return "";
  return (
    ` This host did not substitute the plugin manifest placeholder ${raw.trim()} ` +
    `(it does not support userConfig), so the value never arrived.`
  );
}

const VALID_LOG_LEVELS = new Set<string>(["debug", "info", "warn", "error"]);

/** True for the usual affirmative env spellings. */
function isEnvFlagSet(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

function parseIntWithDefault(
  envVar: string | undefined,
  defaultValue: number,
): number {
  if (!envVar) return defaultValue;
  const parsed = parseInt(envVar, 10);
  if (Number.isNaN(parsed)) {
    console.error(
      `[config] Invalid integer "${envVar}", using default ${defaultValue}`,
    );
    return defaultValue;
  }
  return parsed;
}

const SETUP_COMMAND = "npx -y -p @cognigy/plugin-engine@latest cognigy-setup";

/** The key behind a reference, or an error that also says how to fix it. */
function apiKeyFromStore(ref: string): string {
  try {
    return resolveKeyRef(ref);
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${problem} Run "${SETUP_COMMAND}" to save the API key again, ` +
        `or set COGNIGY_API_KEY in the environment.`,
      { cause: error },
    );
  }
}

/**
 * The key the setup file leads to: through its reference into the credential
 * store, or, in a file written before the store existed (or with the user's
 * consent where no store works), the key itself.
 */
function apiKeyFromFile(fileConfig: UserConfigFile): string | undefined {
  const ref = fileConfig[API_KEY_REF_FIELD];
  const plain = fileConfig.COGNIGY_API_KEY;
  if (ref) {
    try {
      return apiKeyFromStore(ref);
    } catch (error) {
      if (!plain) throw error;
    }
  }
  // Not where the key is in the file on purpose: the user agreed to that, or
  // the installer found no working store, so `update` could not move it.
  if (
    plain &&
    fileConfig[API_KEY_STORAGE_FIELD] !== STORAGE_IN_FILE &&
    secretStoreFor()
  ) {
    console.error(
      `[config] The API key in ${USER_CONFIG_FILE} is not encrypted. ` +
        `To move it to your operating system's credential store, run: ${SETUP_COMMAND} update`,
    );
  }
  return plain;
}

/**
 * Load configuration from environment variables
 */
export function loadConfig(): Config {
  // Environment variables win (terminal install stores them via userConfig /
  // keychain). Only when one is missing — or arrived as an unexpanded
  // `${user_config.*}` placeholder, which is the same thing — do we consult the
  // on-disk fallback written by the `cognigy-setup` CLI. That is the path hosts
  // take when their installer never prompted for credentials.
  const envApiBaseUrl = usableEnv(process.env.COGNIGY_API_BASE_URL);
  const envApiKey = usableEnv(process.env.COGNIGY_API_KEY);
  // A reference in place of the key: Claude Desktop's connector carries one,
  // so its key is in the credential store and not in the Desktop config.
  const envApiKeyRef = envApiKey
    ? undefined
    : usableEnv(process.env[API_KEY_REF_FIELD]);

  const fileConfig =
    envApiBaseUrl && (envApiKey || envApiKeyRef) ? {} : readUserConfigFile();

  const apiBaseUrl = envApiBaseUrl || fileConfig.COGNIGY_API_BASE_URL;

  if (!apiBaseUrl) {
    throw new Error(
      `COGNIGY_API_BASE_URL is not set.` +
        placeholderHint(process.env.COGNIGY_API_BASE_URL) +
        ` Provide it via the plugin install prompt, ` +
        `or run "npx -y -p @cognigy/plugin-engine cognigy-setup" to write ${USER_CONFIG_FILE}.`,
    );
  }

  // After the URL check, so a half-configured host fails before any lookup.
  const apiKey =
    envApiKey ||
    (envApiKeyRef ? apiKeyFromStore(envApiKeyRef) : apiKeyFromFile(fileConfig));

  if (!apiKey) {
    throw new Error(
      `COGNIGY_API_KEY is not set.` +
        placeholderHint(process.env.COGNIGY_API_KEY) +
        ` Provide it via the plugin install prompt, ` +
        `or run "npx -y -p @cognigy/plugin-engine cognigy-setup" to write ${USER_CONFIG_FILE}.`,
    );
  }

  // The sibling hosts (endpoint, webchat, static) are normally derived from the
  // API host. Explicit overrides win, from the environment or — for hosts whose
  // credentials already come from the setup file, i.e. GUI clients — from that
  // same file, so a self-hosted layout can be described in one place.
  return buildConfig(apiBaseUrl, apiKey, {
    endpointBaseUrl:
      usableEnv(process.env.COGNIGY_ENDPOINT_BASE_URL) ||
      fileConfig.COGNIGY_ENDPOINT_BASE_URL,
    webchatBaseUrl:
      usableEnv(process.env.COGNIGY_WEBCHAT_BASE_URL) ||
      fileConfig.COGNIGY_WEBCHAT_BASE_URL,
    staticFilesBaseUrl:
      usableEnv(process.env.COGNIGY_STATIC_FILES_BASE_URL) ||
      fileConfig.COGNIGY_STATIC_FILES_BASE_URL,
    insightsBaseUrl:
      usableEnv(process.env.COGNIGY_INSIGHTS_BASE_URL) ||
      fileConfig.COGNIGY_INSIGHTS_BASE_URL,
  });
}

/**
 * Load configuration for one environment from the environments file.
 *
 * Unlike `loadConfig`, nothing about the connection comes from the process
 * environment: the credentials are the entry's own and the sibling hosts are
 * derived from its API URL. The `COGNIGY_*_BASE_URL` variables describe
 * whichever environment the keychain was set up for, so letting them leak in
 * would point `talk_to_agent` at the wrong tenant's endpoint host. Proxy, log
 * level and rate-limit settings are not per-environment and still apply.
 */
export function loadConfigForEnvironment(entry: EnvironmentEntry): Config {
  return buildConfig(
    entry.apiBaseUrl,
    entry.apiKey,
    {},
    "Environments from environments.json cannot set other hosts yet.",
  );
}

interface HostOverrides {
  endpointBaseUrl?: string;
  webchatBaseUrl?: string;
  staticFilesBaseUrl?: string;
  insightsBaseUrl?: string;
}

/** Everything `loadConfig` and `loadConfigForEnvironment` have in common. */
function buildConfig(
  apiBaseUrl: string,
  apiKey: string,
  hostOverrides: HostOverrides,
  /** The last sentence of the "could not derive" warning: how to fix it. */
  overrideAdvice = "Set COGNIGY_ENDPOINT_BASE_URL (and COGNIGY_WEBCHAT_BASE_URL, " +
    "COGNIGY_STATIC_FILES_BASE_URL, COGNIGY_INSIGHTS_BASE_URL) if your " +
    "deployment uses other hosts.",
): Config {
  const normalizedApiBaseUrl = normalizeApiBaseUrl(apiBaseUrl);

  const endpointBaseUrl =
    hostOverrides.endpointBaseUrl ||
    deriveEndpointBaseUrl(normalizedApiBaseUrl);

  const webchatBaseUrl =
    hostOverrides.webchatBaseUrl || deriveWebchatBaseUrl(normalizedApiBaseUrl);

  const staticFilesBaseUrl =
    hostOverrides.staticFilesBaseUrl ||
    deriveStaticFilesBaseUrl(normalizedApiBaseUrl);

  // Unlike the hosts above, no fallback to the API host: goal results then
  // report that Insights is unavailable instead of calling service-api.
  const insightsBaseUrl =
    hostOverrides.insightsBaseUrl ||
    (hostDerivationFailed(normalizedApiBaseUrl)
      ? ""
      : deriveInsightsBaseUrl(normalizedApiBaseUrl));

  // Without a recognisable "api" segment every derived URL silently equals
  // the API URL, and the first symptom is talk_to_agent posting endpoint
  // traffic at service-api. Say so at boot, once, where the MCP log shows it.
  if (
    hostDerivationFailed(normalizedApiBaseUrl) &&
    endpointBaseUrl === normalizedApiBaseUrl
  ) {
    console.error(
      `[config] Could not derive the endpoint host from ${normalizedApiBaseUrl} ` +
        `(no "api" segment in the hostname); endpoint requests will go to the ` +
        `API host. ${overrideAdvice}`,
    );
  }

  return {
    apiBaseUrl: normalizedApiBaseUrl,
    endpointBaseUrl,
    webchatBaseUrl,
    staticFilesBaseUrl,
    insightsBaseUrl,
    apiKey,
    serverName: process.env.MCP_SERVER_NAME || "cognigy-api-mcp",
    serverVersion: process.env.MCP_SERVER_VERSION || PACKAGE_VERSION,
    logLevel: (() => {
      const raw = process.env.LOG_LEVEL || "info";
      if (!VALID_LOG_LEVELS.has(raw)) {
        console.error(
          `[config] Invalid LOG_LEVEL "${raw}", falling back to "info"`,
        );
        return "info" as Config["logLevel"];
      }
      return raw as Config["logLevel"];
    })(),
    // Opt-out only: attributing the plugin in a customer's audit log is the
    // desirable default, but it changes what gets recorded, so leave an escape
    // hatch.
    auditAttribution: !isEnvFlagSet(
      process.env.COGNIGY_DISABLE_AUDIT_ATTRIBUTION,
    ),
    rateLimit: {
      maxRequests: parseIntWithDefault(
        process.env.RATE_LIMIT_MAX_REQUESTS,
        100,
      ),
      windowMs: parseIntWithDefault(process.env.RATE_LIMIT_WINDOW_MS, 60000),
    },
  };
}
