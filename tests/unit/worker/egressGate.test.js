// NFR-067 (EGRS-009): the egress gate skips files and calls that cannot match
// the catalogue, so the Transform stage does not build source evidence for
// every call in every file. It must never skip a call that could match.
import { describe, it, expect } from 'vitest';
import { egressGate, importEvidence } from '../../../src/worker/transform/egressSource.js';
import { matchPackage } from '../../../src/shared/egress/matcher.js';

const isNetworkPackage = name => matchPackage(name).length > 0;
function gateFor(text, imports = [], language = 'javascript') {
  const file = { path: 'app.js', language, content: text };
  return egressGate(file, importEvidence(file, imports), isNetworkPackage);
}
const imp = (specifier, names, line = 1, kind = 'static') => ({ specifier, kind, imported_names: JSON.stringify(names), line });
const call = (callee_name, receiver_text = null) => ({ callee_name, receiver_text, caller_symbol_id: 1 });

describe('egress gate (NFR-067)', () => {
  it('skips a file with no network import, no global API and no network external', () => {
    const gate = gateFor("import { join } from 'node:path';\nexport const f = (a) => join(a, 'b').trim();\n", [imp('node:path', ['join'])]);
    expect(gate.mayMatch(false)).toBe(false);
    expect(gate.callMayMatch(call('join'), false)).toBe(false);
  });

  it('keeps a file that calls a global network API', () => {
    const gate = gateFor("export async function load() { return fetch('https://api.example.com/x'); }\n");
    expect(gate.mayMatch(false)).toBe(true);
    expect(gate.callMayMatch(call('fetch'), false)).toBe(true);
  });

  it('needs the callee as a whole word: prefetch alone does not open the gate', () => {
    expect(gateFor('export const prefetchAll = () => prefetch();\n').mayMatch(false)).toBe(false);
  });

  it('needs the navigator receiver for navigator-only entries', () => {
    expect(gateFor('const p = os.platform;\n').mayMatch(false)).toBe(false);
    expect(gateFor('const ua = navigator.userAgent;\n').mayMatch(false)).toBe(true);
  });

  it('opens only the catalogued callees of an imported catalogue module', () => {
    const gate = gateFor("import os from 'node:os';\nos.tmpdir();\nos.hostname();\n", [imp('node:os', ['default'])]);
    expect(gate.mayMatch(false)).toBe(true);
    expect(gate.callMayMatch(call('tmpdir', 'os'), false)).toBe(false);
    expect(gate.callMayMatch(call('hostname', 'os'), false)).toBe(true);
  });

  it('opens a bare call whose binding imports a catalogued member under another name', () => {
    const gate = gateFor("import { hostname as h } from 'node:os';\nh();\n", [imp('node:os', ['hostname as h'])]);
    expect(gate.callMayMatch(call('h'), false)).toBe(true);
  });

  it('opens every call when a network package is imported (a declared type can bind any name)', () => {
    const gate = gateFor("import axios from 'axios';\nconst c = axios.create();\nc.anything();\n", [imp('axios', ['default'])]);
    expect(gate.mayMatch(false)).toBe(true);
    expect(gate.callMayMatch(call('anything', 'c'), false)).toBe(true);
  });

  it('opens a call whose caller has a network-package external', () => {
    const gate = gateFor('export const f = () => client.go();\n');
    expect(gate.mayMatch(true)).toBe(true);
    expect(gate.callMayMatch(call('go', 'client'), true)).toBe(true);
    expect(gate.callMayMatch(call('go', 'client'), false)).toBe(false);
  });

  it('drops an entry whose argument predicate no string literal in the file satisfies', () => {
    // child_process exec/spawn only match when the first argument is a curl or wget literal.
    const git = gateFor("const { execFile } = require('child_process');\nexecFile('git', ['status']);\n", [imp('child_process', ['execFile'], 1, 'require')]);
    expect(git.mayMatch(false)).toBe(false);
    expect(git.callMayMatch(call('execFile'), false)).toBe(false);
    const curl = gateFor("const { exec } = require('child_process');\nexec('curl -s https://example.com/x');\n", [imp('child_process', ['exec'], 1, 'require')]);
    expect(curl.mayMatch(false)).toBe(true);
    expect(curl.callMayMatch(call('exec'), false)).toBe(true);
  });

  it('does not treat a module that only shares a prefix as reaching the catalogue', () => {
    // "url" is a prefix of "urllib.request" but not a dotted parent of it.
    const gate = gateFor("from url import parse\nparse('x')\n", [imp('url', ['parse'], 1, 'static')], 'python');
    expect(gate.callMayMatch(call('parse'), false)).toBe(false);
  });
});
