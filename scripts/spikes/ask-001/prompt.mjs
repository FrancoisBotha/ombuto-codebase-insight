// ASK-001 spike: build a realistic Ask prompt of roughly N characters from
// this repo's own source, in the numbered-snippet shape epic 10 plans for
// buildPrompt. Deterministic: same files, same order, same cut.
import fs from 'node:fs';
import path from 'node:path';

const SNIPPET_LINES = 40;
const SOURCES = [
  'src/main/pipeline/workerManager.js',
  'src/worker/pipeline.js',
  'src/worker/stageRunner.js',
  'src/main/main.js',
  'src/shared/ipcChannels.js',
];

export const SPIKE_QUESTION = 'Where is the pipeline worker started, and what happens when it crashes during a run?';

export function buildSpikePrompt({ root, targetChars = 12000, question = SPIKE_QUESTION }) {
  const header =
    'You answer questions about a codebase using only the numbered snippets below. ' +
    'Cite every claim as [n:start-end] using the snippet number and line range.\n\n';
  const footer = `\nQuestion: ${question}\nAnswer:`;
  const budget = targetChars - header.length - footer.length;
  let body = '';
  let n = 0;
  outer: for (const rel of SOURCES) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (let start = 0; start < lines.length; start += SNIPPET_LINES) {
      const end = Math.min(start + SNIPPET_LINES, lines.length);
      n += 1;
      const snippet = `[${n}] ${rel} lines ${start + 1}-${end}\n${lines.slice(start, end).join('\n')}\n\n`;
      if (body.length + snippet.length > budget) {
        body += snippet.slice(0, Math.max(0, budget - body.length));
        break outer;
      }
      body += snippet;
    }
  }
  return header + body + footer;
}
