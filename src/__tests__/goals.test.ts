import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { ToolHandlers } from "../tools/handlers.js";
import { manageGoalsSchema } from "../schemas/tools.js";
import { goalReportPolling } from "../tools/goals.js";
import { getNodeEntry, invalidConfigValues } from "../tools/nodeRegistry.js";

const ORIGIN = "https://api-trial.cognigy.ai";
const INSIGHTS = "https://insights-api-trial.cognigy.ai";
const P = "507f1f77bcf86cd799439011";
const GOAL_ID = "60d5ec49f1a2c8b1a4e0f001";
const STEP_ID = "60d5ec49f1a2c8b1a4e0f002";
const GOAL = {
  _id: GOAL_ID,
  referenceId: "11111111-1111-4111-8111-111111111111",
  name: "Order refund",
  description: "Refunds",
  version: "1",
  createdBy: "u1",
  lastChangedBy: "u1",
  steps: [{ _id: STEP_ID, name: "Refund requested", type: "start", order: 0 }],
};
const RANGE = {
  from: "2026-12-01T00:00:00.000Z",
  to: "2026-12-08T00:00:00.000Z",
};

const httpError = (status: number, url: string) =>
  Object.assign(new Error(`HTTP ${status}`), { status, url });

type Route = (body?: any, config?: any) => any;

/** An API mock routed by "METHOD url". */
function routedApi(routes: Record<string, Route>) {
  const call =
    (method: string) =>
    async (url: string, a?: any, b?: any): Promise<any> => {
      const route = routes[`${method} ${url}`];
      if (!route) throw new Error(`unexpected ${method} ${url}`);
      return method === "GET" || method === "DELETE"
        ? route(undefined, a)
        : route(a, b);
    };
  return {
    get: jest.fn(call("GET")),
    post: jest.fn(call("POST")),
    patch: jest.fn(call("PATCH")),
    delete: jest.fn(call("DELETE")),
  } as any;
}

const handlersFor = (api: any, insights = INSIGHTS) =>
  new ToolHandlers(api, "", "", "", ORIGIN, insights);

const run = (api: any, args: Record<string, unknown>, h = handlersFor(api)) =>
  h.handleToolCall("manage_goals", { projectId: P, ...args });

/** A handler whose user already declined the backup for P. */
async function declined(api: any) {
  const h = handlersFor(api);
  await h.handleToolCall("manage_snapshots", {
    operation: "decline",
    projectId: P,
  });
  return h;
}

describe("manage_goals schema", () => {
  const parse = (args: Record<string, unknown>) =>
    manageGoalsSchema.safeParse({ projectId: P, ...args });

  it("accepts each operation", () => {
    for (const args of [
      { operation: "list" },
      { operation: "get", goalId: GOAL_ID },
      {
        operation: "create",
        name: "Order refund",
        steps: [
          { name: "A", type: "start" },
          { name: "B", type: "completion" },
        ],
      },
      { operation: "update", goalId: GOAL_ID, name: "Refunds" },
      { operation: "delete", goalId: GOAL_ID, confirm: true },
      { operation: "results", report: "goalsCompletionOverview", ...RANGE },
      { operation: "results", queryHash: "ab12cd34" },
    ]) {
      expect(parse(args).success).toBe(true);
    }
  });

  it("rejects missing and malformed values", () => {
    expect(parse({ operation: "create" }).success).toBe(false);
    expect(parse({ operation: "get", goalId: GOAL.referenceId }).success).toBe(
      false,
    );
    expect(
      parse({
        operation: "create",
        name: "x",
        steps: [{ name: "A", type: "middle" }],
      }).success,
    ).toBe(false);
    expect(
      parse({ operation: "results", report: "goalsCompletionOverview" })
        .success,
    ).toBe(false);
    expect(
      parse({ operation: "results", report: "sessions", ...RANGE }).success,
    ).toBe(false);
    for (const report of ["topGoals", "numberOfGoalsHit"]) {
      expect(parse({ operation: "results", report, ...RANGE }).success).toBe(
        false,
      );
    }
    expect(
      parse({
        operation: "results",
        report: "goalsCompletionOverview",
        from: "last week",
        to: RANGE.to,
      }).success,
    ).toBe(false);
  });

  it("rejects an invalid call without any HTTP request", async () => {
    const api = routedApi({});
    await expect(
      run(api, { operation: "get", goalId: "nope" }),
    ).rejects.toThrow(/24-char hex/);
    expect(api.get).not.toHaveBeenCalled();
  });
});

describe("manage_goals", () => {
  beforeEach(() => {
    goalReportPolling.attempts = 3;
    goalReportPolling.sleep = async () => undefined;
  });

  it("flags goals that only contain the name, without internal fields", async () => {
    const api = routedApi({
      "GET /v2.0/goals": () => ({
        items: [GOAL, { ...GOAL, _id: "c".repeat(24), name: "Book a table" }],
        nextCursor: null,
      }),
    });
    const res = await run(api, { operation: "list", name: " refund " });

    expect(api.get.mock.calls[0][1]).toEqual({
      params: { projectId: P, filter: "refund", limit: 100 },
    });
    expect(res.goals).toEqual([
      {
        id: GOAL_ID,
        referenceId: GOAL.referenceId,
        name: "Order refund",
        description: "Refunds",
      },
    ]);
    expect(res.exactMatch).toBe(false);
    expect(res._hints.action).toMatch(/Ask the user which one they mean/);
  });

  it("lists only the goal with exactly that name when there is one", async () => {
    const api = routedApi({
      "GET /v2.0/goals": () => ({
        items: [
          GOAL,
          { ...GOAL, _id: "c".repeat(24), name: "Order refund (2)" },
        ],
      }),
    });
    const res = await run(api, { operation: "list", name: "order refund" });

    expect(res.goals.map((g: { name: string }) => g.name)).toEqual([
      "Order refund",
    ]);
    expect(res.exactMatch).toBeUndefined();
    expect(res._hints).toBeUndefined();
  });

  it("warns when the project has more goals than one page", async () => {
    const api = routedApi({
      "GET /v2.0/goals": () => ({ items: [GOAL], nextCursor: "n" }),
    });
    const res = await run(api, { operation: "list" });
    expect(api.get.mock.calls[0][1]).toEqual({
      params: { projectId: P, limit: 100 },
    });
    expect(res._hints.warning).toMatch(/first 100/);
  });

  it("gets a goal with step ids for a Track Goal node", async () => {
    const api = routedApi({ [`GET /v2.0/goals/${GOAL_ID}`]: () => GOAL });
    const res = await run(api, { operation: "get", goalId: GOAL_ID });

    expect(res.referenceId).toBe(GOAL.referenceId);
    expect(res.steps[0]).toMatchObject({ id: STEP_ID, type: "start" });
    expect(res.createdBy).toBeUndefined();
  });

  it("creates a goal, sending step ids as _id and without retrying", async () => {
    const api = routedApi({ "POST /v2.0/goals": () => GOAL });
    const steps = [
      { name: "Refund requested", type: "start" },
      { name: "Refunded", type: "completion" },
    ];
    const res = await run(api, {
      operation: "create",
      name: "Order refund",
      steps,
    });

    expect(api.post).toHaveBeenCalledWith(
      "/v2.0/goals",
      { projectId: P, name: "Order refund", steps },
      { noRetry: true },
    );
    expect(res.id).toBe(GOAL_ID);
  });

  it("holds the first update for the backup offer", async () => {
    const api = routedApi({});
    const res = await run(api, {
      operation: "update",
      goalId: GOAL_ID,
      name: "Refunds",
    });
    expect(res.error).toBe("backup_not_offered");
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("updates only the fields given and returns the goal as stored", async () => {
    const api = routedApi({
      [`PATCH /v2.0/goals/${GOAL_ID}`]: () => ({}),
      [`GET /v2.0/goals/${GOAL_ID}`]: () => ({ ...GOAL, name: "Refunds" }),
    });
    const res = await run(
      api,
      {
        operation: "update",
        goalId: GOAL_ID,
        name: "Refunds",
        steps: [
          { id: STEP_ID, name: "Refund requested", type: "start" },
          { name: "Refunded", type: "completion" },
        ],
      },
      await declined(api),
    );

    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/goals/${GOAL_ID}`,
      {
        name: "Refunds",
        steps: [
          { _id: STEP_ID, name: "Refund requested", type: "start" },
          { name: "Refunded", type: "completion" },
        ],
      },
      { params: { projectId: P }, noRetry: true },
    );
    expect(res.name).toBe("Refunds");
  });

  it("sends the stored name when the update leaves it out", async () => {
    const api = routedApi({
      [`PATCH /v2.0/goals/${GOAL_ID}`]: () => ({}),
      [`GET /v2.0/goals/${GOAL_ID}`]: () => GOAL,
    });
    await run(
      api,
      { operation: "update", goalId: GOAL_ID, description: "New" },
      await declined(api),
    );

    expect(api.patch).toHaveBeenCalledWith(
      `/v2.0/goals/${GOAL_ID}`,
      { name: "Order refund", description: "New" },
      { params: { projectId: P }, noRetry: true },
    );
  });

  it("round-trips a goal made in the Goals editor, keeping nameless metrics", async () => {
    const DONE_ID = "60d5ec49f1a2c8b1a4e0f003";
    const METRIC = {
      _id: "60d5ec49f1a2c8b1a4e0f004",
      type: "duration",
      value: 300000,
    };
    const uiGoal = {
      ...GOAL,
      steps: [
        { _id: STEP_ID, name: "Started", type: "start" },
        { _id: DONE_ID, name: "Paid", type: "completion", metrics: [METRIC] },
        {
          _id: "60d5ec49f1a2c8b1a4e0f005",
          name: "Refunded",
          type: "completion",
        },
      ],
    };
    const api = routedApi({
      [`PATCH /v2.0/goals/${GOAL_ID}`]: () => ({}),
      [`GET /v2.0/goals/${GOAL_ID}`]: () => uiGoal,
    });
    const h = await declined(api);
    const read = await run(api, { operation: "get", goalId: GOAL_ID }, h);
    const steps = read.steps.map(({ _id, ...step }: any) => ({
      id: _id,
      ...step,
    }));

    await run(
      api,
      { operation: "update", goalId: GOAL_ID, description: "New", steps },
      h,
    );

    expect(api.patch.mock.calls[0][1].steps).toEqual(uiGoal.steps);
  });

  it("runs parallel updates of one goal one after the other", async () => {
    let stored = { ...GOAL };
    const api = routedApi({
      [`PATCH /v2.0/goals/${GOAL_ID}`]: async (body: any) => {
        await new Promise((r) => setTimeout(r, 20));
        stored = { ...stored, ...body };
        return {};
      },
      [`GET /v2.0/goals/${GOAL_ID}`]: () => ({ ...stored }),
    });
    const h = await declined(api);

    await Promise.all([
      run(api, { operation: "update", goalId: GOAL_ID, name: "Refunds" }, h),
      run(api, { operation: "update", goalId: GOAL_ID, description: "New" }, h),
    ]);

    expect(api.patch.mock.calls[1][1]).toEqual({
      name: "Refunds",
      description: "New",
    });
    expect(stored.name).toBe("Refunds");
  });

  it("returns a delete preflight without confirm and deletes nothing", async () => {
    const api = routedApi({ [`GET /v2.0/goals/${GOAL_ID}`]: () => GOAL });
    const res = await run(api, { operation: "delete", goalId: GOAL_ID });

    expect(res).toMatchObject({ deleted: false, name: "Order refund" });
    expect(res._hints.action).toMatch(/confirm: true/);
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("deletes with confirm: true", async () => {
    const api = routedApi({
      [`DELETE /v2.0/goals/${GOAL_ID}`]: () => undefined,
    });
    const res = await run(
      api,
      { operation: "delete", goalId: GOAL_ID, confirm: true },
      await declined(api),
    );
    expect(res).toEqual({
      operation: "delete",
      goalId: GOAL_ID,
      deleted: true,
    });
  });

  it("answers no access instead of a raw 403", async () => {
    const api = routedApi({
      [`GET /v2.0/goals/${GOAL_ID}`]: () => {
        throw httpError(403, `/v2.0/goals/${GOAL_ID}`);
      },
    });
    const res = await run(api, { operation: "get", goalId: GOAL_ID });
    expect(res.error).toBe("goals_forbidden");
  });

  it("says when a goal does not exist", async () => {
    const api = routedApi({
      [`GET /v2.0/goals/${GOAL_ID}`]: () => {
        throw httpError(404, `/v2.0/goals/${GOAL_ID}`);
      },
    });
    const res = await run(api, { operation: "get", goalId: GOAL_ID });
    expect(res.error).toBe("goal_not_found");
  });
});

describe("manage_goals results", () => {
  const GENERATE = `POST ${INSIGHTS}/v2.0/insights/reports/generate`;
  const report = (hash: string) =>
    `GET ${INSIGHTS}/v2.0/insights/reports/${hash}`;

  beforeEach(() => {
    goalReportPolling.attempts = 3;
    goalReportPolling.sleep = async () => undefined;
  });

  it("generates the report for the range and polls until done", async () => {
    let polls = 0;
    const api = routedApi({
      [GENERATE]: () => ({ queryHash: "h1" }),
      [report("h1")]: () =>
        ++polls < 2
          ? { status: "pending" }
          : { status: "done", data: [{ completedRate: 40 }] },
    });
    const res = await run(api, {
      operation: "results",
      report: "goalsCompletionOverview",
      ...RANGE,
    });

    expect(api.post.mock.calls[0][1]).toEqual({
      query: "goalsCompletionOverview",
      projectId: P,
      filters: [
        { field: "timestamp", operator: "gte", values: [RANGE.from] },
        { field: "timestamp", operator: "lte", values: [RANGE.to] },
      ],
    });
    expect(api.get.mock.calls.at(-1)[1]).toEqual({ params: { projectId: P } });
    expect(res).toEqual({
      operation: "results",
      queryHash: "h1",
      result: [{ completedRate: 40 }],
    });
  });

  it("limits the report to one goal found by name", async () => {
    const api = routedApi({
      [`GET ${INSIGHTS}/v1.0/insights/goals-v2`]: () => ({
        items: [
          { _id: "g1", label: "Order refund" },
          { _id: "g2", label: "Book a table" },
        ],
      }),
      [GENERATE]: () => ({ queryHash: "h2" }),
      [report("h2")]: () => ({ status: "done", data: { total: 3 } }),
    });
    const res = await run(api, {
      operation: "results",
      report: "goalsPerformanceTotal",
      name: "order refund",
      ...RANGE,
    });

    expect(api.post.mock.calls[0][1].filters.at(-1)).toEqual({
      field: "goalV2Id",
      operator: "equals",
      values: ["g1"],
    });
    expect(res.goal).toBe("Order refund");
  });

  it("limits the report to one goal given by goalId", async () => {
    const api = routedApi({
      [`GET /v2.0/goals/${GOAL_ID}`]: () => GOAL,
      [`GET ${INSIGHTS}/v1.0/insights/goals-v2`]: () => ({
        items: [{ _id: "g1", label: "Order refund" }],
      }),
      [GENERATE]: () => ({ queryHash: "h3" }),
      [report("h3")]: () => ({ status: "done", data: { total: 3 } }),
    });
    const res = await run(api, {
      operation: "results",
      report: "goalsPerformanceTotal",
      goalId: GOAL_ID,
      ...RANGE,
    });

    expect(api.post.mock.calls[0][1].filters.at(-1)).toEqual({
      field: "goalV2Id",
      operator: "equals",
      values: ["g1"],
    });
    expect(res.goal).toBe("Order refund");
  });

  it("lists similar goals instead of guessing when no name matches exactly", async () => {
    const api = routedApi({
      [`GET ${INSIGHTS}/v1.0/insights/goals-v2`]: () => ({
        _embedded: {
          goals: [
            { goalId: "g1", name: "Refund A" },
            { goalId: "g2", name: "Refund B" },
          ],
        },
      }),
    });
    const res = await run(api, {
      operation: "results",
      report: "goalsCompletionOverview",
      name: "refund",
      ...RANGE,
    });

    expect(res.error).toBe("goal_has_no_results");
    expect(res.candidates).toEqual(["Refund A", "Refund B"]);
    expect(res._hints.action).toMatch(/never pick one/);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("treats saved versions of one goal as one goal", async () => {
    const api = routedApi({
      [`GET ${INSIGHTS}/v1.0/insights/goals-v2`]: () => ({
        items: [
          { _id: "v1", label: "Order refund" },
          { _id: "v2", label: "Order refund" },
          { _id: "v3", label: "Order refund (2)" },
        ],
      }),
      [GENERATE]: () => ({ queryHash: "h3" }),
      [report("h3")]: () => ({ status: "done", data: { total: 1 } }),
    });
    const res = await run(api, {
      operation: "results",
      report: "goalsCompletionOverview",
      name: "Order refund",
      ...RANGE,
    });

    expect(api.get.mock.calls[0][1]).toEqual({
      params: { projectId: P, filter: "Order refund", limit: 100 },
    });
    expect(api.post.mock.calls[0][1].filters.at(-1).values).toEqual(["v2"]);
    expect(res.goal).toBe("Order refund");
  });

  it("hands back the queryHash while the report is pending", async () => {
    const api = routedApi({
      [GENERATE]: () => ({ queryHash: "h3" }),
      [report("h3")]: () => ({ status: "pending" }),
    });
    const res = await run(api, {
      operation: "results",
      report: "goalsCompletionOverview",
      ...RANGE,
    });

    expect(res).toMatchObject({ queryHash: "h3", status: "pending" });
    expect(res._hints.action).toMatch(/h3/);
  });

  it("loads a pending report by queryHash without starting another", async () => {
    const api = routedApi({
      [report("abcd1234")]: () => ({ status: "done", data: [] }),
    });
    const res = await run(api, { operation: "results", queryHash: "abcd1234" });

    expect(res.result).toEqual([]);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("says goal reports are unavailable when Insights has no such route", async () => {
    const api = routedApi({
      [GENERATE]: () => {
        throw httpError(404, `${INSIGHTS}/v2.0/insights/reports/generate`);
      },
    });
    const res = await run(api, {
      operation: "results",
      report: "goalsCompletionOverview",
      ...RANGE,
    });
    expect(res.error).toBe("goal_results_unavailable");
  });

  it("says goal results are unavailable when no Insights host is known", async () => {
    const api = routedApi({});
    const res = await run(
      api,
      { operation: "results", report: "goalsCompletionOverview", ...RANGE },
      handlersFor(api, ""),
    );
    expect(res.error).toBe("goal_results_unavailable");
    expect(res._hints.action).toMatch(
      /default environment.*environments\.json/,
    );
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe("Track Goal node", () => {
  it("is in the flow node registry with its goal config", () => {
    expect(getNodeEntry("trackGoal")).toMatchObject({
      type: "trackGoal",
      requiredConfigKeys: ["goal"],
    });
  });

  it("refuses a goal that tracks nothing, on create and update", () => {
    const entry = getNodeEntry("trackGoal")!;
    const ref = "11111111-1111-4111-8111-111111111111";
    for (const goal of [
      { goalReferenceId: "", stepIds: [] },
      { goalReferenceId: ref, stepIds: [] },
      { goalReferenceId: "", stepIds: [STEP_ID] },
      { goalReferenceId: ref, stepIds: [""] },
      { stepIds: [STEP_ID] },
      null,
    ]) {
      expect(invalidConfigValues(entry, { goal })).toMatch(/goalReferenceId/);
    }
    expect(
      invalidConfigValues(entry, {
        goal: { goalReferenceId: ref, stepIds: [STEP_ID] },
      }),
    ).toBeUndefined();
    expect(invalidConfigValues(entry, { label: "x" })).toBeUndefined();
  });
});

describe("manage_goals input and backend checks", () => {
  const parse = (args: Record<string, unknown>) =>
    manageGoalsSchema.safeParse({ projectId: P, ...args });
  const START = { name: "Requested", type: "start" };
  const DONE = { name: "Refunded", type: "completion" };
  const GENERATE = `POST ${INSIGHTS}/v2.0/insights/reports/generate`;
  const report = (hash: string) =>
    `GET ${INSIGHTS}/v2.0/insights/reports/${hash}`;

  beforeEach(() => {
    goalReportPolling.sleep = async () => {};
  });

  it("refuses step lists a goal could never complete", () => {
    for (const steps of [
      [],
      [START],
      [{ name: "Middle" }, DONE],
      [START, { name: "Middle" }],
      [START, START, DONE],
      [DONE, START],
      [START, { name: "Middle", type: "start" }, DONE],
      [
        { ...START, id: STEP_ID },
        { ...DONE, id: STEP_ID },
      ],
    ]) {
      expect(parse({ operation: "create", name: "x", steps }).success).toBe(
        false,
      );
      expect(
        parse({ operation: "update", goalId: GOAL_ID, steps }).success,
      ).toBe(false);
    }
    expect(
      parse({
        operation: "update",
        goalId: GOAL_ID,
        steps: [START, { name: "Middle" }, DONE],
      }).success,
    ).toBe(true);
    for (const steps of [
      [START, DONE, { name: "Refunded", type: "completion" }],
      [START, DONE, { name: "Follow-up" }],
    ]) {
      expect(parse({ operation: "create", name: "x", steps }).success).toBe(
        true,
      );
    }
  });

  it("refuses a queryHash together with a new report, range or goal", () => {
    for (const extra of [
      { report: "goalsCompletionOverview", ...RANGE },
      { name: "Order refund" },
      { goalId: GOAL_ID },
    ]) {
      expect(
        parse({ operation: "results", queryHash: "abcdef12", ...extra })
          .success,
      ).toBe(false);
    }
    expect(
      parse({
        operation: "results",
        report: "goalsCompletionOverview",
        ...RANGE,
        name: "Order refund",
        goalId: GOAL_ID,
      }).success,
    ).toBe(false);
  });

  it("refuses an update with nothing to change, without spending the backup offer", async () => {
    expect(parse({ operation: "update", goalId: GOAL_ID }).success).toBe(false);
    const api = routedApi({});
    const h = handlersFor(api);
    await expect(
      h.handleToolCall("manage_goals", {
        projectId: P,
        operation: "update",
        goalId: GOAL_ID,
      }),
    ).rejects.toThrow(/at least one of name, description or steps/);
    const next = await h.handleToolCall("manage_goals", {
      projectId: P,
      operation: "update",
      goalId: GOAL_ID,
      name: "Refunds",
    });
    expect(next.error).toBe("backup_not_offered");
  });

  it("refuses step ids that belong to no step of the goal", async () => {
    const foreign = "60d5ec49f1a2c8b1a4e0f0ff";
    const api = routedApi({
      [`GET /v2.0/goals/${GOAL_ID}`]: () => GOAL,
    });
    const res = await run(
      api,
      {
        operation: "update",
        goalId: GOAL_ID,
        steps: [{ ...START, id: foreign }, DONE],
      },
      await declined(api),
    );

    expect(res).toMatchObject({
      error: "goal_step_unknown",
      stepIds: [foreign],
    });
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("reads the goal once for both its name and its step ids", async () => {
    const api = routedApi({
      [`GET /v2.0/goals/${GOAL_ID}`]: () => GOAL,
      [`PATCH /v2.0/goals/${GOAL_ID}`]: () => ({}),
    });
    await run(
      api,
      {
        operation: "update",
        goalId: GOAL_ID,
        steps: [{ ...START, id: STEP_ID }, DONE],
      },
      await declined(api),
    );

    expect(api.patch.mock.calls[0][1].name).toBe("Order refund");
    expect(
      api.get.mock.calls.filter(
        (c: any[]) => c[0] === `/v2.0/goals/${GOAL_ID}`,
      ),
    ).toHaveLength(2);
  });

  it("says a report expired when its queryHash is no longer known", async () => {
    const api = routedApi({
      [report("abcd1234")]: () => {
        throw httpError(404, `${INSIGHTS}/v2.0/insights/reports/abcd1234`);
      },
    });
    const res = await run(api, { operation: "results", queryHash: "abcd1234" });

    expect(res.error).toBe("goal_report_expired");
    expect(res._hints.action).toMatch(/report, from and to/);
  });

  it("names the Insights host when a goal report route is missing", async () => {
    const api = routedApi({
      [GENERATE]: () => {
        throw httpError(404, `${INSIGHTS}/v2.0/insights/reports/generate`);
      },
    });
    const res = await run(api, {
      operation: "results",
      report: "goalsCompletionOverview",
      ...RANGE,
    });

    expect(res).toMatchObject({
      error: "goal_results_unavailable",
      insightsBaseUrl: INSIGHTS,
    });
  });

  it("refuses a queryHash that is not hex, a blank name and from after to", () => {
    expect(parse({ operation: "results", queryHash: "../x" }).success).toBe(
      false,
    );
    expect(
      parse({
        operation: "results",
        report: "goalsCompletionOverview",
        ...RANGE,
        name: "   ",
      }).success,
    ).toBe(false);
    expect(
      parse({
        operation: "results",
        report: "goalsCompletionOverview",
        from: RANGE.to,
        to: RANGE.from,
      }).success,
    ).toBe(false);
  });

  it("reads a report status in any case", async () => {
    const api = routedApi({
      [GENERATE]: () => ({ queryHash: "abcd1234" }),
      [report("abcd1234")]: () => ({ status: "DONE", data: [7] }),
    });
    const res = await run(api, {
      operation: "results",
      report: "goalsCompletionOverview",
      ...RANGE,
    });

    expect(res.result).toEqual([7]);
  });

  it("answers odd backend shapes with a clear error", async () => {
    const list = await run(routedApi({ "GET /v2.0/goals": () => null }), {
      operation: "list",
    });
    const items = await run(
      routedApi({ "GET /v2.0/goals": () => ({ items: "x" }) }),
      { operation: "list" },
    );
    const get = await run(
      routedApi({ [`GET /v2.0/goals/${GOAL_ID}`]: () => null }),
      { operation: "get", goalId: GOAL_ID },
    );
    const lookup = await run(
      routedApi({
        [`GET ${INSIGHTS}/v1.0/insights/goals-v2`]: () => ({ items: "x" }),
      }),
      {
        operation: "results",
        report: "goalsCompletionOverview",
        name: "Refund",
        ...RANGE,
      },
    );

    expect(list.error).toBe("unexpected_response");
    expect(items).toMatchObject({ operation: "list", count: 0 });
    expect(get.error).toBe("unexpected_response");
    expect(lookup.error).toBe("goal_has_no_results");
  });

  it("does not hold a goal created in this session for a backup offer", async () => {
    const api = routedApi({
      "POST /v2.0/goals": () => GOAL,
      [`GET /v2.0/goals/${GOAL_ID}`]: () => GOAL,
      [`PATCH /v2.0/goals/${GOAL_ID}`]: () => ({}),
    });
    const h = handlersFor(api);
    await h.handleToolCall("manage_goals", {
      projectId: P,
      operation: "create",
      name: "Order refund",
      steps: [START, DONE],
    });
    const res = await h.handleToolCall("manage_goals", {
      projectId: P,
      operation: "update",
      goalId: GOAL_ID,
      description: "New",
    });

    expect(res.error).toBeUndefined();
    expect(api.patch).toHaveBeenCalled();
  });

  it("refuses extra keys and blank step ids in a Track Goal goal", () => {
    const entry = getNodeEntry("trackGoal")!;
    const ref = "11111111-1111-4111-8111-111111111111";
    expect(
      invalidConfigValues(entry, {
        goal: { goalReferenceId: ref, stepIds: [STEP_ID], evil: "<x>" },
      }),
    ).toMatch(/only goalReferenceId and stepIds/);
    expect(
      invalidConfigValues(entry, {
        goal: { goalReferenceId: GOAL_ID, stepIds: [STEP_ID] },
      }),
    ).toMatch(/a UUID from manage_goals get/);
    expect(
      invalidConfigValues(entry, {
        goal: { goalReferenceId: ref, stepIds: ["step-1"] },
      }),
    ).toMatch(/24-hex ids/);
    expect(
      invalidConfigValues(entry, {
        goal: { goalReferenceId: ref, stepIds: ["  "] },
      }),
    ).toMatch(/goalReferenceId/);
  });
});
