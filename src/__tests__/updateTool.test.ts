import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { CognigyApiClient } from "../api/client.js";
import { ToolHandlers } from "../tools/handlers.js";

// The backup gate holds the first change to an existing agent until the user
// answers; suites that are not testing the gate answer it up front. The answer
// is recorded per project — a call whose project cannot be determined falls
// back to "answered anywhere this session".
const PROJECT_FOR_GATE = "60d5ec49f1a2c8b1a4e0f000";

const ID = {
  project: "507f1f77bcf86cd799439011",
  agent: "60d5ec49f1a2c8b1a4e0f001",
  flow: "60d5ec49f1a2c8b1a4e0f002",
  endpoint: "60d5ec49f1a2c8b1a4e0f003",
  entry: "60d5ec49f1a2c8b1a4e0f004",
  node: "60d5ec49f1a2c8b1a4e0f005",
  llm: "60d5ec49f1a2c8b1a4e0f006",
  ks: "60d5ec49f1a2c8b1a4e0f007",
  tool: "60d5ec49f1a2c8b1a4e0f008",
  func: "60d5ec49f1a2c8b1a4e0f009",
  ext: "60d5ec49f1a2c8b1a4e0f00a",
};

describe("update_tool", () => {
  let api: jest.Mocked<CognigyApiClient>;
  let h: ToolHandlers;

  beforeEach(() => {
    api = {
      get: jest.fn(),
      post: jest.fn(),
      patch: jest.fn(),
      delete: jest.fn(),
      put: jest.fn(),
    } as any;
    h = new ToolHandlers(
      api,
      "https://endpoint-trial.cognigy.ai",
      "https://webchat-trial.cognigy.ai",
    );
    (h as any).snapshots().gate.declined.add(PROJECT_FOR_GATE);
  });

  function mockAgentWithFlow() {
    api.get.mockResolvedValueOnce({ flowId: ID.flow });
  }

  function mockAgentWithoutFlow() {
    api.get
      .mockResolvedValueOnce({ _id: ID.agent, name: "Orphan Agent" })
      .mockRejectedValueOnce(new Error("Not found"))
      .mockResolvedValueOnce({ items: [] });
  }

  it("updates tool node name only", async () => {
    mockAgentWithFlow();
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      name: "Renamed Tool",
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("name");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      { label: "Renamed Tool" },
    );
  });

  it("updates config for generic tool type (toolId, description)", async () => {
    mockAgentWithFlow();
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      toolType: "tool",
      config: { toolId: "new_tool_id", description: "Updated description" },
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("config");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      { config: { toolId: "new_tool_id", description: "Updated description" } },
    );
  });

  it("updates config for knowledge type (knowledgeStoreId, topK)", async () => {
    mockAgentWithFlow();
    // knowledgeStoreId/topK exist only on an AI-Agent-family node, so the
    // handler reads the node to confirm which family it belongs to.
    api.get.mockResolvedValueOnce({ _id: ID.tool, type: "knowledgeTool" });
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      toolType: "knowledge",
      config: { knowledgeStoreId: ID.ks, topK: 10 },
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("config");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      { config: { knowledgeStoreId: ID.ks, topK: 10 } },
    );
  });

  it("updates config for send_email type (recipient)", async () => {
    mockAgentWithFlow();
    api.get.mockResolvedValueOnce({ _id: ID.tool, type: "sendEmailTool" });
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      toolType: "send_email",
      config: { recipient: "team@example.com" },
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("config");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      { config: { recipient: "team@example.com" } },
    );
  });

  it("updates config for mcp type (mcpName, mcpServerUrl, timeout)", async () => {
    mockAgentWithFlow();
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      toolType: "mcp",
      config: {
        mcpName: "remote-mcp",
        mcpServerUrl: "https://mcp.example.com",
        timeout: 60,
      },
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("config");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      {
        config: {
          name: "remote-mcp",
          mcpServerUrl: "https://mcp.example.com",
          timeout: 60,
        },
      },
    );
  });

  it("updates config for a2a type (toolId, agentBaseUrl, taskTimeout)", async () => {
    mockAgentWithFlow();
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      toolType: "a2a",
      config: {
        toolId: "flights_agent",
        agentBaseUrl: "https://endpoint-trial.cognigy.ai/a2a/v1/tok-abc123",
        taskTimeout: 0,
      },
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("config");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      {
        config: {
          toolId: "flights_agent",
          agentBaseUrl: "https://endpoint-trial.cognigy.ai/a2a/v1/tok-abc123",
          taskTimeout: 0,
        },
      },
    );
  });

  it("applies A2A-only fields when toolType is omitted, by reading the node type", async () => {
    mockAgentWithFlow();
    api.get.mockResolvedValueOnce({ type: "aiAgentJobA2AAgent" }); // tool node
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: { taskTimeout: 120, executionMode: "blocking" },
    });

    expect(result.updated).toBe(true);
    expect(api.get).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
    );
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      { config: { taskTimeout: 120, executionMode: "blocking" } },
    );
  });

  it("treats A2A-only fields as an a2a update when the node type cannot be read", async () => {
    mockAgentWithFlow();
    api.get.mockRejectedValueOnce(new Error("Not found")); // tool node read
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: { cacheCard: false },
    });

    expect(result.updated).toBe(true);
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      { config: { cacheCard: false } },
    );
  });

  it("keeps an A2A tool's config.name in sync on a name-only rename", async () => {
    mockAgentWithFlow();
    api.get.mockResolvedValueOnce({ type: "aiAgentJobA2AAgent" }); // tool node
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      name: "Hotels Agent",
    });

    expect(result.updated).toBe(true);
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      { label: "Hotels Agent", config: { name: "Hotels Agent" } },
    );
  });

  it("returns error when no flow found for agent", async () => {
    mockAgentWithoutFlow();

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      name: "Rename",
    });

    expect(result.error).toContain("Could not find a flow");
  });

  it("returns error when nothing to update", async () => {
    mockAgentWithFlow();

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
    });

    expect(result.error).toContain("Nothing to update");
  });

  it("updates HTTP child node when http config fields present", async () => {
    mockAgentWithFlow();
    api.patch.mockResolvedValue({});
    api.get.mockResolvedValueOnce({
      items: [
        { _id: ID.tool, type: "aiAgentJobTool", label: "fetch_data" },
        {
          _id: "http-node-001",
          type: "httpRequest",
          label: "fetch_data - HTTP Request",
        },
      ],
    });

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: {
        url: "https://api.example.com",
        method: "POST",
        headers: { "X-Key": "val" },
        body: "{}",
      },
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("http");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/http-node-001`,
      {
        config: expect.objectContaining({
          url: "https://api.example.com",
          type: "POST",
        }),
      },
    );
  });

  it("skips HTTP update with warning when no httpRequest child node found", async () => {
    mockAgentWithFlow();
    api.patch.mockResolvedValue({});
    api.get.mockResolvedValueOnce({ items: [] });

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: { url: "https://api.example.com" },
    });

    expect(result._hints).toBeDefined();
    expect(result._hints.warning).toContain("HTTP node not found");
  });

  it("updates pre-process Code node", async () => {
    mockAgentWithFlow();
    api.patch.mockResolvedValue({});
    api.get.mockResolvedValueOnce({
      items: [
        { _id: ID.tool, type: "aiAgentJobTool", label: "fetch_data" },
        {
          _id: "code-pre-001",
          type: "code",
          label: "fetch_data - Pre-Process",
        },
      ],
    });

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: { preProcessCode: "input.newField = true;" },
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("preProcessCode");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/code-pre-001`,
      { config: { code: "input.newField = true;" } },
    );
  });

  it("updates post-process Code node", async () => {
    mockAgentWithFlow();
    api.patch.mockResolvedValue({});
    api.get.mockResolvedValueOnce({
      items: [
        { _id: ID.tool, type: "aiAgentJobTool", label: "fetch_data" },
        {
          _id: "code-pre-001",
          type: "code",
          label: "fetch_data - Pre-Process",
        },
        {
          _id: "code-post-001",
          type: "code",
          label: "fetch_data - Post-Process",
        },
      ],
    });

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: { postProcessCode: 'output.result = "done";' },
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("postProcessCode");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/code-post-001`,
      { config: { code: 'output.result = "done";' } },
    );
  });

  it("maps knowledge fields with toolType omitted when the node is a knowledgeTool", async () => {
    mockAgentWithFlow();
    api.get.mockResolvedValueOnce({ _id: ID.tool, type: "knowledgeTool" });
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: { knowledgeStoreId: ID.ks, topK: 3 },
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("config");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      { config: { knowledgeStoreId: ID.ks, topK: 3 } },
    );
  });

  it("refuses knowledge fields on a plain tool node instead of reporting an empty update", async () => {
    mockAgentWithFlow();
    api.get.mockResolvedValueOnce({ _id: ID.tool, type: "aiAgentJobTool" });

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: { recipient: "team@example.com" },
    });

    expect(result.updated).toBe(false);
    expect(result.updatedFields).toEqual([]);
    expect(result.error).toContain("aiAgentJobTool");
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("patches what applies and warns about the fields that do not", async () => {
    mockAgentWithFlow();
    api.get.mockResolvedValueOnce({ _id: ID.tool, type: "llmPromptTool" });
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: { description: "Updated", recipient: "team@example.com" },
    });

    expect(result.updated).toBe(true);
    expect(result.updatedFields).toContain("config");
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      { config: { description: "Updated" } },
    );
    expect(result._hints.warning).toContain("recipient");
  });

  it("still patches as before when the tool node cannot be read", async () => {
    mockAgentWithFlow();
    api.get.mockRejectedValueOnce(new Error("boom"));
    api.patch.mockResolvedValue({});

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      toolType: "knowledge",
      config: { knowledgeStoreId: ID.ks, topK: 10 },
    });

    // A failed (and un-retried) node read must not turn a valid update into a
    // raw throw — it falls back to the caller's toolType.
    expect(result.updated).toBe(true);
    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/flows/${ID.flow}/chart/nodes/${ID.tool}`,
      { config: { knowledgeStoreId: ID.ks, topK: 10 } },
    );
  });

  it("does not read the tool node for updates that map the same either way", async () => {
    mockAgentWithFlow();
    api.patch.mockResolvedValue({});

    await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: { description: "Updated" },
    });

    // Only the agent -> flow lookup; no extra per-node round-trip.
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it("skips code node provisioning with warning when anchor nodes are missing", async () => {
    mockAgentWithFlow();
    api.patch.mockResolvedValue({});
    api.get.mockResolvedValueOnce({ items: [] });

    const result = await h.handleToolCall("update_tool", {
      aiAgentId: ID.agent,
      toolNodeId: ID.tool,
      config: { preProcessCode: "x = 1;", postProcessCode: "y = 2;" },
    });

    expect(result._hints).toBeDefined();
    expect(result._hints.warning).toContain("Tool node not found");
    expect(result._hints.warning).toContain("HTTP Request node not found");
    expect(api.post).not.toHaveBeenCalled();
  });
});
