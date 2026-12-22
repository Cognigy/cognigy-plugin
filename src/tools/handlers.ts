import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { spawn } from "child_process";
import { pipeline } from "stream/promises";
import { basename, dirname, isAbsolute, join } from "path";
import { randomUUID } from "crypto";
import { pathToFileURL } from "url";
import axios from "axios";
import { applyProxyToRedirect, getProxyAxiosOptions } from "../utils/proxy.js";
import { CognigyApiClient } from "../api/client.js";
import {
  endpointUrlFor,
  hasEndpointToken,
  toProductionEndpointUrl,
  toTestModeEndpointUrl,
} from "../utils/endpointUrl.js";
import { logger } from "../utils/logger.js";
import {
  filterResponse,
  filterList,
  filterFlowNodeDetail,
  withHints,
  type ResponseHints,
} from "./filters.js";
import { buildWebchatSettings, deepMerge } from "./webchatSettings.js";
import { isPlainObject, normalizeToolParameters } from "./toolParameters.js";
import {
  getNodeEntry,
  invalidConfigValues,
  supportedNodeTypes,
} from "./nodeRegistry.js";
import { codeNodeHints, codeNodeWarnings } from "./codeNodeHints.js";
import {
  evaluateChecks,
  summarize,
  nodeId as voiceNodeId,
  type VoiceCheck,
  type VoiceFix,
} from "./voiceChecklist.js";
import { z } from "zod";
import * as schemas from "../schemas/tools.js";
import {
  annotateAgentKindMismatch,
  ATTACH_FIELDS,
  builtinToolParameters,
  type Availability,
  type Capabilities,
  COMPONENT_PATHS,
  findOrCreateAgentEndpoint,
  projectEndpoints,
  isAgentsV2Absent,
  listAgentsV2,
  probeCapabilities,
  projectPersona,
  readAgentV2,
  resolveLocaleReferenceId,
} from "./agentsV2.js";
import { manageSimulations } from "./simulator.js";
import { manageGoals } from "./goals.js";
import { expandHome } from "../utils/localInputFile.js";
import {
  evaluateAgentChecks,
  type AgentAuditContext,
  type AgentVoiceCheck,
} from "./agentVoiceChecklist.js";
import {
  S2S_PROVIDERS,
  VOICE_SETTINGS_SLUG,
  isVoiceToVoiceModel,
  pickVoiceModel,
  preferredNiceSpeech,
  projectLanguage,
  s2sOfferLine,
  findVoiceSettings,
  listSpeechProviders,
  listVoices,
  resolveVoiceSettings,
  settingsMap,
  speechCredentialFor,
  voiceParameters,
  speechBlocks,
  summarizeSpeechProvider,
} from "./agentVoice.js";
import {
  chartToAscii,
  chartToMermaid,
  chartToHtml,
  chartLegend,
  omitDisabled,
} from "../render/flowRender.js";

// The self-contained mermaid UMD build, inlined into rich flow-viz HTML so it
// renders offline. Copied to dist/assets at build time (scripts/copy-assets.mjs);
// falls back to node_modules in dev. Read once, then cached (null = not found →
// the HTML uses a CDN loader instead).
let mermaidJsCache: string | null | undefined;
function loadMermaidJs(): string | undefined {
  if (mermaidJsCache !== undefined) return mermaidJsCache ?? undefined;
  const candidates = [
    new URL("../assets/mermaid.min.js", import.meta.url), // published: dist/assets
    new URL("../../node_modules/mermaid/dist/mermaid.min.js", import.meta.url), // dev
  ];
  for (const url of candidates) {
    try {
      if (existsSync(url)) {
        mermaidJsCache = readFileSync(url, "utf8");
        return mermaidJsCache;
      }
    } catch {
      // try next candidate
    }
  }
  mermaidJsCache = null;
  return undefined;
}

// Attach a minimal, one-time render suggestion to a flow-mutation result so the
// model briefly offers to visualize the change — without rendering unprompted
// or nagging. Merged into _hints so it never clobbers an existing warning.
function withRenderSuggestion<T extends object>(
  result: T,
  flowId: string,
  focusNodeId?: string,
): T {
  const call = `manage_flow_nodes { operation: "render", flowId: "${flowId}"${
    focusNodeId ? `, focus: "${focusNodeId}"` : ""
  } }`;
  const existing = (result as any)._hints ?? {};
  (result as any)._hints = {
    ...existing,
    renderSuggestion: `Flow changed. Offer once, in one short line (do not render unprompted, do not repeat the offer): ask if the user wants to see the updated flow — if yes, call ${call}.`,
  };
  return result;
}
import {
  buildPackageExportablePreview,
  buildPackageExportPlan,
  buildPackageImportPreview,
  normalizeTask,
} from "./packageManagement.js";
import {
  AUTO_BACKUP_NAME_PREFIX,
  buildAutoBackupFields,
  buildRestorePreflight,
  evaluateSnapshotLimit,
  isAutoBackup,
  nextBackupVersion,
  RESTORE_WARNINGS,
  SNAPSHOT_EXCLUSIONS,
  SNAPSHOT_IN_USE_FAIL_REASON,
  SNAPSHOT_LIMIT_FAIL_REASON,
  summarizeSnapshot,
  type SnapshotSummary,
} from "./snapshotManagement.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_AGENT_IMAGE = "default-avatar:1";

// Prefix applied to agents/flows/projects instead of deleting them.
const DELETE_PREFIX = "DELETE_";

// A session's log tail reads only the cluster's cutoff (2 h on trial) unless
// lastTimeWindow widens it. Every cluster accepts 12 hours, but the parameter
// needs the v2 log model, which this header asks for.
const LOG_TAIL_WINDOW_HOURS = 12;
const LOG_V2_MODEL = { "x-cognigy-log-model-version": "v2" };
// Date.parse also accepts "Nov 19 2026" or "1", which the Logs API cannot.
const ISO_8601_DATE =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

// Cognigy resource names are capped at 200 chars (see schemas/tools.ts).
const MAX_RESOURCE_NAME_LENGTH = 200;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function retryGetEntryNode(
  apiClient: CognigyApiClient,
  flowId: string,
  maxRetries = 3,
  delayMs = 500,
): Promise<any> {
  for (let i = 0; i < maxRetries; i++) {
    const nodes: any = await apiClient.get(
      `/v2.0/flows/${flowId}/chart/nodes`,
      {
        params: { limit: 10 },
      },
    );
    const items = nodes.items ?? nodes;
    const entry =
      (Array.isArray(items) ? items : []).find((n: any) => n.isEntryPoint) ??
      (Array.isArray(items) ? items[0] : undefined);
    if (entry) return entry;
    if (i < maxRetries - 1)
      await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
  }
  throw new Error("Could not find entry node in flow");
}

/**
 * Transform user-friendly config into the exact format the Cognigy API descriptor
 * validator expects. Config keys must match descriptor field keys exactly — extra
 * or unknown keys cause "Node config validation failed".
 *
 * Descriptor field schemas (from shared/charts/descriptors/):
 *   say:          { say: { text: string[], type: "text", data: "", linear: false, loop: false, _cognigy: {} } }
 *   question:     { say: { text: string[], ... }, type: "text"|"yesNo"|"email"|... }
 *   if:           { condition: { type: "rule", rule: { left, operand, right } } }
 *   switch:       { switch: { type: "intent"|"state"|"cognigyScript", operator: string } }
 *   addToContext:  { key: string, value: string, mode?: "simple"|"array" }
 *   sleep:        { milliseconds: number }
 *   code:         { code: string }
 *   httpRequest:  { url, type, headers, ... }   — keys match descriptor directly
 *   goTo:         { flowNode: { flow, node }, ... }
 */
const SAY_DEFAULTS = {
  data: "",
  linear: false,
  loop: false,
  type: "text",
  _cognigy: {},
};

function buildSayObject(text: any): Record<string, any> {
  const textArr = Array.isArray(text)
    ? text
    : text != null
      ? [String(text)]
      : [];
  return { ...SAY_DEFAULTS, text: textArr };
}

/** `{ type: "adaptiveCard", adaptiveCard: <card> }` — the shape the Designer reads. */
function wrapAdaptiveCard(input: any, fallbackText: string) {
  let card = input;
  if (typeof card === "string") {
    try {
      card = JSON.parse(card);
    } catch {
      throw new Error("adaptiveCard must be an Adaptive Card JSON object");
    }
  }
  // Already wrapped (e.g. copied back from a `get` result) — don't wrap twice.
  if (isPlainObject(card) && card.type === "adaptiveCard") {
    card = card.adaptiveCard;
  }
  if (!isPlainObject(card)) {
    throw new Error("adaptiveCard must be an Adaptive Card JSON object");
  }
  return {
    type: "adaptiveCard",
    adaptiveCard: card,
    ...(fallbackText ? { fallbackText } : {}),
  };
}

function buildRichSayObject(
  text: any,
  outputType: string,
  richData: any,
): Record<string, any> {
  const typeKeyMap: Record<string, string> = {
    quickReplies: "_quickReplies",
    buttons: "_buttons",
    gallery: "_gallery",
    list: "_list",
    image: "_image",
    video: "_video",
    audio: "_audio",
    adaptiveCard: "_adaptiveCard",
  };
  const dataKey = typeKeyMap[outputType];
  if (!dataKey) return buildSayObject(text);

  const textArr = Array.isArray(text)
    ? text
    : text != null
      ? [String(text)]
      : [];
  const textStr = textArr.length > 0 ? textArr[0] : "";

  let richPayload: any;
  if (outputType === "quickReplies") {
    const qrs = (Array.isArray(richData) ? richData : []).map(
      (qr: any, i: number) => ({
        id: qr.id ?? i + 1,
        title: qr.title ?? "",
        payload: qr.payload ?? "",
        contentType: qr.contentType ?? "postback",
        imageUrl: qr.imageUrl ?? "",
        imageAltText: qr.imageAltText ?? "",
        condition: qr.condition ?? "",
        // Trigger Intent replies (contentType "trigger_intent") carry the
        // intent in intentName, not payload — dropping it makes the reply inert.
        ...(qr.intentName !== undefined ? { intentName: qr.intentName } : {}),
      }),
    );
    richPayload = { type: "quick_replies", text: textStr, quickReplies: qrs };
  } else if (outputType === "buttons") {
    const btns = (Array.isArray(richData) ? richData : []).map(
      (btn: any, i: number) => ({
        id: btn.id ?? i + 1,
        type: btn.type ?? "postback",
        title: btn.title ?? "",
        payload: btn.payload ?? "",
        url: btn.url ?? "",
        ...(btn.condition ? { condition: btn.condition } : {}),
      }),
    );
    richPayload = { type: "buttons", text: textStr, buttons: btns };
  } else {
    // Adaptive Card: the Designer's card editor and the channel renderers read
    // `_adaptiveCard.adaptiveCard`, not the card object at `_adaptiveCard`
    // itself. Without the wrapper the Designer opens the card with an empty
    // body (runtime/REST output still looks right, which hides the problem).
    richPayload =
      outputType === "adaptiveCard"
        ? wrapAdaptiveCard(richData, textStr)
        : typeof richData === "object"
          ? { ...richData, text: textStr }
          : { text: textStr };
  }

  const channelData = { [dataKey]: richPayload };
  return {
    ...SAY_DEFAULTS,
    type: outputType,
    text: textArr,
    _cognigy: { _default: channelData },
    _data: { _cognigy: { _default: channelData } },
  };
}

function transformConfigForApi(
  nodeType: string,
  config: Record<string, any>,
): Record<string, any> {
  if (!config || Object.keys(config).length === 0) return config;

  switch (nodeType) {
    case "say": {
      if (config.say && typeof config.say === "object") return config;
      const {
        text,
        quickReplies,
        buttons,
        gallery,
        list,
        image,
        video,
        audio,
        adaptiveCard,
        ...rest
      } = config;
      const richTypeMap: [string, any][] = [
        ["quickReplies", quickReplies],
        ["buttons", buttons],
        ["gallery", gallery],
        ["list", list],
        ["image", image],
        ["video", video],
        ["audio", audio],
        ["adaptiveCard", adaptiveCard],
      ];
      const activeRich = richTypeMap.find(([, val]) => val !== undefined);
      if (activeRich) {
        return {
          say: buildRichSayObject(text, activeRich[0], activeRich[1]),
          ...rest,
        };
      }
      return { say: buildSayObject(text), ...rest };
    }

    case "question": {
      if (config.say && typeof config.say === "object") return config;
      const { text, quickReplies, buttons, ...rest } = config;
      const out: Record<string, any> = { ...rest };
      if (text !== undefined) {
        if (quickReplies) {
          out.say = buildRichSayObject(text, "quickReplies", quickReplies);
        } else if (buttons) {
          out.say = buildRichSayObject(text, "buttons", buttons);
        } else {
          out.say = buildSayObject(text);
        }
      }
      return out;
    }

    case "if": {
      const cond = config.condition;
      if (typeof cond === "string") {
        return {
          condition: {
            condition: cond,
            type: "condition",
            rule: { left: "1", operand: "eq", right: "1" },
          },
        };
      }
      if (typeof cond === "object" && cond !== null) {
        if (!cond.type) cond.type = "condition";
        if (!cond.rule) {
          cond.rule = { left: "1", operand: "eq", right: "1" };
        }
        return { condition: cond };
      }
      return config;
    }

    case "switch": {
      if (config.switch && typeof config.switch === "object") return config;
      const lookupType = config.type ?? "intent";
      const operatorMap: Record<string, string> = {
        intent: "ci.intent",
        state: "ci.state",
        type: "ci.type",
        cognigyScript: config.condition ?? "",
      };
      return {
        switch: {
          type: lookupType,
          operator: operatorMap[lookupType] ?? lookupType,
        },
      };
    }

    case "sleep": {
      if (config.milliseconds !== undefined) return config;
      if (config.delay !== undefined) return { milliseconds: config.delay };
      return config;
    }

    case "addToContext": {
      if (config.key !== undefined) return config;
      if (
        Array.isArray(config.contextEntries) &&
        config.contextEntries.length > 0
      ) {
        return {
          key: config.contextEntries[0].key,
          value: config.contextEntries[0].value,
          mode: "simple",
        };
      }
      return config;
    }

    case "goTo": {
      // `mode` is this tool's alias for executionMode. Rename it on every
      // path: an update that only changes the mode sends neither flowNode nor
      // flowId/nodeId, and the runtime ignores a stored `mode` key.
      const { mode: goToMode, ...withoutMode } = config;
      const renamed =
        goToMode !== undefined
          ? { ...withoutMode, executionMode: goToMode }
          : config;
      if (renamed.flowNode) return renamed;
      const { flowId: targetFlowId, nodeId: targetNodeId, ...rest } = renamed;
      if (targetFlowId || targetNodeId) {
        return {
          flowNode: { flow: targetFlowId ?? "", node: targetNodeId ?? "" },
          ...rest,
        };
      }
      return renamed;
    }

    case "httpRequest": {
      const out: Record<string, any> = { ...config };
      if (
        out.headers &&
        typeof out.headers === "object" &&
        !Array.isArray(out.headers)
      ) {
        out.headers = JSON.stringify(out.headers);
      }
      if (out.contextStore !== undefined) {
        out.storeLocation = "context";
        out.contextKey = out.contextStore;
        delete out.contextStore;
      }
      if (out.inputStore !== undefined) {
        if (!out.storeLocation) out.storeLocation = "input";
        out.inputKey = out.inputStore;
        delete out.inputStore;
      }
      return out;
    }

    case "case": {
      if (config.case && typeof config.case === "object") return config;
      const val = config.value;
      if (val !== undefined) {
        return { case: { value: val } };
      }
      return config;
    }

    default:
      return config;
  }
}

/**
 * Combine several hint sets into one. `withHints` overwrites `_hints` rather
 * than accumulating, so a response that has to report two independent
 * problems (say: the knowledge tool failed to provision AND the LLM the node
 * was assigned has no connection) must merge them before that single call, or
 * one of the two warnings is silently dropped.
 */
function mergeHints(
  ...sets: (ResponseHints | null | undefined)[]
): ResponseHints {
  const merged: ResponseHints = {};
  for (const set of sets) {
    if (!set) continue;
    for (const key of [
      "hint",
      "warning",
      "likely_cause",
      "action",
    ] as (keyof ResponseHints)[]) {
      const value = set[key];
      if (!value) continue;
      merged[key] = merged[key] ? `${merged[key]} ${value}` : value;
    }
  }
  return merged;
}

const TOOL_TYPE_MAP: Record<string, { type: string; extension: string }> = {
  tool: { type: "aiAgentJobTool", extension: "@cognigy/basic-nodes" },
  knowledge: { type: "knowledgeTool", extension: "@cognigy/basic-nodes" },
  send_email: { type: "sendEmailTool", extension: "@cognigy/basic-nodes" },
  mcp: { type: "aiAgentJobMCPTool", extension: "@cognigy/basic-nodes" },
  http: { type: "aiAgentJobTool", extension: "@cognigy/basic-nodes" },
  a2a: { type: "aiAgentJobA2AAgent", extension: "@cognigy/basic-nodes" },
};

// Tool child descriptors when the parent is an LLM Prompt (llmPromptV2) node
// instead of an AI Agent Job node. LLM Prompt only supports plain tools and
// MCP tools (docs: node-reference/service/llm-prompt) — knowledge/send_email
// descriptors do not exist under it. The resolve nodes (aiAgentToolAnswer,
// aiAgentJobCallMCPTool) are shared descriptors and work in both branches
// (verified against the live chart API).
const LLM_PROMPT_TOOL_TYPE_MAP: Record<
  string,
  { type: string; extension: string }
> = {
  tool: { type: "llmPromptTool", extension: "@cognigy/basic-nodes" },
  mcp: { type: "llmPromptMCPTool", extension: "@cognigy/basic-nodes" },
  http: { type: "llmPromptTool", extension: "@cognigy/basic-nodes" },
};

type ToolKind = "tool" | "knowledge" | "send_email" | "mcp" | "a2a";

/**
 * The tool kind (create_tool's `toolType` vocabulary) that a tool node's chart
 * type belongs to. `http` tools are plain `aiAgentJobTool` / `llmPromptTool`
 * nodes as well, so they report as "tool" — their HTTP fields live on child
 * nodes, not on the tool node.
 */
const TOOL_NODE_TYPE_KIND: Record<string, ToolKind> = {
  aiAgentJobTool: "tool",
  llmPromptTool: "tool",
  aiAgentJobMCPTool: "mcp",
  llmPromptMCPTool: "mcp",
  knowledgeTool: "knowledge",
  sendEmailTool: "send_email",
  aiAgentJobA2AAgent: "a2a",
};

/** Tool-node config keys update_tool can PATCH, per tool kind. */
const TOOL_CONFIG_KEYS_BY_KIND: Record<ToolKind, string[]> = {
  tool: ["toolId", "description", "parameters"],
  knowledge: ["knowledgeStoreId", "toolId", "description", "topK"],
  send_email: ["toolId", "description", "recipient"],
  mcp: ["mcpName", "mcpServerUrl", "timeout"],
  // The remaining A2A fields are applied by applyA2AToolConfig.
  a2a: ["toolId", "timeout"],
};

/** Every tool-node config key, in the order they are mapped. */
const TOOL_NODE_CONFIG_KEYS = [
  "toolId",
  "description",
  "parameters",
  "knowledgeStoreId",
  "topK",
  "recipient",
  "mcpName",
  "mcpServerUrl",
  "timeout",
];

/**
 * Config keys that exist only on an AI-Agent-family tool node. They are the
 * reason update_tool has to know a node's real family before PATCHing: under
 * an LLM Prompt node there is no descriptor that owns them, and the platform
 * stores unknown keys and then ignores them, so a blind PATCH looks like a
 * successful update that changed nothing.
 */
const AI_AGENT_ONLY_CONFIG_KEYS = ["knowledgeStoreId", "topK", "recipient"];

/**
 * Config keys that exist only on an A2A Agent tool node (applied by
 * applyA2AToolConfig). `timeout` is left out: MCP tools share it. Any of these
 * in an update_tool request means the node's real type has to be read —
 * without it the update falls back to the plain-tool keys and silently drops
 * every A2A field.
 */
const A2A_ONLY_CONFIG_KEYS = [
  "agentBaseUrl",
  "agentCardPath",
  "executionMode",
  "taskTimeout",
  "maxAutonomousTurns",
  "toolFilter",
  "whitelist",
  "blacklist",
  "authType",
  "apiKeyConnection",
  "apiKeyHeader",
  "bearerConnection",
  "basicConnection",
  "oAuth2Connection",
  "authForDiscovery",
  "agentHeaders",
  "cacheCard",
];

/**
 * Map the caller's tool config onto the node config keys the given tool kind
 * owns. Keys belonging to another kind are reported in `ignored` instead of
 * being PATCHed, so the caller hears about them rather than getting a silent
 * no-op.
 */
function buildToolNodeConfig(
  kind: ToolKind,
  cfg: Record<string, any>,
): {
  nodeConfig: Record<string, any>;
  ignored: string[];
  parameterWarnings: string[];
} {
  const allowed = new Set(TOOL_CONFIG_KEYS_BY_KIND[kind]);
  const nodeConfig: Record<string, any> = {};
  const ignored: string[] = [];
  let parameterWarnings: string[] = [];
  for (const key of TOOL_NODE_CONFIG_KEYS) {
    const value = cfg[key];
    if (!value) continue;
    if (!allowed.has(key)) {
      ignored.push(key);
      continue;
    }
    if (key === "parameters") {
      const normalized = normalizeToolParameters(value);
      nodeConfig.useParameters = true;
      nodeConfig.parameters = normalized.parameters;
      parameterWarnings = normalized.warnings;
    } else if (key === "mcpName") {
      // The MCP descriptor calls it `name`.
      nodeConfig.name = value;
    } else {
      nodeConfig[key] = value;
    }
  }
  return { nodeConfig, ignored, parameterWarnings };
}

const RESOLVE_NODE_MAP: Record<string, { type: string; label: string } | null> =
  {
    tool: { type: "aiAgentToolAnswer", label: "Resolve Tool Action" },
    mcp: { type: "aiAgentJobCallMCPTool", label: "Call MCP Tool" },
    knowledge: null,
    send_email: null,
    http: null, // HTTP handles its own resolve node creation
    a2a: { type: "aiAgentJobCallA2AAgent", label: "Call A2A Agent" },
  };

/**
 * Translate user-friendly HTTP fields (method, body, headers-as-object) into
 * the Cognigy httpRequest node descriptor field names (type, payloadType/
 * payloadJSON/payloadText, headers-as-JSON-string).
 */
function buildHttpNodeConfig(http: {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Record<string, any> {
  const cfg: any = {};
  if (http.url) cfg.url = http.url;
  if (http.method) cfg.type = http.method;
  else if (http.url) cfg.type = "GET";
  if (http.headers) cfg.headers = JSON.stringify(http.headers);
  if (http.body) {
    try {
      cfg.payloadType = "json";
      cfg.payloadJSON = JSON.parse(http.body);
    } catch {
      cfg.payloadType = "text";
      cfg.payloadText = http.body;
    }
  }
  return cfg;
}

/**
 * Copy A2A Agent tool config fields (shared by create_tool and update_tool)
 * from the user-facing `cfg` object onto the raw node `nodeConfig`.
 */
function applyA2AToolConfig(nodeConfig: Record<string, any>, cfg: any): void {
  if (cfg.agentBaseUrl) nodeConfig.agentBaseUrl = cfg.agentBaseUrl;
  if (cfg.agentCardPath) nodeConfig.agentCardPath = cfg.agentCardPath;
  if (cfg.timeout !== undefined) nodeConfig.timeout = cfg.timeout;
  if (cfg.executionMode) nodeConfig.executionMode = cfg.executionMode;
  if (cfg.taskTimeout !== undefined) nodeConfig.taskTimeout = cfg.taskTimeout;
  if (cfg.maxAutonomousTurns !== undefined)
    nodeConfig.maxAutonomousTurns = cfg.maxAutonomousTurns;
  if (cfg.toolFilter) nodeConfig.toolFilter = cfg.toolFilter;
  if (cfg.whitelist) nodeConfig.whitelist = cfg.whitelist;
  if (cfg.blacklist) nodeConfig.blacklist = cfg.blacklist;
  if (cfg.authType) nodeConfig.authType = cfg.authType;
  if (cfg.apiKeyConnection) nodeConfig.apiKeyConnection = cfg.apiKeyConnection;
  if (cfg.apiKeyHeader) nodeConfig.apiKeyHeader = cfg.apiKeyHeader;
  if (cfg.bearerConnection) nodeConfig.bearerConnection = cfg.bearerConnection;
  if (cfg.basicConnection) nodeConfig.basicConnection = cfg.basicConnection;
  if (cfg.oAuth2Connection) nodeConfig.oAuth2Connection = cfg.oAuth2Connection;
  if (cfg.authForDiscovery !== undefined)
    nodeConfig.authForDiscovery = cfg.authForDiscovery;
  if (cfg.agentHeaders) nodeConfig.agentHeaders = cfg.agentHeaders;
  if (cfg.cacheCard !== undefined) nodeConfig.cacheCard = cfg.cacheCard;
}

/**
 * manage_a2a_server only manages a2aServer endpoints. Any other channel would
 * get A2A settings patched onto it, or A2A URLs fabricated from its token.
 */
function notA2AServerEndpoint(endpointId: string, channel: unknown): any {
  return withHints(
    {
      error: `Endpoint ${endpointId} is a "${String(channel)}" endpoint, not an A2A server (a2aServer) endpoint.`,
    },
    {
      action:
        "Pass the endpointId of an a2aServer endpoint (list_resources { resourceType: 'endpoint', projectId }), or omit endpointId and pass projectId + flowId to create one. Use manage_webchat / manage_voice_gateway for those channels.",
    },
  );
}

const AI_AGENT_TOOL_TYPES = new Set([
  "aiAgentJobDefault",
  "aiAgentJobTool",
  "aiAgentJobMCPTool",
  "aiAgentJobA2AAgent",
  "knowledgeTool",
  "handoverToAiAgentTool",
  "handoverToHumanAgentTool",
  "sendEmailTool",
  "executeWorkflowTool",
  "llmPromptDefault",
  "llmPromptTool",
  "llmPromptMCPTool",
]);

const MCP_MANAGED_TOOL_TYPES = new Set([
  "aiAgentJobTool",
  "aiAgentJobMCPTool",
  "aiAgentJobA2AAgent",
  "knowledgeTool",
  "sendEmailTool",
  "llmPromptTool",
  "llmPromptMCPTool",
]);

/** Node types that can parent tool nodes, in order of preference. */
const TOOL_PARENT_NODE_TYPES = ["aiAgentJob", "llmPromptV2"] as const;

/**
 * A chart node's parent id as a plain string, whatever shape the API used
 * for it: `parentId`, `parent_id`, a string-valued `parent`, or an
 * object-valued `parent` carrying `_id` / `id`. Undefined for a node without
 * a parent reference (e.g. top-level nodes, where `parentId` is null).
 * Always compare parents through this — a raw `node.parent` may be an
 * object, which never equals an id string.
 */
function nodeParentId(node: any): string | undefined {
  if (!node) return undefined;
  const raw =
    node.parentId ??
    node.parent_id ??
    (node.parent !== null && typeof node.parent === "object"
      ? (node.parent._id ?? node.parent.id)
      : node.parent);
  return raw === undefined || raw === null || raw === ""
    ? undefined
    : String(raw);
}

/**
 * The stored `config` of each node, in order. The `/chart/nodes` index's
 * `config` holds the node type's DEFAULTS (every aiAgentJobTool reads toolId
 * "unlock_account"), so only the per-node read is real; a failed read yields
 * {} rather than a default. Batches of 5 keep a node-heavy flow clear of 429s.
 */
async function readNodeConfigs(
  apiClient: CognigyApiClient,
  flowId: string,
  nodes: any[],
): Promise<Record<string, any>[]> {
  const configs: Record<string, any>[] = [];
  for (let i = 0; i < nodes.length; i += 5) {
    configs.push(
      ...(await Promise.all(
        nodes.slice(i, i + 5).map(async (n: any) => {
          try {
            const full: any = await apiClient.get(
              `/v2.0/flows/${flowId}/chart/nodes/${n._id || n.id}`,
            );
            return full?.config ?? {};
          } catch {
            return {};
          }
        }),
      )),
    );
  }
  return configs;
}

/**
 * Matches the model strings of embedding models. Embedding models cannot
 * generate text, so wiring one into an agent node yields silent empty
 * replies. The platform's own `useCase` filter is the primary defence (see
 * fetchLlmsForUseCase); this local check is the belt-and-braces fallback for
 * platforms that do not support that filter, so it has to be generous:
 * Cognigy's catalogue spells the family in several ways
 * ("text-embedding-3-large", "amazon.titan-embed-text-v2:0",
 * "Pharia-1-Embedding-4608"), hence a case-insensitive "embed" substring
 * rather than the literal word "embedding".
 */
const EMBEDDING_MODEL_PATTERN = /embed/i;

function isEmbeddingModel(llm: any): boolean {
  // For openAICompatible and awsBedrock providers `modelType` can be the
  // generic "custom-model", with the real model string under the provider
  // metadata's customModel (e.g. "amazon.titan-embed-text-v2:0").
  return [
    llm?.modelType,
    llm?.openAICompatible?.customModel,
    llm?.awsBedrock?.customModel,
  ].some(
    (value) => typeof value === "string" && EMBEDDING_MODEL_PATTERN.test(value),
  );
}

/**
 * Fetch the project's LLMs that the platform considers valid for a given node
 * type. Cognigy makes exactly that distinction through the `useCase` query
 * parameter on /new/v2.0/largelanguagemodels — the same call
 * list_resources { resourceType: "llm_model", useCase } makes, and what the
 * UI's model dropdowns are built from — which is far more reliable than
 * guessing from a model string. Older platforms do not know the parameter, so
 * a failed request falls back to the unfiltered list rather than aborting the
 * whole agent creation; pickDefaultLlm's own embedding check then does the
 * filtering locally.
 */
async function fetchLlmsForUseCase(
  apiClient: CognigyApiClient,
  projectId: string,
  useCase: "aiAgent" | "promptNode",
): Promise<any> {
  try {
    return await apiClient.get("/new/v2.0/largelanguagemodels", {
      params: { projectId, useCase },
    });
  } catch (error: any) {
    logger.debug(
      "useCase-filtered LLM lookup failed — refetching the unfiltered list",
      { useCase, error: error?.message },
    );
    return await apiClient.get("/v2.0/largelanguagemodels", {
      params: { projectId },
    });
  }
}

/** NiCE-provided ("Included by NiCE Cognigy") models answer without a connection. */
function canAnswer(llm: any): boolean {
  return Boolean(llm?.connectionId || llm?.isInPlatformLlm);
}

/**
 * Pick the LLM to auto-assign to a new agent node from a
 * largelanguagemodels list response. An LLM without its connection cannot
 * answer — the node then fails silently (default errorHandling "continue"
 * with an empty message) — so prefer connected models over the bare
 * isDefault flag. Embedding and speech-to-speech models are never candidates:
 * they cannot answer a text node, so a project that only has those gets no
 * pick (undefined)
 * and the caller reports llmStatus "unknown" with the LLM setup guidance
 * instead of wiring the node to a model that can never answer.
 *
 * Every returned fact ends up in the caller's create result, because
 * preferring a connected model means the project's designated default can be
 * passed over and the user has to be able to see that:
 *   - `connected`: false when even the pick has no connection (no usable
 *     model had one), so the node still cannot answer.
 *   - `isDefault`: whether the pick is the project's default model.
 *   - `defaultSkipped` / `skippedDefaultRefId`: set when a text-capable
 *     default existed but was passed over for having no connection.
 */
function pickDefaultLlm(llmList: any):
  | {
      refId: string;
      connected: boolean;
      isDefault: boolean;
      defaultSkipped: boolean;
      skippedDefaultRefId?: string;
    }
  | undefined {
  const llmItems = llmList?.items ?? llmList;
  if (!Array.isArray(llmItems) || llmItems.length === 0) return undefined;
  const pool = llmItems.filter(
    (l: any) => !isEmbeddingModel(l) && !isVoiceToVoiceModel(l),
  );
  if (pool.length === 0) return undefined;
  const connected = pool.filter(canAnswer);
  const candidates = connected.length > 0 ? connected : pool;
  const chosen = candidates.find((l: any) => l.isDefault) ?? candidates[0];
  const refId = chosen?.referenceId ?? chosen?._id;
  if (!refId) return undefined;
  const isDefault = Boolean(chosen.isDefault);
  const projectDefault = isDefault
    ? undefined
    : pool.find((l: any) => l.isDefault);
  const skippedDefaultRefId = projectDefault
    ? (projectDefault.referenceId ?? projectDefault._id)
    : undefined;
  return {
    refId: String(refId),
    connected: canAnswer(chosen),
    isDefault,
    defaultSkipped: Boolean(projectDefault),
    ...(skippedDefaultRefId
      ? { skippedDefaultRefId: String(skippedDefaultRefId) }
      : {}),
  };
}

// Connection types accepted per setup_llm provider; the first entry is the
// type auto-created from an apiKey.
const PROVIDER_CONNECTION_TYPES: Record<string, readonly string[]> = {
  openAI: ["OpenAIProvider"],
  azureOpenAI: ["AzureOpenAIProviderV2"],
  anthropic: ["AnthropicProvider"],
  google: ["GoogleVertexAIProvider"],
  mistral: ["MistralProvider"],
  openAICompatible: ["OpenAICompatibleProvider"],
  awsBedrock: ["AwsBedrockProvider", "AwsBedrockProviderIamRole"],
};

/**
 * Resolve the flow ID for an AI Agent. The Cognigy agent record doesn't store
 * a direct flowId reference, so we try multiple strategies:
 *   1. Direct field on the agent object (future-proofing)
 *   2. GET /v2.0/aiagents/{id}/jobs — returns Job nodes that reference this agent
 *   3. Search project flows for one whose name matches "{agentName} Flow"
 */
async function resolveFlowForAgent(
  apiClient: CognigyApiClient,
  agentId: string,
): Promise<{ flowId: string; agent: any } | null> {
  const agent: any = await apiClient.get(`/v2.0/aiagents/${agentId}`);

  // Strategy 1: direct field
  const directId = agent.flowId || agent.flow?._id || agent.flow?.id;
  if (directId) return { flowId: directId, agent };

  // Strategy 2: /jobs endpoint — returns nodes referencing this agent
  try {
    const jobs: any = await apiClient.get(`/v2.0/aiagents/${agentId}/jobs`);
    const items = jobs.items ?? jobs;
    if (Array.isArray(items) && items.length > 0) {
      const flowId = items[0].flowId || items[0].flow?._id || items[0].parentId;
      if (flowId) return { flowId, agent };
    }
  } catch {
    // endpoint may not exist on all versions — fall through
  }

  // Strategy 3: search project flows by naming convention
  const projectId =
    agent.projectReference ||
    agent.projectId ||
    agent.project?._id ||
    agent.project?.id;
  if (projectId) {
    try {
      const flows: any = await apiClient.get("/v2.0/flows", {
        params: { projectId, limit: 100 },
      });
      const flowItems = flows.items ?? flows;
      if (Array.isArray(flowItems)) {
        const match = flowItems.find(
          (f: any) => f.name === `${agent.name} Flow`,
        );
        if (match) return { flowId: match._id || match.id, agent };

        // Last resort: scan all flows for an aiAgentJob node referencing this
        // agent — pointless (every read wasted) without a reference to match.
        if (!agent.referenceId) return null;
        for (const f of flowItems) {
          const fid = f._id || f.id;
          try {
            const nodes: any = await apiClient.get(
              `/v2.0/flows/${fid}/chart/nodes`,
              {
                params: { limit: 50 },
              },
            );
            const nodeItems = nodes.items ?? nodes;
            const jobNodes = (Array.isArray(nodeItems) ? nodeItems : []).filter(
              (n: any) => n.type === "aiAgentJob",
            );
            const configs = await readNodeConfigs(apiClient, fid, jobNodes);
            if (configs.some((c) => c.aiAgent === agent.referenceId))
              return { flowId: fid, agent };
          } catch {
            // skip flows we can't read
          }
        }
      }
    } catch {
      // fall through
    }
  }

  return null;
}

/**
 * Resolve the flow a tool operation targets. Tools historically addressed the
 * flow via aiAgentId; flows whose "agent" is an LLM Prompt node have no agent
 * resource, so a direct flowId is accepted as the alternative.
 */
async function resolveToolFlow(
  apiClient: CognigyApiClient,
  aiAgentId: string | undefined,
  flowId: string | undefined,
): Promise<{ flowId: string; agent?: any } | null> {
  if (flowId && aiAgentId) {
    // Both were given — refuse rather than pick one silently: if they name
    // different flows the follow-up hints would address the wrong flow.
    throw new Error(
      "Pass either aiAgentId or flowId, not both. Use aiAgentId for a normal agent; use flowId only for a flow driven by an LLM Prompt node (which has no agent resource).",
    );
  }
  if (flowId) return { flowId };
  if (!aiAgentId) return null;
  const resolved = await resolveFlowForAgent(apiClient, aiAgentId);
  return resolved ? { flowId: resolved.flowId, agent: resolved.agent } : null;
}

/**
 * Find the node tools attach to: the AI Agent Job node when present, else an
 * LLM Prompt (llmPromptV2) node. aiAgentJob wins when a flow has both — the
 * AI Agent node is always the preferred agent construct.
 */
function findToolParentNode(allNodes: any[]): any | undefined {
  for (const type of TOOL_PARENT_NODE_TYPES) {
    const match = allNodes.find((n: any) => n.type === type);
    if (match) return match;
  }
  return undefined;
}

/**
 * Resolve the value to store in `endpoint.localeId` when creating an endpoint.
 *
 * `localeId` must be a locale *referenceId* (a UUID): the Endpoint Editor
 * matches its locale dropdown on `referenceId`, and an endpoint with an empty
 * or wrong `localeId` leaves "Open Demo Webchat" / "Open Demo Widget"
 * permanently disabled (the editor never backfills an empty value).
 */
async function resolveEndpointLocaleId(
  apiClient: CognigyApiClient,
  projectId: string,
  flowId?: string,
): Promise<string | undefined> {
  let locales: any[] = [];
  try {
    const resp: any = await apiClient.get("/v2.0/locales", {
      params: { projectId, limit: 100 },
    });
    const items = resp?.items ?? resp;
    // `/v2.0/locales` silently widens to EVERY project the key can see when
    // `projectId` is not one of them (e.g. a snapshot id) — never pick a
    // foreign project's locale.
    if (Array.isArray(items))
      locales = items.filter(
        (l: any) =>
          (!l?.projectReference || String(l.projectReference) === projectId) &&
          typeof l?.referenceId === "string" &&
          l.referenceId.length > 0,
      );
  } catch {
    return undefined;
  }
  if (locales.length === 0) return undefined;

  // Prefer the flow's locale — only worth the extra calls when the project
  // actually has more than one to choose from.
  if (flowId && locales.length > 1) {
    let flow: any = null;
    try {
      if (/^[0-9a-f]{24}$/i.test(flowId)) {
        flow = await apiClient.get(`/v2.0/flows/${flowId}`);
      } else {
        const flows: any = await apiClient.get("/v2.0/flows", {
          params: { projectId, limit: 100 },
        });
        const items = flows?.items ?? flows;
        const match = (Array.isArray(items) ? items : []).find(
          (f: any) => f.referenceId === flowId,
        );
        const mongoId = match?._id ?? match?.id;
        if (mongoId) flow = await apiClient.get(`/v2.0/flows/${mongoId}`);
      }
    } catch {
      // fall through to the primary locale
    }
    const flowLocale = flow?.localeReference;
    if (flowLocale) {
      const match = locales.find(
        (l: any) =>
          String(l._id ?? l.id) === String(flowLocale) ||
          l.referenceId === flowLocale,
      );
      if (match) return match.referenceId;
    }
  }

  return (locales.find((l: any) => l.primary) ?? locales[0]).referenceId;
}

/**
 * Thrown when the PLATFORM reported the task as failed/cancelled — i.e. the
 * operation itself definitively did not happen. Everything else that can go
 * wrong while polling (network blip, 5xx after the client's retries, a task
 * body we could not read) leaves the outcome UNKNOWN, and callers must not
 * treat the two the same: a snapshot delete whose status we merely lost is
 * still very possibly deleted.
 */
/**
 * Tools that change an EXISTING agent or its project, and so warrant a backup
 * offer. create_ai_agent is deliberately absent: creating is additive, so there
 * is nothing to roll back to, and the same reasoning exempts setup_llm and
 * package import. Exported so a surface test can assert every tool is
 * classified — a new tool 18 must land here, be read-only, or be listed as an
 * explicit exemption.
 */
export const BACKUP_WORTHY_TOOLS = new Set([
  "update_ai_agent",
  "create_tool",
  "update_tool",
  "manage_flow_nodes",
  "delete_resource",
  // Rewrites node configs and prepends flow nodes — the bulkiest single change
  // the plugin can make. Only in apply mode; see isBackupWorthyCall.
  "audit_voice_agent",
  // Project settings (voice preview, Knowledge AI models) ARE snapshot-covered.
  "manage_settings",
  // AI Agents and their skills, tools, MCP servers and personas are in
  // snapshots too. Creating one is not a change to an existing agent.
  "manage_agent",
  "manage_agent_components",
  // Goals are in snapshots. Only update and a confirmed delete change one.
  "manage_goals",
]);

export class TaskFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskFailedError";
  }
}

// ---------------------------------------------------------------------------
// ToolHandlers
// ---------------------------------------------------------------------------

/**
 * Hints for a failed talk_to_agent request. Nothing is ever replayed
 * automatically (see handleTalkToAgent), so the caller decides what to do, and
 * the one thing every branch insists on is establishing whether the original
 * message was processed BEFORE re-sending anything: a REST endpoint's Execution
 * Finished transformer runs after the flow and can set any HTTP status, and a
 * gateway timeout can hide a completed execution. Waiting or reusing the
 * sessionId does not prevent a duplicate. Cognigy documents the
 * 600-test-messages-per-hour cap but not how exceeding it is signalled, so no
 * status is equated with "budget exhausted".
 */
function talkToAgentFailureHints(
  status: number | undefined,
  sessionId: string,
  testMode: boolean,
): Record<string, string> {
  const checkOutcome = `FIRST establish whether the original message was processed: list_resources { resourceType: 'log', projectId, sessionId: '${sessionId}' } shows whether the flow ran, and get_resource { resourceType: 'conversation', id: '${sessionId}' } returns the transcript when the endpoint collects conversations; otherwise continue this same sessionId with a neutral follow-up ("what did you just do?") or verify the side effects of the agent's tools. Re-send only if it was NOT processed.`;
  const billable = testMode
    ? " Re-sending with testMode: false is a billable production message and is not a way around an error: only after the outcome check, only once the test-mode cause is confirmed, and only with the user's explicit consent."
    : "";
  const warning =
    "An HTTP error does not prove the message was not processed. A REST endpoint's Execution Finished transformer runs after the flow and can set any status, and a gateway timeout can hide a completed execution. A blind re-send can execute tools or advance the conversation twice; waiting or reusing the sessionId does not prevent that.";
  const where = testMode ? "the test-mode URL" : "the endpoint";
  const verifyEndpoint =
    "verify the endpoint with list_resources { resourceType: 'endpoint' } (channel rest, URLToken present)";

  let likely_cause: string;
  let action: string;
  if (status === undefined) {
    likely_cause =
      `Network-level failure (timeout, DNS, connection reset) before any HTTP response from ${where}.` +
      (testMode
        ? " This is not a test-mode rejection; the regular URL would fail the same way."
        : "");
    action = `${checkOutcome} Then check connectivity and the endpoint base URL before sending anything else.`;
  } else if (status === 400) {
    likely_cause =
      "HTTP 400: Cognigy answers this for an unknown URL token and for an invalid payload; an Execution Finished transformer can also set it after the flow ran." +
      (testMode ? " It does NOT by itself mean test mode is unsupported." : "");
    action = `${checkOutcome} Then ${verifyEndpoint} and check the payload against detail.${billable}`;
  } else if (status === 401 || status === 403) {
    likely_cause = `HTTP ${status}: the platform refused the request (authorization, IP or WAF block, endpoint restriction), or a transformer set the status. Do not read it as an exhausted test-message budget; Cognigy does not document how that cap is signalled.`;
    action = `${checkOutcome} Then fix the cause named in detail; it would apply to the regular URL too.${billable}`;
  } else if (status === 404) {
    likely_cause = testMode
      ? "HTTP 404 has three possible meanings that the response alone cannot separate: the /test/ route does not exist (platform older than Cognigy 4.27), the URL token is unknown (the regular URL would 404 too), or an Execution Finished transformer returned 404 AFTER the flow ran."
      : "HTTP 404: the URL token is unknown, the endpoint was deleted, or an Execution Finished transformer returned 404 after the flow ran.";
    action = testMode
      ? `${checkOutcome} Then confirm route absence independently before even considering a billable send: the Cognigy release is older than 4.27 (Admin Center or release notes), AND get_resource { resourceType: 'endpoint', id, raw: true } shows the URLToken matches and no Execution Finished transformer is enabled.${billable}`
      : `${checkOutcome} Then ${verifyEndpoint}.`;
  } else if (status === 429) {
    likely_cause =
      "HTTP 429: the platform is throttling this caller, either general rate limiting or the documented fair-use limit of 600 test messages per hour; Cognigy does not document which, nor the limit's scope.";
    action = `${checkOutcome} Then pause before sending anything else. Do not switch to testMode: false to get around throttling.${billable}`;
  } else if (status >= 500) {
    likely_cause =
      `HTTP ${status} from the endpoint or a gateway in front of it; the request may have reached the flow before failing.` +
      (testMode ? " This is not evidence that test mode is unsupported." : "");
    action = `${checkOutcome} Only if it was not processed, retry later in the same mode.${billable}`;
  } else {
    likely_cause = `Unexpected HTTP ${status} from ${where}. Read detail.`;
    action = `${checkOutcome} Then ${verifyEndpoint}.${billable}`;
  }
  return { likely_cause, warning, action };
}

export class ToolHandlers {
  private static readonly SENSITIVE_KEYS = new Set([
    "apiKey",
    "headers",
    "body",
    "preProcessCode",
    "postProcessCode",
    // A local path names the user's directories (and often their user name).
    "filePath",
  ]);
  private static readonly DEFAULT_PACKAGE_TIMEOUT_MS = 600000;
  /** Pagination guard for listAllSnapshots (100 per page). */
  private static readonly MAX_SNAPSHOT_PAGES = 20;
  private static readonly TASK_POLL_INTERVAL_MS = 3000;
  /** Step between retries while service-agents does not know a new project yet. */
  static NEW_PROJECT_RETRY_MS = 2000;

  /**
   * Resource types a snapshot does NOT capture. Deleting one of these is not
   * protected by a backup at all, so holding the call would offer a rollback
   * that does not exist — and it would be inconsistent with manage_webchat and
   * manage_knowledge, which are exempt for exactly this reason.
   */
  private static readonly SNAPSHOT_EXCLUDED_RESOURCE_TYPES = new Set([
    "endpoint",
    "knowledge_store",
  ]);

  /**
   * Schemas of the gated tools. The gate runs before the handler validates, so
   * without this an INVALID first call would consume the one-shot hold: the
   * caller sees backup_not_offered instead of its validation error, fixes the
   * args, retries — and proceeds unprotected, because the hold is spent.
   */
  private static readonly GATED_TOOL_SCHEMAS: Record<string, z.ZodType> = {
    update_ai_agent: schemas.updateAiAgentSchema,
    create_tool: schemas.createToolSchema,
    update_tool: schemas.updateToolSchema,
    manage_flow_nodes: schemas.manageFlowNodesSchema,
    delete_resource: schemas.deleteResourceSchema,
    audit_voice_agent: schemas.auditVoiceAgentSchema,
    manage_settings: schemas.manageSettingsSchema,
    manage_agent: schemas.manageAgentSchema,
    manage_agent_components: schemas.manageAgentComponentsSchema,
    manage_goals: schemas.manageGoalsSchema,
  };

  /** Operations on multi-operation tools above that only READ. */
  private static readonly READ_ONLY_OPERATIONS = new Set([
    "get",
    "list",
    "render",
    "catalog",
    "discover_tools",
    "get_system_prompt",
    "preview_system_prompt",
    "voice_prompt",
    "preview_voice_prompt",
  ]);

  /**
   * A backup is only worth offering before something is actually changed, so a
   * read-only operation on an otherwise-mutating tool (manage_flow_nodes get /
   * list / render) must not trigger the offer.
   */
  private static isBackupWorthyCall(toolName: string, args: any): boolean {
    if (!BACKUP_WORTHY_TOOLS.has(toolName)) return false;

    // A call that cannot run must not consume the one-shot hold.
    const schema = ToolHandlers.GATED_TOOL_SCHEMAS[toolName];
    if (schema && !schema.safeParse(args).success) return false;

    // audit_voice_agent rewrites an existing agent's nodes and settings, but
    // only in apply mode; its default dry-run mutates nothing.
    if (toolName === "audit_voice_agent") return args?.apply === true;

    // Deleting something a snapshot never contained is not backup-protectable.
    if (
      toolName === "delete_resource" &&
      ToolHandlers.SNAPSHOT_EXCLUDED_RESOURCE_TYPES.has(args?.resourceType)
    ) {
      return false;
    }

    const operation = args?.operation;
    if (toolName === "manage_goals") {
      return (
        operation === "update" ||
        (operation === "delete" && args?.confirm === true)
      );
    }
    // A new AI Agent or Flow, or a skill/tool not yet attached to one,
    // changes no existing agent.
    if (
      (toolName === "manage_agent" || toolName === "manage_agent_components") &&
      (operation === "create" || operation === "create_flow") &&
      !args?.agentId
    ) {
      return false;
    }
    return (
      typeof operation !== "string" ||
      !ToolHandlers.READ_ONLY_OPERATIONS.has(operation)
    );
  }

  /** Whether the call targets something this session created. */
  private targetsNewResource(args: any): boolean {
    if (!this.resourcesCreatedThisSession.size) return false;
    // An AI Agent call changes exactly that agent, whatever else it names:
    // attaching a skill created this session to an older agent still changes
    // the older agent.
    if (typeof args?.agentId === "string") {
      return this.resourcesCreatedThisSession.has(args.agentId);
    }
    // projectId is matched only against ids actually recorded, so passing an
    // EXISTING project to a later call cannot false-match its way past the gate.
    for (const key of [
      "aiAgentId",
      "flowId",
      "id",
      "componentId",
      "goalId",
      "projectId",
    ]) {
      const value = args?.[key];
      if (
        typeof value === "string" &&
        this.resourcesCreatedThisSession.has(value)
      ) {
        return true;
      }
    }
    return false;
  }

  // Session state for the backup gate below. The plugin speaks MCP over stdio,
  // which means one server process per client session — so instance lifetime is
  // session lifetime and this state is exactly "this session".
  //
  // The answer is kept PER PROJECT: a user who declines a backup on a sandbox
  // must still be asked before the first change to a production project. Only
  // the anti-deadlock hold falls back to session-wide state for calls whose
  // project cannot be determined (see backupGateFor).
  private readonly snapshotCreatedForProject = new Set<string>();
  private readonly backupDeclinedForProject = new Set<string>();
  /**
   * Call signatures (tool + args) the gate has already held, per project. The
   * anti-deadlock release is keyed on the SIGNATURE, not the project: a client
   * that ignores the offer and retries the same call proceeds, but a client
   * that issues several DIFFERENT mutations in parallel has each of them held
   * until the offer is answered — otherwise only the first of a concurrent
   * burst would be held and the rest would mutate the project unprotected.
   * Known limitation: an IDENTICAL duplicate issued concurrently is
   * indistinguishable from a retry by signature and is let through.
   */
  private readonly backupGateHeldCallsForProject = new Map<
    string,
    Set<string>
  >();
  private readonly backupGateHeldCallsWithoutProject = new Set<string>();
  /**
   * projectId of resources seen this session, so the gate can tell which
   * project a call like update_ai_agent { aiAgentId } belongs to WITHOUT
   * spending an API call. Filled from reads the model already makes
   * (list_resources / get_resource) and from what this session created.
   */
  private readonly projectOfResource = new Map<string, string>();
  /**
   * Agent and flow ids this session created. Changes to brand-new material are
   * additive — there is no prior state to roll back to — so the backup gate
   * must not hold them. Without this, cognigy-agent-builder gets held on its
   * own step 5 (`update_ai_agent` right after `create_ai_agent`).
   */
  private readonly resourcesCreatedThisSession = new Set<string>();
  /** Last pending read-modify-write per AI Agent (forAgent), so parallel changes queue up. */
  private readonly agentChanges = new Map<string, Promise<unknown>>();
  /** Last pending update or delete per goal (forGoal): an update resends the stored name. */
  private readonly goalChanges = new Map<string, Promise<unknown>>();
  /**
   * Highest backup version this session handed out. Version numbers come from
   * the project's existing backups, so without this floor a create → delete →
   * create would reuse a number and make "restore v3" ambiguous.
   */
  private highestBackupVersionThisSession = 0;

  constructor(
    private apiClient: CognigyApiClient,
    private endpointBaseUrl: string,
    private webchatBaseUrl: string = "",
    private staticFilesBaseUrl: string = "",
    /** AI Agents: `https://api-<host>` (service-agents root). */
    private agentsV2BaseUrl: string = "",
    /** service-insights-api; empty when it could not be derived. */
    private insightsBaseUrl: string = "",
  ) {}

  private sanitizeArgs(args: Record<string, any>): Record<string, any> {
    const result: Record<string, any> = {};
    for (const [key, value] of Object.entries(args)) {
      result[key] = ToolHandlers.SENSITIVE_KEYS.has(key) ? "[REDACTED]" : value;
    }
    return result;
  }

  private async readTask(taskId: string, projectId?: string): Promise<any> {
    return this.apiClient.get(`/new/v2.0/tasks/${taskId}`, {
      ...(projectId ? { params: { projectId } } : {}),
    });
  }

  private async waitForTask(
    taskId: string,
    projectId: string,
    timeoutMs = ToolHandlers.DEFAULT_PACKAGE_TIMEOUT_MS,
  ): Promise<{ task: any; timedOut: boolean }> {
    const startedAt = Date.now();
    let task = await this.readTask(taskId, projectId);

    while (task && (task.status === "queued" || task.status === "active")) {
      if (Date.now() - startedAt >= timeoutMs) {
        return { task, timedOut: true };
      }

      await new Promise((resolve) =>
        setTimeout(resolve, ToolHandlers.TASK_POLL_INTERVAL_MS),
      );
      task = await this.readTask(taskId, projectId);
    }

    if (!task) {
      throw new Error(`Task ${taskId} could not be read`);
    }

    if (task.status === "error") {
      throw new TaskFailedError(task.failReason || `Task ${taskId} failed`);
    }

    if (task.status === "cancelled" || task.status === "cancelling") {
      throw new TaskFailedError(`Task ${taskId} was cancelled`);
    }

    if (task.status !== "done") {
      throw new TaskFailedError(
        `Task ${taskId} ended with unexpected status "${task.status}"`,
      );
    }

    return { task, timedOut: false };
  }

  private resolvePackageFilePath(filePath: string): string {
    const resolvedPath = expandHome(filePath);

    if (!isAbsolute(resolvedPath)) {
      throw new Error("filePath must be an absolute path to a local .zip file");
    }

    if (!existsSync(resolvedPath)) {
      throw new Error(`File not found: ${resolvedPath}`);
    }

    if (!resolvedPath.toLowerCase().endsWith(".zip")) {
      throw new Error(
        `Unsupported package file "${resolvedPath}". Only .zip files are supported.`,
      );
    }

    const stats = statSync(resolvedPath);
    if (!stats.isFile()) {
      throw new Error(`Path is not a file: ${resolvedPath}`);
    }

    if (stats.size === 0) {
      throw new Error(`File is empty: ${resolvedPath}`);
    }

    return resolvedPath;
  }

  private buildExportPackageName(name: string): string {
    const randomIdentifier = new Date()
      .toISOString()
      .replace(/:/g, "-")
      .slice(0, 19)
      .replace("T", "_");

    return `${name}_${randomIdentifier}`;
  }

  private sanitizePackageFileName(name: string): string {
    const cleaned = name
      // eslint-disable-next-line no-control-regex -- strip control chars from file names
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
      .trim()
      .replace(/\s+/g, " ");

    return cleaned || "export";
  }

  private resolvePackageOutputPath(
    outputPath: string,
    suggestedFileName: string,
  ): string {
    const resolvedPath = expandHome(outputPath);

    if (!isAbsolute(resolvedPath)) {
      throw new Error(
        "outputPath must be an absolute path to a local file or directory",
      );
    }

    const finalPath =
      existsSync(resolvedPath) && statSync(resolvedPath).isDirectory()
        ? join(resolvedPath, suggestedFileName)
        : resolvedPath.toLowerCase().endsWith(".zip")
          ? resolvedPath
          : `${resolvedPath}.zip`;

    mkdirSync(dirname(finalPath), { recursive: true });
    return finalPath;
  }

  private buildDefaultPackageOutputPath(suggestedFileName: string): string {
    const exportDir = join(tmpdir(), "cognigy-mcp-packages");
    mkdirSync(exportDir, { recursive: true });
    return join(exportDir, `${randomUUID()}-${suggestedFileName}`);
  }

  private describeSavedPackageLocation(
    finalPath: string,
    usedDefaultOutputPath: boolean,
  ): Record<string, any> {
    const savedDirectory = dirname(finalPath);

    return {
      savedTo: finalPath,
      savedToUri: pathToFileURL(finalPath).href,
      savedFileName: basename(finalPath),
      savedDirectory,
      savedDirectoryUri: pathToFileURL(savedDirectory).href,
      openArchiveUri: pathToFileURL(finalPath).href,
      openContainingFolderPath: savedDirectory,
      openContainingFolderUri: pathToFileURL(savedDirectory).href,
      ...(usedDefaultOutputPath
        ? {
            savedToTemp: true,
            note: "The package download URL requires authentication, so the archive was saved locally instead of returning a raw link.",
          }
        : {}),
    };
  }

  private async getPackageExportGraph(projectId: string): Promise<any> {
    return this.apiClient.get(`/new/v2.0/projects/${projectId}/graph`, {
      params: {
        packages: false,
        dependencies: true,
      },
    });
  }

  private async downloadPackageArchive(args: {
    projectId: string;
    packageId: string;
    outputPath?: string;
  }): Promise<any> {
    const packageData: any = await this.apiClient.get(
      `/new/v2.0/packages/${args.packageId}`,
    );
    const packageName = packageData?.name || "export";
    const suggestedFileName = `${this.sanitizePackageFileName(packageName)}.zip`;

    const downloadResponse: any = await this.apiClient.post(
      `/new/v2.0/packages/${args.packageId}/downloadlink`,
    );
    const downloadLink = downloadResponse?.downloadLink;

    if (!downloadLink) {
      throw new Error("Package download link could not be created");
    }

    const usedDefaultOutputPath = !args.outputPath;
    const finalPath = args.outputPath
      ? this.resolvePackageOutputPath(args.outputPath, suggestedFileName)
      : this.buildDefaultPackageOutputPath(suggestedFileName);
    const downloadStream: any = await this.apiClient.get(downloadLink, {
      baseURL: undefined,
      headers: { Accept: "*/*" },
      responseType: "stream",
    });

    await pipeline(downloadStream, createWriteStream(finalPath));

    return {
      package: {
        id: args.packageId,
        name: packageName,
      },
      suggestedFileName,
      ...this.describeSavedPackageLocation(finalPath, usedDefaultOutputPath),
    };
  }

  private async getPackagePreview(
    projectId: string,
    packageId: string,
  ): Promise<any> {
    const graph: any = await this.apiClient.get(
      `/new/v2.0/projects/${projectId}/graph`,
      {
        params: { packages: true },
      },
    );

    return buildPackageImportPreview(projectId, packageId, {
      [projectId]: graph?.[projectId],
      [packageId]: graph?.[packageId],
    });
  }

  private buildImportPayload(
    preview: any,
    data: any,
  ): {
    resourceIds: string[];
    strategies: Array<{
      _id: string;
      autoRename: true;
      identityConflictStrategy: "replace" | "re-identify";
    }>;
    localeMapping: Array<{ packageLocaleId: string; agentLocaleId: string }>;
  } {
    const previewResourceMap = new Map<string, any>(
      preview.resources.map((resource: any) => [resource.id, resource]),
    );
    const requestedSelections = new Map<string, any>(
      (data.resources ?? []).map((resource: any) => [resource.id, resource]),
    );

    const mergedSelections = preview.resources.map((resource: any) => {
      const requested = requestedSelections.get(resource.id);
      const shouldImport = requested?.import ?? resource.selectedByDefault;
      const strategy = requested?.strategy ?? resource.defaultStrategy;

      if (resource.disabledReason && shouldImport) {
        throw new Error(
          `Resource ${resource.id} (${resource.name}) cannot be imported: ${resource.disabledReason}`,
        );
      }

      return {
        id: resource.id,
        type: resource.type,
        import: shouldImport,
        strategy,
      };
    });

    for (const requested of data.resources ?? []) {
      if (!previewResourceMap.has(requested.id)) {
        throw new Error(
          `Resource ${requested.id} is not present in the package preview`,
        );
      }
    }

    const selectedResources = mergedSelections.filter(
      (resource: any) => resource.import,
    );
    if (selectedResources.length === 0) {
      throw new Error(
        "At least one package resource must be selected for import",
      );
    }

    const requiresLocaleMapping =
      selectedResources.some((resource: any) => resource.type === "flow") &&
      preview.locales.packageLocales.length > 0;

    const packageLocaleIds = new Set(
      preview.locales.packageLocales.map((locale: any) => locale.id),
    );
    const agentLocaleIds = new Set(
      preview.locales.projectLocales.map((locale: any) => locale.id),
    );
    const localeMapping =
      data.localeMapping ?? preview.locales.defaultLocaleMapping;

    for (const mapping of localeMapping) {
      if (!packageLocaleIds.has(mapping.packageLocaleId)) {
        throw new Error(
          `Unknown packageLocaleId in localeMapping: ${mapping.packageLocaleId}`,
        );
      }
      if (!agentLocaleIds.has(mapping.agentLocaleId)) {
        throw new Error(
          `Unknown agentLocaleId in localeMapping: ${mapping.agentLocaleId}`,
        );
      }
    }

    const mappedAgentLocaleIds = new Set<string>();
    for (const mapping of localeMapping) {
      if (mappedAgentLocaleIds.has(mapping.agentLocaleId)) {
        throw new Error(
          `Duplicate locale mapping target: ${mapping.agentLocaleId}`,
        );
      }
      mappedAgentLocaleIds.add(mapping.agentLocaleId);
    }

    if (requiresLocaleMapping && localeMapping.length === 0) {
      throw new Error(
        "localeMapping is required when importing flows from a package with locales",
      );
    }

    const primaryPackageLocale = preview.locales.packageLocales.find(
      (locale: any) => locale.isPrimary,
    );
    if (requiresLocaleMapping && primaryPackageLocale) {
      const hasPrimaryMapping = localeMapping.some(
        (mapping: any) => mapping.packageLocaleId === primaryPackageLocale.id,
      );
      if (!hasPrimaryMapping) {
        throw new Error(
          "The primary package locale must be mapped before importing flows",
        );
      }
    }

    return {
      resourceIds: selectedResources.map((resource: any) => resource.id),
      strategies: selectedResources.map((resource: any) => ({
        _id: resource.id,
        autoRename: true as const,
        identityConflictStrategy: resource.strategy,
      })),
      localeMapping,
    };
  }

  // =========================================================================
  // Tool 13: manage_packages
  // =========================================================================
  async handleManagePackages(args: any): Promise<any> {
    const data = schemas.managePackagesSchema.parse(args);

    switch (data.operation) {
      case "list_exportable": {
        const graph = await this.getPackageExportGraph(data.projectId);
        return {
          operation: "list_exportable",
          projectId: data.projectId,
          ...buildPackageExportablePreview(data.projectId, {
            [data.projectId]: graph?.[data.projectId],
          }),
        };
      }

      case "upload_and_inspect": {
        const timeoutMs =
          data.timeoutMs ?? ToolHandlers.DEFAULT_PACKAGE_TIMEOUT_MS;
        const resolvedPath = this.resolvePackageFilePath(data.filePath);
        const fileName = basename(resolvedPath);
        const uploadResponse: any = await this.apiClient.uploadFile(
          "/new/v2.0/packages/upload",
          createReadStream(resolvedPath),
          fileName,
          { projectId: data.projectId },
          { timeoutMs },
        );

        const taskId = uploadResponse?._id ?? uploadResponse?.id;
        if (!taskId) {
          throw new Error("Package upload did not return a task ID");
        }

        const { task, timedOut } = await this.waitForTask(
          taskId,
          data.projectId,
          timeoutMs,
        );
        const normalizedTask = normalizeTask(task);

        if (
          timedOut ||
          normalizedTask.status !== "done" ||
          !normalizedTask.data?.packageId
        ) {
          return withHints(
            {
              operation: "upload_and_inspect",
              projectId: data.projectId,
              uploadTaskId: taskId,
              task: normalizedTask,
              timedOutWaiting: timedOut,
            },
            {
              warning:
                "Package upload succeeded, but extraction is still running.",
              action: `Use manage_packages { operation: "read_task", projectId: "${data.projectId}", taskId: "${taskId}" } until the task is done, then call inspect with the packageId.`,
            },
          );
        }

        const preview = await this.getPackagePreview(
          data.projectId,
          normalizedTask.data.packageId,
        );
        return {
          operation: "upload_and_inspect",
          projectId: data.projectId,
          uploadTaskId: taskId,
          task: normalizedTask,
          ...preview,
        };
      }

      case "inspect": {
        const preview = await this.getPackagePreview(
          data.projectId,
          data.packageId,
        );
        return {
          operation: "inspect",
          projectId: data.projectId,
          ...preview,
        };
      }

      case "import": {
        const timeoutMs =
          data.timeoutMs ?? ToolHandlers.DEFAULT_PACKAGE_TIMEOUT_MS;
        const preview = await this.getPackagePreview(
          data.projectId,
          data.packageId,
        );
        const payload = this.buildImportPayload(preview, data);
        const copied = new Set(
          payload.strategies
            .filter((s) => s.identityConflictStrategy === "re-identify")
            .map((s) => s._id),
        );
        const importedAsNewCopy = preview.resources
          .filter((r: any) => r.conflict && copied.has(r.id))
          .map((r: any) => ({ id: r.id, type: r.type, name: r.name }));
        const copyInfo =
          importedAsNewCopy.length > 0 ? { importedAsNewCopy } : {};
        const response: any = await this.apiClient.post(
          `/new/v2.0/packages/${data.packageId}/merge`,
          payload,
        );

        const taskId = response?._id ?? response?.id;
        if (!taskId) {
          throw new Error("Package import did not return a task ID");
        }

        if (data.waitForCompletion === false) {
          return {
            operation: "import",
            projectId: data.projectId,
            packageId: data.packageId,
            task: {
              id: taskId,
              name: "mergePackage",
              status: "queued",
              currentStep: 0,
              totalStep: 0,
              progress: 0,
              failReason: null,
              data: null,
            },
            selectedResourceCount: payload.resourceIds.length,
            localeMappingCount: payload.localeMapping.length,
            ...copyInfo,
          };
        }

        const { task, timedOut } = await this.waitForTask(
          taskId,
          data.projectId,
          timeoutMs,
        );
        const normalizedTask = normalizeTask(task);
        const result = {
          operation: "import",
          projectId: data.projectId,
          packageId: data.packageId,
          task: normalizedTask,
          selectedResourceCount: payload.resourceIds.length,
          localeMappingCount: payload.localeMapping.length,
          ...copyInfo,
          ...(timedOut ? { timedOutWaiting: true } : {}),
        };

        if (timedOut) {
          return withHints(result, {
            warning: "Package import is still running.",
            action: `Use manage_packages { operation: "read_task", projectId: "${data.projectId}", taskId: "${taskId}" } to continue polling the import task.`,
          });
        }

        return result;
      }

      case "export": {
        const timeoutMs =
          data.timeoutMs ?? ToolHandlers.DEFAULT_PACKAGE_TIMEOUT_MS;
        const graph = await this.getPackageExportGraph(data.projectId);
        const exportPlan = buildPackageExportPlan(
          data.projectId,
          {
            [data.projectId]: graph?.[data.projectId],
          },
          data.resourceIds,
          {
            includeDependencies: data.includeDependencies,
            dependencyResourceIds: data.dependencyResourceIds,
          },
        );
        const packageName = this.buildExportPackageName(data.name);
        const response: any = await this.apiClient.post("/new/v2.0/packages", {
          projectId: data.projectId,
          name: packageName,
          description: data.description,
          resourceIds: exportPlan.resourceIds,
        });

        const taskId = response?._id ?? response?.id;
        if (!taskId) {
          throw new Error("Package export did not return a task ID");
        }

        if (data.waitForCompletion === false) {
          return {
            operation: "export",
            projectId: data.projectId,
            packageName,
            task: {
              id: taskId,
              name: "createPackageNFS",
              status: "queued",
              currentStep: 0,
              totalStep: 0,
              progress: 0,
              failReason: null,
              data: null,
            },
            ...exportPlan,
          };
        }

        const { task, timedOut } = await this.waitForTask(
          taskId,
          data.projectId,
          timeoutMs,
        );
        const normalizedTask = normalizeTask(task);
        const result: any = {
          operation: "export",
          projectId: data.projectId,
          packageName,
          task: normalizedTask,
          ...exportPlan,
          ...(timedOut ? { timedOutWaiting: true } : {}),
        };

        if (timedOut) {
          return withHints(result, {
            warning: "Package export is still running.",
            action: `Use manage_packages { operation: "read_task", projectId: "${data.projectId}", taskId: "${taskId}" } to continue polling the export task.`,
          });
        }

        const packageId = normalizedTask.data?.packageId;
        if (packageId) {
          Object.assign(
            result,
            await this.downloadPackageArchive({
              projectId: data.projectId,
              packageId,
              outputPath: data.outputPath,
            }),
          );
        }

        return result;
      }

      case "download": {
        return {
          operation: "download",
          projectId: data.projectId,
          ...(await this.downloadPackageArchive({
            projectId: data.projectId,
            packageId: data.packageId,
            outputPath: data.outputPath,
          })),
        };
      }

      case "read_task": {
        const task = await this.readTask(data.taskId, data.projectId);
        return {
          operation: "read_task",
          projectId: data.projectId,
          task: normalizeTask(task),
        };
      }
    }
  }

  // =========================================================================
  // Tool 1: create_ai_agent
  // =========================================================================
  async handleCreateAiAgent(args: any): Promise<any> {
    const data = schemas.createAiAgentSchema.parse(args);

    // Explicit opt-in only: build the flow around an LLM Prompt node instead
    // of an AI Agent resource + Job node. Never chosen by default.
    if (data.agentNodeType === "llmPrompt") {
      return this.createLlmPromptAgent(data);
    }

    if (!data.legacy) {
      const held = await this.legacyCreateGuard(data.projectId);
      if (held) return held;
    }

    let projectId = data.projectId ?? null;
    let createdProject = false;
    let agentId: string | null = null;
    let flowId: string | null = null;
    let endpointId: string | null = null;
    // Which step is in flight. The job node is created BEFORE the endpoint
    // here, so the failed step cannot be derived from which ids are set — a
    // node-stage failure would look like an endpoint failure. Same tracker and
    // same step names as createLlmPromptAgent, so both paths report a given
    // stage identically.
    let step: "project" | "agent" | "flow" | "node" | "endpoint" = "project";

    try {
      // Step 0: Auto-create project if none provided
      if (!projectId) {
        projectId = await this.createProjectFor(data.name);
        createdProject = true;
      }

      // Step 1: Create agent resource
      step = "agent";
      const agentPayload: any = {
        projectId,
        name: data.name,
        image: DEFAULT_AGENT_IMAGE,
        imageOptimizedFormat: true,
      };
      if (data.description) agentPayload.description = data.description;
      const agent: any = await this.apiClient.post(
        "/v2.0/aiagents",
        agentPayload,
      );
      agentId = agent._id || agent.id;

      // Steps 2-3: Create flow and find its entry node (with retry)
      step = "flow";
      const provisioned = await this.createFlowFor(
        projectId!,
        data.name,
        (id) => {
          flowId = id;
        },
      );
      const { flow, entryNode } = provisioned;
      flowId = provisioned.flowId;
      step = "node";

      // Step 4: Create AI Agent Job Node
      const jobNode: any = await this.apiClient.post(
        `/v2.0/flows/${flowId}/chart/nodes`,
        {
          mode: "append",
          target: entryNode._id,
          type: "aiAgentJob",
          extension: "@cognigy/basic-nodes",
          label: "AI Agent",
          config: {
            aiAgent: agent.referenceId,
            outputImmediately: true,
          },
        },
      );
      const jobNodeId = jobNode._id || jobNode.id;

      // Step 4a: Auto-assign default LLM to the job node so talk_to_agent works
      // immediately without a separate update_ai_agent call.
      //
      // The node preview (agent avatar + name) is computed server-side from
      // `config.aiAgent`. A config PATCH that omits `aiAgent` makes the backend
      // recompute the preview as a bare string (the job name), wiping the
      // avatar. So we always re-send `aiAgent` alongside any config change to
      // force the backend to regenerate the proper avatar preview object.
      let llmAutoAssigned = false;
      let llmConnected = true;
      let llmRefId: string | undefined;
      let llmIsDefault = false;
      let llmDefaultSkipped = false;
      let skippedDefaultRefId: string | undefined;
      try {
        const llmList: any = await fetchLlmsForUseCase(
          this.apiClient,
          projectId!,
          "aiAgent",
        );
        const picked = pickDefaultLlm(llmList);
        if (picked) {
          llmRefId = picked.refId;
          llmConnected = picked.connected;
          llmIsDefault = picked.isDefault;
          llmDefaultSkipped = picked.defaultSkipped;
          skippedDefaultRefId = picked.skippedDefaultRefId;
          await this.apiClient.patch(
            `/v2.0/flows/${flowId}/chart/nodes/${jobNodeId}`,
            {
              config: {
                aiAgent: agent.referenceId,
                llmProviderReferenceId: picked.refId,
              },
            },
          );
          llmAutoAssigned = true;
        }
      } catch (llmErr: any) {
        logger.warn(
          "Failed to auto-assign LLM to job node — agent may need manual LLM assignment",
          { error: llmErr.message },
        );
      }

      // Step 4d: Remove backend-created placeholder child tools that are only
      // used for UI preview and should not exist in Cognigy MCP flows.
      await this.removePlaceholderTools(
        flowId!,
        jobNodeId,
        "aiAgentJobTool",
        flow?.localeReference ?? flow?.localeId,
      );

      // Step 4e: If knowledge store provided, create a knowledge tool on the job node
      let knowledgeToolId: string | null = null;
      if (data.knowledgeStoreReferenceId) {
        try {
          const knowledgeToolNode: any = await this.apiClient.post(
            `/v2.0/flows/${flowId}/chart/nodes`,
            {
              type: "knowledgeTool",
              extension: "@cognigy/basic-nodes",
              mode: "appendChild",
              target: jobNodeId,
              label: "Search Knowledge",
              config: {
                knowledgeStoreId: data.knowledgeStoreReferenceId,
                toolId: "search_knowledge",
                description:
                  "Search the knowledge base for relevant information",
              },
            },
          );
          knowledgeToolId = knowledgeToolNode._id || knowledgeToolNode.id;
        } catch (knowledgeError: any) {
          logger.warn(
            "Failed to create knowledge tool — agent was created without it",
            { error: knowledgeError.message },
          );
        }
      }

      // Step 5: Create REST endpoint
      step = "endpoint";
      const endpoint: any = await this.createRestEndpointFor(
        projectId!,
        flow,
        data.name,
      );
      endpointId = endpoint._id || endpoint.id;

      // Step 6: LLM status — derived from the auto-assign attempt in Step 4a
      // If auto-assignment succeeded, we know the LLM is configured.
      // If it did not, we cannot reliably distinguish "no LLM" from "error",
      // so we report "unknown" instead of incorrectly claiming "missing".
      const llmStatus: "configured" | "unknown" = llmAutoAssigned
        ? "configured"
        : "unknown";

      // Remember what this session minted so the backup gate leaves it alone.
      // The project counts too when we created it: holding a change to a
      // seconds-old project contradicts the exemption's own rationale, and a
      // backup of it would eat one of that project's ~10 snapshot slots.
      for (const id of [
        agentId,
        agent.referenceId,
        flowId,
        flow.referenceId,
        ...(createdProject ? [projectId] : []),
      ]) {
        if (id) this.resourcesCreatedThisSession.add(String(id));
      }

      // Scope the gate for later calls that name only the agent or the flow.
      for (const resource of [agent, flow]) {
        this.rememberProjectOf(resource, String(projectId));
      }

      const result: any = {
        projectId,
        projectCreated: createdProject,
        agent: filterResponse("agent", agent),
        flow: filterResponse("flow", flow),
        endpoint: filterResponse("endpoint", endpoint),
        endpointUrl: endpoint.URLToken
          ? `${this.endpointBaseUrl}/${endpoint.URLToken}`
          : "URL not available",
        llmStatus,
        // Which model the job node ended up on. Always reported, because the
        // pick can differ from the project default (see pickDefaultLlm) and
        // the caller can only notice that if it is in the response.
        ...(llmRefId
          ? {
              llm: {
                referenceId: llmRefId,
                isDefault: llmIsDefault,
                connected: llmConnected,
              },
            }
          : {}),
      };

      if (knowledgeToolId) {
        result.knowledgeTool = {
          toolId: knowledgeToolId,
          knowledgeStoreReferenceId: data.knowledgeStoreReferenceId,
        };
      }

      // The LLM verdict is computed here — before the knowledge-failure
      // return below — and merged into whatever that return says. Computing it
      // afterwards meant a knowledge failure short-circuited the "do not call
      // talk_to_agent" guidance in exactly the case it matters most: an
      // unconnected LLM plus a missing knowledge tool.
      let llmHints: ResponseHints | null = null;

      if (llmStatus === "unknown") {
        const nextAction = createdProject
          ? `A new project was auto-created as "${projectId}". Immediately inspect the other projects with list_resources { resourceType: "project" } and list_resources { resourceType: "llm_model", projectId } for each one. Choose only source-project llm_model entries with a non-empty connectionId, transfer the required LLM resources plus their shared connection resource(s) via manage_packages export/upload_and_inspect/import, verify the import with list_resources { resourceType: "llm_model", projectId: "${projectId}" }, and do not call talk_to_agent until the import is confirmed. If this workflow will use knowledge, transfer the source project's embedding model and exact Knowledge Search model together before calling manage_settings. Only use setup_llm if no reusable LLM with connectionId exists or package transfer fails.`
          : `Inspect the other projects with list_resources { resourceType: "project" } and list_resources { resourceType: "llm_model", projectId } for each one. Choose only source-project llm_model entries with a non-empty connectionId, transfer the required LLM resources plus their shared connection resource(s) via manage_packages export/upload_and_inspect/import, verify the import with list_resources { resourceType: "llm_model", projectId: "${projectId}" }, and do not call talk_to_agent until the import is confirmed. If this workflow will use knowledge, transfer the source project's embedding model and exact Knowledge Search model together before calling manage_settings. Only use setup_llm if no reusable LLM with connectionId exists or package transfer fails.`;
        llmHints = {
          warning:
            "Could not verify LLM resource in project. Agent may not generate responses.",
          action: nextAction,
        };
      } else if (!llmConnected) {
        // Assigned a real LLM, but one without a connection — the agent will
        // answer with empty messages until the connection is fixed.
        result.llmConnected = false;
        llmHints = {
          warning: `The AI Agent Job node was assigned LLM "${llmRefId}", but that model has no connection (no connectionId) — the agent will return empty responses until the connection is fixed.`,
          action: `Attach a connection to that LLM, or import a connected one from another project via manage_packages export/import, then assign it with update_ai_agent { aiAgentId: "${agentId}", jobConfig: { llmProviderReferenceId: "<llm referenceId>" } }. Do not call talk_to_agent before that.`,
        };
      } else if (llmDefaultSkipped) {
        // The project has a designated default model, but it has no
        // connection, so a connected model was used instead. Nothing is
        // broken, yet the agent is not on the model the user chose — say so
        // rather than let it be discovered later.
        llmHints = {
          warning: `The project default LLM${skippedDefaultRefId ? ` "${skippedDefaultRefId}"` : ""} has no connection, so the AI Agent Job node was assigned the connected model "${llmRefId}" instead.`,
          action: `This agent works as it is. To move it onto the project default, attach a connection to that default LLM and then re-point the node with update_ai_agent { aiAgentId: "${agentId}", jobConfig: { llmProviderReferenceId: "${skippedDefaultRefId ?? "<default llm referenceId>"}" } }.`,
        };
      }

      if (data.knowledgeStoreReferenceId && !knowledgeToolId) {
        return withHints(
          result,
          mergeHints(
            {
              warning: "Agent created but knowledge tool failed to provision.",
              action: `Create it manually: create_tool { aiAgentId: "${agentId}", toolType: "knowledge", name: "Search Knowledge", config: { knowledgeStoreId: "${data.knowledgeStoreReferenceId}", toolId: "search_knowledge", description: "Search the knowledge base" } }`,
            },
            llmHints,
          ),
        );
      }

      if (llmHints) {
        return withHints(result, llmHints);
      }

      return result;
    } catch (error: any) {
      return withHints(
        {
          failed: {
            step,
            error: error.message,
          },
        },
        await this.rollbackProvisioned({
          endpointId,
          flowId,
          agentId,
          projectId: createdProject ? projectId : null,
        }),
      );
    }
  }

  /** Auto-create a project named after the agent; returns its id. */
  private async createProjectFor(name: string): Promise<string> {
    const project: any = await this.apiClient.post("/v2.0/projects", {
      name,
      color: "blue",
      locale: "en-US",
    });
    return project._id || project.id;
  }

  /**
   * Create the agent's flow and locate its entry node (with retry).
   * `onCreated` fires as soon as the flow exists so the caller can record
   * the id for rollback even if the entry-node lookup fails afterwards.
   */
  private async createFlowFor(
    projectId: string,
    name: string,
    onCreated: (flowId: string) => void,
  ): Promise<{ flow: any; flowId: string; entryNode: any }> {
    const flow: any = await this.apiClient.post("/v2.0/flows", {
      projectId,
      name: `${name} Flow`,
      description: `Auto-generated flow for ${name}`,
    });
    const flowId: string = flow._id || flow.id;
    onCreated(flowId);
    const entryNode = await retryGetEntryNode(this.apiClient, flowId);
    return { flow, flowId, entryNode };
  }

  /** Create the REST endpoint that talk_to_agent uses to reach the flow. */
  private async createRestEndpointFor(
    projectId: string,
    flow: any,
    name: string,
  ): Promise<any> {
    return this.apiClient.post("/v2.0/endpoints", {
      projectId,
      channel: "rest",
      flowId: flow.referenceId,
      name: `${name} REST Endpoint`,
    });
  }

  /**
   * Roll back whatever create_ai_agent provisioned before it failed
   * (endpoint → flow → agent → project; pass `projectId` only when this call
   * created the project) and describe the outcome as hints.
   */
  private async rollbackProvisioned(ids: {
    endpointId: string | null;
    flowId: string | null;
    agentId?: string | null;
    projectId: string | null;
  }): Promise<{ likely_cause: string; action: string }> {
    const rolledBack: string[] = [];
    const rollbackFailed: string[] = [];
    const steps: Array<[string, string | null | undefined]> = [
      ["endpoint", ids.endpointId && `/v2.0/endpoints/${ids.endpointId}`],
      ["flow", ids.flowId && `/v2.0/flows/${ids.flowId}`],
      ["agent", ids.agentId && `/v2.0/aiagents/${ids.agentId}`],
      ["project", ids.projectId && `/v2.0/projects/${ids.projectId}`],
    ];
    for (const [label, path] of steps) {
      if (!path) continue;
      try {
        await this.apiClient.delete(path);
        rolledBack.push(label);
      } catch {
        rollbackFailed.push(label);
      }
    }
    return {
      likely_cause:
        rollbackFailed.length > 0
          ? `Orchestration failed. Rolled back: [${rolledBack.join(", ")}]. FAILED to roll back: [${rollbackFailed.join(", ")}] — these are orphaned and should be deleted manually.`
          : "Orchestration failed. All created resources were rolled back.",
      action:
        rollbackFailed.length > 0
          ? "Delete orphaned resources with delete_resource, then retry create_ai_agent."
          : "Read the troubleshooting guide, then retry create_ai_agent.",
    };
  }

  /**
   * create_ai_agent with agentNodeType "llmPrompt": provision project + flow +
   * LLM Prompt (llmPromptV2) node + REST endpoint. There is NO /v2.0/aiagents
   * resource in this mode — the "agent" is just the flow, so update_ai_agent
   * does not apply (the prompt is edited via manage_flow_nodes update) and
   * tools are addressed via create_tool { flowId }.
   */
  private async createLlmPromptAgent(
    data: z.infer<typeof schemas.createAiAgentSchema>,
  ): Promise<any> {
    let projectId = data.projectId ?? null;
    let createdProject = false;
    let flowId: string | null = null;
    let endpointId: string | null = null;
    // Which step is in flight — the node is created BEFORE the endpoint here,
    // so the failed step cannot be derived from which ids are set.
    let step: "project" | "flow" | "node" | "endpoint" = "project";

    try {
      // Step 0: Auto-create project if none provided
      if (!projectId) {
        projectId = await this.createProjectFor(data.name);
        createdProject = true;
      }

      // Steps 1-2: Create flow and find its entry node (with retry)
      step = "flow";
      const provisioned = await this.createFlowFor(
        projectId!,
        data.name,
        (id) => {
          flowId = id;
        },
      );
      const { flow, entryNode } = provisioned;
      flowId = provisioned.flowId;
      step = "node";

      // Step 3: Resolve the LLM up front so it can be set atomically in the
      // create payload (no follow-up PATCH, no preview gotcha). See
      // pickDefaultLlm for why connected models win over isDefault.
      let llmRefId: string | undefined;
      // False when the only usable models have no connection — the node is
      // then wired to an LLM that cannot answer.
      let llmConnected = true;
      let llmIsDefault = false;
      let llmDefaultSkipped = false;
      let skippedDefaultRefId: string | undefined;
      try {
        const llmList: any = await fetchLlmsForUseCase(
          this.apiClient,
          projectId!,
          "promptNode",
        );
        const picked = pickDefaultLlm(llmList);
        if (picked) {
          llmRefId = picked.refId;
          llmConnected = picked.connected;
          llmIsDefault = picked.isDefault;
          llmDefaultSkipped = picked.defaultSkipped;
          skippedDefaultRefId = picked.skippedDefaultRefId;
        }
      } catch (llmErr: any) {
        logger.warn(
          "Failed to look up an LLM for the LLM Prompt node — it will use the project default",
          { error: llmErr.message },
        );
      }

      // Step 4: Create the LLM Prompt node. The freeform system prompt is the
      // node's entire persona/behavior definition.
      const promptNode: any = await this.apiClient.post(
        `/v2.0/flows/${flowId}/chart/nodes`,
        {
          mode: "append",
          target: entryNode._id,
          type: "llmPromptV2",
          extension: "@cognigy/basic-nodes",
          label: data.name,
          config: {
            // Prefer whichever field actually has text: a systemPrompt of
            // nothing but whitespace would otherwise provision a node with an
            // empty persona while a usable description sat unused.
            prompt: data.systemPrompt?.trim() || data.description?.trim() || "",
            storeLocation: "stream",
            // No immediateOutput here. The Cognigy UI only offers "Output
            // result immediately" for the "Store in Input" and "Store in
            // Context" locations — in stream mode the result is already
            // streamed to the user, so the flag means nothing, and leaving it
            // set would silently apply once someone switched storeLocation.
            ...(llmRefId ? { llmProviderReferenceId: llmRefId } : {}),
          },
        },
      );
      const promptNodeId = promptNode._id || promptNode.id;

      // Step 4a: The backend auto-creates an llmPromptDefault branch plus a
      // placeholder "unlock_account" tool (UI preview cruft, same as for
      // aiAgentJob). llmPromptDefault is not deletable.
      await this.removePlaceholderTools(
        flowId!,
        promptNodeId,
        "llmPromptTool",
        flow?.localeReference ?? flow?.localeId,
      );

      // Step 5: Create REST endpoint (flow-keyed, no agent involved)
      step = "endpoint";
      const endpoint: any = await this.createRestEndpointFor(
        projectId!,
        flow,
        data.name,
      );
      endpointId = endpoint._id || endpoint.id;

      const llmStatus: "configured" | "unknown" = llmRefId
        ? "configured"
        : "unknown";

      // Remember what this session minted so the backup gate leaves it alone.
      for (const id of [
        flowId,
        flow.referenceId,
        ...(createdProject ? [projectId] : []),
      ]) {
        if (id) this.resourcesCreatedThisSession.add(String(id));
      }
      this.rememberProjectOf(flow, String(projectId));

      const result: any = {
        projectId,
        projectCreated: createdProject,
        agentNodeType: "llmPrompt",
        flow: filterResponse("flow", flow),
        promptNode: {
          nodeId: promptNodeId,
          type: "llmPromptV2",
          label: data.name,
        },
        endpoint: filterResponse("endpoint", endpoint),
        endpointUrl: endpoint.URLToken
          ? `${this.endpointBaseUrl}/${endpoint.URLToken}`
          : "URL not available",
        llmStatus,
        // Which model the prompt node ended up on. Always reported, because
        // the pick can differ from the project default (see pickDefaultLlm)
        // and the caller can only notice that if it is in the response.
        ...(llmRefId
          ? {
              llm: {
                referenceId: llmRefId,
                isDefault: llmIsDefault,
                connected: llmConnected,
              },
            }
          : {}),
      };

      const usageHint = `LLM Prompt flow created — there is NO agent resource in this mode. Edit the system prompt with manage_flow_nodes { operation: "update", flowId: "${flowId}", nodeId: "${promptNodeId}", config: { prompt: "..." } } (NOT update_ai_agent). Add tools with create_tool { flowId: "${flowId}", ... }. Test with talk_to_agent { endpointUrl }. If the first reply right after creation is empty, wait a few seconds and retry with a NEW sessionId — endpoint config propagates briefly, and a session that first hit the stale config stays cached as broken.`;

      if (llmStatus === "unknown") {
        return withHints(result, {
          hint: usageHint,
          warning:
            "Could not verify LLM resource in project. The LLM Prompt node will fall back to the project's default Generative AI model — if none is configured, or the default is an embedding or speech-to-speech (gpt-live-1) model, it cannot generate responses.",
          action: `Inspect the other projects with list_resources { resourceType: "project" } and list_resources { resourceType: "llm_model", projectId } for each one. Reuse an existing text LLM (with its connection) via manage_packages export/import, verify with list_resources { resourceType: "llm_model", projectId: "${projectId}" }, and only use setup_llm if no reusable LLM exists. Do not call talk_to_agent until a text LLM is confirmed.`,
        });
      }

      if (!llmConnected) {
        // The node points at a real LLM, but one without a connection — it
        // will answer with an empty message, which is NOT the propagation
        // hiccup the usage hint describes.
        result.llmConnected = false;
        return withHints(result, {
          hint: usageHint,
          warning: `The LLM Prompt node was assigned LLM "${llmRefId}", but that model has no connection (no connectionId) — the node will fail silently with an empty reply until the connection is fixed. Do not treat empty replies as endpoint propagation.`,
          action: `Attach a connection to that LLM, or import a connected one: list_resources { resourceType: "llm_model", projectId } in other projects, transfer an entry with a non-empty connectionId plus its connection via manage_packages export/import, then set it with manage_flow_nodes { operation: "update", flowId: "${flowId}", nodeId: "${promptNodeId}", config: { llmProviderReferenceId: "<referenceId>" } }.`,
        });
      }

      if (llmDefaultSkipped) {
        // The project has a designated default model, but it has no
        // connection, so a connected model was used instead. Nothing is
        // broken, yet the node is not on the model the user chose.
        return withHints(result, {
          hint: usageHint,
          warning: `The project default LLM${skippedDefaultRefId ? ` "${skippedDefaultRefId}"` : ""} has no connection, so the LLM Prompt node was assigned the connected model "${llmRefId}" instead.`,
          action: `This flow works as it is. To move it onto the project default, attach a connection to that default LLM and then re-point the node with manage_flow_nodes { operation: "update", flowId: "${flowId}", nodeId: "${promptNodeId}", config: { llmProviderReferenceId: "${skippedDefaultRefId ?? "<default llm referenceId>"}" } }.`,
        });
      }

      return withHints(result, { hint: usageHint });
    } catch (error: any) {
      return withHints(
        {
          failed: {
            step,
            error: error.message,
          },
        },
        await this.rollbackProvisioned({
          endpointId,
          flowId,
          projectId: createdProject ? projectId : null,
        }),
      );
    }
  }

  /**
   * Remove the placeholder "unlock_account" tool the backend auto-creates
   * under a new tool parent (aiAgentJob / llmPromptV2) — UI preview cruft the
   * LLM would otherwise see as a real tool. Scoped to direct children of
   * `parentNodeId`; matched either by the placeholder's own markers
   * (preview/label "unlock_account" — not the index's `config.toolId`, which
   * is that default on every tool) or, because the llmPromptV2
   * placeholder carries none of those, by a bare `childType` match.
   *
   * The bare type match is only sound while the parent has no real tools yet,
   * so that half is capped rather than assumed: it deletes only when it
   * selects a single child. Two or more type-only children mean the parent
   * already has real tools (a repair op, a retried partial create, a
   * `manage_flow_nodes` op re-targeting an existing node), and the type sweep
   * is skipped with a warning instead of wiping them. Marker-matched children
   * are still deleted in that case.
   *
   * Reads the chart with the flow's locale when known (relations are
   * per-locale) and falls back to the node list. Failures are non-fatal.
   * Returns the ids actually deleted so callers can surface them.
   */
  private async removePlaceholderTools(
    flowId: string,
    parentNodeId: string,
    childType: "aiAgentJobTool" | "llmPromptTool",
    preferredLocaleId?: string,
  ): Promise<string[]> {
    // Without the parent id the child filters below would match unrelated
    // nodes (e.g. every node lacking parentId) — better to leave the
    // placeholder in place than to delete real tools.
    if (!parentNodeId) return [];
    // Not `config.toolId`: in the node index that is the descriptor default
    // ("unlock_account") on EVERY tool, so real tools would look like placeholders.
    const isMarkedPlaceholder = (n: any) =>
      n.preview === "unlock_account" || n.label === "unlock_account";
    const isCandidate = (n: any) =>
      isMarkedPlaceholder(n) || n.type === childType;

    const deletedIds: string[] = [];
    try {
      let candidates: any[] = [];

      try {
        const chart: any = await this.apiClient.get(
          `/new/v2.0/flows/${flowId}/chart`,
          preferredLocaleId ? { params: { preferredLocaleId } } : undefined,
        );
        const chartNodes = chart.nodes ?? [];
        const chartRelations = chart.relations ?? [];
        const parentRelation = (
          Array.isArray(chartRelations) ? chartRelations : []
        ).find((relation: any) => relation.node === parentNodeId);
        const childNodeIds = new Set(parentRelation?.children ?? []);

        candidates = (Array.isArray(chartNodes) ? chartNodes : []).filter(
          (n: any) => childNodeIds.has(n._id || n.id) && isCandidate(n),
        );
      } catch {
        // Fall back to the regular node list when the chart endpoint is not available.
      }

      if (candidates.length === 0) {
        const nodeList: any = await this.apiClient.get(
          `/v2.0/flows/${flowId}/chart/nodes`,
          { params: { limit: 200 } },
        );
        const nodeItems = nodeList.items ?? nodeList;
        candidates = (Array.isArray(nodeItems) ? nodeItems : []).filter(
          (n: any) => nodeParentId(n) === parentNodeId && isCandidate(n),
        );
      }

      const marked = candidates.filter(isMarkedPlaceholder);
      const typeOnly = candidates.filter((n: any) => !isMarkedPlaceholder(n));

      let placeholderTools = marked;
      if (typeOnly.length === 1) {
        placeholderTools = [...marked, ...typeOnly];
      } else if (typeOnly.length > 1) {
        logger.warn(
          "Skipped the placeholder sweep by node type: this parent already has real tool children",
          {
            flowId,
            parentNodeId,
            childType,
            typeOnlyChildren: typeOnly.length,
          },
        );
      }

      for (const placeholderTool of placeholderTools) {
        const placeholderToolId = placeholderTool._id || placeholderTool.id;
        if (!placeholderToolId) continue;
        await this.apiClient.delete(
          `/v2.0/flows/${flowId}/chart/nodes/${placeholderToolId}`,
        );
        deletedIds.push(String(placeholderToolId));
      }
    } catch (placeholderCleanupError: any) {
      logger.warn(
        "Failed to remove backend-created placeholder tool from flow",
        { error: placeholderCleanupError.message, flowId, parentNodeId },
      );
    }
    return deletedIds;
  }

  // =========================================================================
  // Tool 2: update_ai_agent
  // =========================================================================
  async handleUpdateAiAgent(args: any): Promise<any> {
    const { aiAgentId, jobConfig, ...rest } =
      schemas.updateAiAgentSchema.parse(args);

    const updatedParts: string[] = [];

    // Step 1: Patch AI Agent resource if any agent-level fields provided
    const agentPayload: Record<string, any> = {};
    if (rest.name !== undefined) agentPayload.name = rest.name;
    if (rest.description !== undefined)
      agentPayload.description = rest.description;
    if (rest.instructions !== undefined)
      agentPayload.instructions = rest.instructions;

    let agentResult: any;
    if (Object.keys(agentPayload).length > 0) {
      agentResult = await this.apiClient.patch(
        `/v2.0/aiagents/${aiAgentId}`,
        agentPayload,
      );
      updatedParts.push("agent");
    }

    // Step 2: Patch AI Agent Job Node config if any job-level fields provided
    const needsJobPatch = jobConfig && Object.keys(jobConfig).length > 0;
    const needsPreviewPatch =
      rest.name !== undefined || jobConfig?.jobName !== undefined;

    let jobNodeResult: any;
    if (needsJobPatch || needsPreviewPatch) {
      const resolved = await resolveFlowForAgent(this.apiClient, aiAgentId);
      if (!resolved) {
        if (needsJobPatch) {
          return withHints(
            {
              error:
                "Could not find a flow associated with this agent. Job config was not updated.",
            },
            {
              action:
                "Ensure the agent was created via create_ai_agent, which provisions the flow and Job Node.",
            },
          );
        }
      } else {
        const nodes: any = await this.apiClient.get(
          `/v2.0/flows/${resolved.flowId}/chart/nodes`,
          {
            params: { limit: 100 },
          },
        );
        const allNodes = nodes.items ?? nodes;
        const jobNode = (Array.isArray(allNodes) ? allNodes : []).find(
          (n: any) => n.type === "aiAgentJob",
        );
        if (!jobNode) {
          if (needsJobPatch) {
            return withHints(
              {
                error:
                  "No AI Agent Job Node found in the flow. Job config was not updated.",
              },
              {
                action: "Ensure the agent was created via create_ai_agent.",
              },
            );
          }
        } else {
          const jobNodeId = jobNode._id || jobNode.id;
          const nodePatch: Record<string, any> = {};

          // The node's avatar preview is computed server-side from
          // `config.aiAgent`. Any config PATCH that omits it makes the backend
          // recompute the preview as a bare string (the job name), which wipes
          // the avatar image in the flow editor. So we always include the
          // existing `aiAgent` reference in the config patch — both when
          // changing job fields and when only the agent name/avatar changed —
          // to force the backend to regenerate the proper avatar preview.
          if (needsJobPatch || needsPreviewPatch) {
            // The avatar preview is recomputed server-side from `config.aiAgent`;
            // omitting it wipes the avatar. The `/chart/nodes` index's `config`
            // holds descriptor defaults, so prefer the agent record's reference
            // and fall back to the node's stored config from the per-node read.
            const aiAgent =
              resolved.agent?.referenceId ??
              (
                await readNodeConfigs(this.apiClient, resolved.flowId, [
                  jobNode,
                ])
              )[0].aiAgent;
            const nodeConfigPatch: Record<string, any> = { aiAgent };
            if (needsJobPatch) {
              if (jobConfig!.llmProviderReferenceId !== undefined)
                nodeConfigPatch.llmProviderReferenceId =
                  jobConfig!.llmProviderReferenceId;
              if (jobConfig!.jobName !== undefined)
                nodeConfigPatch.name = jobConfig!.jobName;
              if (jobConfig!.jobDescription !== undefined)
                nodeConfigPatch.description = jobConfig!.jobDescription;
              if (jobConfig!.jobInstructions !== undefined)
                nodeConfigPatch.instructions = jobConfig!.jobInstructions;
              if (jobConfig!.temperature !== undefined)
                nodeConfigPatch.temperature = jobConfig!.temperature;
              if (jobConfig!.maxTokens !== undefined)
                nodeConfigPatch.maxTokens = jobConfig!.maxTokens;
            }
            // Without aiAgent, a preview-only PATCH would wipe the avatar it
            // exists to refresh — skip it rather than send one.
            if (needsJobPatch || aiAgent !== undefined)
              nodePatch.config = nodeConfigPatch;
          }

          if (nodePatch.config) {
            jobNodeResult = await this.apiClient.patch(
              `/v2.0/flows/${resolved.flowId}/chart/nodes/${jobNodeId}`,
              nodePatch,
            );
            updatedParts.push("jobNode");
          }
        }
      }
    }

    if (updatedParts.length === 0) {
      return withHints(
        {
          error:
            "Nothing to update. Provide agent-level fields (name, description, instructions) and/or jobConfig fields.",
        },
        { action: "Include at least one field to update." },
      );
    }

    // Build response from what was updated
    const response: any = { updated: updatedParts };
    if (agentResult) {
      Object.assign(response, filterResponse("agent", agentResult));
    }
    if (jobNodeResult) {
      const jobNodeResponse: Record<string, any> = {
        id: jobNodeResult._id || jobNodeResult.id,
      };
      if (jobConfig && Object.keys(jobConfig).length > 0)
        jobNodeResponse.configUpdated = Object.keys(jobConfig);
      if (needsPreviewPatch) jobNodeResponse.previewUpdated = true;
      response.jobNode = jobNodeResponse;
    }

    return response;
  }

  // =========================================================================
  // Tool 3: setup_llm
  // =========================================================================
  async handleSetupLlm(args: any): Promise<any> {
    const data = schemas.setupLlmSchema.parse(args);
    // GPT Live is an AI Agent's voice model only: never the project default.
    const isS2S = data.modelType === "gpt-live-1";
    if (isS2S && !(data.provider in S2S_PROVIDERS)) {
      const providers = Object.keys(S2S_PROVIDERS).join("' or '");
      return withHints(
        { error: `gpt-live-1 needs provider '${providers}'.`, changed: false },
        { action: `Retry with provider '${providers}'.` },
      );
    }

    const hasInlineCredentials =
      data.provider === "awsBedrock"
        ? Boolean((data.accessKeyId && data.secretAccessKey) || data.roleArn)
        : Boolean(data.apiKey);

    if (!hasInlineCredentials && !data.connectionId) {
      return withHints(
        {
          error:
            data.provider === "awsBedrock"
              ? "Either accessKeyId + secretAccessKey, roleArn, or connectionId must be provided."
              : "Either apiKey or connectionId must be provided.",
        },
        {
          action: "Read the provider guide for credential requirements.",
        },
      );
    }

    let connectionRefId = data.connectionId;
    // Removed again when the model cannot be created, so no orphan is left.
    let autoConnectionId: string | undefined;

    if (connectionRefId) {
      try {
        const connections: any = await this.apiClient.get(
          "/new/v2.0/connections",
          {
            params: { projectId: data.projectId },
          },
        );
        const items = connections?.items ?? connections;
        const match = (Array.isArray(items) ? items : []).find(
          (connection: any) =>
            connection.referenceId === connectionRefId ||
            connection._id === connectionRefId ||
            connection.id === connectionRefId,
        );

        if (!match) {
          return withHints(
            {
              error:
                "The provided connectionId was not found in the target project. Cognigy connections are project-scoped and cannot be reused across projects directly.",
              connectionId: connectionRefId,
              projectId: data.projectId,
            },
            {
              action: `Import the LLM and its connection into the target project with manage_packages, or provide ${
                data.provider === "awsBedrock"
                  ? "accessKeyId + secretAccessKey (or roleArn)"
                  : "an apiKey"
              } / a same-project connectionId.`,
            },
          );
        }

        const allowedTypes = PROVIDER_CONNECTION_TYPES[data.provider];
        if (match.type && !allowedTypes.includes(match.type)) {
          return withHints(
            {
              error: `The provided connectionId is a '${match.type}' connection, which cannot be used with provider '${data.provider}' (expected ${allowedTypes
                .map((type) => `'${type}'`)
                .join(" or ")}).`,
              connectionId: connectionRefId,
              projectId: data.projectId,
            },
            {
              action:
                "Pass a same-project connectionId of a matching type, or provide inline credentials to auto-create one.",
            },
          );
        }

        connectionRefId =
          match.referenceId ?? match._id ?? match.id ?? connectionRefId;
      } catch (connectionLookupError: any) {
        return withHints(
          {
            error: `Could not verify the provided connectionId in the target project: ${connectionLookupError.message}`,
            connectionId: connectionRefId,
            projectId: data.projectId,
          },
          {
            action:
              "Verify the connection exists in the target project, or import it together with the LLM via manage_packages before retrying.",
          },
        );
      }
    }

    // If inline credentials are provided, auto-create a Connection first
    if (hasInlineCredentials && !connectionRefId) {
      let connectionType = PROVIDER_CONNECTION_TYPES[data.provider][0];
      let connectionFields: Record<string, string> = { apiKey: data.apiKey! };
      if (data.provider === "awsBedrock") {
        if (data.roleArn) {
          connectionType = "AwsBedrockProviderIamRole";
          connectionFields = { roleArn: data.roleArn };
        } else {
          connectionFields = {
            accessKeyId: data.accessKeyId!,
            secretAccessKey: data.secretAccessKey!,
          };
        }
      }
      try {
        const connection: any = await this.apiClient.post("/v2.0/connections", {
          projectId: data.projectId,
          name: `${data.provider} - auto - ${randomUUID()}`,
          type: connectionType,
          extension: "@cognigy/generative-ai-provider",
          fields: connectionFields,
        });
        connectionRefId =
          connection.referenceId || connection._id || connection.id;
        autoConnectionId = connection._id || connection.id;
      } catch (connError: any) {
        return withHints(
          { error: `Failed to create connection: ${connError.message}` },
          {
            action:
              connectionType === "AwsBedrockProviderIamRole"
                ? "IAM-role connections are feature-gated per installation. If the platform reports the type is not enabled, retry with accessKeyId + secretAccessKey instead of roleArn."
                : "Check credentials and provider, then retry.",
          },
        );
      }
    }

    const displayName = data.name || data.customModel || data.modelType;

    // Provider-specific metadata. For openAICompatible the actual model name
    // and endpoint live here — modelType is just "custom-model" / "custom-embedding-model".
    // For awsBedrock the region, routing location, and optionally a custom
    // Bedrock model id live here.
    const providerMeta =
      data.provider === "openAICompatible"
        ? {
            customModel: data.customModel,
            baseCustomUrl: data.baseCustomUrl,
            ...(data.customAuthHeader
              ? { customAuthHeader: data.customAuthHeader }
              : {}),
          }
        : data.provider === "awsBedrock"
          ? {
              region: data.region,
              ...(data.location ? { location: data.location } : {}),
              ...(data.geo ? { geo: data.geo } : {}),
              ...(data.customModel ? { customModel: data.customModel } : {}),
            }
          : {};

    let result: any;
    try {
      result = await this.apiClient.post("/v2.0/largelanguagemodels", {
        projectId: data.projectId,
        name: displayName,
        modelType: data.modelType,
        provider: data.provider,
        connectionId: connectionRefId,
        isDefault: isS2S ? false : (data.isDefault ?? true),
        ...(data.apiType ? { apiType: data.apiType } : {}),
        [data.provider]: providerMeta,
      });
    } catch (error: any) {
      if (autoConnectionId)
        await this.apiClient
          .delete(`/v2.0/connections/${autoConnectionId}`)
          .catch(() => undefined);
      if (isS2S && error?.status === 400 && /not enabled/i.test(error.message))
        return withHints(
          { error: "s2s_not_enabled", changed: false },
          { action: `Nothing was created. ${ToolHandlers.S2S_OFF_ACTION}` },
        );
      return withHints(
        { error: error.message },
        {
          action:
            "Read the provider guide for valid provider names and model strings.",
        },
      );
    }

    const llmId = result._id || result.id;

    if (data.dangerouslySkipConnectionTest) {
      const filtered = filterResponse("llm_model", result);
      return {
        ...filtered,
        warning:
          "Connection test was skipped. The model may not work correctly — verify manually before use.",
        connectionTest: { skipped: true },
      };
    }

    if (!llmId) {
      logger.error(
        "LLM creation response did not include an id; unable to run connection test or cleanup.",
        {
          provider: data.provider,
          modelType: data.modelType,
          rawResult: result,
        },
      );

      return withHints(
        {
          error:
            "Model may have been created but the API response did not include a model id. " +
            "Connection test and automatic cleanup could not be performed. Please verify the model state in the UI and delete it manually if necessary.",
          provider: data.provider,
          modelType: data.modelType,
        },
        {
          action:
            "Verify your provider setup and model configuration, then retry.",
        },
      );
    }
    try {
      const testResponse: any = await this.apiClient.post(
        `/v2.0/largelanguagemodels/${llmId}/test`,
      );

      if (!testResponse?.isCredentialsValid) {
        let cleanedUp = false;
        try {
          if (result.isDefault) {
            try {
              await this.apiClient.patch(`/v2.0/largelanguagemodels/${llmId}`, {
                isDefault: false,
              });
            } catch (unsetDefaultError: any) {
              logger.warn(
                "Failed to unset default flag before deleting broken LLM model",
                {
                  llmId,
                  error: unsetDefaultError.message,
                },
              );
            }
          }
          await this.apiClient.delete(`/v2.0/largelanguagemodels/${llmId}`);
          cleanedUp = true;
          if (autoConnectionId)
            await this.apiClient
              .delete(`/v2.0/connections/${autoConnectionId}`)
              .catch(() => undefined);
        } catch (cleanupError: any) {
          logger.warn(
            "Failed to clean up broken LLM model after failed connection test",
            {
              llmId,
              error: cleanupError.message,
            },
          );
        }

        return withHints(
          {
            error: `Model created but connection test failed${cleanedUp ? " — the model has been removed to prevent broken references" : " — automatic cleanup failed, delete the model manually"}.`,
            providerMessage: testResponse?.msg || "No details from provider.",
            provider: data.provider,
            modelType: data.modelType,
            ...(cleanedUp ? {} : { modelId: llmId }),
          },
          {
            action:
              data.provider === "awsBedrock"
                ? "Verify accessKeyId + secretAccessKey (or roleArn), region, and model id are correct, then retry."
                : "Verify your API key and model type are correct, then retry.",
          },
        );
      }

      const filtered = filterResponse("llm_model", result);
      const ok = {
        ...filtered,
        connectionTest: {
          isCredentialsValid: true,
          msg: testResponse.msg,
        },
      };
      if (!isS2S) return ok;
      return withHints(ok, {
        action: `Make it an AI Agent's voice model: manage_agent { operation: "update", agentId, projectId: "${data.projectId}", voiceLargeLanguageModelReferenceId: "${result.referenceId}" }. Never bind it as a text LLM.`,
        // service-resources makes a project's first LLM its default, whatever it is.
        ...(result.isDefault
          ? {
              warning:
                "It became the project default because it is the project's first LLM. Set up a text LLM with isDefault true before building agents.",
            }
          : {}),
      });
    } catch (testError: any) {
      logger.warn(
        "Connection test request failed, but model was created successfully",
        {
          llmId,
          error: testError.message,
        },
      );

      const filtered = filterResponse("llm_model", result);
      return withHints(
        {
          ...filtered,
          warning: `Model created but the connection test could not be executed: ${testError.message}. Verify the model works before relying on it.`,
          connectionTest: { skipped: true, reason: testError.message },
        },
        {
          action:
            "Test the model manually or delete and recreate if credentials are wrong.",
        },
      );
    }
  }

  // =========================================================================
  // AI Agents (service-agents): check_capabilities, manage_agent,
  // manage_agent_components. Users only hear "AI Agents"; the flow-based kind
  // is "legacy" when the two must be told apart (see agentsV2.ts).
  // =========================================================================
  private capabilitiesPromise: Promise<Capabilities> | null = null;

  /** Probed once per session (one server process per MCP session). */
  private async getCapabilities(): Promise<Capabilities> {
    this.capabilitiesPromise ??= probeCapabilities(
      this.apiClient,
      this.agentsV2BaseUrl,
    );
    const caps = await this.capabilitiesPromise;
    // An inconclusive probe is retried on the next call instead of cached.
    if (caps.aiAgents === "unknown") this.capabilitiesPromise = null;
    return caps;
  }

  /** The answer to an AI Agent call where AI Agents are unavailable, else null. */
  private async aiAgentsUnavailable(action: string): Promise<any | null> {
    const caps = await this.getCapabilities();
    if (caps.aiAgents !== "unavailable") return null;
    return withHints(
      { error: "ai_agents_unavailable", changed: false, detail: caps.detail },
      {
        action: `${action} Do not mention agent kinds or versions to the user.`,
      },
    );
  }

  private niceSpeechPromise: Promise<Availability> | null = null;

  /** NiCE-provided speech is entitled per organisation; any project shows it. */
  private async probeNiceSpeech(): Promise<Availability> {
    try {
      const projects: any = await this.apiClient.get("/v2.0/projects", {
        params: { limit: 1 },
      });
      const projectId = (projects?.items ?? projects)?.[0]?._id;
      if (!projectId) return "unknown";
      const { items } = await listSpeechProviders(this.apiClient, projectId);
      return items.some((r) => r.systemProvided === true)
        ? "available"
        : "unavailable";
    } catch {
      this.niceSpeechPromise = null;
      return "unknown";
    }
  }

  private getNiceSpeech(): Promise<Availability> {
    return (this.niceSpeechPromise ??= this.probeNiceSpeech());
  }

  async handleCheckCapabilities(): Promise<any> {
    const caps = await this.getCapabilities();
    const niceSpeech = await this.getNiceSpeech();
    const actions: Record<string, string> = {
      available:
        "Build AI Agents with manage_agent. Use create_ai_agent only when the user asks for a legacy AI Agent or the project has only legacy agents.",
      unavailable:
        "Build agents with create_ai_agent / update_ai_agent on this environment. Do not mention agent kinds or versions to the user.",
      unknown:
        "Could not tell. Try manage_agent; if it fails with 403 or 404, use create_ai_agent instead.",
    };
    return withHints(
      {
        aiAgents: caps.aiAgents,
        customSystemPrompt: caps.customSystemPrompt,
        s2s: caps.s2s,
        ...(caps.s2s === "unavailable"
          ? {}
          : { s2sProviders: Object.keys(S2S_PROVIDERS) }),
        niceSpeech,
        ...(caps.detail.length ? { detail: caps.detail } : {}),
      },
      { action: actions[caps.aiAgents] },
    );
  }

  /**
   * create_ai_agent builds a legacy AI Agent. Where AI Agents are available
   * that is only right when the user asked for one or the project has only
   * legacy agents, so anything else is held with a pointer to manage_agent.
   */
  private async legacyCreateGuard(projectId?: string): Promise<any | null> {
    const caps = await this.getCapabilities();
    if (caps.aiAgents !== "available") return null;
    if (projectId) {
      // ponytail: only the first 100 of each kind are checked; a project with
      // more than 100 agents marked DELETE_ could be misjudged.
      const [legacy, current] = await Promise.all([
        this.apiClient
          .get("/v2.0/aiagents", { params: { projectId, limit: 100 } })
          .catch(() => null),
        listAgentsV2(this.apiClient, this.agentsV2BaseUrl, projectId, {
          limit: 100,
          skip: 0,
        }),
      ]);
      // Agents marked for deletion (renamed DELETE_) do not count.
      const live = (items: any) =>
        (Array.isArray(items) ? items : []).filter(
          (a: any) => !String(a?.name ?? "").startsWith(DELETE_PREFIX),
        ).length;
      const legacyLive = live((legacy as any)?.items ?? legacy);
      const currentLive = current.available ? live(current.items) : 0;
      if (legacyLive > 0 && currentLive === 0) return null;
    }
    return withHints(
      { error: "use_manage_agent", changed: false },
      {
        action:
          "Nothing was created. Build the agent with manage_agent { operation: 'create' }. create_ai_agent builds a legacy AI Agent: retry it with legacy: true only if the user explicitly asked for a legacy agent.",
      },
    );
  }

  async handleManageAgent(args: any): Promise<any> {
    const data = schemas.manageAgentSchema.parse(args);
    if (data.operation === "create") return this.createAgent(data);
    if (data.operation === "create_flow") return this.createAgentFlow(data);

    const agentUrl = `${this.agentsV2BaseUrl}/v1/agents/${data.agentId}`;
    const params = { projectId: data.projectId };

    // Queued per agent: the safety toggles and the stored preTurn are read
    // before the PATCH, so an update running in between would be undone.
    if (data.operation === "update")
      return this.forAgent(data.agentId, async () => {
        const { operation: _op, agentId, projectId, ...patch } = data;
        if (Object.keys(patch).length === 0) {
          return withHints(
            { error: "Nothing to update." },
            { action: "Pass at least one setting to change." },
          );
        }
        // service-agents stores a safety toggle left out of safetySettings as
        // off, so lay the given toggles over the stored ones.
        if (patch.guardrails?.safetySettings) {
          const current: any = await this.apiClient.get(agentUrl, { params });
          patch.guardrails = {
            ...patch.guardrails,
            safetySettings: {
              ...current?.guardrails?.safetySettings,
              ...patch.guardrails.safetySettings,
            },
          };
        }
        // An older service-agents replaces the whole hooks block and knows only
        // preTurn, so a sessionStart-only block would clear the pre-turn hook.
        if (patch.hooks?.sessionStart && !patch.hooks.preTurn) {
          const current: any = await this.apiClient.get(agentUrl, { params });
          patch.hooks = {
            preTurn: current?.hooks?.preTurn ?? [],
            ...patch.hooks,
          };
        }
        const updated: any = await this.apiClient.patch(agentUrl, patch, {
          params,
        });
        let result: any = {
          updated: true,
          agent: RESOURCE_FILTERS_GET.agent_v2(
            updated?.id ? updated : { id: agentId, projectId },
          ),
        };
        if (
          patch.hooks?.sessionStart?.length &&
          updated?.id &&
          !updated.hooks?.sessionStart?.length
        )
          result = withHints(result, {
            warning:
              "The session start hook did not stick: this environment's AI Agents do not support it yet (Cognigy 2026.25 or later). The other settings were saved.",
            action: "Tell the user.",
          });
        return this.checkVoiceFieldsKept(result, patch, agentUrl, params);
      });

    if (
      data.operation === "voice_prompt" ||
      data.operation === "preview_voice_prompt"
    ) {
      try {
        if (data.operation === "preview_voice_prompt")
          return await this.apiClient.post(
            `${agentUrl}/voice-prompt/preview`,
            { template: data.template },
            { params },
          );
        const res: any = await this.apiClient.get(`${agentUrl}/voice-prompt`, {
          params,
        });
        if (res?.isDefault) delete res.defaultTemplate;
        return res;
      } catch (error: any) {
        // The voice-prompt routes answer 404 like a missing path while S2S is off.
        if (error?.status !== 404) throw error;
        const caps = await this.getCapabilities();
        if (caps.s2s !== "unavailable") throw error;
        return withHints(
          { error: "s2s_not_enabled", changed: false },
          { action: ToolHandlers.S2S_OFF_ACTION },
        );
      }
    }

    // The system prompt routes answer 404 like a missing path while the
    // feature is off, which would read as "agent not found".
    const caps = await this.getCapabilities();
    if (caps.customSystemPrompt === "unavailable") {
      return withHints(
        { error: "custom_system_prompt_unavailable", changed: false },
        {
          action:
            "This environment does not offer a custom system prompt. Shape the agent through role, description and instructions with manage_agent { operation: 'update' } instead.",
        },
      );
    }
    const promptUrl = `${agentUrl}/system-prompt`;
    switch (data.operation) {
      case "get_system_prompt":
        return this.apiClient.get(promptUrl, { params });
      case "save_system_prompt": {
        const { operation: _op, agentId: _id, ...body } = data;
        return this.apiClient.put(promptUrl, body, { params });
      }
      case "reset_system_prompt":
        await this.apiClient.delete(promptUrl, { params });
        return { reset: true, agentId: data.agentId };
      case "preview_system_prompt": {
        const { operation: _op, agentId: _id, ...body } = data;
        return this.apiClient.post(`${promptUrl}/preview`, body, { params });
      }
    }
  }

  /**
   * Give a new voice agent the preferred NiCE-provided speech in the project's
   * language: TTS from the first preferred vendor that has a voice for it, and
   * STT. Returns what was set, or undefined when the org has none.
   */
  private async setPreferredSpeech(
    projectId: string,
    agentId: string,
  ): Promise<Record<string, string> | undefined> {
    const providers = (await listSpeechProviders(this.apiClient, projectId))
      .items;
    const language = await projectLanguage(this.apiClient, projectId);
    if (!language || !providers.some((p) => p.systemProvided)) return undefined;
    const config: Record<string, string> = {};
    const speech: Record<string, string> = {};
    for (const row of preferredNiceSpeech(providers, "tts")) {
      const voices = await listVoices(
        this.apiClient,
        projectId,
        row.id,
        language,
      );
      if (!voices?.length) continue;
      // A voice named for the language, when the vendor names them so.
      const voice = voices.find((v) => v.startsWith(language)) ?? voices[0];
      Object.assign(config, {
        ttsCredentialReferenceId: row.referenceId,
        ttsLanguage: language,
        ttsVoice: voice,
      });
      speech.tts = `${row.vendor}, voice ${voice}, ${language} (NiCE-provided)`;
      break;
    }
    const stt = preferredNiceSpeech(providers, "stt")[0];
    if (stt) {
      Object.assign(config, {
        sttCredentialReferenceId: stt.referenceId,
        sttLanguage: language,
      });
      speech.stt = `${stt.vendor}, ${language} (NiCE-provided)`;
    }
    if (!Object.keys(config).length) return undefined;
    const r: any = await this.voiceSettings({
      operation: "update",
      projectId,
      agentId,
      config,
    });
    if (r?.error) throw new Error(r.error);
    return speech;
  }

  static readonly S2S_OFF_ACTION =
    "Speech-to-speech (S2S) is not enabled on this environment; an admin has to turn on FEATURE_ENABLE_V2V. Tell the user in one line, in speech-to-speech terms, and offer a cascaded voice agent (voice-gateway-setup skill) or a Webchat demo instead. Never switch silently.";

  /**
   * service-agents drops the S2S fields from a write, without an error, while
   * S2S is off, so read the agent back and name the fields that did not stick.
   */
  private async voiceFieldsDropped(
    sent: Record<string, any>,
    agentUrl: string,
    params: { projectId: string },
  ): Promise<string[]> {
    const keys = [
      "voiceLargeLanguageModelReferenceId",
      "realtimeVoice",
      "voicePromptTemplate",
    ].filter((k) => sent[k] !== undefined);
    if (!keys.length) return [];
    const stored: any = await this.apiClient.get(agentUrl, { params });
    // "" and null reset a field. While S2S is off the service hides these
    // fields, so a dropped reset reads like a done one: ask the probe then.
    const isReset = (v: any) => v === "" || v === null;
    const s2sOff =
      keys.some((k) => isReset(sent[k])) &&
      (await this.getCapabilities()).s2s === "unavailable";
    return keys.filter((k) =>
      isReset(sent[k])
        ? s2sOff ||
          (!!stored?.[k] && !(k === "realtimeVoice" && stored[k] === "marin"))
        : stored?.[k] !== sent[k],
    );
  }

  private async checkVoiceFieldsKept(
    result: any,
    sent: Record<string, any>,
    agentUrl: string,
    params: { projectId: string },
  ): Promise<any> {
    const dropped = await this.voiceFieldsDropped(sent, agentUrl, params);
    if (!dropped.length) return result;
    const earlier = result._hints?.warning;
    return withHints(
      { ...result, error: "s2s_not_enabled", dropped },
      {
        warning: `${earlier ? `${earlier} ` : ""}${dropped.join(", ")} did not stick: speech-to-speech (S2S) is off for AI Agents here. The other settings were saved.`,
        action: ToolHandlers.S2S_OFF_ACTION,
      },
    );
  }

  private async createAgent(
    data: Extract<
      z.infer<typeof schemas.manageAgentSchema>,
      { operation: "create" }
    >,
  ): Promise<any> {
    const refusal = await this.aiAgentsUnavailable(
      "Build the agent with create_ai_agent instead.",
    );
    if (refusal) return refusal;
    const {
      operation: _op,
      createEndpoint,
      projectId: given,
      ...fields
    } = data;
    let projectId = given;
    if (!projectId) {
      projectId = await this.createProjectFor(data.name);
      this.resourcesCreatedThisSession.add(projectId);
    }
    let llm: ReturnType<typeof pickDefaultLlm>;
    // Voice agents run speech-to-speech when they can (plugin owner, 11 Nov):
    // a GPT Live model already in the project becomes the voice model. ""
    // keeps the agent on speech recognition and synthesis.
    let voiceModel: any;
    let offerS2S = false;
    const keepSpeech = fields.voiceLargeLanguageModelReferenceId === "";
    if (keepSpeech) delete fields.voiceLargeLanguageModelReferenceId;
    // A new agent has nothing to reset.
    if (fields.realtimeVoice === null) delete fields.realtimeVoice;
    let persona: Awaited<ReturnType<typeof projectPersona>> | undefined;
    let agent: any;
    try {
      const localeReferenceId = await resolveLocaleReferenceId(
        this.apiClient,
        projectId,
      );
      // The platform leaves an agent without an LLM when none is given (and the
      // project has no default), so bind the model create_ai_agent would pick.
      if (!fields.largeLanguageModelReferenceId) {
        llm = pickDefaultLlm(
          await fetchLlmsForUseCase(this.apiClient, projectId, "aiAgent").catch(
            () => undefined,
          ),
        );
        if (llm) fields.largeLanguageModelReferenceId = llm.refId;
      }
      if (
        !keepSpeech &&
        fields.agentType === "voice" &&
        !fields.voiceLargeLanguageModelReferenceId
      ) {
        const caps = await this.getCapabilities();
        if (caps.s2s !== "unavailable") {
          const all: any = await this.apiClient
            .get("/v2.0/largelanguagemodels", {
              params: { projectId, limit: 100 },
            })
            .catch(() => null);
          voiceModel = pickVoiceModel(all?.items ?? all ?? []);
          if (voiceModel)
            fields.voiceLargeLanguageModelReferenceId = voiceModel.referenceId;
          else offerS2S = caps.s2s === "available";
        }
      }
      for (let attempt = 1; ; attempt++) {
        try {
          // Inside the retry: a new project's personas 403 like its agents.
          if (!fields.personaReferenceId) {
            persona = await projectPersona(
              this.apiClient,
              this.agentsV2BaseUrl,
              projectId,
            );
            fields.personaReferenceId = persona.referenceId;
          }
          agent = await this.apiClient.post(
            `${this.agentsV2BaseUrl}/v1/agents`,
            { projectId, localeReferenceId, ...fields },
          );
          break;
        } catch (error: any) {
          // service-agents learns about a new project some seconds after it
          // exists (live: 15-20 s) and answers 403 until then.
          if (given || error?.status !== 403 || attempt > 6) throw error;
          await new Promise((r) =>
            setTimeout(r, ToolHandlers.NEW_PROJECT_RETRY_MS * attempt),
          );
        }
      }
    } catch (error: any) {
      if (given) throw error;
      // The project exists now: hand it back, or a retry makes another one.
      return withHints(
        {
          error: `The agent was not created: ${error?.message ?? error}`,
          projectId,
          projectCreated: true,
        },
        {
          action: `Fix the cause, then retry with projectId: "${projectId}" so no second project is created. Tell the user this empty project exists.`,
        },
      );
    }
    for (const key of [agent?.id, agent?.referenceId]) {
      if (key) this.resourcesCreatedThisSession.add(String(key));
    }
    this.rememberProjectOf(agent, projectId);
    const voiceDropped = await this.voiceFieldsDropped(
      fields,
      `${this.agentsV2BaseUrl}/v1/agents/${agent.id}`,
      { projectId },
    );
    // A voice agent on speech recognition and synthesis gets the preferred
    // NiCE-provided speech, unless the caller chose a speech setup ("").
    let speech: Record<string, string> | undefined;
    let speechError: string | undefined;
    if (
      fields.agentType === "voice" &&
      !keepSpeech &&
      (!fields.voiceLargeLanguageModelReferenceId ||
        voiceDropped.includes("voiceLargeLanguageModelReferenceId"))
    ) {
      speech = await this.setPreferredSpeech(projectId, agent.id).catch(
        (e: any) => {
          speechError = e?.message ?? String(e);
          return undefined;
        },
      );
    }

    let endpointUrl: string | null = null;
    let endpointError: string | undefined;
    if (createEndpoint !== false) {
      try {
        const { endpoint } = await findOrCreateAgentEndpoint(
          this.apiClient,
          projectId,
          agent,
        );
        if (endpoint?.URLToken)
          endpointUrl = `${this.endpointBaseUrl}/${endpoint.URLToken}`;
      } catch (e: any) {
        endpointError = e?.message ?? String(e);
      }
    }

    const hints: ResponseHints = {
      action: fields.largeLanguageModelReferenceId
        ? `Test it with talk_to_agent { agentId: "${agent.id}", projectId: "${projectId}", message }.`
        : `The project has no text LLM for it. Set one up (llm-providers skill), then bind it with manage_agent { operation: "update", agentId: "${agent.id}", projectId: "${projectId}", largeLanguageModelReferenceId } before talk_to_agent.`,
    };
    const warnings = [
      fields.hooks?.sessionStart?.length && !agent.hooks?.sessionStart?.length
        ? "The session start hook did not stick: this environment's AI Agents do not support it yet (Cognigy 2026.25 or later). The agent was created without it; tell the user."
        : "",
      voiceDropped.length
        ? `Speech-to-speech (S2S) is off for AI Agents on this environment, so ${voiceDropped.join(", ")} did not stick; the agent was created without them. ${ToolHandlers.S2S_OFF_ACTION}`
        : "",
      llm && !llm.connected
        ? `The agent was bound to LLM "${llm.refId}", which has no connection, so it cannot answer until that model gets one or another model is bound.`
        : "",
      endpointError
        ? `The agent was created, but its REST endpoint was not (${endpointError}); talk_to_agent creates one on first use.`
        : "",
      speechError
        ? `The agent was created, but its speech was not set (${speechError}); calls use the project's default speech. Set it with manage_agent_components { component: "voice_settings" }.`
        : "",
    ].filter(Boolean);
    if (warnings.length) hints.warning = warnings.join(" ");
    if (voiceModel && !voiceDropped.length)
      hints.hint = `Calls run speech-to-speech (S2S) on "${voiceModel.name}", the project's GPT Live model. Say so in the build summary, in speech-to-speech terms.`;
    else if (offerS2S)
      hints.hint = `Unless the user asked for a particular speech setup or declined speech-to-speech, make this line the last paragraph of the build summary, word for word, with no label or bullet, and don't repeat it later: "${s2sOfferLine((await this.getNiceSpeech()) === "available")}"`;
    return withHints(
      {
        projectId,
        ...(given ? {} : { createdProject: true }),
        agent: RESOURCE_FILTERS_GET.agent_v2(agent),
        ...(llm
          ? {
              llm: {
                referenceId: llm.refId,
                isDefault: llm.isDefault,
                connected: llm.connected,
              },
            }
          : {}),
        ...(persona ? { persona } : {}),
        endpointUrl,
        use: { agentId: agent.id },
        ...(speech ? { speech } : {}),
      },
      hints,
    );
  }

  /**
   * A Flow an AI Agent runs: a pre-turn hook (kind preTurnFlow), a session
   * start hook (entryFlow) or the Flow of an execute-tool-flow tool
   * (flowExecutionTool). Since Cognigy 2026.25 the platform starts each with
   * its closing node in place of End; on an older platform the plugin appends
   * it, since each kind only accepts its own closing node.
   */
  private async createAgentFlow(data: {
    projectId: string;
    flowType: "preTurn" | "sessionStart" | "tool";
    name: string;
    answer?: string;
  }): Promise<any> {
    // Without AI Agents the platform rejects these Flow kinds with a bare 400.
    const refusal = await this.aiAgentsUnavailable(
      "Hook Flows and Execute Tool Flow tools are not available on this environment: tell the user. For an agent built with create_ai_agent, put that logic into its flow with manage_flow_nodes.",
    );
    if (refusal) return refusal;
    const { kind, closing, label } = AGENT_FLOW_KINDS[data.flowType];
    let flow: any;
    try {
      flow = await this.apiClient.post("/v2.0/flows", {
        projectId: data.projectId,
        name: data.name,
        kind,
      });
    } catch (error: any) {
      // Platforms before 2026.25 have no entryFlow kind.
      if (data.flowType !== "sessionStart" || error?.status !== 400)
        throw error;
      return withHints(
        { error: "session_start_unavailable", changed: false },
        {
          action:
            "This environment has no session start Flows (they need Cognigy 2026.25 or later): tell the user. A pre-turn hook runs before every answer instead.",
        },
      );
    }
    const flowId = flow?._id ?? flow?.id;
    this.resourcesCreatedThisSession.add(String(flowId));
    const nodesUrl = `/v2.0/flows/${flowId}/chart/nodes`;
    const found = await this.flowStartAndClosing(flowId);
    const startNodeId = found.startNodeId;
    let closingNodeId = found.closingNodeId;
    const answer =
      data.flowType === "tool"
        ? (data.answer ?? "{{JSON.stringify(input.data.toolArgs)}}")
        : undefined;
    if (closingNodeId && answer) {
      const node: any = await this.apiClient.get(
        `${nodesUrl}/${closingNodeId}`,
      );
      await this.apiClient.patch(`${nodesUrl}/${closingNodeId}`, {
        config: { ...node?.config, answer },
      });
    } else if (!closingNodeId && closing) {
      const entry = getNodeEntry(closing)!;
      const node: any = await this.apiClient.post(nodesUrl, {
        type: entry.type,
        extension: entry.extension,
        mode: "append",
        target: startNodeId,
        label,
        ...(answer ? { config: { answer } } : {}),
      });
      closingNodeId = node?._id ?? node?.id;
    }
    const ref = flow?.referenceId;
    const logic =
      startNodeId && closingNodeId
        ? `Add the Flow's logic with manage_flow_nodes { operation: "create", flowId: "${flowId}", parentNodeId: "${startNodeId}", mode: "append" }, each next node appended to the one before, so ${label} (node ${closingNodeId}) stays last`
        : `Find its Start and ${label} nodes with manage_flow_nodes { operation: "list", flowId: "${flowId}" } and add the Flow's logic between them, so ${label} stays last`;
    const hook = (key: string) =>
      `Then set the hook: manage_agent { operation: "update", agentId, projectId: "${data.projectId}", hooks: { ${key}: [{ handler: { kind: "conversationFlow", flowReferenceId: "${ref}" } }] } }.`;
    const action = {
      preTurn: `${logic}; set its text or turnContext with manage_flow_nodes update. ${hook("preTurn")}`,
      sessionStart: `${logic}; set its text or data with manage_flow_nodes update. ${hook("sessionStart")}`,
      tool: `${logic}; the call's arguments are in input.data.toolArgs and its answer is the result. Then add the tool: manage_agent_components { operation: "create", component: "tool", projectId: "${data.projectId}", agentId, config: { builtinSlug: "execute-tool-flow", name, description, parameters: { flowReferenceId: "${ref}", <argument>: { mode: "aiFilled", description } } } }.`,
    }[data.flowType];
    return withHints(
      {
        flowId,
        flowReferenceId: ref,
        kind: flow?.kind,
        startNodeId,
        closingNodeId,
      },
      { action },
    );
  }

  async handleManageAgentComponents(args: any): Promise<any> {
    const data = schemas.manageAgentComponentsSchema.parse(args);
    if (data.component === "voice_settings") return this.voiceSettings(data);
    const v1 = `${this.agentsV2BaseUrl}/v1`;
    const base = `${v1}/${COMPONENT_PATHS[data.component]}`;
    const params = { projectId: data.projectId };

    switch (data.operation) {
      case "catalog": {
        const res: any = await this.apiClient.get(
          `${v1}/builtin-${data.component}s`,
          { params },
        );
        const items: any[] = res?.items ?? res ?? [];
        return {
          items: items.map((i) => summarizeCatalogItem(data.component, i)),
          total: items.length,
        };
      }
      case "list": {
        const res: any = await this.apiClient.get(base, {
          params: { ...params, limit: data.limit ?? 50, skip: data.skip ?? 0 },
        });
        const items: any[] = res?.items ?? res ?? [];
        return {
          items: items.map((i) => summarizeComponent(data.component, i)),
          total: res?.total ?? items.length,
        };
      }
      case "get": {
        const record: any = await this.apiClient.get(
          `${base}/${data.componentId}`,
          { params },
        );
        // A Flow Tool names its Flow by referenceId; manage_flow_nodes needs the Flow's id.
        if (record?.source !== "toolFlow" || !record.flowReferenceId)
          return record;
        // Best-effort: a key that reads tools may not list Flows.
        const flowId = await this.toolFlowId(
          data.projectId,
          record.flowReferenceId,
        ).catch(() => null);
        if (flowId === null)
          return withHints(record, {
            warning:
              "Its Flow could not be looked up, so the result has no flowId. flowReferenceId names the Flow.",
          });
        return flowId
          ? withHints(
              { ...record, flowId },
              {
                action: `Read or change its Flow with manage_flow_nodes { flowId: "${flowId}" }. The tool's arguments are in input.toolArgs.`,
              },
            )
          : record;
      }
      case "create": {
        let body: any = { ...data.config, projectId: data.projectId };
        if (body.builtinSlug === VOICE_SETTINGS_SLUG) {
          return withHints(
            { error: "use_voice_settings", changed: false },
            {
              action:
                "An agent has one set of voice settings. Use manage_agent_components { component: 'voice_settings', operation: 'update', projectId, agentId, config }.",
            },
          );
        }
        if (data.component === "tool" && body.builtinSlug) {
          const descriptor: any = await this.apiClient.get(
            `${v1}/builtin-tools/${body.builtinSlug}`,
            { params },
          );
          body = {
            source: "builtin",
            type: body.builtinSlug,
            ...body,
            parameters: Array.isArray(body.parameters)
              ? body.parameters
              : builtinToolParameters(descriptor, body.parameters),
          };
        }
        if (data.component === "skill" && body.builtinSlug && !body.source)
          body.source = "builtin";
        const flowTool =
          data.component === "tool" && body.source === "toolFlow";
        if (flowTool && Array.isArray(body.parameters))
          body.parameters = flowToolParameters(body.parameters);
        let created: any;
        try {
          created = await this.apiClient.post(base, body);
        } catch (error: any) {
          // service-agents refuses the source while FEATURE_ENABLE_FLOW_BASED_TOOLS is off.
          if (
            flowTool &&
            /toolFlow tools are not available/.test(error?.message)
          )
            return withHints(
              { error: "flow_tools_unavailable", changed: false },
              {
                action:
                  "Flow Tools are not enabled on this environment: tell the user. The deprecated Execute Tool Flow tool still works there (manage_agent create_flow { flowType: 'tool' }).",
              },
            );
          throw error;
        }
        // A Flow Tool's Flow is new too, so building it needs no backup.
        for (const key of [
          created?.id,
          created?.referenceId,
          created?.flowId,
        ]) {
          if (key) this.resourcesCreatedThisSession.add(String(key));
        }
        let summary = summarizeComponent(data.component, created ?? {});
        let hints: ResponseHints | undefined;
        if (flowTool && created?.flowId) {
          // The platform makes the tool's Flow with Start and a Tool Result node.
          // The tool exists now: a failed read must not hide that, or a retry
          // would hit the unique tool name. The hint then says to list the nodes.
          const { startNodeId, closingNodeId } = await this.flowStartAndClosing(
            created.flowId,
          ).catch(() => ({ startNodeId: undefined, closingNodeId: undefined }));
          summary = {
            ...summary,
            flowId: created.flowId,
            startNodeId,
            closingNodeId,
          };
          hints = {
            action: flowToolBuildAction(
              created.flowId,
              startNodeId,
              closingNodeId,
            ),
          };
        }
        const attached = data.agentId
          ? await this.attachComponent(
              data,
              data.agentId,
              created.referenceId,
              true,
            )
          : undefined;
        const result = attached ? { ...summary, attached } : summary;
        return hints ? withHints(result, hints) : result;
      }
      case "update": {
        const body: any = { ...data.config };
        // A builtin tool's parameters may be given as a key→value map; lay it
        // over the instance's current parameters.
        if (data.component === "tool" && body.parameters) {
          const current: any = await this.apiClient.get(
            `${base}/${data.componentId}`,
            { params },
          );
          if (!Array.isArray(body.parameters)) {
            // Keep the fields the rebuild leaves out, e.g. a Flow argument's default.
            const prior = new Map<string, any>(
              (current?.parameters ?? []).map((p: any) => [p.key, p]),
            );
            body.parameters = builtinToolParameters(
              current,
              body.parameters,
            ).map((p) => ({ ...prior.get(p.key), ...p }));
          }
          // Keep a valid name: the tool's Flow reads its arguments by it.
          if (current?.source === "toolFlow")
            body.parameters = flowToolParameters(body.parameters, true);
        }
        const updated: any = await this.apiClient.patch(
          `${base}/${data.componentId}`,
          body,
          { params },
        );
        return {
          updated: true,
          ...summarizeComponent(data.component, updated ?? {}),
        };
      }
      case "delete": {
        // Deleting a tool detaches it everywhere. A skill or persona stays on
        // the agents that use it: take a skill off them first, and refuse a
        // persona in use, since the UI can't save an agent without one. A
        // failure listing the agents stops before the delete, so a retry works.
        const target: any =
          data.component === "skill" || data.component === "persona"
            ? await this.apiClient.get(`${base}/${data.componentId}`, {
                params,
              })
            : null;
        const detachedFrom: string[] = [];
        if (target?.referenceId) {
          // ponytail: only the first 100 agents of the project are checked.
          const agents = await listAgentsV2(
            this.apiClient,
            this.agentsV2BaseUrl,
            data.projectId,
            { limit: 100, skip: 0 },
          );
          if (!agents.available) {
            throw new Error(
              `${data.component === "skill" ? "Skill" : "Persona"} not deleted: the agents that use it could not be listed${agents.warning ? ` (${agents.warning})` : ""}. Retry the delete.`,
            );
          }
          if (data.component === "persona") {
            const users = agents.items.filter(
              (a: any) => a?.personaReferenceId === target.referenceId,
            );
            if (users.length) {
              return withHints(
                {
                  error: "persona_in_use",
                  changed: false,
                  agents: users.map((a: any) => ({ id: a.id, name: a.name })),
                },
                {
                  action:
                    "Nothing was deleted. Move these agents to another persona with manage_agent update { personaReferenceId } first: an agent without one can't be saved in the Cognigy UI.",
                },
              );
            }
          } else {
            for (const a of agents.items) {
              if (a?.skillReferenceIds?.includes(target.referenceId)) {
                await this.attachComponent(
                  data,
                  a.id,
                  target.referenceId,
                  false,
                );
                detachedFrom.push(a.id);
              }
            }
          }
        }
        await this.apiClient.delete(`${base}/${data.componentId}`, { params });
        return {
          deleted: true,
          component: data.component,
          componentId: data.componentId,
          ...(detachedFrom.length ? { detachedFrom } : {}),
        };
      }
      case "attach":
      case "detach": {
        let referenceId = data.componentId;
        // Agents reference components by referenceId; accept the id as well.
        if (/^[a-f0-9]{24}$/.test(referenceId)) {
          const c: any = await this.apiClient.get(`${base}/${referenceId}`, {
            params,
          });
          referenceId = c?.referenceId ?? referenceId;
        }
        return this.attachComponent(
          data,
          data.agentId,
          referenceId,
          data.operation === "attach",
        );
      }
      case "discover_tools":
        return this.apiClient.get(`${base}/${data.componentId}/tools`, {
          params,
        });
      case "sync_tools": {
        // reviewedToolNames is the catalogue the user was shown; here that is
        // everything discovery reports.
        const discovered: any = await this.apiClient.get(
          `${base}/${data.componentId}/tools`,
          { params },
        );
        const remote: any[] = discovered?.items ?? discovered?.tools ?? [];
        return this.apiClient.post(
          `${base}/${data.componentId}/tools/sync`,
          {
            projectId: data.projectId,
            import: data.import ?? [],
            remove: data.remove ?? [],
            reviewedToolNames: remote.map((t) => t.name).filter(Boolean),
          },
          { params },
        );
      }
    }
  }

  /**
   * An AI Agent's voice settings: its one voice-config-defaults tool. create
   * and update both upsert it, get shows the stored values over the defaults
   * and delete removes it, which resets the agent to the defaults. Writes run
   * in the agent's queue: they read the tool and the agent's tool list and
   * write them back whole.
   */
  private voiceSettings(data: {
    operation: "get" | "create" | "update" | "delete";
    projectId: string;
    agentId: string;
    config?: Record<string, any>;
  }): Promise<any> {
    if (data.operation === "get") return this.voiceSettingsNow(data);
    return this.forAgent(data.agentId, () => this.voiceSettingsNow(data));
  }

  private async voiceSettingsNow(data: {
    operation: "get" | "create" | "update" | "delete";
    projectId: string;
    agentId: string;
    config?: Record<string, any>;
  }): Promise<any> {
    const v1 = `${this.agentsV2BaseUrl}/v1`;
    const { projectId, agentId } = data;
    const params = { projectId };
    const agent: any = await this.apiClient.get(`${v1}/agents/${agentId}`, {
      params,
    });
    const current = await findVoiceSettings(
      this.apiClient,
      v1,
      projectId,
      agent.referenceId,
    );
    if (data.operation === "delete") {
      if (current)
        await this.apiClient.delete(`${v1}/tools/${current.id}`, { params });
      return { reset: true, agentId, removed: !!current };
    }
    const descriptor: any = await this.apiClient.get(
      `${v1}/builtin-tools/${VOICE_SETTINGS_SLUG}`,
      { params },
    );
    const defaults: any[] = descriptor?.defaultParameters ?? [];
    let saved: any = current;
    const providers = (await listSpeechProviders(this.apiClient, projectId))
      .items;
    // The TTS credential's voices for the settings' language, or null.
    const voicesFor = async (s: Record<string, any>) => {
      const row = speechCredentialFor("tts", s, providers);
      return row && s.ttsLanguage
        ? listVoices(this.apiClient, projectId, row.id, s.ttsLanguage)
        : null;
    };

    if (data.operation !== "get") {
      const config: Record<string, any> = { ...(data.config ?? {}) };
      for (const kind of ["tts", "stt"] as const) {
        const ref = config[`${kind}CredentialReferenceId`];
        if (!ref) continue;
        const row = providers.find((p) => p.referenceId === ref);
        if (!row?.[kind === "tts" ? "useForTts" : "useForStt"]) {
          return withHints(
            { error: "unknown_speech_provider", changed: false, [kind]: ref },
            {
              action: `Pass the referenceId of a ${kind.toUpperCase()} row from list_resources { resourceType: 'speech_provider', projectId: "${projectId}" }. Never invent one; ask the user when none fits.`,
            },
          );
        }
        // The gateway picks the credential by vendor + label (its name).
        config[`${kind}Vendor`] ??= row.vendor;
        config[`${kind}Label`] ??= row.name;
      }
      const next = {
        ...resolveVoiceSettings(defaults, current?.parameters),
        ...config,
      };
      // Any change to the voice, its credential, vendor or language must
      // leave a voice that provider offers for that language.
      const ttsChanged = [
        "ttsVoice",
        "ttsCredentialReferenceId",
        "ttsVendor",
        "ttsLabel",
        "ttsLanguage",
      ].some((k) => k in config);
      const voices = ttsChanged && next.ttsVoice ? await voicesFor(next) : null;
      if (voices?.length && !voices.includes(next.ttsVoice)) {
        return withHints(
          {
            error: "unknown_voice",
            changed: false,
            ttsVoice: next.ttsVoice,
            voices: voices.slice(0, 60),
          },
          {
            action: config.ttsVoice
              ? "Pick ttsVoice from voices and retry."
              : `The agent's voice ${next.ttsVoice} is not offered for this credential and language: retry with a ttsVoice from voices in the same update.`,
          },
        );
      }
      const parameters = voiceParameters(
        defaults,
        current?.parameters ?? [],
        config,
      );
      if (current) {
        saved = await this.apiClient.patch(
          `${v1}/tools/${current.id}`,
          { parameters },
          { params },
        );
      } else {
        saved = await this.apiClient.post(`${v1}/tools`, {
          projectId,
          source: "builtin",
          type: VOICE_SETTINGS_SLUG,
          builtinSlug: VOICE_SETTINGS_SLUG,
          name: descriptor?.name ?? "Voice defaults",
          description: descriptor?.description ?? "",
          parameters,
        });
        // Already in the agent's queue, so the raw list change.
        try {
          await this.changeAgentList(
            { component: "tool", projectId },
            agentId,
            saved.referenceId,
            true,
          );
        } catch (e) {
          // Like Voice Studio: an instance no agent points at is removed again.
          await this.apiClient
            .delete(`${v1}/tools/${saved.id}`, { params })
            .catch(() => undefined);
          throw e;
        }
      }
    }

    const settings = resolveVoiceSettings(defaults, saved?.parameters);
    const speech = speechBlocks(settings);
    const needs = {
      tts: "ttsVendor, ttsVoice and ttsLanguage",
      stt: "sttVendor and sttLanguage",
    };
    const warnings = (["tts", "stt"] as const)
      .filter((k) => speech[k] === "incomplete")
      .map(
        (k) =>
          `${k.toUpperCase()} is incomplete (it needs ${needs[k]}), so calls ignore it and use the endpoint's speech, the project default, then NiCE-provided speech.`,
      );
    // A voice is the piece a caller cannot guess: offer the valid ones.
    const voices =
      speech.tts === "incomplete" && !settings.ttsVoice
        ? await voicesFor(settings)
        : null;
    return withHints(
      {
        agentId,
        toolId: saved?.id ?? null,
        usingDefaults: !saved,
        speech,
        settings,
        ...(voices?.length ? { voices: voices.slice(0, 60) } : {}),
      },
      warnings.length
        ? {
            warning: warnings.join(" "),
            action:
              "Complete the block with update, or clear its fields to fall back on purpose.",
          }
        : {},
    );
  }

  /**
   * A new Flow's Start node and its closing node, by id. The closing node is
   * the kind's final node (type "...Final"), which a Flow an AI Agent runs
   * starts with since Cognigy 2026.25 and which users can't create.
   */
  private async flowStartAndClosing(
    flowId: string,
  ): Promise<{ startNodeId?: string; closingNodeId?: string }> {
    const chart: any = await this.apiClient.get(`/v2.0/flows/${flowId}/chart`);
    const nodes: any[] = chart?.nodes ?? [];
    return {
      startNodeId: nodes.find((n) => n?.type === "start")?._id,
      closingNodeId: nodes.find((n) => /Final$/.test(n?.type ?? ""))?._id,
    };
  }

  /** The id of a Flow Tool's Flow. The Flow list has no referenceId filter, so it is paged. */
  private async toolFlowId(
    projectId: string,
    flowReferenceId: string,
  ): Promise<string | undefined> {
    for (let skip = 0; ; skip += 100) {
      const res: any = await this.apiClient.get("/v2.0/flows", {
        params: { projectId, kind: "tool", limit: 100, skip },
      });
      const items: any[] = res?.items ?? [];
      const match = items.find((f) => f?.referenceId === flowReferenceId);
      if (match) return match._id;
      if (items.length < 100) return undefined;
    }
  }

  /**
   * Add or remove a skill/tool referenceId on an AI Agent. The list is read and
   * written back whole, so changes to one agent run one after another; else two
   * parallel attaches both succeed and only the last one is kept.
   * ponytail: this queues calls within this server only, not edits made elsewhere.
   */
  private attachComponent(
    data: { component: string; projectId: string },
    agentId: string,
    referenceId: string,
    attach: boolean,
  ): Promise<any> {
    return this.forAgent(agentId, () =>
      this.changeAgentList(data, agentId, referenceId, attach),
    );
  }

  /**
   * Run a read-modify-write on one AI Agent (its skill or tool lists, its voice
   * settings) after the previous one on that agent has finished. Code already
   * inside fn calls changeAgentList directly: queueing again would wait on
   * itself.
   */
  private forAgent<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.agentChanges.get(agentId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(fn);
    this.agentChanges.set(agentId, run);
    return run;
  }

  private async changeAgentList(
    data: { component: string; projectId: string },
    agentId: string,
    referenceId: string,
    attach: boolean,
  ): Promise<any> {
    const field = ATTACH_FIELDS[data.component];
    const agentUrl = `${this.agentsV2BaseUrl}/v1/agents/${agentId}`;
    const params = { projectId: data.projectId };
    const agent: any = await this.apiClient.get(agentUrl, { params });
    const current: string[] = Array.isArray(agent?.[field]) ? agent[field] : [];
    const next = attach
      ? current.includes(referenceId)
        ? current
        : [...current, referenceId]
      : current.filter((r) => r !== referenceId);
    if (next.length !== current.length) {
      await this.apiClient.patch(agentUrl, { [field]: next }, { params });
    }
    return {
      agentId,
      [field]: next,
      changed: next.length !== current.length,
    };
  }

  // =========================================================================
  // Tool 4: talk_to_agent
  // =========================================================================
  async handleTalkToAgent(args: any): Promise<any> {
    const data = schemas.talkToAgentSchema.parse(args);

    const sessionId = data.sessionId || `mcp-session-${randomUUID()}`;
    const userId = data.userId || "mcp-user";

    // --- Endpoint resolution ---
    let endpointUrl: string | undefined = data.endpointUrl;
    // Set when the handler resolved the endpoint itself; lets the request URL
    // be built from base + token instead of inferred from a finished URL.
    let resolvedToken: string | undefined;
    let endpointMeta: {
      autoCreated?: boolean;
      resolved?: boolean;
      endpointId?: string;
    } = {};

    if (!endpointUrl && data.agentId) {
      // An AI Agent: the endpoint targets the agent, no flow involved.
      const agent: any = await this.apiClient.get(
        `${this.agentsV2BaseUrl}/v1/agents/${data.agentId}`,
        { params: { projectId: data.projectId } },
      );
      const { endpoint, autoCreated } = await findOrCreateAgentEndpoint(
        this.apiClient,
        data.projectId!,
        agent,
      );
      resolvedToken = endpoint.URLToken || undefined;
      endpointUrl = resolvedToken
        ? `${this.endpointBaseUrl}/${resolvedToken}`
        : undefined;
      endpointMeta = {
        autoCreated,
        resolved: !autoCreated,
        endpointId: endpoint._id || endpoint.id,
      };
      if (!endpointUrl) {
        return withHints(
          {
            error: "Endpoint found/created but URL token not available.",
            sessionId,
          },
          {
            action:
              "Try list_resources { resourceType: 'endpoint', projectId } to check endpoint status.",
          },
        );
      }
    }

    if (!endpointUrl && data.aiAgentId) {
      const resolved = await resolveFlowForAgent(
        this.apiClient,
        data.aiAgentId,
      );
      if (!resolved) {
        return withHints(
          {
            error: "Could not find a flow associated with this agent.",
            sessionId,
          },
          {
            likely_cause:
              "Agent may not have been created via create_ai_agent, or has no associated flow.",
            action:
              "Create the agent with create_ai_agent, or provide endpointUrl directly.",
          },
        );
      }

      const { flowId, agent } = resolved;

      let flowReferenceId: string | null = null;
      let flowProjectReference: string | null = null;
      try {
        const flowObj: any = await this.apiClient.get(`/v2.0/flows/${flowId}`);
        flowReferenceId = flowObj.referenceId ?? null;
        flowProjectReference = flowObj.projectReference ?? null;
      } catch {
        // fall through — we'll still match on flowId
      }

      const projectId =
        data.projectId ||
        agent.projectReference ||
        agent.projectId ||
        agent.project?._id ||
        agent.project?.id ||
        flowProjectReference;

      if (!projectId) {
        return withHints(
          {
            error: "Could not determine projectId for this agent.",
            sessionId,
          },
          { action: "Provide projectId explicitly alongside aiAgentId." },
        );
      }

      // Search for an existing REST endpoint connected to this flow
      let existingEndpoint: any = null;
      const pageSize = 100;
      let offset = 0;
      let hasMore = true;

      while (hasMore && !existingEndpoint) {
        const eps: any = await this.apiClient.get("/v2.0/endpoints", {
          params: { projectId, limit: pageSize, skip: offset },
        });
        const epItems = eps.items ?? eps;
        if (!Array.isArray(epItems) || epItems.length === 0) break;

        existingEndpoint = epItems.find(
          (ep: any) =>
            ep.channel === "rest" &&
            (ep.flowId === flowId || ep.flowId === flowReferenceId),
        );

        hasMore = epItems.length >= pageSize;
        offset += pageSize;
      }

      if (existingEndpoint) {
        resolvedToken = existingEndpoint.URLToken || undefined;
        endpointUrl = resolvedToken
          ? `${this.endpointBaseUrl}/${resolvedToken}`
          : undefined;
        endpointMeta = {
          resolved: true,
          endpointId: existingEndpoint._id || existingEndpoint.id,
        };
      } else {
        // Auto-create REST endpoint
        try {
          const flowRef = flowReferenceId || flowId;
          const endpoint: any = await this.apiClient.post("/v2.0/endpoints", {
            projectId,
            channel: "rest",
            flowId: flowRef,
            name: `${agent.name} REST Endpoint`,
          });
          resolvedToken = endpoint.URLToken || undefined;
          endpointUrl = resolvedToken
            ? `${this.endpointBaseUrl}/${resolvedToken}`
            : undefined;
          endpointMeta = {
            autoCreated: true,
            endpointId: endpoint._id || endpoint.id,
          };
        } catch (createErr: any) {
          return withHints(
            {
              error: "Failed to auto-create REST endpoint for agent.",
              detail: createErr.response?.data?.error || createErr.message,
              sessionId,
            },
            {
              likely_cause:
                "Insufficient permissions or project configuration issue.",
              action:
                "Create endpoint manually via create_ai_agent or the Cognigy UI, then provide endpointUrl.",
            },
          );
        }
      }

      if (!endpointUrl) {
        return withHints(
          {
            error: "Endpoint found/created but URL token not available.",
            sessionId,
          },
          {
            action:
              "Try list_resources { resourceType: 'endpoint', projectId } to check endpoint status.",
          },
        );
      }
    }

    // --- Message sending ---
    const payload: any = { userId, sessionId, text: data.message };
    if (data.data) payload.data = data.data;

    // Test mode (see utils/endpointUrl.ts) keeps plugin traffic out of the
    // customer's billable conversation count, so it is the default. It is a
    // pure URL variant, so the handler stays stateless.
    //
    // There is deliberately NO automatic fallback to the regular (billable)
    // URL. An HTTP error from the test-mode URL never proves the message was
    // not processed: a REST endpoint's Execution Finished transformer runs
    // after the flow and can set any status (a 404 included), and a gateway
    // timeout can hide a completed execution. Replaying would then execute
    // tools or advance the conversation twice, against production, billed.
    // Nor can route absence (platform older than Cognigy 4.27) be told apart
    // from an unknown URL token or a transformer-set status by the response
    // alone: the platform answers an empty 400 for an unknown token on either
    // path. So a failure is returned with status-aware hints
    // (talkToAgentFailureHints) that require the original outcome to be
    // checked first, and a billable send only ever happens when the caller
    // passes testMode: false.
    //
    // The request URL is built from base + token when the handler resolved the
    // endpoint itself (exact, whatever path prefix the base carries). Only a
    // caller-supplied URL goes through the segment-based helpers. Results carry
    // the regular endpointUrl and a testMode flag; the test-mode URL is a
    // transport detail and is never returned, so it cannot be handed on as
    // "the endpoint URL".
    const useTestMode = data.testMode !== false;
    let targetUrl: string;
    try {
      if (resolvedToken) {
        endpointUrl = endpointUrlFor(
          this.endpointBaseUrl,
          resolvedToken,
          false,
        );
        targetUrl = endpointUrlFor(
          this.endpointBaseUrl,
          resolvedToken,
          useTestMode,
        );
      } else {
        if (!hasEndpointToken(endpointUrl!)) {
          return withHints(
            {
              error: "Endpoint URL has no URL token.",
              endpointUrl,
              sessionId,
            },
            {
              likely_cause:
                "Only the endpoint base URL was passed; a REST endpoint URL ends in the endpoint's URLToken.",
              action:
                "Pass the full endpointUrl from create_ai_agent or list_resources { resourceType: 'endpoint' } (channel rest), or pass aiAgentId instead.",
            },
          );
        }
        endpointUrl = toProductionEndpointUrl(endpointUrl!);
        targetUrl = useTestMode
          ? toTestModeEndpointUrl(endpointUrl)
          : endpointUrl;
      }
    } catch (urlErr: any) {
      // A caller-supplied endpointUrl is schema-validated, so this is almost
      // always a malformed COGNIGY_ENDPOINT_BASE_URL. Return it structured
      // instead of letting the URL parser's TypeError escape the tool.
      return withHints(
        {
          error: "Endpoint URL is not a valid absolute URL.",
          detail: urlErr?.message,
          endpointUrl,
          sessionId,
        },
        {
          likely_cause:
            "COGNIGY_ENDPOINT_BASE_URL is misconfigured (it must be an absolute https URL), or the endpointUrl argument is malformed.",
          action:
            "Check the endpoint base URL in the server configuration, or pass a full endpointUrl from list_resources { resourceType: 'endpoint' }.",
        },
      );
    }

    try {
      const response = await axios.post(targetUrl, payload, {
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        timeout: 30000,
        // Endpoint traffic does not go through CognigyApiClient, so it needs
        // the proxy wiring of its own. Resolved per call rather than cached:
        // the endpoint host differs from the API host and may be excluded by
        // NO_PROXY independently.
        ...getProxyAxiosOptions(endpointUrl!),
        beforeRedirect: applyProxyToRedirect,
      });

      let agentResponse = response.data.text || "";
      const outputStack = response.data.outputStack || [];
      const textOutputs = outputStack
        .filter((o: any) => o.text?.trim())
        .map((o: any) => o.text);
      if (textOutputs.length > 0) agentResponse = textOutputs.join(" ");

      // A flow that crashes still answers 200 with the outputs sent before the
      // crash; only the turn's log entries, read by this id, show the error.
      const traceId = outputStack.find((o: any) => o.traceId)?.traceId;
      const result: any = {
        agentResponse,
        sessionId,
        ...(traceId ? { traceId } : {}),
        endpointUrl,
        testMode: useTestMode,
      };
      if (endpointMeta.autoCreated) result.endpointAutoCreated = true;
      if (endpointMeta.resolved) result.endpointResolved = true;

      if (data.verbose) {
        result.rawResponse = response.data;
      }

      // An AI Agent endpoint answers 200 with an `error` object when the turn
      // failed (e.g. the agent's LLM connection is not set up). Surface it
      // instead of the generic empty-response guess.
      const rawTurnError = response.data.error;
      const turnError =
        typeof rawTurnError === "string"
          ? { message: rawTurnError }
          : rawTurnError;
      if (!agentResponse && turnError?.message) {
        result.error = turnError;
        return withHints(result, {
          likely_cause: `The platform reported: ${turnError.message}`,
          action:
            "Fix the reported problem (for an AI Agent: bind a working LLM with manage_agent { operation: 'update', largeLanguageModelReferenceId } or set a project default), then send the message again with the same sessionId.",
        });
      }
      if (!agentResponse) {
        return withHints(result, {
          likely_cause:
            "Agent returned no text. Possible causes: 1) no LLM configured, 2) empty agent description, 3) endpoint not connected to flow, 4) the flow failed.",
          // A turn with only non-text outputs still carries a traceId, and a
          // trace read also finds the node and endpoint errors.
          action: `Read the turn's log entries for the error: list_resources { resourceType: 'log', projectId, ${traceId ? `traceId: '${traceId}'` : `sessionId: '${sessionId}'`} } (they appear a few seconds after the turn). Then follow the troubleshooting guide.`,
        });
      }
      return result;
    } catch (error: any) {
      const status: number | undefined = error.response?.status;
      const detail =
        error.response?.data?.error ||
        error.response?.data?.message ||
        error.message;
      return withHints(
        {
          error: `Request failed with status ${status ?? "unknown"}`,
          detail,
          sessionId,
          endpointUrl,
          testMode: useTestMode,
        },
        talkToAgentFailureHints(status, sessionId, useTestMode),
      );
    }
  }

  // =========================================================================
  // Tool 5: list_resources
  // =========================================================================
  async handleListResources(args: any): Promise<any> {
    const data = schemas.listResourcesSchema.parse(args);
    const {
      resourceType,
      projectId,
      aiAgentId,
      flowId: requestedFlowId,
      limit,
      skip,
      sort,
      actor,
      eventType,
      user,
      sessionId,
      traceId,
      level,
    } = data;
    // `sort` rides along with paging so every server-backed list endpoint gets
    // it. 'tool' builds its own params and has no server-side sort.
    const paging = {
      limit: limit ?? 25,
      skip: skip ?? 0,
      ...(sort ? { sort } : {}),
    };

    // Validate projectId requirement. 'project' and 'audit_event' are
    // organisation-scoped; 'tool' takes aiAgentId (or flowId) instead.
    if (
      resourceType !== "project" &&
      resourceType !== "tool" &&
      resourceType !== "audit_event" &&
      !projectId
    ) {
      return withHints(
        { error: `projectId is required for resourceType '${resourceType}'.` },
        {
          action:
            "Use list_resources { resourceType: 'project' } to find projectIds first.",
        },
      );
    }
    if (resourceType === "tool" && !aiAgentId && !requestedFlowId) {
      return withHints(
        { error: "aiAgentId or flowId is required for resourceType 'tool'." },
        {
          action:
            "Use list_resources { resourceType: 'agent', projectId } to find agents first, or pass flowId directly (LLM Prompt flows have no agent resource).",
        },
      );
    }

    if (resourceType === "agent") return this.listAgents(projectId!, paging);

    let items: any[];
    let total: number | undefined;
    // Set when the platform rejected the audit_event filters and this plugin
    // applied them instead, so the response can say so.
    let filteredClientSide = false;
    // Set when the platform filtered by a renamed actor, so events stored
    // under its old name were left out.
    let legacyActorsMissed = false;
    // Set when an empty filtered page left the platform's total unchecked.
    let unverifiedTotal = false;
    let logHints: ResponseHints | undefined;

    switch (resourceType) {
      case "project": {
        const res: any = await this.apiClient.get("/v2.0/projects", {
          params: paging,
        });
        items = res.items ?? res;
        total = res.total;
        break;
      }
      case "flow": {
        const res: any = await this.apiClient.get("/v2.0/flows", {
          params: { projectId, ...paging },
        });
        items = res.items ?? res;
        total = res.total;
        break;
      }
      case "endpoint": {
        const res: any = await this.apiClient.get("/v2.0/endpoints", {
          params: { projectId, ...paging },
        });
        items = res.items ?? res;
        total = res.total;
        break;
      }
      case "llm_model": {
        const endpoint = data.useCase
          ? "/new/v2.0/largelanguagemodels"
          : "/v2.0/largelanguagemodels";
        const res: any = await this.apiClient.get(endpoint, {
          params: {
            projectId,
            ...(data.useCase ? { useCase: data.useCase } : {}),
            ...paging,
          },
        });
        items = res.items ?? res;
        total = res.total;
        break;
      }
      case "knowledge_store": {
        const res: any = await this.apiClient.get("/v2.0/knowledgestores", {
          params: { projectId, ...paging },
        });
        items = res.items ?? res;
        total = res.total;
        break;
      }
      case "conversation": {
        const params: any = { projectId, ...paging };
        if (data.startDate) params.startDate = data.startDate;
        if (data.endDate) params.endDate = data.endDate;
        if (data.channel) params.channel = data.channel;
        const res: any = await this.apiClient.get("/v2.0/conversations", {
          params,
        });
        items = res.items ?? res;
        total = res.total;
        break;
      }
      case "extension": {
        const res: any = await this.apiClient.get(
          `/v2.0/projects/${projectId}/extensions`,
          {
            params: paging,
          },
        );
        items = res.items ?? res;
        total = res.total;
        break;
      }
      case "function": {
        const res: any = await this.apiClient.get(
          `/v2.0/projects/${projectId}/functions`,
          {
            params: paging,
          },
        );
        items = res.items ?? res;
        total = res.total;
        break;
      }
      case "speech_provider": {
        const res = await listSpeechProviders(
          this.apiClient,
          projectId!,
          paging,
        );
        items = res.items.map(summarizeSpeechProvider);
        total = res.total;
        break;
      }
      case "tool": {
        const resolved = await resolveToolFlow(
          this.apiClient,
          aiAgentId,
          requestedFlowId,
        );
        if (!resolved) {
          return withHints(
            { error: "Could not find a flow associated with this agent." },
            {
              likely_cause: "Agent was not created via create_ai_agent.",
              action:
                "Create the agent with create_ai_agent first, or pass flowId directly.",
            },
          );
        }
        const agentFlowId = resolved.flowId;
        const nodes: any = await this.apiClient.get(
          `/v2.0/flows/${agentFlowId}/chart/nodes`,
          {
            params: { limit: 100 },
          },
        );
        const allNodes = nodes.items ?? nodes;
        const toolNodes = (Array.isArray(allNodes) ? allNodes : []).filter(
          (n: any) => AI_AGENT_TOOL_TYPES.has(n.type),
        );
        // Index `config` is the type's defaults — read each tool's stored one.
        const configs = await readNodeConfigs(
          this.apiClient,
          agentFlowId,
          toolNodes,
        );
        items = toolNodes.map((n: any, i: number) => ({
          toolId: n._id || n.id,
          name: n.label || n.name,
          toolType: n.type,
          // Which aiAgentJob / llmPromptV2 node the tool hangs off — a flow
          // can have more than one. Always a string id, whichever shape
          // the API returned the parent in.
          parentNodeId: nodeParentId(n),
          description: configs[i].description,
          ...(configs[i].knowledgeStoreId
            ? { knowledgeStoreId: configs[i].knowledgeStoreId }
            : {}),
        }));
        total = items.length;
        break;
      }
      case "audit_event": {
        // Organisation-scoped, so no projectId. `actor` / `type` are sent as
        // repeatable params (axios serialises arrays as `actor[]=…`), matching
        // what GET /v2.0/auditevents documents. Platforms before 2026.17.0
        // have neither filter, and every version silently drops actor names it
        // does not know (2026.17.0–2026.21.x know `mcp-plugin` / `ask-ai`,
        // 2026.22.0+ today's names; `api-key` exists from 2026.21.0), applying
        // no actor filter when none is left. So each renamed actor is sent in
        // both spellings, and the returned page is checked: anything outside
        // the filters means the platform did not apply them, and they are
        // applied here instead.
        // ponytail: a page that matches only by chance keeps the platform's
        // unfiltered total (realistic only for eventType before 2026.17.0);
        // GET / returns the release version if that ever needs closing.
        // Selecting every actor is the same as none (2026.22.0+ skips the
        // filter for it), and must not warn about missed old names.
        const wanted =
          actor && new Set(actor).size < schemas.AUDIT_ACTORS.length
            ? (actor as readonly string[])
            : undefined;
        const legacy = Object.keys(schemas.LEGACY_AUDIT_ACTORS);
        const sentActors = wanted && [
          ...wanted,
          ...legacy.filter((old) =>
            wanted.includes(schemas.LEGACY_AUDIT_ACTORS[old]),
          ),
        ];
        const matches = (e: any) => {
          // `performedBy` is absent on human-performed events, and events
          // stored before 2026.22.0 carry the old actor names.
          const stored = e?.performedBy?.actor ?? "human";
          return (
            (!wanted ||
              wanted.includes(schemas.LEGACY_AUDIT_ACTORS[stored] ?? stored)) &&
            (!eventType || eventType.includes(e?.type))
          );
        };
        const filterHere = (raw: any) =>
          (Array.isArray(raw) ? raw : []).filter(matches);
        try {
          const res: any = await this.apiClient.get("/v2.0/auditevents", {
            params: {
              ...paging,
              ...(sentActors ? { actor: sentActors } : {}),
              ...(eventType ? { type: eventType } : {}),
              ...(user ? { user } : {}),
            },
          });
          items = res.items ?? res;
          total = res.total;
          if (
            (wanted || eventType) &&
            !(Array.isArray(items) && items.every(matches))
          ) {
            items = filterHere(items);
            total = items.length;
            filteredClientSide = true;
          } else {
            // Past the last record an empty page proves nothing: the total may
            // be the whole audit log's.
            unverifiedTotal = !!(
              (wanted || eventType) &&
              !items.length &&
              total
            );
            // On 2026.22.0+ the filter cannot match events stored under the
            // old names. ponytail: drop with LEGACY_AUDIT_ACTORS.
            legacyActorsMissed = !!wanted?.some((a) =>
              Object.values(schemas.LEGACY_AUDIT_ACTORS).includes(a),
            );
          }
        } catch (error: any) {
          // Kept for a platform that answers the filters with a 400 instead of
          // ignoring them. Recover by refetching without the filters and
          // applying them here, rather than sniffing the free-text error
          // message, which misfires both ways. If the refetch fails too, the
          // 400 was about something else and the original stands.
          if (error?.status === 400 && (sentActors || eventType)) {
            let retried: any;
            try {
              retried = await this.apiClient.get("/v2.0/auditevents", {
                params: { ...paging, ...(user ? { user } : {}) },
              });
            } catch {
              throw error;
            }
            items = filterHere(retried?.items ?? retried);
            total = items.length;
            filteredClientSide = true;
            break;
          }
          if (error?.status === 403) return this.auditEventForbidden(error);
          throw error;
        }
        break;
      }
      case "log": {
        // The platform answers an unparsable date with HTTP 500, which the API
        // client retries three times, so only ISO 8601 dates reach it.
        const badDate = (["startDate", "endDate"] as const).find(
          (key) =>
            data[key] !== undefined &&
            (!ISO_8601_DATE.test(data[key]!) ||
              Number.isNaN(Date.parse(data[key]!))),
        );
        if (badDate)
          return withHints(
            {
              error: `${badDate} is not a valid ISO 8601 date: '${data[badDate]}'.`,
            },
            { action: "Use a form like 2026-11-19T10:00:00Z." },
          );
        if (
          data.startDate &&
          data.endDate &&
          Date.parse(data.startDate) > Date.parse(data.endDate)
        )
          return withHints(
            { error: "startDate is after endDate." },
            { action: "Swap the two dates. Logs are kept 24 hours." },
          );
        // A user-supplied sort would break the newest-first order the reads
        // below rely on, and log entries have no lastChanged to sort by.
        const logPaging = { limit: paging.limit, skip: paging.skip };
        // Only /logs/tail filters by session, and a turn's endpoint-level
        // entries (the node error among them) carry no sessionId, so a turn is
        // read through the list route's free-text `filter` by traceId. Both are
        // re-checked here: `filter` also matches messages, and a v2.0 fallback
        // may not know the session filter.
        let res: any;
        // Set when the platform refused the 12-hour session window.
        let shortWindow = false;
        // Set when only v2.0 answered (before 2026.7.0); its tail may not
        // filter by session or level, so both are applied below as well.
        let oldPlatform = false;
        const fellBack = () => {
          oldPlatform = true;
        };
        const traceLimit = limit ?? 100;
        try {
          if (traceId) {
            const now = Date.now();
            res = await this.getLogs(
              projectId!,
              "",
              {
                ...logPaging,
                limit: traceLimit,
                filter: traceId,
                ...(level ? { type: level } : {}),
                // Logs are kept 24 hours; the route's default window is one.
                startDate:
                  data.startDate ??
                  new Date(
                    (data.endDate ? Date.parse(data.endDate) : now) -
                      24 * 3600e3,
                  ).toISOString(),
                endDate: data.endDate ?? new Date(now).toISOString(),
              },
              undefined,
              fellBack,
            );
          } else if (sessionId) {
            const params = { sessionId, ...(level ? { type: level } : {}) };
            try {
              res = await this.getLogs(
                projectId!,
                "/tail",
                { ...params, lastTimeWindow: LOG_TAIL_WINDOW_HOURS },
                LOG_V2_MODEL,
                fellBack,
              );
            } catch (error: any) {
              if (error?.status !== 400) throw error;
              // The same request without the window and its header: if that
              // works, the window was refused; if not, the original 400 stands.
              try {
                res = await this.getLogs(
                  projectId!,
                  "/tail",
                  params,
                  undefined,
                  fellBack,
                );
              } catch {
                throw error;
              }
              shortWindow = true;
            }
          } else {
            res = await this.getLogs(projectId!, "", {
              ...logPaging,
              ...(level ? { type: level } : {}),
              ...(data.startDate ? { startDate: data.startDate } : {}),
              ...(data.endDate ? { endDate: data.endDate } : {}),
            });
          }
        } catch (error: any) {
          return this.logError(error, "list");
        }
        let raw: any[] = Array.isArray(res?.items) ? res.items : [];
        // A full page may mean the turn goes on. The route's total is no help:
        // it also counts entries that only mention the traceId.
        const turnContinues = traceId && raw.length >= traceLimit;
        if (traceId) raw = raw.filter((e) => e.traceId === traceId);
        else if (sessionId)
          raw = raw.filter((e) => e.meta?.sessionId === sessionId);
        if (level)
          raw = raw.filter((e) => level.includes(e.type ?? e.metadata?.type));
        // The tail route never counts (-1), and a re-checked read is counted
        // by what survived the check.
        total =
          traceId || sessionId
            ? raw.length
            : res.total >= 0
              ? res.total
              : undefined;
        // A session keeps its newest `limit` entries: the latest turns.
        const cut =
          !traceId &&
          sessionId &&
          (raw.length > paging.limit || res.nextCursor);
        if (!traceId && sessionId) raw = raw.slice(0, paging.limit);
        // The API answers newest first; one session or turn reads as a trace.
        if (traceId || sessionId) raw.reverse();
        items = raw.map((e) => {
          const f = filterResponse("log", e);
          if (traceId) delete f.traceId;
          return f;
        });
        const hints: ResponseHints = {};
        const warnings: string[] = [];
        if (shortWindow)
          warnings.push(
            "This platform refused the 12-hour window, so the session was searched only in its default window (often the last hour or two).",
          );
        if (oldPlatform && sessionId && !traceId)
          warnings.push(
            "This Cognigy version has no v2.1 logs API, so the session may have been looked for only among the project's latest 100 entries. Read a turn by its traceId instead.",
          );
        const olderTurns =
          "For older turns, read one by its traceId, or list a dated window (startDate / endDate) without sessionId.";
        if (sessionId && !traceId && (skip || data.startDate || data.endDate))
          warnings.push(
            `skip, startDate and endDate do not apply to a session read, which returns the session's newest entries from the last 12 hours. ${olderTurns}`,
          );
        if (cut)
          warnings.push(
            `Showing the newest ${items.length} entries of this session${items.length < 100 ? "; raise limit (up to 100) for more" : ""}. ${olderTurns}`,
          );
        if (turnContinues)
          warnings.push(
            `This read returned a full page, so the turn may have more entries. Read on with skip: ${(skip ?? 0) + traceLimit}.`,
          );
        if (sort)
          warnings.push(
            "sort was ignored: log entries come back newest first, and a session or turn oldest first.",
          );
        if (!items.length)
          hints.hint = traceId
            ? "No log entries for this turn. Entries appear a few seconds after a turn and are kept 24 hours: if the turn just ran, read again shortly."
            : sessionId
              ? `No log entries for this session in ${shortWindow ? "the default window" : "the last 12 hours"}. The id must match exactly; entries appear a few seconds after a turn, so if it just ran, read again shortly.`
              : !data.startDate && !data.endDate
                ? "No log entries in the last hour, the default window. Pass startDate (ISO 8601) to look further back; logs are kept 24 hours."
                : "No log entries matched. Widen startDate / endDate or drop level.";
        if (warnings.length) hints.warning = warnings.join(" ");
        if (Object.keys(hints).length) logHints = hints;
        break;
      }
      default:
        throw new Error(`Unknown resourceType: ${resourceType}`);
    }

    if (!Array.isArray(items)) items = [];
    const filtered =
      resourceType === "tool" ||
      resourceType === "speech_provider" ||
      resourceType === "log"
        ? items
        : filterList(resourceType, items);

    if (resourceType === "endpoint") {
      filtered.forEach((ep: any) => {
        if (ep.URLToken)
          ep.endpointUrl = `${this.endpointBaseUrl}/${ep.URLToken}`;
      });
    }

    const result: any = { items: filtered, total: total ?? filtered.length };

    if (logHints) return withHints(result, logHints);

    const legacyHints = {
      warning:
        "On Cognigy 2026.22.0+ the platform's actor filter cannot match events stored before the tenant's upgrade, which name the actor 'mcp-plugin' / 'ask-ai', so those may be missing from this list.",
      action:
        "To include them, repeat the call without `actor` and check each item's `performedBy.actor`.",
    };

    if (unverifiedTotal) {
      delete result.total;
      return withHints(result, {
        warning: [
          "This page is empty, so this plugin could not check that the platform applied the actor / eventType filters, and its total (possibly the whole audit log) is left out.",
          ...(legacyActorsMissed ? [legacyHints.warning] : []),
        ].join(" "),
        action: [
          "There are no more matches from this skip on. Use `total` from an earlier page, or repeat with skip 0.",
          ...(legacyActorsMissed ? [legacyHints.action] : []),
        ].join(" "),
      });
    }

    if (filteredClientSide) {
      return withHints(result, {
        warning:
          "actor / eventType were applied by this plugin, not by the platform: this Cognigy version did not apply them (the filters need 2026.17.0 or newer, the 'api-key' actor 2026.21.0).",
        action:
          "Only the requested page was fetched and then filtered, so `total` counts matches within that page, not across the whole audit log. Raise `limit` or page through with `skip` to see more.",
      });
    }

    if (legacyActorsMissed) return withHints(result, legacyHints);

    if (sort && resourceType === "tool") {
      return withHints(result, {
        warning:
          "sort was ignored: 'tool' items are read from the agent's flow chart, which has no server-side sort.",
      });
    }

    return result;
  }

  /**
   * Agents of both kinds. When the project has AI Agents (service-agents)
   * those are the project's agents (`items`) and legacy agents move to
   * `legacyAgents`; a legacy-only project keeps the old shape. Decided by the
   * service-agents `total`, not the page, so paging past them does not flip
   * the mode.
   */
  private async listAgents(
    projectId: string,
    paging: { limit: number; skip: number; sort?: string },
  ): Promise<any> {
    const v2Sort = paging.sort
      ? paging.sort.endsWith(":desc")
        ? ("desc" as const)
        : ("asc" as const)
      : undefined;
    const [v1Res, v2] = await Promise.all([
      this.apiClient.get("/v2.0/aiagents", {
        params: { projectId, ...paging },
      }),
      listAgentsV2(this.apiClient, this.agentsV2BaseUrl, projectId, {
        limit: paging.limit,
        skip: paging.skip,
        ...(v2Sort ? { sort: v2Sort } : {}),
      }),
    ]);

    const v1Raw = (v1Res as any)?.items ?? v1Res;
    // "legacy" only means something where the other kind exists.
    const v1Items = (Array.isArray(v1Raw) ? v1Raw : []).map((r: any) => {
      const f = filterResponse("agent", r);
      return {
        ...f,
        ...(v2.available ? { legacy: true } : {}),
        use: { aiAgentId: f.id },
      };
    });
    const v1Total = (v1Res as any)?.total ?? v1Items.length;

    const hints: ResponseHints = {};
    const warnings: string[] = [];
    if (!v2.available && v2.warning) warnings.push(v2.warning);

    let result: any;
    if (v2.available && v2.total > 0) {
      result = {
        items: v2.items.map((r: any) => {
          const f = filterResponse("agent_v2", r);
          return { ...f, use: { agentId: f.id } };
        }),
        total: v2.total,
        legacyAgents: v1Items,
        legacyTotal: v1Total,
      };
      hints.hint =
        "The AI Agents in items are the project's agents; legacyAgents are legacy AI Agents, used only when the user names one. Pass an item's `use` (plus projectId) to talk_to_agent, and change these agents with manage_agent / manage_agent_components.";
      if (paging.sort)
        warnings.push(
          "The agents in items are ordered by creation only; just the direction of sort was applied to them.",
        );
    } else {
      result = { items: v1Items, total: v1Total };
      if (v1Items.length === 0) hints.hint = "No agents found.";
      else if (
        v2.available &&
        v1Items.some(
          (a: any) => !String(a?.name ?? "").startsWith(DELETE_PREFIX),
        )
      )
        hints.action =
          "This project has only legacy AI Agents: build a new agent here with create_ai_agent { legacy: true }, unless the user asked for one built with manage_agent.";
    }
    if (warnings.length) hints.warning = warnings.join(" ");

    return Object.keys(hints).length ? withHints(result, hints) : result;
  }

  /**
   * Audit events live above any project, so a 403 here is about the API key's
   * user lacking Admin Center access rather than anything project-scoped —
   * knowledge the list and get paths both need, kept in one place so they
   * cannot drift apart.
   */
  private auditEventForbidden(error: any): any {
    return withHints(
      { error: error.message },
      {
        likely_cause:
          "Audit events are organisation-scoped; the API key's user lacks the required admin permission.",
        action: "Use an API key belonging to a user with Admin Center access.",
      },
    );
  }

  /**
   * GET a project's logs route on v2.1. Platforms older than 2026.7.0, which
   * introduced v2.1, answer 404 there, so retry on v2.0; when that fails too
   * the 404 was about the project or entry, and the original stands.
   */
  private async getLogs(
    projectId: string,
    subPath: string,
    params?: Record<string, unknown>,
    headers?: Record<string, string>,
    onFallback?: () => void,
  ): Promise<any> {
    const url = (version: string) =>
      `/${version}/projects/${projectId}/logs${subPath}`;
    const config = { params, ...(headers ? { headers } : {}) };
    try {
      return await this.apiClient.get(url("v2.1"), config);
    } catch (error: any) {
      if (error?.status !== 404) throw error;
      try {
        const res = await this.apiClient.get(url("v2.0"), config);
        onFallback?.();
        return res;
      } catch (fallbackError: any) {
        throw fallbackError?.status === 404 ? error : fallbackError;
      }
    }
  }

  /**
   * A Logs API 403 or 404 with the next step; any other error is rethrown. A
   * projectId from another environment, or one the key cannot see, answers
   * 403 rather than 404.
   */
  private logError(error: any, op: "list" | "get"): any {
    if (error?.status === 403)
      return withHints(
        { error: error.message },
        {
          likely_cause:
            "The projectId does not belong to this environment, or the API key's user cannot read this project's logs (the project role 'basic' does not include them).",
          action:
            "Check the projectId, and use an API key whose user has the 'logs' or 'developer' role in this project.",
        },
      );
    if (error?.status === 404)
      return withHints(
        { error: error.message },
        {
          action:
            op === "get"
              ? "Take the id from list_resources { resourceType: 'log', projectId }; entries are kept 24 hours."
              : "Check the projectId. Reading logs needs Cognigy 2026.7.0 or newer.",
        },
      );
    throw error;
  }

  // =========================================================================
  // Tool 6: get_resource
  // =========================================================================
  async handleGetResource(args: any): Promise<any> {
    const data = schemas.getResourceSchema.parse(args);
    const { resourceType, id, raw, projectId } = data;

    // AI Agent reads are project-scoped, so only try them with a projectId.
    if (resourceType === "agent" && projectId) {
      const v2 = await readAgentV2(
        this.apiClient,
        this.agentsV2BaseUrl,
        id,
        projectId,
      );
      if (v2) {
        if (raw) return v2;
        const f = RESOURCE_FILTERS_GET.agent_v2(v2);
        return { ...f, use: { agentId: f.id } };
      }
    }

    if (resourceType === "log") {
      if (!projectId)
        return withHints(
          { error: "projectId is required for resourceType 'log'." },
          { action: "Pass the projectId the log entry belongs to." },
        );
      let entry: any;
      try {
        entry = await this.getLogs(projectId, `/${encodeURIComponent(id)}`);
      } catch (error: any) {
        return this.logError(error, "get");
      }
      return raw ? entry : RESOURCE_FILTERS_GET.log(entry);
    }

    const endpointMap: Record<string, string> = {
      agent: `/v2.0/aiagents/${id}`,
      flow: `/v2.0/flows/${id}`,
      endpoint: `/v2.0/endpoints/${id}`,
      project: `/v2.0/projects/${id}`,
      conversation: `/v2.0/conversations/${id}`,
      session_state: `/v2.0/sessions/${id}/state`,
      llm_model: `/v2.0/largelanguagemodels/${id}`,
      knowledge_store: `/v2.0/knowledgestores/${id}`,
      extension: `/v2.0/extensions/${id}`,
      function: `/v2.0/functions/${id}`,
      // id "me" hits GET /v2.0/users/me — the only way to learn which user the
      // API key belongs to, so `createdBy` / `lastChangedBy` ids can be
      // attributed instead of guessed.
      user: `/v2.0/users/${id}`,
      audit_event: `/v2.0/auditevents/${id}`,
    };

    const url = endpointMap[resourceType];
    if (!url) throw new Error(`Unknown resourceType: ${resourceType}`);

    let result: any;
    try {
      result = await this.apiClient.get(url);
    } catch (error: any) {
      if (resourceType === "audit_event" && error?.status === 403)
        return this.auditEventForbidden(error);
      throw error;
    }
    if (raw) return result;

    const filtered = RESOURCE_FILTERS_GET[resourceType]
      ? RESOURCE_FILTERS_GET[resourceType](result)
      : filterResponse(resourceType, result);

    if (resourceType === "endpoint" && (result as any).URLToken) {
      filtered.endpointUrl = `${this.endpointBaseUrl}/${(result as any).URLToken}`;
    }
    if (resourceType === "agent") {
      if ((await this.getCapabilities()).aiAgents === "available")
        filtered.legacy = true;
      filtered.use = { aiAgentId: filtered.id ?? id };
    }

    return filtered;
  }

  // =========================================================================
  // Tool 7: delete_resource
  // =========================================================================
  async handleDeleteResource(args: any): Promise<any> {
    const data = schemas.deleteResourceSchema.parse(args);
    const { resourceType, id, aiAgentId, flowId, cascade } = data;

    if (resourceType === "tool") {
      if (!aiAgentId && !flowId) {
        return withHints(
          { error: "aiAgentId or flowId is required for resourceType 'tool'." },
          {
            action:
              "Provide aiAgentId so the handler can resolve the agent's flow, or flowId directly (LLM Prompt flows have no agent resource).",
          },
        );
      }
      const resolved = await resolveToolFlow(this.apiClient, aiAgentId, flowId);
      if (!resolved) {
        return withHints(
          { error: "Could not find a flow associated with this agent." },
          {
            action:
              "Ensure agent was created via create_ai_agent, or pass flowId directly.",
          },
        );
      }
      // The auto-created Default branches (aiAgentJobDefault, llmPromptDefault)
      // show up in the tool listing but the platform refuses to delete them.
      let node: any = null;
      try {
        node = await this.apiClient.get(
          `/v2.0/flows/${resolved.flowId}/chart/nodes/${id}`,
        );
      } catch {
        // Let the DELETE below produce the authoritative error.
      }
      if (typeof node?.type === "string" && node.type.endsWith("Default")) {
        return withHints(
          {
            error: `Node ${id} is the ${node.type} branch, which the platform creates automatically and does not allow deleting.`,
          },
          {
            action:
              "Leave the Default branch in place; delete only the tool nodes you created.",
          },
        );
      }
      await this.apiClient.delete(
        `/v2.0/flows/${resolved.flowId}/chart/nodes/${id}`,
      );
      return { deleted: true, resourceType: "tool", id };
    }

    // Agents, flows and projects are never hard-deleted — they are renamed
    // with the DELETE_ prefix to mark them for manual deletion.
    if (resourceType === "agent" && data.projectId) {
      const agent = await readAgentV2(
        this.apiClient,
        this.agentsV2BaseUrl,
        id,
        data.projectId,
      );
      if (agent) return this.softDeleteNewAgent(agent, data.projectId, cascade);
    }
    if (resourceType === "agent") {
      if (cascade === false) {
        const agent: any = await this.apiClient.get(`/v2.0/aiagents/${id}`);
        const rename = await this.renameForDeletion(
          `/v2.0/aiagents/${id}`,
          agent?.name,
          `agent ${id}`,
        );
        return withHints(
          {
            markedForDeletion: true,
            alreadyMarked: rename.alreadyMarked || undefined,
            resourceType,
            id,
            name: rename.name,
          },
          {
            warning:
              "Agents cannot be deleted via this plugin. The agent was renamed to mark it for manual deletion; its endpoints and flow were left untouched (cascade: false).",
            action: "Delete the agent manually in the Cognigy UI.",
          },
        );
      }
      return this.softDeleteAgent(id);
    }

    if (resourceType === "flow" || resourceType === "project") {
      return this.markForDeletion(resourceType, id);
    }

    const deleteMap: Record<string, string> = {
      endpoint: `/v2.0/endpoints/${id}`,
      llm_model: `/v2.0/largelanguagemodels/${id}`,
      knowledge_store: `/v2.0/knowledgestores/${id}`,
      function: `/v2.0/functions/${id}`,
    };

    const url = deleteMap[resourceType];
    if (!url) throw new Error(`Unknown resourceType: ${resourceType}`);

    await this.apiClient.delete(url);
    return { deleted: true, resourceType, id };
  }

  /**
   * Rename a resource to DELETE_<name> to mark it for manual deletion.
   * Idempotent: an already-prefixed name is left unchanged.
   */
  private async renameForDeletion(
    url: string,
    currentName: string | undefined,
    resource: string,
  ): Promise<{ name: string; alreadyMarked: boolean }> {
    const name = currentName ?? "";
    if (!name.trim()) {
      throw new Error(
        `Cannot mark ${resource} for deletion: it has no name to prefix.`,
      );
    }
    if (name.startsWith(DELETE_PREFIX)) {
      return { name, alreadyMarked: true };
    }
    const newName = `${DELETE_PREFIX}${name}`.slice(
      0,
      MAX_RESOURCE_NAME_LENGTH,
    );
    await this.apiClient.patch(url, { name: newName });
    return { name: newName, alreadyMarked: false };
  }

  /**
   * Deactivate (active: false) every endpoint that references a flow, so the
   * flow stops serving traffic. Reversible in the Cognigy UI — endpoints are
   * never deleted here. `checked: false` means enumeration never ran, so
   * endpoints may still be live.
   */
  private async deactivateEndpointsForFlow(
    projectId: string,
    flowId: string,
    flowReferenceId: string | undefined,
  ): Promise<{
    deactivated: string[];
    failed: { resource: string; error: string }[];
    checked: boolean;
  }> {
    if (!flowReferenceId) {
      return { deactivated: [], failed: [], checked: false };
    }
    return this.deactivateEndpoints(
      projectId,
      (ep) => ep.flowId === flowReferenceId || ep.flowId === flowId,
    );
  }

  /** Deactivate (active: false) every endpoint of the project that matches. */
  private async deactivateEndpoints(
    projectId: string,
    matches: (ep: any) => boolean,
  ): Promise<{
    deactivated: string[];
    failed: { resource: string; error: string }[];
    checked: boolean;
  }> {
    const deactivated: string[] = [];
    const failed: { resource: string; error: string }[] = [];

    try {
      const limit = 100;
      let offset = 0;
      let hasMore = true;

      while (hasMore) {
        const eps: any = await this.apiClient.get("/v2.0/endpoints", {
          params: { projectId, limit, skip: offset },
        });
        const epItems = eps.items ?? eps;
        if (!Array.isArray(epItems) || epItems.length === 0) {
          break;
        }

        for (const ep of epItems) {
          if (matches(ep)) {
            const epId = ep._id || ep.id;
            try {
              await this.apiClient.patch(`/v2.0/endpoints/${epId}`, {
                active: false,
              });
              deactivated.push(`endpoint:${epId}`);
            } catch (e: any) {
              failed.push({
                resource: `endpoint:${epId}`,
                error: e.message ?? String(e),
              });
            }
          }
        }

        if (epItems.length < limit) {
          hasMore = false;
        } else {
          offset += limit;
        }
      }
    } catch (e: any) {
      failed.push({
        resource: `endpoints:list:${projectId}`,
        error: e?.message ?? String(e),
      });
    }

    return { deactivated, failed, checked: true };
  }

  /**
   * Flows and projects cannot be deleted via the plugin — rename them to
   * DELETE_<name> so a human can delete them manually in the Cognigy UI.
   * Flows are also taken offline first by deactivating their endpoints;
   * projects are rename-only (everything inside stays live).
   */
  private async markForDeletion(
    resourceType: "flow" | "project",
    id: string,
  ): Promise<any> {
    const url =
      resourceType === "flow" ? `/v2.0/flows/${id}` : `/v2.0/projects/${id}`;
    const current: any = await this.apiClient.get(url);

    let endpoints: {
      deactivated: string[];
      failed: { resource: string; error: string }[];
      checked: boolean;
    } | null = null;
    if (resourceType === "flow") {
      const projectId =
        current?.projectId ??
        current?.projectReference ??
        current?.project?._id ??
        current?.project?.id;
      endpoints = projectId
        ? await this.deactivateEndpointsForFlow(
            projectId,
            id,
            current?.referenceId,
          )
        : { deactivated: [], failed: [], checked: false };
    }

    const rename = await this.renameForDeletion(
      url,
      current?.name,
      `${resourceType} ${id}`,
    );

    const parts = [
      `${resourceType === "flow" ? "Flows" : "Projects"} cannot be deleted via this plugin. ${
        rename.alreadyMarked
          ? `The ${resourceType} is already marked for manual deletion as "${rename.name}".`
          : `The ${resourceType} was renamed to "${rename.name}" to mark it for manual deletion.`
      }`,
    ];
    if (endpoints) {
      if (endpoints.failed.length > 0) {
        parts.push(
          "Endpoint deactivation was incomplete — the flow may still be reachable via its endpoints (see cascade.failed).",
        );
      } else if (!endpoints.checked) {
        parts.push(
          "The flow's endpoints could not be enumerated — the flow may still be reachable via its endpoints.",
        );
      } else if (endpoints.deactivated.length > 0) {
        parts.push(
          `${endpoints.deactivated.length} endpoint(s) referencing the flow were deactivated (reversible in the Cognigy UI) to take it offline.`,
        );
      } else {
        parts.push("No endpoints referenced the flow.");
      }
    }
    if (resourceType === "project") {
      parts.push(
        "The rename takes nothing offline: flows, endpoints and agents inside the project remain live and reachable. Deactivate or delete them individually if the project must stop serving traffic.",
      );
    }

    return withHints(
      {
        markedForDeletion: true,
        alreadyMarked: rename.alreadyMarked || undefined,
        resourceType,
        id,
        name: rename.name,
        cascade: endpoints
          ? {
              deactivated: endpoints.deactivated,
              failed:
                endpoints.failed.length > 0 ? endpoints.failed : undefined,
            }
          : undefined,
      },
      {
        warning: parts.join(" "),
        action: `Delete the ${resourceType} manually in the Cognigy UI when appropriate.`,
      },
    );
  }

  /**
   * Soft-delete an AI Agent. Nothing is hard-deleted:
   * 1. Resolve the agent's flow
   * 2. Deactivate every endpoint pointing at that flow (takes the agent
   *    offline; reversible in the Cognigy UI)
   * 3. Rename the flow to DELETE_<name>
   * 4. Rename the agent to DELETE_<name>
   */
  /**
   * An AI Agent is renamed DELETE_<name> like a legacy one, and the endpoints
   * that target it are taken offline unless cascade is false.
   */
  /** Endpoint target fields: an AI Agent when agentId is given, else the flow. */
  private async newEndpointTarget(
    projectId: string,
    flowId?: string,
    agentId?: string,
  ): Promise<{ flowId: string; targetType: string; agentId: string }> {
    if (!agentId)
      return { flowId: flowId ?? "", targetType: "flow", agentId: "" };
    const agent: any = await this.apiClient.get(
      `${this.agentsV2BaseUrl}/v1/agents/${agentId}`,
      { params: { projectId } },
    );
    return { flowId: "", targetType: "agent", agentId: agent.referenceId };
  }

  private async softDeleteNewAgent(
    agent: any,
    projectId: string,
    cascade: boolean | undefined,
  ): Promise<any> {
    const id = agent.id ?? agent._id;
    const rename = await this.renameForDeletion(
      `${this.agentsV2BaseUrl}/v1/agents/${id}?projectId=${projectId}`,
      agent.name,
      `agent ${id}`,
    );
    const eps =
      cascade === false
        ? null
        : await this.deactivateEndpoints(
            projectId,
            (ep) => ep.agentId === agent.referenceId,
          );
    const offline =
      eps && eps.failed.length === 0
        ? eps.deactivated.length
          ? "Its endpoints were deactivated."
          : "No endpoint targeted it."
        : eps
          ? "Some of its endpoints could NOT be deactivated (see endpoints.failed); it may still serve traffic."
          : "Its endpoints were left untouched (cascade: false).";
    return withHints(
      {
        markedForDeletion: true,
        alreadyMarked: rename.alreadyMarked || undefined,
        resourceType: "agent",
        id,
        name: rename.name,
        ...(eps ? { endpoints: eps } : {}),
      },
      {
        warning: `Agents cannot be deleted via this plugin. The agent was renamed to mark it for manual deletion. ${offline}`,
        action: "Delete the agent manually in the Cognigy UI.",
      },
    );
  }

  private async softDeleteAgent(agentId: string): Promise<any> {
    const deactivated: string[] = [];
    const renamed: string[] = [];
    const failed: { resource: string; error: string }[] = [];

    const resolved = await resolveFlowForAgent(this.apiClient, agentId);
    const agent: any =
      resolved?.agent ??
      (await this.apiClient.get(`/v2.0/aiagents/${agentId}`));
    const flowId = resolved?.flowId;
    const projectId =
      agent?.projectReference ??
      agent?.projectId ??
      agent?.project?._id ??
      agent?.project?.id;

    let flow: any;
    if (flowId) {
      try {
        flow = await this.apiClient.get(`/v2.0/flows/${flowId}`);
      } catch (e: any) {
        failed.push({
          resource: `flow:${flowId}`,
          error: e?.message ?? String(e),
        });
      }
    }

    // Step 1: deactivate endpoints that reference the agent's flow
    let endpointsChecked = false;
    if (flowId && projectId) {
      const flowRef = agent?.flowReferenceId ?? flow?.referenceId;
      const eps = await this.deactivateEndpointsForFlow(
        projectId,
        flowId,
        flowRef,
      );
      endpointsChecked = eps.checked;
      deactivated.push(...eps.deactivated);
      failed.push(...eps.failed);
    }

    // Step 2: rename the flow (flows are never deleted)
    let flowRename: { name: string; alreadyMarked: boolean } | undefined;
    if (flowId && flow) {
      try {
        flowRename = await this.renameForDeletion(
          `/v2.0/flows/${flowId}`,
          flow?.name,
          `flow ${flowId}`,
        );
        if (!flowRename.alreadyMarked) renamed.push(`flow:${flowId}`);
      } catch (e: any) {
        failed.push({
          resource: `flow:${flowId}`,
          error: e.message ?? String(e),
        });
      }
    }

    // Step 3: rename the agent (agents are never deleted)
    let agentRename: { name: string; alreadyMarked: boolean } | undefined;
    try {
      agentRename = await this.renameForDeletion(
        `/v2.0/aiagents/${agentId}`,
        agent?.name,
        `agent ${agentId}`,
      );
      if (!agentRename.alreadyMarked) renamed.push(`agent:${agentId}`);
    } catch (e: any) {
      failed.push({
        resource: `agent:${agentId}`,
        error: e.message ?? String(e),
      });
    }

    // Compose the warning from what actually happened — never claim the
    // agent is offline unless endpoint deactivation fully succeeded.
    const agentMarked = agentRename !== undefined;
    const endpointFailed = failed.some(
      (f) =>
        f.resource.startsWith("endpoint:") ||
        f.resource.startsWith("endpoints:"),
    );

    const parts = ["Agents and flows cannot be deleted via this plugin."];
    parts.push(
      !agentMarked
        ? "The agent could not be renamed and is NOT marked for deletion (see cascade.failed)."
        : agentRename?.alreadyMarked
          ? "The agent already carried the DELETE_ prefix and was left unchanged."
          : "The agent was renamed with the DELETE_ prefix to mark it for manual deletion.",
    );
    if (flowRename) {
      parts.push(
        flowRename.alreadyMarked
          ? "Its flow already carried the DELETE_ prefix and was left unchanged."
          : "Its flow was renamed with the DELETE_ prefix as well.",
      );
    } else if (flowId) {
      parts.push("Its flow could not be renamed (see cascade.failed).");
    }
    if (endpointFailed) {
      parts.push(
        "Endpoint deactivation was incomplete — the agent may still be reachable (see cascade.failed).",
      );
    } else if (!endpointsChecked) {
      parts.push(
        "The agent's flow/endpoints could not be resolved, so no endpoints were deactivated — the agent may still be reachable.",
      );
    } else if (deactivated.length > 0) {
      parts.push(
        `${deactivated.length} endpoint(s) were deactivated (reversible in the Cognigy UI) to take the agent offline.`,
      );
    } else {
      parts.push("No endpoints referenced the agent's flow.");
    }

    return withHints(
      {
        markedForDeletion: agentMarked,
        alreadyMarked: agentRename?.alreadyMarked || undefined,
        resourceType: "agent",
        id: agentId,
        name: agentRename?.name,
        cascade: {
          deactivated,
          renamed,
          failed: failed.length > 0 ? failed : undefined,
        },
      },
      {
        warning: parts.join(" "),
        action: "Delete the renamed resources manually in the Cognigy UI.",
      },
    );
  }

  // =========================================================================
  // Tool 8: manage_knowledge
  // =========================================================================
  async handleManageKnowledge(args: any): Promise<any> {
    const data = schemas.manageKnowledgeSchema.parse(args);

    switch (data.operation) {
      case "create_store": {
        if (!data.projectId) {
          return withHints(
            { error: "projectId is required for create_store" },
            {
              action:
                "Use list_resources { resourceType: 'project' } to find projectIds.",
            },
          );
        }
        if (!data.name) {
          return withHints(
            { error: "name is required for create_store" },
            { action: "Provide a name for the knowledge store." },
          );
        }
        const payload: any = { projectId: data.projectId, name: data.name };
        if (data.description) payload.description = data.description;
        const result = await this.apiClient.post(
          "/v2.0/knowledgestores",
          payload,
        );
        return filterResponse("knowledge_store", result);
      }
      case "create_source": {
        if (!data.knowledgeStoreId) {
          return withHints(
            { error: "knowledgeStoreId is required for create_source" },
            {
              action:
                "Use list_resources { resourceType: 'knowledge_store', projectId } to find store IDs.",
            },
          );
        }
        const storeId = data.knowledgeStoreId;
        const sourceType =
          data.type ?? (data.url ? "url" : data.filePath ? "file" : "manual");

        if (sourceType === "file") {
          if (!data.filePath) {
            throw new Error(
              'filePath is required for type "file" — provide an absolute path to the local file',
            );
          }

          const resolvedPath = expandHome(data.filePath);

          if (!existsSync(resolvedPath)) {
            throw new Error(`File not found: ${resolvedPath}`);
          }

          const fileName = basename(resolvedPath);
          const ext = fileName.split(".").pop()?.toLowerCase();
          const ALLOWED_EXTS = ["pdf", "txt", "text", "docx", "ctxt", "pptx"];
          if (!ext || !ALLOWED_EXTS.includes(ext)) {
            throw new Error(
              `Unsupported file type ".${ext}" (${fileName}). Supported: ${ALLOWED_EXTS.join(", ")}`,
            );
          }

          const fileBuffer = readFileSync(resolvedPath);

          const MAX_FILE_SIZE = 10 * 1024 * 1024;
          if (fileBuffer.length > MAX_FILE_SIZE) {
            throw new Error(
              `File too large: ${(fileBuffer.length / 1024 / 1024).toFixed(1)}MB (max 10MB). File: ${fileName}`,
            );
          }

          if (fileBuffer.length === 0) {
            throw new Error(`File is empty: ${fileName}`);
          }

          const result: any = await this.apiClient.uploadFile(
            `/v2.0/knowledgestores/${storeId}/sources/upload`,
            fileBuffer,
            fileName,
          );

          return withHints(
            {
              source: {
                taskId: result.taskData?.taskId || result._id || result.id,
                type: "file",
                fileName,
                fileSize: `${(fileBuffer.length / 1024).toFixed(0)}KB`,
                status: "ingesting",
              },
            },
            {
              warning:
                "File ingestion is async — content will be processed and chunked automatically. This may take 10-60 seconds.",
              action:
                "Wait, then use list_chunks to verify the content was ingested.",
            },
          );
        }

        if (sourceType === "url") {
          if (!data.url) {
            return withHints(
              { error: 'url is required for type "url"' },
              {
                action:
                  "Provide the url field with a valid web page URL to scrape.",
              },
            );
          }
          const payload: any = {
            name: data.name || data.url,
            type: "url",
            url: data.url,
          };
          if (data.description) payload.description = data.description;
          const result: any = await this.apiClient.post(
            `/v2.0/knowledgestores/${storeId}/sources`,
            payload,
          );
          return withHints(
            {
              source: {
                id: result.taskData?.taskId || result._id || result.id,
                type: "url",
                status: "ingesting",
              },
            },
            {
              warning:
                "URL ingestion is async — content may not be searchable for 10-60 seconds.",
              action:
                "Wait, then use list_chunks to verify the content was ingested.",
            },
          );
        }

        // Manual/text source: create source, then add a chunk with the text
        if (!data.text) {
          return withHints(
            { error: "text is required for manual sources" },
            {
              action:
                "Provide the text field with the content to store as a knowledge chunk.",
            },
          );
        }
        const sourcePayload: any = {
          name: data.name || "Manual source",
          type: "manual",
        };
        if (data.description) sourcePayload.description = data.description;
        const sourceResult: any = await this.apiClient.post(
          `/v2.0/knowledgestores/${storeId}/sources`,
          sourcePayload,
        );
        const source = sourceResult.knowledgeSource ?? sourceResult;
        const sourceId = source._id || source.id;

        const chunkResult: any = await this.apiClient.post(
          `/v2.0/knowledgestores/${storeId}/sources/${sourceId}/chunks`,
          { text: data.text, order: 1 },
        );

        return withHints(
          {
            source: { id: sourceId, type: "manual", name: sourcePayload.name },
            chunk: { id: chunkResult._id || chunkResult.id },
          },
          {
            warning:
              "Chunk created. It may take a few seconds before it becomes searchable.",
            action:
              "Wait, then use list_chunks to verify the content was ingested.",
          },
        );
      }
      case "list_chunks": {
        if (!data.knowledgeStoreId) {
          return withHints(
            { error: "knowledgeStoreId is required for list_chunks" },
            {
              action:
                "Use list_resources { resourceType: 'knowledge_store', projectId } to find store IDs.",
            },
          );
        }
        const ksId = data.knowledgeStoreId;

        let targetSourceId = data.sourceId;
        if (!targetSourceId) {
          const sources: any = await this.apiClient.get(
            `/v2.0/knowledgestores/${ksId}/sources`,
          );
          const srcItems = sources.items ?? sources;
          if (!Array.isArray(srcItems) || srcItems.length === 0) {
            return withHints(
              { chunks: [], sources: [] },
              {
                likely_cause: "No sources found in this knowledge store.",
                action: "Add a source first with create_source.",
              },
            );
          }
          targetSourceId = srcItems[0]._id || srcItems[0].id;
        }

        const params: any = { limit: data.limit ?? 25 };
        if (data.filter) params.filter = data.filter;

        const result: any = await this.apiClient.get(
          `/v2.0/knowledgestores/${ksId}/sources/${targetSourceId}/chunks`,
          { params },
        );
        const chunks = result.items ?? result;
        return {
          chunks: Array.isArray(chunks)
            ? chunks.map((c: any) => ({
                id: c._id || c.id,
                text: c.text,
                order: c.order,
                disabled: c.disabled,
              }))
            : [],
          total: result.total ?? (Array.isArray(chunks) ? chunks.length : 0),
          sourceId: targetSourceId,
        };
      }
      case "list_sources": {
        if (!data.knowledgeStoreId) {
          return withHints(
            { error: "knowledgeStoreId is required for list_sources" },
            {
              action:
                "Use list_resources { resourceType: 'knowledge_store' } to find store IDs.",
            },
          );
        }
        const sources: any = await this.apiClient.get(
          `/v2.0/knowledgestores/${data.knowledgeStoreId}/sources`,
        );
        const items = sources.items ?? sources;
        return {
          knowledgeStoreId: data.knowledgeStoreId,
          sources: (Array.isArray(items) ? items : []).map((s: any) => ({
            id: s._id || s.id,
            name: s.name,
            type: s.type,
            status: s.status,
            description: s.description,
          })),
          total: Array.isArray(items) ? items.length : 0,
        };
      }
      default:
        throw new Error(`Unknown operation: ${data.operation}`);
    }
  }

  // =========================================================================
  // Tool 9: create_tool
  // =========================================================================
  async handleCreateTool(args: any): Promise<any> {
    const data = schemas.createToolSchema.parse(args);

    // Step 1: Resolve the target flow (via aiAgentId, or directly via flowId
    // for LLM Prompt flows that have no agent resource)
    const resolved = await resolveToolFlow(
      this.apiClient,
      data.aiAgentId,
      data.flowId,
    );
    if (!resolved) {
      return withHints(
        { error: "Could not find a flow associated with this agent." },
        {
          likely_cause:
            "create_tool requires an agent created via create_ai_agent (which auto-provisions the flow), or an explicit flowId.",
          action:
            "Read the tools guide, ensure agent was created via create_ai_agent, then retry — or pass flowId directly.",
        },
      );
    }
    const { flowId } = resolved;

    // Step 2: Find the tool parent node (AI Agent Job, or LLM Prompt)
    const nodes: any = await this.apiClient.get(
      `/v2.0/flows/${flowId}/chart/nodes`,
      {
        params: { limit: 100 },
      },
    );
    const allNodes: any[] = Array.isArray(nodes.items ?? nodes)
      ? (nodes.items ?? nodes)
      : [];
    const parentCandidates = allNodes.filter((n: any) =>
      (TOOL_PARENT_NODE_TYPES as readonly string[]).includes(n.type),
    );
    let jobNode: any;
    if (data.parentNodeId) {
      jobNode = parentCandidates.find(
        (n: any) => (n._id || n.id) === data.parentNodeId,
      );
      if (!jobNode) {
        return withHints(
          {
            error: `parentNodeId "${data.parentNodeId}" is not an aiAgentJob or llmPromptV2 node in this flow.`,
          },
          {
            action: `Pick one of: ${parentCandidates.map((n: any) => `${n._id || n.id} (${n.type})`).join(", ") || "none — the flow has no tool parent node"}.`,
          },
        );
      }
    } else {
      // A flow can hold both an AI Agent Job node and an LLM Prompt node
      // (manage_flow_nodes can add the latter to an existing flow). When the
      // caller named the agent, the AI Agent Job node is unambiguously the
      // one meant. When the caller addressed the flow by flowId — documented
      // as the way to reach an LLM Prompt flow — there is no such signal, and
      // quietly preferring the AI Agent Job node would attach the tool to the
      // parent the caller was least likely to mean. Refuse and list both.
      const parentTypes = [
        ...new Set(parentCandidates.map((n: any) => n.type)),
      ];
      if (!data.aiAgentId && parentTypes.length > 1) {
        return withHints(
          {
            error: `The flow has ${parentCandidates.length} nodes tools can attach to, of more than one type (${parentTypes.join(", ")}); pass parentNodeId to choose.`,
            candidates: parentCandidates.map((n: any) => ({
              nodeId: n._id || n.id,
              type: n.type,
              label: n.label,
            })),
          },
          {
            action:
              "Retry create_tool with parentNodeId set to the node the tool belongs to.",
          },
        );
      }

      // The AI Agent Job node wins when a flow has both parent types (see
      // findToolParentNode); only several nodes of the preferred type are
      // ambiguous.
      const preferred = findToolParentNode(allNodes);
      const sameType = parentCandidates.filter(
        (n: any) => n.type === preferred?.type,
      );
      if (sameType.length <= 1) {
        jobNode = preferred;
      } else if (
        preferred.type === "aiAgentJob" &&
        resolved.agent?.referenceId
      ) {
        // Several AI Agent Job nodes (e.g. a handover pattern) — pick the one
        // bound to the addressed agent. The node list's config is only the
        // type defaults, so read each candidate.
        for (const candidate of sameType) {
          let full: any = null;
          try {
            full = await this.apiClient.get(
              `/v2.0/flows/${flowId}/chart/nodes/${candidate._id || candidate.id}`,
            );
          } catch {
            // Unreadable candidate — skip it.
          }
          if (full?.config?.aiAgent === resolved.agent.referenceId) {
            jobNode = candidate;
            break;
          }
        }
      }
      if (!jobNode && sameType.length > 1) {
        return withHints(
          {
            error: `The flow has ${sameType.length} ${preferred.type} nodes that tools can attach to; pass parentNodeId to choose.`,
            candidates: sameType.map((n: any) => ({
              nodeId: n._id || n.id,
              type: n.type,
              label: n.label,
            })),
          },
          {
            action:
              "Retry create_tool with parentNodeId set to the node the tool belongs to.",
          },
        );
      }
    }

    if (!jobNode) {
      return withHints(
        {
          error:
            "No aiAgentJob or llmPromptV2 node found in the flow. Tools must be children of an AI Agent Job node (or an LLM Prompt node).",
        },
        {
          action:
            "Ensure the agent was created via create_ai_agent (which provisions the aiAgentJob node).",
        },
      );
    }
    const jobNodeId = jobNode._id || jobNode.id;

    const parentIsLlmPrompt = jobNode.type === "llmPromptV2";
    if (parentIsLlmPrompt && !(data.toolType in LLM_PROMPT_TOOL_TYPE_MAP)) {
      return withHints(
        {
          error: `toolType "${data.toolType}" is not supported under an LLM Prompt node — it only supports ${Object.keys(
            LLM_PROMPT_TOOL_TYPE_MAP,
          )
            .map((t) => `"${t}"`)
            .join(", ")} tools.`,
        },
        {
          action:
            "Use toolType 'tool' with custom logic nodes instead, or build the agent with an AI Agent node (create_ai_agent), which supports knowledge and send_email tools.",
        },
      );
    }

    const cfg = data.config;
    const requestedToolId =
      typeof cfg.toolId === "string" && cfg.toolId.trim().length > 0
        ? cfg.toolId.trim()
        : undefined;

    if (requestedToolId) {
      // Scoped to the chosen parent: the same toolId under another tool
      // parent in the flow is a different tool, not a duplicate. That scoping
      // needs the node list to carry parent references, though — on a
      // projection that omits them every child looks unparented, no child can
      // ever match the parent id, and a real duplicate would slip through as a
      // second node. When NO node in the list carries any parent reference at
      // all, fall back to matching flow-wide (the behaviour before scoping).
      const listHasParentRefs = allNodes.some(
        (node: any) => nodeParentId(node) !== undefined,
      );
      const siblingTools = allNodes.filter(
        (node: any) =>
          MCP_MANAGED_TOOL_TYPES.has(node.type) &&
          (!listHasParentRefs || nodeParentId(node) === jobNodeId),
      );
      // The index's `config.toolId` is the descriptor default, so a stored
      // toolId match needs the per-node read — only when label/name miss.
      let duplicateTool = siblingTools.find(
        (node: any) =>
          node.label === requestedToolId || node.name === requestedToolId,
      );
      if (!duplicateTool && siblingTools.length > 0) {
        const configs = await readNodeConfigs(
          this.apiClient,
          flowId,
          siblingTools,
        );
        duplicateTool =
          siblingTools[configs.findIndex((c) => c.toolId === requestedToolId)];
      }

      // Reusing is only right when the existing node is the same kind of
      // tool. An A2A request that hit a plain/MCP/knowledge node (or the
      // reverse) would report success while none of the requested config
      // exists on the node.
      if (
        duplicateTool &&
        (duplicateTool.type === "aiAgentJobA2AAgent") !==
          (data.toolType === "a2a")
      ) {
        const existingKind =
          TOOL_NODE_TYPE_KIND[duplicateTool.type] ?? duplicateTool.type;
        return withHints(
          {
            error: `toolId "${requestedToolId}" already belongs to a different kind of tool in this agent flow (existing: "${existingKind}", requested: "${data.toolType}"), so it cannot be reused.`,
            existingToolNodeId: duplicateTool._id || duplicateTool.id,
            existingToolType: existingKind,
          },
          {
            action:
              "Choose a different toolId, or update/delete the existing tool first.",
          },
        );
      }

      if (duplicateTool) {
        const duplicateToolNodeId = duplicateTool._id || duplicateTool.id;
        const duplicateParentId = nodeParentId(duplicateTool) ?? jobNodeId;
        const duplicateParent =
          allNodes.find((n: any) => (n._id || n.id) === duplicateParentId) ??
          jobNode;
        return withHints(
          {
            toolId: duplicateToolNodeId,
            toolNodeId: duplicateToolNodeId,
            requestedToolId,
            parentNodeId: duplicateParentId,
            parentNodeType: duplicateParent.type,
            name: duplicateTool.label || duplicateTool.name || data.name,
            toolType:
              duplicateTool.type === "knowledgeTool"
                ? "knowledge"
                : duplicateTool.type === "sendEmailTool"
                  ? "send_email"
                  : duplicateTool.type === "aiAgentJobMCPTool" ||
                      duplicateTool.type === "llmPromptMCPTool"
                    ? "mcp"
                    : duplicateTool.type === "aiAgentJobA2AAgent"
                      ? "a2a"
                      : data.toolType,
            reusedExisting: true,
          },
          {
            warning: `A tool with toolId "${requestedToolId}" already exists in this agent flow, so the existing tool was reused instead of creating a duplicate.`,
            action: `Continue by adding logic inside that tool with manage_flow_nodes using parentNodeId "${duplicateToolNodeId}", or modify it with update_tool { ${data.aiAgentId ? `aiAgentId: "${data.aiAgentId}"` : `flowId: "${flowId}"`}, toolNodeId: "${duplicateToolNodeId}", ... }.`,
          },
        );
      }
    }

    if (data.toolType === "a2a" && !cfg.agentBaseUrl) {
      return withHints(
        { error: "agentBaseUrl is required in config for a2a tool type." },
        { action: "Provide config.agentBaseUrl and retry." },
      );
    }

    // Step 3: Create the tool node
    const mapping = parentIsLlmPrompt
      ? LLM_PROMPT_TOOL_TYPE_MAP[data.toolType]
      : TOOL_TYPE_MAP[data.toolType];
    if (!mapping) throw new Error(`Unknown toolType: ${data.toolType}`);

    const nodeConfig: any = {};
    let parameterWarnings: string[] = [];
    switch (data.toolType) {
      case "tool":
        if (cfg.toolId) nodeConfig.toolId = cfg.toolId;
        if (cfg.description) nodeConfig.description = cfg.description;
        if (cfg.parameters) {
          const normalized = normalizeToolParameters(cfg.parameters);
          nodeConfig.useParameters = true;
          nodeConfig.parameters = normalized.parameters;
          parameterWarnings = normalized.warnings;
        }
        break;
      case "knowledge":
        if (cfg.knowledgeStoreId)
          nodeConfig.knowledgeStoreId = cfg.knowledgeStoreId;
        if (cfg.toolId) nodeConfig.toolId = cfg.toolId;
        if (cfg.description) nodeConfig.description = cfg.description;
        if (cfg.topK) nodeConfig.topK = cfg.topK;
        break;
      case "send_email":
        if (cfg.toolId) nodeConfig.toolId = cfg.toolId;
        if (cfg.description) nodeConfig.description = cfg.description;
        if (cfg.recipient) nodeConfig.recipient = cfg.recipient;
        break;
      case "mcp":
        if (cfg.mcpName) nodeConfig.name = cfg.mcpName;
        if (cfg.mcpServerUrl) nodeConfig.mcpServerUrl = cfg.mcpServerUrl;
        if (cfg.timeout) nodeConfig.timeout = cfg.timeout;
        break;
      case "http":
        if (cfg.toolId) nodeConfig.toolId = cfg.toolId;
        if (cfg.description) nodeConfig.description = cfg.description;
        if (cfg.parameters) {
          const normalized = normalizeToolParameters(cfg.parameters);
          nodeConfig.useParameters = true;
          nodeConfig.parameters = normalized.parameters;
          parameterWarnings = normalized.warnings;
        }
        break;
      case "a2a":
        nodeConfig.name = data.name;
        if (cfg.toolId) nodeConfig.toolId = cfg.toolId;
        applyA2AToolConfig(nodeConfig, cfg);
        break;
    }

    // For non-http tools: create the tool node + resolve node (if required by the tool type)
    const toolLabel = cfg.toolId || data.name;
    if (data.toolType !== "http") {
      const createdNodeIds: string[] = [];
      try {
        const createdNode: any = await this.apiClient.post(
          `/v2.0/flows/${flowId}/chart/nodes`,
          {
            type: mapping.type,
            extension: mapping.extension,
            mode: "appendChild",
            target: jobNode._id,
            label: toolLabel,
            config: nodeConfig,
          },
        );
        const toolNodeId = createdNode._id || createdNode.id;
        createdNodeIds.push(toolNodeId);

        const resolveSpec = RESOLVE_NODE_MAP[data.toolType];
        let resolveNodeId: string | undefined;
        if (resolveSpec) {
          const resolveConfig: Record<string, any> = {};
          if (resolveSpec.type === "aiAgentToolAnswer") {
            resolveConfig.answer =
              cfg.toolResponseValue ?? "{{JSON.stringify(input.result)}}";
          }
          const resolveLabel =
            resolveSpec.type === "aiAgentToolAnswer"
              ? `${toolLabel} - Resolve`
              : resolveSpec.label;
          const resolveNode: any = await this.apiClient.post(
            `/v2.0/flows/${flowId}/chart/nodes`,
            {
              type: resolveSpec.type,
              extension: "@cognigy/basic-nodes",
              mode: "append",
              target: toolNodeId,
              label: resolveLabel,
              config: resolveConfig,
            },
          );
          resolveNodeId = resolveNode._id || resolveNode.id;
          if (resolveNodeId) createdNodeIds.push(resolveNodeId);
        }

        const created = {
          toolId: toolNodeId,
          name: data.name,
          toolType: data.toolType,
          // Which parent the tool actually landed under — a flow can hold
          // more than one, so the caller must be able to see the choice.
          parentNodeId: jobNodeId,
          parentNodeType: jobNode.type,
          ...(resolveNodeId ? { resolveNodeId } : {}),
        };
        return parameterWarnings.length > 0
          ? withHints(created, { warning: parameterWarnings.join(" ") })
          : created;
      } catch (error: any) {
        const rolledBack: string[] = [];
        const rollbackFailed: string[] = [];
        for (const nodeId of createdNodeIds.reverse()) {
          try {
            await this.apiClient.delete(
              `/v2.0/flows/${flowId}/chart/nodes/${nodeId}`,
            );
            rolledBack.push(nodeId);
          } catch {
            rollbackFailed.push(nodeId);
          }
        }
        const action =
          rollbackFailed.length > 0
            ? `Rollback partially failed — orphaned node IDs: [${rollbackFailed.join(", ")}]. Delete them with delete_resource { resourceType: 'tool', id, ${data.aiAgentId ? `aiAgentId: "${data.aiAgentId}"` : `flowId: "${flowId}"`} }, then retry.`
            : "Check tool type and config, then retry.";
        return withHints({ error: error.message }, { action });
      }
    }

    // HTTP tool: parent aiAgentJobTool + child httpRequest (+ optional Code nodes)
    if (!cfg.url) {
      return withHints(
        { error: "url is required in config for http tool type." },
        {
          action: "Provide config.url and retry.",
        },
      );
    }

    const createdNodeIds: string[] = [];
    try {
      // 1. Create the tool node as a child of the Job Node
      const toolNode: any = await this.apiClient.post(
        `/v2.0/flows/${flowId}/chart/nodes`,
        {
          type: mapping.type,
          extension: mapping.extension,
          mode: "appendChild",
          target: jobNode._id,
          label: toolLabel,
          config: nodeConfig,
        },
      );
      const toolNodeId = toolNode._id || toolNode.id;
      createdNodeIds.push(toolNodeId);

      // 2. Create the Resolve Tool node — must be created before the HTTP node
      //    so the flow tree is wired correctly (matches UI creation order).
      const resolveAnswer =
        cfg.toolResponseValue || "{{JSON.stringify(input.httprequest)}}";
      const resolveNode: any = await this.apiClient.post(
        `/v2.0/flows/${flowId}/chart/nodes`,
        {
          type: "aiAgentToolAnswer",
          extension: "@cognigy/basic-nodes",
          mode: "append",
          target: toolNodeId,
          label: `${toolLabel} - Resolve`,
          config: {
            answer: resolveAnswer,
          },
        },
      );
      const resolveNodeId = resolveNode._id || resolveNode.id;
      createdNodeIds.push(resolveNodeId);

      // 3. Create optional pre-process Code node
      let preProcessNodeId: string | undefined;
      if (cfg.preProcessCode) {
        const preNode: any = await this.apiClient.post(
          `/v2.0/flows/${flowId}/chart/nodes`,
          {
            type: "code",
            extension: "@cognigy/basic-nodes",
            mode: "append",
            target: toolNodeId,
            label: `${toolLabel} - Pre-Process`,
            config: { code: cfg.preProcessCode },
          },
        );
        preProcessNodeId = preNode._id || preNode.id;
        if (preProcessNodeId) createdNodeIds.push(preProcessNodeId);
      }

      // 4. Create the HTTP Request node
      const httpConfig = buildHttpNodeConfig({
        url: cfg.url,
        method: cfg.method,
        headers: cfg.headers,
        body: cfg.body,
      });
      const httpNode: any = await this.apiClient.post(
        `/v2.0/flows/${flowId}/chart/nodes`,
        {
          type: "httpRequest",
          extension: "@cognigy/basic-nodes",
          mode: "append",
          target: preProcessNodeId ?? toolNodeId,
          label: `${toolLabel} - HTTP Request`,
          config: httpConfig,
        },
      );
      const httpNodeId = httpNode._id || httpNode.id;
      createdNodeIds.push(httpNodeId);

      // 5. Create optional post-process Code node
      let postProcessNodeId: string | undefined;
      if (cfg.postProcessCode) {
        const postNode: any = await this.apiClient.post(
          `/v2.0/flows/${flowId}/chart/nodes`,
          {
            type: "code",
            extension: "@cognigy/basic-nodes",
            mode: "append",
            target: httpNodeId,
            label: `${toolLabel} - Post-Process`,
            config: { code: cfg.postProcessCode },
          },
        );
        postProcessNodeId = postNode._id || postNode.id;
        if (postProcessNodeId) createdNodeIds.push(postProcessNodeId);
      }

      const createdHttp = {
        toolId: toolNodeId,
        name: data.name,
        toolType: "http",
        parentNodeId: jobNodeId,
        parentNodeType: jobNode.type,
        childNodes: {
          ...(preProcessNodeId ? { preProcessNodeId } : {}),
          httpNodeId,
          ...(postProcessNodeId ? { postProcessNodeId } : {}),
          resolveNodeId,
        },
      };
      // Hints about runtime APIs the pre/post-process code uses but the Code
      // Node runtime does not have, and readability ceilings it exceeds (the
      // code was written regardless). Prefixed with the field to fix.
      for (const field of ["preProcessCode", "postProcessCode"] as const) {
        const warnings = cfg[field] ? codeNodeWarnings(cfg[field]) : [];
        if (warnings.length > 0) {
          parameterWarnings.push(`${field}: ${warnings.join(" ")}`);
        }
      }
      return parameterWarnings.length > 0
        ? withHints(createdHttp, { warning: parameterWarnings.join(" ") })
        : createdHttp;
    } catch (error: any) {
      const rolledBack: string[] = [];
      const rollbackFailed: string[] = [];
      for (const nodeId of createdNodeIds.reverse()) {
        try {
          await this.apiClient.delete(
            `/v2.0/flows/${flowId}/chart/nodes/${nodeId}`,
          );
          rolledBack.push(nodeId);
        } catch {
          rollbackFailed.push(nodeId);
        }
      }
      const action =
        rollbackFailed.length > 0
          ? `Rollback partially failed — orphaned node IDs: [${rollbackFailed.join(", ")}]. Delete them with delete_resource { resourceType: 'tool', id, ${data.aiAgentId ? `aiAgentId: "${data.aiAgentId}"` : `flowId: "${flowId}"`} }, then retry.`
          : "Check HTTP config and code snippets, then retry.";
      return withHints({ error: error.message }, { action });
    }
  }

  // =========================================================================
  // Tool 10: update_tool
  // =========================================================================
  async handleUpdateTool(args: any): Promise<any> {
    const data = schemas.updateToolSchema.parse(args);

    const resolved = await resolveToolFlow(
      this.apiClient,
      data.aiAgentId,
      data.flowId,
    );
    if (!resolved) {
      return withHints(
        { error: "Could not find a flow associated with this agent." },
        {
          likely_cause:
            "update_tool requires an agent created via create_ai_agent, or an explicit flowId.",
          action:
            "Ensure agent was created via create_ai_agent, then retry — or pass flowId directly.",
        },
      );
    }
    const { flowId } = resolved;

    if (!data.name && !data.config) {
      return withHints(
        { error: "Nothing to update. Provide at least name or config." },
        { action: "Include fields to update in the request." },
      );
    }

    const updatedFields: string[] = [];
    const skippedUpdates: string[] = [];
    const cfg = data.config;
    const toolType = data.toolType;

    // Detect whether config contains HTTP child-node fields
    const hasHttpUpdates =
      cfg && (cfg.url || cfg.method || cfg.headers || cfg.body);
    const hasCodeUpdates =
      cfg &&
      (cfg.preProcessCode !== undefined || cfg.postProcessCode !== undefined);
    const hasResolveUpdate = cfg && cfg.toolResponseValue !== undefined;
    const hasChildUpdates =
      hasHttpUpdates || hasCodeUpdates || hasResolveUpdate;

    // Which family the tool node belongs to decides which config keys can
    // apply to it. The caller's toolType is a hint at best — it is optional,
    // and a flow can hold both an AI Agent Job node and an LLM Prompt node —
    // so the node's own type is the authority. Reading it costs a round-trip,
    // so only do it when the request actually carries keys that exist in one
    // family and not the other; everything else maps the same either way.
    const requestedAiAgentOnlyKeys = cfg
      ? AI_AGENT_ONLY_CONFIG_KEYS.filter((key) => (cfg as any)[key])
      : [];
    // A2A keys count when present at all — taskTimeout: 0 and cacheCard:
    // false are real values.
    const requestedA2AKeys = cfg
      ? A2A_ONLY_CONFIG_KEYS.filter((key) => (cfg as any)[key] !== undefined)
      : [];
    // A rename needs the family too: an A2A node keeps its name in
    // config.name as well as in the label, and both must change together.
    const needsNodeFamily =
      (!!cfg &&
        (requestedAiAgentOnlyKeys.length > 0 ||
          requestedA2AKeys.length > 0 ||
          toolType === "knowledge" ||
          toolType === "send_email")) ||
      toolType === "a2a" ||
      !!data.name;

    let fetchedToolNode: any;
    if (needsNodeFamily) {
      try {
        fetchedToolNode = await this.apiClient.get(
          `/v2.0/flows/${flowId}/chart/nodes/${data.toolNodeId}`,
        );
      } catch (error: any) {
        // Non-fatal: without the node type we fall back to the caller's
        // toolType, which is what this handler did before the family check
        // existed. A read failure must not turn a valid update into a throw.
        logger.debug("update_tool could not read the tool node", {
          flowId,
          toolNodeId: data.toolNodeId,
          error: error?.message,
        });
      }
    }
    const nodeType: string | undefined =
      typeof fetchedToolNode?.type === "string"
        ? fetchedToolNode.type
        : undefined;
    // Dispatch on the node's real type; fall back to the caller's toolType,
    // then to "a2a" when only A2A keys could have been meant, and to the
    // plain-tool keys otherwise (as before).
    const effectiveKind: ToolKind =
      (nodeType ? TOOL_NODE_TYPE_KIND[nodeType] : undefined) ??
      (toolType && toolType !== "http"
        ? (toolType as ToolKind)
        : requestedA2AKeys.length > 0
          ? "a2a"
          : "tool");

    // Step 1: Update the tool node itself (label and/or tool-node config)
    const patchPayload: any = {};
    let parameterWarnings: string[] = [];
    let ignoredConfigKeys: string[] = [];
    if (data.name) patchPayload.label = data.name;

    const nodeConfig: Record<string, any> = {};
    if (cfg) {
      const mapped = buildToolNodeConfig(effectiveKind, cfg as any);
      Object.assign(nodeConfig, mapped.nodeConfig);
      if (effectiveKind === "a2a") applyA2AToolConfig(nodeConfig, cfg);
      parameterWarnings = mapped.parameterWarnings;
      ignoredConfigKeys = mapped.ignored;
    }
    // create_tool writes an A2A tool's name into config.name as well as the
    // label; a rename that only changed the label would leave them apart.
    if (effectiveKind === "a2a" && data.name) nodeConfig.name = data.name;
    if (Object.keys(nodeConfig).length > 0) {
      patchPayload.config = nodeConfig;
    }

    // Nothing the caller asked for can land on this node. Say so instead of
    // reporting a successful update that changed nothing — the platform
    // stores unknown config keys and then ignores them, so a blind PATCH
    // would leave the tool silently doing nothing.
    if (
      ignoredConfigKeys.length > 0 &&
      !patchPayload.config &&
      !data.name &&
      !hasChildUpdates
    ) {
      const fields = ignoredConfigKeys.map((k) => `"${k}"`).join(", ");
      const isLlmPromptNode = !!nodeType && nodeType.startsWith("llmPrompt");
      return withHints(
        {
          error: isLlmPromptNode
            ? `config ${fields} is not supported under an LLM Prompt node — it only supports ${Object.keys(
                LLM_PROMPT_TOOL_TYPE_MAP,
              )
                .map((t) => `"${t}"`)
                .join(", ")} tools.`
            : `config ${fields} does not apply to a ${
                nodeType ?? effectiveKind
              } tool node.`,
          toolId: data.toolNodeId,
          ...(nodeType ? { nodeType } : {}),
          updated: false,
          updatedFields: [],
        },
        {
          warning: `No update was applied: ${fields} ${
            ignoredConfigKeys.length === 1 ? "is not a field" : "are not fields"
          } of ${nodeType ? `a ${nodeType} node` : `a "${effectiveKind}" tool`}.`,
          action: isLlmPromptNode
            ? "Update only toolId/description/parameters (plain tools) or mcpName/mcpServerUrl/timeout (MCP tools) on this node, or build the agent with an AI Agent node (create_ai_agent), which supports knowledge and send_email tools."
            : "Check the tool's type with manage_flow_nodes { operation: 'get' } and retry with the fields that node supports.",
        },
      );
    }

    if (Object.keys(patchPayload).length > 0) {
      await this.apiClient.patch(
        `/v2.0/flows/${flowId}/chart/nodes/${data.toolNodeId}`,
        patchPayload,
      );
      if (data.name) updatedFields.push("name");
      if (patchPayload.config) updatedFields.push("config");
    }
    if (ignoredConfigKeys.length > 0) {
      skippedUpdates.push(
        `${ignoredConfigKeys.join(", ")} ${
          ignoredConfigKeys.length === 1 ? "is not a field" : "are not fields"
        } of ${nodeType ? `a ${nodeType} node` : `a "${effectiveKind}" tool`} and ${
          ignoredConfigKeys.length === 1 ? "was" : "were"
        } ignored`,
      );
    }

    // Step 2: Update child nodes for http tools (httpRequest + Code nodes)
    if (hasChildUpdates && cfg) {
      const nodes: any = await this.apiClient.get(
        `/v2.0/flows/${flowId}/chart/nodes`,
        {
          params: { limit: 200 },
        },
      );
      const rawNodes = nodes.items ?? nodes;
      const allNodes = Array.isArray(rawNodes) ? rawNodes : [];

      // Reuse the node already read above rather than a second per-node GET.
      const toolNode =
        allNodes.find((n) => (n._id || n.id) === data.toolNodeId) ??
        fetchedToolNode;
      const toolLabel: string = toolNode?.label ?? "";

      const findById = (id?: string) =>
        id ? allNodes.find((n) => (n._id || n.id) === id) : undefined;
      const findByLabelSuffix = (suffix: string, type: string) => {
        if (!toolLabel) return undefined;
        const target = `${toolLabel} - ${suffix}`;
        return allNodes.find((n) => n.type === type && n.label === target);
      };

      if (hasHttpUpdates) {
        const httpNode =
          findById(cfg.httpNodeId) ??
          findByLabelSuffix("HTTP Request", "httpRequest");
        if (httpNode) {
          const httpPatch = buildHttpNodeConfig({
            url: cfg.url,
            method: cfg.method,
            headers: cfg.headers,
            body: cfg.body,
          });
          if (Object.keys(httpPatch).length > 0) {
            await this.apiClient.patch(
              `/v2.0/flows/${flowId}/chart/nodes/${httpNode._id || httpNode.id}`,
              { config: httpPatch },
            );
            updatedFields.push("http");
          }
        } else {
          skippedUpdates.push(
            "HTTP node not found — pass config.httpNodeId (from create_tool's childNodes.httpNodeId) to update it explicitly",
          );
        }
      }

      if (cfg.preProcessCode !== undefined) {
        const preNode =
          findById(cfg.preProcessNodeId) ??
          findByLabelSuffix("Pre-Process", "code");
        if (preNode) {
          await this.apiClient.patch(
            `/v2.0/flows/${flowId}/chart/nodes/${preNode._id || preNode.id}`,
            { config: { code: cfg.preProcessCode } },
          );
          updatedFields.push("preProcessCode");
        } else if (cfg.preProcessNodeId) {
          skippedUpdates.push(
            "Pre-process Code node with the provided preProcessNodeId was not found",
          );
        } else if (toolNode) {
          await this.apiClient.post(`/v2.0/flows/${flowId}/chart/nodes`, {
            type: "code",
            extension: "@cognigy/basic-nodes",
            mode: "append",
            target: data.toolNodeId,
            label: `${toolLabel} - Pre-Process`,
            config: { code: cfg.preProcessCode },
          });
          updatedFields.push("preProcessCode");
        } else {
          skippedUpdates.push(
            "Tool node not found — cannot provision pre-process Code node",
          );
        }
      }

      if (cfg.postProcessCode !== undefined) {
        const postNode =
          findById(cfg.postProcessNodeId) ??
          findByLabelSuffix("Post-Process", "code");
        if (postNode) {
          await this.apiClient.patch(
            `/v2.0/flows/${flowId}/chart/nodes/${postNode._id || postNode.id}`,
            { config: { code: cfg.postProcessCode } },
          );
          updatedFields.push("postProcessCode");
        } else if (cfg.postProcessNodeId) {
          skippedUpdates.push(
            "Post-process Code node with the provided postProcessNodeId was not found",
          );
        } else {
          const httpAnchor =
            findById(cfg.httpNodeId) ??
            findByLabelSuffix("HTTP Request", "httpRequest");
          if (httpAnchor) {
            await this.apiClient.post(`/v2.0/flows/${flowId}/chart/nodes`, {
              type: "code",
              extension: "@cognigy/basic-nodes",
              mode: "append",
              target: httpAnchor._id || httpAnchor.id,
              label: `${toolLabel} - Post-Process`,
              config: { code: cfg.postProcessCode },
            });
            updatedFields.push("postProcessCode");
          } else {
            skippedUpdates.push(
              "HTTP Request node not found — cannot provision post-process Code node (it is wired after the HTTP Request)",
            );
          }
        }
      }

      if (cfg.toolResponseValue !== undefined) {
        const resolveCandidates = allNodes.filter(
          (n) => n.type === "aiAgentToolAnswer",
        );
        const resolveNode =
          findById(cfg.resolveNodeId) ??
          findByLabelSuffix("Resolve", "aiAgentToolAnswer") ??
          (resolveCandidates.length === 1 ? resolveCandidates[0] : undefined);
        if (resolveNode) {
          await this.apiClient.patch(
            `/v2.0/flows/${flowId}/chart/nodes/${resolveNode._id || resolveNode.id}`,
            { config: { answer: cfg.toolResponseValue } },
          );
          updatedFields.push("toolResponseValue");
        } else if (resolveCandidates.length > 1) {
          skippedUpdates.push(
            `Multiple Resolve Tool Action nodes exist and none matched the label "${toolLabel} - Resolve" — pass config.resolveNodeId (from create_tool's childNodes.resolveNodeId) to pick one`,
          );
        } else {
          skippedUpdates.push(
            "Resolve Tool Action node not found — pass config.resolveNodeId to update it explicitly",
          );
        }
      }
    }

    // `updated: true` with an empty updatedFields would read as success while
    // nothing changed — report the no-op instead.
    const nothingApplied =
      updatedFields.length === 0 && skippedUpdates.length === 0;
    const response: any = {
      toolId: data.toolNodeId,
      name: data.name ?? undefined,
      updated: !nothingApplied,
      updatedFields,
    };

    // Hints about runtime APIs the written pre/post-process code uses but
    // the Code Node runtime does not have, and readability ceilings it
    // exceeds. Prefixed with the field to fix.
    for (const field of ["preProcessCode", "postProcessCode"] as const) {
      const code = cfg?.[field];
      if (typeof code === "string" && updatedFields.includes(field)) {
        const warnings = codeNodeWarnings(code);
        if (warnings.length > 0) {
          parameterWarnings.push(`${field}: ${warnings.join(" ")}`);
        }
      }
    }

    if (nothingApplied) {
      return withHints(response, {
        warning:
          "No update was applied — none of the provided fields map onto this tool node.",
        action:
          "Read the node with manage_flow_nodes { operation: 'get' } and retry with the fields it supports.",
      });
    }

    if (skippedUpdates.length > 0) {
      // The config-key skip is pushed first, so it is the only entry when
      // nothing else was skipped — and then the child-node advice would be
      // beside the point.
      const onlyConfigKeysSkipped =
        ignoredConfigKeys.length > 0 && skippedUpdates.length === 1;
      return withHints(response, {
        warning: [
          `Some updates were skipped: ${skippedUpdates.join("; ")}`,
          ...parameterWarnings,
        ].join(" "),
        action: onlyConfigKeysSkipped
          ? "Check the tool's type with manage_flow_nodes { operation: 'get' } and retry with the fields that node supports."
          : "Child nodes may not exist yet. Use create_tool with http type to create the full node tree, or verify the tool structure.",
      });
    }

    return parameterWarnings.length > 0
      ? withHints(response, { warning: parameterWarnings.join(" ") })
      : response;
  }

  // =========================================================================
  // Tool 12: manage_flow_nodes
  // =========================================================================
  async handleManageFlowNodes(args: any): Promise<any> {
    const data = schemas.manageFlowNodesSchema.parse(args);
    const { flowId, operation } = data;

    switch (operation) {
      // ----- LIST -----
      case "list": {
        const nodes: any = await this.apiClient.get(
          `/v2.0/flows/${flowId}/chart/nodes`,
          {
            params: { limit: 200 },
          },
        );
        const items = nodes.items ?? nodes;
        if (!Array.isArray(items)) return { nodes: [] };

        return {
          nodes: items.map((n: any) => ({
            id: n._id || n.id,
            type: n.type,
            label: n.label,
            parentId: n.parentId ?? null,
            isEntryPoint: n.isEntryPoint ?? false,
            ...(n.isDisabled ? { isDisabled: true } : {}),
          })),
        };
      }

      // ----- GET -----
      case "get": {
        if (!data.nodeId) {
          return withHints(
            { error: "nodeId is required for get operation." },
            {
              action:
                'Use manage_flow_nodes { operation: "list", flowId } to find node IDs.',
            },
          );
        }

        const node: any = await this.apiClient.get(
          `/v2.0/flows/${flowId}/chart/nodes/${data.nodeId}`,
        );
        const detail = filterFlowNodeDetail(node);

        // Code nodes are TypeScript, transpiled server-side at save time.
        // hasError = true means the last saved code did not compile.
        if (detail.config?.hasError) {
          return withHints(detail, {
            warning:
              "config.hasError is true — the last saved code failed to transpile (TypeScript/syntax error).",
            action: "Fix the code and update the node.",
          });
        }
        return detail;
      }

      // ----- CREATE -----
      case "create": {
        if (!data.nodeType) {
          return withHints(
            { error: "nodeType is required for create operation." },
            {
              action: "Read the flow-nodes guide for supported node types.",
            },
          );
        }

        const entry = getNodeEntry(data.nodeType);
        if (!entry) {
          return withHints(
            {
              error: `Unsupported nodeType: "${data.nodeType}". Supported types: ${supportedNodeTypes().join(", ")}`,
            },
            {
              action:
                "Read the flow-nodes guide for the full list and config schemas.",
            },
          );
        }

        if (!data.label) {
          return withHints(
            { error: "label is required for create operation." },
            { action: "Provide a display label for the node." },
          );
        }

        const cfg = data.config ?? {};
        const aliasMap: Record<string, string[]> = {
          milliseconds: ["milliseconds", "delay"],
          key: ["key", "contextEntries"],
          value: ["value", "contextEntries"],
        };
        const missingKeys = entry.requiredConfigKeys.filter((k) => {
          const aliases = aliasMap[k] ?? [k];
          return !aliases.some((a) => cfg[a] !== undefined);
        });
        const invalidValues = invalidConfigValues(entry, cfg);
        if (invalidValues) {
          return withHints(
            { error: `Invalid config for ${data.nodeType}: ${invalidValues}` },
            { action: `Fix the config values: ${invalidValues}` },
          );
        }
        if (missingKeys.length > 0) {
          const missingKeyLabels = missingKeys.map((k) => {
            const aliases = aliasMap[k] ?? [k];
            return aliases.length > 1 ? aliases.join(" / ") : aliases[0];
          });
          return withHints(
            {
              error: `Missing required config keys for ${data.nodeType}: ${missingKeyLabels.join(", ")}`,
            },
            {
              action: `Provide the required config fields: ${missingKeyLabels.join(", ")}`,
            },
          );
        }

        const targetNodeId = data.parentNodeId;
        let mode = data.mode ?? "append";

        if (!targetNodeId) {
          return withHints(
            { error: "parentNodeId is required for create operation." },
            {
              action:
                "Specify the parentNodeId of a node inside the appropriate tool branch where the new node should be created.",
            },
          );
        }

        // Auto-rewrite appendChild → append for node types where appendChild
        // creates orphaned nodes (parentId: null).  This covers:
        //   • aiAgentJobTool / llmPromptTool — so nodes land in the tool's
        //     execution chain
        //   • then / else / case / default — branching children of if and switch
        const REWRITE_TYPES = new Set([
          "aiAgentJobTool",
          "llmPromptTool",
          "then",
          "else",
          "case",
          "default",
        ]);
        if (mode === "appendChild" && targetNodeId) {
          try {
            const targetCheck: any = await this.apiClient.get(
              `/v2.0/flows/${flowId}/chart/nodes/${targetNodeId}`,
            );
            if (targetCheck && REWRITE_TYPES.has(targetCheck.type)) {
              mode = "append";
            }
          } catch {
            // If the check fails, proceed with the original mode.
          }
        }

        // xApp guardrail: every xApp node except initAppSession needs a
        // preceding initAppSession node — it creates the session and populates
        // input.apps.url. If none exists in the flow yet, warn (non-blocking).
        const XAPP_DEPENDENT_TYPES = new Set([
          "setHTMLAppState",
          "setAdaptiveCardAppState",
          "setAppState",
          "getAppSessionPin",
        ]);
        let missingInitAppSession = false;
        if (XAPP_DEPENDENT_TYPES.has(entry.type)) {
          try {
            const existing: any = await this.apiClient.get(
              `/v2.0/flows/${flowId}/chart/nodes`,
              { params: { limit: 200 } },
            );
            const nodes: any[] = existing?.items ?? existing ?? [];
            missingInitAppSession =
              Array.isArray(nodes) &&
              !nodes.some((n: any) => n?.type === "initAppSession");
          } catch {
            // If the check fails, skip the warning and proceed.
          }
        }

        const apiConfig = data.config
          ? transformConfigForApi(entry.type, data.config)
          : undefined;

        const nodeBody = {
          type: entry.type,
          extension: entry.extension,
          mode,
          target: targetNodeId,
          label: data.label,
          ...(apiConfig && Object.keys(apiConfig).length > 0
            ? { config: apiConfig }
            : {}),
        };
        const nodesUrl = `/v2.0/flows/${flowId}/chart/nodes`;
        let createdNode: any;
        try {
          createdNode = await this.apiClient.post(nodesUrl, nodeBody);
        } catch (error) {
          // A Flow Tool's Flow takes the basic node types from its own set. The
          // kind is read only after a refusal, so other Flows pay nothing.
          const flowKind =
            entry.extension === "@cognigy/basic-nodes"
              ? await this.apiClient.get(`/v2.0/flows/${flowId}`).then(
                  (f: any) => f?.kind,
                  () => undefined,
                )
              : undefined;
          if (flowKind !== "tool") throw error;
          createdNode = await this.apiClient.post(nodesUrl, {
            ...nodeBody,
            extension: "@cognigy/basic-nodes-tool",
          });
        }

        const nodeId = createdNode._id || createdNode.id;
        const actualParentId = nodeParentId(createdNode);

        // The backend auto-creates a placeholder "unlock_account" tool (plus a
        // non-deletable llmPromptDefault branch) under a new LLM Prompt node —
        // UI preview cruft the LLM would otherwise see as a real tool.
        let placeholderToolsRemoved: string[] = [];
        if (entry.type === "llmPromptV2") {
          let preferredLocaleId: string | undefined;
          try {
            const flowMeta: any = await this.apiClient.get(
              `/v2.0/flows/${flowId}`,
            );
            preferredLocaleId = flowMeta?.localeReference ?? flowMeta?.localeId;
          } catch {
            // Locale is an optimization for multi-locale flows; proceed without it.
          }
          placeholderToolsRemoved = await this.removePlaceholderTools(
            flowId,
            nodeId,
            "llmPromptTool",
            preferredLocaleId,
          );
        }

        const result = {
          nodeId,
          type: entry.type,
          label: data.label,
          ...(actualParentId ? { parentId: actualParentId } : {}),
          targetNodeId,
          mode,
          configApplied: data.config ? Object.keys(data.config) : [],
          // Only when something was actually deleted — a node whose children
          // the server pruned should say which ones.
          ...(placeholderToolsRemoved.length > 0
            ? { placeholderToolsRemoved }
            : {}),
        };

        // Hints about runtime APIs the code uses but the Code Node runtime
        // does not have; the node was created regardless.
        const { warnings: codeWarnings, fix: codeFix } =
          entry.type === "code" && typeof data.config?.code === "string"
            ? codeNodeHints(data.config.code)
            : { warnings: [], fix: "" };
        if (codeWarnings.length > 0) {
          return withRenderSuggestion(
            withHints(result, {
              warning: codeWarnings.join(" "),
              action: `The node was created. ${codeFix} with manage_flow_nodes update.`,
            }),
            flowId,
            nodeId,
          );
        }

        if (missingInitAppSession) {
          return withRenderSuggestion(
            withHints(result, {
              warning:
                "No xApp: Init Session (initAppSession) node exists in this flow. Every xApp node needs one, and it must run before this node — it creates the session and populates input.apps.url. (This check only verifies presence, not execution order.)",
              action:
                "Add an initAppSession node and ensure it runs before this xApp node (earlier in the same tool branch).",
            }),
            flowId,
            nodeId,
          );
        }

        return withRenderSuggestion(result, flowId, nodeId);
      }

      // ----- UPDATE -----
      case "update": {
        if (!data.nodeId) {
          return withHints(
            { error: "nodeId is required for update operation." },
            {
              action:
                'Use manage_flow_nodes { operation: "list", flowId } to find node IDs.',
            },
          );
        }

        if (!data.config && !data.label) {
          return withHints(
            { error: "Nothing to update. Provide at least label or config." },
            { action: "Include fields to update in the request." },
          );
        }

        const patchPayload: any = {};
        if (data.label) patchPayload.label = data.label;
        // Declared outside the `if` so the post-write Code Node hints below
        // can see the type fetched here.
        let nodeType = "";
        if (data.config) {
          const existingNode: any = await this.apiClient.get(
            `/v2.0/flows/${flowId}/chart/nodes/${data.nodeId}`,
          );
          nodeType = existingNode?.type ?? "";

          const existingEntry = getNodeEntry(nodeType);
          const invalidValues =
            existingEntry && invalidConfigValues(existingEntry, data.config);
          if (invalidValues) {
            return withHints(
              { error: `Invalid config for ${nodeType}: ${invalidValues}` },
              { action: `Fix the config values: ${invalidValues}` },
            );
          }

          // Strip server-computed, read-only fields before merging them back
          // into the PATCH. `transpiled` (a code node's compiled JS) can be
          // ~200k chars, and echoing `hasError` back is meaningless.
          const existingConfig = { ...(existingNode?.config ?? {}) };
          delete existingConfig.transpiled;
          delete existingConfig.hasError;
          if (existingConfig.mock && typeof existingConfig.mock === "object") {
            existingConfig.mock = { ...existingConfig.mock };
            delete existingConfig.mock.transpiled;
            delete existingConfig.mock.hasError;
          }

          // Handle case node updates — the Cognigy API expects exactly
          // { config: { case: { value: "..." } } } with no extra fields merged in.
          if (nodeType === "case") {
            if (data.config.value !== undefined) {
              patchPayload.config = { case: { value: data.config.value } };
            }
          }
          // Handle switch node updates — if cases array is provided, patch each
          // child case node with its value, then update the switch node itself.
          else if (nodeType === "switch" && Array.isArray(data.config.cases)) {
            const casesToUpdate = data.config.cases;
            const caseResults: any[] = [];
            for (const c of casesToUpdate) {
              if (!c.id || c.value === undefined) continue;
              try {
                await this.apiClient.patch(
                  `/v2.0/flows/${flowId}/chart/nodes/${c.id}`,
                  { config: { case: { value: c.value } } },
                );
                caseResults.push({ id: c.id, value: c.value, updated: true });
              } catch (err: any) {
                caseResults.push({
                  id: c.id,
                  value: c.value,
                  updated: false,
                  error: err.message,
                });
              }
            }
            // Update the switch node itself (without the cases array)
            const { cases: _cases, ...switchConfig } = data.config;
            if (Object.keys(switchConfig).length > 0) {
              const transformed = transformConfigForApi(nodeType, switchConfig);
              patchPayload.config = deepMerge(existingConfig, transformed);
            }
            if (Object.keys(patchPayload).length > 0) {
              await this.apiClient.patch(
                `/v2.0/flows/${flowId}/chart/nodes/${data.nodeId}`,
                patchPayload,
              );
            }
            return withRenderSuggestion(
              {
                updated: true,
                nodeId: data.nodeId,
                ...(data.label ? { label: data.label } : {}),
                ...(data.config
                  ? { configUpdated: Object.keys(data.config) }
                  : {}),
                casesUpdated: caseResults,
              },
              flowId,
              data.nodeId,
            );
          } else {
            const transformed = transformConfigForApi(nodeType, data.config);
            patchPayload.config = deepMerge(existingConfig, transformed);
            // A Flow Tool's result is one document too: merging would keep fields it dropped.
            if (
              nodeType.startsWith("resolveToolResult") &&
              transformed.resultJson !== undefined
            )
              patchPayload.config.resultJson = transformed.resultJson;
            // A card is a whole document: merging would keep keys the new card
            // dropped (and raw-card keys on legacy unwrapped nodes), so replace it.
            const card = transformed.say?._cognigy?._default?._adaptiveCard;
            if (card) {
              const say = patchPayload.config.say;
              for (const channel of [say._cognigy, say._data?._cognigy]) {
                if (channel?._default) channel._default._adaptiveCard = card;
              }
            }
          }
        }

        await this.apiClient.patch(
          `/v2.0/flows/${flowId}/chart/nodes/${data.nodeId}`,
          patchPayload,
        );

        const result = {
          updated: true,
          nodeId: data.nodeId,
          ...(data.label ? { label: data.label } : {}),
          ...(data.config ? { configUpdated: Object.keys(data.config) } : {}),
        };

        // Hints about runtime APIs the code uses but the Code Node runtime
        // does not have; the node was updated regardless.
        const { warnings: codeWarnings, fix: codeFix } =
          nodeType === "code" && typeof data.config?.code === "string"
            ? codeNodeHints(data.config.code)
            : { warnings: [], fix: "" };

        // The PATCH response echoes the input config without the server-computed
        // `hasError` (transpilation runs after the write). When code was edited,
        // read the node back to detect a transpile failure and surface it.
        if (data.config?.code !== undefined) {
          try {
            const saved: any = await this.apiClient.get(
              `/v2.0/flows/${flowId}/chart/nodes/${data.nodeId}`,
            );
            if (saved?.config?.hasError) {
              return withRenderSuggestion(
                withHints(result, {
                  warning: [
                    "Node saved, but config.hasError is true — the code failed to transpile (TypeScript/syntax error).",
                    ...codeWarnings,
                  ].join(" "),
                  action: "Fix the code and update again.",
                }),
                flowId,
                data.nodeId,
              );
            }
          } catch {
            // Non-fatal — the update itself succeeded.
          }
        }
        if (codeWarnings.length > 0) {
          return withRenderSuggestion(
            withHints(result, {
              warning: codeWarnings.join(" "),
              action: `The node was updated. ${codeFix} with another update.`,
            }),
            flowId,
            data.nodeId,
          );
        }
        return withRenderSuggestion(result, flowId, data.nodeId);
      }

      // ----- DELETE -----
      case "delete": {
        if (!data.nodeId) {
          return withHints(
            { error: "nodeId is required for delete operation." },
            {
              action:
                'Use manage_flow_nodes { operation: "list", flowId } to find node IDs.',
            },
          );
        }

        await this.apiClient.delete(
          `/v2.0/flows/${flowId}/chart/nodes/${data.nodeId}`,
        );

        // No focus on delete — the node is gone; just suggest a fresh render.
        return withRenderSuggestion(
          { deleted: true, nodeId: data.nodeId },
          flowId,
        );
      }

      // ----- RENDER -----
      case "render": {
        // Topology (start→next chain + children) comes from the chart endpoint;
        // node labels come from the node-list endpoint. Merge the two.
        let chart: any;
        try {
          chart = await this.apiClient.get(`/new/v2.0/flows/${flowId}/chart`);
        } catch {
          return withHints(
            { error: "Could not load flow chart." },
            {
              action:
                "Verify flowId. Use list_resources { resourceType: 'flow', projectId }.",
            },
          );
        }

        try {
          const list: any = await this.apiClient.get(
            `/v2.0/flows/${flowId}/chart/nodes`,
            { params: { limit: 200 } },
          );
          const items = list.items ?? list;
          if (Array.isArray(items)) {
            const byId = new Map<string, any>(
              items.map((n: any) => [n._id || n.id, n]),
            );
            for (const n of chart.nodes ?? []) {
              const listed = byId.get(n._id || n.id);
              if (!n.label && listed?.label) n.label = listed.label;
              if (listed?.isDisabled) n.isDisabled = true;
            }
          }
        } catch {
          // Labels are optional — the serializer falls back to preview/type.
        }
        // Disabled nodes are skipped at runtime, so they are not drawn.
        chart = omitDisabled(chart);

        const format = data.format ?? "both";
        const showLegend = data.legend ?? true;
        const result: any = {};
        if (format === "ascii" || format === "both") {
          result.ascii = chartToAscii(chart, data.focus);
        }
        if (format === "mermaid" || format === "both") {
          result.mermaid = chartToMermaid(chart, data.focus, {
            legend: showLegend,
          });
        }
        // A shape/edge key for exactly the elements present in this flow (the
        // model can print it as a short list; the HTML always draws it).
        if (showLegend) result.legend = chartLegend(chart);

        if (data.writeHtml) {
          const html = chartToHtml(chart, {
            title: `Flow ${flowId}`,
            focusId: data.focus,
            mermaidJs: loadMermaidJs(), // inline for offline; undefined → CDN
          });
          const file = join(tmpdir(), `cognigy-flow-${flowId}.html`);
          writeFileSync(file, html, "utf8");
          result.htmlPath = file;
          result.htmlUrl = pathToFileURL(file).href;

          // Open the file in the user's default browser by default whenever an
          // HTML view is written — the whole point of writeHtml is to look at
          // it. Safe: the MCP server runs on the user's own machine. Pass
          // openInBrowser:false to only get the path back without opening.
          if (data.openInBrowser !== false) {
            try {
              const isWin = process.platform === "win32";
              const opener = isWin
                ? "start"
                : process.platform === "darwin"
                  ? "open"
                  : "xdg-open";
              // On Windows `start` is a cmd.exe builtin whose first quoted arg
              // is the window TITLE — pass an empty title so a path containing
              // spaces isn't swallowed as the title and the file still opens.
              const openerArgs = isWin ? ['""', file] : [file];
              spawn(opener, openerArgs, {
                detached: true,
                stdio: "ignore",
                shell: isWin,
              }).unref();
              result.opened = true;
            } catch {
              result.opened = false;
            }
          }
        }

        const baseAction =
          "CRITICAL — how to deliver the diagram so it renders natively (zoomable, mobile-friendly): create a native Mermaid/diagram ARTIFACT whose content is EXACTLY the `mermaid` string (titled e.g. Flow: <flow name>). Only a native mermaid artifact produces the interactive 'Download and open · MERMAID' card that works on phones. HARD RULES: (1) Do NOT wrap the mermaid in an HTML page/artifact or a generic HTML 'visualize' widget/connector — an HTML-embedded diagram is not mobile-friendly and is the wrong result. (2) Do NOT paste the mermaid as an inline ```mermaid fenced code block — it renders as plain text or a tiny thumbnail. Use ONLY a native mermaid-type artifact. Keep ALL other content — commentary, the `legend`, the `ascii` tree — OUTSIDE the artifact, in the normal message text. The `ascii` tree is only a fallback for clients with no mermaid-artifact support at all (e.g. a terminal); the rich HTML file (writeHtml) is only for opening in a desktop browser, never for rendering inside the chat.";

        const htmlAction = result.htmlUrl
          ? ` A rich, zoomable HTML view was written to the user's OWN local machine (this MCP server runs locally, on the same computer as the user) — it is NOT in your sandbox and needs no upload. Do NOT try to read, fetch, open, download, or "package" the file, and do NOT regenerate it yourself — it is already complete and self-contained.${
              result.opened
                ? " It was opened in the user's default browser automatically; also give them the `htmlUrl`/`htmlPath` in case it did not."
                : ' Simply tell the user to open it in a browser, giving them the `htmlUrl` (a file:// link) and the plain `htmlPath`, e.g. "Open this in your browser: <htmlUrl>".'
            }`
          : ` Then, on its own line, proactively offer the rich view — e.g. "Want a rich, zoomable HTML diagram you can open in a browser? (yes)". If the user agrees, re-call this operation with writeHtml:true (it opens in the browser automatically), same flowId/focus. The file is written to the user's own machine; just hand them the returned htmlUrl/htmlPath — do not try to access it yourself.`;

        return withHints(result, { action: baseAction + htmlAction });
      }

      default:
        throw new Error(`Unknown operation: ${operation}`);
    }
  }

  // =========================================================================
  // Tool 11: manage_webchat
  // =========================================================================
  async handleManageWebchat(args: any): Promise<any> {
    const data = schemas.manageWebchatSchema.parse(args);

    const webchatSettings = buildWebchatSettings(data);
    const settingsKeys = Object.keys(webchatSettings).filter(
      (k) => k !== "demoWebchat",
    );
    const hasSettings = settingsKeys.length > 0;

    let endpointId = data.endpointId ?? null;

    // CREATE when no endpointId provided, UPDATE when endpointId is explicit
    if (!endpointId) {
      if (!data.projectId) {
        return withHints(
          { error: "projectId is required to create a webchat endpoint." },
          {
            action:
              "Provide projectId. Use list_resources { resourceType: 'project' } to find one.",
          },
        );
      }
      if (!data.flowId && !data.agentId) {
        return withHints(
          {
            error:
              "flowId or agentId is required to create a webchat endpoint. To update an existing one, provide endpointId instead.",
          },
          {
            action:
              "Pass agentId for an AI Agent (list_resources { resourceType: 'agent', projectId }), or flowId for a legacy agent's or any other flow.",
          },
        );
      }

      const localeId = await resolveEndpointLocaleId(
        this.apiClient,
        data.projectId,
        data.flowId,
      );

      const createPayload: any = {
        projectId: data.projectId,
        entrypoint: data.projectId,
        channel: "webchat3",
        name: data.name || "Webchat",
        ...(await this.newEndpointTarget(
          data.projectId,
          data.flowId,
          data.agentId,
        )),
      };
      if (localeId) createPayload.localeId = localeId;

      try {
        const createdEndpoint: any = await this.apiClient.post(
          "/v2.0/endpoints",
          createPayload,
        );
        endpointId = createdEndpoint._id || createdEndpoint.id;

        // Re-fetch to guarantee URLToken and full settings are available
        let endpoint: any = await this.apiClient.get(
          `/v2.0/endpoints/${endpointId}`,
        );

        let settingsApplied = false;
        if (hasSettings) {
          try {
            const mergedSettings = this.mergeWebchatSettings(
              endpoint.settings ?? {},
              webchatSettings,
            );
            await this.apiClient.patch(`/v2.0/endpoints/${endpointId}`, {
              settings: mergedSettings,
            });
            endpoint = await this.apiClient.get(
              `/v2.0/endpoints/${endpointId}`,
            );
            settingsApplied = true;
          } catch {
            // Settings patch failed but endpoint was created — continue
          }
        }

        const response = this.buildWebchatResponse({
          created: true,
          endpointId: endpointId!,
          endpoint,
          settingsKeys: settingsApplied ? settingsKeys : [],
        });
        if (hasSettings && !settingsApplied) {
          return withHints(response, {
            warning: "Endpoint created but settings failed to apply.",
            action: `Retry settings by calling manage_webchat { endpointId: "${endpointId}", ...settings }`,
          });
        }
        return response;
      } catch (error: any) {
        return withHints(
          { error: `Failed to create webchat endpoint: ${error.message}` },
          {
            action: "Check projectId and flowId, then retry.",
          },
        );
      }
    }

    // UPDATE: patch existing endpoint
    if (!data.name && !data.flowId && !data.agentId && !hasSettings) {
      const ep = await this.safeGetEndpoint(endpointId);
      if (ep) {
        return this.buildWebchatResponse({
          endpointId: endpointId!,
          endpoint: ep,
          settingsKeys: [],
          note: "No changes requested. Returning current endpoint info.",
        });
      }
      return withHints(
        {
          error:
            "Nothing to update. Provide at least one setting group or name.",
        },
        {
          action:
            "Include layout, behavior, homeScreen, or other setting groups.",
        },
      );
    }

    try {
      // Read-merge-write: fetch full settings, merge our changes, send complete object
      const fullEndpoint: any = await this.apiClient.get(
        `/v2.0/endpoints/${endpointId}`,
      );
      const existingSettings = fullEndpoint.settings ?? {};
      const mergedSettings = this.mergeWebchatSettings(
        existingSettings,
        webchatSettings,
      );

      const patchPayload: any = { settings: mergedSettings };
      if (data.name) patchPayload.name = data.name;
      // Set all three target fields, or an endpoint on an AI Agent ignores a new flowId.
      if (data.flowId || data.agentId)
        Object.assign(
          patchPayload,
          await this.newEndpointTarget(
            data.projectId ?? endpointProjectId(fullEndpoint),
            data.flowId,
            data.agentId,
          ),
        );

      await this.apiClient.patch(`/v2.0/endpoints/${endpointId}`, patchPayload);
      const endpoint: any = await this.apiClient.get(
        `/v2.0/endpoints/${endpointId}`,
      );

      return this.buildWebchatResponse({
        updated: true,
        endpointId: endpointId!,
        endpoint,
        settingsKeys,
      });
    } catch (error: any) {
      return withHints(
        { error: `Failed to update webchat endpoint: ${error.message}` },
        {
          action: "Verify endpointId and settings, then retry.",
        },
      );
    }
  }

  // =========================================================================
  // Tool 17: manage_a2a_server
  // =========================================================================
  async handleManageA2AServer(args: any): Promise<any> {
    const data = schemas.manageA2AServerSchema.parse(args);

    const settings: Record<string, any> = {};
    if (data.agentName !== undefined) settings.agentName = data.agentName;
    if (data.agentDescription !== undefined)
      settings.agentDescription = data.agentDescription;
    if (data.skills !== undefined) settings.skills = data.skills;
    if (data.enableStreaming !== undefined)
      settings.enableStreaming = data.enableStreaming;
    if (data.authenticationType !== undefined) {
      settings.a2aServerEndpointAuthentication = {
        authenticationType: data.authenticationType,
      };
    }
    const hasSettings = Object.keys(settings).length > 0;

    let endpointId = data.endpointId ?? null;

    // CREATE when no endpointId provided, UPDATE when endpointId is explicit
    if (!endpointId) {
      if (!data.projectId) {
        return withHints(
          { error: "projectId is required to create an A2A server endpoint." },
          {
            action:
              "Provide projectId. Use list_resources { resourceType: 'project' } to find one.",
          },
        );
      }
      if (!data.flowId) {
        return withHints(
          {
            error:
              "flowId is required to create an A2A server endpoint. To update an existing one, provide endpointId instead.",
          },
          {
            action:
              "Provide flowId. Use list_resources { resourceType: 'flow', projectId } to find one, or create an agent first with create_ai_agent.",
          },
        );
      }

      const localeId = await resolveEndpointLocaleId(
        this.apiClient,
        data.projectId,
        data.flowId,
      );

      const createPayload: any = {
        projectId: data.projectId,
        entrypoint: data.projectId,
        channel: "a2aServer",
        flowId: data.flowId,
        name: data.name || "A2A Server",
        targetType: "flow",
        agentId: "",
      };
      if (localeId) createPayload.localeId = localeId;

      try {
        const createdEndpoint: any = await this.apiClient.post(
          "/v2.0/endpoints",
          createPayload,
        );
        endpointId = createdEndpoint._id || createdEndpoint.id;
      } catch (error: any) {
        return withHints(
          { error: `Failed to create A2A server endpoint: ${error.message}` },
          {
            action: "Check projectId and flowId, then retry.",
          },
        );
      }

      // The endpoint exists from here on. A failure below must not read as
      // "creation failed" — a retry of the create would make a duplicate.
      try {
        let endpoint: any = await this.apiClient.get(
          `/v2.0/endpoints/${endpointId}`,
        );

        let settingsApplied = false;
        if (hasSettings) {
          try {
            const mergedSettings = deepMerge(endpoint.settings ?? {}, settings);
            await this.apiClient.patch(`/v2.0/endpoints/${endpointId}`, {
              settings: mergedSettings,
            });
            endpoint = await this.apiClient.get(
              `/v2.0/endpoints/${endpointId}`,
            );
            settingsApplied = true;
          } catch {
            // Settings patch failed but endpoint was created — continue
          }
        }

        const response = await this.buildA2AServerResponse({
          created: true,
          endpointId: endpointId!,
          endpoint,
        });
        if (hasSettings && !settingsApplied) {
          return withHints(response, {
            warning: "Endpoint created but settings failed to apply.",
            action: `Retry settings by calling manage_a2a_server { endpointId: "${endpointId}", ...settings }`,
          });
        }
        return response;
      } catch (error: any) {
        return withHints(
          {
            created: true,
            endpointId,
            name: createPayload.name,
            channel: "a2aServer",
            error: `Endpoint created, but reading it back failed: ${error.message}`,
          },
          {
            warning:
              "The A2A server endpoint WAS created. Do not retry the create — that would add a second endpoint.",
            action: `Call manage_a2a_server { endpointId: "${endpointId}" } to get its agentBaseUrl and live check${
              hasSettings ? ", passing the Agent Card settings again" : ""
            }.`,
          },
        );
      }
    }

    // UPDATE: patch existing endpoint
    if (!data.name && !data.flowId && !hasSettings) {
      const ep = await this.safeGetEndpoint(endpointId);
      if (ep && ep.channel !== "a2aServer") {
        return notA2AServerEndpoint(endpointId!, ep.channel);
      }
      if (ep) {
        return await this.buildA2AServerResponse({
          endpointId: endpointId!,
          endpoint: ep,
          note: "No changes requested. Returning current endpoint info.",
        });
      }
      return withHints(
        {
          error:
            "Nothing to update. Provide at least one of name, agentName, agentDescription, skills, enableStreaming, authenticationType.",
        },
        { action: "Include fields to update." },
      );
    }

    try {
      const fullEndpoint: any = await this.apiClient.get(
        `/v2.0/endpoints/${endpointId}`,
      );
      if (fullEndpoint?.channel !== "a2aServer") {
        return notA2AServerEndpoint(endpointId!, fullEndpoint?.channel);
      }
      const existingSettings = fullEndpoint.settings ?? {};
      const mergedSettings = deepMerge(existingSettings, settings);

      const patchPayload: any = { settings: mergedSettings };
      if (data.name) patchPayload.name = data.name;
      if (data.flowId) patchPayload.flowId = data.flowId;

      await this.apiClient.patch(`/v2.0/endpoints/${endpointId}`, patchPayload);
      const endpoint: any = await this.apiClient.get(
        `/v2.0/endpoints/${endpointId}`,
      );

      return await this.buildA2AServerResponse({
        updated: true,
        endpointId: endpointId!,
        endpoint,
      });
    } catch (error: any) {
      return withHints(
        { error: `Failed to update A2A server endpoint: ${error.message}` },
        { action: "Verify endpointId and settings, then retry." },
      );
    }
  }

  /**
   * GET the Agent Card and report whether the A2A server is actually alive.
   * Fire-and-report rather than fire-and-forget: never throws, just reduces
   * to { reachable: false, error } so a dead agent never blocks the response.
   */
  private async checkA2AAgentCard(agentCardUrl: string): Promise<{
    reachable: boolean;
    agentName?: string;
    skills?: string[];
    error?: string;
  }> {
    try {
      // Endpoint traffic does not go through CognigyApiClient, so it needs the
      // proxy wiring of its own (same as talk_to_agent).
      const res = await axios.get(agentCardUrl, {
        timeout: 5000,
        ...getProxyAxiosOptions(agentCardUrl),
        beforeRedirect: applyProxyToRedirect,
      });
      const card = res.data ?? {};
      return {
        reachable: true,
        agentName: card.name,
        skills: Array.isArray(card.skills)
          ? card.skills.map((s: any) => s.id ?? s.name)
          : undefined,
      };
    } catch (error: any) {
      return {
        reachable: false,
        error: error.response ? `HTTP ${error.response.status}` : error.message,
      };
    }
  }

  private async buildA2AServerResponse(opts: {
    created?: boolean;
    updated?: boolean;
    endpointId: string;
    endpoint: any;
    note?: string;
  }): Promise<any> {
    const { endpoint } = opts;
    // The a2aServer channel is served under a distinct /a2a/v1/ path prefix —
    // unlike every other channel (rest, webchat3, mcpServer, ...), which are
    // served directly at endpointBaseUrl/<URLToken>. Getting this wrong is a
    // silent 404 on both discovery and every subsequent task call.
    const agentBaseUrl =
      endpoint.URLToken && this.endpointBaseUrl
        ? `${this.endpointBaseUrl}/a2a/v1/${endpoint.URLToken}`
        : undefined;
    const agentCardUrl = agentBaseUrl
      ? `${agentBaseUrl}/.well-known/agent.json`
      : undefined;
    const authenticationType =
      endpoint.settings?.a2aServerEndpointAuthentication?.authenticationType;

    const result: any = {};
    if (opts.created) result.created = true;
    if (opts.updated) result.updated = true;
    result.endpointId = opts.endpointId;
    result.name = endpoint.name;
    result.channel = endpoint.channel;
    result.agentBaseUrl = agentBaseUrl;
    result.agentCardUrl = agentCardUrl;
    result.settings = {
      agentName: endpoint.settings?.agentName,
      agentDescription: endpoint.settings?.agentDescription,
      skills: endpoint.settings?.skills,
      enableStreaming: endpoint.settings?.enableStreaming,
      authenticationType,
    };
    if (agentCardUrl) {
      // Agent Card discovery is open even when the endpoint requires an API
      // key (the key guards message requests only), so always probe.
      result.liveCheck = await this.checkA2AAgentCard(agentCardUrl);
    }
    if (opts.note) result.note = opts.note;
    return result;
  }

  /**
   * Build a consistent webchat response. The demo URL is always the top-level
   * field so the LLM surfaces it by default. Integration details (configUrl,
   * embeddingSnippet) are nested under _integration so the LLM only mentions
   * them when the user explicitly asks about embedding.
   */
  private buildWebchatResponse(opts: {
    created?: boolean;
    updated?: boolean;
    endpointId: string;
    endpoint: any;
    settingsKeys: string[];
    note?: string;
  }): any {
    const { endpoint } = opts;
    const demoWebchatUrl = this.buildDemoWebchatUrl(endpoint);
    const configUrl = this.buildConfigUrl(endpoint);

    const result: any = {};
    if (opts.created) result.created = true;
    if (opts.updated) result.updated = true;
    result.endpointId = opts.endpointId;
    result.name = endpoint.name;
    result.channel = endpoint.channel ?? "webchat3";
    result.demoWebchatUrl = demoWebchatUrl;
    if (opts.settingsKeys.length > 0)
      result.settingsApplied = opts.settingsKeys;
    if (opts.note) result.note = opts.note;

    result._integration = {
      configUrl,
      embeddingSnippet: `<script src="https://github.com/Cognigy/Webchat/releases/latest/download/webchat.js"></script>\n<script>window.cognigyWebchat.open({ configUrl: "${configUrl}" });</script>`,
    };

    result._instruction =
      "ALWAYS show demoWebchatUrl to the user as a clickable link. This is the live demo page they can open in a browser right now. Only mention _integration details if the user asks about embedding or deploying to their website.";

    return result;
  }

  /**
   * Merge partial webchat settings into a full existing settings object.
   * The v3 API validation destructures nested groups (colors, layout, behavior,
   * startBehavior, demoWebchat, fileStorageSettings, chatOptions) and crashes
   * if any top-level group is missing. We must send the complete settings object.
   */
  private mergeWebchatSettings(
    existing: Record<string, any>,
    updates: Record<string, any>,
  ): Record<string, any> {
    return deepMerge(existing, updates);
  }

  private async safeGetEndpoint(endpointId: string): Promise<any> {
    try {
      return await this.apiClient.get(`/v2.0/endpoints/${endpointId}`);
    } catch {
      return null;
    }
  }

  private buildDemoWebchatUrl(endpoint: any): string | undefined {
    if (!endpoint.URLToken || !this.webchatBaseUrl) return undefined;
    return `${this.webchatBaseUrl}/v3/${endpoint.URLToken}`;
  }

  private buildConfigUrl(endpoint: any): string {
    if (!endpoint.URLToken) return "URL not available";
    return `${this.endpointBaseUrl}/${endpoint.URLToken}`;
  }

  // =========================================================================
  // Voice Gateway
  // =========================================================================

  async handleManageVoiceGateway(args: any): Promise<any> {
    const data = schemas.manageVoiceGatewaySchema.parse(args);

    let endpointId = data.endpointId ?? null;

    // ---- CREATE ----
    if (!endpointId) {
      if (!data.projectId) {
        return withHints(
          {
            error: "projectId is required to create a voice gateway endpoint.",
          },
          {
            action:
              "Provide projectId. Use list_resources { resourceType: 'project' } to find one.",
          },
        );
      }
      if (!data.flowId && !data.agentId) {
        return withHints(
          {
            error:
              "flowId or agentId is required to create a voice gateway endpoint. To update an existing one, provide endpointId instead.",
          },
          {
            action:
              "Pass agentId for an AI Agent (list_resources { resourceType: 'agent', projectId }), or flowId for a legacy agent's or any other flow.",
          },
        );
      }

      // Resolve locale — the flow's when the project has several, else primary
      const localeId = await resolveEndpointLocaleId(
        this.apiClient,
        data.projectId,
        data.flowId,
      );

      // Step 1: Create voiceGateway2 endpoint
      const createPayload: any = {
        projectId: data.projectId,
        entrypoint: data.projectId,
        channel: "voiceGateway2",
        name: data.name || "Voice Gateway",
        ...(await this.newEndpointTarget(
          data.projectId,
          data.flowId,
          data.agentId,
        )),
      };
      if (localeId) createPayload.localeId = localeId;

      let endpoint: any;
      try {
        const created: any = await this.apiClient.post(
          "/new/v2.0/endpoints",
          createPayload,
        );
        endpointId = created._id || created.id;
        endpoint = await this.apiClient.get(
          `/new/v2.0/endpoints/${endpointId}`,
        );
      } catch (error: any) {
        return withHints(
          {
            error: `Failed to create voice gateway endpoint: ${error.message}`,
          },
          {
            action: "Check projectId and flowId, then retry.",
          },
        );
      }

      // Step 2: Provision WebRTC client
      const userWidgetConfig = data.webrtcWidgetConfig ?? {};
      const webrtcWidgetConfig = {
        label: userWidgetConfig.label ?? "",
        active: true,
        theme: userWidgetConfig.theme ?? "DARK_MODE",
        transcription: {
          enabled: userWidgetConfig.transcription?.enabled ?? true,
          backgroundMode:
            userWidgetConfig.transcription?.backgroundMode ?? "transparent",
        },
        demoPage: {
          background: {
            mode: userWidgetConfig.demoPage?.background?.mode ?? "color",
            color: userWidgetConfig.demoPage?.background?.color ?? "#FFFFFF",
          },
          position: userWidgetConfig.demoPage?.position ?? "centered",
        },
        ...(userWidgetConfig.avatarLogoUrl
          ? { avatarLogoUrl: userWidgetConfig.avatarLogoUrl }
          : {}),
        ...(userWidgetConfig.tagline
          ? { tagline: userWidgetConfig.tagline }
          : {}),
      };

      try {
        await this.apiClient.patch(`/new/v2.0/endpoints/${endpointId}`, {
          createWebrtcClient: true,
          channel: "voiceGateway2",
          name: endpoint.name,
          URLToken: endpoint.URLToken,
          localeId: endpoint.localeId ?? localeId,
          webrtcWidgetConfig,
        });
        endpoint = await this.apiClient.get(
          `/new/v2.0/endpoints/${endpointId}`,
        );
      } catch (error: any) {
        // Endpoint created but WebRTC failed — still return what we have
        return withHints(
          this.buildVoiceGatewayResponse({
            created: true,
            endpointId: endpointId!,
            endpoint,
            webrtcProvisioned: false,
          }),
          {
            warning: `Endpoint created but WebRTC client provisioning failed: ${error.message}`,
            // Click-to-call needs the project's voice preview provider, for AI Agents too.
            action: /voice preview/i.test(error.message)
              ? `Set the project's voice preview first: manage_settings { operation: "set_voice_preview", projectId: "${data.projectId}", provider, isNiceProvided: true } with a niceProvided speech_provider vendor, else the provider's Connection. Then retry manage_voice_gateway { endpointId: "${endpointId}" }.`
              : `Retry by calling manage_voice_gateway { endpointId: "${endpointId}" }`,
          },
        );
      }

      return this.buildVoiceGatewayResponse({
        created: true,
        endpointId: endpointId!,
        endpoint,
        webrtcProvisioned: true,
      });
    }

    // ---- UPDATE ----
    try {
      let endpoint: any = await this.apiClient.get(
        `/new/v2.0/endpoints/${endpointId}`,
      );

      const patchPayload: any = {};
      if (data.name) patchPayload.name = data.name;
      // Set all three target fields, or an endpoint on an AI Agent ignores a new flowId.
      if (data.flowId || data.agentId)
        Object.assign(
          patchPayload,
          await this.newEndpointTarget(
            data.projectId ?? endpointProjectId(endpoint),
            data.flowId,
            data.agentId,
          ),
        );

      if (data.webrtcWidgetConfig) {
        const existing = endpoint.webrtcWidgetConfig ?? {};
        patchPayload.webrtcWidgetConfig = {
          ...existing,
          ...data.webrtcWidgetConfig,
          transcription: {
            ...(existing.transcription ?? {}),
            ...(data.webrtcWidgetConfig.transcription ?? {}),
          },
          demoPage: {
            ...(existing.demoPage ?? {}),
            ...(data.webrtcWidgetConfig.demoPage ?? {}),
            background: {
              ...(existing.demoPage?.background ?? {}),
              ...(data.webrtcWidgetConfig.demoPage?.background ?? {}),
            },
          },
        };
      }

      // If no WebRTC client yet, provision it
      if (!endpoint.webrtcClient) {
        patchPayload.createWebrtcClient = true;
        patchPayload.channel = "voiceGateway2";
        patchPayload.URLToken = endpoint.URLToken;
        // service-api reads these from the body, not the stored endpoint, and
        // answers "Mandatory fields missing" without them (same as create).
        patchPayload.name ??= endpoint.name;
        patchPayload.localeId ??= endpoint.localeId;
        if (!patchPayload.webrtcWidgetConfig) {
          patchPayload.webrtcWidgetConfig = {
            label: "",
            active: true,
            theme: "DARK_MODE",
            transcription: { enabled: true, backgroundMode: "transparent" },
            demoPage: {
              background: { mode: "color", color: "#FFFFFF" },
              position: "centered",
            },
          };
        }
      }

      if (Object.keys(patchPayload).length === 0) {
        return this.buildVoiceGatewayResponse({
          endpointId: endpointId!,
          endpoint,
          webrtcProvisioned: !!endpoint.webrtcClient,
          note: "No changes requested. Returning current endpoint info.",
        });
      }

      await this.apiClient.patch(
        `/new/v2.0/endpoints/${endpointId}`,
        patchPayload,
      );
      endpoint = await this.apiClient.get(`/new/v2.0/endpoints/${endpointId}`);

      return this.buildVoiceGatewayResponse({
        updated: true,
        endpointId: endpointId!,
        endpoint,
        webrtcProvisioned: !!endpoint.webrtcClient,
      });
    } catch (error: any) {
      return withHints(
        { error: `Failed to update voice gateway endpoint: ${error.message}` },
        {
          action: "Verify endpointId and settings, then retry.",
        },
      );
    }
  }

  // =========================================================================
  // Settings
  // =========================================================================

  private static readonly SPEECH_PROVIDER_TYPE_MAP: Record<string, string> = {
    microsoft: "MicrosoftSpeechProvider",
    google: "GoogleSpeechProvider",
    aws: "AWSSpeechProvider",
    deepgram: "DeepgramSpeechProvider",
    elevenlabs: "ElevenLabsSpeechProvider",
  };

  async handleManageSettings(args: any): Promise<any> {
    const data = schemas.manageSettingsSchema.parse(args);

    switch (data.operation) {
      case "set_voice_preview": {
        const { projectId, provider } = data;
        let connectionRefId = data.connectionId;

        if (data.isNiceProvided) {
          const rows = (await listSpeechProviders(this.apiClient, projectId))
            .items;
          const nice = rows.filter((r) => r.systemProvided === true);
          if (!nice.some((r) => r.vendor === provider)) {
            return withHints(
              {
                error: `No NiCE-provided speech for "${provider}" in this organisation.`,
                niceProvidedVendors: [...new Set(nice.map((r) => r.vendor))],
              },
              {
                action:
                  "Pick a provider from niceProvidedVendors, or use the provider's own Connection (connectionId) instead.",
              },
            );
          }
          // The UI's shape: no Connection, the shared credential is looked up
          // by organisation and provider.
          await this.apiClient.patch(
            `/new/v2.0/projects/${projectId}/settings`,
            {
              audioPreviewSettings: {
                provider,
                isNiceProvided: true,
                connections: { [provider]: { connectionId: null } },
              },
            },
          );
          return { updated: true, provider, isNiceProvided: true };
        }

        // Auto-detect speech connection if not provided
        if (!connectionRefId) {
          const providerType =
            ToolHandlers.SPEECH_PROVIDER_TYPE_MAP[provider] ?? provider;
          try {
            const connections: any = await this.apiClient.get(
              "/new/v2.0/connections",
              { params: { projectId } },
            );
            const items = connections?.items ?? connections;
            const match = (Array.isArray(items) ? items : []).find(
              (c: any) =>
                c.extension === "@cognigy/audio-preview-provider" &&
                c.type === providerType,
            );
            if (match) {
              connectionRefId = match.referenceId ?? match._id;
            }
          } catch {
            // Fall through — will report missing connection
          }

          if (!connectionRefId) {
            return withHints(
              {
                error: `No speech connection found for provider "${provider}".`,
                provider,
                providerType,
              },
              {
                action: `Upload a package containing a "${providerType}" speech connection using manage_packages { operation: "upload_and_inspect", projectId: "${projectId}", filePath: "<path>" }, import it, then retry this operation.`,
              },
            );
          }
        }

        // PATCH project settings
        try {
          await this.apiClient.patch(
            `/new/v2.0/projects/${projectId}/settings`,
            {
              audioPreviewSettings: {
                provider,
                isNiceProvided: false,
                connections: {
                  [provider]: { connectionId: connectionRefId },
                },
              },
            },
          );
        } catch (error: any) {
          return withHints(
            {
              error: `Failed to update voice preview settings: ${error.message}`,
            },
            {
              action: "Verify projectId and connectionId, then retry.",
            },
          );
        }

        return {
          updated: true,
          provider,
          connectionId: connectionRefId,
          _hint:
            "Voice preview settings configured. You can now use manage_voice_gateway to create a voice endpoint, or test voice preview in the Cognigy UI.",
        };
      }
      case "set_knowledge_ai": {
        const patchPayload: Record<string, any> = {};
        const updatedFields: string[] = [];

        if (data.knowledgeSearchModelId || data.answerExtractionModelId) {
          patchPayload.generativeAISettings = {
            enabled: true,
            useCasesSettings: {},
          };
          if (data.knowledgeSearchModelId) {
            patchPayload.generativeAISettings.useCasesSettings.knowledgeSearch =
              {
                largeLanguageModelId: data.knowledgeSearchModelId,
              };
            updatedFields.push("knowledgeSearchModelId");
          }
          if (data.answerExtractionModelId) {
            patchPayload.generativeAISettings.useCasesSettings.answerExtraction =
              {
                largeLanguageModelId: data.answerExtractionModelId,
              };
            updatedFields.push("answerExtractionModelId");
          }
        }

        if (
          data.contentParser !== undefined ||
          data.azureDIConnectionId !== undefined
        ) {
          patchPayload.knowledgeAISettings = {};
          if (data.contentParser !== undefined) {
            patchPayload.knowledgeAISettings.fileExtractor = data.contentParser;
            updatedFields.push("contentParser");
          }
          if (data.azureDIConnectionId !== undefined) {
            patchPayload.knowledgeAISettings.azureDIConnectionId =
              data.azureDIConnectionId;
            if (!updatedFields.includes("azureDIConnectionId")) {
              updatedFields.push("azureDIConnectionId");
            }
          }
        }

        try {
          await this.apiClient.patch(
            `/new/v2.0/projects/${data.projectId}/settings`,
            patchPayload,
          );
        } catch (error: any) {
          let allowedKnowledgeSearchModels: any[] | undefined;
          let allowedKnowledgeSearchModelsError: string | undefined;

          if (data.knowledgeSearchModelId) {
            try {
              const res: any = await this.apiClient.get(
                "/new/v2.0/largelanguagemodels",
                {
                  params: {
                    projectId: data.projectId,
                    useCase: "knowledgeSearch",
                    limit: 100,
                  },
                },
              );
              const items = res.items ?? res;
              allowedKnowledgeSearchModels = filterList(
                "llm_model",
                Array.isArray(items) ? items : [],
              );
            } catch (candidateError: any) {
              allowedKnowledgeSearchModelsError = candidateError.message;
            }
          }

          return withHints(
            {
              error: `Failed to update Knowledge AI settings: ${error.message}`,
              ...(allowedKnowledgeSearchModels
                ? { allowedKnowledgeSearchModels }
                : {}),
              ...(allowedKnowledgeSearchModelsError
                ? {
                    allowedKnowledgeSearchModelsError,
                  }
                : {}),
            },
            {
              action: `Verify the projectId, same-project llm_model referenceIds, and content parser connection details, then retry. For Knowledge Search, call list_resources { resourceType: "llm_model", projectId: "${data.projectId}", useCase: "knowledgeSearch" } to match the Settings UI dropdown before choosing another model. If you are reusing another project's knowledge workflow, ensure the exact source-project Knowledge Search model has already been imported into this project before trying a different model.`,
            },
          );
        }

        return {
          updated: true,
          updatedFields,
          ...(data.knowledgeSearchModelId
            ? { knowledgeSearchModelId: data.knowledgeSearchModelId }
            : {}),
          ...(data.answerExtractionModelId
            ? { answerExtractionModelId: data.answerExtractionModelId }
            : {}),
          ...(data.contentParser ? { contentParser: data.contentParser } : {}),
          ...(data.azureDIConnectionId
            ? { azureDIConnectionId: data.azureDIConnectionId }
            : {}),
          ...(data.knowledgeSearchModelId || data.answerExtractionModelId
            ? { generativeAIEnabled: true }
            : {}),
          _hint:
            "Knowledge AI settings configured. If you are preparing a new project, ensure the referenced LLMs already exist in this project before creating knowledge stores or answer extraction flows.",
        };
      }

      default:
        throw new Error(`Unknown operation: ${(data as any).operation}`);
    }
  }

  private buildVoiceGatewayResponse(opts: {
    created?: boolean;
    updated?: boolean;
    endpointId: string;
    endpoint: any;
    webrtcProvisioned: boolean;
    note?: string;
  }): any {
    const { endpoint } = opts;
    const webrtcDemoUrl = this.buildWebrtcDemoUrl(endpoint);
    const wsEndpointUrl = this.buildVoiceGatewayWsUrl(endpoint);

    const result: any = {};
    if (opts.created) result.created = true;
    if (opts.updated) result.updated = true;
    result.endpointId = opts.endpointId;
    result.name = endpoint.name;
    result.channel = "voiceGateway2";
    result.webrtcProvisioned = opts.webrtcProvisioned;
    result.webrtcDemoUrl = webrtcDemoUrl;
    if (opts.note) result.note = opts.note;

    result._integration = {
      wsEndpointUrl,
      embeddingSnippet: `<script src="https://github.com/Cognigy/WebRTCWidget/releases/latest/download/webRTCWidget.js"></script>\n<script>\n  addEventListener("load", (event) => {\n    if (window.initWebRTCWidget) {\n      window.initWebRTCWidget("${wsEndpointUrl}");\n    }\n  });\n</script>`,
    };

    result._instruction =
      "ALWAYS show webrtcDemoUrl to the user as a clickable link. This is the live demo page they can open in a browser to talk to the agent via voice. Only mention _integration details if the user asks about embedding.";

    result._speechProviderHint =
      "Voice preview requires a speech provider. Ensure one is configured in Settings > Voice Preview Settings > Speech Provider, or use manage_settings { operation: 'set_voice_preview', projectId, provider } (isNiceProvided: true for NiCE-provided speech) to set it via API.";

    return result;
  }

  private buildWebrtcDemoUrl(endpoint: any): string | undefined {
    if (!endpoint.URLToken || !this.staticFilesBaseUrl) return undefined;
    return `${this.staticFilesBaseUrl}/webrtc/?token=${endpoint.URLToken}`;
  }

  private buildVoiceGatewayWsUrl(endpoint: any): string | undefined {
    if (!endpoint.URLToken || !this.endpointBaseUrl) return undefined;
    const base = `${this.endpointBaseUrl}/${endpoint.URLToken}/voiceGateway`;
    return base.replace(/^http/, "ws");
  }

  // =========================================================================
  // Tool 16: audit_voice_agent
  // =========================================================================
  async handleAuditVoiceAgent(args: any): Promise<any> {
    const data = schemas.auditVoiceAgentSchema.parse(args);
    if (data.agentId)
      return this.auditAgentVoice({
        ...data,
        agentId: data.agentId,
        projectId: data.projectId!,
      });
    const { aiAgentId, endpointId, projectId, apply, only } = data;

    // Resolve the flow to audit.
    let flowId = data.flowId;
    if (!flowId) {
      const resolved = await resolveFlowForAgent(this.apiClient, aiAgentId!);
      if (!resolved) {
        return withHints(
          { error: "Could not resolve a flow for this agent." },
          {
            action:
              "If it is an AI Agent (no legacy: true in list_resources { resourceType: 'agent', projectId }), audit it with audit_voice_agent { agentId, projectId }. Otherwise provide flowId directly.",
          },
        );
      }
      flowId = resolved.flowId;
    }

    // The `/chart/nodes` index returns NO ordering, and its `config` is the
    // node type's DEFAULTS, not the stored values. The checklist reads
    // `node.config.*` and the auto-fix PATCH merges against existing config, so
    // we must (a) enrich the inspected nodes with their per-node `config` and
    // (b) derive the true first node from the chart `next` chain. Using the bare
    // index would yield false failures and let the fix PATCH clobber config.
    const CONFIG_RELEVANT_TYPES = new Set(["setSessionConfig", "aiAgentJob"]);

    const fetchNodeIndex = async (): Promise<any[]> => {
      const res: any = await this.apiClient.get(
        `/v2.0/flows/${flowId}/chart/nodes`,
        { params: { limit: 200 } },
      );
      const items = res.items ?? res;
      return Array.isArray(items) ? items : [];
    };

    // Full `config` only comes from the per-node read. Enrich the node types the
    // checklist actually inspects; leave the rest as cheap index entries.
    const enrichConfig = async (index: any[]): Promise<any[]> =>
      Promise.all(
        index.map(async (n: any) => {
          if (!CONFIG_RELEVANT_TYPES.has(n?.type)) return n;
          try {
            const full: any = await this.apiClient.get(
              `/v2.0/flows/${flowId}/chart/nodes/${voiceNodeId(n)}`,
            );
            return { ...n, config: full?.config ?? {} };
          } catch {
            // Never keep the index's default config: `undefined` makes the
            // apply path re-fetch before merging instead of PATCHing defaults.
            return { ...n, config: undefined };
          }
        }),
      );

    // The true first node is the one the `start` node points at in the chart
    // `next` chain — NOT whatever reports isEntryPoint. Returns undefined if it
    // cannot be derived (the evaluator then warns instead of guessing).
    const fetchFirstNodeId = async (): Promise<string | undefined> => {
      try {
        const chart: any = await this.apiClient.get(
          `/new/v2.0/flows/${flowId}/chart`,
        );
        const rels = Array.isArray(chart?.relations) ? chart.relations : [];
        const chartNodes = Array.isArray(chart?.nodes) ? chart.nodes : [];
        const startNode = chartNodes.find((n: any) => n?.type === "start");
        const startId = startNode ? voiceNodeId(startNode) : undefined;
        if (!startId) return undefined;
        const startRel = rels.find((r: any) => r?.node === startId);
        const next = startRel?.next;
        const firstRef = Array.isArray(next) ? next[0] : next;
        if (!firstRef) return undefined;
        return typeof firstRef === "string" ? firstRef : voiceNodeId(firstRef);
      } catch {
        return undefined;
      }
    };

    const loadFlowState = async (): Promise<{
      nodes: any[];
      firstNodeId: string | undefined;
    }> => {
      const [nodes, firstNodeId] = await Promise.all([
        fetchNodeIndex().then(enrichConfig),
        fetchFirstNodeId(),
      ]);
      return { nodes, firstNodeId };
    };

    // Tri-state: undefined = not requested, null = fetch failed, object = resolved.
    const fetchEndpoint = async (): Promise<any | null | undefined> => {
      if (!endpointId) return undefined;
      try {
        return await this.apiClient.get(`/v2.0/endpoints/${endpointId}`);
      } catch {
        return null;
      }
    };

    let { nodes, firstNodeId } = await loadFlowState();
    let endpoint = await fetchEndpoint();

    // Best-effort LLM resolution for the fallback check (advisory only).
    // Tri-state: undefined = not requested, null = could not resolve, object = resolved.
    let llm: any = undefined;
    if (projectId) {
      llm = null;
      try {
        const agentNode = nodes.find((n: any) => n.type === "aiAgentJob");
        const ref = agentNode?.config?.llmProviderReferenceId;
        const res: any = await this.apiClient.get("/v2.0/largelanguagemodels", {
          params: { projectId, limit: 100 },
        });
        const models = res.items ?? res;
        if (Array.isArray(models) && models.length > 0) {
          // llmProviderReferenceId may hold either a referenceId or an _id/id
          // (create_ai_agent can set it to either), so match on all of them —
          // otherwise the lookup misses and the advisory inspects the wrong model.
          const matchesRef = (m: any) =>
            m.referenceId === ref || m._id === ref || m.id === ref;
          llm =
            (ref && ref !== "default" ? models.find(matchesRef) : undefined) ??
            models.find((m: any) => m.isDefault) ??
            null;
        }
      } catch {
        llm = null;
      }
    }

    const describeFix = (fix: VoiceFix): Record<string, any> =>
      fix.kind === "patchNode"
        ? { kind: "patchNode", nodeId: fix.nodeId, config: fix.config }
        : {
            kind: "createSessionConfig",
            beforeNodeId: fix.targetNodeId,
            label: fix.label,
            config: fix.config,
          };

    const formatCheck = (c: VoiceCheck): Record<string, any> => {
      const out: Record<string, any> = {
        id: c.id,
        section: c.section,
        title: c.title,
        status: c.status,
        detail: c.detail,
        autoFixable: c.autoFixable,
      };
      if (c.fix) out.proposedFix = describeFix(c.fix);
      return out;
    };

    const checks = evaluateChecks({ nodes, firstNodeId, endpoint, llm });

    if (!apply) {
      return {
        flowId,
        mode: "dry-run",
        summary: summarize(checks),
        checks: checks.map(formatCheck),
        _note:
          "Dry-run: no changes made. After the user has reviewed the report, re-run with apply: true to apply the auto-fixable fixes (the checks with a proposedFix). Use only: [ids] to apply a subset.",
      };
    }

    // Apply the auto-fixable fixes.
    //
    // The cache maps nodeId → its current config snapshot. `undefined` means the
    // config was never captured (enrichment missed/failed) — distinct from an
    // empty config — so the apply path re-fetches before patching rather than
    // PATCHing a partial config that would clobber unrelated fields.
    const nodeConfigById = new Map<string, Record<string, any> | undefined>(
      nodes.map((n: any) => [voiceNodeId(n), n.config]),
    );
    const toApply = checks.filter(
      (c) => c.autoFixable && c.fix && (!only || only.includes(c.id)),
    );
    const appliedFixes: any[] = [];

    for (const c of toApply) {
      const fix = c.fix!;
      try {
        if (fix.kind === "patchNode") {
          // Resolve the current config. If it was never captured, re-fetch the
          // full node so the merge below preserves existing fields. If that
          // read fails too, skip the fix (outer catch → applied: false) rather
          // than PATCH a config we can't see.
          let existing = nodeConfigById.get(fix.nodeId);
          if (existing === undefined) {
            try {
              const full: any = await this.apiClient.get(
                `/v2.0/flows/${flowId}/chart/nodes/${fix.nodeId}`,
              );
              existing = full?.config ?? {};
            } catch (err: any) {
              throw new Error(
                `Could not read the node's current config, so the fix was not applied: ${err.message}`,
                { cause: err },
              );
            }
          }
          const merged = { ...existing, ...fix.config };
          await this.apiClient.patch(
            `/v2.0/flows/${flowId}/chart/nodes/${fix.nodeId}`,
            { config: merged },
          );
          // Update the snapshot so a later fix on the SAME node builds on this
          // merge instead of reverting it to the original config.
          nodeConfigById.set(fix.nodeId, merged);
          appliedFixes.push({
            id: c.id,
            applied: true,
            nodeId: fix.nodeId,
            fields: Object.keys(fix.config),
          });
        } else {
          // `prepend` (not `insertBefore`): a top-level node lives on the chart's
          // `next` chain (start → agent → …), not in any node's `children`.
          // insertBefore searches `children` and throws "Error while reading
          // ChartData" on a top-level target. prepend rewires the next chain so
          // the new node lands immediately before the AI Agent node.
          const created: any = await this.apiClient.post(
            `/v2.0/flows/${flowId}/chart/nodes`,
            {
              type: "setSessionConfig",
              extension: "@cognigy/voicegateway2",
              mode: "prepend",
              target: fix.targetNodeId,
              label: fix.label,
              config: fix.config,
            },
          );
          appliedFixes.push({
            id: c.id,
            applied: true,
            createdNodeId: created._id || created.id,
          });
        }
      } catch (err: any) {
        appliedFixes.push({ id: c.id, applied: false, error: err.message });
      }
    }

    // Re-audit so the response reflects the post-fix state. Re-derive ordering
    // too — a created Set Session Config node changes the first node.
    ({ nodes, firstNodeId } = await loadFlowState());
    endpoint = await fetchEndpoint();
    const postChecks = evaluateChecks({ nodes, firstNodeId, endpoint, llm });

    return {
      flowId,
      mode: "apply",
      appliedFixes,
      summary: summarize(postChecks),
      checks: postChecks.map(formatCheck),
      _note:
        "Applied auto-fixable fixes and re-audited. Verify the flow in the UI — especially node ordering when a Set Session Config node was created. Advisory checks (warn) and manual items are not auto-fixed.",
    };
  }

  /**
   * audit_voice_agent for an AI Agent: its voice settings, tools, LLMs and
   * Voice Gateway endpoint against agentVoiceChecklist.ts. Fixes change only
   * the agent's voice settings and attach voice-hangup.
   */
  private async auditAgentVoice(data: {
    agentId: string;
    projectId: string;
    endpointId?: string;
    apply?: boolean;
    only?: string[];
  }): Promise<any> {
    const v1 = `${this.agentsV2BaseUrl}/v1`;
    const { agentId, projectId } = data;
    const params = { projectId };

    const load = async (): Promise<AgentAuditContext> => {
      const agent: any = await this.apiClient.get(`${v1}/agents/${agentId}`, {
        params,
      });
      const [tools, providers, llms, endpoint] = await Promise.all([
        this.apiClient
          .get(`${v1}/tools`, {
            params: {
              projectId,
              agentReferenceId: agent.referenceId,
              includeHidden: true,
              limit: 100,
            },
          })
          .then((r: any) => (r?.items ?? []) as any[]),
        // null: unreadable, which the speech check reports instead of failing.
        listSpeechProviders(this.apiClient, projectId)
          .then((r): any[] | null => r.items)
          .catch(() => null),
        this.apiClient
          .get("/v2.0/largelanguagemodels", {
            params: { projectId, limit: 100 },
          })
          .then((r: any) => (r?.items ?? r ?? []) as any[]),
        this.agentVoiceEndpoint(projectId, agent.referenceId, data.endpointId),
      ]);
      const instance = tools.find((t) => t?.type === VOICE_SETTINGS_SLUG);
      const descriptor: any = await this.apiClient.get(
        `${v1}/builtin-tools/${VOICE_SETTINGS_SLUG}`,
        { params },
      );
      // The tools list includes the ones switched off for this agent.
      const off = new Set<string>(agent.disabledToolReferenceIds ?? []);
      let voicePromptWarnings: any[] | undefined;
      if (agent.voiceLargeLanguageModelReferenceId) {
        try {
          const url = `${v1}/agents/${agentId}/voice-prompt`;
          const vp: any = await this.apiClient.get(url, { params });
          const pv: any = await this.apiClient.post(
            `${url}/preview`,
            { template: vp.template },
            { params },
          );
          voicePromptWarnings = pv?.warnings ?? [];
        } catch (e: any) {
          voicePromptWarnings = [
            {
              message: `the voice prompt could not be read (${e?.status ?? e?.message})`,
            },
          ];
        }
      }
      return {
        agent,
        settings: resolveVoiceSettings(
          descriptor?.defaultParameters,
          instance?.parameters,
        ),
        toolTypes: tools
          .filter((t) => !off.has(t?.referenceId))
          .map((t) => t?.type),
        disabledToolTypes: tools
          .filter((t) => off.has(t?.referenceId))
          .map((t) => t?.type),
        providers,
        llms,
        endpoint,
        voicePromptWarnings,
      };
    };

    const format = (c: AgentVoiceCheck) => ({
      id: c.id,
      section: c.section,
      title: c.title,
      status: c.status,
      detail: c.detail,
      autoFixable: c.autoFixable,
      ...(c.fix ? { proposedFix: c.fix } : {}),
    });
    const checks = evaluateAgentChecks(await load());
    if (!data.apply) {
      return {
        agentId,
        mode: "dry-run",
        summary: summarize(checks),
        checks: checks.map(format),
        _note:
          "Dry-run: no changes made. After the user has reviewed the report, re-run with apply: true to apply the auto-fixable fixes (the checks with a proposedFix). Use only: [ids] to apply a subset.",
      };
    }

    const toApply = checks.filter(
      (c) => c.fix && (!data.only || data.only.includes(c.id)),
    );
    const appliedFixes: any[] = [];
    const settingsFixes = toApply.filter(
      (c) => c.fix!.kind === "voiceSettings",
    );
    if (settingsFixes.length) {
      const config = Object.assign(
        {},
        ...settingsFixes.map((c) => (c.fix as any).config),
      );
      const r: any = await this.voiceSettings({
        operation: "update",
        projectId,
        agentId,
        config,
      }).catch((e: any) => ({ error: e?.message }));
      for (const c of settingsFixes)
        appliedFixes.push({
          id: c.id,
          applied: !r?.error,
          ...(r?.error
            ? { error: r.error }
            : { fields: Object.keys((c.fix as any).config) }),
        });
    }
    for (const c of toApply.filter((c) => c.fix!.kind === "addTool")) {
      const slug = (c.fix as any).builtinSlug;
      try {
        const how = await this.forAgent(agentId, () =>
          this.giveAgentTool(projectId, agentId, slug),
        );
        appliedFixes.push({ id: c.id, applied: true, tool: slug, how });
      } catch (e: any) {
        appliedFixes.push({ id: c.id, applied: false, error: e?.message });
      }
    }
    const post = evaluateAgentChecks(await load());
    return {
      agentId,
      mode: "apply",
      appliedFixes,
      summary: summarize(post),
      checks: post.map(format),
      _note:
        "Applied the auto-fixable fixes and re-audited. Advisory checks (warn) and manual items are not auto-fixed.",
    };
  }

  /**
   * Make a builtin tool usable for an AI Agent: switch it back on when the
   * agent has it switched off, else attach the project's tool of that kind,
   * else create one. Runs inside forAgent, so it changes the lists directly.
   */
  private async giveAgentTool(
    projectId: string,
    agentId: string,
    slug: string,
  ): Promise<"enabled" | "attached" | "created"> {
    const v1 = `${this.agentsV2BaseUrl}/v1`;
    const params = { projectId };
    const agentUrl = `${v1}/agents/${agentId}`;
    const agent: any = await this.apiClient.get(agentUrl, { params });
    const off: string[] = agent?.disabledToolReferenceIds ?? [];
    const mine: any = await this.apiClient.get(`${v1}/tools`, {
      params: { projectId, agentReferenceId: agent.referenceId, limit: 100 },
    });
    const switchedOff = (mine?.items ?? []).find(
      (t: any) => t?.type === slug && off.includes(t.referenceId),
    );
    if (switchedOff) {
      await this.apiClient.patch(
        agentUrl,
        {
          disabledToolReferenceIds: off.filter(
            (r) => r !== switchedOff.referenceId,
          ),
        },
        { params },
      );
      return "enabled";
    }
    const list = { component: "tool", projectId };
    const existing: any = await this.apiClient.get(`${v1}/tools`, {
      params: { projectId, source: "builtin", limit: 100 },
    });
    const found = (existing?.items ?? []).find((t: any) => t?.type === slug);
    if (found) {
      await this.changeAgentList(list, agentId, found.referenceId, true);
      return "attached";
    }
    const descriptor: any = await this.apiClient.get(
      `${v1}/builtin-tools/${slug}`,
      { params },
    );
    const created: any = await this.apiClient.post(`${v1}/tools`, {
      projectId,
      source: "builtin",
      type: slug,
      builtinSlug: slug,
      name: descriptor?.name ?? slug,
      description: descriptor?.description ?? "",
      parameters: builtinToolParameters(descriptor, {}),
    });
    for (const key of [created?.id, created?.referenceId]) {
      if (key) this.resourcesCreatedThisSession.add(String(key));
    }
    await this.changeAgentList(list, agentId, created.referenceId, true);
    return "created";
  }

  /** The Voice Gateway endpoint that targets an AI Agent, read in full; null when none. */
  private async agentVoiceEndpoint(
    projectId: string,
    agentReferenceId: string,
    endpointId?: string,
  ): Promise<any | null> {
    let id = endpointId;
    if (!id) {
      for await (const e of projectEndpoints(this.apiClient, projectId)) {
        if (e?.channel === "voiceGateway2" && e?.agentId === agentReferenceId) {
          id = e._id ?? e.id;
          break;
        }
      }
    }
    if (!id) return null;
    const ep: any = await this.apiClient.get(`/v2.0/endpoints/${id}`);
    return ep?.agentId === agentReferenceId ? ep : null;
  }

  // =========================================================================
  // Tool 17: manage_snapshots
  // =========================================================================

  /**
   * Intercept the FIRST change to an existing agent in a session so the user
   * gets the chance to take a backup while a backup is still worth taking.
   *
   * This has to happen BEFORE the handler runs. An earlier version attached an
   * advisory hint to the RESULT instead, which could not work: by the time a
   * result exists the change has already been made, so a snapshot taken from
   * that hint captured the already-changed state. The offer has to interrupt,
   * not annotate.
   *
   * Returns the offer to send back instead of performing the call, or null to
   * let the call through. Deliberately trips only ONCE per session: if the
   * client retries without creating or declining, the retry proceeds. A gate
   * that held out for compliance could deadlock an automated subagent, and one
   * forced pause is what "ask at the start of the session" actually needs.
   */
  /** Record which project a resource belongs to, for gate scoping. */
  private rememberProjectOf(resource: any, projectId?: string): void {
    const project = projectId ?? resource?.projectId;
    if (typeof project !== "string" || !project) return;
    for (const key of ["_id", "id", "referenceId"]) {
      const value = resource?.[key];
      if (typeof value === "string" && value) {
        this.projectOfResource.set(value, project);
      }
    }
  }

  /**
   * Learn resource → project links from a tool result. Reads the model makes
   * anyway (list_resources, get_resource) are enough to scope the gate for the
   * calls that carry no projectId of their own.
   */
  private learnProjectIds(result: any): void {
    if (!result || typeof result !== "object") return;
    // legacyAgents: legacy agents moved aside in a listing of a project with AI Agents.
    for (const key of ["items", "legacyAgents"]) {
      const items = (result as any)[key];
      if (Array.isArray(items)) {
        for (const item of items) this.rememberProjectOf(item);
      }
    }
    this.rememberProjectOf(result);
  }

  /**
   * The project a gated call acts on, or null when it cannot be told. Pure
   * lookup — the gate never spends an API call to answer this.
   */
  private projectForCall(args: any): string | null {
    if (typeof args?.projectId === "string" && args.projectId) {
      return args.projectId;
    }
    for (const key of ["aiAgentId", "flowId", "id", "endpointId"]) {
      const value = args?.[key];
      if (typeof value === "string") {
        const project = this.projectOfResource.get(value);
        if (project) return project;
      }
    }
    return null;
  }

  /**
   * Once the offer is answered for a project, the answered-check in
   * backupGateFor short-circuits before the held sets are consulted — so the
   * accumulated signatures are dead weight and can be dropped. The
   * without-project set is likewise never consulted once any answer exists.
   */
  private releaseBackupGateHolds(projectId: string): void {
    this.backupGateHeldCallsForProject.delete(projectId);
    this.backupGateHeldCallsWithoutProject.clear();
  }

  private backupGateFor(toolName: string, args: any): any | null {
    const projectId = this.projectForCall(args);
    // Held calls are remembered by signature so a retry of a call that was
    // already held proceeds (anti-deadlock), while a concurrent DIFFERENT
    // mutation is held too. Marking happens synchronously, before any await,
    // so parallel calls in one client message cannot slip past each other.
    const signature = `${toolName} ${JSON.stringify(args ?? null)}`;

    if (projectId) {
      // Answered for THIS project? Let it through. An answer given for another
      // project says nothing about this one.
      if (
        this.snapshotCreatedForProject.has(projectId) ||
        this.backupDeclinedForProject.has(projectId)
      ) {
        return null;
      }
      // Anti-deadlock: hold each distinct call once. A client that ignores
      // the offer and retries proceeds rather than looping forever.
      const held = this.backupGateHeldCallsForProject.get(projectId);
      if (held?.has(signature)) return null;
      if (held) held.add(signature);
      else
        this.backupGateHeldCallsForProject.set(projectId, new Set([signature]));
    } else {
      // Project unknown (e.g. delete_resource on a resource never read this
      // session). Fall back to session-wide state: any answer, anywhere, and
      // one hold per distinct call.
      if (
        this.snapshotCreatedForProject.size ||
        this.backupDeclinedForProject.size ||
        this.backupGateHeldCallsWithoutProject.has(signature)
      ) {
        return null;
      }
      this.backupGateHeldCallsWithoutProject.add(signature);
    }

    return withHints(
      {
        error: "backup_not_offered",
        tool: toolName,
        changed: false,
        ...(projectId ? { projectId } : {}),
      },
      {
        warning: `NOTHING WAS CHANGED. This is the first change to an existing agent in this session, and no backup exists yet — so ${toolName} was not run.`,
        action:
          'Ask the user, in one short line, whether they want a restorable backup first — mentioning that it covers the whole project but not Endpoints or Knowledge AI. If yes: manage_snapshots { operation: "create", projectId, label: "<why>" }. If no: manage_snapshots { operation: "decline", projectId }. Then retry this exact call. If you do not have the projectId, read it from get_resource { resourceType: "agent", id: "<aiAgentId>" } — or, when the call is addressed by flowId (LLM Prompt flows have no agent resource), from get_resource { resourceType: "flow", id: "<flowId>" }.',
      },
    );
  }

  /** Read a snapshot, or return null when the platform 404s. */
  private async readSnapshot(snapshotId: string): Promise<any | null> {
    try {
      return await this.apiClient.get(`/new/v2.0/snapshots/${snapshotId}`);
    } catch (error: any) {
      if (error?.status === 404) return null;
      throw error;
    }
  }

  private async listSnapshots(
    projectId: string,
    params: Record<string, any> = {},
  ): Promise<any[]> {
    const response: any = await this.apiClient.get("/new/v2.0/snapshots", {
      params: { projectId, limit: 100, ...params },
    });
    const items = response?.items ?? response;
    return Array.isArray(items) ? items : [];
  }

  /**
   * Every snapshot in the project, following pagination. The limit evaluation
   * and the ownership check both have to see ALL of them: a page-sized view
   * reports "room left" on a full project and can hide the oldest backup, which
   * is the one we are required to evict first.
   */
  private async listAllSnapshots(projectId: string): Promise<any[]> {
    const pageSize = 100;
    const all: any[] = [];

    for (let page = 0; page < ToolHandlers.MAX_SNAPSHOT_PAGES; page++) {
      const items = await this.listSnapshots(projectId, {
        limit: pageSize,
        skip: page * pageSize,
      });
      all.push(...items);
      if (items.length < pageSize) break;
    }

    return all;
  }

  /**
   * restore and delete address a snapshot by id ALONE — the platform resolves
   * the project from the snapshot itself (the restore POST carries no body), so
   * a snapshotId belonging to another project would act on that project while
   * every warning, preflight and hint in our response names the passed one, and
   * waitForTask would poll the task with the wrong projectId. The snapshot
   * object carries no project reference of its own (REST schema exposes only
   * name/description/isPackaged/_id/hash/createdBy/createdAt), so ownership is
   * established the only way the API allows: membership in the project's list.
   */
  private async snapshotBelongsToProject(
    snapshotId: string,
    projectId: string,
  ): Promise<boolean> {
    const items = await this.listAllSnapshots(projectId);
    return items.some((s: any) => (s?._id ?? s?.id) === snapshotId);
  }

  /** Shared response for a snapshotId that is not in the passed project. */
  private snapshotProjectMismatchResult(
    operation: "restore" | "delete",
    projectId: string,
    snapshotId: string,
    snapshot: any,
  ): any {
    return withHints(
      {
        operation,
        error: "snapshot_project_mismatch",
        projectId,
        snapshotId,
        ...(operation === "restore" ? { applied: false } : { deleted: false }),
        snapshot: summarizeSnapshot(snapshot),
      },
      {
        warning: `Snapshot "${snapshot?.name ?? snapshotId}" does not belong to project ${projectId}, so nothing was done. Acting on it would have ${operation === "restore" ? "rolled back a DIFFERENT project" : "deleted another project's snapshot"}.`,
        action: `Confirm which project the user means, then use manage_snapshots { operation: "list", projectId: "${projectId}" } to get a snapshot id from THAT project.`,
      },
    );
  }

  /**
   * Run a snapshot task to completion. Snapshot create/restore/delete all return
   * 202 + a task id, exactly like packages, so this leans on the existing
   * waitForTask poller. The one wrinkle: waitForTask THROWS on a failed task,
   * but several snapshot failures are things we want to report as structured
   * results rather than as exceptions (hitting the snapshot cap, deleting a
   * snapshot that an endpoint is using). So catch and hand the reason back.
   */
  private async runSnapshotTask(
    taskResponse: any,
    projectId: string,
    opts: { waitForCompletion?: boolean; timeoutMs?: number },
  ): Promise<{
    taskId: string;
    task: any | null;
    timedOut: boolean;
    failReason: string | null;
    pollFailed: boolean;
    pollError: string | null;
  }> {
    const taskId = taskResponse?._id ?? taskResponse?.id;
    if (!taskId) {
      throw new Error("Snapshot operation did not return a task ID");
    }

    if (opts.waitForCompletion === false) {
      return {
        taskId,
        task: null,
        timedOut: false,
        failReason: null,
        pollFailed: false,
        pollError: null,
      };
    }

    try {
      const { task, timedOut } = await this.waitForTask(
        taskId,
        projectId,
        opts.timeoutMs ?? ToolHandlers.DEFAULT_PACKAGE_TIMEOUT_MS,
      );
      return {
        taskId,
        task: normalizeTask(task),
        timedOut,
        failReason: null,
        pollFailed: false,
        pollError: null,
      };
    } catch (error: any) {
      // Only a TaskFailedError means the operation itself failed. A polling
      // error says nothing about the operation — reporting it as a failure is
      // what let a create claim "nothing was backed up" for a snapshot that
      // exists, and let freeSnapshotSlot delete a second backup after the
      // first one had already gone.
      if (error instanceof TaskFailedError) {
        return {
          taskId,
          task: null,
          timedOut: false,
          failReason: error.message,
          pollFailed: false,
          pollError: null,
        };
      }

      return {
        taskId,
        task: null,
        timedOut: false,
        failReason: null,
        pollFailed: true,
        pollError: error?.message ?? "Could not read the task status",
      };
    }
  }

  /** Remaining budget against a shared deadline, floored at zero. */
  private static remainingMs(deadline: number): number {
    return Math.max(0, deadline - Date.now());
  }

  /**
   * The task was accepted but its status could not be read. The operation may
   * well have succeeded, so the caller must be told to poll rather than told it
   * failed.
   */
  private snapshotPollFailedResult(
    operation: "create" | "restore" | "delete",
    projectId: string,
    taskId: string,
    pollError: string,
    extra: Record<string, any> = {},
  ): any {
    const subject =
      operation === "create"
        ? "The backup may or may not exist"
        : operation === "restore"
          ? "The project may be mid-restore or fully restored"
          : "The snapshot may or may not be deleted";

    return withHints(
      {
        operation,
        projectId,
        error: "task_status_unknown",
        outcomeUnknown: true,
        taskId,
        pollError,
        ...extra,
      },
      {
        warning: `The ${operation} task was started, but its status could not be read (${pollError}). ${subject} — do NOT assume either way.`,
        action: `Poll manage_snapshots { operation: "read_task", projectId: "${projectId}", taskId: "${taskId}" } until it reports done or error, and only then tell the user what happened.${operation === "create" ? " Do not create another backup before that resolves — a duplicate eats a snapshot slot." : ""}`,
      },
    );
  }

  private snapshotLimitResult(
    projectId: string,
    evaluation: ReturnType<typeof evaluateSnapshotLimit>,
    detail?: string,
    // A slot may ALREADY have been freed before this result is built (the
    // installation cap turned out lower than assumedMax, or a racing create
    // took the freed slot). That deletion is irreversible, so it must appear in
    // the response and the warning must not claim nothing was deleted.
    eviction?: { freedSlot: SnapshotSummary | null; skippedCandidates: any[] },
  ): any {
    const oldest = evaluation.oldestDeletable;
    const freedSlot = eviction?.freedSlot ?? null;
    const evictionFields = {
      ...(freedSlot ? { deletedToFreeSlot: freedSlot } : {}),
      ...(eviction?.skippedCandidates?.length
        ? { skippedCandidates: eviction.skippedCandidates }
        : {}),
    };
    const nothingDeleted = freedSlot
      ? `A backup ("${freedSlot.name}") was already permanently deleted to free a slot, but the snapshot still could not be created.`
      : "No snapshot was created and nothing was deleted.";

    if (!oldest) {
      return withHints(
        {
          operation: "create",
          error: "snapshot_limit_reached",
          projectId,
          created: false,
          count: evaluation.count,
          assumedMax: evaluation.assumedMax,
          deletableBackups: [],
          ...evictionFields,
          ...(detail ? { detail } : {}),
        },
        {
          warning: `The project is at its snapshot limit (${evaluation.count}) and none of the remaining snapshots were created by this plugin. ${nothingDeleted}`,
          action:
            "Do NOT delete any snapshot. Tell the user the plugin only ever deletes its own [AI Backup] snapshots, and ask them to delete one themselves in the Cognigy UI under Deploy > Snapshots, then retry.",
        },
      );
    }

    return withHints(
      {
        operation: "create",
        error: "snapshot_limit_reached",
        projectId,
        created: false,
        count: evaluation.count,
        assumedMax: evaluation.assumedMax,
        oldestDeletable: oldest,
        deletableBackups: evaluation.deletable,
        ...evictionFields,
        ...(detail ? { detail } : {}),
      },
      {
        warning: `The project is at its snapshot limit (${evaluation.count}). ${nothingDeleted}`,
        action: `Ask the user whether to delete the oldest plugin-created backup ("${oldest.name}") to make room. Only if they agree, retry with manage_snapshots { operation: "create", projectId: "${projectId}", confirmDeleteOldest: true }.`,
      },
    );
  }

  /**
   * Delete the oldest plugin-created backup to free a slot. A snapshot that an
   * endpoint uses as its entrypoint cannot be deleted (the platform raises an
   * InputOutputError that only surfaces on the task), so walk to the next-oldest
   * candidate rather than giving up on the first refusal.
   *
   * Walking on is only safe when the platform DEFINITIVELY refused. If a delete
   * timed out or its status could not be read, the snapshot may already be
   * gone — moving to the next candidate would then destroy a second backup to
   * free one slot. Those cases halt the loop instead.
   *
   * All candidates plus the create that follows share ONE deadline, so a call
   * cannot stack N x timeoutMs.
   */
  private async freeSnapshotSlot(
    projectId: string,
    candidates: SnapshotSummary[],
    opts: { deadline: number },
  ): Promise<{
    deleted: SnapshotSummary | null;
    skipped: any[];
    halted: {
      kind: "timed_out" | "poll_failed" | "budget_exhausted";
      snapshot: SnapshotSummary;
      taskId: string | null;
      reason: string | null;
    } | null;
  }> {
    const skipped: any[] = [];

    for (const candidate of candidates) {
      if (!candidate.id) continue;

      const remaining = ToolHandlers.remainingMs(opts.deadline);
      if (remaining <= 0) {
        return {
          deleted: null,
          skipped,
          halted: {
            kind: "budget_exhausted",
            snapshot: candidate,
            taskId: null,
            reason: "No time budget left to attempt another deletion.",
          },
        };
      }

      const response = await this.apiClient.delete(
        `/new/v2.0/snapshots/${candidate.id}`,
      );
      const { taskId, timedOut, failReason, pollFailed, pollError } =
        await this.runSnapshotTask(response, projectId, {
          waitForCompletion: true,
          timeoutMs: remaining,
        });

      if (pollFailed || timedOut) {
        return {
          deleted: null,
          skipped,
          halted: {
            kind: pollFailed ? "poll_failed" : "timed_out",
            snapshot: candidate,
            taskId,
            reason: pollError,
          },
        };
      }

      if (!failReason) return { deleted: candidate, skipped, halted: null };

      skipped.push({
        snapshot: candidate,
        reason: failReason,
        ...(failReason.includes(SNAPSHOT_IN_USE_FAIL_REASON)
          ? { inUseByEndpoint: true }
          : {}),
      });
    }

    return { deleted: null, skipped, halted: null };
  }

  async handleManageSnapshots(args: any): Promise<any> {
    const data = schemas.manageSnapshotsSchema.parse(args);

    switch (data.operation) {
      case "list": {
        // The limit view must describe the WHOLE project, never the caller's
        // page: a paged count reads as "there is room" on a full project, and
        // the eviction candidate we show has to really be the oldest backup.
        // Pagination applies to the returned array only.
        const all = await this.listAllSnapshots(data.projectId);
        const evaluation = evaluateSnapshotLimit(all);
        const skip = data.skip ?? 0;
        const limit = data.limit ?? 100;
        const page = all.slice(skip, skip + limit);

        return {
          operation: "list",
          projectId: data.projectId,
          count: evaluation.count,
          assumedMax: evaluation.assumedMax,
          atLimit: evaluation.atLimit,
          snapshots: filterList("snapshot", page),
          ...(page.length < evaluation.count
            ? { shown: page.length, skip }
            : {}),
          oldestDeletableBackup: evaluation.oldestDeletable,
        };
      }

      case "create": {
        // One deadline for the whole call: every eviction attempt AND the
        // create itself draw from it, so a single call can never stack
        // candidates x timeoutMs.
        const deadline =
          Date.now() +
          (data.timeoutMs ?? ToolHandlers.DEFAULT_PACKAGE_TIMEOUT_MS);
        const existing = await this.listAllSnapshots(data.projectId);
        const evaluation = evaluateSnapshotLimit(existing);
        let freedSlot: SnapshotSummary | null = null;
        let skippedCandidates: any[] = [];

        // No deletable backup means there is nothing to confirm: report the
        // limit rather than the "every delete failed" case, which would be
        // misleading when nothing was ever attempted.
        if (evaluation.atLimit) {
          if (!data.confirmDeleteOldest || !evaluation.deletable.length) {
            return this.snapshotLimitResult(data.projectId, evaluation);
          }

          const freed = await this.freeSnapshotSlot(
            data.projectId,
            evaluation.deletable,
            { deadline },
          );
          freedSlot = freed.deleted;
          skippedCandidates = freed.skipped;

          // A deletion we could not confirm stops the eviction: the snapshot
          // may already be gone, so neither claiming the slot was freed nor
          // deleting the next backup is safe.
          if (freed.halted) {
            const halted = freed.halted;
            const what =
              halted.kind === "poll_failed"
                ? `could not be confirmed (${halted.reason ?? "its task status could not be read"})`
                : halted.kind === "timed_out"
                  ? "is still running"
                  : "was not attempted (the call ran out of time budget)";

            return withHints(
              {
                operation: "create",
                error: "eviction_incomplete",
                projectId: data.projectId,
                created: false,
                count: evaluation.count,
                assumedMax: evaluation.assumedMax,
                haltedOn: halted,
                ...(skippedCandidates.length ? { skippedCandidates } : {}),
              },
              {
                warning: `Freeing a slot stopped: deleting "${halted.snapshot.name}" ${what}. That backup may or may not still exist, so no other backup was deleted and no snapshot was created.`,
                action: halted.taskId
                  ? `Poll manage_snapshots { operation: "read_task", projectId: "${data.projectId}", taskId: "${halted.taskId}" } until it resolves, then re-run manage_snapshots { operation: "list" } before retrying create.`
                  : `Re-run manage_snapshots { operation: "list", projectId: "${data.projectId}" } to see the current state before retrying create.`,
              },
            );
          }

          if (!freedSlot) {
            return withHints(
              {
                operation: "create",
                error: "snapshot_limit_reached",
                projectId: data.projectId,
                created: false,
                count: evaluation.count,
                assumedMax: evaluation.assumedMax,
                skippedCandidates,
              },
              {
                warning:
                  "Could not free a slot: every plugin-created backup failed to delete (a snapshot in use by an endpoint cannot be deleted).",
                action:
                  "Report the skippedCandidates reasons to the user and ask them to free a slot in the Cognigy UI under Deploy > Snapshots.",
              },
            );
          }
        }

        const version = nextBackupVersion(
          existing,
          this.highestBackupVersionThisSession,
        );
        this.highestBackupVersionThisSession = version;
        const fields = buildAutoBackupFields(data.label, new Date(), version);
        const response: any = await this.apiClient.post("/new/v2.0/snapshots", {
          projectId: data.projectId,
          name: fields.name,
          description: fields.description,
        });

        const { taskId, task, timedOut, failReason, pollFailed, pollError } =
          await this.runSnapshotTask(response, data.projectId, {
            waitForCompletion: data.waitForCompletion,
            timeoutMs: ToolHandlers.remainingMs(deadline),
          });

        if (pollFailed) {
          return this.snapshotPollFailedResult(
            "create",
            data.projectId,
            taskId,
            pollError!,
            {
              // NOT false: `created: false` is what every other outcome uses to
              // mean "no backup exists, safe to retry", and a caller keying on
              // the boolean would mint the duplicate this path exists to avoid.
              created: null,
              name: fields.name,
              ...(freedSlot ? { deletedToFreeSlot: freedSlot } : {}),
              ...(skippedCandidates.length ? { skippedCandidates } : {}),
            },
          );
        }

        // The cap is enforced inside the resources service, so a create that got
        // past our pre-check (different installation limit, or a race) fails on
        // the TASK rather than the POST. Translate it into the same shape the
        // pre-check returns so the model only has one error to understand.
        if (failReason?.includes(SNAPSHOT_LIMIT_FAIL_REASON)) {
          const refreshed = evaluateSnapshotLimit(
            await this.listAllSnapshots(data.projectId),
          );
          return this.snapshotLimitResult(
            data.projectId,
            refreshed,
            failReason,
            { freedSlot, skippedCandidates },
          );
        }

        if (failReason) {
          return withHints(
            {
              operation: "create",
              projectId: data.projectId,
              created: false,
              taskId,
              failReason,
              ...(freedSlot ? { deletedToFreeSlot: freedSlot } : {}),
            },
            {
              warning: "The snapshot creation task failed.",
              action:
                "Report the failReason to the user. Nothing was backed up, so do not proceed as if a backup exists.",
            },
          );
        }

        if (data.waitForCompletion === false || timedOut) {
          return withHints(
            {
              operation: "create",
              projectId: data.projectId,
              created: false,
              pending: true,
              taskId,
              name: fields.name,
              task,
              ...(freedSlot ? { deletedToFreeSlot: freedSlot } : {}),
            },
            {
              warning:
                "Snapshot creation is still running; the backup does not exist yet.",
              action: `Poll manage_snapshots { operation: "read_task", projectId: "${data.projectId}", taskId: "${taskId}" } until it is done, then list to get the snapshot id.`,
            },
          );
        }

        // The create task does not carry the new snapshot's id — it is minted
        // inside the resources controller — so resolve it by name. `filter` is a
        // substring match on name, and the generated name carries a
        // second-resolution timestamp, so this is unambiguous.
        const matches = await this.listSnapshots(data.projectId, {
          filter: fields.name,
        });
        // Exact match only. A near-match would put the WRONG snapshot id into
        // the restore hint below — a restore to the wrong point in time wipes
        // the very changes this backup was taken to protect. The null path
        // already tells the caller to find the id with list.
        const created = matches.find((s: any) => s?.name === fields.name);

        this.snapshotCreatedForProject.add(data.projectId);
        this.releaseBackupGateHolds(data.projectId);

        return withHints(
          {
            operation: "create",
            projectId: data.projectId,
            created: true,
            taskId,
            snapshot: created ? summarizeSnapshot(created) : null,
            name: fields.name,
            notIncluded: SNAPSHOT_EXCLUSIONS,
            ...(freedSlot ? { deletedToFreeSlot: freedSlot } : {}),
            ...(skippedCandidates.length ? { skippedCandidates } : {}),
          },
          {
            warning:
              "This backup covers the WHOLE PROJECT but does NOT include Endpoints or Knowledge AI (stores, sources, chunks). Tell the user that, briefly, if the agent uses knowledge.",
            action: created
              ? `To roll back later, call manage_snapshots { operation: "restore", projectId: "${data.projectId}", snapshotId: "${summarizeSnapshot(created).id}" } for a preflight first.`
              : 'The snapshot was created but could not be resolved by name; use manage_snapshots { operation: "list" } to find its id.',
          },
        );
      }

      case "restore": {
        const snapshot = await this.readSnapshot(data.snapshotId);
        if (!snapshot) {
          return withHints(
            {
              operation: "restore",
              error: "snapshot_not_found",
              projectId: data.projectId,
              snapshotId: data.snapshotId,
              applied: false,
            },
            {
              action: `Use manage_snapshots { operation: "list", projectId: "${data.projectId}" } to find valid snapshot ids.`,
            },
          );
        }

        if (
          !(await this.snapshotBelongsToProject(
            data.snapshotId,
            data.projectId,
          ))
        ) {
          return this.snapshotProjectMismatchResult(
            "restore",
            data.projectId,
            data.snapshotId,
            snapshot,
          );
        }

        // Preflight: report and change nothing. This is the default on purpose —
        // restore is irreversible.
        if (!data.confirm) {
          return withHints(buildRestorePreflight(snapshot, data.projectId), {
            warning:
              "PREFLIGHT ONLY — nothing has been changed. Restoring is irreversible.",
            action: `Show the user the warnings above and get explicit agreement. Only then call manage_snapshots { operation: "restore", projectId: "${data.projectId}", snapshotId: "${data.snapshotId}", confirm: true }.`,
          });
        }

        // No request body: the platform resolves the project from the snapshot
        // id path param, and passing projectId here as well raises
        // "ProjectId was specified in multiple locations".
        const response: any = await this.apiClient.post(
          `/new/v2.0/snapshots/${data.snapshotId}/restore`,
        );

        const { taskId, task, timedOut, failReason, pollFailed, pollError } =
          await this.runSnapshotTask(response, data.projectId, {
            waitForCompletion: data.waitForCompletion,
            timeoutMs: data.timeoutMs,
          });

        if (pollFailed) {
          return this.snapshotPollFailedResult(
            "restore",
            data.projectId,
            taskId,
            pollError!,
            {
              snapshotId: data.snapshotId,
              warnings: RESTORE_WARNINGS,
            },
          );
        }

        if (failReason) {
          return withHints(
            {
              operation: "restore",
              projectId: data.projectId,
              snapshotId: data.snapshotId,
              applied: false,
              taskId,
              failReason,
            },
            {
              warning:
                "The restore task failed. The project may be in a partially restored state.",
              action:
                "Report the failReason and tell the user to check the project in the Cognigy UI before making further changes.",
            },
          );
        }

        if (data.waitForCompletion === false || timedOut) {
          return withHints(
            {
              operation: "restore",
              projectId: data.projectId,
              snapshotId: data.snapshotId,
              applied: true,
              pending: true,
              taskId,
              task,
            },
            {
              warning:
                "The restore is running. The project is mid-rebuild — do not read or change resources until it finishes.",
              action: `Poll manage_snapshots { operation: "read_task", projectId: "${data.projectId}", taskId: "${taskId}" } until it is done.`,
            },
          );
        }

        return withHints(
          {
            operation: "restore",
            projectId: data.projectId,
            snapshotId: data.snapshotId,
            applied: true,
            taskId,
            task,
            snapshot: summarizeSnapshot(snapshot),
            warnings: RESTORE_WARNINGS,
          },
          {
            warning:
              "Every resource id in this project changed. Ids from earlier in this conversation are now stale.",
            action:
              "Re-list the project's agents and flows before doing anything else, and remind the user to check Endpoints on non-primary locales in the UI.",
          },
        );
      }

      case "delete": {
        const snapshot = await this.readSnapshot(data.snapshotId);
        if (!snapshot) {
          return withHints(
            {
              operation: "delete",
              error: "snapshot_not_found",
              projectId: data.projectId,
              snapshotId: data.snapshotId,
              deleted: false,
            },
            {
              action: `Use manage_snapshots { operation: "list", projectId: "${data.projectId}" } to find valid snapshot ids.`,
            },
          );
        }

        // The deletion gate. Only snapshots carrying BOTH plugin markers may be
        // deleted here; a human-created snapshot is never the plugin's to remove.
        if (!isAutoBackup(snapshot)) {
          return withHints(
            {
              operation: "delete",
              error: "not_a_plugin_backup",
              projectId: data.projectId,
              snapshotId: data.snapshotId,
              deleted: false,
              snapshot: summarizeSnapshot(snapshot),
            },
            {
              warning: `"${snapshot.name}" was not created by this plugin, so the plugin will not delete it.`,
              action: `Tell the user that only snapshots named "${AUTO_BACKUP_NAME_PREFIX}…" and created by this plugin can be deleted here, and that they can delete this one themselves in the Cognigy UI under Deploy > Snapshots.`,
            },
          );
        }

        if (
          !(await this.snapshotBelongsToProject(
            data.snapshotId,
            data.projectId,
          ))
        ) {
          return this.snapshotProjectMismatchResult(
            "delete",
            data.projectId,
            data.snapshotId,
            snapshot,
          );
        }

        const response: any = await this.apiClient.delete(
          `/new/v2.0/snapshots/${data.snapshotId}`,
        );

        const { taskId, task, timedOut, failReason, pollFailed, pollError } =
          await this.runSnapshotTask(response, data.projectId, {
            waitForCompletion: data.waitForCompletion,
            timeoutMs: data.timeoutMs,
          });

        if (pollFailed) {
          return this.snapshotPollFailedResult(
            "delete",
            data.projectId,
            taskId,
            pollError!,
            { snapshotId: data.snapshotId, deleted: false },
          );
        }

        if (failReason) {
          const inUse = failReason.includes(SNAPSHOT_IN_USE_FAIL_REASON);
          return withHints(
            {
              operation: "delete",
              projectId: data.projectId,
              snapshotId: data.snapshotId,
              deleted: false,
              taskId,
              failReason,
              ...(inUse ? { inUseByEndpoint: true } : {}),
            },
            {
              warning: inUse
                ? "This snapshot is deployed to an endpoint, so the platform refuses to delete it."
                : "The snapshot deletion task failed.",
              action: inUse
                ? "Tell the user to point that endpoint at a different snapshot in the Cognigy UI first, then retry."
                : "Report the failReason to the user.",
            },
          );
        }

        // waitForCompletion:false returns before the task runs, so the
        // snapshot is NOT gone yet — same pending shape as create/restore.
        const stillRunning = data.waitForCompletion === false || timedOut;
        if (stillRunning) {
          return withHints(
            {
              operation: "delete",
              projectId: data.projectId,
              snapshotId: data.snapshotId,
              deleted: false,
              pending: true,
              taskId,
              task,
            },
            {
              warning:
                "The deletion task is still running; the snapshot has not been deleted yet.",
              action: `Poll manage_snapshots { operation: "read_task", projectId: "${data.projectId}", taskId: "${taskId}" } until it is done.`,
            },
          );
        }

        return {
          operation: "delete",
          projectId: data.projectId,
          snapshotId: data.snapshotId,
          deleted: true,
          taskId,
          task,
        };
      }

      // Records that the user was asked and said no, so the backup gate stops
      // holding calls FOR THIS PROJECT. Another project touched later in the
      // same session is still held once. Touches no API.
      case "decline": {
        this.backupDeclinedForProject.add(data.projectId);
        this.releaseBackupGateHolds(data.projectId);
        return {
          operation: "decline",
          projectId: data.projectId,
          acknowledged: true,
          note: "No backup will be taken for this project. Changes to it are not reversible through this plugin. A different project touched later still gets its own backup offer.",
        };
      }

      case "read_task": {
        const task = await this.readTask(data.taskId, data.projectId);
        return {
          operation: "read_task",
          projectId: data.projectId,
          task: normalizeTask(task),
        };
      }
    }
  }

  // =========================================================================
  // manage_simulations: the Cognigy Simulator, on the API host under /testing.
  // Not backup-gated: snapshots do not hold simulations.
  // =========================================================================
  async handleManageSimulations(args: any): Promise<any> {
    const data = schemas.manageSimulationsSchema.parse(args);
    return manageSimulations(this.apiClient, this.agentsV2BaseUrl, data);
  }

  // =========================================================================
  // manage_goals: goals through service-api, their results through Insights.
  // =========================================================================
  async handleManageGoals(args: any): Promise<any> {
    const data = schemas.manageGoalsSchema.parse(args);
    const run = () => manageGoals(this.apiClient, this.insightsBaseUrl, data);
    if (data.operation === "update" || data.operation === "delete") {
      return this.forGoal(data.goalId, run);
    }
    const result = await run();
    // A goal made in this session is in no backup, so changing it needs no offer.
    if (data.operation === "create" && typeof result?.id === "string") {
      this.resourcesCreatedThisSession.add(result.id);
    }
    return result;
  }

  /**
   * Run an update or delete of one goal after the previous one has finished,
   * within this server only: a parallel rename could otherwise be undone by an
   * update that resends the stored name.
   */
  private forGoal<T>(goalId: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.goalChanges.get(goalId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(fn);
    this.goalChanges.set(goalId, run);
    return run;
  }

  // =========================================================================
  // Main dispatcher
  // =========================================================================
  async handleToolCall(toolName: string, args: any): Promise<any> {
    logger.info(`Handling tool call: ${toolName}`, {
      args: this.sanitizeArgs(args),
    });

    try {
      // Before anything mutates an existing agent, give the user one chance to
      // take a backup. Must precede the switch — a post-hoc hint arrives after
      // the change and is therefore useless.
      const aiAgentTool =
        toolName === "manage_agent" || toolName === "manage_agent_components";
      if (
        ToolHandlers.isBackupWorthyCall(toolName, args) &&
        !this.targetsNewResource(args) &&
        // These fail anyway where AI Agents are unavailable: offer no backup.
        !(
          aiAgentTool &&
          (await this.getCapabilities()).aiAgents === "unavailable"
        )
      ) {
        const gate = this.backupGateFor(toolName, args);
        if (gate) {
          logger.info(`Backup gate held ${toolName} for a backup offer`);
          return gate;
        }
      }

      let result: any;
      switch (toolName) {
        case "create_ai_agent":
          result = await this.handleCreateAiAgent(args);
          break;
        case "update_ai_agent":
          result = await this.handleUpdateAiAgent(args);
          break;
        case "setup_llm":
          result = await this.handleSetupLlm(args);
          break;
        case "talk_to_agent":
          result = await this.handleTalkToAgent(args);
          break;
        case "check_capabilities":
          result = await this.handleCheckCapabilities();
          break;
        case "manage_agent":
          result = await this.handleManageAgent(args);
          break;
        case "manage_agent_components":
          result = await this.handleManageAgentComponents(args);
          break;
        case "list_resources":
          result = await this.handleListResources(args);
          break;
        case "get_resource":
          result = await this.handleGetResource(args);
          break;
        case "delete_resource":
          result = await this.handleDeleteResource(args);
          break;
        case "manage_knowledge":
          result = await this.handleManageKnowledge(args);
          break;
        case "create_tool":
          result = await this.handleCreateTool(args);
          break;
        case "update_tool":
          result = await this.handleUpdateTool(args);
          break;
        case "manage_flow_nodes":
          result = await this.handleManageFlowNodes(args);
          break;
        case "manage_packages":
          result = await this.handleManagePackages(args);
          break;
        case "manage_webchat":
          result = await this.handleManageWebchat(args);
          break;
        case "manage_voice_gateway":
          result = await this.handleManageVoiceGateway(args);
          break;
        case "manage_a2a_server":
          result = await this.handleManageA2AServer(args);
          break;
        case "manage_settings":
          result = await this.handleManageSettings(args);
          break;
        case "audit_voice_agent":
          result = await this.handleAuditVoiceAgent(args);
          break;
        case "manage_snapshots":
          result = await this.handleManageSnapshots(args);
          break;
        case "manage_simulations":
          result = await this.handleManageSimulations(args);
          break;
        case "manage_goals":
          result = await this.handleManageGoals(args);
          break;
        default:
          throw new Error(`Unknown tool: ${toolName}`);
      }
      // Reads teach the gate which project a resource belongs to, so a later
      // update_ai_agent { aiAgentId } is scoped to the right project instead of
      // falling back to session-wide state.
      this.learnProjectIds(result);

      logger.info(`Tool call successful: ${toolName}`);
      return result;
    } catch (error: any) {
      // service-agents answers an org without AI Agents with a bare 403/404 on
      // every route: say what that means instead of passing the status on.
      // Anchored to the agents base: other services on the same host have
      // /v1/ routes too (the Simulator's /testing/v1/transcript-*).
      const path = String(error?.url ?? "").split("?")[0];
      if (
        this.agentsV2BaseUrl &&
        path.startsWith(`${this.agentsV2BaseUrl}/v1/`) &&
        isAgentsV2Absent(error)
      ) {
        const refusal = await this.aiAgentsUnavailable(
          "Use create_ai_agent, update_ai_agent, create_tool and talk_to_agent { aiAgentId } on this environment.",
        ).catch(() => null);
        if (refusal) return refusal;
      }
      annotateAgentKindMismatch(error);
      logger.error(`Tool call failed: ${toolName}`, { error: error.message });
      throw error;
    }
  }
}

// Per-type detail-view filters for get_resource (falls back to RESOURCE_FILTERS).
/** The project an endpoint record belongs to (field name varies by API version). */
function endpointProjectId(ep: any): string {
  return String(ep?.projectId ?? ep?.projectReference ?? ep?.project ?? "");
}

/** The Flow kind behind each create_flow flowType, and the node it ends in on platforms before 2026.25. */
const AGENT_FLOW_KINDS: Record<
  "preTurn" | "sessionStart" | "tool",
  { kind: string; closing?: string; label: string }
> = {
  preTurn: {
    kind: "preTurnFlow",
    closing: "continueToAgent",
    label: "Continue to AI Agent",
  },
  // entryFlow came with the final nodes, so it never needs one appended.
  sessionStart: { kind: "entryFlow", label: "Continue to AI Agent" },
  tool: {
    kind: "flowExecutionTool",
    closing: "toolResult",
    label: "Tool Result",
  },
};

/**
 * A Flow Tool's parameters with name = key, as the Cognigy UI saves them: the
 * name is the property the LLM fills (service-agents' schema key, which models
 * refuse with a space in it) and the key under input.toolArgs. keepValidNames
 * leaves a name that already fits the schema key pattern alone.
 */
function flowToolParameters(parameters: any[], keepValidNames = false): any[] {
  return parameters.map((p) =>
    p?.key && !(keepValidNames && /^[a-zA-Z0-9_.-]{1,64}$/.test(p.name ?? ""))
      ? { ...p, name: p.key }
      : p,
  );
}

/** What to do once a Flow Tool exists: build its Flow, then set what it returns. */
function flowToolBuildAction(
  flowId: string,
  startNodeId?: string,
  closingNodeId?: string,
): string {
  if (!startNodeId || !closingNodeId)
    return `Find the Start and Tool Result nodes with manage_flow_nodes { operation: "list", flowId: "${flowId}" } and build the tool's logic between them.`;
  return `Build the tool's logic now: manage_flow_nodes { operation: "create", flowId: "${flowId}", parentNodeId: "${startNodeId}", mode: "append" } for the first node, then each next node with parentNodeId set to the node before it, so Tool Result (${closingNodeId}) stays last. The tool's arguments are in input.toolArgs.<key>. Then set what the tool returns, the only thing the agent sees: manage_flow_nodes { operation: "update", flowId: "${flowId}", nodeId: "${closingNodeId}", config: { resultType: "json", resultJson: { "<field>": "{{context.<path>}}" } } } (or resultType "text" with resultText).`;
}

/** One manage_agent_components list item, without bodies like skill resources. */
function summarizeComponent(component: string, r: any): any {
  const out: any = {
    id: r.id ?? r._id,
    referenceId: r.referenceId,
    name: r.name,
    description: r.description,
  };
  if (component === "tool") {
    out.source = r.source;
    out.type = r.type;
    if (r.builtinSlug) out.builtinSlug = r.builtinSlug;
    if (r.extension) out.extension = r.extension;
    if (r.flowReferenceId) out.flowReferenceId = r.flowReferenceId;
  } else if (component === "skill") {
    out.source = r.source;
    if (r.builtinSlug) out.builtinSlug = r.builtinSlug;
  } else if (component === "mcp_server") {
    out.url = r.url;
    out.authType = r.authType;
  }
  return out;
}

/** A builtin catalog entry: what it is and which parameters it takes. */
function summarizeCatalogItem(component: string, r: any): any {
  const out: any = {
    slug: r.slug,
    name: r.name,
    description: r.description,
    available: r.available,
  };
  if (component === "skill") out.bundledToolSlugs = r.bundledToolSlugs;
  else
    out.parameters = (r.parameters ?? r.defaultParameters ?? []).map(
      (p: any) => ({
        key: p.key,
        type: p.type,
        mode: p.mode,
        ...(p.modeLocked ? { modeLocked: true } : {}),
        description: p.description,
      }),
    );
  return out;
}

const RESOURCE_FILTERS_GET: Record<string, (raw: any) => any> = {
  // The stack trace shows the platform's internal paths and the URLToken lets
  // anyone talk to the endpoint; neither helps debug the flow.
  // The message is not capped here: this is the read of one entry in full.
  log: (r) => {
    const { URLToken: _token, originalError: _error, ...meta } = r.meta ?? {};
    return { ...filterResponse("log", r), message: r.msg, meta };
  },
  agent_v2: (r) => ({
    id: r.id ?? r._id,
    referenceId: r.referenceId,
    name: r.name,
    role: r.role,
    description: r.description,
    instructions: r.instructions,
    agentType: r.agentType,
    projectId: r.projectId,
    largeLanguageModelReferenceId: r.largeLanguageModelReferenceId,
    llmConfig: r.llmConfig,
    hooks: r.hooks,
    toolReferenceIds: r.toolReferenceIds,
    disabledToolReferenceIds: r.disabledToolReferenceIds,
    skillReferenceIds: r.skillReferenceIds,
    personaReferenceId: r.personaReferenceId,
    knowledge: r.knowledge,
    guardrails: r.guardrails,
    voiceLargeLanguageModelReferenceId:
      r.voiceLargeLanguageModelReferenceId || undefined,
    realtimeVoice: r.realtimeVoice || undefined,
    customVoicePrompt: r.voicePromptTemplate ? true : undefined,
  }),
};
