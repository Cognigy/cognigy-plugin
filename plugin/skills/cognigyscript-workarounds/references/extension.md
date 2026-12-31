# Moving code to an Extension

Extensions run Node.js, so `Buffer`, `Intl`, `crypto` and npm packages work there. An Extension is a new node in the flow, not a function that CognigyScript can call. The pattern is always:

1. The Extension node calculates the value and stores it in `input` or `context`.
2. A later node reads it: `{{input.price.result}}`.

So place the Extension node **before** the field that needs the value. An expression that sits in a loop or in a condition may need the flow to change around it: explain this to the user before you start.

## Options

1. **An Extension the project already has.** With the plugin: `list_resources { resourceType: "extension", projectId }`.
2. **The Marketplace**, for example the [Crypto Extension](https://github.com/Cognigy/Extensions/tree/master/extensions/crypto) for hashes and encryption.
3. **The template in `assets/extension-template/`**, called Script Helpers.
4. **A new node** in a copy of that template, when the customer's own logic needs Node.js.

## The template

| Node | Use |
|---|---|
| Format Number | Any locale, a currency code, and `Intl.NumberFormat` options |
| Format Date | Any locale and time zone and `Intl.DateTimeFormat` options |
| Convert Encoding | UTF-8, Base64, base64url, hex, Latin-1 |
| Hash Text | SHA-2, SHA-1, MD5, and signatures (HMAC) with the secret in a Connection |

Each node stores `{ "result": "..." }`, or `{ "error": "..." }` without stopping the flow. If the value matters, add an If node that checks `input.<key>.error`.

Copy the folder out of the skill, remove the nodes the customer does not need, and build:

```bash
npm install
npm run build
```

This creates `script-helpers.tar.gz`. The user uploads it in **Manage > Extensions**, or through the [Upload an Extension](https://docs.cognigy.com/api-reference/extensions/upload-an-extension) API. The Cognigy plugin has no tool for this upload. Once it is installed, the user adds the node in the flow editor.

To remove a node, delete its file, its lines in `src/module.ts` and its function in `src/helpers.ts`. A node formats one value. If one message shows many values, such as a price list, write one node that takes the list and stores all results in one call.

Output can contain characters you cannot see, such as direction marks in Arabic, and some locales use their own digits. Have a native speaker check the result.

## Signing a request (HMAC)

The signature is only valid for exactly the text that is sent. If the body is turned into JSON a second time, the partner rejects it.

1. Code node: create the text once, `input.partnerBody = JSON.stringify(data)`.
2. Hash Text node: sign `{{input.partnerBody}}`.
3. If node: continue only if `input.<key>.result` exists, so that nothing is sent unsigned.
4. HTTP Request node: send the same text with payload type **Text**, and set `Content-Type: application/json` and the signature header yourself.

Ask for the old code to see which text it signed, and compare one known result. Test against the partner's test system with quotes, `&` and an umlaut in the body. If a secret was written in the flow, suggest replacing it.

## Adding a node with the customer's code

- Put the logic in `src/helpers.ts` as a plain function with typed parameters, and add the node next to the others. Register it in `src/module.ts`.
- Pass each value the script read from `input` or `context` as a field, with a default such as `{{input.text}}`.
- Test the function in Node.js against the output of the old code.
- Field values can arrive as text or as numbers. Convert them, as the existing helpers do.
- Keep secrets in a Connection, not in a text field.

## Limits

From the [Extensions documentation](https://docs.cognigy.com/ai/for-developers/extensions#limitations); check there for current values:

- 20 seconds per run by default.
- 10 API calls per run, not counting `api.log()`. Collect values and store them in one call.
- 62 KB for each object passed to an API call. This matters for files and images.
- The file system is read-only.
- The first run after a quiet period is slower. On voice calls, test the delay.
