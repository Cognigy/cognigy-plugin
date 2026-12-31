import { createNodeDescriptor, type INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { formatDateValue } from "../helpers";
import { type IStorageConfig, storageFields, storageSection, storeResult } from "../storeResult";

interface IFormatDateParams extends INodeFunctionBaseParams {
  config: IStorageConfig & { value: string; locale: string; options: Intl.DateTimeFormatOptions };
}

export const formatDateNode = createNodeDescriptor({
  type: "formatDate",
  defaultLabel: "Format Date",
  summary: "Formats a date for a locale and time zone",
  preview: { key: "value", type: "text" },
  fields: [
    { key: "value", label: "ISO date or timestamp in milliseconds", type: "cognigyText", params: { required: true } },
    { key: "locale", label: "Locale, for example de-DE", type: "cognigyText", defaultValue: "en-US", params: { required: true } },
    {
      key: "options",
      label: "Intl.DateTimeFormat options",
      type: "json",
      defaultValue: { dateStyle: "long", timeStyle: "short", timeZone: "UTC" } as any,
    },
    ...storageFields,
  ],
  sections: [storageSection],
  form: [
    { type: "field", key: "value" },
    { type: "field", key: "locale" },
    { type: "field", key: "options" },
    { type: "section", key: "storage" },
  ],
  function: async ({ cognigy, config }: IFormatDateParams) => {
    storeResult(cognigy.api, config, () => formatDateValue(config.value, config.locale, config.options));
  },
});
