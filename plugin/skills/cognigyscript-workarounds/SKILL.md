---
name: cognigyscript-workarounds
description: Use when the user has Cognigy code that broke, returns wrong values or must be migrated because CognigyScript supports only ECMAScript - in Code nodes, {{ }} fields or conditions. Triggers - "Buffer is not defined", "Intl is not defined", "Error in CS Parser", "toString() radix argument", dates suddenly in English or US format, prices without separators, moment locale ignored, base64, JWT, crypto, hash or HMAC code, .bold(), a CognigyScript deprecation or removal, or a request to check or repair existing Flow code. Finds affected code, rewrites it, or moves it to a Code node or an Extension. For building new Code nodes use flow-nodes.
---

# CognigyScript workarounds

CognigyScript supports ECMAScript language features plus `input`, `context`, `profile`, Lodash (`_`) and `moment`. Node.js APIs, browser APIs, internationalization APIs and legacy HTML string methods are not supported ([Restrictions](https://docs.cognigy.com/ai/platform-features/cognigyscript#restrictions)). Existing flows may still use them. Your job is to get those flows working again with the smallest safe change.

Some of this code fails with an error. Some of it keeps running and gives a **wrong result**, such as a US date for a German customer. Users only report the errors, so always look for the silent cases too.

## Workflow

### 1. Get the code

Use the first option that fits:

- **Pasted code or a file:** work on that.
- **The Cognigy plugin is connected** (tools such as `list_resources` and `manage_flow_nodes`): list the flows with `list_resources { resourceType: "flow", projectId }`, the nodes with `manage_flow_nodes { operation: "list", flowId }`, then read each node with `operation: "get"`, because `list` has no node content. Save what you read as JSON files and scan those. Any node can hold CognigyScript, not only Code nodes: check Say, If, Lookup, HTTP Request and Set Session Config too.
- **The Cognigy CLI is set up:** for a large project, `cognigy pull flows "<name>"` or `cognigy clone --type flows` is faster.
- **Neither:** ask for the code. For customers who want the plugin, see the [setup guide](https://docs.cognigy.com/ai/for-developers/developers/cognigy-plugin).

If the project has many flows, ask which ones matter most, and start with those that handle live traffic.

### 2. Scan

```bash
node <skill folder>/scripts/scan.mjs <file or folder>
```

Add `--json` to process the result. The scanner matches patterns, so read each hit in its context before you call it a problem, and read the code yourself for things it cannot see, such as a `Buffer` passed under another name. Without Node.js, check the code against `references/limits.md`.

### 3. Choose the fix

Take the first level that solves the case. Each further level adds a node or a package that someone has to maintain.

1. **Built in.** `api.base64Encode(text)` and `api.base64Decode(text)` in Code nodes (UTF-8, as `Buffer` uses by default; each call counts toward the limit of 100 per node), Lodash for `groupBy`, `cloneDeep` and `union`, `moment` for number-only formats such as `DD.MM.YYYY`. For an `Authorization: Basic` header with fixed credentials, use the [Authentication setting](https://docs.cognigy.com/ai/agents/develop/node-reference/service/http-request) of the HTTP Request node with a Connection: it needs no encoding and keeps the password out of the flow.
2. **A tested function from `assets/snippets/`** in the Code node.
3. **A Code node in front of the failing field.** Fields such as Say and If hold `{{ }}` expressions, which must fit on one line and must not contain `}}` before the end. Calculate the value in a Code node, store it in `input` (this turn only) or `context` (whole session), and read it in the field: `{{input.formattedPrice}}`.
4. **An Extension**, for hashes and signatures, binary data, npm packages, work over 1 second, or many locales and time zones. See `references/extension.md`.

| Need | Snippet |
|---|---|
| Base64, base64url, hex, byte length, read a JWT | `encoding.js` |
| Base64 inside a `{{ }}` field, when no Code node can be added | `inline-base64.txt`: put it between `{{` and `}}`, and replace `input.text` inside `String(...)` at the end. Use single quotes, because fields such as Headers are JSON |
| Numbers, prices | `number-format.js` |
| Dates in a language or time zone | `date-format.js` |
| Sorting "item 9" before "item 10", comparing without accents, named regex groups, `.bold()` | `text.js` |

Copy only the functions, languages and time zones the code needs. The snippets match native output for the locales they list. For another locale, add its rules from a reliable source and test them, or use the Extension. Do not guess separators or month names.

`references/limits.md` lists what works, what fails and what changes silently, with a before and after for each.

**Code nodes:** `Buffer` and `Intl` may still work in Code nodes in some environments. Do not rely on it and do not tell the user their Code nodes are safe: replace them there too, so the flow behaves the same everywhere.

**Testing in Cognigy:** the same project can have `Buffer` and `Intl` in Code nodes while `{{ }}` fields lack `Intl` and named groups. Old code that still works in a Code node therefore proves nothing. To see what a field supports, put `{{typeof Intl}}` and `{{typeof Buffer}}` in a Say node of a test flow. When you shorten a snippet to one line for a field, remove its comments first: a `//` comment turns the rest of the line into a comment, and the field shows an empty value.

### 4. Check the fix

- Keep the output the code was written to produce, not the wrong one it gives now. If that was `1.234,50 €`, the new code must give the same, including the non-breaking space. When the intended output is unclear, ask, or state your assumption.
- **Decide what happens when a value is missing.** The snippets throw on a missing or invalid number or date, and an error skips the rest of the Code node. Wrap the call where a value can be missing, for example `context.price = order.total == null ? "" : formatCurrency(order.total, "de-DE", "€")`. Without this, `context` can still hold the value of an earlier turn.
- **Name the time zone.** `moment(x).format()` and `getHours()` use the time zone of the server. With `formatDate` you choose one, which can move a time near midnight to another day. That is usually the fix the user wants, but tell them.
- Run the finished code, not only the snippet: `node <skill folder>/scripts/run-script.mjs node.js data.json` runs one Code node with test data, without `Intl`, `Buffer` and locale methods. Plain Node.js hides these problems, because it has them. Use a value over 1,000, a date in summer and one in winter, and text with an umlaut.
- If you changed the logic of a snippet, or added a locale, copy the skill folder, change the snippet there and run `scripts/check-snippets.mjs`. Removing functions, languages or time zones needs no such check. It covers `inline-base64.txt` too.
- Scan the new code again.
- Look for readers of a value you changed. A `Buffer` stored in `context`, for example, may be read by a later node.

### 5. Show the changes

Before you change a flow, show one table and then the new code for each node, or the full new text for a field such as Say:

| Flow > Node | Problem | Effect today | Fix |
|---|---|---|---|

List silent wrong results first. Say what you could not check.

### 6. Apply, only after the user agrees

A flow can serve live customers, so a change needs a clear yes for the nodes you listed.

With the Cognigy plugin:

1. Offer a snapshot first: `manage_snapshots { operation: "create", projectId, label: "before-script-fix" }`. The plugin may hold the first change until the user has answered this.
2. Read the node again, then update only the changed field: `manage_flow_nodes { operation: "update", flowId, nodeId, config: { code: "..." } }`. `code` is replaced as a whole, so send the full script.
3. Check the response for `_hints.warning` and `hasError`.
4. Test the flow, for example with `talk_to_agent` on a test endpoint, using input that reaches the changed node. If you cannot reach it, say so.

Without the plugin, give the user the full new code for each node to paste.

**If Cognigy refuses to save the change** because flow editing is blocked or under maintenance, do not look for another way in, such as a package import or a different API. Write a change list with flow, node, old code, new code and a test for each node, so it can be applied in the next editing window.

## Security

- Base64 is not encryption, and reading a JWT does not verify it. If a flow uses either for access decisions, tell the user.
- Do not print passwords, keys or tokens you find in flow code. Suggest a Cognigy Connection instead.
- Do not build an Extension node that runs code from a text field, for example with `eval`. It would bring the old scripts back unchanged, and anyone who controls that text could run code.
