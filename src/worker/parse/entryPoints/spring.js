// Spring scheduled jobs and message listeners (FLOW-008, epic 27 FR-171), for Java.
//
// Applies to a file that imports from `org.springframework` (so a
// `@Scheduled` from another library is not taken for Spring). A method
// annotated with
//   @Scheduled       kind job,     rule spring_scheduled
//   @KafkaListener   kind message, rule spring_kafka_listener   (topics / topicPattern)
//   @RabbitListener  kind message, rule spring_rabbit_listener  (queues)
//   @JmsListener     kind message, rule spring_jms_listener     (destination)
// is an entry point. The handler is the method's symbol (handler_text its
// qualified name, `Class.method`). A job's label is the handler; a
// listener's is `<transport>: <destinations>` when they are string literals
// (one or a `{...}` array), else `<transport>: <handler>` (a constant or a
// property placeholder resolved at runtime). The line is the annotation's.
// Class-level @KafkaListener / @RabbitListener (with @KafkaHandler /
// @RabbitHandler methods) are not read.
import { annotations, javaStrings } from '../routes/spring.js';
import { lineOf, methodSymbolIndex, walk } from '../routes/common.js';
import { capLabel, familyEntry } from './common.js';

const SPRING = 'org.springframework';

/** Annotation → { kind, rule, transport, keys } (keys: the attributes naming the destinations, in order). */
const ANNOTATIONS = new Map([
  ['Scheduled', { kind: 'job', rule: 'spring_scheduled' }],
  ['KafkaListener', { kind: 'message', rule: 'spring_kafka_listener', transport: 'kafka', keys: ['topics', 'topicPattern'] }],
  ['RabbitListener', { kind: 'message', rule: 'spring_rabbit_listener', transport: 'rabbit', keys: ['queues'] }],
  ['JmsListener', { kind: 'message', rule: 'spring_jms_listener', transport: 'jms', keys: ['destination'] }],
]);

const CLASS_TYPES = new Set(['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration']);

function enclosingTypeName(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (CLASS_TYPES.has(n.type)) return n.childForFieldName('name')?.text ?? null;
  }
  return null;
}

/** Literal destinations of a listener annotation, or null. */
function destinations(a, keys) {
  for (const key of keys) {
    const value = a.named.get(key);
    if (!value) continue;
    const list = javaStrings(value);
    return list && list.length > 0 ? list : null;
  }
  return null;
}

/** @param {{ root: object, symbols: Array<object>, imports?: Array<{specifier: string}> }} args */
export function detectSpringJobs({ root, symbols, imports = [] }) {
  if (!imports.some((i) => i.specifier === SPRING || i.specifier.startsWith(`${SPRING}.`))) return [];
  const out = [];
  walk(root, (method) => {
    if (method.type !== 'method_declaration') return true;
    const methodName = method.childForFieldName('name')?.text;
    const className = enclosingTypeName(method);
    if (!methodName || !className) return true;
    for (const a of annotations(method)) {
      const spec = ANNOTATIONS.get(a.name);
      if (!spec) continue;
      const index = methodSymbolIndex(symbols, className, methodName);
      const handlerText = index === null ? `${className}.${methodName}` : symbols[index].qualifiedName;
      let label = handlerText;
      if (spec.kind === 'message') label = `${spec.transport}: ${(destinations(a, spec.keys) ?? [handlerText]).join(', ')}`;
      out.push(familyEntry({ kind: spec.kind, rule: spec.rule, label: capLabel(label), handlerSymbolIndex: index, handlerText, line: lineOf(a.node) }));
    }
    return true;
  });
  return out;
}
