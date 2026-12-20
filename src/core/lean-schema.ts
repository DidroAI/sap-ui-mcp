/**
 * The input schemas as tools/list sends them, written shorter with the same meaning (SAP-34). Every model call
 * carries them, so a keyword that changes nothing is a cost on every turn:
 *
 * - `additionalProperties: {}` and `propertyNames: {"type":"string"}` allow what is allowed anyway;
 * - `properties: {}` below the top level names no property;
 * - an `anyOf` of plain types, `[{"type":"number"},{"type":"string"}]`, is the type list `["number","string"]`, and
 *   a keyword that applies to one type only (`items` to an array, `additionalProperties` to an object) moves up with it.
 *
 * A value is valid against the result exactly when it is valid against the schema given (test/tool-diet.test.ts
 * checks both with the same validator). The schema given is not changed.
 */
type Schema = Record<string, unknown>;

/** The keywords that apply to one JSON type only, by type: they can sit beside a type list without touching the others. */
const ONLY_FOR: Record<string, readonly string[]> = {
  array: ["items"],
  object: ["additionalProperties", "properties", "required"],
  string: [],
  number: [],
  integer: [],
  boolean: [],
};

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
  return typeList(out);
}

/** An anyOf of plain types as a type list, when no keyword of one branch could apply to the value of another. */
function typeList(s: Schema): Schema {
  const branches = s.anyOf;
  if (!Array.isArray(branches) || s.type !== undefined || !branches.every(isObject)) return s;
  const types: string[] = [];
  const merged: Schema = {};
  for (const b of branches as Schema[]) {
    const t = b.type;
    if (typeof t !== "string" || !(t in ONLY_FOR) || types.includes(t)) return s;
    // "integer" is a kind of "number": a branch of each could not be told apart by its keywords.
    if ((t === "integer" && types.includes("number")) || (t === "number" && types.includes("integer"))) return s;
    for (const [k, v] of Object.entries(b)) {
      if (k === "type") continue;
      if (!ONLY_FOR[t]!.includes(k) || k in merged || k in s) return s;
      merged[k] = v;
    }
    types.push(t);
  }
  const { anyOf: _, ...rest } = s;
  return { ...rest, type: types, ...merged };
}
