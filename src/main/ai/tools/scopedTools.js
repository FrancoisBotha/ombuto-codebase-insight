// The registry as main's callers use it (TOOLS-002, epic 36 §3.4, NFR-070):
// the scopes come from Settings > AI tool access, read again on every
// listTools and callTool, so a change applies to the next call. A caller's
// own ctx.scopes is ignored: the setting decides.
import { listTools, callTool } from './registry.js';

/**
 * @param {{scopes: () => Iterable<string>}} deps  the enabled scopes now (toolAccessStore.enabledScopes)
 * @returns {{listTools: () => ReturnType<typeof listTools>,
 *            callTool: (name: string, args: object, ctx?: object) => ReturnType<typeof callTool>}}
 */
export function createScopedTools({ scopes } = {}) {
  if (typeof scopes !== 'function') throw new TypeError('createScopedTools needs scopes()');
  return {
    listTools: () => listTools(scopes()),
    callTool: (name, args, ctx = {}) => callTool(name, args, { ...ctx, scopes: scopes() }),
  };
}
