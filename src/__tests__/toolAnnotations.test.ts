// Guards the MCP tool annotations. Some clients use them to decide whether to
// ask the user before running a tool (Codex CLI skips its confirmation when
// destructiveHint is not true and the tool is read-only or closed-world; VS
// Code with Copilot and Goose skip it when readOnlyHint is true), so a wrong
// hint lets a state-changing call run unasked. The hints are per tool, not per
// call: a tool is labelled by its most far-reaching operation.
import { describe, it, expect } from "@jest/globals";
import { tools } from "../tools/definitions.js";

/**
 * The only tools that never change state. A new read-only tool is added here
 * on purpose, after checking that none of its operations writes.
 */
const READ_ONLY_TOOLS = [
  "check_capabilities",
  "get_resource",
  "list_resources",
];

describe("tool annotations", () => {
  it("marks only the known read-only tools as read-only", () => {
    const readOnly = tools
      .filter((tool) => tool.annotations.readOnlyHint === true)
      .map((tool) => tool.name)
      .sort();
    expect(readOnly).toEqual(READ_ONLY_TOOLS);
  });

  it("marks every tool that changes state as destructive", () => {
    // MCP reserves destructiveHint: false for purely additive tools. Every
    // mutating tool here can update, overwrite or delete existing data in at
    // least one operation (manage_settings PATCHes project settings,
    // manage_voice_gateway an existing endpoint, audit_voice_agent an existing
    // agent with apply: true), or is labelled conservatively.
    const notDestructive = tools
      .filter((tool) => tool.annotations.readOnlyHint !== true)
      .filter((tool) => tool.annotations.destructiveHint !== true)
      .map((tool) => tool.name);
    expect(notDestructive).toEqual([]);
  });

  it("marks every tool as open-world", () => {
    // Every tool calls a Cognigy tenant over the network.
    const closedWorld = tools
      .filter((tool) => tool.annotations.openWorldHint !== true)
      .map((tool) => tool.name);
    expect(closedWorld).toEqual([]);
  });
});
