// Sequence diagram view model (CALLG-006, epic 19 FR-133, handoff §12
// Renderers): lays out a sequence model (src/shared/diagrams/sequenceModel.js)
// as participants in a row, dashed lifelines under them, numbered call
// arrows, dashed return arrows, self-calls as a loop back to the same
// lifeline, and a dashed frame round each run of messages under a condition
// (opt / loop). Plain coordinates, no DOM: diagramSvg.js draws it for the
// canvas and the .svg / .png exports. No elkjs layout is needed. Pure and
// deterministic: the same model gives the same view.
import { readSequence, sequenceSegments } from '../../shared/diagrams/sequenceModel.js';
import { clip } from './boxDiagramModel.js';

export const SEQ_PARTICIPANT_WIDTH = 150;
export const SEQ_PARTICIPANT_HEIGHT = 32;
/** Gap between participant boxes. */
export const SEQ_COLUMN_GAP = 50;
/** Vertical space per message; a self-call takes SEQ_SELF_HEIGHT. */
export const SEQ_ROW_HEIGHT = 34;
export const SEQ_SELF_HEIGHT = 46;
/** Width of a self-call loop. */
export const SEQ_SELF_WIDTH = 34;
/** Space above a condition frame's first message (for its tag) and below its last. */
const BLOCK_TOP = 26;
const BLOCK_BOTTOM = 12;
/** How far a frame reaches past the lifelines it covers. */
const BLOCK_MARGIN = 24;
const FIRST_ROW = SEQ_PARTICIPANT_HEIGHT + 30;
const BOTTOM = 20;
/** Rough advance of an 11px monospace character, to fit self-call labels. */
const CHAR_WIDTH = 6.6;

export const SEQ_LABEL_CHARS = 44;
export const SEQ_PARTICIPANT_CHARS = 20;

const where = (s) => (s && typeof s.path === 'string' ? `${s.path}${Number.isInteger(s.line) ? `:${s.line}` : ''}` : '');
const joinTitle = (...parts) => parts.filter((p) => p !== '').join(' · ');

/**
 * @param {object} model  a sequence diagram model
 * @returns {{width: number, height: number, participants: object[], lifelines: object[], messages: object[], blocks: object[]}}
 */
export function buildSequenceView(model) {
  const { participants, messages } = readSequence(model);
  const col = SEQ_PARTICIPANT_WIDTH + SEQ_COLUMN_GAP;
  const index = new Map(participants.map((p, i) => [p.id, i]));
  const cx = (id) => index.get(id) * col + SEQ_PARTICIPANT_WIDTH / 2;

  const pViews = participants.map((p, i) => ({
    id: p.id,
    kind: p.kind,
    label: clip(p.label, SEQ_PARTICIPANT_CHARS),
    title: joinTitle(String(p.label ?? ''), where(p.source)),
    source: p.source ?? null,
    x: i * col,
    y: 0,
    w: SEQ_PARTICIPANT_WIDTH,
    h: SEQ_PARTICIPANT_HEIGHT,
    cx: i * col + SEQ_PARTICIPANT_WIDTH / 2,
  }));

  let width = participants.length > 0 ? participants.length * col - SEQ_COLUMN_GAP : 0;
  const mViews = [];
  const blocks = [];
  let y = FIRST_ROW;
  for (const seg of sequenceSegments(messages)) {
    const top = y;
    if (seg.condition) y += BLOCK_TOP;
    let left = Infinity;
    let right = -Infinity;
    for (const m of seg.messages) {
      const x1 = cx(m.from);
      const x2 = cx(m.to);
      const self = m.from === m.to;
      const isReturn = m.kind === 'return';
      const label = clip(m.label, SEQ_LABEL_CHARS);
      const number = isReturn || !Number.isInteger(m.number) ? null : m.number;
      const view = {
        id: String(m.id),
        kind: isReturn ? 'return' : 'call',
        self,
        number,
        label,
        title: joinTitle(`${number !== null ? `${number}. ` : ''}${String(m.label ?? '')}`, where(m.source)),
        source: m.source ?? null,
        condition: seg.condition ? seg.condition.id : null,
        dash: isReturn ? '5 4' : null,
        y,
      };
      if (self) {
        const textLen = ((number !== null ? `${number}. ` : '').length + label.length) * CHAR_WIDTH;
        view.d = `M${x1} ${y}H${x1 + SEQ_SELF_WIDTH}V${y + 18}H${x1}`;
        view.lx = x1 + SEQ_SELF_WIDTH + 6;
        view.ly = y + 12;
        view.anchor = 'start';
        left = Math.min(left, x1);
        right = Math.max(right, view.lx + textLen);
        width = Math.max(width, view.lx + textLen);
        y += SEQ_SELF_HEIGHT;
      } else {
        view.d = `M${x1} ${y}H${x2}`;
        view.lx = (x1 + x2) / 2;
        view.ly = y - 6;
        view.anchor = 'middle';
        left = Math.min(left, x1, x2);
        right = Math.max(right, x1, x2);
        y += SEQ_ROW_HEIGHT;
      }
      mViews.push(view);
    }
    if (seg.condition) {
      const x = Math.max(0, left - BLOCK_MARGIN);
      const w = right + BLOCK_MARGIN - x;
      blocks.push({
        id: seg.condition.id,
        kind: seg.condition.kind === 'loop' ? 'loop' : 'opt',
        label: clip(seg.condition.label, SEQ_LABEL_CHARS),
        title: `${seg.condition.kind === 'loop' ? 'loop' : 'opt'} ${String(seg.condition.label ?? '')}`.trim(),
        x,
        y: top - 14,
        w,
        h: y - SEQ_ROW_HEIGHT + BLOCK_BOTTOM - (top - 14),
      });
      width = Math.max(width, x + w);
      y += BLOCK_BOTTOM;
    }
  }
  const lifeEnd = y - SEQ_ROW_HEIGHT + BOTTOM + 10;
  const bottom = Math.max(lifeEnd, FIRST_ROW);
  const lifelines = pViews.map((p) => ({ id: p.id, x: p.cx, y1: SEQ_PARTICIPANT_HEIGHT, y2: bottom, dash: '4 4' }));
  return {
    width: Math.ceil(width),
    height: participants.length > 0 ? bottom : 0,
    participants: pViews,
    lifelines,
    messages: mViews,
    blocks,
  };
}
