<script setup>
// Read-only code viewer on CodeMirror 6 (Architecture §2). Reproduces the
// prototype's hand-built code panes:
//  - variant "ask":  line numbers + cited-range highlight (mint tint, 2px mint bar)
//  - variant "file": line numbers + per-line complexity heat bar + blame-age strip,
//                    plus the same range highlight for a function's lines (FR-017)
//                    and, when the file has any, a secret-finding marker gutter
//                    (epic 9 FR-059), and beside it a security-finding marker
//                    gutter (epic 29, SECF-012). The document itself is never masked.
// Token colours follow the prototype's tokenizer (keywords blue, types yellow,
// strings green, numbers orange, comments muted). See docs/Architecture/prototype-port.md.
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { EditorState, RangeSetBuilder } from '@codemirror/state';
import { EditorView, lineNumbers, gutter, GutterMarker, Decoration, ViewPlugin } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { languageExtension } from '../lib/codeLanguage.js';
import { heatBarStyle } from '../lib/complexityHeat.js';
import { SECURITY_MARKER_ICON } from '../lib/securityGutterModel.js';

const props = defineProps({
  code: { type: String, default: '' },
  start: { type: Number, default: 1 },
  variant: { type: String, default: 'ask' }, // 'ask' | 'file'
  /** First and last line (document numbering) to highlight; 0 = none. Variant "file" also scrolls hlA into view. */
  hlA: { type: Number, default: 0 },
  hlB: { type: Number, default: 0 },
  /** Changes whenever the caller wants the highlight scrolled into view again, even for the same lines. */
  hlKey: { type: [Number, String], default: 0 },
  /** (lineNo) => heat 0..1 from the file's functions (lib/complexityHeat.js); null = prototype heuristic. */
  heat: { type: Function, default: null },
  /** (lineNo) => { bg, tip } | null for the blame-age strip (variant "file", lib/ownershipModel.js blameLineFn); null = no blame. */
  blame: { type: Function, default: null },
  /** (lineNo) => { tone, fg, tip } | null for the secret-finding gutter (variant "file", lib/secretGutterModel.js secretLineFn); null = no gutter. */
  secrets: { type: Function, default: null },
  /** (lineNo) => { severity, fg, tip } | null for the security-finding gutter (variant "file", lib/securityGutterModel.js securityLineFn); null = no gutter. */
  security: { type: Function, default: null },
  /** raw_blob.language id (see lib/codeLanguage.js); unknown ids render as plain text. */
  language: { type: String, default: 'typescript' },
});

/**
 * secret-hover: line number under the pointer, or null on leave. secret-select: the clicked marker's line.
 * security-select: the clicked security marker's line (SECF-012).
 * cursor-line: the line (document numbering) the cursor moved to, by click or keyboard (CALLG-009).
 */
const emit = defineEmits(['secret-hover', 'secret-select', 'security-select', 'cursor-line']);

const host = ref(null);
let view = null;

const highlight = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--om-text-muted)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--om-tone-green-fg)' },
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword, t.operatorKeyword, t.bool, t.null, t.self], color: 'var(--om-tone-blue-fg)' },
  { tag: [t.typeName, t.className, t.namespace], color: 'var(--om-tone-yellow-fg)' },
  { tag: [t.number], color: 'var(--om-tone-orange-fg)' },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator, t.derefOperator], color: 'var(--om-text-label)' },
]);

// Prototype heat (0..1): branch keywords and indentation per line. Used only
// when no `heat` function is given.
function heatOf(line) {
  const ind = line.match(/^ */)[0].length / 2;
  const br = (line.match(/\b(if|for|while|case|catch)\b|\?\?|\?\.|&&|\|\|/g) || []).length;
  return line.trim() ? Math.min(8, br * 2 + Math.max(0, ind - 1)) / 8 : 0;
}
function lineHeat(v, line) {
  if (props.heat) return props.heat(lineNo(v, line.from));
  return heatOf(v.state.doc.sliceString(line.from, line.to));
}

class HeatMarker extends GutterMarker {
  constructor(heat) { super(); this.heat = heat; }
  eq(o) { return o.heat === this.heat; }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'cv-heat-wrap';
    const bar = document.createElement('span');
    bar.className = 'cv-heat-bar';
    const st = heatBarStyle(this.heat);
    bar.style.width = st.width;
    bar.style.background = st.background;
    wrap.appendChild(bar);
    return wrap;
  }
}
// Blame-age strip: colour and tooltip come from the `blame` prop; a line
// without blame gets the inset colour.
class AgeMarker extends GutterMarker {
  constructor(mark) { super(); this.bg = mark?.bg ?? 'var(--om-inset)'; this.tip = mark?.tip ?? 'No blame for this line'; }
  eq(o) { return o.bg === this.bg && o.tip === this.tip; }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cv-age-bar';
    el.style.background = this.bg;
    el.title = this.tip;
    return el;
  }
}

// Secret-finding marker: tone colour from the `secrets` prop; hover and click
// report the line so the caller can show its finding panel.
class SecretMarker extends GutterMarker {
  constructor(mark, line) { super(); this.mark = mark; this.line = line; }
  eq(o) { return o.line === this.line && o.mark.tone === this.mark.tone && o.mark.tip === this.mark.tip; }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cv-secret-mark mdi ' + (this.mark.tone === 'critical' ? 'mdi-alert-octagon' : 'mdi-alert');
    el.dataset.tone = this.mark.tone;
    el.dataset.line = String(this.line);
    el.style.color = this.mark.fg;
    el.title = this.mark.tip;
    el.addEventListener('mouseenter', () => emit('secret-hover', this.line));
    el.addEventListener('mouseleave', () => emit('secret-hover', null));
    el.addEventListener('click', (e) => { e.stopPropagation(); emit('secret-select', this.line); });
    return el;
  }
}

// Security-finding marker (SECF-012): a shield in its own gutter beside the
// secret markers, coloured by the line's worst severity; a click reports the
// line so the caller can open its finding panel.
class SecurityMarker extends GutterMarker {
  constructor(mark, line) { super(); this.mark = mark; this.line = line; }
  eq(o) { return o.line === this.line && o.mark.severity === this.mark.severity && o.mark.tip === this.mark.tip; }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cv-security-mark mdi ' + SECURITY_MARKER_ICON;
    el.dataset.severity = this.mark.severity;
    el.dataset.line = String(this.line);
    el.style.color = this.mark.fg;
    el.title = this.mark.tip;
    el.addEventListener('click', (e) => { e.stopPropagation(); emit('security-select', this.line); });
    return el;
  }
}

function lineNo(view, pos) {
  return view.state.doc.lineAt(pos).number + props.start - 1;
}

// Highlights lines hlA..hlB (document numbering): the cited range in "ask",
// the opened function's lines in "file".
function citeHighlight() {
  const deco = Decoration.line({ class: 'cv-cited' });
  return ViewPlugin.fromClass(
    class {
      constructor(v) { this.decorations = this.build(v); }
      update(u) { if (u.docChanged) this.decorations = this.build(u.view); }
      build(v) {
        const b = new RangeSetBuilder();
        if (!props.hlA) return b.finish();
        for (let i = 1; i <= v.state.doc.lines; i++) {
          const n = i + props.start - 1;
          if (n >= props.hlA && n <= props.hlB) {
            const l = v.state.doc.line(i);
            b.add(l.from, l.from, deco);
          }
        }
        return b.finish();
      }
    },
    { decorations: (p) => p.decorations },
  );
}

const theme = (variant) =>
  EditorView.theme({
    '&': { fontSize: variant === 'file' ? '.74rem' : '.72rem', background: 'transparent', color: 'var(--om-text)', height: '100%' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: variant === 'file' ? '1.7' : '1.65', padding: variant === 'file' ? '6px 0' : '8px 0', overflow: 'auto' },
    '.cm-content': { padding: '0', caretColor: 'transparent' },
    '.cm-line': { padding: '0 16px 0 0' },
    ...(variant === 'file' ? { '.cm-line:hover': { background: 'var(--om-white-04)' } } : {}),
    '.cm-gutters': { background: 'transparent', border: 'none', color: 'var(--om-gray-400)', userSelect: 'none' },
    '.cm-lineNumbers .cm-gutterElement': {
      width: variant === 'file' ? '40px' : '44px', boxSizing: 'border-box', padding: variant === 'file' ? '0 8px 0 0' : '0 12px 0 0', textAlign: 'right', minWidth: '0',
    },
    '.cm-gutter.cv-heat': { width: '28px' },
    '.cv-heat .cm-gutterElement': { display: 'flex', alignItems: 'center', height: '100%' },
    '.cv-heat-wrap': { display: 'flex', alignItems: 'center', height: '100%' },
    '.cv-heat-bar': { display: 'block', height: '6px', borderRadius: '1px' },
    '.cm-gutter.cv-secret': { width: '16px' },
    '.cv-secret .cm-gutterElement': { display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0' },
    '.cv-secret-mark': { fontSize: '.78rem', lineHeight: '1', cursor: 'pointer' },
    '.cm-gutter.cv-security': { width: '16px' },
    '.cv-security .cm-gutterElement': { display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0' },
    '.cv-security-mark': { fontSize: '.78rem', lineHeight: '1', cursor: 'pointer' },
    '.cm-gutter.cv-age': { width: '4px', marginRight: '12px' },
    '.cv-age .cm-gutterElement': { padding: '0' },
    '.cv-age-bar': { display: 'block', width: '4px', height: '100%' },
    '.cv-cited': { background: 'rgba(109,212,160,.09)', boxShadow: 'inset 2px 0 0 var(--om-mint)' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { background: 'rgba(91,155,213,.25)' },
  });

function extensions() {
  const ext = [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    languageExtension(props.language) ?? [],
    syntaxHighlighting(highlight),
    theme(props.variant),
    ...(props.variant === 'file' && props.secrets
      ? [gutter({
        class: 'cv-secret',
        lineMarker: (v, line) => {
          const n = lineNo(v, line.from);
          const mark = props.secrets(n);
          return mark ? new SecretMarker(mark, n) : null;
        },
      })]
      : []),
    ...(props.variant === 'file' && props.security
      ? [gutter({
        class: 'cv-security',
        lineMarker: (v, line) => {
          const n = lineNo(v, line.from);
          const mark = props.security(n);
          return mark ? new SecurityMarker(mark, n) : null;
        },
      })]
      : []),
    lineNumbers({ formatNumber: (n) => String(n + props.start - 1) }),
    citeHighlight(),
    // The cursor (selection head) line, for "the function at the cursor" (Files → Call graph).
    EditorView.updateListener.of((u) => {
      if (u.selectionSet) emit('cursor-line', lineNo(u.view, u.state.selection.main.head));
    }),
    EditorView.domEventHandlers({
      click: (e, v) => {
        const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos != null) emit('cursor-line', lineNo(v, pos));
        return false;
      },
    }),
  ];
  if (props.variant === 'file') {
    ext.push(
      gutter({ class: 'cv-heat', lineMarker: (v, line) => new HeatMarker(lineHeat(v, line)) }),
      gutter({ class: 'cv-age', lineMarker: (v, line) => new AgeMarker(props.blame ? props.blame(lineNo(v, line.from)) : null) }),
    );
  }
  return ext;
}

// FR-017 / FR-065: bring the first highlighted line into view (the opened
// function in "file", the cited lines in "ask").
function scrollToHighlight() {
  if (!props.hlA || !view) return;
  const doc = view.state.doc;
  const n = Math.min(doc.lines, Math.max(1, props.hlA - props.start + 1));
  view.dispatch({ effects: EditorView.scrollIntoView(doc.line(n).from, { y: 'start', yMargin: 48 }) });
}

function mount() {
  view?.destroy();
  view = new EditorView({ parent: host.value, state: EditorState.create({ doc: props.code, extensions: extensions() }) });
  scrollToHighlight();
}

onMounted(mount);
watch(() => [props.code, props.start, props.hlA, props.hlB, props.hlKey, props.heat, props.blame, props.secrets, props.security, props.variant, props.language], mount);
onBeforeUnmount(() => view?.destroy());
</script>

<template>
  <div ref="host" class="cv-host" style="height:100%;min-height:0"></div>
</template>
