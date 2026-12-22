/**
 * Goals, behind manage_goals. Goal definitions go through service-api
 * `/v2.0/goals`; goal results through service-insights-api's reports, which
 * are PostgreSQL Insights only and live on the Insights host
 * (`insights-api-<env>`, see `insightsBaseUrl` in config.ts).
 *
 * AI Assist has the same results logic in service-insights-api's
 * `packages/goals-skill`, whose contract.spec.ts checks it against the
 * service. When the report list, the goal filter or the report routes change
 * there, change them here too.
 */
import type { CognigyApiClient } from "../api/client.js";
import type { ManageGoalsInput } from "../schemas/tools.js";
import { filterList, filterResponse, withHints } from "./filters.js";

/** How long results waits for Insights to build a report; replaced in tests. */
export const goalReportPolling = {
  attempts: 10,
  intervalMs: 1500,
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
};

/** Goals per page of `/v2.0/goals`; the list operation reads one page. */
const GOAL_PAGE_SIZE = 100;

interface TrackedGoal {
  id: string;
  name: string;
}

interface GoalStepInput {
  id?: string;
  [key: string]: unknown;
}

function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

/** The API names a step's id `_id`; the plugin shows and takes `id`. */
function stepsForApi(steps: GoalStepInput[] | undefined) {
  return steps?.map(({ id, ...step }) => compact({ _id: id, ...step }));
}

function quoteName(name: unknown): string {
  return typeof name === "string" && name ? `"${name}"` : "this goal";
}

/** Step ids in the update that are not steps of the stored goal. */
function foreignStepIds(
  steps: GoalStepInput[] | undefined,
  stored: unknown,
): string[] {
  if (!steps) return [];
  const own = new Set(
    asArray(stored).map((s: any) => String(s?._id ?? s?.id ?? "")),
  );
  return steps
    .map((s) => s.id)
    .filter((id): id is string => typeof id === "string" && !own.has(id));
}

function goalResponse(operation: string, goal: unknown) {
  return isRecord(goal)
    ? filterResponse("goal", goal)
    : unexpectedResponse(operation);
}

async function deletePreflight(api: CognigyApiClient, goalId: string) {
  const goal = await api.get(`/v2.0/goals/${goalId}`);
  return withHints(
    { operation: "delete", goalId, name: goal?.name, deleted: false },
    {
      action: `Deleting ${quoteName(goal?.name)} cannot be undone. Ask the user and retry with confirm: true.`,
    },
  );
}

function asArray(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unexpectedResponse(operation: string) {
  return withHints(
    { error: "unexpected_response", operation },
    {
      action:
        "The Cognigy API answered in an unexpected shape. Tell the user; do not retry.",
    },
  );
}

/** Goals Insights has results for, with the id its goal filter takes. */
function trackedGoals(body: any): TrackedGoal[] {
  const fromItems = asArray(body?.items).map((g: any) => ({
    id: g?._id,
    name: g?.label,
  }));
  const fromEmbedded = asArray(body?._embedded?.goals).map((g: any) => ({
    id: g?.goalId,
    name: g?.name,
  }));
  return [...fromItems, ...fromEmbedded].filter(
    (g): g is TrackedGoal =>
      typeof g.id === "string" && typeof g.name === "string",
  );
}

/** One goal by name, or a result to return instead of guessing. */
async function resolveTrackedGoal(
  api: CognigyApiClient,
  insightsBaseUrl: string,
  projectId: string,
  name: string,
): Promise<{ goal?: TrackedGoal; result?: object }> {
  const body = await api.get(`${insightsBaseUrl}/v1.0/insights/goals-v2`, {
    params: { projectId, filter: name.trim(), limit: GOAL_PAGE_SIZE },
  });
  const goals = trackedGoals(body);
  const wanted = name.trim().toLowerCase();
  // Insights keeps one entry per saved version of a goal and filters a report
  // by every entry with the same name, so any of them stands for the goal.
  const distinct = (list: TrackedGoal[]) => [
    ...new Map(list.map((g) => [g.name, g])).values(),
  ];
  const candidates = distinct(
    goals.filter((g) => g.name.toLowerCase() === wanted),
  );
  if (candidates.length === 1) return { goal: candidates[0] };
  if (candidates.length === 0) {
    const similar = distinct(
      goals.filter((g) => g.name.toLowerCase().includes(wanted)),
    ).map((g) => g.name);
    return {
      result: withHints(
        { error: "goal_has_no_results", name, candidates: similar },
        {
          action: similar.length
            ? "No goal with exactly this name has results. Ask the user whether they mean one of the candidates; never pick one yourself."
            : "No goal with this name has results in Insights yet. Check the name with list; a goal gets results once a Track Goal node for it ran in a conversation.",
        },
      ),
    };
  }
  return {
    result: withHints(
      {
        error: "goal_name_ambiguous",
        name,
        candidates: candidates.map((g) => g.name),
      },
      { action: "Ask the user which goal they mean; do not pick one." },
    ),
  };
}

async function loadReport(
  api: CognigyApiClient,
  insightsBaseUrl: string,
  projectId: string,
  queryHash: string,
) {
  const url = `${insightsBaseUrl}/v2.0/insights/reports/${encodeURIComponent(queryHash)}`;
  for (let attempt = 1; attempt <= goalReportPolling.attempts; attempt++) {
    const entry = await api.get(url, { params: { projectId } });
    const status = String(entry?.status ?? "").toLowerCase();
    if (status === "done") {
      return { operation: "results", queryHash, result: entry.data };
    }
    if (status === "error") {
      return withHints(
        { error: "goal_report_failed", queryHash },
        {
          action:
            "Insights could not build this report. Tell the user; retry once with a shorter range at most.",
        },
      );
    }
    if (attempt < goalReportPolling.attempts) {
      await goalReportPolling.sleep(goalReportPolling.intervalMs);
    }
  }
  return withHints(
    { operation: "results", queryHash, status: "pending" },
    {
      action: `Insights is still building the report. Tell the user, then call results again with queryHash "${queryHash}" to load it.`,
    },
  );
}

async function results(
  api: CognigyApiClient,
  insightsBaseUrl: string,
  data: Extract<ManageGoalsInput, { operation: "results" }>,
) {
  if (!insightsBaseUrl) return insightsUnavailable();
  const { projectId } = data;
  if (data.queryHash) {
    try {
      return await loadReport(api, insightsBaseUrl, projectId, data.queryHash);
    } catch (error: any) {
      if ((error?.status ?? error?.response?.status) !== 404) throw error;
      // Insights forgets a report some minutes after it was built.
      return withHints(
        { error: "goal_report_expired", queryHash: data.queryHash },
        {
          action:
            "This report expired or is unknown. Run results again with report, from and to.",
        },
      );
    }
  }
  const filters: Array<{ field: string; operator: string; values: string[] }> =
    [
      { field: "timestamp", operator: "gte", values: [data.from!] },
      { field: "timestamp", operator: "lte", values: [data.to!] },
    ];
  let goal: TrackedGoal | undefined;
  let name = data.name;
  if (data.goalId) {
    const stored = await api.get(`/v2.0/goals/${data.goalId}`, {
      params: { projectId },
    });
    if (!isRecord(stored) || typeof stored.name !== "string") {
      return unexpectedResponse("results");
    }
    name = stored.name;
  }
  if (name) {
    const lookup = await resolveTrackedGoal(
      api,
      insightsBaseUrl,
      projectId,
      name,
    );
    if (lookup.result) return lookup.result;
    goal = lookup.goal;
    filters.push({ field: "goalV2Id", operator: "equals", values: [goal!.id] });
  }
  const started = await api.post(
    `${insightsBaseUrl}/v2.0/insights/reports/generate`,
    compact({
      query: data.report,
      projectId,
      filters,
    }),
  );
  if (!started?.queryHash) {
    return withHints(
      { error: "goal_report_not_started" },
      { action: "Insights returned no report id. Tell the user; do not loop." },
    );
  }
  const loaded = await loadReport(
    api,
    insightsBaseUrl,
    projectId,
    started.queryHash,
  );
  return goal ? { ...loaded, report: data.report, goal: goal.name } : loaded;
}

function insightsUnavailable(insightsBaseUrl?: string) {
  return withHints(
    compact({ error: "goal_results_unavailable", insightsBaseUrl }),
    {
      action: insightsBaseUrl
        ? "The Insights host did not answer. Tell the user. If their Insights API is on another host: for the default environment they set COGNIGY_INSIGHTS_BASE_URL; an environment from environments.json cannot set it yet."
        : "No Insights host is known for this environment. Tell the user: for the default environment they set COGNIGY_INSIGHTS_BASE_URL (e.g. https://insights-api-<env>.cognigy.ai); an environment from environments.json cannot set it yet.",
    },
  );
}

async function runOperation(
  api: CognigyApiClient,
  insightsBaseUrl: string,
  data: ManageGoalsInput,
): Promise<any> {
  switch (data.operation) {
    case "list": {
      const page = await api.get("/v2.0/goals", {
        params: compact({
          projectId: data.projectId,
          filter: data.name?.trim() || undefined,
          limit: GOAL_PAGE_SIZE,
        }),
      });
      if (!isRecord(page)) return unexpectedResponse("list");
      const wanted = data.name?.trim().toLowerCase();
      const all: any[] = asArray(page.items);
      const exact = all.filter((g) => String(g?.name).toLowerCase() === wanted);
      const items = exact.length ? exact : all;
      const goals = filterList(
        "goal_summary",
        wanted
          ? items.filter((g) => String(g?.name).toLowerCase().includes(wanted))
          : items,
      );
      const partial = Boolean(wanted && !exact.length && goals.length);
      const listed = {
        operation: "list",
        goals,
        count: goals.length,
        ...(partial && { exactMatch: false }),
      };
      const hints = compact({
        action: partial
          ? `No goal is named "${data.name?.trim()}"; these only contain it. Ask the user which one they mean before changing or deleting anything.`
          : undefined,
        warning: page?.nextCursor
          ? `Only the first ${GOAL_PAGE_SIZE} goals${wanted ? " matching this name" : " of this project"} were read.`
          : undefined,
      });
      return Object.keys(hints).length ? withHints(listed, hints) : listed;
    }
    case "get":
      return goalResponse(
        "get",
        await api.get(`/v2.0/goals/${data.goalId}`, {
          params: { projectId: data.projectId },
        }),
      );
    case "create":
      return goalResponse(
        "create",
        await api.post(
          "/v2.0/goals",
          compact({
            projectId: data.projectId,
            name: data.name,
            description: data.description,
            steps: stepsForApi(data.steps),
          }),
          { noRetry: true },
        ),
      );
    case "update": {
      // The API rejects an update without the goal's name, even when the name
      // stays the same, and keeps step ids only for the goal's own steps.
      let name = data.name;
      if (name === undefined || data.steps) {
        const current = await api.get(`/v2.0/goals/${data.goalId}`, {
          params: { projectId: data.projectId },
        });
        if (!isRecord(current)) return unexpectedResponse("update");
        name ??= current.name;
        const foreign = foreignStepIds(data.steps, current.steps);
        if (foreign.length) {
          return withHints(
            {
              error: "goal_step_unknown",
              goalId: data.goalId,
              stepIds: foreign,
            },
            {
              action:
                "These ids are not steps of this goal. Read the goal with get, keep its steps' ids, and send new steps without an id.",
            },
          );
        }
      }
      await api.patch(
        `/v2.0/goals/${data.goalId}`,
        compact({
          name,
          description: data.description,
          steps: stepsForApi(data.steps),
        }),
        { params: { projectId: data.projectId }, noRetry: true },
      );
      return goalResponse(
        "update",
        await api.get(`/v2.0/goals/${data.goalId}`, {
          params: { projectId: data.projectId },
        }),
      );
    }
    case "delete":
      if (!data.confirm) return deletePreflight(api, data.goalId);
      await api.delete(`/v2.0/goals/${data.goalId}`, {
        params: { projectId: data.projectId },
        noRetry: true,
      });
      return { operation: "delete", goalId: data.goalId, deleted: true };
    case "results":
      return results(api, insightsBaseUrl, data);
  }
}

export async function manageGoals(
  api: CognigyApiClient,
  insightsBaseUrl: string,
  data: ManageGoalsInput,
): Promise<any> {
  try {
    return await runOperation(api, insightsBaseUrl, data);
  } catch (error: any) {
    const status = error?.status ?? error?.response?.status;
    // A Cognigy error body sets `url`; a network error keeps axios' config.
    const url = error?.url ?? error?.config?.url;
    const insights =
      typeof url === "string" &&
      !!insightsBaseUrl &&
      url.startsWith(insightsBaseUrl);
    if (status === 403) {
      return withHints(
        {
          error: "goals_forbidden",
          operation: data.operation,
          message: error.message,
        },
        {
          action: insights
            ? "This API key's user may not read Insights for this project. Tell the user; do not retry."
            : "This API key's user lacks the Goals right this needs in the project. Tell the user; do not retry.",
        },
      );
    }
    if (status === 404 && insights) {
      return withHints(
        {
          error: "goal_results_unavailable",
          insightsBaseUrl,
          message: error.message,
        },
        {
          action:
            "This environment has no goal reports: they need PostgreSQL Insights and a recent Cognigy.AI version. Tell the user.",
        },
      );
    }
    if (status === 404 && "goalId" in data) {
      return withHints(
        { error: "goal_not_found", goalId: data.goalId },
        {
          action: "List the goals again to get a current id; never guess one.",
        },
      );
    }
    if (insights && !status) return insightsUnavailable(insightsBaseUrl);
    throw error;
  }
}
