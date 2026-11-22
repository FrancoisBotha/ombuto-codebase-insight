// SECF-002 AC2–AC4: the shared security matcher. Call, query and regex
// matchers return rows shaped for raw_security_match (rule_id, start_line,
// end_line, arg_kind, sanitised 0/1, suppressed_inline 0/1); interpolated and
// source evidence; inline `insight-ignore:` suppression.
import { describe, it, expect, beforeAll } from 'vitest';
import { ensureGrammarsLoaded, defaultGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { loadCatalogues } from '../../../../src/shared/security/catalogue.js';
import { compileCatalogue, matchFile, findInlineSuppressions } from '../../../../src/shared/security/matcher.js';

let compiled;
beforeAll(async () => {
  await ensureGrammarsLoaded();
  const { byId } = loadCatalogues();
  compiled = {
    javascript: compileCatalogue(byId.get('javascript'), defaultGrammars()),
    python: compileCatalogue(byId.get('python'), defaultGrammars()),
  };
});

const js = (text, { path = 'src/a.js', language = 'javascript' } = {}) =>
  matchFile({ catalogue: compiled.javascript, language, path, text, grammars: defaultGrammars() });
const py = (text, { path = 'app/a.py' } = {}) =>
  matchFile({ catalogue: compiled.python, language: 'python', path, text, grammars: defaultGrammars() });
const only = (rows, ruleId) => rows.filter((r) => r.rule_id === ruleId);

describe('match rows (AC2)', () => {
  it('a call matcher returns rule_id, start_line, end_line, arg_kind, sanitised and suppressed_inline', () => {
    const rows = js("const cp = require('child_process');\nfunction f(cmd) {\n  cp.exec(\n    cmd);\n}\n");
    expect(only(rows, 'js-child-process-exec')).toEqual([
      { rule_id: 'js-child-process-exec', start_line: 3, end_line: 4, arg_kind: 'nonliteral', sanitised: 0, suppressed_inline: 0 },
    ]);
  });

  it('a query matcher runs on the tree-sitter tree', () => {
    const [row] = only(js('function f(html) { el.innerHTML = html; }\n'), 'js-inner-html');
    expect(row).toMatchObject({ rule_id: 'js-inner-html', start_line: 1, end_line: 1, arg_kind: 'nonliteral', sanitised: 0 });
  });

  it('accepts a tree the caller already parsed', () => {
    const text = 'function f(html) { el.innerHTML = html; }\n';
    const tree = defaultGrammars().parse('javascript', text);
    try {
      const rows = matchFile({ catalogue: compiled.javascript, language: 'javascript', path: 'src/a.js', text, tree });
      expect(only(rows, 'js-inner-html')).toHaveLength(1);
      expect(tree.rootNode).toBeTruthy(); // still owned by the caller
    } finally {
      tree.delete();
    }
  });

  it('a regex matcher runs on file text, only for the files it names, with a null arg_kind', () => {
    const text = 'X = 1\nDEBUG = True\n';
    expect(only(py(text, { path: 'proj/settings.py' }), 'py-django-debug')).toEqual([
      { rule_id: 'py-django-debug', start_line: 2, end_line: 2, arg_kind: null, sanitised: 0, suppressed_inline: 0 },
    ]);
    expect(only(py(text, { path: 'proj/views.py' }), 'py-django-debug')).toEqual([]);
  });

  it('sanitised is 1 when a sanitiser is on the argument path', () => {
    const [row] = only(py('import subprocess, shlex\ndef h(name):\n    subprocess.run("ls " + shlex.quote(name), shell=True)\n'), 'py-subprocess-shell');
    expect(row.sanitised).toBe(1);
    expect(row.arg_kind).toBe('interpolated');
  });

  it('returns no source text', () => {
    const rows = js("const cp = require('child_process');\nfunction f(cmd) { cp.exec(cmd); }\n");
    for (const r of rows) expect(Object.keys(r).sort()).toEqual(['arg_kind', 'end_line', 'rule_id', 'sanitised', 'start_line', 'suppressed_inline']);
  });
});

describe('interpolated evidence (AC3)', () => {
  const jsSql = (expr) => only(js(`function f(id, db) { db.query(${expr}); }\n`), 'js-sql-string')[0]?.arg_kind;
  const pySql = (expr) => only(py(`def f(cur, id):\n    cur.execute(${expr})\n`), 'py-sql-string')[0]?.arg_kind;

  it('template literals', () => {
    expect(jsSql('`select * from t where id = ${id}`')).toBe('interpolated');
  });

  it('f-strings', () => {
    expect(pySql('f"select * from t where id = {id}"')).toBe('interpolated');
  });

  it('+ concatenation', () => {
    expect(jsSql("'select * from t where id = ' + id")).toBe('interpolated');
    expect(pySql('"select * from t where id = " + id')).toBe('interpolated');
  });

  it('format calls', () => {
    expect(pySql('"select * from t where id = {}".format(id)')).toBe('interpolated');
    expect(pySql('"select * from t where id = %s" % id')).toBe('interpolated');
    expect(jsSql("util.format('select * from t where id = %s', id)")).toBe('interpolated');
  });

  it('constant-only string building stays literal (and the SQL rule ignores it)', () => {
    expect(jsSql("'select * from t ' + 'where id = 1'")).toBeUndefined();
    expect(pySql('"select * from t where id = 1"')).toBeUndefined();
  });
});

describe('source evidence from the per-framework source lists, same function (AC3)', () => {
  const jsExec = (body) => only(js(`const cp = require('child_process');\n${body}\n`), 'js-child-process-exec').map((r) => r.arg_kind);

  it('Express req.* and Koa ctx.* members', () => {
    expect(jsExec('function h(req) { cp.exec(req.query.cmd); }')).toEqual(['source']);
    expect(jsExec('function h(ctx) { cp.exec(ctx.request.body.cmd); }')).toEqual(['source']);
  });

  it('a source assigned to a local in the same function', () => {
    expect(jsExec('function h(req) { const c = req.body.cmd; cp.exec(`ls ${c}`); }')).toEqual(['source']);
  });

  it('a source in another function is not a source here', () => {
    expect(jsExec('function a(req) { const c = req.body.cmd; }\nfunction b(c) { cp.exec(c); }')).toEqual(['nonliteral']);
  });

  it('Flask and Django request.* members', () => {
    const flask = only(py('import os\ndef h():\n    os.system("ls " + request.args.get("d"))\n'), 'py-os-system');
    expect(flask.map((r) => r.arg_kind)).toEqual(['source']);
    const django = only(py('import os\ndef h(request):\n    os.system(request.GET["d"])\n'), 'py-os-system');
    expect(django.map((r) => r.arg_kind)).toEqual(['source']);
  });

  it('FastAPI Query() defaults and route parameters', () => {
    const q = only(py('import os\nfrom fastapi import Query\ndef h(d: str = Query(None)):\n    os.system(d)\n'), 'py-os-system');
    expect(q.map((r) => r.arg_kind)).toEqual(['source']);
    const route = only(py('import os\n@router.get("/x")\ndef h(d: str):\n    os.system(d)\n'), 'py-os-system');
    expect(route.map((r) => r.arg_kind)).toEqual(['source']);
  });
});

describe('inline suppression (AC4)', () => {
  const exec = "const cp = require('child_process');\n";

  it('a comment on the match line suppresses the rule', () => {
    const [row] = only(js(`${exec}function f(c) { cp.exec(c); } // insight-ignore: js-child-process-exec\n`), 'js-child-process-exec');
    expect(row.suppressed_inline).toBe(1);
  });

  it('a comment on the line above suppresses the rule', () => {
    const [row] = only(js(`${exec}function f(c) {\n  // insight-ignore: js-child-process-exec\n  cp.exec(c);\n}\n`), 'js-child-process-exec');
    expect(row.suppressed_inline).toBe(1);
  });

  it('a comma-separated list suppresses each rule named, and only those', () => {
    const text = `${exec}function f(c, el) {\n  // insight-ignore: js-eval, js-child-process-exec\n  cp.exec(c);\n  // insight-ignore: js-eval\n  el.innerHTML = c;\n}\n`;
    const rows = js(text);
    expect(only(rows, 'js-child-process-exec')[0].suppressed_inline).toBe(1);
    expect(only(rows, 'js-inner-html')[0].suppressed_inline).toBe(0);
  });

  it('a comment two lines above does not suppress', () => {
    const [row] = only(js(`${exec}// insight-ignore: js-child-process-exec\n\nfunction f(c) { cp.exec(c); }\n`), 'js-child-process-exec');
    expect(row.suppressed_inline).toBe(0);
  });

  it('works with Python # comments and on regex rules', () => {
    const [eval_] = only(py('def f(x):\n    return eval(x)  # insight-ignore: py-eval\n'), 'py-eval');
    expect(eval_.suppressed_inline).toBe(1);
    const [debug] = only(py('# insight-ignore: py-django-debug\nDEBUG = True\n', { path: 'proj/settings.py' }), 'py-django-debug');
    expect(debug.suppressed_inline).toBe(1);
  });

  it('works with a JSX block comment', () => {
    const text = 'export const A = ({ h }) => (\n  <div>\n    {/* insight-ignore: js-dangerously-set-html */}\n    <p dangerouslySetInnerHTML={{ __html: h }} />\n  </div>\n);\n';
    const rows = only(js(text, { path: 'src/a.tsx', language: 'tsx' }), 'js-dangerously-set-html');
    expect(rows).toHaveLength(1);
    expect(rows[0].suppressed_inline).toBe(1);
  });

  it('the directive must be in a comment, not plain code text', () => {
    expect(findInlineSuppressions("const s = 'insight-ignore: js-eval';\n").size).toBe(0);
  });

  it('findInlineSuppressions maps 1-based lines to the rule ids named', () => {
    const map = findInlineSuppressions('a\n# insight-ignore: py-eval,py-os-system\nb // insight-ignore:js-eval\n');
    expect([...map.get(2)].sort()).toEqual(['py-eval', 'py-os-system']);
    expect([...map.get(3)]).toEqual(['js-eval']);
    expect(map.has(1)).toBe(false);
  });
});
