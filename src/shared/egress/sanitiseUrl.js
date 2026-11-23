/** Invalid/opaque URLs return null; raw input is never included in output/errors. */
export function sanitiseUrl(value) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (!parsed.hostname) return null;
    const host = parsed.hostname.toLowerCase();
    const local = host.replace(/\.$/, '') === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host);
    const scheme = parsed.protocol.slice(0, -1);
    // WHATWG URL drops default ports; retain an explicit numeric port after
    // successful parsing, without copying any other raw authority content.
    const authority = value.slice(value.indexOf('://') + 3).split(/[/?#\\]/, 1)[0];
    const explicitPort = /:(\d+)$/.exec(authority.slice(authority.lastIndexOf('@') + 1));
    const port = parsed.port || (explicitPort ? String(Number(explicitPort[1])) : '');
    const path = parsed.pathname;
    return { url: `${scheme}://${host}${port ? `:${port}` : ''}${path}`, scheme, host, port, path, local };
  } catch {
    return null;
  }
}
