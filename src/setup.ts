#!/usr/bin/env node
/**
 * `cognigy-setup` — one-command installer for the NiCE Cognigy Plugin.
 * Run: `npx -y -p @cognigy/plugin-engine@latest cognigy-setup`.
 *
 * Collects the Cognigy API base URL + key (key masked, never echoed or written
 * to shell history), asks which client(s) to set up, and performs the full
 * install + credential wiring for each:
 *   - Claude Code (terminal + desktop/GUI): via the `claude` plugin CLI when
 *     present (key → keychain), else saved credentials + printed commands.
 *   - Claude Desktop (standalone app): merges an auto-updating MCP server entry
 *     into claude_desktop_config.json.
 *   - ChatGPT + Codex (CLI + IDE): `codex plugin add` (the plugin's own server)
 *     + plugin marketplace for skills; saved credentials only.
 *   - Antigravity (IDE + `agy` CLI): stages a plugin and registers it, writing
 *     MCP servers, skills and agents into the shared ~/.gemini/config tree.
 *
 * "Saved credentials" means: the API key in the operating system's credential
 * store, the URL and a reference to the key in ~/.cognigy-plugin/config.json
 * (src/credentials.ts). The key is written to a file unencrypted only where no
 * store works and the user agreed (--allow-plaintext in scripts).
 *
 * Non-interactive (scripting/CI): pass --client, the key in the
 * COGNIGY_API_KEY environment variable, and its URL in --api-base-url or
 * COGNIGY_API_BASE_URL (--api-key also works, but shows the key in the shell
 * history and the process list).
 */
import { USER_CONFIG_FILE, type UserConfigFile } from "./userConfigFile.js";
import {
  configFileHasPlainKey,
  deleteStoredApiKey,
  describeSharedCredentials,
  DESKTOP_ENTRY,
  keepConfigFileKey,
  moveConfigFileKey,
  saveCredentials,
  SHARED_ENTRY,
  type KeyRemoval,
  type MoveResult,
  type SaveOptions,
} from "./credentials.js";
import { probeSecretStore } from "./secretStore.js";
import {
  autoUpdateHint,
  detectClaudePath,
  installClaudeCode,
  uninstallClaudeCode,
  updateClaudeCode,
} from "./install/claudeCode.js";
import {
  describeDesktopCredentials,
  desktopConfigHasPlainKey,
  desktopHasCognigyEntry,
  installClaudeDesktop,
  installedDesktopEngineVersion,
  moveDesktopConfigKey,
  purgeUserHome,
  resolveDesktopConfigPath,
  scrubDesktopBackup,
  uninstallClaudeDesktop,
} from "./install/claudeDesktop.js";
import { refreshLauncherEngine } from "./install/launcherEngine.js";
import {
  antigravityHasPlugin,
  detectAntigravity,
  installAntigravity,
  installedPluginVersion,
  uninstallAntigravity,
  updateAntigravity,
} from "./install/antigravity.js";
import { detectOnPath } from "./install/cliRunner.js";
import {
  DESKTOP_LAUNCHER_FILE,
  writeDesktopLauncher,
} from "./install/desktopLauncher.js";
import {
  codexGuiSteps,
  codexHasCognigyPlugin,
  installCodex,
  uninstallCodex,
  updateCodex,
} from "./install/codex.js";
import { existsSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { runNpm } from "./install/npmRunner.js";
import { PACKAGE_VERSION } from "./config.js";
import { ENVS_COMMAND } from "./environmentsFile.js";
import { runEnvs, terminalEnvsIo } from "./envs.js";
import {
  ask,
  askHidden,
  bold,
  cyan,
  dim,
  green,
  isMainModule,
  PromptEscaped,
  yellow,
} from "./utils/cli.js";

const PKG = "@cognigy/plugin-engine";

const DEFAULT_BASE_URL = "https://api-trial.cognigy.ai";

const RULE = "═".repeat(60);

type Client =
  "claude-code" | "claude-desktop" | "codex" | "antigravity" | "other-hosts";
// "other-hosts" is last on purpose: it is the catch-all for clients we do not
// wire, so it reads as the fallback at the bottom of the menu.
const ALL_CLIENTS: Client[] = [
  "claude-code",
  "claude-desktop",
  "codex",
  "antigravity",
  "other-hosts",
];
const CLIENT_LABELS: Record<Client, string> = {
  // Post-Apr-2026 Desktop redesign: the standalone CLI and Desktop's "Code" tab
  // share ~/.claude, so one Claude-Code install serves both. "Claude Desktop"
  // here means the separate Chat connector wired into claude_desktop_config.json.
  "claude-code": "Claude Code (CLI + Desktop 'Code' tab)",
  "claude-desktop": "Claude Desktop chat (standalone connector)",
  // OpenAI merged Codex into the ChatGPT desktop app (July 2026); one
  // ~/.codex/config.toml serves that app, the CLI, and the IDE extension.
  codex: "ChatGPT + Codex (CLI + IDE)",
  // The IDE, the `agy` CLI and the SDK all read ~/.gemini/config, so one install
  // serves every Antigravity surface.
  antigravity: "Antigravity (IDE + agy CLI)",
  "other-hosts": "Other hosts (VS Code, Kiro, …) — saves credentials only",
};

interface Flags {
  clients: Client[];
  /** --client values that are not (or no longer) valid targets — kept, not
   * silently dropped, so callers can refuse to act on them. */
  invalidClients: string[];
  apiBaseUrl?: string;
  apiKey?: string;
  /** --allow-plaintext: where no credential store works, save the key in a
   * file unencrypted without asking. */
  allowPlaintext: boolean;
}

function isClient(v: string): v is Client {
  return (ALL_CLIENTS as string[]).includes(v);
}

export function parseFlags(argv: string[]): Flags {
  const flags: Flags = {
    clients: [],
    invalidClients: [],
    allowPlaintext: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const take = () => argv[++i];
    const addClient = (v: string | undefined) => {
      // An empty value (`--client=$UNSET`, or a trailing `--client`) must be
      // rejected too: silently ignoring it leaves the selection empty, and on
      // uninstall an empty selection means "every client".
      if (!v) v = "(empty)";
      if (isClient(v)) {
        if (!flags.clients.includes(v)) flags.clients.push(v);
      } else if (!flags.invalidClients.includes(v)) {
        flags.invalidClients.push(v);
      }
    };
    if (arg === "--api-base-url") flags.apiBaseUrl = take();
    else if (arg.startsWith("--api-base-url="))
      flags.apiBaseUrl = arg.slice("--api-base-url=".length);
    else if (arg === "--api-key") flags.apiKey = take();
    else if (arg.startsWith("--api-key="))
      flags.apiKey = arg.slice("--api-key=".length);
    else if (arg === "--allow-plaintext") flags.allowPlaintext = true;
    else if (arg === "--client") addClient(take());
    else if (arg.startsWith("--client="))
      addClient(arg.slice("--client=".length));
  }
  return flags;
}

/**
 * Exit loudly on unknown or empty --client values. Ignoring them is unsafe on
 * uninstall: `uninstall --client gemini --yes` (a retired target) or
 * `uninstall --client= --yes` would leave the selection empty, fall through to
 * the no-filter default, and remove the plugin from every client the user
 * meant to keep.
 */
function rejectInvalidClients(invalid: string[]): void {
  if (invalid.length === 0) return;
  process.stderr.write(
    `Unknown --client value(s): ${invalid.join(", ")}. Valid values: ${ALL_CLIENTS.join(", ")}.\n` +
      (invalid.includes("gemini")
        ? "  Gemini CLI support was removed: https://github.com/Cognigy/cognigy-plugin/blob/main/docs/install/gemini-cli.md\n" +
          "  Remove an installed extension with: gemini extensions uninstall cognigy\n"
        : ""),
  );
  process.exit(1);
}

/** Which clients look installed — used to pre-select the interactive menu. */
export function detectClients(): Record<Client, boolean> {
  return {
    "claude-code": detectClaudePath() !== null,
    "claude-desktop": existsSync(dirname(resolveDesktopConfigPath())),
    // Config-dir probe as well as PATH: the IDE extension / ChatGPT desktop
    // app share ~/.codex without necessarily exposing the CLI.
    codex:
      detectOnPath("codex") !== null || existsSync(join(homedir(), ".codex")),
    antigravity: detectAntigravity(),
    // Never auto-detected, so it is never pre-checked: it wires no client, it
    // only saves credentials, and that must stay an explicit choice.
    // Claude-only users keep the Claude Code path with nothing of ours on disk.
    "other-hosts": false,
  };
}

/** Parse a comma/space-separated menu answer like "1,2" into client keys. */
export function parseClientSelection(answer: string, menu: Client[]): Client[] {
  const picked: Client[] = [];
  for (const tok of answer.split(/[\s,]+/).filter(Boolean)) {
    const n = Number(tok);
    const client = Number.isInteger(n) ? menu[n - 1] : undefined;
    if (client && !picked.includes(client)) picked.push(client);
  }
  return picked;
}

/**
 * Interactive checkbox list: ↑/↓ (or j/k) move, Space toggles, Enter confirms
 * (requires at least one selection), Ctrl-C cancels. `extra` adds one more key
 * that leaves the list and resolves to null. Redraws in place via ANSI cursor
 * moves. Requires a raw-mode TTY — callers fall back otherwise.
 */
function checkboxSelect(
  items: { label: string; checked: boolean }[],
  extra?: { key: string; hint: string },
): Promise<number[] | null> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const state = items.map((it) => it.checked);
    let cursor = 0;
    // Lines we own and redraw: one per item + one help line.
    const rows = items.length + 1;

    const render = (first: boolean) => {
      if (!first) process.stdout.write(`\x1b[${rows}A`);
      items.forEach((it, i) => {
        const pointer = i === cursor ? cyan("❯") : " ";
        const box = state[i] ? green("[x]") : "[ ]";
        process.stdout.write(`\x1b[2K\r ${pointer} ${box} ${it.label}\n`);
      });
      const help = "   ↑/↓ move · Space check/uncheck · Enter confirm";
      process.stdout.write(
        `\x1b[2K\r${dim(extra ? `${help} · ${extra.key} ${extra.hint}` : help)}\n`,
      );
    };

    const cleanup = () => {
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
    };

    const onData = (chunk: string) => {
      if (chunk === "\x03") {
        cleanup();
        reject(new Error("cancelled"));
        return;
      }
      if (chunk === "\r" || chunk === "\n") {
        const picked = state
          .map((on, i) => (on ? i : -1))
          .filter((i) => i >= 0);
        if (picked.length === 0) return; // require at least one
        cleanup();
        process.stdout.write("\n");
        resolve(picked);
        return;
      }
      if (extra && chunk.toLowerCase() === extra.key) {
        cleanup();
        process.stdout.write("\n");
        resolve(null);
        return;
      }
      if (chunk === " ") {
        state[cursor] = !state[cursor];
        render(false);
        return;
      }
      if (chunk === "\x1b[A" || chunk === "\x1bOA" || chunk === "k") {
        cursor = (cursor - 1 + items.length) % items.length;
        render(false);
        return;
      }
      if (chunk === "\x1b[B" || chunk === "\x1bOB" || chunk === "j") {
        cursor = (cursor + 1) % items.length;
        render(false);
        return;
      }
    };

    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    render(true);
    stdin.on("data", onData);
  });
}

/** The clients to install into, or "environments" to only open that menu. */
async function chooseClients(): Promise<Client[] | "environments"> {
  const detected = detectClients();
  const menu = ALL_CLIENTS;
  process.stdout.write(
    bold("Where should the NiCE Cognigy plugin be installed?\n"),
  );

  // Non-TTY (rare in interactive mode): fall back to a numbered text prompt.
  if (!process.stdin.isTTY) {
    menu.forEach((c, i) => {
      const mark = detected[c] ? green(" (detected)") : "";
      process.stdout.write(
        `  ${cyan(String(i + 1))}) ${CLIENT_LABELS[c]}${mark}\n`,
      );
    });
    const defaults = menu.filter((c) => detected[c]);
    const defaultLabel = defaults.length
      ? defaults.map((c) => menu.indexOf(c) + 1).join(",")
      : "1";
    const answer = await ask(
      `Select (comma-separated numbers) [${defaultLabel}]: `,
    );
    const chosen = answer
      ? parseClientSelection(answer, menu)
      : defaults.length
        ? defaults
        : [menu[0]];
    return chosen.length ? chosen : [menu[0]];
  }

  const items = menu.map((c) => ({
    label: `${CLIENT_LABELS[c]}${detected[c] ? green(" (detected)") : ""}`,
    checked: detected[c],
  }));
  const picked = await checkboxSelect(items, {
    key: "e",
    // Keeps the help line under 80 columns: a wrapped line breaks the redraw.
    hint: "skip to environments",
  });
  return picked ? picked.map((i) => menu[i]) : "environments";
}

function runInstall(
  client: Client,
  creds: UserConfigFile,
  save: SaveOptions,
): void {
  if (client === "other-hosts") {
    // Nothing to wire: these hosts either install the plugin themselves (VS
    // Code reads our Claude-format manifest) or take a hand-written MCP entry.
    // What they cannot do is supply credentials — `userConfig` is Claude-only,
    // so they pass "${user_config.*}" through untouched. The engine treats such
    // placeholders as unset and falls back to the saved credentials.
    const saved = saveCredentials(creds, save);
    process.stdout.write(
      green("\n✓ Other hosts") +
        `: credentials saved ` +
        dim(`(${saved.summary})`) +
        ".\n" +
        "  Any host that starts the engine now picks these up automatically.\n\n" +
        `  ${bold("VS Code / Copilot")} — install the plugin, then restart:\n` +
        `      ${cyan("1.")} Set ${bold('"chat.plugins.enabled": true')} in settings.json.\n` +
        `      ${cyan("2.")} Add ${bold('"chat.plugins.marketplaces": ["Cognigy/cognigy-plugin"]')}.\n` +
        `      ${cyan("3.")} Extensions view → search ${bold("@agentPlugins")} → install ${bold("cognigy")}.\n` +
        dim(
          "  You get tools, skills, and agents. Leave the credential fields alone —\n" +
            "  VS Code has no prompt for them; this file covers it.\n",
        ),
    );
    // The manifest's `npx` is resolved from PATH, and some hosts have been seen
    // to start it with a PATH that excludes a node installed via nvm/fnm/volta
    // (their bin dir is added by the shell profile, which a GUI-launched app
    // need not have sourced). Not reproducible on demand — printed as
    // conditional troubleshooting, not as a known defect.
    process.stdout.write(
      "\n" +
        yellow(bold("  If the server fails with 'npx: command not found':")) +
        "\n" +
        `    ${cyan("•")} Your node is probably from nvm/fnm/volta, whose bin dir the host may not have on PATH.\n` +
        `    ${cyan("•")} Quit the host completely and relaunch it from a terminal, or\n` +
        `    ${cyan("•")} point the MCP entry at an absolute path — find it with ${dim(process.platform === "win32" ? "where npx" : "which npx")}.\n`,
    );
    return;
  }
  if (client === "claude-code") {
    const res = installClaudeCode(creds, save);
    if (res.method === "cli") {
      process.stdout.write(
        green(bold("\n✅ Claude Code — all set.")) +
          " Plugin installed via the claude CLI " +
          dim("(key stored in keychain)") +
          ".\n  Just restart Claude Code (or /reload-plugins) — you get " +
          green("tools, skills, and agents") +
          ". No further steps.\n" +
          dim(
            "  This install is shared with the Claude Desktop 'Code' tab.\n" +
              `  To get future fixes automatically, enable auto-update once:\n    ${autoUpdateHint()}\n`,
          ),
      );
    } else {
      // No `claude` CLI on PATH. This is the Desktop-only case: `/plugin`
      // commands only work inside a *terminal* Claude Code session, NOT the
      // Desktop "Code" tab — there, plugins install via the GUI plugin browser.
      process.stdout.write(
        green("\n✓ Claude Code") +
          `: 'claude' CLI not found — credentials saved ${dim(`(${res.credentials})`)}.\n` +
          "  Finish in whichever Claude Code you use:\n\n" +
          `  ${bold("• Terminal Claude Code")} — paste these in a session:\n` +
          (res.commands ?? []).map((c) => cyan(`      ${c}`)).join("\n") +
          "\n\n" +
          `  ${bold("• Claude Desktop → 'Code' tab")} — use the plugin browser:\n` +
          `      ${cyan("1.")} Click ${bold("+")} near the prompt → ${bold("Plugins")} → ${bold("Add plugin")}.\n` +
          `      ${cyan("2.")} Add the marketplace ${bold("Cognigy/cognigy-plugin")}, then install the ${bold("Cognigy")} plugin.\n`,
      );
    }
    // Windows: a normal Claude Code restart often isn't enough — the old
    // process lingers and the plugin won't load. Users must fully kill it or
    // reboot before the tools/skills/agents appear.
    if (process.platform === "win32") {
      process.stdout.write(
        "\n" +
          cyan(bold("  Windows — finish applying the plugin:\n")) +
          `    ${cyan("•")} ${bold("Fully quit")} Claude Code — end every ${bold("Claude")} process in ${bold("Task Manager")} (a normal close can leave it running), then reopen it.\n` +
          `    ${cyan("•")} If the tools/skills/agents still don't appear, ${bold("restart your machine")}.\n`,
      );
    }
    return;
  }
  if (client === "codex") {
    const res = installCodex(creds, save);
    if (res.method === "cli" && res.installedPlugin) {
      process.stdout.write(
        green(bold("\n✅ ChatGPT + Codex — all set.")) +
          ` Plugin installed; credentials saved ${dim(`(${res.credentials})`)}.\n` +
          dim(
            "  (one install serves the ChatGPT desktop app, the Codex CLI, and the IDE extension)\n",
          ) +
          `  Start a ${bold("new thread")} — you get ${green("tools and skills")}.\n` +
          dim(
            "  Codex loads plugins at session start, so an open thread won't see them.\n",
          ),
      );
    } else {
      // Either no `codex` on PATH, or a CLI step failed. The creds file is
      // written either way, so the remaining work is entirely in-app.
      process.stdout.write(
        green("\n✓ ChatGPT + Codex") +
          `: credentials saved ${dim(`(${res.credentials})`)}.\n` +
          "  Finish in the ChatGPT app:\n\n" +
          (res.guiSteps ?? codexGuiSteps())
            .map((step, i) => `    ${cyan(`${i + 1}.`)} ${step}\n`)
            .join("") +
          "\n" +
          `    ${cyan("5.")} Start a ${bold("new thread")}.\n` +
          dim(
            "  Or, in a Codex session: /plugins → install cognigy from cognigy-plugin.\n",
          ),
      );
    }
    if (process.platform === "win32") {
      process.stdout.write(
        "\n" +
          cyan(bold("  Windows — finish applying:\n")) +
          `    ${cyan("•")} ${bold("Fully quit")} the ChatGPT desktop app / Codex IDE extension (end lingering processes in ${bold("Task Manager")}), then reopen.\n`,
      );
    }
    return;
  }
  if (client === "antigravity") {
    const res = installAntigravity(creds, save);
    process.stdout.write(
      green(bold("\n✅ Antigravity — all set.")) +
        ` Plugin installed to ${res.pluginDir}\n` +
        `  ${green(String(res.skills.length))} skills · ${green(String(res.agents.length))} agents · ` +
        green("2") +
        " MCP servers\n" +
        dim(`  ${res.credentials}; nothing in any mcp_config.json.\n`) +
        "  Restart Antigravity — the IDE and the " +
        bold("agy") +
        " CLI share this config, so you get " +
        green("tools, skills, and agents") +
        " in both.\n" +
        dim(
          "  The engine auto-updates on every launch; run `cognigy-setup update` to re-stage skills and agents.\n",
        ),
    );
    if (res.removedLegacyServer) {
      process.stdout.write(
        dim(
          "  Removed an older 'cognigy' entry from the global mcp_config.json so only one engine boots.\n",
        ),
      );
    }
    if (res.skills.length === 0) {
      // Only possible from a broken/partial package — the assets ship in dist.
      process.stdout.write(
        yellow(
          "  ⚠ No skills found in this engine build; tools will work but workflow guidance won't load.\n",
        ),
      );
    }
    return;
  }
  // claude-desktop
  const res = installClaudeDesktop(creds, resolveDesktopConfigPath(), save);
  process.stdout.write(
    green("\n✓ Claude Desktop") +
      `: 'Cognigy' connector added to ${res.configPath}\n` +
      dim(`  (${res.keyLocation})\n`) +
      (res.backupPath
        ? dim(`  (backed up existing config to ${res.backupPath})\n`)
        : "") +
      "  Restart Claude Desktop — the 'Cognigy' connector gives you the " +
      bold("tools") +
      ".\n",
  );
  // Windows Desktop needs a firmer restart + a tool-refresh nudge, else the
  // connector either doesn't appear or appears with no tools loaded.
  if (process.platform === "win32") {
    process.stdout.write(
      "\n" +
        cyan(bold("  Windows — make the connector appear:\n")) +
        `    ${cyan("•")} If this run hit a permissions error, re-run it in a terminal opened ${bold("as Administrator")}.\n` +
        `    ${cyan("•")} ${bold("Fully quit")} Claude Desktop from the system tray (closing the window leaves it running), then reopen it.\n` +
        `    ${cyan("•")} Confirm the ${bold("Cognigy")} connector shows under Settings → Connectors.\n` +
        `    ${cyan("•")} Then ${bold("disable it and re-enable it once")} to force a tool refresh.\n`,
    );
  }
  // A loud, unmissable block: on Desktop chat, skills + agents come ONLY from
  // these manual in-app steps. Without them the user has tools and nothing else.
  process.stdout.write(
    "\n" +
      yellow(RULE) +
      "\n" +
      yellow(bold("  ⚠️  ONE MORE STEP — CLAUDE DESKTOP CHAT ONLY  ⚠️")) +
      "\n" +
      yellow(RULE) +
      "\n" +
      bold("  You are NOT done yet.") +
      " The connector gives you tools only.\n" +
      "  " +
      bold(yellow("SKILLS & AGENTS install ONLY via these in-app steps")) +
      " —\n  do them now, in Claude Desktop:\n\n" +
      `    ${cyan("1.")} In chat, go ${bold("Customize")} → ${bold("Plugins")} → ${bold("Add")} → ${bold("Add marketplace")}.\n` +
      `    ${cyan("2.")} In the URL field enter ${bold("Cognigy/cognigy-plugin")}, select the result, click ${bold("Sync")}.\n` +
      `    ${cyan("3.")} The ${bold("cognigy-plugin")} marketplace is now added.\n` +
      `    ${cyan("4.")} Install the ${bold("Cognigy")} plugin by clicking ${bold("+")}.\n` +
      `    ${cyan("5.")} On the local-MCP warning, click ${bold("Continue")}.\n\n` +
      dim(
        "  Leave the plugin's own 'platform' connector unconnected — the\n" +
          "  'Cognigy' connector already serves the tools.\n",
      ) +
      yellow(RULE) +
      "\n",
  );
}

/** Latest published engine version from npm, or null (offline / npm missing). */
function npmLatestVersion(): string | null {
  try {
    const res = runNpm(["view", `${PKG}@latest`, "version"], {
      capture: true,
      timeout: 15000,
    });
    if (res.status !== 0 || !res.stdout) return null;
    return res.stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Refresh the global `cognigy-envs` an earlier setup (1.24.x) installed, so it
 * matches this engine. Setup no longer adds one: users open the menu with
 * ENVS_COMMAND, which needs no install. Never fatal.
 */
function refreshEnvsCommand(version: string = PACKAGE_VERSION): void {
  process.stdout.write(dim("\nUpdating the cognigy-envs command…\n"));
  const res = runNpm(["install", "-g", `${PKG}@${version}`], {
    capture: true,
    timeout: 180_000,
  });
  if (res.status === 0) {
    process.stdout.write(green("✓ cognigy-envs") + ": updated.\n");
  } else {
    process.stdout.write(
      envsTip("could not be updated. To open the menu, run:"),
    );
  }
}

/**
 * Whether an earlier setup put this package in the global npm prefix. Ask npm,
 * not PATH: under npx the package's own bins are on PATH for the run.
 */
function envsCommandInstalled(): boolean {
  return (
    runNpm(["ls", "-g", "--depth=0", PKG], { capture: true, timeout: 30_000 })
      .status === 0
  );
}

function envsTip(
  lead = "Working with several Cognigy environments? Run:",
): string {
  return (
    yellow("• cognigy-envs") + `: ${lead}\n` + cyan(`    ${ENVS_COMMAND}\n`)
  );
}

export interface OfferEnvironmentsIo {
  ask(question: string): Promise<string>;
  write(text: string): void;
  /** Opens the cognigy-envs menu; resolves to its exit code. */
  openMenu(): Promise<number>;
}

const terminalOfferIo: OfferEnvironmentsIo = {
  ask,
  write: (text) => process.stdout.write(text),
  openMenu: () => runEnvs(terminalEnvsIo()),
};

/**
 * Offer the cognigy-envs menu at the end of an interactive install (Enter means
 * no), so someone with several tenants adds them in the same terminal, before
 * the client restart the installer asks for anyway. A no shows the npx line
 * for later. Never fatal: the install is already done.
 */
export async function offerEnvironments(
  io: OfferEnvironmentsIo = terminalOfferIo,
): Promise<void> {
  const answer = (
    await io.ask(
      "\nAdd more Cognigy environments now, e.g. a trial or a customer tenant? [y/N] ",
    )
  )
    .trim()
    .toLowerCase();
  if (answer !== "y" && answer !== "yes") {
    io.write(envsTip("To add environments later, run:"));
    return;
  }
  await openEnvironmentsMenu(io);
}

/**
 * Open the cognigy-envs menu from the installer: after "Add more Cognigy
 * environments now?", or straight from the client list with `e`. A failed or
 * cancelled menu prints how to open it again; it never throws.
 */
export async function openEnvironmentsMenu(
  io: Pick<OfferEnvironmentsIo, "write" | "openMenu"> = terminalOfferIo,
): Promise<void> {
  let code: number;
  try {
    code = await io.openMenu();
  } catch (error) {
    // Esc or Ctrl-C at the rename prompt shown before the menu: nothing saved.
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof PromptEscaped || message === "cancelled") {
      io.write("Nothing changed.\n");
      return;
    }
    io.write(`${message}\n`);
    code = 1;
  }
  if (code !== 0) io.write(envsTip("To open the menu again, run:"));
}

/** `status` — report what's installed on each surface + the latest available. */
function runStatus(): void {
  const latest = npmLatestVersion();
  const cliPath = detectClaudePath();
  const desktopEngine = installedDesktopEngineVersion();
  const desktopWired = desktopHasCognigyEntry();

  process.stdout.write(bold(cyan("\nNiCE Cognigy Plugin — status\n\n")));
  process.stdout.write(
    `  Latest engine on npm: ${latest ? green(latest) : yellow("unknown (offline?)")}\n`,
  );
  process.stdout.write(
    `  Claude Code CLI:      ${cliPath ? green("found") + dim(` (${cliPath})`) : yellow("not on PATH")}\n`,
  );
  if (cliPath) {
    process.stdout.write(
      dim(
        "    Plugin version is managed by Claude Code — see `/plugin` → cognigy-plugin.\n",
      ),
    );
  }
  process.stdout.write(
    `  Claude Desktop chat:  ${desktopWired ? green("connector wired") : dim("not wired")}` +
      (desktopEngine ? dim(` · engine ${desktopEngine}`) : "") +
      "\n",
  );
  // Desktop's connector has its own key, apart from the saved credentials.
  const desktopCredentials = desktopWired ? describeDesktopCredentials() : null;
  if (desktopCredentials) {
    process.stdout.write(`    ${credentialsColor(desktopCredentials)}\n`);
  }
  if (desktopEngine && latest && desktopEngine !== latest) {
    process.stdout.write(
      yellow(
        `    Desktop engine ${desktopEngine} < ${latest} — it auto-updates on the next Desktop restart.\n`,
      ),
    );
  }
  const agPlugin = antigravityHasPlugin();
  const agVersion = installedPluginVersion();
  process.stdout.write(
    `  Antigravity:          ${agPlugin ? green("plugin installed") : dim("not installed")}` +
      (agVersion ? dim(` · v${agVersion}`) : "") +
      "\n",
  );
  if (agVersion && latest && agVersion !== latest) {
    process.stdout.write(
      yellow(
        `    Antigravity plugin ${agVersion} < ${latest} — run \`cognigy-setup update\` to re-stage skills and agents.\n`,
      ),
    );
  }
  process.stdout.write(
    `  ChatGPT + Codex:      ${codexHasCognigyPlugin() ? green("plugin installed") : dim("not installed")}\n`,
  );
  // What ~/.cognigy-plugin/config.json leads to: every client but Desktop.
  const credentials = describeSharedCredentials();
  process.stdout.write(
    `  Saved credentials:    ${credentials ? credentialsColor(credentials) : dim("none")}\n`,
  );
  process.stdout.write("\n");
}

function credentialsColor(description: string): string {
  return description.includes("unencrypted")
    ? yellow(description)
    : green(description);
}

/**
 * `update` also moves a key that an earlier version wrote unencrypted (into
 * ~/.cognigy-plugin/config.json, or into Claude Desktop's config) to the
 * credential store. Here and not at engine start: the files are shared with
 * engines pinned to older versions, which cannot follow the reference left
 * behind, and `update` is where the user brings those clients forward.
 *
 * `notUpdated` names the clients this run could not bring forward. They may
 * still read config.json with such an engine, so its key moves only after a
 * yes.
 */
async function moveUnencryptedKeys(notUpdated: string[]): Promise<void> {
  const desktopConfig = resolveDesktopConfigPath();
  if (scrubDesktopBackup(desktopConfig)) {
    process.stdout.write(
      green("✓ API key") + `: removed from the backup ${desktopConfig}.bak.\n`,
    );
  }
  const inSharedFile = configFileHasPlainKey();
  if (!inSharedFile && !desktopConfigHasPlainKey(desktopConfig)) return;
  const probe = probeSecretStore();
  if (!probe.ok) {
    // The engine's reminder to run this update would not help either.
    keepConfigFileKey();
    process.stdout.write(
      yellow("• API key") +
        `: stays unencrypted on disk — no credential store is available (${probe.reason}).\n`,
    );
    return;
  }
  // Desktop and Antigravity run the engine the launcher keeps under
  // ~/.cognigy-plugin. Bring it forward first, or its next offline start would
  // meet a reference it does not understand.
  if (installedDesktopEngineVersion() && !refreshLauncherEngine()) {
    process.stdout.write(
      yellow("• API key") +
        ": not moved to the credential store — the engine could not be updated first (offline?).\n" +
        dim("  Run the update again when you are online.\n"),
    );
    return;
  }
  const moveShared =
    inSharedFile &&
    (notUpdated.length === 0 ||
      (await confirmMoveSharedKey(notUpdated, probe.store.label)));
  const results = [
    moveShared ? moveConfigFileKey({ store: probe.store }) : null,
    moveDesktopConfigKey(desktopConfig, { store: probe.store }),
  ].filter((r): r is MoveResult => r !== null);
  for (const result of results) {
    process.stdout.write(
      result.moved
        ? green("✓ API key") +
            `: moved out of ${result.file} into the ${result.detail}.\n`
        : yellow("• API key") +
            `: stays unencrypted in ${result.file} (${result.detail}).\n`,
    );
  }
  if (results.some((r) => r.moved)) {
    process.stdout.write(
      dim(
        "  Restart your AI clients. A plugin engine from before this change, or a fork\n" +
          "  of the plugin, cannot read the key there: update the plugin in that client.\n",
      ),
    );
  }
}

/**
 * Ask before the key leaves config.json while a client that may read that
 * file was not updated. Without a terminal the key stays where it is.
 */
async function confirmMoveSharedKey(
  notUpdated: string[],
  storeLabel: string,
): Promise<boolean> {
  const clients = notUpdated.join(" and ");
  const verb = notUpdated.length === 1 ? "was" : "were";
  if (!process.stdin.isTTY) {
    process.stdout.write(
      yellow("• API key") +
        `: stays unencrypted in ${USER_CONFIG_FILE} — ${clients} ${verb} not updated in this run.\n` +
        dim(
          "  Update the plugin there, then run this update in a terminal to move the key.\n",
        ),
    );
    return false;
  }
  process.stdout.write(
    yellow(`\n! ${clients} ${verb} not updated in this run.\n`) +
      `  The API key in ${USER_CONFIG_FILE} can move to the ${storeLabel}.\n` +
      "  A plugin from before this release cannot read it there: a client that\n" +
      "  still runs one loses its key until you update the plugin in that client.\n",
  );
  const answer = await ask("Move the API key now? [y/N]: ");
  if (/^y(es)?$/i.test(answer)) return true;
  process.stdout.write(
    yellow("• API key") +
      `: stays unencrypted in ${USER_CONFIG_FILE}. Run the update again to move it.\n`,
  );
  return false;
}

/** `update` — pull the latest plugin (Claude Code); Desktop auto-updates. */
async function runUpdate(): Promise<void> {
  process.stdout.write(bold(cyan("\nUpdating NiCE Cognigy Plugin\n\n")));
  // Clients that may still run an older engine after this update.
  const notUpdated: string[] = [];
  const res = updateClaudeCode();
  if (res.method === "cli") {
    process.stdout.write(
      green("✓ Claude Code") +
        ": plugin updated. Restart Claude Code (or /reload-plugins) to apply.\n",
    );
  } else {
    process.stdout.write(
      yellow("• Claude Code") +
        ": 'claude' CLI not found. To update, run in a session:\n" +
        (res.commands ?? []).map((c) => cyan(`    ${c}`)).join("\n") +
        "\n",
    );
    notUpdated.push("Claude Code");
  }
  // The launcher lives outside the versioned engine dir, so it is the one file
  // an engine bump cannot refresh. Rewrite it — but only where one already
  // exists, so this never creates a launcher on a machine using neither client.
  if (existsSync(DESKTOP_LAUNCHER_FILE)) writeDesktopLauncher();
  // Refresh the global cognigy-envs only where an earlier setup put one.
  // "latest": the global install also adds cognigy-setup, and running that old
  // copy's update must not just reinstall its own version.
  if (envsCommandInstalled()) refreshEnvsCommand("latest");
  process.stdout.write(
    dim(
      "• Claude Desktop chat connector auto-updates its engine on every restart — nothing to do.\n",
    ),
  );
  // Codex auto-upgrades git marketplaces on plugin startup, so this is only a
  // "don't wait for the next app start" nudge. Only touch it when the plugin
  // is actually installed, so `plugin add` can't register a plugin for someone
  // who never wanted one.
  if (codexHasCognigyPlugin()) {
    const cx = updateCodex();
    if (!(cx.refreshed && cx.reinstalled)) notUpdated.push("ChatGPT + Codex");
    if (cx.method === "fallback") {
      // No CLI to drive, and nothing to do: Codex refreshes the marketplace
      // itself at the next start. Printing `codex ...` here would be useless
      // advice for someone who demonstrably has no `codex`.
      process.stdout.write(
        dim(
          "• ChatGPT + Codex: 'codex' CLI not found — restart the app instead; it refreshes plugins itself on startup.\n",
        ),
      );
    } else if (cx.refreshed && cx.reinstalled) {
      process.stdout.write(
        green("✓ ChatGPT + Codex") +
          ": marketplace refreshed and plugin re-installed. Restart the app (or start a new thread) to apply.\n" +
          dim(
            "  (Codex would have picked this up on its own at the next app start.)\n",
          ),
      );
    } else if (cx.reinstalled) {
      // `plugin add` re-installed from a snapshot the upgrade failed to move,
      // so this may well be the version already installed. Don't call it a
      // refresh.
      process.stdout.write(
        yellow("• ChatGPT + Codex") +
          ": plugin re-installed, but refreshing the marketplace failed — you may still be on the previous version.\n" +
          dim(
            "  Codex retries the refresh on its own at the next app start.\n",
          ),
      );
    } else {
      process.stdout.write(
        yellow("• ChatGPT + Codex") +
          ": update failed — run it by hand:\n" +
          cyan("    codex plugin marketplace upgrade\n") +
          cyan("    codex plugin add cognigy@cognigy-plugin\n"),
      );
    }
  } else {
    process.stdout.write(
      dim("• ChatGPT + Codex: plugin not installed — nothing to update.\n"),
    );
  }
  // Antigravity's engine auto-updates via the launcher, but the plugin's skills
  // and agents are plain files — only a re-stage picks up a newer engine's copy.
  if (antigravityHasPlugin()) {
    const ag = updateAntigravity();
    process.stdout.write(
      green("✓ Antigravity") +
        `: plugin re-synced (${ag.skills.length} skills, ${ag.agents.length} agents). Restart Antigravity to apply.\n` +
        dim(
          "  (From now on the launcher does this itself on the first launch after a release.)\n",
        ),
    );
  } else {
    process.stdout.write(
      dim("• Antigravity: plugin not installed — nothing to update.\n"),
    );
  }
  // Last, so the clients above are on the current engine where that worked.
  await moveUnencryptedKeys(notUpdated);
  process.stdout.write("\n");
}

/**
 * `uninstall` — remove the plugin + connector. `--client` narrows it to one or
 * more clients (default: all, matching `install`'s flag). `--purge` also drops
 * ~/.cognigy-plugin, which is shared by every client, so it runs independently
 * of which clients were selected.
 */
async function runUninstall(argv: string[]): Promise<void> {
  const purge = argv.includes("--purge");
  const assumeYes = argv.includes("--yes") || argv.includes("-y");
  const flags = parseFlags(argv);
  rejectInvalidClients(flags.invalidClients);
  const selected = flags.clients;
  const targets = selected.length > 0 ? selected : [...ALL_CLIENTS];
  const wants = (client: Client) => targets.includes(client);

  process.stdout.write(bold(cyan("\nUninstalling NiCE Cognigy Plugin\n\n")));
  // ~/.cognigy-plugin holds the credentials the engine falls back to for every
  // client — purging it while leaving other clients wired breaks them.
  if (purge && selected.length > 0) {
    process.stdout.write(
      yellow(
        "! --purge deletes ~/.cognigy-plugin, which every client shares.\n" +
          "  Clients you are keeping will lose their credentials.\n\n",
      ),
    );
  }
  if (!assumeYes) {
    // Never delete without an explicit yes. Non-interactive (piped/CI) has no
    // way to answer the prompt, so require --yes there rather than proceeding.
    if (!process.stdin.isTTY) {
      process.stderr.write(
        "Refusing to uninstall non-interactively. Re-run with --yes (add --purge to also delete ~/.cognigy-plugin and the saved API keys).\n",
      );
      process.exit(1);
    }
    const ans = await ask(
      `Remove the Cognigy plugin/connector from ${targets.map((c) => CLIENT_LABELS[c]).join(", ")}${purge ? ", and delete ~/.cognigy-plugin and the saved API keys" : ""}? [y/N]: `,
    );
    if (!/^y(es)?$/i.test(ans)) {
      process.stdout.write("Aborted.\n");
      return;
    }
  }

  if (wants("claude-code")) runUninstallClaudeCode();
  const desktopKey: KeyRemoval = wants("claude-desktop")
    ? runUninstallClaudeDesktop(purge)
    : "absent";
  if (wants("codex")) runUninstallCodex();
  if (wants("antigravity")) runUninstallAntigravity();
  if (wants("other-hosts")) runUninstallOtherHosts(purge);

  if (purge) {
    // The API keys are not in that directory (except on Windows, where the
    // encrypted file is): remove them from the credential store as well.
    // Desktop's key normally left with its connector above; this also finds
    // one whose connector was removed by hand.
    const keys = [
      deleteStoredApiKey(SHARED_ENTRY),
      desktopKey === "removed" ? desktopKey : deleteStoredApiKey(DESKTOP_ENTRY),
    ];
    process.stdout.write(
      purgeUserHome()
        ? green("✓ Removed ~/.cognigy-plugin") + " (credentials + engine).\n"
        : dim("• ~/.cognigy-plugin") + ": nothing to remove.\n",
    );
    if (keys.includes("failed")) {
      process.stdout.write(storedKeyLeftBehind("--purge"));
    } else if (keys.includes("removed")) {
      process.stdout.write(
        green("✓ Removed the API key") + " from the credential store.\n",
      );
    }
  }

  process.stdout.write(
    dim("\nRestart your client(s) to finish removing the plugin.\n\n"),
  );
}

function runUninstallClaudeCode(): void {
  const code = uninstallClaudeCode();
  if (code.method === "cli") {
    const parts = [
      code.removedPlugin ? "plugin" : null,
      code.removedMarketplace ? "marketplace" : null,
    ].filter(Boolean);
    process.stdout.write(
      parts.length
        ? green("✓ Claude Code") + `: removed ${parts.join(" + ")}.\n`
        : dim("• Claude Code") +
            ": nothing to remove (plugin/marketplace not installed via the CLI).\n",
    );
  } else {
    process.stdout.write(
      yellow("• Claude Code") +
        ": 'claude' CLI not found. Remove by hand in a session:\n" +
        (code.commands ?? []).map((c) => cyan(`    ${c}`)).join("\n") +
        "\n",
    );
  }
}

/**
 * A key the credential store did not let go of (locked, or not answering).
 * The uninstall must not read as complete then.
 */
function storedKeyLeftBehind(flag: string): string {
  return (
    yellow("! The API key") +
    ": could not be removed from the credential store, so it may still be there.\n" +
    "  Unlock the store, then run:\n" +
    cyan(`    npx -y -p ${PKG}@latest cognigy-setup uninstall ${flag} --yes\n`)
  );
}

/** Returns what happened to the connector's key in the credential store. */
function runUninstallClaudeDesktop(purge: boolean): KeyRemoval {
  // Purge is handled globally by the caller — never per-client.
  const desk = uninstallClaudeDesktop(resolveDesktopConfigPath(), false);
  process.stdout.write(
    (desk.removedEntry ? green("✓ Claude Desktop") : dim("• Claude Desktop")) +
      `: ${desk.removedEntry ? "connector removed from" : "no connector found in"} ${desk.configPath}\n` +
      (desk.storedKey === "removed"
        ? dim("  its API key was removed from the credential store.\n")
        : "") +
      // The plugin half lives in the claude.ai account + IndexedDB, not a local
      // file, so nothing here can remove it — same reason we can't install it.
      dim("  installed the plugin too? remove it in Customize → Plugins.\n"),
  );
  // With --purge the caller tries once more and reports the outcome.
  if (desk.storedKey === "failed" && !purge) {
    process.stdout.write(storedKeyLeftBehind("--purge"));
  }
  return desk.storedKey;
}

function runUninstallCodex(): void {
  const codex = uninstallCodex();
  if (codex.method === "cli") {
    process.stdout.write(
      (codex.removedPlugin
        ? green("✓ ChatGPT + Codex")
        : dim("• ChatGPT + Codex")) +
        `: ${codex.removedPlugin ? "plugin removed" : "no plugin installed"}` +
        (codex.removedMarketplace ? ", marketplace deregistered" : "") +
        ".\n",
    );
  } else {
    process.stdout.write(
      dim("• ChatGPT + Codex") +
        ": 'codex' CLI not found — remove the plugin in the app\n" +
        dim("  (Plugins in the sidebar → ⋯ on Cognigy → Uninstall).\n"),
    );
  }
}

function runUninstallAntigravity(): void {
  const ag = uninstallAntigravity();
  process.stdout.write(
    (ag.removedPlugin ? green("✓ Antigravity") : dim("• Antigravity")) +
      `: ${ag.removedPlugin ? "plugin removed" : "no plugin found"}` +
      (ag.removedLegacyServer
        ? dim(
            "\n  also cleared an older 'cognigy' entry from the global mcp_config.json",
          )
        : "") +
      "\n",
  );
}

/**
 * The `other-hosts` install wires nothing — it only writes the shared creds
 * file — so there is nothing client-specific to undo. Say so rather than
 * silently doing nothing, and point at `--purge`, which owns that file (it is
 * shared by every client, so removing it can't belong to one target).
 */
function runUninstallOtherHosts(purge: boolean): void {
  process.stdout.write(
    dim("• Other hosts") +
      ": nothing was wired — the install only wrote credentials.\n" +
      (purge
        ? dim("  ~/.cognigy-plugin is removed below.\n")
        : dim(
            "  Re-run with --purge to delete ~/.cognigy-plugin, and uninstall the\n" +
              "  plugin in the host itself (VS Code: Extensions → cognigy).\n",
          )),
  );
}

/**
 * Split argv into a subcommand + the remaining args. The first token is the
 * subcommand only when it's a non-flag positional; a leading flag (e.g.
 * `--client`) keeps the historical `cognigy-setup --client …` form by defaulting
 * to `install`. An unknown non-flag word is returned verbatim so main() can
 * reject it (rather than silently treating a typo as `install`).
 */
export function parseSubcommand(raw: string[]): {
  sub: string;
  rest: string[];
} {
  const first = raw[0];
  if (first && !first.startsWith("-"))
    return { sub: first, rest: raw.slice(1) };
  return { sub: "install", rest: raw };
}

/**
 * The URL for a run without prompts: the flag, else COGNIGY_API_BASE_URL, which
 * a script exports next to the key. Only a key passed as --api-key falls back
 * to the default URL. For a key from the environment that would be a guess:
 * the key may belong to another tenant, and the pair would replace a working
 * one. Null then, which stops the run.
 */
export function scriptedApiBaseUrl(
  flagUrl: string | undefined,
  envUrl: string | undefined,
  keyFromEnv: boolean,
): string | null {
  return flagUrl || envUrl || (keyFromEnv ? null : DEFAULT_BASE_URL);
}

/**
 * Whether installing into this client saves the shared credentials
 * (~/.cognigy-plugin/config.json). Claude Desktop keeps its own, and Claude
 * Code with its CLI saves none: the key goes to Claude Code, which keeps it.
 */
function savesSharedCredentials(client: Client): boolean {
  if (client === "claude-desktop") return false;
  return client !== "claude-code" || detectClaudePath() === null;
}

/** Whether this run saves credentials itself, shared or Claude Desktop's. */
function needsSavedCredentials(clients: Client[]): boolean {
  return clients.some(
    (client) => client === "claude-desktop" || savesSharedCredentials(client),
  );
}

/**
 * No credential store works here: the key can only go into a file,
 * unencrypted. That needs a yes. A script gives it with --allow-plaintext, so
 * without the flag a non-interactive run stops. False means "do not install".
 */
async function confirmPlaintext(
  reason: string,
  clients: Client[],
  interactive: boolean,
): Promise<boolean> {
  const files = [
    clients.some(savesSharedCredentials) ? USER_CONFIG_FILE : null,
    clients.includes("claude-desktop") ? resolveDesktopConfigPath() : null,
  ].filter(Boolean);
  const warning =
    `\n! No credential store is available: ${reason}.\n` +
    `  Without one the API key can only be saved unencrypted, in ${files.join(" and ")}.\n`;
  const alternative =
    "  To keep the key off the disk, set COGNIGY_API_BASE_URL and COGNIGY_API_KEY\n" +
    "  in your AI client's environment instead.\n";
  if (!interactive) {
    process.stderr.write(
      yellow(warning) +
        "  Nothing was installed. Add --allow-plaintext to accept an unencrypted file.\n" +
        alternative,
    );
    process.exit(1);
  }
  process.stdout.write(yellow(warning));
  const answer = await ask("Save the API key unencrypted? [y/N]: ");
  if (/^y(es)?$/i.test(answer.trim())) return true;
  process.stdout.write("Nothing was installed.\n" + dim(alternative));
  return false;
}

async function main(): Promise<void> {
  const raw = process.argv.slice(2).filter((a) => a !== "setup");
  const { sub, rest } = parseSubcommand(raw);
  switch (sub) {
    case "install":
      break;
    case "status":
      return runStatus();
    case "update":
      return runUpdate();
    case "uninstall":
      return runUninstall(rest);
    default:
      process.stderr.write(
        `Unknown command '${sub}'. Use: install | status | update | uninstall.\n`,
      );
      process.exit(1);
  }

  const argv = rest;
  const flags = parseFlags(argv);
  rejectInvalidClients(flags.invalidClients);
  // A script hands the key over in the environment: unlike --api-key, that
  // keeps it out of the shell history and the process list.
  const envApiKey = process.env.COGNIGY_API_KEY?.trim() || undefined;
  const envApiBaseUrl = process.env.COGNIGY_API_BASE_URL?.trim() || undefined;
  const scripted =
    flags.apiKey !== undefined ||
    (flags.clients.length > 0 && envApiKey !== undefined);
  const interactive = process.stdin.isTTY && !scripted;

  let apiBaseUrl = flags.apiBaseUrl;
  // Trimmed: a pasted key often brings a space or a line break along.
  let apiKey = flags.apiKey?.trim() ?? (interactive ? undefined : envApiKey);
  let clients = flags.clients;

  if (flags.apiKey !== undefined) {
    process.stderr.write(
      yellow(
        "! --api-key shows the key in your shell history and in the process list.\n" +
          "  Pass it in the COGNIGY_API_KEY environment variable instead.\n",
      ),
    );
  }

  if (interactive) {
    process.stdout.write(bold(cyan("\n🚀 NiCE Cognigy Plugin Setup\n\n")));
    const choice = await chooseClients();
    if (choice === "environments") {
      // Only the environments menu: no login asked, nothing installed.
      await openEnvironmentsMenu();
      return;
    }
    clients = choice;
    process.stdout.write("\n");
    const urlAnswer = await ask(`Cognigy API base URL [${DEFAULT_BASE_URL}]: `);
    apiBaseUrl = urlAnswer || DEFAULT_BASE_URL;
    apiKey = (await askHidden("Cognigy API key: ")).trim();
  } else {
    if (clients.length === 0) {
      process.stderr.write(
        `No client selected. Pass one or more of: ${ALL_CLIENTS.map(
          (c) => `--client ${c}`,
        ).join(", ")}.\n`,
      );
      process.exit(1);
    }
    const keyFromEnv = flags.apiKey === undefined && Boolean(apiKey);
    const url = scriptedApiBaseUrl(apiBaseUrl, envApiBaseUrl, keyFromEnv);
    if (url === null) {
      process.stderr.write(
        "The API key comes from the COGNIGY_API_KEY environment variable, but there is no URL for it.\n" +
          "Pass --api-base-url, or set COGNIGY_API_BASE_URL as well.\n",
      );
      process.exit(1);
    }
    apiBaseUrl = url;
    if (keyFromEnv) {
      process.stdout.write(
        dim(
          `Using the API key from the COGNIGY_API_KEY environment variable, for ${url}.\n`,
        ),
      );
    }
  }

  if (!apiKey) {
    process.stderr.write(
      "No API key provided. Set the COGNIGY_API_KEY environment variable or run interactively.\n",
    );
    process.exit(1);
  }

  const creds: UserConfigFile = {
    COGNIGY_API_BASE_URL: apiBaseUrl as string,
    COGNIGY_API_KEY: apiKey,
  };

  // Find out now whether the key can go into a credential store, so the one
  // question about an unencrypted file is asked before anything is installed.
  const save: SaveOptions = { allowPlaintext: flags.allowPlaintext };
  if (needsSavedCredentials(clients)) {
    const probe = probeSecretStore();
    if (probe.ok) {
      save.store = probe.store;
    } else {
      if (save.allowPlaintext) {
        process.stdout.write(
          yellow(
            `! No credential store is available (${probe.reason}): the API key is saved unencrypted.\n`,
          ),
        );
      } else if (await confirmPlaintext(probe.reason, clients, interactive)) {
        save.allowPlaintext = true;
      } else {
        return;
      }
      // Only this failed probe leads to an unencrypted file. And the store is
      // not asked again: one that hung once would hang for every client.
      save.store = null;
    }
  }

  // Isolate per-client failures: one client's install blowing up must not skip
  // the clients queued behind it (they are independent installs, and the user
  // asked for all of them). Failures are collected and reported at the end.
  const failed: { client: Client; message: string }[] = [];
  for (const client of clients) {
    try {
      runInstall(client, creds, save);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failed.push({ client, message });
      process.stdout.write(
        "\n" + yellow(`✗ ${CLIENT_LABELS[client]}: ${message}`) + "\n",
      );
    }
  }

  if (failed.length > 0) {
    const ok = clients.length - failed.length;
    process.stderr.write(
      yellow(
        bold(
          `\n${ok} of ${clients.length} client(s) set up; ${failed.length} failed: ` +
            failed.map((f) => f.client).join(", ") +
            ".\n",
        ),
      ),
    );
    process.exit(1);
  }

  if (interactive) {
    if (envsCommandInstalled()) refreshEnvsCommand();
    await offerEnvironments();
  } else {
    process.stdout.write("\n" + envsTip());
  }

  process.stdout.write(green(bold("\n✓ Done.\n")));
}

function runCli(): void {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === "cancelled") {
      process.stderr.write("Cancelled.\n");
      process.exit(130);
    }
    process.stderr.write(`Setup failed: ${msg}\n`);
    process.exit(1);
  });
}

// Run only when invoked as the bin, not when imported (e.g. by tests).
if (isMainModule(import.meta.url, process.argv[1])) {
  runCli();
}
