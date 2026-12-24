// Checks a call's arguments against its tool's schema before its owner is
// asked, so a request holds only what the tool says it takes: the owner never
// reads a field the tool would ignore. It knows the JSON Schema keywords
// below; a schema that needs any other is refused, not half checked.

/** Keywords that only describe, and check nothing. */
const NOTES = new Set([
  "title",
  "description",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
  "format",
  "$schema",
  "$id",
  "$comment",
]);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const typeOf = (value: unknown) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
const isType = (value: unknown, type: unknown) =>
  type === "integer"
    ? Number.isInteger(value)
    : type === typeOf(value) && type !== "undefined";
const same = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((item, index) => same(item, b[index]))
    : record(a) && record(b)
      ? Object.keys(a).length === Object.keys(b).length &&
        Object.keys(a).every(
          (key) => Object.hasOwn(b, key) && same(a[key], b[key]),
        )
      : a === b;

/** What `limit` says of a number; undefined for a keyword it isn't. */
const LIMITS: Readonly<
  Record<string, [of: string, holds: (size: number, limit: number) => boolean]>
> = {
  minimum: ["number", (size, limit) => size >= limit],
  maximum: ["number", (size, limit) => size <= limit],
  exclusiveMinimum: ["number", (size, limit) => size > limit],
  exclusiveMaximum: ["number", (size, limit) => size < limit],
  minLength: ["string", (size, limit) => size >= limit],
  maxLength: ["string", (size, limit) => size <= limit],
  minItems: ["array", (size, limit) => size >= limit],
  maxItems: ["array", (size, limit) => size <= limit],
};
const sizeOf = (value: unknown) =>
  typeof value === "string"
    ? [...value].length
    : Array.isArray(value)
      ? value.length
      : (value as number);

/** What `schema` says of the field `key`: its schema, `false` where it takes
 * no such field, or undefined where it doesn't say. */
const fieldOf = (schema: unknown, key: string): unknown =>
  !record(schema)
    ? schema
    : record(schema.properties) && Object.hasOwn(schema.properties, key)
      ? schema.properties[key]
      : schema.additionalProperties;

/** Why `value` is not what `schema` takes, or undefined when it is. A field
 * the schema doesn't declare is refused unless it declares others itself, with
 * `additionalProperties`. `around` are the schemas that take the same value and
 * hold this one as an option of their `anyOf`: what they declare is declared
 * here too, and they check it themselves. */
export function argumentProblem(
  schema: unknown,
  value: unknown,
  at = "",
  around: readonly unknown[] = [],
): string | undefined {
  const name = at || "the arguments";
  if (schema === true) return undefined;
  if (!record(schema)) return `${name} can't be checked against its schema`;
  const { properties = {}, required = [] } = schema;
  for (const [keyword, rule] of Object.entries(schema)) {
    if (NOTES.has(keyword)) continue;
    const limit = LIMITS[keyword];
    if (limit) {
      const [of, holds] = limit;
      if (typeof rule !== "number")
        return `${name} can't be checked against its schema's ${keyword}`;
      if (typeOf(value) === of && !holds(sizeOf(value), rule))
        return `${name} is outside its ${keyword} of ${rule}`;
      continue;
    }
    switch (keyword) {
      case "type": {
        const types = Array.isArray(rule) ? rule : [rule];
        if (!types.some((type) => isType(value, type)))
          return `${name} must be ${types.join(" or ")}`;
        break;
      }
      case "enum":
      case "const": {
        const values = keyword === "const" ? [rule] : rule;
        if (!Array.isArray(values))
          return `${name} can't be checked against its schema's ${keyword}`;
        if (!values.some((allowed) => same(allowed, value)))
          return `${name} must be one of ${JSON.stringify(values)}`;
        break;
      }
      case "items":
        if (Array.isArray(value))
          for (const [index, item] of value.entries()) {
            const problem = argumentProblem(
              rule,
              item,
              `${at}[${index}]`,
              around.map((outer) => (record(outer) ? outer.items : outer)),
            );
            if (problem) return problem;
          }
        break;
      case "anyOf": {
        const problems =
          Array.isArray(rule) && rule.length
            ? rule.map((option) =>
                // `true` adds no rule, and declares no field either.
                argumentProblem(option === true ? {} : option, value, at, [
                  ...around,
                  schema,
                ]),
              )
            : [`${name} can't be checked: its schema's anyOf has no options`];
        if (problems.every(Boolean)) return problems[0];
        break;
      }
      case "properties":
      case "required":
      case "additionalProperties":
        break;
      default:
        return `${name} can't be checked: its schema uses ${keyword}, which this app doesn't know`;
    }
  }
  if (!record(value)) return undefined;
  if (!record(properties) || !Array.isArray(required))
    return `${name} can't be checked against its schema`;
  const inside = (key: string) => (at ? `${at}.${key}` : key);
  for (const key of required)
    if (!Object.hasOwn(value, key)) return `${inside(key)} is missing`;
  for (const [key, item] of Object.entries(value)) {
    const declared = fieldOf(schema, key);
    const outer = around
      .map((schema) => fieldOf(schema, key))
      .filter((rule) => rule !== undefined && rule !== false);
    // Declared around this option, or by the option of this level's own
    // `anyOf` that took the value: one takes it only with every field declared.
    if (declared === undefined && (outer.length || Array.isArray(schema.anyOf)))
      continue;
    if (declared === undefined || declared === false)
      return `${JSON.stringify(inside(key))} is not one of its fields`;
    const problem = argumentProblem(declared, item, inside(key), outer);
    if (problem) return problem;
  }
  return undefined;
}
