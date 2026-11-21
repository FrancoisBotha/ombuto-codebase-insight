// Celery tasks (FLOW-008, epic 27 FR-171), for Python: kind job, rule celery_task.
//
// A function decorated (with or without arguments) with
//   @shared_task         when `shared_task` is imported from celery
//   @celery.shared_task  when the file imports celery
//   @<app>.task          when the file imports celery, or <app> is imported
//                        from the project's Celery module (a module whose last
//                        part is `celery`: `from .celery import app`,
//                        `from proj.celery import app`, the layout the Celery
//                        docs recommend)
// is a task. Other `task` decorators (invoke's `@task`, a Flask app's
// `@app.task`) are not. The handler is the function's symbol; label and
// handler_text are its qualified name; the line is the decorator's.
import { findHandlerSymbol, lineOf, walk } from '../routes/common.js';
import { capLabel, familyEntry } from './common.js';

const isCelery = (specifier) => specifier === 'celery' || specifier.startsWith('celery.');
/** `celery`, `.celery`, `proj.celery`, `..proj.celery` (the module), not `celery.x`. */
const isCeleryModule = (specifier) => /(^|\.)celery$/.test(specifier);

/** The decorator's callee (`@x.task(...)` → `x.task`), as an identifier or attribute node, or null. */
function decoratorTarget(decorator) {
  let expr = decorator.namedChildren.find((c) => c.type !== 'comment');
  if (expr?.type === 'call') expr = expr.childForFieldName('function');
  return expr?.type === 'identifier' || expr?.type === 'attribute' ? expr : null;
}

/** True when the decorator marks a Celery task in a file with `imports`. */
function isTaskDecorator(decorator, imports) {
  const target = decoratorTarget(decorator);
  if (!target) return false;
  const importsCelery = imports.some((i) => isCelery(i.specifier));
  if (target.type === 'identifier') {
    return target.text === 'shared_task' && imports.some((i) => isCelery(i.specifier) && (i.importedNames ?? []).includes('shared_task'));
  }
  const object = target.childForFieldName('object');
  const attribute = target.childForFieldName('attribute')?.text;
  if (object?.type !== 'identifier') return false;
  if (attribute === 'shared_task') return object.text === 'celery' && importsCelery;
  if (attribute !== 'task') return false;
  return importsCelery || imports.some((i) => isCeleryModule(i.specifier) && (i.importedNames ?? []).includes(object.text));
}

/** @param {{ root: object, symbols: Array<object>, imports?: Array<{specifier: string, importedNames?: string[]|null}> }} args */
export function detectCeleryTasks({ root, symbols, imports = [] }) {
  const out = [];
  walk(root, (node) => {
    if (node.type !== 'decorated_definition') return true;
    const fn = node.childForFieldName('definition');
    if (fn?.type !== 'function_definition') return true;
    const name = fn.childForFieldName('name')?.text;
    if (!name) return true;
    const decorator = node.namedChildren.find((c) => c.type === 'decorator' && isTaskDecorator(c, imports));
    if (!decorator) return true;
    const first = lineOf(node);
    const last = lineOf(fn);
    const index = findHandlerSymbol(symbols, (s) => s.name === name && s.startLine >= first && s.startLine <= last);
    const handlerText = index === null ? name : symbols[index].qualifiedName;
    out.push(familyEntry({ kind: 'job', rule: 'celery_task', label: capLabel(handlerText), handlerSymbolIndex: index, handlerText, line: lineOf(decorator) }));
    return true;
  });
  return out;
}
