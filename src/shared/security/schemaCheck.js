// A small JSON Schema checker for the security rule catalogue (SECF-001).
//
// The project ships no JSON Schema library, and the catalogue schema
// (catalogue.schema.json) only uses a small part of draft 2020-12, so this
// supports exactly that part: type, const, enum, required, properties,
// additionalProperties: false, items, minItems, uniqueItems, minLength,
// pattern, minimum, oneOf and local `#/$defs/...` references. Annotation
// keywords ($schema, $id, title, description) are ignored. Any other keyword
// throws, so the schema can't silently grow past what is checked.
//
// Pure module, no dependencies; the catalogue loader (epic 29 ticket 2) and the
// tests use it.

const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description', '$defs']);
const SUPPORTED = new Set([
  'type', 'const', 'enum', 'required', 'properties', 'additionalProperties', 'items',
  'minItems', 'uniqueItems', 'minLength', 'pattern', 'minimum', 'oneOf', '$ref',
]);

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

function typeMatches(value, type) {
  const actual = typeOf(value);
  if (type === 'number') return actual === 'number' || actual === 'integer';
  return actual === type;
}

function resolveRef(ref, rootSchema) {
  if (!ref.startsWith('#/')) throw new Error(`schemaCheck: only local references are supported (${ref})`);
  let node = rootSchema;
  for (const part of ref.slice(2).split('/')) {
    node = node?.[part];
    if (node === undefined) throw new Error(`schemaCheck: unresolved reference ${ref}`);
  }
  return node;
}

function check(value, schema, rootSchema, at, errors) {
  for (const key of Object.keys(schema)) {
    if (!ANNOTATIONS.has(key) && !SUPPORTED.has(key)) throw new Error(`schemaCheck: unsupported keyword "${key}" at ${at}`);
  }
  if (schema.$ref) {
    check(value, resolveRef(schema.$ref, rootSchema), rootSchema, at, errors);
  }
  if (schema.oneOf) {
    const passing = schema.oneOf.filter((s) => {
      const sub = [];
      check(value, s, rootSchema, at, sub);
      return sub.length === 0;
    });
    if (passing.length !== 1) errors.push(`${at}: matches ${passing.length} of the allowed shapes (expected exactly 1)`);
  }
  if (schema.type !== undefined && !typeMatches(value, schema.type)) {
    errors.push(`${at}: expected ${schema.type}, got ${typeOf(value)}`);
    return;
  }
  if ('const' in schema && value !== schema.const) errors.push(`${at}: must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: must be one of ${schema.enum.join(', ')}`);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) errors.push(`${at}: does not match ${schema.pattern}`);
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: less than ${schema.minimum}`);
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) errors.push(`${at}: items are not unique`);
    if (schema.items) value.forEach((v, i) => check(v, schema.items, rootSchema, `${at}[${i}]`, errors));
  }
  if (typeOf(value) === 'object') {
    for (const key of schema.required ?? []) {
      if (!(key in value)) errors.push(`${at}: missing required property "${key}"`);
    }
    const props = schema.properties ?? {};
    for (const [key, v] of Object.entries(value)) {
      if (props[key]) check(v, props[key], rootSchema, `${at}.${key}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${at}: unknown property "${key}"`);
    }
  }
}

/**
 * Checks `value` against `schema`.
 *
 * @param {unknown} value
 * @param {object} schema  the root schema (its `$defs` resolve references)
 * @returns {string[]} one message per problem; empty when the value is valid
 */
export function validateAgainstSchema(value, schema) {
  const errors = [];
  check(value, schema, schema, '$', errors);
  return errors;
}
