import type { INodeFunctionBaseParams } from "@cognigy/extension-tools";

export interface IStorageConfig {
  storeLocation: "context" | "input";
  storeKey: string;
}

/** The "Storage" section that every node in this Extension has. */
export const storageFields = [
  {
    key: "storeLocation",
    label: "Where to store the result",
    type: "select" as const,
    defaultValue: "input",
    params: {
      required: true,
      options: [
        { label: "Input", value: "input" },
        { label: "Context", value: "context" },
      ],
    },
  },
  {
    key: "storeKey",
    label: "Key to store the result",
    type: "cognigyText" as const,
    defaultValue: "scriptHelper",
    params: { required: true },
  },
];

export const storageSection = {
  key: "storage",
  label: "Storage",
  defaultCollapsed: false,
  fields: ["storeLocation", "storeKey"],
};

/**
 * Stores { result } or { error } under the key. An error does not stop the flow,
 * so the flow can check `input.<key>.error`. Uses one API call for the result.
 */
export function storeResult(
  api: INodeFunctionBaseParams["cognigy"]["api"],
  { storeLocation, storeKey }: IStorageConfig,
  compute: () => string
): void {
  let stored: { result: string } | { error: string };
  try {
    stored = { result: compute() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    api.log?.("error", `Script Helpers: ${message}`);
    stored = { error: message };
  }

  if (storeLocation === "context") {
    api.addToContext?.(storeKey, stored, "simple");
  } else {
    // @ts-ignore: addToInput accepts objects, some versions of the type say otherwise
    api.addToInput(storeKey, stored);
  }
}
