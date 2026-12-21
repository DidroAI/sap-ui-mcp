/**
 * The input schemas as tools/list sends them, written shorter with the same meaning (SAP-34). Every model call
 * carries them, so a keyword that changes nothing is a cost on every turn:
 *
 * - `additionalProperties: {}` and `propertyNames: {"type":"string"}` allow what is allowed anyway;
 * - `properties: {}` below the top level names no property.
 *
 * An `anyOf` stays an `anyOf`: a type list (`"type":["number","string"]`) is shorter, but some clients turn MCP
 * schemas into function-schema formats that do not take one, or keep only its first type.
 *
 * A value is valid against the result exactly when it is valid against the schema given (test/server/tool-diet.test.ts
 * checks both with the same validator). The schema given is not changed.
 */
type Schema = Record<string, unknown>;

const isObject = (x: unknown): x is Schema => !!x && typeof x === "object" && !Array.isArray(x);
const isEmpty = (x: unknown) => isObject(x) && !Object.keys(x).length;

export function leanSchema(schema: Schema, top = true): Schema {
  const out: Schema = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "properties" && isObject(v)) {
      if (!top && isEmpty(v)) continue;
      out[k] = Object.fromEntries(Object.entries(v).map(([name, s]) => [name, isObject(s) ? leanSchema(s, false) : s]));
    } else if ((k === "items" || k === "additionalProperties") && isObject(v)) {
      if (k === "additionalProperties" && isEmpty(v)) continue;
      out[k] = leanSchema(v, false);
    } else if (k === "propertyNames" && isObject(v) && Object.keys(v).length === 1 && v.type === "string") {
      continue;
    } else if (k === "anyOf" && Array.isArray(v)) {
      out[k] = v.map((s) => (isObject(s) ? leanSchema(s, false) : s));
    } else out[k] = v;
  }
  return out;
}
