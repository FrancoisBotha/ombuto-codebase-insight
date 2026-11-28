// NPX-006 (epic 44 §3.3): the Settings and Ask help explain the local AI
// runtime (node-llama-cpp, installed on demand), and that Ollama and the cloud
// providers do not need it.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (name) => fs.readFileSync(path.join(ROOT, 'src/shared/help/screens', name), 'utf8');

describe.each(['settings.md', 'ask.md'])('%s explains the local AI runtime (NPX-006)', (file) => {
  const md = read(file);

  it('names the panel and the action', () => {
    expect(md).toContain('Local AI runtime not installed');
    expect(md).toContain('Install local AI runtime');
  });

  it('says what needs it: the built-in model and on-device embeddings', () => {
    expect(md).toMatch(/built-in model/i);
    expect(md).toMatch(/embeddings|semantic search/i);
  });

  it('says Ollama and cloud providers do not need it', () => {
    expect(md).toMatch(/Ollama[^.]*(do(es)?n['’]t|do(es)? not) need/i);
    expect(md).toMatch(/OpenRouter|Direct API|cloud/);
  });
});
