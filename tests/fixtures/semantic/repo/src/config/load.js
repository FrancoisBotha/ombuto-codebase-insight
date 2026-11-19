// Configuration loading.

export function mergeEnvOverrides(config, env, prefix = 'SHOP_') {
  const out = structuredClone(config);
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith(prefix)) continue;
    const path = k.slice(prefix.length).toLowerCase().split('__');
    let node = out;
    for (const p of path.slice(0, -1)) node = node[p] ??= {};
    node[path.at(-1)] = v;
  }
  return out;
}

const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

export function parseDuration(text) {
  const m = /^(\d+)(ms|s|m|h|d)$/.exec(text.trim());
  if (!m) throw new Error(`bad duration: ${text}`);
  return Number(m[1]) * UNITS[m[2]];
}

export function redactSecrets(obj) {
  return JSON.parse(
    JSON.stringify(obj, (key, value) => (/(password|secret|token|key)$/i.test(key) ? '***' : value)),
  );
}
