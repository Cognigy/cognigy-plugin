# Script Helpers

Nodes for work that CognigyScript does not support.

| Node | Replaces |
| --- | --- |
| Format Number | `Intl.NumberFormat`, `toLocaleString` on numbers |
| Format Date | `Intl.DateTimeFormat`, `toLocaleString` on dates |
| Convert Encoding | `Buffer.from(text, a).toString(b)` |
| Hash Text | Hashes and HMAC signatures |

Each node stores `{ "result": "..." }` under the key you choose, or `{ "error": "..." }` if it fails.
Read it in a later node, for example `{{input.scriptHelper.result}}`.

## Build and install

1. Run `npm install`, then `npm run build`. This creates `script-helpers.tar.gz`.
2. In Cognigy, go to **Manage > Extensions** and upload the file.
3. Add the node before the node that needs the result.
