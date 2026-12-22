import { z } from "zod";

const idSchema = z.string().regex(/^[a-f0-9]{24}$/, "Must be a 24-char hex ID");

export const AGENT_REFERENCE_ID_MESSAGE =
  "This looks like a referenceId (UUID), not an agent id. Find the agent's 24-char hex id with list_resources { resourceType: 'agent', projectId } — each item carries both id and referenceId.";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 24-hex agent id; a pasted referenceId gets a message that says how to map it. */
const agentIdSchema = z.string().superRefine((v, ctx) => {
  if (/^[a-f0-9]{24}$/.test(v)) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    message: UUID_RE.test(v)
      ? AGENT_REFERENCE_ID_MESSAGE
      : "Must be a 24-char hex ID",
  });
});

const NOT_BOTH_IDS_MESSAGE =
  "Pass either aiAgentId or flowId, not both. Use aiAgentId for a normal agent; use flowId only for a flow driven by an LLM Prompt node (which has no agent resource).";

const paginationSchema = {
  limit: z.number().int().min(1).max(100).optional(),
  skip: z.number().int().min(0).optional(),
};

// Tool 1: create_ai_agent
export const createAiAgentSchema = z
  .object({
    projectId: idSchema.optional(),
    name: z.string().min(1).max(200),
    description: z.string().optional(),
    knowledgeStoreReferenceId: z.string().optional(),
    agentNodeType: z.enum(["aiAgent", "llmPrompt"]).optional(),
    systemPrompt: z.string().optional(),
    legacy: z.boolean().optional(),
  })
  .refine(
    (d) => !(d.agentNodeType === "llmPrompt" && d.knowledgeStoreReferenceId),
    {
      message:
        "knowledgeStoreReferenceId is not supported with agentNodeType 'llmPrompt' — LLM Prompt nodes only support 'tool', 'mcp', and 'http' tools.",
      path: ["knowledgeStoreReferenceId"],
    },
  )
  .refine(
    (d) =>
      d.agentNodeType !== "llmPrompt" ||
      Boolean(d.systemPrompt?.trim() || d.description?.trim()),
    {
      message:
        "agentNodeType 'llmPrompt' requires a systemPrompt (or description) — the prompt is the LLM Prompt node's entire persona and guardrails.",
      path: ["systemPrompt"],
    },
  )
  .refine((d) => !d.systemPrompt || d.agentNodeType === "llmPrompt", {
    message:
      "systemPrompt is only used with agentNodeType 'llmPrompt'. For a normal AI Agent, put the persona in description and refine it with update_ai_agent.",
    path: ["systemPrompt"],
  });

// Tool 2: update_ai_agent
export const updateAiAgentSchema = z.object({
  aiAgentId: agentIdSchema,
  name: z.string().min(1).max(200).optional(),
  description: z.string().optional(),
  instructions: z.string().optional(),
  jobConfig: z
    .object({
      llmProviderReferenceId: z.string().optional(),
      jobName: z.string().optional(),
      jobDescription: z.string().optional(),
      jobInstructions: z.string().optional(),
      temperature: z.number().min(0).max(1).optional(),
      maxTokens: z.number().int().min(100).max(8000).optional(),
    })
    .optional(),
});

// Tool 3: setup_llm

export const SETUP_LLM_PROVIDERS = [
  "openAI",
  "azureOpenAI",
  "anthropic",
  "google",
  "mistral",
  "openAICompatible",
  "awsBedrock",
] as const;

export const BEDROCK_LOCATIONS = ["region", "geo", "global"] as const;

// Which providers may use which provider-specific setup_llm field.
const SETUP_LLM_FIELD_PROVIDERS = {
  baseCustomUrl: ["openAICompatible"],
  customModel: ["openAICompatible", "awsBedrock"],
  customAuthHeader: ["openAICompatible"],
  apiType: ["openAI", "azureOpenAI", "openAICompatible"],
  region: ["awsBedrock"],
  location: ["awsBedrock"],
  geo: ["awsBedrock"],
  accessKeyId: ["awsBedrock"],
  secretAccessKey: ["awsBedrock"],
  roleArn: ["awsBedrock"],
} as const;

export const setupLlmSchema = z
  .object({
    projectId: idSchema,
    provider: z.enum(SETUP_LLM_PROVIDERS),
    modelType: z.string().min(1),
    name: z.string().optional(),
    apiKey: z.string().optional(),
    connectionId: z.string().optional(),
    isDefault: z.boolean().optional(),
    baseCustomUrl: z.string().url().optional(),
    customModel: z.string().min(1).optional(),
    customAuthHeader: z.string().min(1).optional(),
    apiType: z.enum(["chatCompletion", "responses"]).optional(),
    region: z.string().min(1).optional(),
    location: z.enum(BEDROCK_LOCATIONS).optional(),
    geo: z.string().min(1).optional(),
    accessKeyId: z.string().min(1).optional(),
    secretAccessKey: z.string().min(1).optional(),
    roleArn: z.string().min(1).optional(),
    dangerouslySkipConnectionTest: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.connectionId &&
      (data.apiKey || data.accessKeyId || data.secretAccessKey || data.roleArn)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["connectionId"],
        message:
          "Provide either inline credentials (apiKey / accessKeyId + secretAccessKey / roleArn) OR connectionId, not both — inline credentials would be ignored.",
      });
    }

    for (const [field, providers] of Object.entries(
      SETUP_LLM_FIELD_PROVIDERS,
    )) {
      if (
        data[field as keyof typeof SETUP_LLM_FIELD_PROVIDERS] !== undefined &&
        !(providers as readonly string[]).includes(data.provider)
      ) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `${field} is only supported for provider(s) ${providers
            .map((p) => `'${p}'`)
            .join(", ")}.`,
        });
      }
    }

    if (data.provider === "openAICompatible") {
      if (!data.baseCustomUrl) {
        ctx.addIssue({
          code: "custom",
          path: ["baseCustomUrl"],
          message:
            "Provider 'openAICompatible' requires baseCustomUrl — the provider's OpenAI-compatible API base URL (e.g. https://my-llm-host.example.com/v1).",
        });
      }
      if (!data.customModel) {
        ctx.addIssue({
          code: "custom",
          path: ["customModel"],
          message:
            "Provider 'openAICompatible' requires customModel — the model name as known by the provider (e.g. 'llama-3.3-70b-instruct').",
        });
      }
      if (
        data.modelType !== "custom-model" &&
        data.modelType !== "custom-embedding-model"
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["modelType"],
          message:
            "Provider 'openAICompatible' requires modelType 'custom-model' (chat) or 'custom-embedding-model' (embedding). Put the provider's model name in customModel instead.",
        });
      }
      if (
        data.modelType === "custom-embedding-model" &&
        data.apiType !== undefined
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["apiType"],
          message:
            "apiType is only supported for chat models; omit it when modelType is 'custom-embedding-model'.",
        });
      }
    }

    if (data.provider === "awsBedrock") {
      if (!data.region) {
        ctx.addIssue({
          code: "custom",
          path: ["region"],
          message:
            "Provider 'awsBedrock' requires region — the AWS region of the Bedrock deployment (e.g. 'us-east-1').",
        });
      }
      if (data.apiKey) {
        ctx.addIssue({
          code: "custom",
          path: ["apiKey"],
          message:
            "Provider 'awsBedrock' does not use apiKey. Provide accessKeyId + secretAccessKey (access-key auth) or roleArn (IAM-role auth) instead.",
        });
      }
      if (data.roleArn && (data.accessKeyId || data.secretAccessKey)) {
        ctx.addIssue({
          code: "custom",
          path: ["roleArn"],
          message:
            "Provide either accessKeyId + secretAccessKey OR roleArn, not both.",
        });
      }
      if (
        (data.accessKeyId && !data.secretAccessKey) ||
        (!data.accessKeyId && data.secretAccessKey)
      ) {
        ctx.addIssue({
          code: "custom",
          path: [data.accessKeyId ? "secretAccessKey" : "accessKeyId"],
          message: "accessKeyId and secretAccessKey must be provided together.",
        });
      }
      if (data.customModel && data.modelType !== "custom-model") {
        ctx.addIssue({
          code: "custom",
          path: ["modelType"],
          message:
            "customModel requires modelType 'custom-model' for provider 'awsBedrock'. Use a named modelType (e.g. 'amazon.nova-pro-v1:0') without customModel, or modelType 'custom-model' with the Bedrock model id in customModel.",
        });
      }
      if (data.modelType === "custom-model" && !data.customModel) {
        ctx.addIssue({
          code: "custom",
          path: ["customModel"],
          message:
            "modelType 'custom-model' requires customModel — the Bedrock model id or inference profile id (e.g. 'eu.anthropic.claude-sonnet-4-6').",
        });
      }
      if (data.location === "geo" && !data.geo) {
        ctx.addIssue({
          code: "custom",
          path: ["geo"],
          message:
            "location 'geo' requires geo — the geographic boundary requests may be routed within (e.g. 'us', 'eu', 'apac').",
        });
      }
      if (data.geo && data.location !== "geo") {
        ctx.addIssue({
          code: "custom",
          path: ["geo"],
          message: "geo is only supported when location is 'geo'.",
        });
      }
    }
  });

// Tool 4: talk_to_agent
export const talkToAgentSchema = z
  .object({
    endpointUrl: z.string().url().optional(),
    aiAgentId: agentIdSchema.optional(),
    agentId: agentIdSchema.optional(),
    projectId: idSchema.optional(),
    message: z.string().min(1),
    sessionId: z.string().optional(),
    userId: z.string().optional(),
    data: z.record(z.string(), z.any()).optional(),
    verbose: z.boolean().optional(),
    testMode: z.boolean().optional(),
  })
  .refine((d) => d.endpointUrl || d.aiAgentId || d.agentId, {
    message: "Either endpointUrl, agentId or aiAgentId must be provided",
    path: ["endpointUrl"],
  })
  .refine((d) => !d.agentId || d.projectId, {
    message: "agentId requires projectId",
    path: ["projectId"],
  });

/** Actor values Cognigy records in `auditEvent.performedBy.actor` (2026.22.0+). */
export const AUDIT_ACTORS = [
  "human",
  "ai-assist",
  "agent-plugin",
  "system",
  "api-key",
] as const;

/** Names events stored before Cognigy 2026.22.0 carry, mapped to today's. */
export const LEGACY_AUDIT_ACTORS: Record<string, string> = {
  "mcp-plugin": "agent-plugin",
  "ask-ai": "ai-assist",
};

/** Audit event operation types (`auditEvent.type`). */
export const AUDIT_EVENT_TYPES = [
  "action",
  "create",
  "replace",
  "patch",
  "delete",
  "authentication",
  "authorization",
] as const;

/** Log levels a project log entry can have (the API's `type`). */
export const LOG_LEVELS = [
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
] as const;

// Tool 5: list_resources
export const listResourcesSchema = z
  .object({
    resourceType: z.enum([
      "project",
      "agent",
      "flow",
      "endpoint",
      "llm_model",
      "knowledge_store",
      "conversation",
      "extension",
      "function",
      "tool",
      "audit_event",
      "speech_provider",
      "log",
    ]),
    projectId: idSchema.optional(),
    aiAgentId: agentIdSchema.optional(),
    flowId: idSchema.optional(),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    channel: z.string().optional(),
    useCase: z.string().optional(),
    // audit_event filters. `actor` and `eventType` are sent as repeatable query
    // params (actor[]=…), which the platform supports from 2026.17.0 onwards.
    // Named `eventType` rather than `type` so it cannot be confused with
    // `resourceType` at the call site.
    // The pre-2026.22.0 names are still accepted and mapped to today's.
    actor: z
      .array(
        z.preprocess(
          (v) => LEGACY_AUDIT_ACTORS[v as string] ?? v,
          z.enum(AUDIT_ACTORS),
        ),
      )
      .nonempty()
      .optional(),
    eventType: z.array(z.enum(AUDIT_EVENT_TYPES)).nonempty().optional(),
    user: z.string().min(1).optional(),
    // log filters: one conversation (sessionId) or one turn (traceId).
    sessionId: z.string().min(1).max(1024).optional(),
    traceId: z.string().min(1).optional(),
    level: z.array(z.enum(LOG_LEVELS)).nonempty().optional(),
    sort: z
      .string()
      .regex(
        /^[A-Za-z][A-Za-z0-9_]*:(asc|desc)$/,
        "Must be 'field:direction', e.g. 'lastChanged:desc'",
      )
      .optional(),
    ...paginationSchema,
  })
  .refine((d) => !(d.aiAgentId && d.flowId), {
    message: NOT_BOTH_IDS_MESSAGE,
    path: ["flowId"],
  });

// Tool 6: get_resource
export const getResourceSchema = z.object({
  resourceType: z.enum([
    "agent",
    "flow",
    "endpoint",
    "project",
    "conversation",
    "session_state",
    "llm_model",
    "knowledge_store",
    "extension",
    "function",
    "user",
    "audit_event",
    "log",
  ]),
  id: z.string().min(1),
  projectId: idSchema.optional(),
  raw: z.boolean().optional(),
});

// Tool 7: delete_resource
export const deleteResourceSchema = z
  .object({
    resourceType: z.enum([
      "agent",
      "flow",
      "project",
      "endpoint",
      "llm_model",
      "knowledge_store",
      "function",
      "tool",
    ]),
    id: idSchema,
    projectId: idSchema.optional(),
    aiAgentId: agentIdSchema.optional(),
    flowId: idSchema.optional(),
    cascade: z.boolean().optional(),
  })
  .refine((d) => !(d.aiAgentId && d.flowId), {
    message: NOT_BOTH_IDS_MESSAGE,
    path: ["flowId"],
  });

// Tool 8: manage_knowledge
export const manageKnowledgeSchema = z.object({
  operation: z.enum([
    "create_store",
    "create_source",
    "list_chunks",
    "list_sources",
  ]),
  projectId: idSchema.optional(),
  knowledgeStoreId: idSchema.optional(),
  sourceId: idSchema.optional(),
  name: z.string().min(1).max(200).optional(),
  description: z.string().optional(),
  type: z.enum(["url", "manual", "file"]).optional(),
  url: z.string().url().optional(),
  text: z.string().optional(),
  filePath: z.string().optional(),
  filter: z.string().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

// Tool 9: create_tool (includes http tool type, formerly create_custom_http_tool)
const a2aToolConfigSchema = {
  agentBaseUrl: z.string().optional(),
  agentCardPath: z.string().optional(),
  executionMode: z.string().optional(),
  taskTimeout: z.number().optional(),
  maxAutonomousTurns: z.number().int().optional(),
  toolFilter: z.enum(["none", "whitelist", "blacklist"]).optional(),
  whitelist: z.array(z.string()).optional(),
  blacklist: z.array(z.string()).optional(),
  authType: z.enum(["none", "apiKey", "bearer", "basic", "oAuth2"]).optional(),
  apiKeyConnection: z.string().optional(),
  apiKeyHeader: z.string().optional(),
  bearerConnection: z.string().optional(),
  basicConnection: z.string().optional(),
  oAuth2Connection: z.string().optional(),
  authForDiscovery: z.boolean().optional(),
  agentHeaders: z.string().optional(),
  cacheCard: z.boolean().optional(),
};

export const createToolSchema = z
  .object({
    aiAgentId: agentIdSchema.optional(),
    flowId: idSchema.optional(),
    parentNodeId: idSchema.optional(),
    toolType: z.enum(["tool", "knowledge", "send_email", "mcp", "http", "a2a"]),
    name: z.string().min(1).max(200),
    config: z.object({
      toolId: z.string().optional(),
      description: z.string().optional(),
      parameters: z.string().optional(),
      knowledgeStoreId: z.string().optional(),
      topK: z.number().int().min(1).max(50).optional(),
      recipient: z.string().optional(),
      mcpServerUrl: z.string().optional(),
      mcpName: z.string().optional(),
      timeout: z.number().optional(),
      url: z.string().optional(),
      method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
      headers: z.record(z.string(), z.string()).optional(),
      body: z.string().optional(),
      preProcessCode: z.string().optional(),
      postProcessCode: z.string().optional(),
      toolResponseValue: z.string().optional(),
      ...a2aToolConfigSchema,
    }),
  })
  .refine((d) => d.aiAgentId || d.flowId, {
    message: "Either aiAgentId or flowId must be provided",
    path: ["aiAgentId"],
  })
  .refine((d) => !(d.aiAgentId && d.flowId), {
    message: NOT_BOTH_IDS_MESSAGE,
    path: ["flowId"],
  });

// Tool 10: update_tool
export const updateToolSchema = z
  .object({
    aiAgentId: agentIdSchema.optional(),
    flowId: idSchema.optional(),
    toolNodeId: idSchema,
    name: z.string().min(1).max(200).optional(),
    toolType: z
      .enum(["tool", "knowledge", "send_email", "mcp", "http", "a2a"])
      .optional(),
    config: z
      .object({
        toolId: z.string().optional(),
        description: z.string().optional(),
        parameters: z.string().optional(),
        knowledgeStoreId: z.string().optional(),
        topK: z.number().int().min(1).max(50).optional(),
        recipient: z.string().optional(),
        mcpServerUrl: z.string().optional(),
        mcpName: z.string().optional(),
        timeout: z.number().optional(),
        url: z.string().optional(),
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
        headers: z.record(z.string(), z.string()).optional(),
        body: z.string().optional(),
        preProcessCode: z.string().optional(),
        postProcessCode: z.string().optional(),
        toolResponseValue: z.string().optional(),
        httpNodeId: idSchema.optional(),
        preProcessNodeId: idSchema.optional(),
        postProcessNodeId: idSchema.optional(),
        resolveNodeId: idSchema.optional(),
        ...a2aToolConfigSchema,
      })
      .optional(),
  })
  .refine((d) => d.aiAgentId || d.flowId, {
    message: "Either aiAgentId or flowId must be provided",
    path: ["aiAgentId"],
  })
  .refine((d) => !(d.aiAgentId && d.flowId), {
    message: NOT_BOTH_IDS_MESSAGE,
    path: ["flowId"],
  });

// Tool 12: manage_flow_nodes
export const manageFlowNodesSchema = z.object({
  operation: z.enum(["list", "get", "create", "update", "delete", "render"]),
  flowId: idSchema,
  nodeId: idSchema.optional(),
  nodeType: z.string().optional(),
  label: z.string().min(1).max(200).optional(),
  parentNodeId: idSchema.optional(),
  mode: z.enum(["append", "appendChild"]).optional(),
  config: z.record(z.string(), z.any()).optional(),
  // render operation
  focus: z.union([idSchema, z.array(idSchema)]).optional(),
  format: z.enum(["ascii", "mermaid", "both"]).optional(),
  legend: z.boolean().optional(),
  writeHtml: z.boolean().optional(),
  openInBrowser: z.boolean().optional(),
});

// Tool 13: manage_packages
const packageResourceSelectionSchema = z.object({
  id: idSchema,
  import: z.boolean().optional(),
  strategy: z.enum(["replace", "re-identify"]).optional(),
});

const packageLocaleMappingSchema = z.object({
  packageLocaleId: idSchema,
  agentLocaleId: idSchema,
});

const packageResourceIdsSchema = z.array(idSchema).min(1);

export const managePackagesSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("list_exportable"),
    projectId: idSchema,
  }),
  z.object({
    operation: z.literal("upload_and_inspect"),
    projectId: idSchema,
    filePath: z.string().min(1),
    timeoutMs: z.number().int().min(1000).max(3600000).optional(),
  }),
  z.object({
    operation: z.literal("inspect"),
    projectId: idSchema,
    packageId: idSchema,
  }),
  z.object({
    operation: z.literal("import"),
    projectId: idSchema,
    packageId: idSchema,
    resources: z.array(packageResourceSelectionSchema).optional(),
    localeMapping: z.array(packageLocaleMappingSchema).optional(),
    waitForCompletion: z.boolean().optional(),
    timeoutMs: z.number().int().min(1000).max(3600000).optional(),
  }),
  z.object({
    operation: z.literal("export"),
    projectId: idSchema,
    resourceIds: packageResourceIdsSchema,
    dependencyResourceIds: z.array(idSchema).optional(),
    includeDependencies: z.boolean().optional(),
    name: z.string().min(1).max(200),
    description: z.string().optional(),
    outputPath: z.string().min(1).optional(),
    waitForCompletion: z.boolean().optional(),
    timeoutMs: z.number().int().min(1000).max(3600000).optional(),
  }),
  z.object({
    operation: z.literal("download"),
    projectId: idSchema,
    packageId: idSchema,
    outputPath: z.string().min(1).optional(),
  }),
  z.object({
    operation: z.literal("read_task"),
    projectId: idSchema,
    taskId: idSchema,
  }),
]);

// Tool 11: manage_webchat

const conversationStarterSchema = z.object({
  title: z.string(),
  type: z.enum(["postback", "url"]),
  value: z.string(),
});

const webchatColorsSchema = z
  .object({
    primaryColor: z.string().optional(),
    secondaryColor: z.string().optional(),
    chatBackground: z.string().optional(),
    agentMessageBg: z.string().optional(),
    userMessageBg: z.string().optional(),
    textLink: z.string().optional(),
  })
  .optional();

const webchatLayoutSchema = z
  .object({
    title: z.string().optional(),
    logoUrl: z.string().optional(),
    colors: webchatColorsSchema,
    chatWindowWidth: z.number().int().min(200).max(2000).optional(),
    botOutputMaxWidth: z.number().int().min(1).max(100).optional(),
    disableBotOutputBorder: z.boolean().optional(),
    maxInputRows: z.number().int().min(1).max(50).optional(),
    enableInputCollation: z.boolean().optional(),
    inputCollationTimeout: z.number().int().min(100).max(10000).optional(),
    dynamicImageAspectRatio: z.boolean().optional(),
    disableInputAutocomplete: z.boolean().optional(),
    enableGenericHtml: z.boolean().optional(),
    allowJsInHtml: z.boolean().optional(),
    allowJsInUrls: z.boolean().optional(),
    useAgentAvatars: z.boolean().optional(),
    botAvatarName: z.string().optional(),
    botAvatarLogoUrl: z.string().optional(),
    humanAvatarName: z.string().optional(),
    humanAvatarLogoUrl: z.string().optional(),
  })
  .optional();

const webchatBehaviorSchema = z
  .object({
    scrollingBehavior: z.enum(["alwaysScroll", "scrollToLastInput"]).optional(),
    collateStreamedOutputs: z.boolean().optional(),
    progressiveMessageRendering: z.boolean().optional(),
    renderMarkdown: z.boolean().optional(),
    enableTypingIndicator: z.boolean().optional(),
    inputPlaceholder: z.string().optional(),
    messageDelay: z.number().int().min(0).max(10000).optional(),
    focusInputAfterPostback: z.boolean().optional(),
    enableConnectionStatusIndicator: z.boolean().optional(),
    enableStt: z.boolean().optional(),
    enableTts: z.boolean().optional(),
    collectMetadata: z.boolean().optional(),
    displayAIAgentNotice: z.boolean().optional(),
    aiAgentNoticeText: z.string().optional(),
    enableScrollButton: z.boolean().optional(),
  })
  .optional();

const webchatStartBehaviorSchema = z
  .object({
    mode: z.enum(["textField", "button", "autoSend"]).optional(),
    textPayload: z.string().optional(),
    dataPayload: z.string().optional(),
    displayText: z.string().optional(),
    buttonTitle: z.string().optional(),
  })
  .optional();

const webchatHomeScreenSchema = z
  .object({
    enabled: z.boolean().optional(),
    welcomeText: z.string().optional(),
    backgroundImage: z.string().optional(),
    backgroundColor: z.string().optional(),
    startConversationButtonText: z.string().optional(),
    conversationStarters: z.array(conversationStarterSchema).max(5).optional(),
    previousConversations: z
      .object({
        enabled: z.boolean().optional(),
        enableDeleteAll: z.boolean().optional(),
        buttonText: z.string().optional(),
        title: z.string().optional(),
        startNewButtonText: z.string().optional(),
      })
      .optional(),
  })
  .optional();

const webchatTeaserMessageSchema = z
  .object({
    text: z.string().optional(),
    showInChat: z.boolean().optional(),
    conversationStarters: z.array(conversationStarterSchema).max(5).optional(),
  })
  .optional();

const webchatChatOptionsSchema = z
  .object({
    enabled: z.boolean().optional(),
    title: z.string().optional(),
    enableDeleteConversation: z.boolean().optional(),
    quickReplies: z
      .object({
        enabled: z.boolean().optional(),
        sectionTitle: z.string().optional(),
        items: z.array(conversationStarterSchema).max(5).optional(),
      })
      .optional(),
    textToSpeech: z
      .object({
        showToggle: z.boolean().optional(),
        toggleLabel: z.string().optional(),
        activateByDefault: z.boolean().optional(),
      })
      .optional(),
    rating: z
      .object({
        enabled: z.boolean().optional(),
        titleText: z.string().optional(),
        commentPlaceholder: z.string().optional(),
        submitButtonText: z.string().optional(),
        submittedBannerText: z.string().optional(),
      })
      .optional(),
    footer: z
      .object({
        enabled: z.boolean().optional(),
        items: z
          .array(z.object({ title: z.string(), url: z.string() }))
          .max(2)
          .optional(),
      })
      .optional(),
  })
  .optional();

const webchatPrivacyNoticeSchema = z
  .object({
    enabled: z.boolean().optional(),
    title: z.string().optional(),
    text: z.string().optional(),
    submitButton: z.string().optional(),
    policyLinkTitle: z.string().optional(),
    policyLinkUrl: z.string().optional(),
  })
  .optional();

const webchatBusinessHoursSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(["inform", "disable", "hide"]).optional(),
    informationText: z.string().optional(),
    informationTitle: z.string().optional(),
    timezone: z.string().optional(),
    schedule: z
      .array(
        z.object({
          dayOfWeek: z.string(),
          startTime: z.string(),
          endTime: z.string(),
        }),
      )
      .optional(),
  })
  .optional();

const webchatUnreadMessagesSchema = z
  .object({
    enableTitleIndicator: z.boolean().optional(),
    enableBadge: z.boolean().optional(),
    enablePreview: z.boolean().optional(),
    enableSound: z.boolean().optional(),
  })
  .optional();

const webchatMaintenanceSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(["inform", "disable", "hide"]).optional(),
    informationText: z.string().optional(),
    informationTitle: z.string().optional(),
  })
  .optional();

const webchatWatermarkSchema = z
  .object({
    type: z.enum(["default", "custom", "none"]).optional(),
    text: z.string().optional(),
    url: z.string().optional(),
  })
  .optional();

const webchatPersistentMenuSchema = z
  .object({
    enabled: z.boolean().optional(),
    title: z.string().optional(),
    items: z
      .array(z.object({ title: z.string(), payload: z.string() }))
      .optional(),
  })
  .optional();

const webchatAttachmentUploadSchema = z
  .object({
    enabled: z.boolean().optional(),
    dropzoneText: z.string().optional(),
  })
  .optional();

const webchatIconSchema = z
  .object({
    animation: z.enum(["none", "bounce", "swing", "pulse"]).optional(),
    animationInterval: z.number().min(1).max(60).optional(),
    animationSpeed: z.enum(["slow", "normal", "fast", "superfast"]).optional(),
  })
  .optional();

export const manageWebchatSchema = z.object({
  endpointId: idSchema.optional(),
  projectId: idSchema.optional(),
  flowId: z.string().optional(),
  agentId: agentIdSchema.optional(),
  name: z.string().min(1).max(200).optional(),
  stylePreset: z.enum(["classic", "modern", "slick"]).optional(),
  layout: webchatLayoutSchema,
  behavior: webchatBehaviorSchema,
  startBehavior: webchatStartBehaviorSchema,
  homeScreen: webchatHomeScreenSchema,
  teaserMessage: webchatTeaserMessageSchema,
  chatOptions: webchatChatOptionsSchema,
  privacyNotice: webchatPrivacyNoticeSchema,
  businessHours: webchatBusinessHoursSchema,
  unreadMessages: webchatUnreadMessagesSchema,
  maintenance: webchatMaintenanceSchema,
  watermark: webchatWatermarkSchema,
  persistentMenu: webchatPersistentMenuSchema,
  attachmentUpload: webchatAttachmentUploadSchema,
  webchatIcon: webchatIconSchema,
  customJson: z.string().optional(),
});

// Tool 14: manage_voice_gateway

const webrtcTranscriptionSchema = z
  .object({
    enabled: z.boolean().optional(),
    backgroundMode: z.enum(["transparent", "custom"]).optional(),
  })
  .optional();

const webrtcDemoPageSchema = z
  .object({
    background: z
      .object({
        mode: z.enum(["color", "image"]).optional(),
        color: z.string().optional(),
      })
      .optional(),
    position: z.enum(["centered", "bottom-right"]).optional(),
  })
  .optional();

const webrtcWidgetConfigSchema = z
  .object({
    label: z.string().optional(),
    theme: z.enum(["CLEAN_WHITE", "DARK_MODE", "AI_PURPLE"]).optional(),
    transcription: webrtcTranscriptionSchema,
    demoPage: webrtcDemoPageSchema,
    avatarLogoUrl: z.string().optional(),
    tagline: z.string().optional(),
  })
  .optional();

export const manageVoiceGatewaySchema = z.object({
  endpointId: idSchema.optional(),
  projectId: idSchema.optional(),
  flowId: z.string().optional(),
  agentId: agentIdSchema.optional(),
  name: z.string().min(1).max(200).optional(),
  webrtcWidgetConfig: webrtcWidgetConfigSchema,
});

// Tool 15: manage_settings
const speechProviderEnum = z.enum([
  "microsoft",
  "google",
  "aws",
  "deepgram",
  "elevenlabs",
]);

const knowledgeContentParserEnum = z.enum(["default", "legacy", "azure"]);

const manageVoicePreviewSettingsSchema = z.object({
  operation: z.literal("set_voice_preview"),
  projectId: idSchema,
  provider: speechProviderEnum,
  connectionId: z.string().optional(),
  isNiceProvided: z.boolean().optional(),
});

const manageKnowledgeAiSettingsSchema = z
  .object({
    operation: z.literal("set_knowledge_ai"),
    projectId: idSchema,
    knowledgeSearchModelId: z.string().optional(),
    answerExtractionModelId: z.string().optional(),
    contentParser: knowledgeContentParserEnum.optional(),
    azureDIConnectionId: z.string().optional(),
  })
  .refine(
    (data) =>
      data.knowledgeSearchModelId !== undefined ||
      data.answerExtractionModelId !== undefined ||
      data.contentParser !== undefined ||
      data.azureDIConnectionId !== undefined,
    {
      message: "Provide at least one Knowledge AI setting to update.",
      path: ["operation"],
    },
  )
  .refine(
    (data) => data.contentParser !== "azure" || !!data.azureDIConnectionId,
    {
      message:
        "azureDIConnectionId is required when contentParser is set to azure.",
      path: ["azureDIConnectionId"],
    },
  )
  .refine(
    (data) =>
      !data.contentParser ||
      data.contentParser === "azure" ||
      data.azureDIConnectionId === undefined,
    {
      message:
        "azureDIConnectionId can only be provided when contentParser is azure or omitted.",
      path: ["azureDIConnectionId"],
    },
  );

export const manageSettingsSchema = z.union([
  manageVoicePreviewSettingsSchema,
  manageKnowledgeAiSettingsSchema,
]);

// Tool 16: audit_voice_agent
export const auditVoiceAgentSchema = z
  .object({
    aiAgentId: agentIdSchema.optional(),
    // An AI Agent (service-agents); needs projectId.
    agentId: agentIdSchema.optional(),
    flowId: idSchema.optional(),
    endpointId: idSchema.optional(),
    projectId: idSchema.optional(),
    apply: z.boolean().optional(),
    only: z.array(z.string()).optional(),
  })
  .refine((d) => d.aiAgentId || d.flowId || d.agentId, {
    message:
      "Either agentId (with projectId), aiAgentId or flowId must be provided",
    path: ["aiAgentId"],
  })
  .refine((d) => !d.agentId || d.projectId, {
    message: "agentId needs projectId",
    path: ["projectId"],
  });

// Tool 17: manage_snapshots
//
// `create` deliberately takes a short `label`, not a full `name`: the plugin
// owns the name so the "[AI Backup] " marker prefix can never be omitted by the
// caller, and so the timestamp that keeps names unique is always present.
const snapshotTimeoutSchema = z.number().int().min(1000).max(3600000);

export const manageSnapshotsSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("list"),
    projectId: idSchema,
    ...paginationSchema,
  }),
  z.object({
    operation: z.literal("create"),
    projectId: idSchema,
    label: z.string().min(1).max(120).optional(),
    confirmDeleteOldest: z.boolean().optional(),
    waitForCompletion: z.boolean().optional(),
    timeoutMs: snapshotTimeoutSchema.optional(),
  }),
  z.object({
    operation: z.literal("restore"),
    projectId: idSchema,
    snapshotId: idSchema,
    confirm: z.boolean().optional(),
    waitForCompletion: z.boolean().optional(),
    timeoutMs: snapshotTimeoutSchema.optional(),
  }),
  z.object({
    operation: z.literal("delete"),
    projectId: idSchema,
    snapshotId: idSchema,
    waitForCompletion: z.boolean().optional(),
    timeoutMs: snapshotTimeoutSchema.optional(),
  }),
  z.object({
    operation: z.literal("decline"),
    projectId: idSchema,
  }),
  z.object({
    operation: z.literal("read_task"),
    projectId: idSchema,
    taskId: idSchema,
  }),
]);

// Tool 18: manage_a2a_server
const a2aSkillSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
});

export const manageA2AServerSchema = z.object({
  endpointId: idSchema.optional(),
  projectId: idSchema.optional(),
  flowId: z.string().optional(),
  name: z.string().min(1).max(200).optional(),
  agentName: z.string().optional(),
  agentDescription: z.string().optional(),
  skills: z
    .array(a2aSkillSchema)
    .refine(
      (skills) => new Set(skills.map((s) => s.id)).size === skills.length,
      {
        message: "Each skill id must be unique within the Agent Card",
      },
    )
    .optional(),
  enableStreaming: z.boolean().optional(),
  authenticationType: z.enum(["none", "apiKey"]).optional(),
});

// AI Agents (service-agents). The plugin calls the flow-based kind "legacy".
const referenceIdsSchema = z.array(z.string().min(1));

const agentSettingsSchema = {
  role: z.string().max(100).optional(),
  description: z.string().optional(),
  instructions: z.string().optional(),
  image: z.string().optional(),
  agentType: z.enum(["text", "voice"]).optional(),
  largeLanguageModelReferenceId: z.string().uuid().optional(),
  llmConfig: z
    .object({
      temperature: z.number().min(0).max(2).optional(),
      maxOutputTokens: z.number().int().positive().optional(),
      reasoningEffort: z
        .enum(["none", "minimal", "low", "medium", "high", "xhigh"])
        .optional(),
    })
    .optional(),
  knowledge: z.record(z.string(), z.any()).optional(),
  guardrails: z
    .object({
      safetySettings: z
        .object({
          avoidHarmfulContent: z.boolean(),
          avoidUngroundedContent: z.boolean(),
          avoidCopyrightInfringements: z.boolean(),
          preventJailbreakAndManipulation: z.boolean(),
        })
        .partial()
        .optional(),
      dataPrivacy: z
        .object({
          contactProfilesOption: z.enum([
            "none",
            "completeProfile",
            "profileMemoriesOnly",
            "selectedProfileFields",
          ]),
          selectedProfileFields: z.array(z.string()).optional(),
        })
        .optional(),
    })
    .optional(),
  // An older service-agents reads any hooks object without preTurn as "clear
  // it", so an empty or misspelled block is refused rather than sent.
  hooks: z
    .object({
      preTurn: z.array(z.record(z.string(), z.any())).optional(),
      sessionStart: z.array(z.record(z.string(), z.any())).optional(),
    })
    .strict()
    .refine((h) => h.preTurn || h.sessionStart, {
      message: "Name preTurn or sessionStart, or pass null to remove both.",
    })
    .nullable()
    .optional(),
  // No "": the UI marks the brand persona required and can't save an agent without one.
  personaReferenceId: z.string().uuid().optional(),
  // GPT Live (S2S): "" turns the voice model off; null resets the voice.
  voiceLargeLanguageModelReferenceId: z
    .union([z.string().uuid(), z.literal("")])
    .optional(),
  realtimeVoice: z.string().min(1).nullable().optional(),
};

const agentTargetSchema = { agentId: agentIdSchema, projectId: idSchema };

export const manageAgentSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("create"),
    projectId: idSchema.optional(),
    name: z.string().min(1).max(200),
    ...agentSettingsSchema,
    skillReferenceIds: referenceIdsSchema.optional(),
    toolReferenceIds: referenceIdsSchema.optional(),
    createEndpoint: z.boolean().optional(),
  }),
  z.object({
    operation: z.literal("update"),
    ...agentTargetSchema,
    name: z.string().min(1).max(200).optional(),
    ...agentSettingsSchema,
    disabledToolReferenceIds: referenceIdsSchema.optional(),
    // null resets the voice prompt to the product default.
    voicePromptTemplate: z.string().min(1).nullable().optional(),
  }),
  z.object({ operation: z.literal("voice_prompt"), ...agentTargetSchema }),
  z.object({
    operation: z.literal("preview_voice_prompt"),
    ...agentTargetSchema,
    template: z.string().min(1),
  }),
  z.object({ operation: z.literal("get_system_prompt"), ...agentTargetSchema }),
  z.object({
    operation: z.literal("save_system_prompt"),
    ...agentTargetSchema,
    template: z.string().min(1),
    onBuildFailure: z.enum(["defaultPrompt", "noAnswer"]).optional(),
    acknowledgeRisk: z.boolean().optional(),
  }),
  z.object({
    operation: z.literal("reset_system_prompt"),
    ...agentTargetSchema,
  }),
  z.object({
    operation: z.literal("preview_system_prompt"),
    ...agentTargetSchema,
    template: z.string().min(1),
    scriptPlaceholders: z.boolean().optional(),
  }),
  z.object({
    operation: z.literal("create_flow"),
    projectId: idSchema,
    flowType: z.enum(["preTurn", "sessionStart", "tool"]),
    name: z.string().min(1).max(200),
    answer: z.string().min(1).optional(),
  }),
]);

export const AGENT_COMPONENTS = [
  "skill",
  "tool",
  "mcp_server",
  "persona",
] as const;
const componentSchema = z.enum(AGENT_COMPONENTS);
const componentIdSchema = z.string().min(1);
const componentConfigSchema = z.record(z.string(), z.any());

// The agent's one voice-config-defaults tool, addressed by the agent.
const voiceSettingsSchema = z.object({
  operation: z.enum(["get", "create", "update", "delete"]),
  component: z.literal("voice_settings"),
  projectId: idSchema,
  agentId: agentIdSchema,
  config: componentConfigSchema.optional(),
});

const agentComponentOperationsSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("catalog"),
    component: z.enum(["skill", "tool"]),
    projectId: idSchema,
  }),
  z.object({
    operation: z.literal("list"),
    component: componentSchema,
    projectId: idSchema,
    ...paginationSchema,
  }),
  z.object({
    operation: z.literal("get"),
    component: componentSchema,
    projectId: idSchema,
    componentId: componentIdSchema,
  }),
  z
    .object({
      operation: z.literal("create"),
      component: componentSchema,
      projectId: idSchema,
      config: componentConfigSchema,
      agentId: agentIdSchema.optional(),
    })
    .refine(
      (d) => !d.agentId || d.component === "skill" || d.component === "tool",
      {
        path: ["agentId"],
        message:
          "agentId on create attaches skills and tools only. Set a persona with manage_agent update { personaReferenceId }; for an MCP server, sync_tools and attach the imported tools.",
      },
    ),
  z.object({
    operation: z.literal("update"),
    component: componentSchema,
    projectId: idSchema,
    componentId: componentIdSchema,
    config: componentConfigSchema,
  }),
  z.object({
    operation: z.literal("delete"),
    component: componentSchema,
    projectId: idSchema,
    componentId: componentIdSchema,
  }),
  z.object({
    operation: z.literal("attach"),
    component: z.enum(["skill", "tool"]),
    projectId: idSchema,
    componentId: componentIdSchema,
    agentId: agentIdSchema,
  }),
  z.object({
    operation: z.literal("detach"),
    component: z.enum(["skill", "tool"]),
    projectId: idSchema,
    componentId: componentIdSchema,
    agentId: agentIdSchema,
  }),
  z.object({
    operation: z.literal("discover_tools"),
    component: z.literal("mcp_server"),
    projectId: idSchema,
    componentId: componentIdSchema,
  }),
  z.object({
    operation: z.literal("sync_tools"),
    component: z.literal("mcp_server"),
    projectId: idSchema,
    componentId: componentIdSchema,
    import: z.array(z.string().min(1)).optional(),
    remove: z.array(z.string().min(1)).optional(),
  }),
]);

export const manageAgentComponentsSchema = z.union([
  voiceSettingsSchema,
  agentComponentOperationsSchema,
]);

// manage_simulations (Cognigy Simulator, service-testing under <origin>/testing)
export const SIMULATOR_SCHEDULE_FREQUENCIES = [
  "daily",
  "every three days",
  "weekly",
  "biweekly",
  "monthly",
] as const;

export const SIMULATOR_DASHBOARD_SECTIONS = [
  "overview",
  "success_rate_trend",
  "upcoming_scheduled_runs",
] as const;

/** Draft fields regenerate_persona_field can rewrite, named as on create. */
export const SIMULATOR_DRAFT_FIELDS = [
  "name",
  "personaName",
  "persona",
  "mission",
  "successCriteria",
] as const;

const simulatorSuccessCriterionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    params: z.object({ name: z.string().min(1), text: z.string().min(1) }),
  }),
  z.object({
    type: z.literal("goalCompleted"),
    params: z.object({
      name: z.string().min(1),
      referenceId: z.string().min(1),
    }),
  }),
]);
const simulatorSuccessCriteriaSchema = z
  .array(simulatorSuccessCriterionSchema)
  .min(1)
  .max(10);
const simulatorPersonaOptionSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
});
const simulatorUuidSchema = z
  .string()
  .regex(UUID_RE, "Must be a UUID referenceId");
const simulatorCountSchema = z.number().int().min(1).max(150);
const simulatorCriteriaCountSchema = z.number().int().min(1).max(10);
/** The service puts it into an LLM prompt, so only a short language label. */
const simulatorLanguageSchema = z
  .string()
  .max(40)
  .regex(/^[A-Za-z ()-]+$/, "Must be a language name, e.g. 'English'");

const simulatorScenarioFields = {
  persona: z.string().min(1),
  personaName: z.string().min(1),
  mission: z.string().min(1),
  successCriteria: simulatorSuccessCriteriaSchema,
  evaluationProfileReferenceIds: z.array(z.string().min(1)).optional(),
  maxTurns: z.number().int().min(1).max(30).optional(),
  flowId: idSchema.optional(),
};
const simulatorBatchScope = {
  projectId: idSchema,
  simulationReference: idSchema,
  batchReference: idSchema,
};

const ONE_TARGET_MESSAGE =
  "Pass exactly one target: flowReferenceId (a Flow's UUID) or agentReferenceId (an AI Agent's UUID).";

export const manageSimulationsSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("list"),
    projectId: idSchema,
    nameFilter: z.string().min(1).optional(),
    ...paginationSchema,
  }),
  z.object({
    operation: z.literal("get"),
    projectId: idSchema,
    simulationReference: idSchema,
  }),
  z
    .object({
      operation: z.literal("create"),
      projectId: idSchema,
      name: z.string().min(1),
      ...simulatorScenarioFields,
      flowReferenceId: simulatorUuidSchema.optional(),
      agentReferenceId: simulatorUuidSchema.optional(),
    })
    .refine((d) => !d.flowReferenceId !== !d.agentReferenceId, {
      message: ONE_TARGET_MESSAGE,
      path: ["flowReferenceId"],
    }),
  z
    .object({
      operation: z.literal("update"),
      projectId: idSchema,
      simulationReference: idSchema,
      name: z.string().min(1).optional(),
      persona: z.string().min(1).optional(),
      personaName: z.string().min(1).optional(),
      mission: z.string().min(1).optional(),
      successCriteria: simulatorSuccessCriteriaSchema.optional(),
      evaluationProfileReferenceIds: z.array(z.string().min(1)).optional(),
      maxTurns: z.number().int().min(1).max(30).optional(),
      flowId: idSchema.optional(),
      flowReferenceId: simulatorUuidSchema.optional(),
      agentReferenceId: simulatorUuidSchema.optional(),
    })
    .refine((d) => !(d.flowReferenceId && d.agentReferenceId), {
      message: ONE_TARGET_MESSAGE,
      path: ["flowReferenceId"],
    })
    .refine(
      (d) =>
        Object.entries(d).some(
          ([key, value]) =>
            !["operation", "projectId", "simulationReference"].includes(key) &&
            value !== undefined,
        ),
      { message: "Pass at least one field to change." },
    ),
  z.object({
    operation: z.literal("delete"),
    projectId: idSchema,
    simulationReference: idSchema,
    confirm: z.boolean().optional(),
  }),
  z.object({
    operation: z.literal("clone"),
    projectId: idSchema,
    simulationReference: idSchema,
    name: z.string().min(1).optional(),
  }),
  z.object({
    operation: z.literal("run"),
    projectId: idSchema,
    simulationReference: idSchema,
    name: z.string().min(1).optional(),
    numberOfExecutions: simulatorCountSchema.optional(),
    evaluationProfileReferenceIds: z.array(z.string().min(1)).optional(),
  }),
  z.object({
    operation: z.literal("list_batches"),
    projectId: idSchema,
    simulationReference: idSchema.optional(),
    ...paginationSchema,
  }),
  z.object({ operation: z.literal("get_batch"), ...simulatorBatchScope }),
  z.object({
    operation: z.literal("get_runs"),
    ...simulatorBatchScope,
    runReference: idSchema.optional(),
    ...paginationSchema,
  }),
  z.object({
    operation: z.literal("stop_batch"),
    ...simulatorBatchScope,
    confirm: z.boolean().optional(),
  }),
  z.object({
    operation: z.literal("rerun_batch"),
    ...simulatorBatchScope,
    name: z.string().min(1).optional(),
  }),
  z.object({
    operation: z.literal("list_schedules"),
    projectId: idSchema,
    simulationReference: idSchema,
  }),
  z.object({
    operation: z.literal("upsert_schedule"),
    projectId: idSchema,
    simulationReference: idSchema,
    name: z.string().min(1).optional(),
    frequency: z.enum(SIMULATOR_SCHEDULE_FREQUENCIES).optional(),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Must be 24-hour 'HH:mm'")
      .optional(),
    numberOfRuns: simulatorCountSchema.optional(),
    enableSchedule: z.boolean().optional(),
  }),
  z.object({
    operation: z.literal("dashboard"),
    projectId: idSchema,
    section: z.enum(SIMULATOR_DASHBOARD_SECTIONS).optional(),
  }),
  z.object({
    operation: z.literal("persona_options"),
    projectId: idSchema,
    flowId: idSchema,
    numberOfSuccessCriteria: simulatorCriteriaCountSchema.optional(),
    language: simulatorLanguageSchema.optional(),
  }),
  z.object({
    operation: z.literal("generate_persona"),
    projectId: idSchema,
    flowId: idSchema,
    selectedMissionType: simulatorPersonaOptionSchema,
    selectedPersonaType: simulatorPersonaOptionSchema,
    numberOfSuccessCriteria: simulatorCriteriaCountSchema.optional(),
    language: simulatorLanguageSchema.optional(),
  }),
  z.object({
    operation: z.literal("regenerate_persona_field"),
    projectId: idSchema,
    fieldToRegenerate: z.enum(SIMULATOR_DRAFT_FIELDS),
    name: z.string().min(1),
    persona: z.string().min(1),
    personaName: z.string().min(1),
    mission: z.string().min(1),
    successCriteria: simulatorSuccessCriteriaSchema,
    successCriteriaIndex: z.number().int().min(0).optional(),
    language: simulatorLanguageSchema.optional(),
  }),
  z.object({
    operation: z.literal("import_transcript"),
    projectId: idSchema,
    filePath: z.string().min(1),
    flowId: idSchema.optional(),
    numberOfSuccessCriteria: simulatorCriteriaCountSchema.optional(),
    language: simulatorLanguageSchema.optional(),
  }),
]);

export type ManageSimulationsInput = z.infer<typeof manageSimulationsSchema>;

// ---------------------------------------------------------------------------
// manage_goals: goal definitions (service-api) and goal results (Insights)
// ---------------------------------------------------------------------------

/**
 * service-insights-api's goal report queries (PostgreSQL Insights) that read
 * Goals events; keep in step with `GOAL_REPORTS` in its packages/goals-skill.
 */
export const GOAL_REPORTS = [
  "goalsCompletionOverview",
  "goalsPerformanceOverview",
  "goalsPerformanceTotal",
  "goalsMoneySaved",
  "goalsTimeSaved",
  "goalsRevenueEarned",
  "goalsMoneySavedPerGoal",
  "goalsTimeSavedPerGoal",
  "goalsRevenueEarnedPerGoal",
] as const;

const goalStepSchema = z.object({
  id: idSchema.optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  type: z.enum(["start", "completion"]).optional(),
  order: z.number().int().min(0).optional(),
  metrics: z
    .array(
      z.object({
        _id: idSchema.optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        type: z.enum(["currency", "duration", "revenue"]).optional(),
        value: z.number().optional(),
      }),
    )
    .optional(),
});

/**
 * A goal's step list as the Goals page allows it: the start step first and at
 * least one completion step after it. service-api accepts other lists, but
 * such a goal can never be completed.
 */
const goalStepsSchema = z
  .array(goalStepSchema)
  .min(1, "steps needs at least a start step and a completion step.")
  .superRefine((steps, ctx) => {
    const ids = steps.map((s) => s.id).filter((id) => id !== undefined);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Each step id may appear only once in steps.",
      });
    }
    const problem = goalStepsProblem(steps.map((s) => s.type));
    if (problem)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  });

function goalStepsProblem(
  types: Array<string | undefined>,
): string | undefined {
  if (types.length < 2) {
    return "steps needs at least a start step and a completion step.";
  }
  if (types[0] !== "start") return 'The first step must have type "start".';
  if (types.slice(1).includes("start")) {
    return 'Only the first step has type "start".';
  }
  if (!types.includes("completion")) {
    return 'At least one step after the start step must have type "completion".';
  }
  return undefined;
}

const isoDateTime = z.string().datetime({ offset: true });

export const manageGoalsSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("list"),
    projectId: idSchema,
    name: z.string().trim().min(1).optional(),
  }),
  z.object({
    operation: z.literal("get"),
    projectId: idSchema,
    goalId: idSchema,
  }),
  z.object({
    operation: z.literal("create"),
    projectId: idSchema,
    name: z.string().trim().min(1),
    description: z.string().optional(),
    steps: goalStepsSchema.optional(),
  }),
  z
    .object({
      operation: z.literal("update"),
      projectId: idSchema,
      goalId: idSchema,
      name: z.string().trim().min(1).optional(),
      description: z.string().optional(),
      steps: goalStepsSchema.optional(),
    })
    .refine(
      (d) =>
        d.name !== undefined ||
        d.description !== undefined ||
        d.steps !== undefined,
      { message: "update needs at least one of name, description or steps." },
    ),
  z.object({
    operation: z.literal("delete"),
    projectId: idSchema,
    goalId: idSchema,
    confirm: z.boolean().optional(),
  }),
  z
    .object({
      operation: z.literal("results"),
      projectId: idSchema,
      report: z.enum(GOAL_REPORTS).optional(),
      from: isoDateTime.optional(),
      to: isoDateTime.optional(),
      name: z.string().trim().min(1).optional(),
      goalId: idSchema.optional(),
      queryHash: z
        .string()
        .regex(
          /^[0-9a-f]{8,128}$/i,
          "queryHash is the hex id of a pending report.",
        )
        .optional(),
    })
    .refine((d) => !!d.queryHash || (!!d.report && !!d.from && !!d.to), {
      message:
        "results needs report, from and to, or the queryHash of a pending report.",
      path: ["report"],
    })
    .refine(
      (d) =>
        !d.queryHash ||
        (d.report === undefined &&
          d.from === undefined &&
          d.to === undefined &&
          d.name === undefined &&
          d.goalId === undefined),
      {
        message:
          "Pass either queryHash, to load a pending report, or report, from and to, to start a new one. Not both.",
        path: ["queryHash"],
      },
    )
    .refine((d) => !(d.name && d.goalId), {
      message: "Pass name or goalId, not both.",
      path: ["goalId"],
    })
    .refine((d) => !d.from || !d.to || Date.parse(d.from) < Date.parse(d.to), {
      message: "from must be before to.",
      path: ["from"],
    }),
]);

export type ManageGoalsInput = z.infer<typeof manageGoalsSchema>;
