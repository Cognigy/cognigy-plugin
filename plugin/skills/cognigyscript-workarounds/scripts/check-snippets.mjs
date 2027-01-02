#!/usr/bin/env node
// Checks the snippets in assets/snippets against what Node.js gives natively.
// The snippets run in a context without Buffer and Intl. Usage: node check-snippets.mjs
// Set RUNNER to a module exporting `run(script) => Promise<value>` to use another runtime.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../assets/snippets");
const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
const run = process.env.RUNNER
  ? (await import(pathToFileURL(path.resolve(process.env.RUNNER)).href)).run
  : async (script) => vm.runInNewContext("'use strict'; delete globalThis.Intl;\n" + script, {});

let failed = 0;
let passed = 0;
// Evaluates `expression(item)` for every item in one script and compares with the native results.
async function check(name, file, expression, items, native) {
  const script = `${read(file)}\nJSON.stringify(${JSON.stringify(items)}.map((x) => { try { return ${expression}; } catch (e) { return "THROWS " + e.message; } }))`;
  const actual = JSON.parse(await run(script));
  items.forEach((item, i) => {
    const expected = native(item);
    if (JSON.stringify(actual[i]) === JSON.stringify(expected)) return passed++;
    if (failed++ < 15) console.log(`FAIL ${name} ${JSON.stringify(item)}\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual[i])}`);
  });
}

const texts = ["", "a", "ab", "abc", "user:pä$$wörd", "日本語", "😀 ok", "x\ny\t\"q\"", "€".repeat(500), "~~~???>>>", "😀".slice(0, 1), "a" + "😀".slice(1) + "b😀"];
const b64 = (t, enc) => Buffer.from(t).toString(enc);
await check("base64Encode", "encoding.js", "base64Encode(x)", texts, (x) => b64(x, "base64"));
await check("base64UrlEncode", "encoding.js", "base64UrlEncode(x)", texts, (x) => b64(x, "base64url"));
await check("hexEncode", "encoding.js", "hexEncode(x)", texts, (x) => b64(x, "hex"));
await check("byteLength", "encoding.js", "utf8ByteLength(x)", texts, (x) => Buffer.byteLength(x));
for (const enc of ["base64", "base64url"]) {
  await check("base64Decode " + enc, "encoding.js", "base64Decode(x)", texts.map((t) => b64(t, enc)), (x) => Buffer.from(x, enc).toString());
}
await check("hexDecode", "encoding.js", "hexDecode(x)", texts.map((t) => b64(t, "hex")), (x) => Buffer.from(x, "hex").toString());
await check("all bytes", "encoding.js", "bytesToBase64(x)", [Array.from({ length: 256 }, (_, i) => i)], (x) => Buffer.from(x).toString("base64"));
await check("base64ToBytes", "encoding.js", "base64ToBytes(x)", [Buffer.from(Array.from({ length: 256 }, (_, i) => i)).toString("base64")], (x) => [...Buffer.from(x, "base64")]);
await check("readJwtPayload", "encoding.js", "readJwtPayload(x)", ["h." + b64('{"name":"Jörg","n":1}', "base64url") + ".s"], () => ({ name: "Jörg", n: 1 }));

const inline = read("inline-base64.txt").trim();
for (const text of texts) {
  const actual = await run(`const input = ${JSON.stringify({ text })};\n` .replace("const input", "globalThis.input") + inline);
  if (actual === b64(text, "base64")) passed++;
  else (failed++, console.log("FAIL inline base64", text, actual));
}
if (/\n|\}\}|\{\{/.test(inline)) (failed++, console.log("FAIL inline base64 must be one line without {{ or }}"));

const numbers = [0, -0, 1, -1, 0.5, 1.005, 2.5, -2.5, 0.0005, 1e-7, 999, 999.9995, 1000, 1234.5, 9999.99, -1234.565, 12345.678, 1234567.891, 99999999999.99, 12345678901234.56, 100000000000000.1, -100000000000000.1, 999999999999999.9];
const locales = ["en-US", "en-GB", "de-DE", "fr-FR", "es-ES", "it-IT", "nl-NL", "pt-BR", "pl-PL", "da-DK", "tr-TR"];
const pairs = locales.flatMap((l) => numbers.filter((n) => !Object.is(n, -0)).map((n) => [n, l]));
await check("formatNumber", "number-format.js", "formatNumber(x[0], x[1])", pairs, ([n, l]) => n.toLocaleString(l));
await check("formatNumber 2 digits", "number-format.js", "formatNumber(x[0], x[1], { minDigits: 2, maxDigits: 2 })", pairs, ([n, l]) => n.toLocaleString(l, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
for (const [symbol, currency, digits] of [["€", "EUR"], ["$", "USD"], ["¥", "JPY", 0]]) {
  const narrow = (n, l) => new Intl.NumberFormat(l, { style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(n);
  await check("formatCurrency " + currency, "number-format.js", `formatCurrency(x[0], x[1], ${JSON.stringify(symbol)}, ${digits})`, pairs, ([n, l]) => narrow(n, l));
}

await check("missing number", "number-format.js", "formatNumber(x, 'de-DE')", [null, "", " ", "1.234,50"], (x) => `THROWS Cannot format ${x} as a number`);
await check("missing date", "date-format.js", "formatDate(x, 'YYYY', 'de')", [null, "", "x"], (x) => "THROWS Invalid date: " + x);

const zones = [...read("date-format.js").matchAll(/^ {2}"([A-Za-z_/]+)": \{ offset/gm)].map((m) => m[1]);
const pad2 = (value) => String(value).padStart(2, "0");
const nativeStamp = (ts, timeZone) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(ts).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${pad2(p.hour)}:${p.minute}`;
};
// Every 7 hours over whole years, plus every 30 minutes around each clock change.
const stamps = [];
for (let t = Date.UTC(2025, 0, 1); t < Date.UTC(2029, 0, 1); t += 7 * 3600e3) stamps.push(t);
for (const zone of zones) {
  const around = [];
  let last = nativeOffset(stamps[0], zone);
  for (const t of stamps) {
    const now = nativeOffset(t, zone);
    if (now !== last) for (let u = t - 8 * 3600e3; u <= t; u += 1800e3) around.push(u);
    last = now;
  }
  await check("time zone " + zone, "date-format.js", `formatDate(x, "YYYY-MM-DD HH:mm", "en", ${JSON.stringify(zone)})`, stamps.filter((_, i) => i % 5 === 0).concat(around), (x) => nativeStamp(x, zone));
}
function nativeOffset(ts, timeZone) {
  return Date.parse(nativeStamp(ts, timeZone).replace(" ", "T") + "Z") - ts;
}
const days = Array.from({ length: 366 }, (_, i) => Date.UTC(2028, 0, 1 + i, 12));
for (const language of ["en", "de", "fr", "es", "it", "nl", "pt"]) {
  const part = (options, type) => (x) => new Intl.DateTimeFormat(language, { timeZone: "UTC", day: "numeric", month: "long", ...options }).formatToParts(x).find((p) => p.type === type).value;
  await check("months " + language, "date-format.js", `formatDate(x, "MMMM", "${language}")`, days, part({}, "month"));
  await check("days " + language, "date-format.js", `formatDate(x, "dddd", "${language}")`, days, part({ weekday: "long" }, "weekday"));
  const short = { month: "short", year: "numeric" };
  await check("short months " + language, "date-format.js", `formatDate(x, "MMM", "${language}")`, days, part(short, "month"));
  await check("short days " + language, "date-format.js", `formatDate(x, "ddd", "${language}")`, days, part({ ...short, weekday: "short" }, "weekday"));
}
const noonish = days.slice(0, 40).map((d, i) => d + i * 2222222);
await check("de long date", "date-format.js", `formatDate(x, "D. MMMM YYYY", "de", "Europe/Berlin")`, noonish, (x) => new Date(x).toLocaleDateString("de-DE", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Berlin" }));
await check("en-US time", "date-format.js", `formatDate(x, "h:mm:ss A", "en", "America/New_York")`, noonish, (x) => new Date(x).toLocaleTimeString("en-US", { timeZone: "America/New_York" }).replace(/\s/g, " "));
await check("literal text", "date-format.js", `formatDate(x, "D [de] MMMM [de] YYYY", "es")`, noonish, (x) => new Date(x).toLocaleDateString("es-ES", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }));

const pairsText = [["a", "A"], ["é", "E"], ["Müller", "MULLER"], ["a", "b"], ["ß", "s"], ["Straße", "STRASSE"], ["ø", "O"], ["Łódź", "lodz"], ["Æ", "ae"], ["œuvre", "OEUVRE"], ["đ", "d"], ["ð", "D"], ["İ", "i"], ["ı", "i"], ["a-b", "ab"]];
await check("equals", "text.js", "equalsIgnoringCaseAndAccents(x[0], x[1])", pairsText, ([a, b]) => a.localeCompare(b, "en", { sensitivity: "base" }) === 0);
const sortable = ["", "a", "a1", "a01", "a-1", "a2", "a 2", "a10", "a10b2", "a10b10", "a-10", "b1", "B1", "ä2", "2", "10", "0", "00", "x", "item 9", "item 10", "item9007199254740992", "item9007199254740993", "1.9", "1.10"];
await check("natural", "text.js", "compareNatural(x[0], x[1])", sortable.flatMap((a) => sortable.map((b) => [a, b])), ([a, b]) => a.localeCompare(b, "en", { numeric: true }));
await check("matchNamed", "text.js", "matchNamed(x, /(\\d{4})-(\\d{2})/, ['y', 'm'])", ["on 2026-11", "none"], (x) => { const m = x.match(/(?<y>\d{4})-(?<m>\d{2})/); return m ? { ...m.groups } : null; });
await check("htmlTag", "text.js", "htmlTag('b', x)", ["hi"], (x) => "<b>" + x + "</b>");

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
