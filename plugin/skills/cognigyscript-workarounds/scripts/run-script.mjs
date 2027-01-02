#!/usr/bin/env node
// Runs the code of one Code node with test data, without the features CognigyScript lacks.
//
//   node run-script.mjs <node-code.js> [test-data.json]
//
// test-data.json: { "input": {...}, "context": {...}, "profile": {...} }. Prints what the code left in
// input and context, and its api calls. Buffer and Intl are missing, and the toLocale methods throw,
// so that code which would only give a wrong result in Cognigy stops here. JavaScript only: remove
// TypeScript types first. moment and _ work if they are installed where you run this (npm install
// moment lodash). This is a check before the test in Cognigy, not a replacement for it.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const [codeFile, dataFile] = process.argv.slice(2);
if (!codeFile) {
  console.error("Usage: node run-script.mjs <node-code.js> [test-data.json]");
  process.exit(2);
}

// The timeout of node:vm does not cover code after an await, so the script runs in a second process that can be stopped.
const DEADLINE_MS = 3000;
if (!process.env.RUN_SCRIPT_CHILD) {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    env: { ...process.env, RUN_SCRIPT_CHILD: "1" },
    stdio: "inherit",
    timeout: DEADLINE_MS,
    killSignal: "SIGKILL",
  });
  if (child.error?.code === "ETIMEDOUT") console.error(`The script failed: stopped after ${DEADLINE_MS / 1000} seconds`);
  else if (child.error) console.error("Could not start the script: " + child.error.message);
  process.exit(child.status ?? 1);
}

const { input = {}, context = {}, profile = {} } = dataFile ? JSON.parse(fs.readFileSync(dataFile, "utf8")) : {};

const requireHere = createRequire(path.resolve("run-script.cjs"));
const optional = (name) => {
  try {
    return requireHere(name);
  } catch {
    return undefined;
  }
};

const apiCalls = [];
const api = new Proxy(
  {
    base64Encode: (text) => Buffer.from(text).toString("base64"),
    base64Decode: (text) => Buffer.from(text, "base64").toString("utf8"),
    addToContext: (key, value) => void (context[key] = value),
    addToInput: (key, value) => void (input[key] = value),
  },
  {
    get: (methods, name) => (...args) => {
      apiCalls.push({ [name]: args });
      return methods[name]?.(...args);
    },
  }
);

const globals = { input, ci: input, context, cc: context, profile, cp: profile, api, actions: api, console };
for (const [name, module] of [["moment", "moment"], ["_", "lodash"]]) {
  const library = optional(module);
  if (library) globals[name] = library;
}

const removeUnsupported = `
  delete globalThis.Intl;
  for (const type of [Date, Number, BigInt, Array]) {
    for (const name of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"]) {
      if (name in type.prototype) {
        type.prototype[name] = () => { throw new Error(name + " does not support locales in CognigyScript"); };
      }
    }
  }
  for (const name of "anchor big blink bold fixed fontcolor fontsize italics link small strike sub sup".split(" ")) {
    delete String.prototype[name];
  }`;

const sandbox = vm.createContext(globals);
vm.runInContext(removeUnsupported, sandbox);
try {
  const code = fs.readFileSync(codeFile, "utf8");
  await vm.runInContext(`(async () => { "use strict";\n${code}\n})()`, sandbox, { timeout: 1000 });
} catch (error) {
  console.error("The script failed: " + (error?.message ?? error));
  process.exitCode = 1;
}
console.log(JSON.stringify({ input, context, apiCalls }, null, 2));
