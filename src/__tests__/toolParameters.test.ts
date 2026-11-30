import { normalizeToolParameters } from "../tools/toolParameters.js";

const valid = JSON.stringify({
  type: "object",
  properties: {
    city: { type: "string", description: "City name" },
  },
  required: ["city"],
});

describe("normalizeToolParameters", () => {
  it("accepts a valid schema and injects additionalProperties: false", () => {
    const { parameters, warnings } = normalizeToolParameters(valid);
    const parsed = JSON.parse(parameters);
    expect(parsed.additionalProperties).toBe(false);
    expect(parsed.properties.city.type).toBe("string");
    expect(warnings).toEqual([]);
  });

  it("infers a missing top-level type when properties are present", () => {
    const raw = JSON.stringify({
      properties: { a: { type: "boolean", description: "A flag" } },
      required: ["a"],
    });
    const parsed = JSON.parse(normalizeToolParameters(raw).parameters);
    expect(parsed.type).toBe("object");
  });

  it("preserves an explicit additionalProperties: true but warns about strict models", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: { a: { type: "string", description: "x" } },
      required: ["a"],
      additionalProperties: true,
    });
    const { parameters, warnings } = normalizeToolParameters(raw);
    expect(JSON.parse(parameters).additionalProperties).toBe(true);
    expect(warnings.join(" ")).toMatch(/"additionalProperties": true/);
  });

  it("hard-fails on a non-boolean additionalProperties value", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: { a: { type: "string", description: "x" } },
      required: ["a"],
      additionalProperties: "false",
    });
    expect(() => normalizeToolParameters(raw)).toThrow(
      /"additionalProperties" must be the boolean false/,
    );
  });

  it("hard-fails on unparseable JSON with a corrective message", () => {
    expect(() => normalizeToolParameters('{"type":"object",')).toThrow(
      /not valid JSON/,
    );
  });

  it("hard-fails when top-level type is not object", () => {
    expect(() =>
      normalizeToolParameters(JSON.stringify({ type: "string" })),
    ).toThrow(/top-level "type" must be "object"/);
  });

  it("hard-fails when a property is missing its description", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: { confirmationCode: { type: "string" } },
      required: ["confirmationCode"],
    });
    expect(() => normalizeToolParameters(raw)).toThrow(
      /confirmationCode: missing "description"/,
    );
  });

  it("hard-fails on an empty type array", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: { n: { type: [], description: "count" } },
      required: ["n"],
    });
    expect(() => normalizeToolParameters(raw)).toThrow(
      /"type" is an empty array/,
    );
  });

  it("hard-fails on an unknown type value", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: { n: { type: "int", description: "count" } },
      required: ["n"],
    });
    expect(() => normalizeToolParameters(raw)).toThrow(/invalid type "int"/);
  });

  it("allows integer (valid JSON Schema, only unsupported by the UI builder)", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: { n: { type: "integer", description: "A count" } },
      required: ["n"],
    });
    expect(() => normalizeToolParameters(raw)).not.toThrow();
  });

  it("hard-fails when required is missing", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: { a: { type: "string", description: "x" } },
    });
    expect(() => normalizeToolParameters(raw)).toThrow(/missing "required"/);
  });

  it("hard-fails when required names an unknown property", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: { a: { type: "string", description: "x" } },
      required: ["b"],
    });
    expect(() => normalizeToolParameters(raw)).toThrow(/not a key/);
  });

  it("hard-fails on array without items", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: { list: { type: "array", description: "Some list" } },
      required: ["list"],
    });
    expect(() => normalizeToolParameters(raw)).toThrow(/requires "items"/);
  });

  it("allows nested object properties and validates them recursively", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        address: {
          type: "object",
          description: "Postal address",
          properties: {
            street: { type: "string", description: "Street" },
          },
          required: ["street"],
        },
      },
      required: ["address"],
    });
    const parsed = JSON.parse(normalizeToolParameters(raw).parameters);
    expect(parsed.properties.address.additionalProperties).toBe(false);
  });

  it("infers type object for a nested property that only defines properties", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        address: {
          description: "Postal address",
          properties: {
            street: { type: "string", description: "Street" },
          },
          required: ["street"],
        },
      },
      required: ["address"],
    });
    const parsed = JSON.parse(normalizeToolParameters(raw).parameters);
    expect(parsed.properties.address.type).toBe("object");
    expect(parsed.properties.address.additionalProperties).toBe(false);
  });

  it("hard-fails a property with neither type nor properties/enum/const/composition", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: { a: { description: "no type at all" } },
      required: ["a"],
    });
    expect(() => normalizeToolParameters(raw)).toThrow(/a: missing "type"/);
  });

  it("hard-fails a nested property missing a description", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        address: {
          type: "object",
          description: "Postal address",
          properties: { street: { type: "string" } },
          required: ["street"],
        },
      },
      required: ["address"],
    });
    expect(() => normalizeToolParameters(raw)).toThrow(
      /properties\.address\.properties\.street/,
    );
  });

  it("aggregates multiple errors into one throw", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        a: { type: "string" },
        b: { type: "array", description: "list" },
      },
      required: ["a", "b"],
    });
    let message = "";
    try {
      normalizeToolParameters(raw);
    } catch (e: any) {
      message = e.message;
    }
    expect(message).toMatch(/a: missing "description"/);
    expect(message).toMatch(/b: type "array" requires "items"/);
  });

  it("warns (not fails) when required does not list every key", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        a: { type: "string", description: "x" },
        b: { type: "string", description: "y" },
      },
      required: ["a"],
    });
    const { warnings } = normalizeToolParameters(raw);
    expect(warnings.join(" ")).toMatch(/strict/i);
  });

  it("warns on unknown keywords that strict providers may reject", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        a: { type: "string", description: "x", format: "date-time" },
      },
      required: ["a"],
    });
    const { warnings } = normalizeToolParameters(raw);
    expect(warnings.join(" ")).toMatch(/"format"/);
  });

  it("accepts nullable union types for optional parameters", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        note: { type: ["string", "null"], description: "Optional note" },
      },
      required: ["note"],
    });
    expect(normalizeToolParameters(raw).warnings).toEqual([]);
  });

  it("hard-fails on a type array mixing several non-null types", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        my_parameter: {
          type: ["string", "boolean", "null"],
          description: "Can be text, true/false, or null.",
        },
      },
      required: ["my_parameter"],
    });
    expect(() => normalizeToolParameters(raw)).toThrow(
      /my_parameter: "type" mixes 2 types .*\["string","null"\]/,
    );
  });

  it("hard-fails on a multi-type array without null", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        amount: { type: ["number", "string"], description: "Amount" },
      },
      required: ["amount"],
    });
    // No "null" in the input, so the suggested fix must not add one.
    expect(() => normalizeToolParameters(raw)).toThrow(
      /amount: "type" mixes 2 types \(\["number","string"\]\) — use ONE type \(e\.g\. "number"\);/,
    );
  });

  it("checks type arrays inside nested items and anyOf branches", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        tags: {
          type: "array",
          description: "Tags",
          items: { type: ["string", "integer"] },
        },
        value: {
          description: "Value",
          anyOf: [{ type: ["string", "boolean"] }, { type: "null" }],
        },
      },
      required: ["tags", "value"],
    });
    expect(() => normalizeToolParameters(raw)).toThrow(
      /tags\.items: "type" mixes[\s\S]*value\.anyOf\[0\]: "type" mixes/,
    );
  });

  it("accepts anyOf with single-typed alternatives", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        my_parameter: {
          anyOf: [{ type: "string" }, { type: "boolean" }, { type: "null" }],
          description: "Can be text, true/false, or null.",
        },
      },
      required: ["my_parameter"],
    });
    expect(normalizeToolParameters(raw).warnings).toEqual([]);
  });

  it("removes repeated entries from a type array", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        note: { type: ["string", "string", "null"], description: "Note" },
        tags: {
          type: "array",
          description: "Tags",
          items: { type: ["integer", "integer"] },
        },
      },
      required: ["note", "tags"],
    });
    const { properties } = JSON.parse(normalizeToolParameters(raw).parameters);
    expect(properties.note.type).toEqual(["string", "null"]);
    expect(properties.tags.items.type).toEqual(["integer"]);
  });

  it("counts a repeated type once when it reports a mix", () => {
    const raw = JSON.stringify({
      type: "object",
      properties: {
        note: {
          type: ["string", "string", "boolean"],
          description: "Note",
        },
      },
      required: ["note"],
    });
    expect(() => normalizeToolParameters(raw)).toThrow(
      /note: "type" mixes 2 types \(\["string","boolean"\]\)/,
    );
  });
});
