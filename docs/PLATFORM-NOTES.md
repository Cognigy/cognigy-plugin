# Cognigy platform notes

What this plugin learned about the Cognigy REST API and the platform while building on it. It is for anyone who calls the same API: another tool, a CLI, or an agent skill. Each note says what the platform does, what to do about it, and where the plugin handles it.

The notes were checked against a live platform when they were written. Versions are given where known. Platform behavior changes, so when a note turns out wrong, fix it here. Plugin-only design (tool budget, `_hints`, backup hold, installer) is out of scope; see [ARCHITECTURE.md](ARCHITECTURE.md) and `.claude/CLAUDE.md` for that.

Contents: [Hosts, routes and errors](#hosts-routes-and-errors) · [IDs and references](#ids-and-references) · [Async tasks](#async-tasks) · [Projects, locales and lists](#projects-locales-and-lists) · [AI Agents](#ai-agents) · [Legacy AI Agents](#legacy-ai-agents) · [Flow chart](#flow-chart) · [Node configs](#node-configs) · [Tools](#tools) · [LLMs and connections](#llms-and-connections) · [Knowledge](#knowledge) · [Packages](#packages) · [Snapshots](#snapshots) · [Endpoints](#endpoints) · [Webchat](#webchat) · [Voice](#voice) · [Project settings](#project-settings) · [Logs](#logs) · [Audit events](#audit-events) · [Versions and feature gates](#versions-and-feature-gates)

## Hosts, routes and errors

- **API host.** Users often give the UI host (`dev.cognigy.ai`). The API is served on `api-dev.cognigy.ai`. Add the `api-` prefix to a `*.cognigy.ai` host that lacks it, and strip trailing slashes. (`src/config.ts`)
- **Sibling hosts.** The API does not return the endpoint, webchat or static hosts. They are siblings of the API host: `api-dev.cognigy.ai` → `endpoint-dev…`, `webchat-dev…`, `static-dev…`; `cognigy-api-na1.nicecxone.com` → `cognigy-endpoint-na1…`. Without an `api` segment in the host, nothing can be derived, so ask for explicit URLs. (`src/config.ts`)
- **`/new` prefix.** The server mounts the modern router at both `/new` and the root, so `/v2.0/...` and `/new/v2.0/...` reach the same handlers. (`src/api/client.ts`)
- **AI Agents live elsewhere.** AI Agents are served by service-agents at the API origin root, `https://api-<env>/v1/...`, not under `/v2.0`. The same `X-API-Key` works there on clusters that run the auth gateway. (`src/tools/agentsV2.ts`)
- **Error bodies.** Cognigy errors look like `{ detail, title, status, code, traceId, details }`. service-agents also returns field errors as `errors: [{ field, message }]`. A body without `detail` or `title` did not come from Cognigy, usually an HTML page from a proxy. (`src/api/client.ts`)
- **Retries.** The client retries 429 and 5xx. Some 5xx are caused by bad input (an unparsable log date answers 500), so a retry does not always help. (`src/api/client.ts`, `src/tools/handlers.ts`)
- **Package downloads.** A package download link is absolute and redirects to a separate archive host, not the API host. Proxies and allowlists need both. (`src/api/client.ts`, `src/utils/proxy.ts`)

## IDs and references

- **Two ids per resource.** Most resources have a Mongo `_id` (24 hex, sometimes `id`) and a UUID `referenceId`. Routes take the `_id`. Links between resources hold the `referenceId`. For example:
  - agent → `skillReferenceIds`, `toolReferenceIds`, `largeLanguageModelReferenceId`, `personaReferenceId`, `voiceLargeLanguageModelReferenceId`;
  - `aiAgentJob` `config.aiAgent`, endpoint `agentId`, LLM `connectionId`, knowledge `cognigyParameters.stores`, knowledgeTool `knowledgeStoreId`, pre-turn `flowReferenceId`, `ttsCredentialReferenceId`.

  Store both ids and diff references by `referenceId`. A hex id in a reference field fails, often silently (a knowledge tool with a hex `knowledgeStoreId` finds nothing). (`docs/ARCHITECTURE.md`, `src/tools/handlers.ts`)

- **Fields that take either id.** An endpoint's `flowId` may hold the flow's `referenceId` or its `_id`; match both. An `aiAgentJob` `config.llmProviderReferenceId` may hold an LLM `referenceId`, its `_id`, or `"default"` (the model with `isDefault`). A flow's `localeReference` may match a locale's `_id` or `referenceId`. (`src/tools/handlers.ts`)
- **Field spellings vary.** A resource's project can be `projectId`, `projectReference`, `project` or `project._id`, depending on resource and version. Legacy agents return `projectReference`. A node's parent can be `parentId`, `parent_id`, a string `parent` or an object `parent` with `_id`/`id`. List responses are `{ items, total }` or a bare array. Normalize before comparing. (`src/tools/handlers.ts`, `src/tools/filters.ts`)
- **Ids are per environment.** Project, agent, flow and endpoint ids from one environment don't exist in another. Resolve by name or `referenceId` in the target. (`plugin/skills/environments`)
- **Ids change on restore.** After a snapshot restore every resource in the project has a new `_id`. Drop cached ids and list again. (`src/tools/snapshotManagement.ts`)
- **Agent kind from a 404.** AI Agent and legacy agent ids look the same. A 404 on `/v2.0/aiagents/{id}` or `/v1/agents/{id}` often means "right id, other kind"; try the other route. (`src/tools/agentsV2.ts`)

## Async tasks

- **Task routes.** Package export, upload and import, and snapshot create, restore and delete answer 202 with a task. Poll `GET /new/v2.0/tasks/{taskId}?projectId=`. The task is `{ _id, name, status, currentStep, totalStep, failReason, data }`. (`src/tools/handlers.ts`, `src/tools/packageManagement.ts`)
- **Statuses.** `queued` and `active` are still running, `done` is success, `error` carries `failReason`, `cancelled` and `cancelling` mean it did not happen. `currentStep === totalStep` while `active` is not done. (`src/tools/packageManagement.ts`)
- **Failures show only on the task.** The POST or DELETE succeeds; a duplicate snapshot name (409), the snapshot cap or a snapshot in use fail only on the task. (`src/tools/handlers.ts`)
- **A failed poll is not a failed task.** A network error or 5xx while polling leaves the outcome unknown. Check the resource before retrying the operation. (`src/tools/handlers.ts`)

## Projects, locales and lists

- **Scope.** Projects and audit events are organisation-scoped. Every other list needs `projectId`. (`src/tools/handlers.ts`)
- **Locales widen silently.** `GET /v2.0/locales?projectId=X` returns locales of every project the key can see when X is not one of them (for example a snapshot id). Filter by `projectReference === projectId`. The primary locale is flagged `primary` or `isDefault`; the language is in `nluLanguage`. (`src/tools/handlers.ts`, `src/tools/agentsV2.ts`)
- **Paging.** `GET /v2.0/endpoints` and `GET /new/v2.0/snapshots` page with `limit` and `skip`. `/v2.0/endpoints` ignores `offset` and returns the first page again, so an offset loop never ends. Speech credentials page by `page` and `pageSize` instead. (`src/tools/agentsV2.ts`, `src/tools/agentVoice.ts`)
- **Sorting.** List routes accept `sort=field:direction` on any returned field, for example `lastChanged:desc`. (`src/tools/definitions.ts`)
- **Names.** Resource names are capped at 200 characters, snapshot descriptions at 500. Names may not contain `\ / : * ? " < > | ¥`. (`src/tools/snapshotManagement.ts`)
- **Projects.** Create with `POST /v2.0/projects { name, color, locale }`. Projects have no `description`. `createdBy` and `lastChangedBy` are opaque user ids; `GET /v2.0/users/me` is the only way to learn which user an API key belongs to. (`src/tools/handlers.ts`, `src/tools/filters.ts`)

## AI Agents

- **Availability.** An organisation without AI Agents gets a bare 403 `{"detail":"forbidden"}` on every `/v1/` route (other 403s read "access denied: …"). A cluster without service-agents answers 404 or refuses the connection. Treat both as "AI Agents unavailable" and fall back to legacy agents. (`src/tools/agentsV2.ts`)
- **New projects lag.** service-agents learns about a new project 15 to 20 seconds after it exists and answers 403 on agents and personas until then. Retry 403 with backoff. (`src/tools/handlers.ts`)
- **Routes.** `/v1/agents`, `/v1/skills`, `/v1/tools`, `/v1/mcp-servers`, `/v1/agentpersonas`, all with `?projectId=`. Lists return `{ items, total }` and sort by creation only. (`src/tools/agentsV2.ts`)
- **Create.** `POST /v1/agents { projectId, localeReferenceId, personaReferenceId, largeLanguageModelReferenceId, … }`. Without an LLM the project default is used; without a default the agent has no LLM. Always set `agentType` (`"text"` or `"voice"`); when it is missing the platform creates a voice agent. (`src/tools/handlers.ts`, `plugin/skills/agent-creation`)
- **Persona.** The API accepts an agent without `personaReferenceId`, but the UI cannot save it. Never send `""`. A persona still in use cannot be deleted. Persona `voiceConfig` rejects empty strings. (`src/tools/agentsV2.ts`, `plugin/skills/agent-creation`)
- **Field limits.** `role` up to 100 characters, `instructions` up to 5000. The custom system prompt is up to 32 KiB. (`plugin/skills/agent-creation`, `src/tools/definitions.ts`)
- **PATCH replaces blocks.** `skillReferenceIds`, `toolReferenceIds`, a skill's `bundledTools` and `llmConfig` are replaced as a whole. Two parallel attaches both succeed but only the last is kept. Read, change and write one agent at a time. (`src/tools/handlers.ts`, `plugin/skills/agent-creation`)
- **Safety toggles.** A PATCH with `guardrails.safetySettings` stores every toggle you left out as off. Merge with the stored toggles first. (`src/tools/handlers.ts`)
- **Deleting components.** Deleting a tool detaches it from every agent. Deleting a skill or persona leaves it referenced, so detach first. An MCP server cannot be deleted while its imported tools exist. (`src/tools/handlers.ts`, `plugin/skills/agent-creation`)
- **Disabled tools.** `GET /v1/tools?projectId&agentReferenceId&includeHidden=true` also returns tools switched off for the agent; those are in `disabledToolReferenceIds`. (`src/tools/handlers.ts`)
- **Builtin tools.** Catalog: `GET /v1/builtin-tools`; descriptor and `defaultParameters`: `GET /v1/builtin-tools/{slug}`. Create with `POST /v1/tools { projectId, source: "builtin", type: slug, builtinSlug: slug, name, description, parameters }`. service-agents checks every instance against the live descriptor, so keys and types must come from it. `aiFilled` parameters take `value: null`. Only `execute-tool-flow` accepts keys the descriptor lacks. Rebuilding parameters from a map drops fields such as a Flow argument's default; merge with the stored ones by `key`. Slugs include `http-request`, `knowledge-search`, `send-email`, `handoff-to-flow`, `execute-tool-flow`, `voice-hangup`, `voice-transfer`. (`src/tools/agentsV2.ts`, `src/tools/handlers.ts`)
- **MCP servers.** Discover with `GET .../{id}/tools` (items under `items` or `tools`), sync with `POST .../{id}/tools/sync { projectId, import, remove, reviewedToolNames }`. `authType` is `none`, `oAuth2` or `customHeader`; the last two need `authConnectionReferenceId`. (`src/tools/handlers.ts`, `plugin/skills/agent-creation`)
- **Flow kinds.** `POST /v2.0/flows { projectId, name, kind }` with `kind: "preTurnFlow"` or `"flowExecutionTool"`. Without AI Agents both are rejected with a bare 400.
  - A pre-turn flow must end in `continueToAgent` (`agentV2ContinueToAgent`), or the agent answers with empty text. Hook it with `hooks.preTurn: [{ handler: { kind: "conversationFlow", flowReferenceId } }]` (at most one; `null` removes it).
  - A tool flow ends in `toolResult` (`agentV2ResolveToolAction`, `answer` required). Arguments arrive in `input.data.toolArgs`. Without a Tool Result the agent gets "The flow finished without returning an answer."
  - Neither kind can wait for input, and a tool flow keeps no state between calls.

  (`src/tools/handlers.ts`, `src/tools/nodeRegistry.ts`)

- **Gated routes answer 404.** While a feature is off, its routes answer 404 like a missing path: `.../voice-prompt` needs speech-to-speech, `.../system-prompt` needs the custom system prompt feature. Don't read that 404 as "agent not found". (`src/tools/agentsV2.ts`, `src/tools/handlers.ts`)
- **Custom system prompt.** `[[agent.*]]` tokens and `{{…}}` CognigyScript. `onBuildFailure` (`defaultPrompt` or `noAnswer`) applies when the template is too large or empty; a CognigyScript mistake renders empty without an error. (`plugin/skills/agent-creation`)

## Legacy AI Agents

- **No flow id.** A `/v2.0/aiagents/{id}` record has no `flowId`. `GET /v2.0/aiagents/{id}/jobs` returns the job nodes that use the agent, but not on every version. Fallbacks: a flow named `"<agent name> Flow"`, then scan `aiAgentJob` nodes for `config.aiAgent === agent.referenceId`. (`src/tools/handlers.ts`)
- **Create.** `POST /v2.0/aiagents { projectId, name, image: "default-avatar:1", imageOptimizedFormat: true }`, then a flow with an `aiAgentJob` node `{ aiAgent: <agent referenceId>, outputImmediately: true }`. "Could not find entry node in flow" right after creating the flow is transient: the entry node may not be in `GET /chart/nodes` yet. Retry with backoff. (`src/tools/handlers.ts`)
- **Fields.** Agent PATCH: `name`, `description`, `instructions` (up to 1000 characters). Job node: `llmProviderReferenceId`, `name`, `description`, `instructions`, `temperature`, `maxTokens`. (`src/tools/handlers.ts`, `plugin/skills/agent-creation`)

## Flow chart

All under `/v2.0/flows/{flowId}/chart`.

- **Order is a `next` chain.** `GET /new/v2.0/flows/{flowId}/chart` returns `{ nodes, relations }`, each relation `{ node, next, children }`. Run order follows `next` from the node with `type: "start"`. `next` is a node id or `null` (older data may hold an array). `children` is only for nesting (tool branches, if/else, switch). The order of `nodes` is not run order. Relations are per locale: pass `?preferredLocaleId=<flow localeReference>`. (`src/render/flowRender.ts`, `src/tools/handlers.ts`)
- **`isEntryPoint` is not the first node.** It is a per-node-type flag; every `aiAgentJob` reports `true`. Walk `next` from `start` instead. (`src/tools/voiceChecklist.ts`)
- **The node index holds defaults.** `GET /chart/nodes` returns no ordering, and its `config` is the node type's defaults, not the stored values (every `aiAgentJobTool` reads `toolId: "unlock_account"`; the bound agent of an `aiAgentJob` is not shown). Read real config with `GET /chart/nodes/{id}`, in small batches to avoid 429. Never diff or merge against the index: a PATCH built from it writes defaults over stored values. (`src/tools/handlers.ts`)
- **Index and chart differ.** `/chart` excerpts may lack `label`; only `/chart/nodes` carries `isDisabled`. Merge by id. At runtime a disabled node is skipped: execution continues at its `next` and its children never run. Some list projections omit parent references, so every child looks unparented. (`src/tools/handlers.ts`, `src/render/flowRender.ts`)
- **`preview` is server-computed.** An `aiAgentJob` node's `preview` (avatar and name) is computed from `config.aiAgent`. A config PATCH without `aiAgent` makes the backend store `preview` as a bare string and the avatar is gone. Re-send `config.aiAgent` in every `aiAgentJob` config PATCH, and never write `preview` yourself. (`src/tools/handlers.ts`)
- **Creating nodes.** `POST /chart/nodes { type, extension, mode, target, label, config }`.
  - `mode: "append"` after a top-level node; the first node goes after `start`.
  - `mode: "appendChild"` for a child of a tool or job node.
  - Before a top-level node use `mode: "prepend"`. `insertBefore` searches `children`, finds nothing and throws "Error while reading ChartData". You cannot `prepend` on `start` or `append` on `end`.
  - `appendChild` onto `aiAgentJobTool`, `llmPromptTool`, `then`, `else`, `case` or `default` creates an orphan with `parentId: null`. Use `append` on those targets.

  (`src/tools/handlers.ts`)

- **Auto-created children.** Creating an `aiAgentJob` adds a placeholder `aiAgentJobTool` named "unlock_account". Creating an `llmPromptV2` adds a non-deletable `llmPromptDefault` branch and a placeholder `llmPromptTool` with no marker. `ifThenElse` creates `then`/`else`; `lookup` creates `case`/`default` with empty case values. Reconcile these after create; any type ending in `Default` cannot be deleted. (`src/tools/handlers.ts`, `plugin/skills/flow-nodes`)
- **Config keys.** Writes are checked against the node type's descriptor, and wrong keys fail in two ways. A create with unknown keys fails with "Node config validation failed". A PATCH can store keys the node type doesn't use and then ignore them: AI-Agent-only tool keys (`knowledgeStoreId`, `topK`, `recipient`) under an LLM Prompt parent look saved and do nothing. Check keys against the node's real type and parent, and read back. (`src/tools/handlers.ts`)
- **PATCH shape.** The plugin reads the node, merges the change into its stored `config` and PATCHes that. Two exceptions: a `case` node takes exactly `{ config: { case: { value } } }`, and a code node takes `{ config: { code } }`. (`src/tools/handlers.ts`)
- **Node placement.** Don't put nodes before the `aiAgentJob` node; it causes conversation loops. Voice flows are the exception: `setSessionConfig` (extension `@cognigy/voicegateway2`) must be the first node, prepended before the AI Agent node. (`plugin/skills/flow-nodes`, `plugin/skills/voice-go-live-checklist`)

## Node configs

- **Type names differ from the UI.** If → `if`, Lookup → `switch`, Set Session Context → `addToContext`, LLM Prompt → `llmPromptV2`, Continue to AI Agent → `agentV2ContinueToAgent`, Tool Result → `agentV2ResolveToolAction`. Extensions: `@cognigy/basic-nodes`, `@cognigy/voicegateway2`, `@cognigy/cxone` (gated per organisation). Enum values are case-sensitive. (`src/tools/nodeRegistry.ts`)
- **Code nodes.** TypeScript, compiled on the server after the write. GET returns `config.transpiled` (compiled JS, up to about 200k characters) and `config.hasError`, also under `config.mock`. Strip all four before diffing or writing back. The PATCH response echoes your input; re-GET to see `hasError: true`, which means the save worked but the code didn't compile. (`src/tools/handlers.ts`, `src/tools/filters.ts`)
- **Code node runtime.** No `fetch`, XMLHttpRequest, `require`/`import`, top-level `return` or `api.httpRequest` (Functions only). Globals: `moment`, `_`, `xmljs`, `getTextCleaner`. `api.setState`/`getState`/`resetState` were removed in 2026.12.0. More than 100 `api.*` calls aborts the node. A thrown error stops the flow, but the turn still answers 200. (`src/tools/codeNodeHints.ts`, `plugin/skills/flow-nodes`)
- **Say node.** `{ say: { text: string[], type: "text", data: "", linear: false, loop: false, _cognigy: {} } }`. Rich output sets `type` and puts the payload under both `_cognigy._default._<kind>` and `_data._cognigy._default._<kind>`. An Adaptive Card goes in as `{ type: "adaptiveCard", adaptiveCard: <card> }`; a bare card works at runtime but opens empty in the Designer. Replace a card whole in both places; a deep merge keeps keys the new card dropped. `adaptiveCard` still needs `text` (`""` works). A quick reply with `contentType: "trigger_intent"` carries the intent in `intentName`. (`src/tools/handlers.ts`, `plugin/skills/flow-nodes`)
- **HTTP Request node.** The method is in `type`. `headers` is a JSON string, not an object. Body: `payloadType: "json"` with `payloadJSON`, or `"text"` with `payloadText`. The response lands at `input.httprequest` as `{ result, statusCode, length }`. A host it cannot reach writes no log entry and the flow carries on. (`src/tools/handlers.ts`, `plugin/skills/tools-setup`)
- **Conditions.** `if` takes `condition: { condition: "<script>", type: "condition", rule: { left, operand, right } }`. Conditions are plain expressions without `{{ }}`. (`src/tools/handlers.ts`, `plugin/skills/flow-nodes`)
- **Question node.** `resultLocation` is where the answer is read from, not where it is stored; `context.first` there rejects valid answers. The answer is always in `input.result`. (`plugin/skills/flow-nodes`)
- **LLM Prompt node.** `llmPromptV2` is a top-level node after `start` and needs no agent. Config `{ prompt, storeLocation: "stream", llmProviderReferenceId? }`; without `llmProviderReferenceId` (or with `"default"`) it uses the project's Generative AI default. `immediateOutput` only applies with `storeLocation` input or context. `errorHandling` defaults to `continue`, so a failing LLM gives an empty reply, not an error. (`src/tools/handlers.ts`, `plugin/skills/flow-nodes`)
- **Wait for Input.** No timeout, and it doesn't resume in tool flows or after a flow reset. (`plugin/skills/flow-nodes`)
- **xApps.** `initAppSession` must run before any other xApp node; it creates the session and fills `input.apps.url`. Submitted data arrives at `input.data._cognigy._app.payload`. The `openXApp` button type is unreliable; use a `web_url` button with `{{input.apps.url}}`. (`plugin/skills/xapps`, `src/tools/handlers.ts`)

## Tools

- **Tools are flow nodes.** There is no tool list route for flow-based tools. Read them from the chart (`toolId`, `label`, `type`). The node label is the snake_case `toolId`, and `toolId` must be unique within the agent's flow; duplicates give empty or failed replies. (`src/tools/definitions.ts`, `plugin/skills/tools-setup`)
- **Node types.** Under `aiAgentJob`: `aiAgentJobTool` (HTTP tools too), `knowledgeTool`, `sendEmailTool`, `aiAgentJobMCPTool`, `aiAgentJobA2AAgent`; also seen `handoverToAiAgentTool`, `handoverToHumanAgentTool`, `executeWorkflowTool`. Under `llmPromptV2`: only `llmPromptTool` and `llmPromptMCPTool`, no knowledge or send-email tools. Resolve nodes: `aiAgentToolAnswer`, `aiAgentJobCallMCPTool`, `aiAgentJobCallA2AAgent`. (`src/tools/handlers.ts`)
- **HTTP tool tree.** Built in UI order, one POST per node, nothing atomic: `aiAgentJobTool` (appendChild to the job) → `aiAgentToolAnswer` (append on the tool, `answer: "{{JSON.stringify(input.httprequest)}}"`, must exist before the HTTP node) → optional code node → `httpRequest` → optional code node. Delete what you created when a step fails. A general tool's answer is `"{{JSON.stringify(input.result)}}"`; an empty answer means the LLM gets nothing. (`src/tools/handlers.ts`, `plugin/skills/tools-setup`)
- **Tool arguments.** Under `aiAgentJob` they are at `input.aiAgent.toolArgs`; under `llmPromptV2` at `input.llmPrompt.toolArgs`, where `input.aiAgent` is `null`. The wrong path silently gives no arguments. (`plugin/skills/tools-setup`)
- **Parameters are a JSON Schema string.** The backend only checks "string, at most 100,000 characters" and passes it to the LLM verbatim. An unparsable schema is silently dropped (the tool is called with no arguments). A schema that breaks strict-provider rules fails every turn with 400: OpenAI Responses-API models (gpt-5.x) need `additionalProperties: false` on every object and every key in `required`. Parameters also need `useParameters: true`. Validate before writing. (`src/tools/toolParameters.ts`, `src/tools/handlers.ts`)
- **Other configs.** knowledgeTool: `{ knowledgeStoreId: <store referenceId>, toolId, description, topK? }`. MCP tool: `name` (not `mcpName`), `mcpServerUrl`, `timeout`. An A2A tool keeps its name in both `label` and `config.name`; rename both. (`src/tools/handlers.ts`)

## LLMs and connections

- **Provider names.** Exact camelCase; `"openai"` gives "Invalid provider". Connection types (extension `@cognigy/generative-ai-provider`):

  | provider           | connection type                                                               |
  | ------------------ | ----------------------------------------------------------------------------- |
  | `openAI`           | `OpenAIProvider`                                                              |
  | `azureOpenAI`      | `AzureOpenAIProviderV2` (`modelType` is the deployment name)                  |
  | `anthropic`        | `AnthropicProvider`                                                           |
  | `google`           | `GoogleVertexAIProvider`                                                      |
  | `mistral`          | `MistralProvider`                                                             |
  | `openAICompatible` | `OpenAICompatibleProvider`                                                    |
  | `awsBedrock`       | `AwsBedrockProvider` (keys) or `AwsBedrockProviderIamRole` (`roleArn`, gated) |

  (`src/tools/handlers.ts`, `plugin/skills/llm-providers`)

- **Connections are project-scoped.** An LLM can't use another project's `connectionId`. Move an LLM with its connection in one package. The dependency graph does not always link an LLM to its connection, so add it to the export yourself. (`src/tools/packageManagement.ts`)
- **Usable LLMs.** A text model with a `connectionId`, or a NiCE-provided one (`isInPlatformLlm: true`) that needs none. NiCE-provided models never move between projects. Without a connection a node fails silently with an empty reply. (`src/tools/handlers.ts`, `plugin/skills/agent-creation`)
- **First LLM becomes default.** A project's first LLM becomes its default whatever it is, including `gpt-live-1`. Embedding and speech-to-speech models can't answer a text node. Create the text LLM first. (`src/tools/handlers.ts`)
- **Create and test.** `POST /v2.0/largelanguagemodels { projectId, name, modelType, provider, connectionId, isDefault, apiType?, [provider]: meta }`, test with `POST .../{id}/test` → `{ isCredentialsValid, msg }`. Unset `isDefault` before deleting a default LLM. `apiType` (`chatCompletion` or `responses`) applies to openAI, azureOpenAI and openAICompatible. (`src/tools/handlers.ts`)
- **Use-case lists.** `GET /new/v2.0/largelanguagemodels?projectId&useCase=aiAgent|promptNode|knowledgeSearch|answerExtraction` returns the same candidates as the UI dropdowns. Older platforms reject `useCase`; fall back to `/v2.0/largelanguagemodels` and filter. (`src/tools/handlers.ts`)
- **Custom models.** For openAICompatible (and other Bedrock models), `modelType` is `custom-model` or `custom-embedding-model` and the real name is in `<provider>.customModel`. openAICompatible also takes `baseCustomUrl` and an optional `customAuthHeader` (the key goes in that header instead of Bearer). Detect embedding models with a case-insensitive `/embed/`. The Completions API for custom LLMs is set to be removed in 2026.24.0. (`src/tools/handlers.ts`, `plugin/skills/llm-providers`)
- **AWS Bedrock.** Needs `region`. Built-in ids are the Nova models and `amazon.titan-embed-text-v2:0`; anything else, Claude included, is `custom-model` with the id or inference profile in `customModel`. `apiKey` is rejected. IAM-role connections fail with "This type is not enabled for your installation" unless enabled. Bedrock answers 400 to an empty system prompt. (`plugin/skills/llm-providers`)
- **Speech-to-speech models.** `gpt-live-1` (`modelGroup: "voiceToVoice"`, openAI only) works only as an AI Agent's `voiceLargeLanguageModelReferenceId`. Bound as the text LLM it returns nothing and no error. Creating it while speech-to-speech is off answers 400 "not enabled". (`src/tools/agentVoice.ts`, `src/tools/handlers.ts`)

## Knowledge

- **Order.** The project needs an embedding model before a store can be created, and Knowledge AI settings should be in place before sources are added. Knowledge Search and Answer Extraction models must be LLM `referenceId`s from the same project. (`plugin/skills/knowledge-setup`, `src/tools/handlers.ts`)
- **File sources.** Multipart `POST /v2.0/knowledgestores/{id}/sources/upload`. PDF, TXT, DOCX, CTXT, PPTX up to 10 MB; the extension decides processing. Ingestion is async (10 to 60 seconds) with `taskData.taskId`. (`src/tools/handlers.ts`)
- **URL and manual sources.** `POST .../sources { name, type: "url", url }` (async, URL must be public) or `{ name, type: "manual" }`; the manual response may be wrapped in `knowledgeSource`. Add chunks with `POST .../sources/{sourceId}/chunks { text, order }`; a new chunk is searchable after a few seconds. Chunk fields: `text`, `order`, `disabled`. (`src/tools/handlers.ts`)
- **Not in snapshots.** Stores, sources and chunks are not in snapshots and are not restored. (`src/tools/snapshotManagement.ts`)

## Packages

- **Export.** Graph: `GET /new/v2.0/projects/{projectId}/graph?packages=false&dependencies=true`. Export with `POST /new/v2.0/packages { projectId, name, description, resourceIds }` → task; `task.data.packageId` when done. Download with `POST /new/v2.0/packages/{id}/downloadlink`; the link needs authentication. Retired LLMs and Functions are skipped. (`src/tools/handlers.ts`, `src/tools/packageManagement.ts`)
- **Upload.** `POST /new/v2.0/packages/upload` (multipart, with `projectId`) → task; extraction is async. The import preview is the graph with `?packages=true`. (`src/tools/handlers.ts`)
- **Import.** `POST /new/v2.0/packages/{packageId}/merge { resourceIds, strategies: [{ _id, autoRename: true, identityConflictStrategy }], localeMapping: [{ packageLocaleId, agentLocaleId }] }` → task. Conflicts match by `referenceId`. `re-identify` (the UI default) imports an existing resource as a new copy; `replace` updates it in place. Knowledge stores default to `replace`. Pass `replace` for repeat imports. Locales are not imported; they are mapped. (`src/tools/handlers.ts`, `src/tools/packageManagement.ts`)
- **Types.** connection, endpoint, flow, function, lexicon, nluconnector, largeLanguageModel, goal, knowledgeStore, playbook, agentAssistConfig, aiAgent, handoverProvider, simulation, and `aiAgentV2`, `aiAgentV2Tool`, `aiAgentV2Skill`, `aiAgentV2McpServer`, `aiAgentV2Persona`. (`src/tools/packageManagement.ts`)

## Snapshots

- **What's in.** AI Agents with skills, tools, MCP servers and personas, legacy agents, flows, connections, LLMs, lexicons, extensions, functions, playbooks, goals, snippets, locales and project settings. **What's out:** endpoints (and their keys), Knowledge AI, Intent Trainer sentences, analytics, contact profiles, logs, other snapshots and packages, Agent Assist configs. (`src/tools/snapshotManagement.ts`)
- **Cap.** 10 per project by default, configurable per installation and exposed only on the UI's `/api/config`, not over REST. Past the cap the task fails with "Limit of allowed Snapshots". Read every page before counting. (`src/tools/snapshotManagement.ts`)
- **Find the new one.** The create task does not return the snapshot id. Look it up with `GET /new/v2.0/snapshots?projectId&filter=<name>` and take the exact name match (`filter` is a substring match). Names are unique per project and cannot be changed later; there is no PATCH. (`src/tools/handlers.ts`, `src/tools/snapshotManagement.ts`)
- **No project on the snapshot.** A snapshot exposes only `name`, `description`, `isPackaged`, `_id`, `hash`, `createdBy`, `createdAt`. Restore and delete act on whichever project owns the id, so check the id is in that project's list first. (`src/tools/handlers.ts`)
- **Restore.** `POST /new/v2.0/snapshots/{id}/restore` with no body; sending `projectId` raises "ProjectId was specified in multiple locations". Restore deletes every snapshottable resource, re-creates it with new ids, rewrites endpoint locale references and flushes the project cache. Endpoints on non-primary locales need manual repair. A failed restore can leave the project half restored. (`src/tools/handlers.ts`, `src/tools/snapshotManagement.ts`)
- **Delete.** A snapshot an endpoint uses cannot be deleted; the "attached to an endpoint" error shows only on the task. (`src/tools/snapshotManagement.ts`)

## Endpoints

- **Target.** Three fields: `flowId`, `targetType` (`"flow"` or `"agent"`) and `agentId` (the AI Agent's `referenceId`, empty for flows). Always set all three; an agent endpoint ignores a new `flowId` alone. (`src/tools/handlers.ts`)
- **Create.** `POST /v2.0/endpoints { projectId, entrypoint: projectId, channel, name, flowId, targetType, agentId, localeId }`. Channels include `rest`, `webchat3`, `voiceGateway2`, `a2aServer`. Re-GET after create for `URLToken` and the full settings. Take an endpoint offline with `PATCH { active: false }`. (`src/tools/handlers.ts`)
- **`localeId`.** Must be a locale `referenceId`. An empty or wrong value leaves "Open Demo Webchat" disabled for good; the editor never fills it in. (`src/tools/handlers.ts`)
- **URLs.** `{endpointBase}/{URLToken}` for most channels (the base may carry a path prefix on-prem). A2A: `{endpointBase}/a2a/v1/{URLToken}`, Agent Card at `/.well-known/agent.json`; the plain URL gives a silent 404. Webchat demo: `{webchatBase}/v3/{URLToken}`. WebRTC demo: `{staticBase}/webrtc/?token={URLToken}`. Voice Gateway WebSocket: `{endpointBase}/{URLToken}/voiceGateway` over `ws`. The `URLToken` works like a secret. (`src/tools/handlers.ts`, `src/utils/endpointUrl.ts`)
- **Test mode.** `{endpointBase}/test/{URLToken}` processes a message normally but keeps it out of the billable count. It needs Cognigy 4.27 or newer. Fair-use limit: 600 test messages per hour; how it is enforced is not documented. (`src/utils/endpointUrl.ts`)
- **Fresh endpoints.** Config takes a moment to propagate. The first reply can be empty, and a session that hit the stale config stays broken. Wait a few seconds and use a new `sessionId`. (`src/tools/handlers.ts`)
- **REST replies.** Body `{ userId, sessionId, text, data? }`. Replies in `text` and `outputStack[]`, with `traceId`. `_finishReason: "stop"` with `text: ""` is a clean, empty completion. An agent endpoint answers 200 with an `error` field when the turn failed. (`src/tools/handlers.ts`, `plugin/skills/agent-red-team`)
- **Status codes don't prove the outcome.** A crashed flow still answers 200 with what it output before the crash. An Execution Finished transformer runs after the flow and can set any status, 404 included. A gateway timeout can hide a completed run. An unknown token gives an empty 400 on both the normal and the test path. Check logs before re-sending; never replay automatically. (`src/tools/handlers.ts`)
- **Sessions.** A REST endpoint resets the flow state when the last flow, entrypoint or locale differs. Transcripts exist only when the endpoint collects conversations. (`plugin/skills/flow-nodes`, `plugin/skills/troubleshooting`)
- **A2A servers.** Settings: `agentName`, `agentDescription`, `skills`, `enableStreaming`, `a2aServerEndpointAuthentication.authenticationType` (`none` or `apiKey`). The key guards messages, not the Agent Card. Callers send it in `x-a2a-endpoint-key`. (`src/tools/handlers.ts`, `plugin/skills/a2a-setup`)

## Webchat

- **Send the whole settings object.** Webchat v3 settings are nested groups (`colors`, `layout`, `behavior`, `startBehavior`, `homeScreen`, `teaserMessage`, `chatOptions`, `privacyNotice`, `businessHours`, `unreadMessages`, `maintenance`, `demoWebchat`, `fileStorageSettings`, `customJSON`). Validation crashes when a group is missing, so GET, merge and PATCH the complete `settings`. (`src/tools/handlers.ts`, `src/tools/webchatSettings.ts`)
- **Two response shapes.** GET returns the nested form; POST and PATCH may answer nested or flat (`colorScheme`, top-level `enablePersistentMenu`). Normalize before diffing. (`src/tools/filters.ts`)
- **Names differ from the UI.** For example `botMessageColor`, `chatInterfaceColor`, `AIAgentNoticeText`; `scrollingBehavior` is `alwaysScrollToBottom` or `scrollUntilLastInputAtTop`; the "text field" start behavior is `"none"`; `chatOptions.rating.enabled` is `"once"` or `"never"`. Conversation starters and quick replies allow up to 5 items. Full mapping in `src/tools/webchatSettings.ts`.

## Voice

- **Agent voice settings are a hidden tool.** One builtin `voice-config-defaults` tool instance on the agent's `toolReferenceIds`. Find it with `GET /v1/tools?projectId&agentReferenceId&includeHidden=true&source=builtin`. Only set keys are stored; the effective settings are the descriptor defaults with the stored values on top. Deleting the instance resets the agent to defaults. (`src/tools/agentVoice.ts`)
- **Speech resolution.** A TTS block counts only with vendor, voice and language; STT with vendor and language. An incomplete block is ignored and the call falls back to the endpoint's speech, then the project default credential, then NiCE-provided speech. Credentials resolve by `{tts,stt}CredentialReferenceId`, older saves by vendor plus `{kind}Label`. For an AI Agent, don't set speech on the endpoint. (`src/tools/agentVoice.ts`, `plugin/skills/voice-gateway-setup`)
- **Speech credentials.** `GET /v2.0/voice/speechCredentials?projectId&type=primary&page&pageSize` → `{ data, total }`, secrets stripped. Flags: `systemProvided` (NiCE-provided), `useForTts`/`useForStt`, `isDefaultTts`/`isDefaultStt`, `status.state === "error"`. Voices: `GET .../speechCredentials/{id}/voices?projectId&capability=tts&language`. (`src/tools/agentVoice.ts`)
- **Speech-to-speech is invisible when off.** While it is off, writes silently drop `voiceLargeLanguageModelReferenceId`, `realtimeVoice` and `voicePromptTemplate`, and reads hide them. Read back after writing. `""` or `null` resets a field; `realtimeVoice` defaults to `marin`. Nothing on the endpoint shows that a call runs speech-to-speech; the agent's voice model decides. (`src/tools/handlers.ts`, `plugin/skills/s2s-demo`)
- **WebRTC.** Provision with `PATCH /new/v2.0/endpoints/{id} { createWebrtcClient: true, channel: "voiceGateway2", name, URLToken, localeId, webrtcWidgetConfig }`. `name` and `localeId` are read from the body, not the stored endpoint ("Mandatory fields missing" without them). It fails with a "voice preview" error until the project's voice preview provider is set, for AI Agents too. (`src/tools/handlers.ts`)
- **Voice Gateway endpoints.** Speech credentials at `voiceSettings.{tts,stt}.credentialId` (24 hex). Only a Voice Gateway endpoint's speech applies to calls. Provider status, labels, regions and failover live in the Voice Gateway app, not the REST API. (`src/tools/agentVoiceChecklist.ts`, `plugin/skills/voice-go-live-checklist`)
- **Legacy voice flows.** `setSessionConfig` keys: continuous ASR is `asrEnabled`, plus `bargeInOnSpeech`/`bargeInOnDtmf`, `userNoInputTimeout(Enable)`/`userNoInputRetries`, `flowNoInputTimeout(Enable)`/`flowNoInputSpeech`/`flowNoInputFail`, `silenceOverlayAction`/`silenceOverlayDelay`, `sttHints`. (`src/tools/voiceChecklist.ts`)

## Project settings

- **Route.** `PATCH /new/v2.0/projects/{projectId}/settings`. (`src/tools/handlers.ts`)
- **Knowledge AI.** `{ generativeAISettings: { enabled: true, useCasesSettings: { knowledgeSearch: { largeLanguageModelId }, answerExtraction: { largeLanguageModelId } } }, knowledgeAISettings: { fileExtractor, azureDIConnectionId } }`. Which model types are accepted depends on the installation ("model type not allowed"). (`src/tools/handlers.ts`, `plugin/skills/settings`)
- **Voice preview.** `audioPreviewSettings: { provider, isNiceProvided, connections: { [provider]: { connectionId } } }`. NiCE-provided: `isNiceProvided: true`, `connectionId: null`. Otherwise the connection `referenceId` from `GET /new/v2.0/connections?projectId` with extension `@cognigy/audio-preview-provider` and type `MicrosoftSpeechProvider`, `GoogleSpeechProvider`, `AWSSpeechProvider`, `DeepgramSpeechProvider` or `ElevenLabsSpeechProvider`. (`src/tools/handlers.ts`)

## Logs

- **Route.** `GET /v2.1/projects/{projectId}/logs[/{id}|/tail]` from 2026.7.0; before that it answers 404, so retry on `/v2.0/...`. If both 404, the first 404 stands. (`src/tools/handlers.ts`)
- **Access.** A project from another environment, or one the key can't see, answers 403, not 404. The project role `basic` can't read logs; `logs` or `developer` can. Entries are kept 24 hours. (`src/tools/handlers.ts`)
- **Time window.** The list route searches the last hour unless you pass `startDate`/`endDate` (ISO 8601; anything else answers 500). The tail route reads back only to a cluster cutoff (2 h on trial) unless you pass `lastTimeWindow` (12 works everywhere), which needs the header `x-cognigy-log-model-version: v2`; some platforms answer 400, then retry without. (`src/tools/handlers.ts`)
- **Finding a turn.** Only `/tail` filters by `sessionId`, and a turn's endpoint-level entries, including node errors, have no `sessionId`. Read a turn with `filter=<traceId>` and keep entries where `traceId` matches; `filter` is free text and `total` overcounts. Newest first; the tail's `total` is always -1. Entries appear a few seconds after the reply. (`src/tools/handlers.ts`)
- **Entry shape.** Text in `msg`; level in `type` (or `metadata.type` on the v2 model), filtered with the `type` param; session at `meta.sessionId`; `meta.text` holds the user input or agent output. `meta.URLToken` and `meta.originalError` (a platform stack trace) should not be shown or stored. Blind mode masks `userId`, `text` and `data`. (`src/tools/handlers.ts`, `src/tools/filters.ts`)

## Audit events

- **Route.** `GET /v2.0/auditevents`, organisation-scoped (no `projectId`). A 403 means the key's user has no Admin Center access. The live API returns the changed-resource chain as `chain`, although the REST docs say `modifiedResources`. (`src/tools/handlers.ts`, `src/tools/filters.ts`)
- **Who did it.** From 2026.17.0 the platform records `performedBy: { actor, taskId?, sessionId? }`, stored only for non-human actors (no field means a person). Callers declare themselves with a JSON header whose actor field is named `type` (not `actor`), with a mandatory string `taskId`. Get any part wrong and the claim is dropped silently: the write is recorded as `api-key` (2026.21.0+) or as a person.
  - 2026.17.0 to 2026.21.x read only `X-Ask-AI-Context`, actor `mcp-plugin`.
  - 2026.22.0+ read only `X-AI-Assist-Context`, actor `agent-plugin`.
  - Send both headers to cover both. The claim is self-declared, so treat it as provenance, not proof.

  (`src/utils/actorContext.ts`)

- **Filters.** The repeatable `actor[]` and `type[]` filters need 2026.17.0+; older platforms answer 400 or ignore them. Check the returned page against the filters and filter in-process when they weren't applied. (`src/tools/handlers.ts`)

## Versions and feature gates

| Version or gate                                 | What changes                                                     |
| ----------------------------------------------- | ---------------------------------------------------------------- |
| Cognigy 4.27                                    | Endpoint test mode (`/test/<URLToken>`)                          |
| 2026.7.0                                        | Logs on `/v2.1`; States deprecated                               |
| 2026.10                                         | Bedrock `anthropic.claude-3-5-sonnet-20240620-v1:0` removed      |
| 2026.12.0                                       | `api.setState`/`getState`/`resetState` removed                   |
| 2026.17.0                                       | Audit `performedBy`, `actor[]`/`type[]` filters                  |
| 2026.21.0                                       | API-key writes recorded as actor `api-key`                       |
| 2026.22.0                                       | Audit header `X-AI-Assist-Context`, actor `agent-plugin`         |
| 2026.24.0 (planned)                             | Completions API for custom LLMs removed                          |
| AI Agents (per organisation)                    | `/v1/*` routes; `preTurnFlow` and `flowExecutionTool` flow kinds |
| `FEATURE_ENABLE_V2V`                            | Speech-to-speech fields and `/voice-prompt` routes               |
| `FEATURE_ENABLE_AGENTS_V2_CUSTOM_SYSTEM_PROMPT` | `/system-prompt` routes                                          |
| `FEATURE_ENABLE_IAM_AWS_CONNECTION_WHITELIST`   | `AwsBedrockProviderIamRole` connections                          |
| NiCE-provided speech (per organisation)         | `systemProvided` speech rows                                     |
| CXone status (per organisation)                 | `cxOneSendCopilotStatus` node                                    |

Probe routes for the gates: `/v1/agents/capability-probe/system-prompt` and `/v1/agents/capability-probe/voice-prompt` answer 404 while the feature is off and 400 for the malformed id when it is on. (`src/tools/agentsV2.ts`)
