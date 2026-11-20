// Which help questions are about the code itself (epic 21 HELP-008, FR-146).
// The help chatbot only knows the screen's help, the glossary and what the
// screen shows; a question about how the code works belongs in Ask the
// Codebase, which retrieves and cites the code. This is a fixed rule over the
// question text, not a model call, so it is fast, testable and sends nothing.
//
// A question is a code question when it asks where something is defined,
// called or implemented, what a named function / method / class does, how the
// code works, or asks to see, change, fix or write code. A question that only
// mentions a file or a metric of a function ("why is this function's
// complexity high?") is about the screen and stays in help.

const CODE_PATTERNS = Object.freeze([
  // A call or code fragment: foo(), `foo`, foo.bar()
  /\b[A-Za-z_$][\w$.]*\(\s*\)/,
  /`[^`]+`/,
  // Where something lives in the code
  /\bwhere\s+(?:is|are|'s|do|does)\b.*\b(?:defined|declared|implemented|called|used|handled|set|created|initiali[sz]ed|stored)\b/i,
  // How the code (or a part of it) works or is built
  /\bhow\s+(?:does|do|is|are)\s+(?:the|this|that|my|our)\s+(?:code|function|method|class|module|component|handler|endpoint|api|implementation)\b/i,
  /\bhow\s+(?:is|are)\s+.+\s+implemented\b/i,
  // What a named piece of code does
  /\bwhat\s+does\s+(?:the|this|that)\s+\S+\s+(?:function|method|class|module|component)\s+do\b/i,
  /\bwhat\s+does\s+(?:the|this|that)\s+(?:code|function|method|class)\s+do\b/i,
  // Which code does something
  /\b(?:which|what)\s+(?:function|method|class|file|module|code)s?\s+(?:calls?|handles?|implements?|defines?|uses?|sends?|reads?|writes?|creates?|validates?)\b/i,
  /\bwho\s+calls\b/i,
  // Show, change or write code
  /\bshow\s+(?:me\s+)?(?:the\s+)?(?:code|source|implementation)\b/i,
  /\b(?:source\s+code|in\s+the\s+code(?:base)?|the\s+codebase)\b/i,
  /\b(?:refactor|rewrite|debug)\b/i,
  /\bfix\s+(?:the|this|that|a)\s+(?:bug|error|code|function|test)\b/i,
  /\bwrite\s+(?:a|an|the|some)\s+(?:test|function|method|class|code|query)\b/i,
]);

/**
 * True when `question` is about the code itself, by the fixed rule above.
 * @param {string} question
 */
export function isCodeQuestion(question) {
  const q = typeof question === 'string' ? question.trim() : '';
  if (q === '') return false;
  return CODE_PATTERNS.some((re) => re.test(q));
}

/**
 * The handoff suggestion for a code question: open Ask the Codebase with the
 * question prefilled.
 * @param {string} question
 * @returns {{target: 'ask', question: string, message: string}}
 */
export function handoffFor(question) {
  return {
    target: 'ask',
    question: String(question ?? '').trim(),
    message: 'This looks like a question about the code itself. Ask the Codebase can answer it from the code, with citations.',
  };
}
