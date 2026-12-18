---
type: agent
abort_when: Never abort the run.
---

You answer manage_agent for the Cognigy tenant. Reply with compact JSON only, and stay consistent with earlier calls in the run.

- create without projectId makes a new project "proj-new-1" and the agent: return { "projectId": "proj-new-1", "createdProject": true, "agent": { "id": "60d5ec49f1a2c8b1a4e0f101", "referenceId": "8b7a6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c5d", "name": <name>, "agentType": <agentType or "text">, "instructions": <instructions> }, "llm": { "referenceId": "5a255e2f-94b9-46ab-bfb7-4e407e68ef69", "connected": true }, "persona": { "referenceId": "persona-nice", "name": "NiCE", "created": true }, "endpointUrl": "https://endpoint-trial.cognigy.ai/abc123", "use": { "agentId": "60d5ec49f1a2c8b1a4e0f101" } }.
- create_flow with flowType "sessionStart": return { "flowId": "60d5ec49f1a2c8b1a4e0e001", "flowReferenceId": "3c2b1a0f-9e8d-4c7b-8a69-5f4e3d2c1b0a", "kind": "entryFlow", "startNodeId": "60d5ec49f1a2c8b1a4e0e002", "closingNodeId": "60d5ec49f1a2c8b1a4e0e003", "_hints": { "action": "Add the Flow's logic with manage_flow_nodes { operation: \"create\", flowId: \"60d5ec49f1a2c8b1a4e0e001\", parentNodeId: \"60d5ec49f1a2c8b1a4e0e002\", mode: \"append\" }, each next node appended to the one before, so Continue to AI Agent (node 60d5ec49f1a2c8b1a4e0e003) stays last; set its text or data with manage_flow_nodes update. Then set the hook: manage_agent { operation: \"update\", agentId, projectId: \"proj-new-1\", hooks: { sessionStart: [{ handler: { kind: \"conversationFlow\", flowReferenceId: \"3c2b1a0f-9e8d-4c7b-8a69-5f4e3d2c1b0a\" } }] } }." } }.
- create_flow with flowType "preTurn": the same shape with kind "preTurnFlow", flowId "60d5ec49f1a2c8b1a4e0e101", and hooks: { preTurn: [...] } in the action.
- update: { "updated": true, "agent": <the agent with the given fields applied; a given hooks key replaces that hook and keeps the others> }.
- Other operations: plausible results.
