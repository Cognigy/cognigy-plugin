import { createNodeDescriptor, type INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { hashText } from "../helpers";
import { type IStorageConfig, storageFields, storageSection, storeResult } from "../storeResult";

interface IHashTextParams extends INodeFunctionBaseParams {
  config: IStorageConfig & {
    text: string;
    algorithm: string;
    output: "hex" | "base64" | "base64url";
    useSecret: boolean;
    secret?: { secret: string };
  };
}

const toOptions = (values: string[]) => values.map((value) => ({ label: value, value }));

export const hashTextNode = createNodeDescriptor({
  type: "hashText",
  defaultLabel: "Hash Text",
  summary: "Creates a hash, or a signature (HMAC) with a secret",
  fields: [
    { key: "text", label: "Text", type: "cognigyText", params: { required: true } },
    { key: "algorithm", label: "Algorithm", type: "select", defaultValue: "sha256", params: { required: true, options: toOptions(["sha256", "sha384", "sha512", "sha1", "md5"]) } },
    { key: "output", label: "Output", type: "select", defaultValue: "hex", params: { required: true, options: toOptions(["hex", "base64", "base64url"]) } },
    { key: "useSecret", label: "Sign with a secret (HMAC)", type: "toggle", defaultValue: false },
    {
      key: "secret",
      label: "Secret",
      type: "connection",
      params: { connectionType: "hmac-secret", required: true },
      condition: { key: "useSecret", value: true },
    },
    ...storageFields,
  ],
  sections: [storageSection],
  form: [
    { type: "field", key: "text" },
    { type: "field", key: "algorithm" },
    { type: "field", key: "output" },
    { type: "field", key: "useSecret" },
    { type: "field", key: "secret" },
    { type: "section", key: "storage" },
  ],
  function: async ({ cognigy, config }: IHashTextParams) => {
    storeResult(cognigy.api, config, () => {
      // Without this check a missing connection would give an unsigned hash that looks valid.
      if (config.useSecret && !config.secret?.secret) throw new Error("Select a connection with the secret");
      return hashText(config.text, config.algorithm, config.output, config.useSecret ? config.secret?.secret : undefined);
    });
  },
});
