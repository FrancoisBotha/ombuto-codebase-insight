// Argument checks for the Insight tools (TOOLS-001, epic 36 §3.2): the small
// JSON Schema subset the tool schemas use, checked before any handler runs.
//
// Supported: an object schema with `properties`, `required` and
// `additionalProperties: false`; property types string, integer, number and
// boolean; `enum`, `minimum`, `maximum`, `minLength`, `maxLength` and
// `pattern`. The schemas are plain JSON, so MCP clients and providers can be
// given them as they are.

/**
 * Checks `args` against an object schema.
 *
 * @param {object} schema
 * @param {unknown} args
 * @returns {{field: string, message: string} | null}  the first problem, or null when the arguments are good
 */
export function checkArgs(schema, args) {
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) {
    return { field: '(arguments)', message: '(arguments): must be an object' };
  }
  const props = schema.properties ?? {};
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(props, key) && schema.additionalProperties === false) {
      return { field: key, message: `${key}: unknown argument` };
    }
  }
  for (const key of schema.required ?? []) {
    if (args[key] === undefined || args[key] === null) return { field: key, message: `${key}: is required` };
  }
  for (const [key, prop] of Object.entries(props)) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    const problem = checkValue(prop, value);
    if (problem) return { field: key, message: `${key}: ${problem}` };
  }
  return null;
}

function checkValue(prop, value) {
  switch (prop.type) {
    case 'string':
      if (typeof value !== 'string') return 'must be a string';
      if (prop.minLength !== undefined && value.length < prop.minLength) return `must be at least ${prop.minLength} characters`;
      if (prop.maxLength !== undefined && value.length > prop.maxLength) return `must be at most ${prop.maxLength} characters`;
      if (prop.pattern !== undefined && !new RegExp(prop.pattern).test(value)) return `must match ${prop.pattern}`;
      break;
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) return 'must be an integer';
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a number';
      break;
    case 'boolean':
      if (typeof value !== 'boolean') return 'must be true or false';
      break;
    default:
      break;
  }
  if (prop.enum && !prop.enum.includes(value)) return `must be one of ${prop.enum.join(', ')}`;
  if (typeof value === 'number') {
    if (prop.minimum !== undefined && value < prop.minimum) return `must be at least ${prop.minimum}`;
    if (prop.maximum !== undefined && value > prop.maximum) return `must be at most ${prop.maximum}`;
  }
  return null;
}
