// XLAP-001 spike: `error-handling/swallowed-exception`, written once over
// Handler records (adapters.mjs) and run on every adapter language.
//
// Biased towards silence (plan §1a). A handler is a *candidate* when its body
// does nothing with the error. Then every known legitimate reason to ignore an
// error is checked; any one of them makes the finding `suppressed` with the
// reason recorded (kept for labelling, never shown). Only an `empty` handler
// with no excuse is `shown`. `fallback` handlers (return a default, continue,
// break) are recorded as a separate, never-shown variant so labelling can show
// whether they deserve a rule of their own.

// Library model (plan §3.2): per-language knowledge, not rule logic.
export const MODEL = Object.freeze({
  // A binding name that states the error is ignored on purpose.
  intentNames: /^(_+\w*|ignored?\w*|expected\w*|unused\w*|ok|_e|_err|_ex)$/i,
  // Exceptions whose whole meaning is "this optional thing is absent / done".
  expectedTypes: {
    python: ['ImportError', 'ModuleNotFoundError', 'StopIteration', 'StopAsyncIteration', 'GeneratorExit', 'KeyboardInterrupt',
      'FileNotFoundError', 'FileExistsError', 'ProcessLookupError', 'asyncio.CancelledError', 'CancelledError',
      'NotImplementedError', 'AttributeError'],
    java: ['CloneNotSupportedException', 'UnsupportedEncodingException', 'NoSuchFieldException',
      'NoSuchMethodException', 'ClassNotFoundException'],
  },
  // v2 (after labelling round 1): calls with no effect outside the function —
  // parsing, converting, looking up, building in-memory values. Swallowing a
  // failure of these is the "try-parse, fall back" idiom, not a lost error.
  pureCallees: /^(JSON\.parse|parse|loads|load_json|literal_eval|int|float|str|bool|Number|parseInt|parseFloat|BigInt|Decimal|decodeURIComponent|decodeURI|encodeURIComponent|atob|btoa|URL|URLSearchParams|Date|fromisoformat|strptime|fromtimestamp|valueOf|parseLong|parseDouble|parseBoolean|parseInteger|index|getattr|getAttribute|search|match|group|groups|split|strip|replace|lower|upper|trim|weekday|append|push|add|extend|keys|values|items|len|abs|round|min|max|isoformat|toString|toISOString|normalize|exists|stat|statSync|existsSync|accessSync|realpath|realpathSync)$/,
  // Calls whose failure is routinely irrelevant: closing, deleting, stopping.
  cleanupCallees: /^(close|closeQuietly|dispose|destroy|release|unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync|remove|removeChild|delete|deleteIfExists|cleanup|shutdown|shutdownNow|disconnect|kill|abort|unsubscribe|off|removeListener|removeEventListener|terminate|stop|quit|end|flush|revokeObjectURL|clearTimeout|clearInterval|cancel)$/,
});

const isExpectedType = (h) => {
  const list = MODEL.expectedTypes[h.language] ?? [];
  return h.caughtTypes.length > 0 && h.caughtTypes.every((t) => list.includes(t) || list.includes(t.split('.').pop()));
};

// Error types that mean "the input value was malformed or absent", per language.
const VALUE_ERRORS = new Set([
  'ValueError', 'JSONDecodeError', 'KeyError', 'IndexError', 'LookupError', 'UnicodeDecodeError', 'UnicodeEncodeError', 'InvalidOperation',
  'NumberFormatException', 'DateTimeParseException', 'ParseException', 'IllegalArgumentException', 'NoSuchElementException', 'ArrayIndexOutOfBoundsException',
]);

const CATCH_ALL = new Set(['Exception', 'BaseException', 'Throwable', 'Error', 'RuntimeException', 'java.lang.Exception']);

/**
 * Judges one Handler.
 * @returns {null | {variant: 'empty'|'fallback', shown: boolean, suppressedBy: string[], catchAll: boolean}}
 */
export function swallowedException(h) {
  if (h.statements.some((s) => s === 'other')) return null; // the handler does something
  if (h.bindingUsed) return null;
  const variant = h.statements.every((s) => s === 'pass') ? 'empty' : 'fallback';

  const suppressedBy = [];
  if (h.hasComment) suppressedBy.push('commented');
  if (h.binding && MODEL.intentNames.test(h.binding)) suppressedBy.push('intent-name');
  if (isExpectedType(h)) suppressedBy.push('expected-type');
  if (h.inCleanup) suppressedBy.push('in-finally');
  const cleanupOrPure = (c) => MODEL.cleanupCallees.test(c) || MODEL.pureCallees.test(c);
  if (h.tryCalls.some((c) => MODEL.cleanupCallees.test(c)) && h.tryCalls.every(cleanupOrPure)) suppressedBy.push('best-effort-cleanup');
  if (h.tryImportsOnly) suppressedBy.push('optional-import');
  if (h.tryStatementCount === 0) suppressedBy.push('empty-try');
  // v2: the protected code has no effect outside the function, so nothing is lost.
  if (!suppressedBy.includes('best-effort-cleanup') && !suppressedBy.includes('optional-import') && h.tryCalls.every((c) => MODEL.pureCallees.test(c))) suppressedBy.push('no-side-effect');
  // v2: JS `catch {}` with no binding (ES2019) is written on purpose: the author removed the error variable.
  if (h.optionalBinding) suppressedBy.push('optional-binding');
  // v3: only "this input was not valid" errors are caught. They can only mean the
  // value failed to parse or look up, so ignoring them is the try-parse idiom by
  // construction, whatever else the protected code calls.
  if (h.caughtTypes.length > 0 && h.caughtTypes.every((t) => VALUE_ERRORS.has(t.split('.').pop()))) suppressedBy.push('value-error-only');

  const catchAll = h.bareCatchAll || h.caughtTypes.some((t) => CATCH_ALL.has(t));
  return { variant, shown: variant === 'empty' && suppressedBy.length === 0, suppressedBy, catchAll };
}
