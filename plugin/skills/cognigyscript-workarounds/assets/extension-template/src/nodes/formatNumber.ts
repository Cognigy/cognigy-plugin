import { createNodeDescriptor, type INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { formatNumberValue } from "../helpers";
import { type IStorageConfig, storageFields, storageSection, storeResult } from "../storeResult";

interface IFormatNumberParams extends INodeFunctionBaseParams {
  config: IStorageConfig & { value: string; locale: string; currency?: string; options: Intl.NumberFormatOptions };
}

export const formatNumberNode = createNodeDescriptor({
  type: "formatNumber",
  defaultLabel: "Format Number",
  summary: "Formats a number, price or percentage for a locale",
  preview: { key: "value", type: "text" },
  fields: [
    { key: "value", label: "Number", type: "cognigyText", params: { required: true } },
    { key: "locale", label: "Locale, for example de-DE", type: "cognigyText", defaultValue: "en-US", params: { required: true } },
    { key: "currency", label: "Currency code for prices, for example EUR. Leave empty for other numbers", type: "cognigyText" },
    {
      key: "options",
      label: "Intl.NumberFormat options",
      type: "json",
      defaultValue: {} as any,
    },
    ...storageFields,
  ],
  sections: [storageSection],
  form: [
    { type: "field", key: "value" },
    { type: "field", key: "locale" },
    { type: "field", key: "currency" },
    { type: "field", key: "options" },
    { type: "section", key: "storage" },
  ],
  function: async ({ cognigy, config }: IFormatNumberParams) => {
    storeResult(cognigy.api, config, () => formatNumberValue(config.value, config.locale, config.options, config.currency));
  },
});
