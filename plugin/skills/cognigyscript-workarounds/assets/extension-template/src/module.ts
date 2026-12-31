import { createExtension } from "@cognigy/extension-tools";
import { convertEncodingNode } from "./nodes/convertEncoding";
import { formatDateNode } from "./nodes/formatDate";
import { formatNumberNode } from "./nodes/formatNumber";
import { hashTextNode } from "./nodes/hashText";

export default createExtension({
  nodes: [formatNumberNode, formatDateNode, convertEncodingNode, hashTextNode],
  connections: [
    { type: "hmac-secret", label: "Secret for signatures (HMAC)", fields: [{ fieldName: "secret" }] },
  ],
  options: { label: "Script Helpers" },
});
