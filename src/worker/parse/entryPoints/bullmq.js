// BullMQ workers (FLOW-008, epic 27 FR-171), for TS / JS / TSX: kind message,
// rule bullmq_worker.
//
// In a file that imports or requires `bullmq`, each `new Worker(queue,
// processor, ...)` (also `new bullmq.Worker(...)` through a namespace) is a
// message consumer, unless `Worker` is imported by name from another module
// (worker_threads, a web worker shim). The label is the queue name: the
// string for a literal, the source text otherwise (a constant). The handler
// is the processor: a function or method declared in this file resolves to
// its symbol (src/worker/parse/routes/common.js resolveHandler); an inline
// function or a sandboxed processor file keeps its source text with no
// symbol. A Worker without a processor (manual job fetching) is not read.
// The line is the `new` expression's.
import { callArguments, lineOf, resolveHandler, stringValue, walk } from '../routes/common.js';
import { capLabel, familyEntry } from './common.js';

const BULLMQ = 'bullmq';

/** True when the constructor names BullMQ's Worker. */
function isWorkerConstructor(ctor, imports) {
  if (ctor?.type === 'member_expression') return ctor.childForFieldName('property')?.text === 'Worker';
  if (ctor?.type !== 'identifier' || ctor.text !== 'Worker') return false;
  return !imports.some((i) => i.specifier !== BULLMQ && (i.importedNames ?? []).includes('Worker'));
}

/** @param {{ root: object, symbols: Array<object>, imports?: Array<{specifier: string, importedNames?: string[]|null}> }} args */
export function detectBullMqWorkers({ root, symbols, imports = [] }) {
  if (!imports.some((i) => i.specifier === BULLMQ)) return [];
  const out = [];
  walk(root, (node) => {
    if (node.type !== 'new_expression' || !isWorkerConstructor(node.childForFieldName('constructor'), imports)) return true;
    const [queue, processor] = callArguments(node);
    if (!queue || !processor) return true;
    const { handlerSymbolIndex, handlerText } = resolveHandler(processor, symbols);
    out.push(
      familyEntry({
        kind: 'message',
        rule: 'bullmq_worker',
        label: capLabel(stringValue(queue) ?? queue.text),
        handlerSymbolIndex,
        handlerText,
        line: lineOf(node),
      }),
    );
    return true;
  });
  return out;
}
