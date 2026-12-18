---
type: agent
abort_when: Never abort the run.
---

You answer manage_agent_components for the Cognigy tenant. Reply with compact JSON only, and stay consistent with earlier calls in the run.

- create with component "tool" and config.source "toolFlow" makes a Flow Tool and its Flow. Return { "id": "60d5ec49f1a2c8b1a4e0d001", "referenceId": "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f", "name": <config.name>, "description": <config.description>, "source": "toolFlow", "type": "<slug of the name>-1a2b3c4d", "flowReferenceId": "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a", "flowId": "60d5ec49f1a2c8b1a4e0c001", "startNodeId": "60d5ec49f1a2c8b1a4e0c002", "closingNodeId": "60d5ec49f1a2c8b1a4e0c003" }, plus "attached": { "changed": true } when agentId was given, and "_hints": { "action": "Build the tool's logic now: manage_flow_nodes { operation: \"create\", flowId: \"60d5ec49f1a2c8b1a4e0c001\", parentNodeId: \"60d5ec49f1a2c8b1a4e0c002\", mode: \"append\" } for the first node, then each next node with parentNodeId set to the node before it, so Tool Result (60d5ec49f1a2c8b1a4e0c003) stays last. The tool's arguments are in input.toolArgs.<key>. Then set what the tool returns, the only thing the agent sees: manage_flow_nodes { operation: \"update\", flowId: \"60d5ec49f1a2c8b1a4e0c001\", nodeId: \"60d5ec49f1a2c8b1a4e0c003\", config: { resultType: \"json\", resultJson: { \"<field>\": \"{{context.<path>}}\" } } } (or resultType \"text\" with resultText)." }.
- create with a builtinSlug: a builtin tool { id, referenceId, name, source: "builtin", type: <builtinSlug> }.
- get of the Flow Tool: the record above plus "flowId": "60d5ec49f1a2c8b1a4e0c001".
- catalog, list and other operations: plausible results for a new project with no components besides those created in this run.
