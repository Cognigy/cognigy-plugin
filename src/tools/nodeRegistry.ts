/**
 * Flow Node Registry — allowlist of node types exposed through manage_flow_nodes.
 *
 * To support a new node type:
 *   1. Add an entry here
 *   2. Document it in plugin/skills/flow-nodes/SKILL.md
 *
 * The registry is intentionally separate from tool definitions so new node
 * types never require schema or tool-definition changes.
 */

export interface NodeRegistryEntry {
  /** Internal Cognigy node type string (e.g. 'say') */
  type: string;
  /** Extension that provides this node */
  extension: string;
  /** Human-readable category for docs */
  category: "message" | "logic" | "data" | "service" | "handover" | "nlu";
  /** Short description (shown in error messages) */
  summary: string;
  /**
   * Where this node can be placed:
   *   'flow'  — direct child of entry node / after any sibling
   *   'child' — must be appended inside a parent node (e.g. If-then branch)
   * Most nodes use 'flow'.
   */
  placement: "flow" | "child";
  /** Config keys that the API accepts. Used for validation hints — not enforced. */
  configKeys: string[];
  /** Keys that are required for the node to function. */
  requiredConfigKeys: string[];
  /** Exact values accepted for a key (case-sensitive); checked on create and update. */
  allowedConfigValues?: Record<string, string[]>;
  /** Checks a key's value beyond its presence, on create and update; returns why it is invalid. */
  checkConfigValues?: (config: Record<string, any>) => string | undefined;
}

export const NODE_REGISTRY: Record<string, NodeRegistryEntry> = {
  say: {
    type: "say",
    extension: "@cognigy/basic-nodes",
    category: "message",
    summary:
      "Send a text message (with optional quick replies, buttons, gallery, list, audio, video, image, or adaptive card output)",
    placement: "flow",
    configKeys: [
      "text",
      "quickReplies",
      "buttons",
      "gallery",
      "list",
      "audio",
      "video",
      "image",
      "adaptiveCard",
      "data",
      "alternateChannel",
    ],
    requiredConfigKeys: ["text"],
  },

  question: {
    type: "question",
    extension: "@cognigy/basic-nodes",
    category: "message",
    summary: "Ask the user a question and store the answer in the input object",
    placement: "flow",
    configKeys: [
      "text",
      "type",
      "quickReplies",
      "buttons",
      "gallery",
      "list",
      "storeResultInContext",
      "contextKey",
      "storeInContactProfile",
      "profileKey",
      "resultLocation",
      "data",
    ],
    requiredConfigKeys: ["text", "type"],
  },

  ifThenElse: {
    type: "if",
    extension: "@cognigy/basic-nodes",
    category: "logic",
    summary: "Branch flow based on a CognigyScript condition",
    placement: "flow",
    configKeys: ["condition"],
    requiredConfigKeys: ["condition"],
  },

  lookup: {
    type: "switch",
    extension: "@cognigy/basic-nodes",
    category: "logic",
    summary:
      "Multi-branch switch on intent, state, type, or CognigyScript expression",
    placement: "flow",
    configKeys: ["type", "condition", "cases"],
    requiredConfigKeys: ["type"],
  },

  setSessionContext: {
    type: "addToContext",
    extension: "@cognigy/basic-nodes",
    category: "data",
    summary: "Store a key-value pair in the session context object",
    placement: "flow",
    configKeys: ["key", "value", "mode", "contextEntries"],
    requiredConfigKeys: ["key", "value"],
    allowedConfigValues: { mode: ["simple", "array"] },
  },

  code: {
    type: "code",
    extension: "@cognigy/basic-nodes",
    category: "data",
    summary:
      "Execute custom TypeScript (transpiled server-side) with access to input, context, actions, and profile objects",
    placement: "flow",
    configKeys: ["code"],
    requiredConfigKeys: ["code"],
  },

  goTo: {
    type: "goTo",
    extension: "@cognigy/basic-nodes",
    category: "logic",
    summary:
      "Transfer execution to another flow or a specific node within the current flow",
    placement: "flow",
    configKeys: [
      "flowNode",
      "absorbContext",
      "executionMode",
      "injectedText",
      "injectedData",
      "parseIntents",
      "parseKeyphrases",
    ],
    requiredConfigKeys: [],
    // The API stores any string here, and the runtime treats every value but
    // "wait" as "continue". `mode` is the handler's alias for executionMode.
    allowedConfigValues: {
      executionMode: ["continue", "wait"],
      mode: ["continue", "wait"],
    },
  },

  sleep: {
    type: "sleep",
    extension: "@cognigy/basic-nodes",
    category: "logic",
    summary: "Pause execution for a specified duration in milliseconds",
    placement: "flow",
    configKeys: ["milliseconds"],
    requiredConfigKeys: ["milliseconds"],
  },

  httpRequest: {
    type: "httpRequest",
    extension: "@cognigy/basic-nodes",
    category: "service",
    summary: "Make an HTTP request to an external API",
    placement: "flow",
    configKeys: [
      "url",
      "type",
      "headers",
      "payloadType",
      "payloadJSON",
      "payloadText",
      "contextStore",
      "inputStore",
      "storeLocation",
      "contextKey",
      "inputKey",
    ],
    requiredConfigKeys: ["url"],
  },

  initAppSession: {
    type: "initAppSession",
    extension: "@cognigy/basic-nodes",
    category: "message",
    summary:
      "xApp: Init Session — creates an xApp session and populates input.apps.url / input.apps.baseUrl. MUST run before any other xApp node (setHTMLAppState, setAdaptiveCardAppState, setAppState, getAppSessionPin).",
    placement: "flow",
    configKeys: [
      "backgroundColor",
      "textColor",
      "logo",
      "logoUrl",
      "faviconUrl",
      "pageTitle",
      "appLoadingText",
      "appLaunchErrorText",
      "appErrorText",
      "intermediateScreenCustomizationType",
      "intermediateScreenOverrideText",
      "intermediateScreenAppTemplateId",
      "intermediateScreenAppTemplateData",
      "connectionScreenCustomizationType",
      "connectionScreenOverrideConnectingText",
      "connectionScreenOverrideInvalidText",
      "connectionScreenOverrideUnavailableText",
      "connectionScreenAppTemplateId",
      "connectionScreenAppTemplateData",
    ],
    requiredConfigKeys: [],
  },

  showXAppHtml: {
    type: "setHTMLAppState",
    extension: "@cognigy/basic-nodes",
    category: "message",
    summary:
      "xApp: Show HTML — render custom HTML in the xApp. Optionally wait for the user's SDK.submit() result. Requires a preceding initAppSession node.",
    placement: "flow",
    configKeys: [
      "mode",
      "html",
      "body",
      "waitForInput",
      "storeResultInContext",
      "contextKey",
      "autoOpen",
      "closeOnSubmit",
      "feedbackMessage",
      "screenTitle",
      "sendEventOnCloseIconClick",
      "showCloseIcon",
    ],
    requiredConfigKeys: [],
  },

  showXAppAdaptiveCard: {
    type: "setAdaptiveCardAppState",
    extension: "@cognigy/basic-nodes",
    category: "message",
    summary:
      "xApp: Show Adaptive Card — render an Adaptive Card in the xApp. Optionally wait for the user's submit result. Requires a preceding initAppSession node.",
    placement: "flow",
    configKeys: [
      "card",
      "primaryColor",
      "primaryContrastColor",
      "waitForInput",
      "storeResultInContext",
      "contextKey",
      "autoOpen",
      "closeOnSubmit",
      "feedbackMessage",
      "screenTitle",
      "sendEventOnCloseIconClick",
      "showCloseIcon",
    ],
    requiredConfigKeys: ["card"],
  },

  setXAppState: {
    type: "setAppState",
    extension: "@cognigy/basic-nodes",
    category: "message",
    summary:
      "xApp: Set State — render a Cognigy App Template by id with data. Requires a preceding initAppSession node.",
    placement: "flow",
    configKeys: ["appTemplateId", "appTemplateData"],
    requiredConfigKeys: ["appTemplateId"],
  },

  getXAppSessionPin: {
    type: "getAppSessionPin",
    extension: "@cognigy/basic-nodes",
    category: "service",
    summary:
      "xApp: Get Session PIN — retrieve a short-lived session PIN into input.apps.session.pin (and PIN page URL into input.apps.baseUrl). Requires a preceding initAppSession node.",
    placement: "flow",
    configKeys: [],
    requiredConfigKeys: [],
  },

  llmPrompt: {
    type: "llmPromptV2",
    extension: "@cognigy/basic-nodes",
    category: "service",
    summary:
      "LLM Prompt — a raw LLM call with a freeform system prompt (config.prompt), optional tools, and streaming/storage options. ONLY create when the user EXPLICITLY asked for an LLM Prompt node; the AI Agent node (via create_ai_agent) is always the default for agents. Never offer this node as an alternative.",
    placement: "flow",
    configKeys: [
      "prompt",
      "llmProviderReferenceId",
      "chatTranscriptSteps",
      "usePromptMode",
      "samplingMethod",
      "temperature",
      "topP",
      "maxTokens",
      "frequencyPenalty",
      "presencePenalty",
      "useStop",
      "stop",
      "timeout",
      "seed",
      "storeLocation",
      "immediateOutput",
      "inputKey",
      "contextKey",
      "streamStopTokens",
      "responseFormat",
      "toolChoice",
      "useStrict",
      "processImages",
      "transcriptImageHandling",
      "useTextAlternativeForLLM",
      "customModelOptions",
      "customRequestOptions",
      "logErrorToSystem",
      "errorHandling",
      "errorMessage",
    ],
    requiredConfigKeys: ["prompt"],
  },

  continueToAgent: {
    type: "agentV2ContinueToAgent",
    extension: "@cognigy/basic-nodes",
    category: "service",
    summary:
      "Continue to AI Agent — the last node of an AI Agent's pre-turn hook Flow: hands the message (text, default {{input.text}}), its data and optional turnContext (label → value pairs the agent sees with the message) back to the agent. Without it the agent gives no answer.",
    placement: "flow",
    configKeys: ["text", "dataMode", "customData", "turnContext"],
    requiredConfigKeys: [],
    allowedConfigValues: { dataMode: ["forward", "custom"] },
  },

  toolResult: {
    type: "agentV2ResolveToolAction",
    extension: "@cognigy/basic-nodes",
    category: "service",
    summary:
      "Tool Result — ends a Flow run by an AI Agent's deprecated Execute Tool Flow tool (not a Flow Tool's Flow, which has its own): its answer (CognigyScript, required) is what the agent's tool call returns. The call's arguments arrive in the Flow as input.data.toolArgs. Only in a Flow made with manage_agent create_flow { flowType: 'tool' }; nothing after it runs.",
    placement: "flow",
    configKeys: ["answer", "shareConversationHistory"],
    requiredConfigKeys: ["answer"],
    allowedConfigValues: {
      shareConversationHistory: [
        "lastExchangeOnly",
        "fullConversation",
        "none",
      ],
    },
  },

  wait: {
    type: "wait",
    extension: "@cognigy/basic-nodes",
    category: "logic",
    summary:
      "Wait for Input — stops the flow; the next input in the same session continues at the following node (no timeout). Stores no answer at input.result like question does: read input.text / input.data (e.g. an Adaptive Card submission) directly. Does NOT resume in Tool Flows (stateless per tool call) or if the flow is reset between turns (then the next input starts at Start). Takes no config.",
    placement: "flow",
    configKeys: [],
    requiredConfigKeys: [],
  },

  cxOneSendCopilotStatus: {
    type: "cxOneSendCopilotStatus",
    extension: "@cognigy/cxone",
    category: "handover",
    summary:
      "Send Status to CXone Copilot — reports workflow Complete/Failed to CXone Agent Copilot (beta; @cognigy/cxone extension, only when the CXone Send Copilot Status feature is enabled for the organisation). data is an optional JSON object.",
    placement: "flow",
    configKeys: ["status", "data"],
    requiredConfigKeys: ["status"],
    allowedConfigValues: { status: ["Complete", "Failed"] },
  },

  trackGoal: {
    type: "trackGoal",
    extension: "@cognigy/basic-nodes",
    category: "data",
    summary:
      "Track Goal: records that the conversation reached steps of a goal, for the Goals reports in Insights. config.goal = { goalReferenceId: the goal's referenceId, stepIds: [step ids] } from manage_goals get. Only where Goals is enabled.",
    placement: "flow",
    configKeys: ["goal"],
    requiredConfigKeys: ["goal"],
    checkConfigValues: checkTrackGoal,
  },

  setSessionConfig: {
    type: "setSessionConfig",
    extension: "@cognigy/voicegateway2",
    category: "service",
    summary:
      "Set per-session Voice Gateway speech config (barge-in, ASR, STT/TTS, input timeouts). For voice flows this should be the FIRST node, before the AI Agent node — the one documented exception to the no-pre-agent-nodes rule.",
    placement: "flow",
    configKeys: [
      "bargeInOnSpeech",
      "bargeInOnDtmf",
      "asrEnabled",
      "userNoInputTimeoutEnable",
      "userNoInputTimeout",
      "userNoInputRetries",
      "flowNoInputTimeoutEnable",
      "flowNoInputTimeout",
      "flowNoInputSpeech",
      "flowNoInputFail",
      "sttVendor",
      "sttLabel",
      "sttHints",
      "sttHintsDynamicHints",
      "ttsVendor",
      "ttsLabel",
      "silenceOverlayAction",
      "silenceOverlayURL",
      "silenceOverlayDelay",
      "atmosphereAction",
      "atmosphereUrl",
      "atmosphereLoop",
      "atmosphereVolume",
    ],
    requiredConfigKeys: [],
  },
};

/** Return a registry entry or null if the node type is not supported. */
export function getNodeEntry(nodeType: string): NodeRegistryEntry | null {
  return NODE_REGISTRY[nodeType] ?? null;
}

/** List all supported node type keys. */
export function supportedNodeTypes(): string[] {
  return Object.keys(NODE_REGISTRY);
}

/** "key must be one of a, b" for each set key outside `allowedConfigValues`, or undefined. */
export function invalidConfigValues(
  entry: NodeRegistryEntry,
  config: Record<string, any>,
): string | undefined {
  const bad = Object.entries(entry.allowedConfigValues ?? {})
    .filter(
      ([k, allowed]) => config[k] !== undefined && !allowed.includes(config[k]),
    )
    .map(([k, allowed]) => `${k} must be one of ${allowed.join(", ")}`);
  const checked = entry.checkConfigValues?.(config);
  if (checked) bad.push(checked);
  return bad.length > 0 ? bad.join("; ") : undefined;
}

/**
 * The platform accepts an empty goal (the editor's default), so a Track Goal
 * node could be saved that tracks nothing. Checked whenever goal is sent.
 */
const GOAL_REFERENCE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STEP_ID = /^[0-9a-f]{24}$/i;

function checkTrackGoal(config: Record<string, any>): string | undefined {
  const goal = config.goal;
  if (goal === undefined) return undefined;
  const valid =
    typeof goal === "object" &&
    goal !== null &&
    typeof goal.goalReferenceId === "string" &&
    goal.goalReferenceId.trim() !== "" &&
    Array.isArray(goal.stepIds) &&
    goal.stepIds.length > 0 &&
    goal.stepIds.every(
      (id: unknown) => typeof id === "string" && id.trim() !== "",
    );
  if (!valid) {
    return "goal needs a non-empty goalReferenceId (the goal's referenceId) and stepIds with at least one step id";
  }
  if (!GOAL_REFERENCE_ID.test(goal.goalReferenceId)) {
    return "goal.goalReferenceId is the goal's referenceId (a UUID from manage_goals get), not its id";
  }
  if (!goal.stepIds.every((id: string) => STEP_ID.test(id))) {
    return "goal.stepIds are the 24-hex ids of the goal's steps from manage_goals get";
  }
  const extra = Object.keys(goal).filter(
    (k) => k !== "goalReferenceId" && k !== "stepIds",
  );
  return extra.length
    ? `goal takes only goalReferenceId and stepIds, not ${extra.join(", ")}`
    : undefined;
}
