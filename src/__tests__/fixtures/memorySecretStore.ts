// Type-only: suites that mock ../secretStore.js import this file too.
import type { SecretStore } from "../../secretStore.js";

/**
 * An in-memory credential store, so installer and config tests never touch
 * the machine's real keychain. `failWith` makes every operation fail the way
 * a locked or missing store does.
 */
export function memorySecretStore(
  options: { kind?: SecretStore["kind"]; failWith?: string } = {},
): SecretStore & { entries: Map<string, string>; writes: number } {
  const entries = new Map<string, string>();
  const fail = () => {
    if (options.failWith) throw new Error(options.failWith);
  };
  const store = {
    kind: options.kind ?? ("keychain" as const),
    label: "test store",
    entries,
    writes: 0,
    get(account: string) {
      fail();
      return entries.get(account) ?? null;
    },
    set(account: string, secret: string) {
      fail();
      store.writes += 1;
      entries.set(account, secret);
    },
    delete(account: string) {
      fail();
      return entries.delete(account);
    },
  };
  return store;
}
