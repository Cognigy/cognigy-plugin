/**
 * Lifecycle runtime: reusable policy primitives for an asynchronous, destructive resource lifecycle.
 *
 * Owned by Team Radon. This file is copied verbatim into every generated output, so it must stay
 * a single file with no imports. Domain teams never edit it; they set its parameters in the spec's
 * `lifecycle` block.
 *
 * API contract (the shape of the Cognigy plugin's own API client):
 *   api.get(path, { params })   api.post(path, body)   api.delete(path)
 * Each returns the parsed JSON body and throws an Error with a numeric `status` on a non-2xx answer.
 */

export interface ApiClient {
  get(path: string, opts?: { params?: Record<string, unknown> }): Promise<any>;
  post(path: string, body?: unknown): Promise<any>;
  delete(path: string): Promise<any>;
}

/** One HTTP call, same shape as the http-ops Transport: a host with its own authenticated client supplies this. */
export type Transport = (
  method: string,
  path: string,
  opts?: { query?: Record<string, unknown>; body?: unknown; traceId?: string },
) => Promise<{ ok: boolean; status: number; data: Record<string, unknown> }>;

export interface ParamRule {
  type: "string" | "boolean" | "integer";
  required?: boolean;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
}

export interface LifecycleConfig {
  paths: { collection: string; item: string; restore: string; task: string };
  naming: {
    prefix: string;
    marker: string;
    defaultLabel: string;
    maxName: number;
    maxDescription: number;
    forbidden: string;
    description: string[];
  };
  limit: { assumedMax: number; failReason: string; inUseReason: string };
  pagination: { pageSize: number; maxPages: number };
  tasks: { pollMs: number; defaultTimeoutMs: number };
  restore: { warnings: string[] };
  exclusions: string[];
  /** When set, every request path must start with one of these. */
  allowedPrefixes?: string[];
  /** Per operation name (list, create, restore, delete, decline, read_task): input rules. */
  params: Record<string, Record<string, ParamRule>>;
  /** How hints name a call in this host. */
  callStyle: { tool: string } | { tools: Record<string, string> };
}

export type LifecycleResult = Record<string, unknown>;

export interface BackupGate {
  /** Projects the user already answered for. Hosts and tests may mark one directly. */
  declined: Set<string>;
  created: Set<string>;
  /** Remember which project a resource belongs to, from a result the model read anyway. */
  learn(result: unknown): void;
  projectForCall(args: Record<string, unknown>): string | null;
  /** The offer to send instead of running the call, or null to let the call through. */
  check(
    toolName: string,
    args: Record<string, unknown>,
  ): LifecycleResult | null;
}

export interface Lifecycle {
  handle(args: Record<string, unknown>): Promise<LifecycleResult>;
  gate: BackupGate;
}

export class TaskFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskFailedError";
  }
}

type Raw = Record<string, any>;
type Hints = { warning?: string; action?: string };

/** createdAt may be epoch milliseconds or an ISO string; a missing value sorts as newest so it is never evicted first. */
const time = (v: unknown): number =>
  typeof v === "number"
    ? v
    : typeof v === "string" && !Number.isNaN(Date.parse(v))
      ? Date.parse(v)
      : Number.MAX_SAFE_INTEGER;

const hint = <T extends object>(data: T, h: Hints): T & { _hints: Hints } => ({
  ...data,
  _hints: h,
});
const idOf = (r: Raw | null | undefined): string | null =>
  r?._id ?? r?.id ?? null;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function callOf(c: LifecycleConfig, op: string, args: string): string {
  return "tools" in c.callStyle
    ? `${c.callStyle.tools[op]} { ${args} }`
    : `${c.callStyle.tool} { operation: "${op}", ${args} }`;
}

export function createLifecycle(opts: {
  api: ApiClient;
  config: LifecycleConfig;
}): Lifecycle {
  const { config: C } = opts;
  const api = guardApi(opts.api, C.allowedPrefixes);
  const { naming: N, limit: L, pagination: P, tasks: T } = C;
  const call = (op: string, args: string) => callOf(C, op, args);
  const path = (tpl: string, id: string) => {
    // "." and ".." survive URL-encoding and the URL parser would climb a level.
    if (id === "" || id === "." || id === "..")
      throw Object.assign(new Error("invalid id"), { status: 400 });
    return tpl.replace("{id}", encodeURIComponent(id));
  };

  const state = {
    highestVersion: 0,
    created: new Set<string>(),
    declined: new Set<string>(),
    heldByProject: new Map<string, Set<string>>(),
    heldNoProject: new Set<string>(),
    projectOf: new Map<string, string>(),
  };

  // ---- ownership: both halves of the marker must match ----
  const isOwned = (s: Raw) =>
    String(s?.name ?? "").startsWith(N.prefix) &&
    String(s?.description ?? "").includes(N.marker);
  const versionOf = (name: unknown): number | null => {
    const m = new RegExp(
      `^${N.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}v(\\d+) `,
    ).exec(String(name ?? ""));
    return m ? Number(m[1]) : null;
  };
  const summarize = (s: Raw) => ({
    id: idOf(s),
    name: s?.name ?? "",
    version: isOwned(s) ? versionOf(s?.name) : null,
    description: s?.description ?? "",
    createdAt: s?.createdAt ?? null,
    createdBy: s?.createdBy ?? null,
    isPackaged: Boolean(s?.isPackaged),
    isPluginBackup: isOwned(s),
  });
  type Summary = ReturnType<typeof summarize>;

  // ---- naming: sanitise, version, unique to the second, UTC, no colons ----
  const p2 = (n: number) => String(n).padStart(2, "0");
  const stamp = (d: Date) =>
    `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}-${p2(d.getUTCMinutes())}-${p2(d.getUTCSeconds())}`;
  const nextVersion = (all: Raw[], floor: number) =>
    Math.max(
      all
        .filter(isOwned)
        .reduce((m, s) => Math.max(m, versionOf(s.name) ?? 0), 0),
      floor,
    ) + 1;
  function buildName(label: unknown, now: Date, version: number) {
    const safe = String(label ?? N.defaultLabel)
      .replace(new RegExp(N.forbidden, "g"), " ")
      .replace(/\s+/g, " ")
      .trim();
    const prefix = `${N.prefix}v${version} `;
    const suffix = ` — ${stamp(now)}`;
    const room = N.maxName - prefix.length - suffix.length;
    return {
      name:
        prefix + (safe || N.defaultLabel).slice(0, Math.max(1, room)) + suffix,
      description: [...N.description, N.marker]
        .join("\n")
        .slice(0, N.maxDescription),
    };
  }

  // ---- pagination ----
  async function listPage(
    projectId: string,
    extra: Record<string, unknown> = {},
  ): Promise<Raw[]> {
    const r = await api.get(C.paths.collection, {
      params: { projectId, limit: P.pageSize, ...extra },
    });
    const items = r?.items ?? r;
    return Array.isArray(items) ? items : [];
  }
  async function listAll(projectId: string): Promise<Raw[]> {
    const all: Raw[] = [];
    for (let page = 0; page < P.maxPages; page++) {
      const items = await listPage(projectId, {
        limit: P.pageSize,
        skip: page * P.pageSize,
      });
      all.push(...items);
      if (items.length < P.pageSize) break;
    }
    return all;
  }
  function evaluate(all: Raw[]) {
    const s = all.map(summarize);
    const deletable = s
      .filter((x) => x.isPluginBackup && x.id)
      .sort((a, b) => time(a.createdAt) - time(b.createdAt));
    return {
      count: s.length,
      assumedMax: L.assumedMax,
      atLimit: s.length >= L.assumedMax,
      deletable,
      oldestDeletable: deletable[0] ?? null,
    };
  }
  type Evaluation = ReturnType<typeof evaluate>;

  // ---- tasks: done, failed, timed out, or status unreadable ----
  async function waitForTask(
    taskId: string,
    projectId: string,
    timeoutMs: number,
  ) {
    const started = Date.now();
    const read = () =>
      api.get(path(C.paths.task, taskId), { params: { projectId } });
    let task = await read();
    while (task && (task.status === "queued" || task.status === "active")) {
      if (Date.now() - started >= timeoutMs) return { task, timedOut: true };
      await sleep(T.pollMs);
      task = await read();
    }
    if (!task) throw new Error(`Task ${taskId} could not be read`);
    if (task.status === "error")
      throw new TaskFailedError(task.failReason || `Task ${taskId} failed`);
    if (task.status === "cancelled" || task.status === "cancelling")
      throw new TaskFailedError(`Task ${taskId} was cancelled`);
    // Anything else is not a known outcome. It must never read as "failed": a failed delete lets eviction move on to the next backup.
    if (task.status !== "done")
      throw new Error(
        `Task ${taskId} reported an unknown status "${String(task.status)}"`,
      );
    return { task, timedOut: false };
  }
  const normTask = (t: Raw) => ({
    id: idOf(t),
    name: t?.name ?? null,
    status: t?.status ?? null,
    currentStep: Number(t?.currentStep ?? 0),
    totalStep: Number(t?.totalStep ?? 0),
    progress: t?.progress ?? null,
    failReason: t?.failReason ?? null,
    data: t?.data ?? null,
  });
  interface TaskRun {
    taskId: string;
    task: ReturnType<typeof normTask> | null;
    timedOut: boolean;
    failReason: string | null;
    pollFailed: boolean;
    pollError: string | null;
  }
  async function runTask(
    resp: Raw,
    projectId: string,
    o: { waitForCompletion?: boolean; timeoutMs?: number },
  ): Promise<TaskRun> {
    const taskId = idOf(resp);
    if (!taskId) throw new Error("Operation did not return a task ID");
    const none: TaskRun = {
      taskId,
      task: null,
      timedOut: false,
      failReason: null,
      pollFailed: false,
      pollError: null,
    };
    if (o.waitForCompletion === false) return none;
    try {
      const { task, timedOut } = await waitForTask(
        taskId,
        projectId,
        o.timeoutMs ?? T.defaultTimeoutMs,
      );
      return { ...none, task: normTask(task), timedOut };
    } catch (e) {
      if (e instanceof TaskFailedError)
        return { ...none, failReason: e.message };
      return {
        ...none,
        pollFailed: true,
        pollError:
          e instanceof Error ? e.message : "Could not read the task status",
      };
    }
  }
  const remaining = (deadline: number) => Math.max(0, deadline - Date.now());
  const pollFailedResult = (
    operation: string,
    projectId: string,
    taskId: string,
    pollError: string,
    extra: Raw = {},
  ) =>
    hint(
      {
        operation,
        projectId,
        error: "task_status_unknown",
        outcomeUnknown: true,
        taskId,
        pollError,
        ...extra,
      },
      {
        warning: `The ${operation} task was started, but its status could not be read (${pollError}). The outcome is unknown, do NOT assume either way.`,
        action: `Poll ${call("read_task", `projectId: "${projectId}", taskId: "${taskId}"`)} until it reports done or error, and only then tell the user what happened.${operation === "create" ? " Do not create another backup before that resolves." : ""}`,
      },
    );

  // ---- limit guard: evict the oldest OWNED item, only after the user agreed ----
  function limitResult(
    projectId: string,
    ev: Evaluation,
    detail?: string,
    eviction?: { freedSlot: Summary | null; skippedCandidates: Raw[] },
  ) {
    const oldest = ev.oldestDeletable;
    const freed = eviction?.freedSlot ?? null;
    const extra = {
      ...(freed ? { deletedToFreeSlot: freed } : {}),
      ...(eviction?.skippedCandidates?.length
        ? { skippedCandidates: eviction.skippedCandidates }
        : {}),
    };
    const nothing = freed
      ? `A backup ("${freed.name}") was already permanently deleted to free a slot, but the snapshot still could not be created.`
      : "No snapshot was created and nothing was deleted.";
    if (!oldest) {
      return hint(
        {
          operation: "create",
          error: "snapshot_limit_reached",
          projectId,
          created: false,
          count: ev.count,
          assumedMax: ev.assumedMax,
          deletableBackups: [],
          ...extra,
          ...(detail ? { detail } : {}),
        },
        {
          warning: `The project is at its snapshot limit (${ev.count}) and none of the remaining snapshots were created by this tool. ${nothing}`,
          action:
            "Do NOT delete any snapshot. Ask the user to delete one themselves in the Cognigy UI under Deploy > Snapshots, then retry.",
        },
      );
    }
    return hint(
      {
        operation: "create",
        error: "snapshot_limit_reached",
        projectId,
        created: false,
        count: ev.count,
        assumedMax: ev.assumedMax,
        oldestDeletable: oldest,
        deletableBackups: ev.deletable,
        ...extra,
        ...(detail ? { detail } : {}),
      },
      {
        warning: `The project is at its snapshot limit (${ev.count}). ${nothing}`,
        action: `Ask the user whether to delete the oldest backup ("${oldest.name}") to make room. Only if they agree, retry with ${call("create", `projectId: "${projectId}", confirmDeleteOldest: true`)}.`,
      },
    );
  }
  interface Halt {
    kind: "timed_out" | "poll_failed" | "budget_exhausted" | "delete_failed";
    snapshot: Summary;
    taskId: string | null;
    reason: string | null;
  }
  async function freeSlot(
    projectId: string,
    candidates: Summary[],
    deadline: number,
  ) {
    const skipped: Raw[] = [];
    for (const c of candidates) {
      if (!c.id) continue;
      const left = remaining(deadline);
      if (left <= 0)
        return {
          deleted: null as Summary | null,
          skipped,
          halted: {
            kind: "budget_exhausted",
            snapshot: c,
            taskId: null,
            reason: "No time budget left to attempt another deletion.",
          } as Halt | null,
        };
      const resp = await api.delete(path(C.paths.item, c.id));
      const r = await runTask(resp, projectId, {
        waitForCompletion: true,
        timeoutMs: left,
      });
      if (r.pollFailed || r.timedOut)
        return {
          deleted: null as Summary | null,
          skipped,
          halted: {
            kind: r.pollFailed ? "poll_failed" : "timed_out",
            snapshot: c,
            taskId: r.taskId,
            reason: r.pollError,
          } as Halt | null,
        };
      if (!r.failReason)
        return {
          deleted: c as Summary | null,
          skipped,
          halted: null as Halt | null,
        };
      if (!r.failReason.includes(L.inUseReason)) {
        // The user agreed to delete one named backup. A failure we cannot explain is not permission to delete another.
        return {
          deleted: null as Summary | null,
          skipped,
          halted: {
            kind: "delete_failed",
            snapshot: c,
            taskId: r.taskId,
            reason: r.failReason,
          } as Halt | null,
        };
      }
      skipped.push({
        snapshot: c,
        reason: r.failReason,
        inUseByEndpoint: true,
      });
    }
    return {
      deleted: null as Summary | null,
      skipped,
      halted: null as Halt | null,
    };
  }

  // ---- read one, and membership in the project's own list ----
  async function readOne(id: string): Promise<Raw | null> {
    try {
      return await api.get(path(C.paths.item, id));
    } catch (e) {
      if ((e as { status?: number })?.status === 404) return null;
      throw e;
    }
  }
  const belongs = async (id: string, projectId: string) =>
    (await listAll(projectId)).some((s) => idOf(s) === id);
  const mismatch = (
    operation: string,
    projectId: string,
    snapshotId: string,
    snap: Raw,
  ) =>
    hint(
      {
        operation,
        error: "snapshot_project_mismatch",
        projectId,
        snapshotId,
        ...(operation === "restore" ? { applied: false } : { deleted: false }),
        snapshot: summarize(snap),
      },
      {
        warning: `Snapshot "${snap?.name ?? snapshotId}" does not belong to project ${projectId}, so nothing was done.`,
        action:
          "Confirm which project the user means, then list snapshots of THAT project.",
      },
    );
  const notFound = (
    operation: string,
    projectId: string,
    snapshotId: string,
    flag: Raw,
  ) =>
    hint(
      {
        operation,
        error: "snapshot_not_found",
        projectId,
        snapshotId,
        ...flag,
      },
      {
        action: `Use ${call("list", `projectId: "${projectId}"`)} to find valid snapshot ids.`,
      },
    );

  type Args = Record<string, any>;
  const ops: Record<string, (d: Args) => Promise<LifecycleResult>> = {
    async list(d) {
      const all = await listAll(d.projectId);
      const ev = evaluate(all);
      const skip = d.skip ?? 0,
        limit = d.limit ?? P.pageSize;
      const page = all.slice(skip, skip + limit);
      return {
        operation: "list",
        projectId: d.projectId,
        count: ev.count,
        assumedMax: ev.assumedMax,
        atLimit: ev.atLimit,
        snapshots: page.map(summarize),
        ...(page.length < ev.count ? { shown: page.length, skip } : {}),
        oldestDeletableBackup: ev.oldestDeletable,
      };
    },

    async create(d) {
      const deadline = Date.now() + (d.timeoutMs ?? T.defaultTimeoutMs);
      const existing = await listAll(d.projectId);
      const ev = evaluate(existing);
      let freed: Summary | null = null;
      let skipped: Raw[] = [];
      if (ev.atLimit) {
        if (!d.confirmDeleteOldest || !ev.deletable.length)
          return limitResult(d.projectId, ev);
        const f = await freeSlot(d.projectId, ev.deletable, deadline);
        freed = f.deleted;
        skipped = f.skipped;
        if (f.halted) {
          const h = f.halted;
          const what =
            h.kind === "delete_failed"
              ? `failed (${h.reason ?? "unknown reason"})`
              : h.kind === "poll_failed"
                ? `could not be confirmed (${h.reason ?? "its task status could not be read"})`
                : h.kind === "timed_out"
                  ? "is still running"
                  : "was not attempted (the call ran out of time budget)";
          return hint(
            {
              operation: "create",
              error: "eviction_incomplete",
              projectId: d.projectId,
              created: false,
              count: ev.count,
              assumedMax: ev.assumedMax,
              haltedOn: h,
              ...(skipped.length ? { skippedCandidates: skipped } : {}),
            },
            {
              warning: `Freeing a slot stopped: deleting "${h.snapshot.name}" ${what}. That backup may or may not still exist, so no other backup was deleted and no snapshot was created.`,
              action: h.taskId
                ? `Poll ${call("read_task", `projectId: "${d.projectId}", taskId: "${h.taskId}"`)} until it resolves, then ${call("list", `projectId: "${d.projectId}"`)} before retrying create.`
                : `Use ${call("list", `projectId: "${d.projectId}"`)} to see the current state before retrying create.`,
            },
          );
        }
        if (!freed) {
          return hint(
            {
              operation: "create",
              error: "snapshot_limit_reached",
              projectId: d.projectId,
              created: false,
              count: ev.count,
              assumedMax: ev.assumedMax,
              skippedCandidates: skipped,
            },
            {
              warning:
                "Could not free a slot: every backup made by this tool failed to delete (a snapshot in use by an endpoint cannot be deleted).",
              action:
                "Report the skippedCandidates reasons to the user and ask them to free a slot in the Cognigy UI under Deploy > Snapshots.",
            },
          );
        }
      }
      const version = nextVersion(existing, state.highestVersion);
      state.highestVersion = version;
      const f = buildName(d.label, new Date(), version);
      const resp = await api.post(C.paths.collection, {
        projectId: d.projectId,
        name: f.name,
        description: f.description,
      });
      const r = await runTask(resp, d.projectId, {
        waitForCompletion: d.waitForCompletion,
        timeoutMs: remaining(deadline),
      });
      const carry = {
        ...(freed ? { deletedToFreeSlot: freed } : {}),
        ...(skipped.length ? { skippedCandidates: skipped } : {}),
      };
      if (r.pollFailed)
        return pollFailedResult(
          "create",
          d.projectId,
          r.taskId,
          r.pollError ?? "unknown",
          { created: null, name: f.name, ...carry },
        );
      if (r.failReason?.includes(L.failReason))
        return limitResult(
          d.projectId,
          evaluate(await listAll(d.projectId)),
          r.failReason,
          { freedSlot: freed, skippedCandidates: skipped },
        );
      if (r.failReason) {
        return hint(
          {
            operation: "create",
            projectId: d.projectId,
            created: false,
            taskId: r.taskId,
            failReason: r.failReason,
            ...(freed ? { deletedToFreeSlot: freed } : {}),
          },
          {
            warning: "The snapshot creation task failed.",
            action:
              "Report the failReason to the user. Nothing was backed up, so do not proceed as if a backup exists.",
          },
        );
      }
      if (d.waitForCompletion === false || r.timedOut) {
        return hint(
          {
            operation: "create",
            projectId: d.projectId,
            created: false,
            pending: true,
            taskId: r.taskId,
            name: f.name,
            task: r.task,
            ...(freed ? { deletedToFreeSlot: freed } : {}),
          },
          {
            warning:
              "Snapshot creation is still running; the backup does not exist yet.",
            action: `Poll ${call("read_task", `projectId: "${d.projectId}", taskId: "${r.taskId}"`)} until it is done, then list to get the snapshot id.`,
          },
        );
      }
      const created = (await listPage(d.projectId, { filter: f.name })).find(
        (s) => s?.name === f.name,
      );
      state.created.add(d.projectId);
      releaseHolds(d.projectId);
      return hint(
        {
          operation: "create",
          projectId: d.projectId,
          created: true,
          taskId: r.taskId,
          snapshot: created ? summarize(created) : null,
          name: f.name,
          notIncluded: C.exclusions,
          ...carry,
        },
        {
          warning:
            "This backup covers the WHOLE PROJECT but does NOT include Endpoints or Knowledge AI. Tell the user that, briefly, if the agent uses knowledge.",
          action: created
            ? `To roll back later, call ${call("restore", `projectId: "${d.projectId}", snapshotId: "${summarize(created).id}"`)} for a preflight first.`
            : `The snapshot was created but could not be resolved by name; use ${call("list", `projectId: "${d.projectId}"`)} to find its id.`,
        },
      );
    },

    async restore(d) {
      const snap = await readOne(d.snapshotId);
      if (!snap)
        return notFound("restore", d.projectId, d.snapshotId, {
          applied: false,
        });
      if (!(await belongs(d.snapshotId, d.projectId)))
        return mismatch("restore", d.projectId, d.snapshotId, snap);
      if (!d.confirm) {
        return hint(
          {
            operation: "restore",
            applied: false,
            projectId: d.projectId,
            snapshot: summarize(snap),
            warnings: C.restore.warnings,
            notRestored: C.exclusions,
          },
          {
            warning:
              "PREFLIGHT ONLY: nothing has been changed. Restoring is irreversible.",
            action: `Show the user the warnings above and get explicit agreement. Only then call ${call("restore", `projectId: "${d.projectId}", snapshotId: "${d.snapshotId}", confirm: true`)}.`,
          },
        );
      }
      const resp = await api.post(path(C.paths.restore, d.snapshotId));
      const r = await runTask(resp, d.projectId, {
        waitForCompletion: d.waitForCompletion,
        timeoutMs: d.timeoutMs,
      });
      if (r.pollFailed)
        return pollFailedResult(
          "restore",
          d.projectId,
          r.taskId,
          r.pollError ?? "unknown",
          { snapshotId: d.snapshotId, warnings: C.restore.warnings },
        );
      if (r.failReason) {
        return hint(
          {
            operation: "restore",
            projectId: d.projectId,
            snapshotId: d.snapshotId,
            applied: false,
            taskId: r.taskId,
            failReason: r.failReason,
          },
          {
            warning:
              "The restore task failed. The project may be in a partially restored state.",
            action:
              "Report the failReason and tell the user to check the project in the Cognigy UI before making further changes.",
          },
        );
      }
      if (d.waitForCompletion === false || r.timedOut) {
        return hint(
          {
            operation: "restore",
            projectId: d.projectId,
            snapshotId: d.snapshotId,
            applied: true,
            pending: true,
            taskId: r.taskId,
            task: r.task,
          },
          {
            warning:
              "The restore is running. The project is mid-rebuild: do not read or change resources until it finishes.",
            action: `Poll ${call("read_task", `projectId: "${d.projectId}", taskId: "${r.taskId}"`)} until it is done.`,
          },
        );
      }
      return hint(
        {
          operation: "restore",
          projectId: d.projectId,
          snapshotId: d.snapshotId,
          applied: true,
          taskId: r.taskId,
          task: r.task,
          snapshot: summarize(snap),
          warnings: C.restore.warnings,
        },
        {
          warning:
            "Every resource id in this project changed. Ids from earlier in this conversation are now stale.",
          action:
            "Re-list the project's agents and flows before doing anything else, and remind the user to check Endpoints on non-primary locales in the UI.",
        },
      );
    },

    async delete(d) {
      const snap = await readOne(d.snapshotId);
      if (!snap)
        return notFound("delete", d.projectId, d.snapshotId, {
          deleted: false,
        });
      if (!isOwned(snap)) {
        return hint(
          {
            operation: "delete",
            error: "not_a_plugin_backup",
            projectId: d.projectId,
            snapshotId: d.snapshotId,
            deleted: false,
            snapshot: summarize(snap),
          },
          {
            warning: `"${snap.name}" was not created by this tool, so it will not be deleted.`,
            action: `Tell the user that only snapshots named "${N.prefix}..." and created by this tool can be deleted here, and that they can delete this one themselves in the Cognigy UI under Deploy > Snapshots.`,
          },
        );
      }
      if (!(await belongs(d.snapshotId, d.projectId)))
        return mismatch("delete", d.projectId, d.snapshotId, snap);
      const resp = await api.delete(path(C.paths.item, d.snapshotId));
      const r = await runTask(resp, d.projectId, {
        waitForCompletion: d.waitForCompletion,
        timeoutMs: d.timeoutMs,
      });
      if (r.pollFailed)
        return pollFailedResult(
          "delete",
          d.projectId,
          r.taskId,
          r.pollError ?? "unknown",
          { snapshotId: d.snapshotId, deleted: false },
        );
      if (r.failReason) {
        const inUse = r.failReason.includes(L.inUseReason);
        return hint(
          {
            operation: "delete",
            projectId: d.projectId,
            snapshotId: d.snapshotId,
            deleted: false,
            taskId: r.taskId,
            failReason: r.failReason,
            ...(inUse ? { inUseByEndpoint: true } : {}),
          },
          {
            warning: inUse
              ? "This snapshot is deployed to an endpoint, so the platform refuses to delete it."
              : "The snapshot deletion task failed.",
            action: inUse
              ? "Tell the user to point that endpoint at a different snapshot in the Cognigy UI first, then retry."
              : "Report the failReason to the user.",
          },
        );
      }
      if (d.waitForCompletion === false || r.timedOut) {
        return hint(
          {
            operation: "delete",
            projectId: d.projectId,
            snapshotId: d.snapshotId,
            deleted: false,
            pending: true,
            taskId: r.taskId,
            task: r.task,
          },
          {
            warning:
              "The deletion task is still running; the snapshot has not been deleted yet.",
            action: `Poll ${call("read_task", `projectId: "${d.projectId}", taskId: "${r.taskId}"`)} until it is done.`,
          },
        );
      }
      return {
        operation: "delete",
        projectId: d.projectId,
        snapshotId: d.snapshotId,
        deleted: true,
        taskId: r.taskId,
        task: r.task,
      };
    },

    async decline(d) {
      state.declined.add(d.projectId);
      releaseHolds(d.projectId);
      return {
        operation: "decline",
        projectId: d.projectId,
        acknowledged: true,
        note: "No backup will be taken for this project. Changes to it are not reversible through this tool. A different project touched later still gets its own backup offer.",
      };
    },

    async read_task(d) {
      return {
        operation: "read_task",
        projectId: d.projectId,
        task: normTask(
          await api.get(path(C.paths.task, d.taskId), {
            params: { projectId: d.projectId },
          }),
        ),
      };
    },
  };

  // ---- gate: once per project, for the host's other mutating tools ----
  function releaseHolds(projectId: string) {
    state.heldByProject.delete(projectId);
    state.heldNoProject.clear();
  }
  function rememberProjectOf(res: Raw, projectId?: string) {
    const project = projectId ?? res?.projectId;
    if (typeof project !== "string" || !project) return;
    for (const k of ["_id", "id", "referenceId"]) {
      const v = res?.[k];
      if (typeof v === "string" && v) state.projectOf.set(v, project);
    }
  }
  const gate: BackupGate = {
    declined: state.declined,
    created: state.created,
    learn(result) {
      if (!result || typeof result !== "object") return;
      const r = result as Raw;
      for (const k of ["items", "legacyAgents"])
        if (Array.isArray(r[k])) for (const i of r[k]) rememberProjectOf(i);
      rememberProjectOf(r);
    },
    projectForCall(args) {
      if (typeof args?.projectId === "string" && args.projectId)
        return args.projectId;
      for (const k of ["aiAgentId", "flowId", "id", "endpointId"]) {
        const v = args?.[k];
        if (typeof v === "string" && state.projectOf.get(v))
          return state.projectOf.get(v) ?? null;
      }
      return null;
    },
    check(toolName, args) {
      const projectId = gate.projectForCall(args);
      const sig = `${toolName} ${JSON.stringify(args ?? null)}`;
      if (projectId) {
        if (state.created.has(projectId) || state.declined.has(projectId))
          return null;
        const held = state.heldByProject.get(projectId);
        if (held?.has(sig)) return null; // anti-deadlock: a retried call proceeds
        if (held) held.add(sig);
        else state.heldByProject.set(projectId, new Set([sig]));
      } else {
        if (
          state.created.size ||
          state.declined.size ||
          state.heldNoProject.has(sig)
        )
          return null;
        state.heldNoProject.add(sig);
      }
      return hint(
        {
          error: "backup_not_offered",
          tool: toolName,
          changed: false,
          ...(projectId ? { projectId } : {}),
        },
        {
          warning: `NOTHING WAS CHANGED. This is the first change to an existing agent in this session, and no backup exists yet, so ${toolName} was not run.`,
          action: `Ask the user, in one short line, whether they want a restorable backup first, mentioning that it covers the whole project but not Endpoints or Knowledge AI. If yes: ${call("create", 'projectId, label: "<why>"')}. If no: ${call("decline", "projectId")}. Then retry this exact call.`,
        },
      );
    },
  };

  // ---- input validation, driven by the spec's parameter rules ----
  function validate(args: Record<string, unknown>): string | null {
    const schema = Object.hasOwn(C.params, String(args?.operation))
      ? C.params[String(args?.operation)]
      : undefined;
    if (!schema) return `unknown operation ${String(args?.operation)}`;
    for (const [k, p] of Object.entries(schema)) {
      const v = args[k];
      if (v === undefined) {
        if (p.required) return `${k} is required`;
        continue;
      }
      const bad =
        (p.type === "string" && typeof v !== "string") ||
        (p.type === "boolean" && typeof v !== "boolean") ||
        (p.type === "integer" && !Number.isInteger(v)) ||
        (p.pattern !== undefined && !new RegExp(p.pattern).test(String(v))) ||
        (p.minLength !== undefined && String(v).length < p.minLength) ||
        (p.maxLength !== undefined && String(v).length > p.maxLength) ||
        (p.min !== undefined && Number(v) < p.min) ||
        (p.max !== undefined && Number(v) > p.max);
      if (bad) return `${k} is invalid`;
    }
    return null;
  }

  return {
    gate,
    async handle(args) {
      const problem = validate(args);
      if (problem) return { error: "invalid_input", detail: problem };
      const fn = Object.hasOwn(ops, String(args.operation))
        ? ops[String(args.operation)]
        : undefined;
      if (!fn)
        return {
          error: "invalid_input",
          detail: `unknown operation ${String(args.operation)}`,
        };
      try {
        return await fn(args);
      } catch (e) {
        if (e instanceof Error && e.message.startsWith("blocked:"))
          return { error: "blocked", detail: e.message };
        throw e;
      }
    },
  };
}

/** Refuses any path outside the domain's allowed prefixes, whatever the config or an id would produce. */
function guardApi(api: ApiClient, prefixes?: string[]): ApiClient {
  if (!prefixes) return api;
  const ok = (p: string) =>
    prefixes.some(
      (x) =>
        p === x ||
        p.startsWith(x.endsWith("/") ? x : x + "/") ||
        p.startsWith(x + "?"),
    );
  const check = (p: string) => {
    if (!ok(p))
      throw Object.assign(new Error("blocked: path outside this domain"), {
        status: 400,
      });
  };
  return {
    get: (p, o) => (check(p), api.get(p, o)),
    post: (p, b) => (check(p), api.post(p, b)),
    delete: (p) => (check(p), api.delete(p)),
  };
}

/** An ApiClient on top of a host's Transport (its own auth, retries, proxy and audit headers). A failed call throws with `.status`. */
export function transportApi(t: Transport, traceId?: string): ApiClient {
  const call = async (
    method: string,
    p: string,
    query?: Record<string, unknown>,
    body?: unknown,
  ) => {
    const r = await t(method, p, {
      query,
      body,
      ...(traceId ? { traceId } : {}),
    });
    if (!r.ok)
      throw Object.assign(
        new Error(String(r.data.error ?? "HTTP " + r.status)),
        { status: r.status },
      );
    return r.data;
  };
  return {
    get: (p, o) => call("GET", p, o?.params),
    post: (p, b) => call("POST", p, undefined, b),
    delete: (p) => call("DELETE", p),
  };
}

/** A fetch-backed client with the shape the runtime expects. Hosts may pass their own instead. */
export function fetchApi(base: string, jwt: string): ApiClient {
  const call = async (
    method: string,
    p: string,
    params?: Record<string, unknown>,
    body?: unknown,
  ) => {
    const qs = params
      ? "?" +
        new URLSearchParams(
          Object.entries(params).map(([k, v]): [string, string] => [
            k,
            String(v),
          ]),
        ).toString()
      : "";
    const res = await fetch(base + p + qs, {
      method,
      headers: {
        Authorization: "Bearer " + jwt,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as Raw;
    if (!res.ok) {
      const e = new Error(
        String(data.error ?? "HTTP " + res.status),
      ) as Error & { status: number };
      e.status = res.status;
      throw e;
    }
    return data;
  };
  return {
    get: (p, o) => call("GET", p, o?.params),
    post: (p, body) => call("POST", p, undefined, body),
    delete: (p) => call("DELETE", p),
  };
}
