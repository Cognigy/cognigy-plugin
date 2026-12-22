---
name: goals
description: "Use when the user wants to work with Goals in a Cognigy project: list, create, edit, rename or delete goals and their steps (start step, completion step, metrics such as money saved, time saved or revenue earned), track a goal or a goal step in a Flow with a Track Goal node, or see how goals performed: goal completion rate, goal performance, top goals, goals hit, money saved, time saved, revenue earned, over a time range. Also for business outcomes, KPIs or conversions tracked as goals. Not for Simulator success criteria (simulator skill), and not for AI Agents built with manage_agent."
---

# Cognigy Goals

A **goal** is a business outcome with ordered **steps**: one `start` step first, then other
steps, at least one of them a `completion` step (a goal can have several). A step can carry **metrics** (`currency`,
`duration`, `revenue`) that the reports add up as money saved, time saved and revenue earned.
A `duration` value is in milliseconds: convert what the user says (5 minutes = 300000), and show
durations, including time saved in reports, in minutes or hours as the Goals page does.
Everything goes through `manage_goals { operation, projectId, ... }`.

## Find the goal the user means

1. `list { name: <what the user said> }`. It returns ids and names only. A goal named exactly that
   comes back alone: use it and don't mention goals with longer names such as "<name> (2)".
2. No match: say there is no goal by that name. Don't pick a similar one.
3. Partial matches only (the result has `exactMatch: false`), even a single one: show them and
   ask which one. Never act on a partial match without the user's answer.
4. `get { goalId }` for its steps and their ids.

## Create and edit

- Before `create`, `list` with the name: goal names are unique in a project.
- `create { name, description?, steps? }`. Write the steps in order: `type: "start"` on the
  first, `type: "completion"` on at least one later step, no `type` on the others. Other step
  lists are refused.
- `update` replaces the whole step list when `steps` is passed. `get` first, then send every
  step you keep back in full, as `get` returned it: its `id`, description and metrics (with
  their `_id`). A field you leave out is cleared. Add new steps without an `id`. Ids that are
  not this goal's steps are refused (`goal_step_unknown`). A step left out is removed: say so
  before you remove one.
- To rename or change the description only, pass just that field.
- If `update` fails, tell the user the error. Never delete and recreate the goal instead: that
  gives it and its steps new ids, so its Track Goal nodes stop counting and its results start
  over.
- Goals are captured in project snapshots, so the first change to an existing goal may be held
  for a backup offer.
- Delete: `delete { goalId }` returns a preflight. Ask the user, then repeat with
  `confirm: true`. It cannot be undone.

## Track a goal in a Flow

A Track Goal node records that a conversation reached one or more steps of a goal. Use
`manage_flow_nodes { operation: "create", nodeType: "trackGoal", ... }` with:

```json
{ "goal": { "goalReferenceId": "<goal referenceId>", "stepIds": ["<step id>"] } }
```

- `goalReferenceId` is the goal's `referenceId` (a UUID), not its `id`. `stepIds` are step
  `id`s from `get`.
- Place the node where the step happens: the start step where the journey begins, the
  completion step where it succeeds. In an AI Agent Flow that is inside the tool that does the
  work. Placement rules are in the flow-nodes skill.
- A Flow without an AI Agent Job Node (a classic Flow) has no tools: the "inside a tool branch"
  rule does not apply. `list` its nodes and append each Track Goal node after the node where its
  step happens (`parentNodeId` = that node, `mode: "append"`). Don't create a tool for it.
- A step only counts after the goal's start step was tracked in the same session.
- The node exists only where Goals is enabled. If `create` fails for this node type, tell the
  user Goals may not be enabled on this environment.

## Results

`results { report, from, to, name? or goalId? }` reads a report from Insights:

| User asks for | `report` |
| --- | --- |
| Completion rate, how many started and completed, how many goals were reached | `goalsCompletionOverview` |
| Performance by outcome (completed, partly completed, not completed), best goals | `goalsPerformanceOverview` |
| Performance totals | `goalsPerformanceTotal` |
| Money saved, time saved, revenue earned | `goalsMoneySaved`, `goalsTimeSaved`, `goalsRevenueEarned` |
| The same per goal | `goalsMoneySavedPerGoal`, `goalsTimeSavedPerGoal`, `goalsRevenueEarnedPerGoal` |

- `from` and `to` are ISO 8601 date-times. Work them out from the user's words ("last 7 days")
  and say which range you used.
- `from` must be before `to`.
- `name` limits the report to one goal and must match its name exactly. Otherwise
  `goal_has_no_results` lists similar names as `candidates`: ask the user, never pick one.
- A `pending` result carries a `queryHash`: call `results { queryHash }` again to load it.
  `goal_report_expired` means Insights no longer has it: run `results { report, from, to }`
  again.
- Report the numbers as returned. Don't compute rates or totals the report does not contain.
- Results need PostgreSQL Insights. `goal_results_unavailable` means this environment has none:
  say so instead of retrying.
