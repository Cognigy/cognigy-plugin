import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scripts = path.resolve("plugin/skills/cognigyscript-workarounds/scripts");

describe("scan.mjs", () => {
  const rulesFor = (code: string): string[] => {
    const { stdout } = spawnSync(
      process.execPath,
      [path.join(scripts, "scan.mjs"), "--json", "-"],
      {
        input: code,
        encoding: "utf8",
      },
    );
    return JSON.parse(stdout).findings.map(
      (finding: { rule: string }) => finding.rule,
    );
  };

  it.each([
    [
      "a double-quoted string",
      'const a = "x//y"; input.b = Intl.NumberFormat("de");',
    ],
    [
      "a single-quoted string",
      "const a = 'x//y'; input.b = Intl.NumberFormat('de');",
    ],
    [
      "a template string",
      "const a = `x//y`; input.b = Intl.NumberFormat('de');",
    ],
    [
      "a string with an escaped quote",
      'const a = "x\\"//y"; input.b = Intl.NumberFormat("de");',
    ],
    [
      "a string with a comment start",
      'const a = "/*"; input.b = Intl.NumberFormat("de"); // */',
    ],
    [
      "a regular expression",
      "const a = /[\"]\\/\\//.test(input.text); input.b = Intl.NumberFormat('de');",
    ],
    [
      "a URL",
      'const a = "https://example.com"; input.b = Intl.NumberFormat("de");',
    ],
  ])("finds code after %s", (_name, code) => {
    expect(rulesFor(code)).toEqual(["intl"]);
  });

  it("ignores code in comments", () => {
    expect(
      rulesFor(
        "// Intl.NumberFormat\nconst a = 1; // it's Intl.NumberFormat\n/* Intl.NumberFormat\n*/",
      ),
    ).toEqual([]);
  });
});

describe("run-script.mjs", () => {
  const runScript = (code: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-script-"));
    try {
      const file = path.join(dir, "node.js");
      fs.writeFileSync(file, code);
      return spawnSync(
        process.execPath,
        [path.join(scripts, "run-script.mjs"), file],
        { encoding: "utf8", timeout: 10000 },
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it("prints the result of an async script", () => {
    const result = runScript("input.a = await Promise.resolve(1);");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).input).toEqual({ a: 1 });
  });

  it("reports a script error", () => {
    const result = runScript("Intl.NumberFormat();");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Intl is not defined");
  });

  it("stops a script that loops after an await", () => {
    const result = runScript("await Promise.resolve(); while (true) {}");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("stopped after");
  }, 15000);
});
