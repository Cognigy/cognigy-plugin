import { createNodeDescriptor, type INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { convertText } from "../helpers";
import { type IStorageConfig, storageFields, storageSection, storeResult } from "../storeResult";

type TextEncoding = Parameters<typeof convertText>[1];

interface IConvertEncodingParams extends INodeFunctionBaseParams {
  config: IStorageConfig & { text: string; from: TextEncoding; to: TextEncoding };
}

const encodings = ["utf8", "base64", "base64url", "hex", "latin1"].map((value) => ({ label: value, value }));

export const convertEncodingNode = createNodeDescriptor({
  type: "convertEncoding",
  defaultLabel: "Convert Encoding",
  summary: "Converts text between UTF-8, Base64, hex and Latin-1",
  fields: [
    { key: "text", label: "Text", type: "cognigyText", params: { required: true } },
    { key: "from", label: "From", type: "select", defaultValue: "utf8", params: { required: true, options: encodings } },
    { key: "to", label: "To", type: "select", defaultValue: "base64", params: { required: true, options: encodings } },
    ...storageFields,
  ],
  sections: [storageSection],
  form: [
    { type: "field", key: "text" },
    { type: "field", key: "from" },
    { type: "field", key: "to" },
    { type: "section", key: "storage" },
  ],
  function: async ({ cognigy, config }: IConvertEncodingParams) => {
    storeResult(cognigy.api, config, () => convertText(config.text, config.from, config.to));
  },
});
