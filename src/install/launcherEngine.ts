/**
 * The engine the launcher runs (desktopLauncher.ts): installed into a per-user
 * prefix, so it needs no global install permissions. Claude Desktop and
 * Antigravity share it.
 */
import { mkdirSync } from "fs";
import { join } from "path";
import { USER_HOME_DIR } from "./desktopLauncher.js";
import { runNpm } from "./npmRunner.js";

const PKG = "@cognigy/plugin-engine";
export const ENGINE_PREFIX = join(USER_HOME_DIR, "engine");

/** Install the latest engine into the prefix. Throws with the reason. */
export function installLauncherEngine(
  options: { timeout?: number } = {},
): void {
  mkdirSync(ENGINE_PREFIX, { recursive: true, mode: 0o700 });
  const res = runNpm(
    [
      "install",
      `${PKG}@latest`,
      "--prefix",
      ENGINE_PREFIX,
      "--no-fund",
      "--no-audit",
      "--loglevel=error",
    ],
    options,
  );
  if (res.status !== 0 || res.error) {
    const reason = res.error ? res.error.message : `exit ${res.status}`;
    throw new Error(
      `Failed to install ${PKG} into ${ENGINE_PREFIX} (${reason}). ` +
        `Check network/registry access and retry.`,
    );
  }
}

/**
 * Bring the launcher's engine to the latest release now, not at the next
 * client start. `cognigy-setup update` does this before it moves a key into
 * the credential store: an engine from before the store existed cannot read
 * the reference left behind. True when the install succeeded.
 */
export function refreshLauncherEngine(): boolean {
  try {
    installLauncherEngine({ timeout: 180_000 });
    return true;
  } catch {
    return false;
  }
}
