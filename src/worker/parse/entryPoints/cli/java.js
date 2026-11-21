// Java CLI commands (FLOW-006, FR-171).
//
//   picocli  a file importing `picocli` (`picocli.CommandLine`,
//            `picocli.CommandLine.Command`):
//              - a class annotated `@Command` / `@CommandLine.Command` /
//                `@picocli.CommandLine.Command` with a no-argument `call()`
//                (Callable) or `run()` (Runnable) method: the handler is that
//                method. A @Command class without either (a parent that only
//                lists `subcommands`) is not an entry point;
//              - a method annotated `@Command` (a sub-command method): the
//                handler is the method itself.
//            The label is the annotation's `name`, else the class or method
//            name. Line: the annotated declaration (its annotations
//            included).
import { descendantsOfType, symbolIndexForNode } from '../common.js';
import { cliEntry, handlerFields, importsModule } from './common.js';

const DECLARATIONS = new Set(['class_declaration', 'method_declaration']);
const COMMAND_ANNOTATION = new Set(['Command', 'CommandLine.Command', 'picocli.CommandLine.Command']);
const HANDLER_METHODS = ['call', 'run'];

/** The @Command annotation on a declaration, or null. */
function commandAnnotation(decl) {
  const mods = decl.namedChildren.find((c) => c.type === 'modifiers');
  if (!mods) return null;
  return (
    mods.namedChildren.find(
      (c) => (c.type === 'annotation' || c.type === 'marker_annotation') && COMMAND_ANNOTATION.has(c.childForFieldName('name')?.text),
    ) ?? null
  );
}

/** The annotation's literal `name = "..."`, or null. */
function annotationName(annotation) {
  const args = annotation.childForFieldName('arguments');
  for (const pair of args?.namedChildren ?? []) {
    if (pair.type !== 'element_value_pair' || pair.childForFieldName('key')?.text !== 'name') continue;
    const value = pair.childForFieldName('value');
    if (value?.type === 'string_literal') return value.namedChildren.map((c) => c.text).join('') || null;
  }
  return null;
}

/** The class body's no-argument `call()` or `run()` method node, or null. */
function handlerMethod(classNode) {
  const body = classNode.childForFieldName('body');
  const methods = (body?.namedChildren ?? []).filter((c) => c.type === 'method_declaration');
  for (const wanted of HANDLER_METHODS) {
    const m = methods.find(
      (c) => c.childForFieldName('name')?.text === wanted && (c.childForFieldName('parameters')?.namedChildren.filter((p) => p.type !== 'comment').length ?? 0) === 0,
    );
    if (m) return m;
  }
  return null;
}

/** @param {{ root: object, symbols: Array<object>, imports: Array<{specifier: string}> }} args */
export function detectPicocliCommands({ root, symbols, imports }) {
  if (!importsModule(imports, 'picocli')) return [];
  const out = [];
  for (const decl of descendantsOfType(root, DECLARATIONS)) {
    const annotation = commandAnnotation(decl);
    if (!annotation) continue;
    const declName = decl.childForFieldName('name')?.text;
    if (!declName) continue;
    const method = decl.type === 'class_declaration' ? handlerMethod(decl) : decl;
    if (!method) continue;
    const methodName = method.childForFieldName('name').text;
    const index = symbolIndexForNode(symbols, method, 'method', methodName);
    out.push(
      cliEntry({
        rule: 'picocli',
        label: annotationName(annotation) ?? declName,
        ...handlerFields(symbols, index, `${decl.type === 'class_declaration' ? `${declName}.` : ''}${methodName}`),
        line: decl.startPosition.row + 1,
      }),
    );
  }
  return out;
}
