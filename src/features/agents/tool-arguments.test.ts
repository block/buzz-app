import { expect, it } from "vitest";
import { savedItemAddTool } from "../../bundled/reminders/tools";
import { argumentProblem } from "./tool-arguments";

it("checks each option of a schema against the fields declared around it", () => {
  const reminder = savedItemAddTool(() => undefined).inputSchema;
  const nested = {
    type: "object",
    properties: {
      to: { type: "string" },
      line: { type: "object", properties: { label: { type: "string" } } },
    },
    anyOf: [
      { properties: { line: { required: ["label"] } }, required: ["line"] },
      { properties: { amount: { type: "number" } }, required: ["amount"] },
    ],
  };
  const closed = {
    properties: { to: { type: "string" } },
    anyOf: [{ required: ["to"], additionalProperties: false }],
  };
  const label = { label: { type: "string" } };
  const listed = {
    properties: { lines: { type: "array", items: { properties: label } } },
    anyOf: [{ properties: { lines: { items: { required: ["label"] } } } }],
  };
  const optional = {
    properties: { to: { type: "string" } },
    anyOf: [{ properties: { line: { properties: label } } }],
  };
  for (const [schema, args] of [
    [listed, { lines: [{ label: "a" }] }],
    [optional, { to: "ada", line: { label: "a" } }],
    [reminder, { note: "Save this" }],
    [reminder, { message_url: "buzz://message", label: "to-do" }],
    [nested, { to: "ada", line: { label: "a" } }],
    [nested, { to: "ada", amount: 5 }],
  ] as const)
    expect(argumentProblem(schema, args)).toBeUndefined();
  for (const [schema, args, why] of [
    [reminder, { due_at: 5 }, "note is missing"],
    [reminder, { note: "Save this", extra: 1 }, '"extra" is not one of'],
    [reminder, { note: 5 }, "note must be string"],
    [nested, { line: {} }, "line.label is missing"],
    // Declared by the object around it, not by this one.
    [nested, { line: { label: "a", to: "ada" } }, '"line.to" is not one of'],
    // Declared by an option the call doesn't match.
    [nested, { line: { label: "a" }, amount: "5" }, '"amount" is not one of'],
    [closed, { to: "ada" }, '"to" is not one of'],
    [listed, { lines: [{}] }, "lines[0].label is missing"],
    [listed, { lines: [{ label: "a", to: 1 }] }, '"lines[0].to" is not one of'],
    [optional, { line: { label: "a", to: "x" } }, '"line.to" is not one of'],
    [{ ...optional, anyOf: [] }, { to: "ada", extra: 1 }, "no options"],
  ] as const)
    expect(argumentProblem(schema, args)).toContain(why);
});

it("checks nested fields, and refuses a schema it can't check whole", () => {
  const schema = {
    type: "object",
    properties: {
      lines: {
        type: "array",
        maxItems: 2,
        items: {
          type: "object",
          properties: { label: { type: "string", minLength: 1 } },
          required: ["label"],
        },
      },
      count: { type: ["integer", "null"], minimum: 1 },
      labels: { type: "object", additionalProperties: { type: "string" } },
      who: { anyOf: [{ type: "string" }, { type: "number" }] },
    },
  };
  for (const args of [
    {},
    { lines: [{ label: "a" }], count: null, labels: { any: "x" }, who: 3 },
  ])
    expect(argumentProblem(schema, args)).toBeUndefined();
  for (const [args, why] of [
    [{ lines: [{ label: "a", note: "b" }] }, '"lines[0].note" is not one of'],
    [{ lines: [{}] }, "lines[0].label is missing"],
    [{ lines: [{ label: "" }] }, "minLength"],
    [{ lines: [1, 2, 3] }, "maxItems"],
    [{ count: 1.5 }, "count must be integer or null"],
    [{ count: 0 }, "minimum"],
    [{ labels: { any: 1 } }, "labels.any must be string"],
    [{ who: true }, "who must be string"],
    // Names every object has are not declared fields.
    [{ constructor: "x" }, "not one of its fields"],
    [[], "must be object"],
  ] as const)
    expect(argumentProblem(schema, args)).toContain(why);
  expect(argumentProblem({ type: "object", $ref: "#/x" }, { a: 1 })).toContain(
    "uses $ref",
  );
  expect(argumentProblem(undefined, {})).toContain("can't be checked");
});
