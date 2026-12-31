// Tool arguments as every AI provider sends them, brought to the shape the tool's schema asks for (DBL-0378).
//
// Claude Code sends typed arguments; other CLIs may send a list as a JSON text, or a number as text. A tool must never
// have to know which provider is calling: text that clearly holds the asked type is converted here, and anything else
// comes back as one exact message before the tool runs. Only types and required fields are judged; business rules
// (how many, which values) stay in the tools.

const typesOf = (schema) => [].concat(schema?.type ?? []);
const kindOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
const fits = (v, types) => { const k = kindOf(v); return !types.length || types.includes(k) || (k === "integer" && types.includes("number")); };

function fromText(text, types) {
  const t = text.trim();
  if (types.includes("array") || types.includes("object")) {
    try { const v = JSON.parse(t); if (fits(v, types)) return v; } catch { /* not JSON */ }
  }
  if ((types.includes("number") || types.includes("integer")) && /^-?\d+(\.\d+)?$/.test(t) && fits(Number(t), types)) return Number(t);
  if (types.includes("boolean") && /^(true|false)$/i.test(t)) return t.toLowerCase() === "true";
  if (types.includes("null") && /^(null)?$/i.test(t)) return null;
  return text;
}

function shape(value, schema, at, problems) {
  if (!schema || typeof schema !== "object") return value;
  const types = typesOf(schema);
  let v = value;
  if (typeof v === "string" && types.length && !types.includes("string")) v = fromText(v, types);
  // One value where a list is asked for.
  if (types.includes("array") && !Array.isArray(v) && v != null && fits(v, typesOf(schema.items)) && typesOf(schema.items).length) v = [v];
  if (!fits(v, types)) { problems.push(`${at || "the input"} must be ${types.join(" or ")}, not ${kindOf(v)}`); return v; }
  if (Array.isArray(v)) return v.map((x, i) => shape(x, schema.items, `${at}[${i}]`, problems));
  if (v && typeof v === "object") {
    const out = { ...v };
    for (const [k, s] of Object.entries(schema.properties || {})) {
      if (out[k] === undefined) continue;
      // An optional field sent as null means "not given".
      if (out[k] === null && !fits(null, typesOf(s)) && !(schema.required || []).includes(k)) { delete out[k]; continue; }
      out[k] = shape(out[k], s, at ? `${at}.${k}` : k, problems);
    }
    for (const k of schema.required || []) if (out[k] === undefined) {
      // A field that may be null and was left out is null.
      if (fits(null, typesOf(schema.properties?.[k])) && typesOf(schema.properties?.[k]).length) out[k] = null;
      else problems.push(`${at ? `${at}.` : ""}${k} is missing`);
    }
    return out;
  }
  return v;
}

/** { input, problem }: the arguments in the asked shape, or one message that says what is wrong. */
export function shapeInput(schema, input) {
  const problems = [];
  const out = shape(input && typeof input === "object" ? input : {}, { type: "object", ...(schema || {}) }, "", problems);
  return { input: out, problem: problems.length ? `The input was not understood, so nothing was done: ${problems.slice(0, 6).join("; ")}${problems.length > 6 ? `; and ${problems.length - 6} more` : ""}. Send it again as real JSON values.` : null };
}
