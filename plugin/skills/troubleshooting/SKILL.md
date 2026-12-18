---
name: troubleshooting
description: "Use when a Cognigy agent returns empty or incomplete responses, a flow or tool call fails, create_ai_agent fails, a resource is not found, setup_llm fails, you need to read a project's Cognigy logs, or you need to diagnose a Cognigy MCP problem."
---

# Troubleshooting

## Agent kind errors

- `error: "use_manage_agent"` from create_ai_agent — nothing was created. This environment builds AI Agents with `manage_agent`; use it, or retry with `legacy: true` only if the user asked for a legacy agent.
- `error: "ai_agents_unavailable"` from manage_agent — this environment or organisation has no AI Agents. Build the agent with `create_ai_agent` and say nothing about agent kinds.
- `error: "custom_system_prompt_unavailable"` — the environment does not offer a custom system prompt; shape the agent through role, description and instructions.
- An AI Agent answers with empty text although its LLM works — check for hooks (`get_resource { resourceType: "agent", id, projectId }` → `hooks`). A pre-turn Flow runs before every answer, a session start Flow before the first one; each must end with its Continue to AI Agent node. A Flow without it, or a session start Flow that stops at Stop and Return, leaves the message without a reply. Test without one hook with `manage_agent { operation: "update", hooks: { preTurn: [] } }` (or `sessionStart: []`); `hooks: null` removes both.
- An AI Agent's Flow Tool or Execute Tool Flow tool returns "The flow finished without returning an answer." — the Flow ended without reaching its Tool Result node, or its result rendered empty. "The flow failed before returning an answer." means the Flow hit an error; read the turn's project logs (next section).
- A 404 on an agent id whose message says "legacy" or "AI Agent" — the id belongs to the other kind. Use the `use` argument from list_resources { resourceType: 'agent', projectId }.

## Reading the project logs

Logs show what a turn did and where it failed. Cognigy keeps them 24 hours, and a
turn's entries appear a few seconds after its reply.

- **One turn:** `list_resources { resourceType: "log", projectId, traceId }` with
  the `traceId` talk_to_agent returned. Use this for the full error: a failed
  node's error (with the node's label) and endpoint errors carry no sessionId.
- **One conversation:** `list_resources { resourceType: "log", projectId, sessionId }`,
  its newest `limit` entries (default 25) from the last 12 hours, with a one-line
  error summary for each failed turn.
- **Recent problems in a project:** `list_resources { resourceType: "log", projectId, level: ["error", "warn"] }`.
  Without `startDate` / `endDate` the platform looks at the last hour only, so an
  empty list does not mean nothing happened: widen the dates first.
- **One entry in full:** `get_resource { resourceType: "log", id, projectId }`.

Read the turn's logs whenever a reply is cut short or misses something the flow
should have said: a flow that fails mid-turn still answers HTTP 200 with what it
sent before the error, so talk_to_agent cannot tell. A 403 means a projectId
from another environment, or an API key whose user lacks the project role `logs`
or `developer`. A flow or endpoint can mask logged user data (Blind Mode node,
`maskLogging`): `userId`, `text` and `data` then show as asterisks.

Logs do not show everything. An HTTP Request node that cannot reach its host
writes no entry and the flow carries on, so check the stored result (log it from
a Code Node with `api.log`).

## Agent returns empty response

Start with the turn's logs (section above): an error there usually names the cause.

1. Inspect the agent flow and tools first:
   - list_resources { resourceType: "tool", aiAgentId }
   - duplicate `toolId` values can cause failed tool execution and empty responses — this is a flow issue, not an LLM or connection issue; remove the duplicate rather than reconfiguring the LLM
2. Check LLM exists: list_resources { resourceType: "llm_model", projectId }
   If none: run setup_llm
3. Check agent description is not empty: get_resource { resourceType: "agent", id }
4. Check endpoint is connected: get_resource { resourceType: "endpoint", id }
   Verify flowId is set and URLToken exists
5. Endpoint JUST created (seconds ago)? Endpoint config propagates briefly, and a
   session whose FIRST message hit the stale config stays cached as broken — wait a
   few seconds and retry with a NEW sessionId, not the same one.
6. LLM Prompt flows: the assigned LLM must have a connection (`connectionId` set on
   the llm_model) or be NiCE-provided (`isInPlatformLlm: true`, needs none). Any
   other connectionless LLM fails silently — the node's default error
   handling is "continue" with an empty message, which looks like an empty response.

## talk_to_agent fails (any HTTP error or timeout)

talk_to_agent sends through Cognigy Endpoint Test Mode (`/test/<token>`) so test
messages are not counted as billable. It **never** re-sends a failed message on the regular
(billable) endpoint by itself; a failure comes back as `error` with `testMode`,
`endpointUrl` and status-aware `_hints`.

**Step 1, always: find out whether the message was processed.** An HTTP error
does not prove it was not. A REST endpoint's Execution Finished transformer runs
after the flow and can return any status (a 404 included), and a gateway timeout
can hide a completed execution. Waiting or reusing the `sessionId` does not
prevent a duplicate. Check:

- `list_resources { resourceType: "log", projectId, sessionId: "<sessionId>" }`:
  entries for the turn mean the flow ran (logs are always on), or
- `get_resource { resourceType: "conversation", id: "<sessionId>" }` for the
  transcript (needs the endpoint to collect conversations), or
- continue the **same** `sessionId` with a neutral follow-up ("what did you
  just do?"), or verify the side effects of the agent's tools.

Re-send the message only if it was **not** processed.

**Step 2: read the status, but do not over-interpret it.** Cognigy does not
document how the 600-test-messages-per-hour cap is signalled, and the trial
platform answers an empty 400 for an unknown token on both the test and the
regular path, so a status alone never identifies a test-mode problem.

- **404** has three possible meanings: the `/test/` route does not exist
  (platform older than Cognigy 4.27), the URL token is unknown (the regular URL
  would 404 too), or a transformer returned 404 after the flow ran. Confirm
  route absence independently before considering billable mode: the Cognigy
  release is older than 4.27 (Admin Center or release notes), **and**
  `get_resource { resourceType: "endpoint", id, raw: true }` shows the token
  matches and no Execution Finished transformer is enabled.
- **400** — unknown URL token, invalid payload, or a transformer-set status.
  Verify the endpoint (`channel: rest`, `URLToken` present) and the payload.
- **401 / 403** — authorization, IP/WAF block or an endpoint restriction, which
  would hit the regular URL as well. Fix what `detail` names; do not read it as
  "quota exhausted".
- **429** — throttling, either general rate limiting or the documented 600-per-hour
  test budget. Pause; do not switch to `testMode: false` to get around it.
- **5xx / timeout / DNS** — the request may have reached the flow before
  failing. Not evidence that test mode is unsupported.

**Step 3: `testMode: false` is a billable production message.** Use it only
when the user explicitly wants one, or when all of the following hold: the
original message is confirmed unprocessed, the platform is confirmed to lack
test mode, and the user has accepted the billing.

## create_ai_agent failed

- The tool auto-rolls back created resources on failure. Safe to retry.
- "Could not find entry node": transient issue, retry immediately
- Endpoint step error: check project exists and is accessible

## "Resource not found" errors

- All IDs are 24-char hex strings (e.g., 507f1f77bcf86cd799439011)
- UUIDs (36-char with dashes) are referenceIds — most tools need \_id, not referenceId
- Use list_resources to find valid IDs

## 401 / 403 errors, or "who changed this?"

- get_resource { resourceType: "user", id: "me" } returns the account the API key
  belongs to, plus its `roles`. Check `roles` before blaming the API for a 403.
- `createdBy` / `lastChangedBy` on any resource are opaque user ids. Never assume
  one is the current user — compare it to the `id` from `user`/`me`. List
  responses omit them; read them with get_resource { ..., raw: true }.
- Audit events answer "what did the plugin change?" / "who changed what?":
  list_resources { resourceType: "audit_event", actor: ["agent-plugin"], sort: "timestamp:desc" }
  lists this plugin's changes (events stored before Cognigy 2026.22.0 say `mcp-plugin`);
  `actor: ["human"]` the ones with no attribution, `["api-key"]` other API-key calls recorded on 2026.21.0+. It is
  organisation-scoped (no projectId) and needs Cognigy 2026.17.0+ plus an API key with
  Admin Center access. `performedBy` is set only for non-human actors. What counts is the
  version the event was recorded on, not the tenant's version today: API-key writes
  recorded before 2026.21.0 carry no `performedBy` either, also on a tenant upgraded
  since, so an event without it proves a person only if it was recorded on 2026.21.0+.
  When the platform does not apply the `actor` / `eventType` filters, they are applied
  to the fetched page only (the result says so, and `total` then counts that page).
  get_resource { resourceType: "audit_event", id } returns one event with its attribution.

## Finding the most recently touched resource

- Sort server-side instead of paging through everything and comparing by hand:
  list_resources { resourceType: "project", sort: "lastChanged:desc", limit: 5 }
- `sort` takes `field:direction` and works on any field the resource returns.

## Every tool call fails with the same error, but the tool list works

Suspect the network path, not the platform — listing tools makes no HTTP request,
so a working list plus a uniformly failing call means requests are not reaching
Cognigy.

- On a corporate network, set `HTTPS_PROXY` (and `NO_PROXY` for hosts to reach
  directly) in the MCP server `env` block. GUI clients start the engine with a
  minimal environment and usually do not inherit shell proxy variables.
- If the proxy inspects TLS, also set `NODE_EXTRA_CA_CERTS` to the corporate root
  CA file, then restart the client — Node reads it only at startup. Do not set
  `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- An error quoting an HTML body, or naming a proxy, points at the proxy rather
  than Cognigy; the quoted text is the proxy's own message.
- "Cannot use the configured proxy ..." means the proxy setting itself is
  malformed or unsupported (SOCKS proxies are not supported). Requests fail
  instead of connecting directly, so the API key never leaves the sanctioned
  path; exclude the host with `NO_PROXY` if a direct connection is intended.
- `DEPTH_ZERO_SELF_SIGNED_CERT` (or `SELF_SIGNED_CERT_IN_CHAIN`) with no proxy in
  play means the Cognigy host itself presents a certificate Node does not trust
  — typical for a local cluster such as `https://api.test`. Node ignores the
  operating-system trust store, so add the certificate (or its issuing local CA)
  via `NODE_EXTRA_CA_CERTS`, then restart the client. Do not set
  `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- "Timed out ... connecting through the proxy" means the proxy accepted the
  connection but never completed the tunnel. Check the proxy address, or raise
  `COGNIGY_PROXY_CONNECT_TIMEOUT_MS` (default 30000) if it is merely slow.
- `LOG_LEVEL=debug` logs the proxy actually in use at startup.

## setup_llm fails

- See the llm-providers skill for valid provider and model strings
- Verify the credentials (apiKey, or AWS access keys / role ARN for awsBedrock) have access to the specified model

## delete_resource fails

- Verify the resource ID is a 24-char hex string (not a referenceId UUID)
- Use list_resources to confirm the resource exists before deleting
- Flows, projects and agents are never hard-deleted — delete_resource renames them with a DELETE_ prefix (markedForDeletion: true) so they can be deleted manually in the Cognigy UI. Agent/flow deletion deactivates referencing endpoints (reversible); a renamed project's contents stay live.
- Marking is idempotent: an already-renamed resource returns alreadyMarked: true. Agent deletion defaults to cascade: true (deactivate endpoints, rename the companion flow, then the agent); cascade: false renames only the agent. Because the renamed agent still exists, re-running create_ai_agent with the original name creates a NEW agent.
- endpoint, llm_model, knowledge_store, function and tool are permanently deleted — no undo. For `tool`, pass aiAgentId (or flowId for an LLM Prompt flow); the handler resolves and deletes the underlying flow node.
