import {
  createLifecycle,
  fetchApi,
  transportApi,
  type ApiClient,
  type Lifecycle,
  type LifecycleConfig,
  type Transport,
} from "./lifecycle-runtime.js";

export interface ToolContext {
  apiBaseUrl: string;
  jwt: string;
}

const CONFIG: LifecycleConfig = {
  paths: {
    collection: "/new/v2.0/snapshots",
    item: "/new/v2.0/snapshots/{id}",
    restore: "/new/v2.0/snapshots/{id}/restore",
    task: "/new/v2.0/tasks/{id}",
  },
  naming: {
    prefix: "[AI Backup] ",
    marker: "cognigy-plugin:auto-backup",
    defaultLabel: "backup",
    maxName: 200,
    maxDescription: 500,
    forbidden: '[\\\\/:*?"<>|¥]',
    description: [
      "Automatic backup created by the NiCE Cognigy Plugin before agent changes.",
      "Safe for the plugin to delete when the snapshot limit is reached.",
    ],
  },
  limit: {
    assumedMax: 10,
    failReason: "Limit of allowed Snapshots",
    inUseReason: "attached to an endpoint",
  },
  pagination: {
    pageSize: 100,
    maxPages: 20,
  },
  tasks: {
    pollMs: 3000,
    defaultTimeoutMs: 600000,
  },
  restore: {
    warnings: [
      "DESTRUCTIVE: every Flow, AI Agent, Connection, LLM, Lexicon, Extension, Function, Playbook, Goal, Snippet and Locale in the project is DELETED first, then recreated from the snapshot.",
      "This reverts the WHOLE PROJECT, not just one agent. Every AI Agent in the project is rolled back.",
      "Endpoints are NOT stored in a snapshot. They survive the restore, but their locale references are rewritten; endpoints on non-primary locales need manual repair in the UI afterwards.",
      "Knowledge AI (stores, sources, chunks, connectors) is NOT stored in a snapshot and is NOT restored. A RAG agent will come back without its knowledge.",
      "The project's primary locale is reset to the snapshot's primary locale.",
      "Resource ids change. Re-list resources after restoring; any id from earlier in this conversation is stale.",
      "Active conversations on endpoints pointing at these flows will break.",
    ],
  },
  exclusions: [
    "Endpoints (and their API keys)",
    "Knowledge AI: stores, sources, chunks, connectors",
    "Intent Trainer learning sentences",
    "Analytics data, contact profiles, logs",
    "Other snapshots and packages",
    "Agent Assist configs",
  ],
  allowedPrefixes: ["/new/v2.0/snapshots", "/new/v2.0/tasks"],
  params: {
    list: {
      projectId: {
        type: "string",
        required: true,
        pattern: "^[a-f0-9]{24}$",
      },
      limit: {
        type: "integer",
        min: 1,
        max: 100,
      },
      skip: {
        type: "integer",
        min: 0,
      },
    },
    create: {
      projectId: {
        type: "string",
        required: true,
        pattern: "^[a-f0-9]{24}$",
      },
      label: {
        type: "string",
        minLength: 1,
        maxLength: 120,
      },
      confirmDeleteOldest: {
        type: "boolean",
      },
      waitForCompletion: {
        type: "boolean",
      },
      timeoutMs: {
        type: "integer",
        min: 1000,
        max: 3600000,
      },
    },
    restore: {
      projectId: {
        type: "string",
        required: true,
        pattern: "^[a-f0-9]{24}$",
      },
      snapshotId: {
        type: "string",
        required: true,
        pattern: "^[a-f0-9]{24}$",
      },
      confirm: {
        type: "boolean",
      },
      waitForCompletion: {
        type: "boolean",
      },
      timeoutMs: {
        type: "integer",
        min: 1000,
        max: 3600000,
      },
    },
    delete: {
      projectId: {
        type: "string",
        required: true,
        pattern: "^[a-f0-9]{24}$",
      },
      snapshotId: {
        type: "string",
        required: true,
        pattern: "^[a-f0-9]{24}$",
      },
      waitForCompletion: {
        type: "boolean",
      },
      timeoutMs: {
        type: "integer",
        min: 1000,
        max: 3600000,
      },
    },
    decline: {
      projectId: {
        type: "string",
        required: true,
        pattern: "^[a-f0-9]{24}$",
      },
    },
    read_task: {
      projectId: {
        type: "string",
        required: true,
        pattern: "^[a-f0-9]{24}$",
      },
      taskId: {
        type: "string",
        required: true,
        pattern: "^[a-f0-9]{24}$",
      },
    },
  },
  callStyle: {
    tool: "manage_snapshots",
  },
};

export const definition = {
  name: "manage_snapshots",
  description:
    "Create, list, restore and delete Cognigy Snapshots: immutable, project-wide backups that let agent changes be rolled back. Operations: list (flags plugin-created backups and the count against the snapshot limit), create (waits for the task), restore (returns a preflight report until confirm is true), delete (plugin-created '[AI Backup]' snapshots only, never human ones), decline (record that the user refused a backup for this project), read_task. Restore deletes and recreates every resource in the project, changes all ids, and does not cover Endpoints or Knowledge AI. This is also the tool to call when another tool returns backup_not_offered. Error results such as snapshot_limit_reached or task_status_unknown carry the next step in their hints.",
  annotations: {
    title: "Manage Snapshots",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    type: "object",
    properties: {
      operation: {
        type: "string",
        enum: ["list", "create", "restore", "delete", "decline", "read_task"],
        description: "Snapshot operation to perform.",
      },
      projectId: {
        type: "string",
        description:
          "24-char hex project ID the snapshot belongs to. Required for every operation.",
      },
      snapshotId: {
        type: "string",
        description:
          "24-char hex snapshot ID. Required for restore and delete. Must belong to projectId.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 100,
        description:
          "For list: how many snapshots to return (default 100). The reported count, atLimit and oldestDeletableBackup always describe the whole project, never just this page.",
      },
      skip: {
        type: "integer",
        minimum: 0,
        description: "For list: how many snapshots to skip (default 0).",
      },
      taskId: {
        type: "string",
        description: "24-char hex task ID. Required for read_task.",
      },
      label: {
        type: "string",
        minLength: 1,
        maxLength: 120,
        description:
          'Optional short label describing why the backup was taken, e.g. "pre-persona-update". Used inside the generated name; do NOT pass a full snapshot name.',
      },
      confirmDeleteOldest: {
        type: "boolean",
        description:
          "For create at the snapshot limit: when true, delete the OLDEST plugin-created backup to free a slot, then create. Set this only after the user has explicitly agreed. Default: false.",
      },
      confirm: {
        type: "boolean",
        description:
          "For restore: when true, actually perform the destructive restore. When false or omitted, restore only returns a preflight report and changes nothing. Set this only after the user has seen the preflight and agreed. Default: false.",
      },
      waitForCompletion: {
        type: "boolean",
        description:
          "When true (default), wait for the create/restore/delete task to finish.",
      },
      timeoutMs: {
        type: "integer",
        minimum: 1000,
        maximum: 3600000,
        description:
          "Task polling timeout in milliseconds (1000-3600000). Default: 600000. For create it is the budget for the WHOLE call, including any deletion needed to free a slot.",
      },
    },
    required: ["operation", "projectId"],
  },
};

/** One instance per session: it holds the backup gate, the version floor and the project map. */
export const createHandler = (api: ApiClient): Lifecycle =>
  createLifecycle({ api, config: CONFIG });

/** For a host that has its own authenticated client: pass a Transport built on it. */
export const createHandlerFromTransport = (transport: Transport): Lifecycle =>
  createHandler(transportApi(transport));

const sessions = new Map<string, Lifecycle>();
const session = ({ apiBaseUrl, jwt }: ToolContext): Lifecycle => {
  const k = apiBaseUrl + "|" + jwt;
  let s = sessions.get(k);
  if (!s) sessions.set(k, (s = createHandler(fetchApi(apiBaseUrl, jwt))));
  return s;
};

export const handler = (args: Record<string, unknown>, ctx: ToolContext) =>
  session(ctx).handle(args);

/** The check the host runs before its other mutating tools, to offer a backup once per project. */
export const sessionGate = (ctx: ToolContext) => session(ctx).gate;
