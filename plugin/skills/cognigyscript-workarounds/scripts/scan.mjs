#!/usr/bin/env node
// Finds JavaScript that CognigyScript does not support, in flow exports or code files.
//
//   node scan.mjs <file-or-folder>...        readable report
//   node scan.mjs --json <file-or-folder>... JSON for further processing
//   ... | node scan.mjs -                    one script from standard input
//
// Reads .json (every string value, for example a flow from `cognigy pull flows`), .js, .ts and .txt.
// It matches patterns, not syntax: review each hit. It changes nothing.
import fs from "node:fs";
import path from "node:path";

// silent: wrong result, no error. fails: throws, or the script does not compile. check: depends on use.
const HTML_METHODS = "anchor|big|blink|bold|fixed|fontcolor|fontsize|italics|link|small|strike|sub|sup";
const RULES = [
  ["date-locale", "silent", /\.toLocale(?:Date|Time)String\s*\(|\bnew\s+Date\s*\([^()]*\)\s*\.toLocaleString\s*\(/, "Ignores locale and options, always MM/DD/YYYY and 24-hour time: use formatDate (date-format.js)"],
  ["number-or-date-locale", "check", /\.toLocaleString\s*\(/, "Number: throws with a locale, no separators without one: use formatNumber or formatCurrency. Date: ignores the locale: use formatDate"],
  ["moment-locale", "silent", /\bmoment\b[^;\n]*\.(?:locale|lang)\s*\(|\bmoment\.updateLocale\s*\(/, "Only English is available: use formatDate (date-format.js)"],
  ["named-groups", "silent", /\(\?<[A-Za-z_$][\w$]*>|\$<[A-Za-z_$][\w$]*>/, "Groups have no names, $<name> stays in the text: use numbered groups or matchNamed (text.js)"],
  ["compare-options", "silent", /\.localeCompare\s*\([^()]*,/, "Locale and options are ignored: use compareNatural or equalsIgnoringCaseAndAccents (text.js)"],
  ["case-locale", "silent", /\.toLocale(?:Upper|Lower)Case\s*\(\s*[^)\s]/, "The locale is ignored: replace special letters first, for example Turkish i"],
  ["repeat", "check", /\.repeat\s*\(/, "Drops the first character when the text is not ASCII: use Array(count + 1).join(text)"],
  ["intl", "fails", /\bIntl\s*(?:\.|\[|\?\.)/, "Not available: use number-format.js or date-format.js, or the Extension for many locales"],
  ["buffer", "fails", /\bBuffer\s*(?:\.|\(|\[|\?\.)/, "Not available: use api.base64Encode/base64Decode in a Code node, or encoding.js; the Extension for binary data"],
  ["html-methods", "fails", new RegExp(`\\.(?:bold|big|blink|fixed|italics|small|strike|sub|sup)\\s*\\(\\s*\\)|\\.(?:fontcolor|fontsize|anchor)\\s*\\(|["'\`)\\w]\\.link\\s*\\(`), "Not available: write the HTML tag, or use htmlTag (text.js)"],
  ["node-api", "fails", /\brequire\s*\(|\bprocess\.(?:env|nextTick|hrtime|version)\b|\b__dirname\b|\bcrypto\.(?:create|random|subtle|getRandom)/, "Node.js API: use an Extension"],
  ["web-api", "fails", /\b(?:atob|btoa|fetch|structuredClone|setTimeout|setInterval|queueMicrotask)\s*\(|\bnew\s+(?:TextEncoder|TextDecoder|URL|URLSearchParams|XMLHttpRequest)\b/, "Browser API: use encoding.js, _.cloneDeep or an HTTP Request node, or an Extension"],
  ["new-builtins", "fails", /\b(?:Object|Map)\.groupBy\s*\(|\bArray\.fromAsync\s*\(|\bIterator\.from\s*\(|\.(?:isWellFormed|toWellFormed|symmetricDifference|isSubsetOf|isSupersetOf|isDisjointFrom)\s*\(|\bnew\s+(?:WeakRef|FinalizationRegistry)\b/, "Too new for CognigyScript: use Lodash, for example _.groupBy"],
  ["set-methods", "check", /(?<!\b_)\.(?:union|intersection|difference)\s*\(/, "Set methods are not available: use _.union, _.intersection or _.difference on arrays"],
  ["regex-flags", "fails", /(?:^|[=(,:;!&|?\[{\s])\/(?![*/\s])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[gimsuy]*[dv][gimsuy]*(?![\w$])/m, "The regex flags d and v are not available"],
  ["async-iteration", "fails", /\basync\s+function\s*\*|\bfor\s+await\s*\(/, "Async generators and for await are not available"],
  ["with", "fails", /(?:^|[;{}\s])with\s*\([^)]*\)\s*\{/m, "Scripts run in strict mode: remove the with statement"],
  ["unicode-regex", "check", /\\{1,2}p\{/, "Never matches on some versions: test it on your environment, or list the characters"],
];
const KNOWN_GLOBALS = new Set("input context profile ci cc cp cd inputData analyticsdata api actions module exports".split(" "));

// Blanks comments but keeps the line breaks. Strings and regular expressions are matched first and kept, because
// they can contain "//" or "/*". "://" in a URL without quotes is not a comment either.
const STRING = /"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/;
const REGEX = /\/(?<=(?:^|[=(,:;!&|?[{}>]|\breturn)\s*\/)(?![*/\s])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\//;
const COMMENT = /\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*/;
const KEPT_OR_COMMENT = new RegExp(`(${STRING.source}|${REGEX.source})|${COMMENT.source}`, "g");
const withoutComments = (code) => code.replace(KEPT_OR_COMMENT, (match, kept) => kept ?? match.replace(/[^\n]/g, " "));

function undeclaredVariables(code) {
  const hits = [];
  for (const match of code.matchAll(/(?:^|\bfor\s*\()[ \t]*([A-Za-z_$][\w$]*)[ \t]*=(?![=>])/gm)) {
    const name = match[1];
    const isDeclared = new RegExp(`\\b(?:let|const|var|function|class)\\b[^;=]*\\b${name.replace(/\$/g, "\\$")}\\b|(?:,|(?<!\\bfor\\s*)\\()\\s*${name.replace(/\$/g, "\\$")}\\s*[,)=]`).test(code);
    if (!KNOWN_GLOBALS.has(name) && !isDeclared) hits.push({ index: match.index + match[0].lastIndexOf(name), name });
  }
  return hits;
}

function scanCode(source) {
  const code = withoutComments(source);
  const findings = [];
  const add = (index, rule, severity, fix) => {
    const line = code.slice(0, index).split("\n").length;
    if (findings.some((f) => f.line === line && (f.rule === rule || (rule === "number-or-date-locale" && f.rule === "date-locale")))) return;
    const lineStart = code.lastIndexOf("\n", index - 1) + 1;
    const start = Math.max(lineStart, index - 50);
    findings.push({ line, rule, severity, code: source.slice(start).split("\n")[0].trim().slice(0, 140), fix });
  };
  for (const [rule, severity, pattern, fix] of RULES) {
    for (const match of code.matchAll(new RegExp(pattern.source, [...new Set(pattern.flags + "g")].join("")))) {
      const skipped = match[0].length - match[0].trimStart().length;
      add(match.index + skipped, rule, severity, fix);
    }
  }
  for (const { index, name } of undeclaredVariables(code)) {
    add(index, "undeclared-variable", "fails", `Scripts run in strict mode: declare "${name}" with let or const`);
  }
  return findings;
}

const SCRIPT_KEYS = /^(?:code|script|condition|expression|transpiled|compiled)/i;
const looksLikeCode = (key, text) => SCRIPT_KEYS.test(key) || text.includes("{{") || /\bapi\.\w+\s*\(|=>|\bconst\s|\breturn\b/.test(text);

function scanJson(value, results, keys = [], node = {}) {
  if (typeof value === "string") {
    const key = [...keys].reverse().find((k) => typeof k === "string") || "";
    if (!looksLikeCode(key, value)) return;
    // Outside a script field only the {{ }} parts are code, so ordinary message text is not reported.
    const isTemplate = value.includes("{{") && !SCRIPT_KEYS.test(key);
    const code = isTemplate ? (value.match(/\{\{.*?[})\s]*\}\}/g) || []).join("\n") : value;
    for (const finding of scanCode(code)) results.push({ ...node, field: keys.join("."), ...finding });
  } else if (value && typeof value === "object") {
    const isNode = !Array.isArray(value) && typeof value.type === "string" && ("config" in value || "label" in value);
    const current = isNode ? { nodeId: value._id || value.id || value.referenceId, node: value.label, nodeType: value.type } : node;
    for (const [key, child] of Object.entries(value)) {
      scanJson(child, results, isNode ? [key] : [...keys, Array.isArray(value) ? Number(key) : key], current);
    }
  }
}

function filesIn(target) {
  if (fs.statSync(target).isFile()) return [target];
  return fs.readdirSync(target, { withFileTypes: true })
    .filter((entry) => entry.name !== "node_modules" && !entry.name.startsWith("."))
    .flatMap((entry) => filesIn(path.join(target, entry.name)))
    .filter((file) => /\.(?:json|js|ts|txt)$/i.test(file));
}

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const targets = args.filter((arg) => arg !== "--json");
if (targets.length === 0) {
  console.error("Usage: node scan.mjs [--json] <file-or-folder>... | -");
  process.exit(2);
}

const results = [];
let scanned = 0;
for (const target of targets) {
  for (const file of target === "-" ? ["-"] : filesIn(target)) {
    const text = fs.readFileSync(file === "-" ? 0 : file, "utf8");
    const found = [];
    scanned++;
    if (/\.json$/i.test(file)) {
      try {
        scanJson(JSON.parse(text), found);
      } catch (error) {
        console.error(`Skipped ${file}: ${error.message}`);
        scanned--;
      }
    } else {
      found.push(...scanCode(text));
    }
    results.push(...found.map((finding) => ({ file, ...finding })));
  }
}

const ORDER = ["silent", "fails", "check"];
results.sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
if (asJson) {
  console.log(JSON.stringify({ scanned, findings: results }, null, 2));
} else {
  const TITLES = { silent: "WRONG RESULT, NO ERROR", fails: "FAILS", check: "CHECK" };
  for (const severity of ORDER) {
    const group = results.filter((r) => r.severity === severity);
    if (group.length) console.log(`\n${TITLES[severity]} (${group.length})`);
    for (const r of group) {
      const place = [r.file, r.node && `${r.nodeType} "${r.node}"`, r.nodeId, r.field].filter(Boolean).join(" > ");
      console.log(`- ${place}:${r.line}\n    ${r.code}\n    ${r.rule}: ${r.fix}`);
    }
  }
  console.log(`\n${results.length} finding(s) in ${scanned} file(s).`);
}
