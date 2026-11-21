// @vitest-environment happy-dom
// MDPRV-003 (epic 28 NFR-056): a 5,000-line Markdown document parses and
// renders in MarkdownDocument.vue within 300 ms.
//
// Wall-clock check, so it lives in the `perf` project of vitest.config.js
// (the *.perf.test.js files), which runs after every unit file has finished
// and with no other file beside it.
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import MarkdownDocument from '../../../src/renderer/components/MarkdownDocument.vue';

const BUDGET_MS = 300;
const LINES = 5000;

/** A CHANGELOG-like document: headings, paragraphs, lists, tables, code. */
function bigDocument() {
  const out = [];
  let n = 0;
  while (out.length < LINES) {
    n++;
    out.push(`## Release 1.${n}.0`, '');
    out.push(`Changes in **1.${n}.0** with \`code\`, a [link](docs/r${n}.md) and [site](https://example.com/${n}).`, '');
    out.push(`- Fixed *issue* #${n}`, `  - nested detail ${n}`, `- [x] task ${n}`, `- [ ] open ${n}`, '');
    out.push('| Key | Value |', '|:----|------:|', `| a${n} | ${n} |`, `| b${n} | ~~old~~ |`, '');
    out.push('```js', `const v${n} = ${n};`, '```', '');
    out.push(`> Note ${n} with ![img](img/${n}.png)`, '', '---', '');
  }
  return out.slice(0, LINES).join('\n');
}

describe('MarkdownDocument performance (NFR-056)', () => {
  it(`renders a ${LINES}-line document within ${BUDGET_MS} ms`, () => {
    const text = bigDocument();
    expect(text.split('\n')).toHaveLength(LINES);
    // Warm-up: compile paths and JIT on a small document first.
    mount(MarkdownDocument, { props: { text: text.split('\n').slice(0, 200).join('\n') } }).unmount();

    const t0 = performance.now();
    const w = mount(MarkdownDocument, { props: { text } });
    const ms = performance.now() - t0;
    try {
      expect(w.findAll('h2').length).toBeGreaterThan(100);
      expect(ms, `render took ${ms.toFixed(1)} ms`).toBeLessThan(BUDGET_MS);
    } finally {
      w.unmount();
    }
  });
});
