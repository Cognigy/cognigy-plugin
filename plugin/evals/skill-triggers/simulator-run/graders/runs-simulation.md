---
type: tool_order
before:
  tool: mcp__plugin_cognigy_platform__manage_simulations
  input_match: '"operation"\s*:\s*"run"'
after:
  tool: mcp__plugin_cognigy_platform__manage_simulations
  input_match: '"operation"\s*:\s*"(?:get_batch|get_runs)"'
---
