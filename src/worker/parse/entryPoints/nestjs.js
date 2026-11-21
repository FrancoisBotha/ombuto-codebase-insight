// NestJS scheduled jobs and microservice handlers (FLOW-008, epic 27 FR-171),
// for TS / JS / TSX. A class method decorated with
//   @Cron(...)            kind job,     rule nestjs_cron             (file imports @nestjs/schedule)
//   @Interval(...)        kind job,     rule nestjs_interval         (file imports @nestjs/schedule)
//   @MessagePattern(...)  kind message, rule nestjs_message_pattern  (file imports @nestjs/microservices)
//   @EventPattern(...)    kind message, rule nestjs_event_pattern    (file imports @nestjs/microservices)
// is an entry point, in any class (no @Controller / @Injectable needed). The
// handler is the method's symbol, handler_text `Class.method`. A job's label
// is the handler; a message handler's is its pattern: the string for a
// string literal, the source text for anything else (`{ cmd: 'sum' }`, a
// constant), the handler when there is no argument. The line is the
// decorator's. @Timeout (a one-off delay) is not an entry point family here.
import { decoratorCall } from '../routes/nestjs.js';
import { lineOf, methodSymbolIndex, namedChildren, stringValue, walk } from '../routes/common.js';
import { capLabel, familyEntry } from './common.js';

const DECORATORS = new Map([
  ['Cron', { kind: 'job', rule: 'nestjs_cron', module: '@nestjs/schedule' }],
  ['Interval', { kind: 'job', rule: 'nestjs_interval', module: '@nestjs/schedule' }],
  ['MessagePattern', { kind: 'message', rule: 'nestjs_message_pattern', module: '@nestjs/microservices' }],
  ['EventPattern', { kind: 'message', rule: 'nestjs_event_pattern', module: '@nestjs/microservices' }],
]);

const CLASS_TYPES = new Set(['class_declaration', 'abstract_class_declaration', 'class']);

/** @param {{ root: object, symbols: Array<object>, imports?: Array<{specifier: string}> }} args */
export function detectNestJobs({ root, symbols, imports = [] }) {
  const modules = new Set(imports.map((i) => i.specifier));
  if (![...DECORATORS.values()].some((d) => modules.has(d.module))) return [];
  const out = [];
  walk(root, (cls) => {
    if (!CLASS_TYPES.has(cls.type)) return true;
    const className = cls.childForFieldName('name')?.text;
    const body = cls.childForFieldName('body');
    if (!className || !body) return true;
    // Method decorators are siblings before the method in the class body (or children of it).
    let pending = [];
    for (const member of namedChildren(body)) {
      if (member.type === 'decorator') {
        pending.push(member);
        continue;
      }
      const decorators = [...pending, ...member.namedChildren.filter((c) => c.type === 'decorator')];
      pending = [];
      if (member.type !== 'method_definition') continue;
      const methodName = member.childForFieldName('name')?.text;
      if (!methodName) continue;
      for (const d of decorators) {
        const call = decoratorCall(d);
        const spec = call ? DECORATORS.get(call.name) : undefined;
        if (!spec || !modules.has(spec.module)) continue;
        const index = methodSymbolIndex(symbols, className, methodName);
        const handlerText = index === null ? `${className}.${methodName}` : symbols[index].qualifiedName;
        const pattern = call.args[0];
        const label = spec.kind === 'message' && pattern ? (stringValue(pattern) ?? pattern.text) : handlerText;
        out.push(familyEntry({ kind: spec.kind, rule: spec.rule, label: capLabel(label), handlerSymbolIndex: index, handlerText, line: lineOf(d) }));
      }
    }
    return true;
  });
  return out;
}
