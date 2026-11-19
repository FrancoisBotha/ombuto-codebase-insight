// SEMRET-007 (epic 16 FR-100, §6): the pure view-model behind Settings →
// Analysis → Semantic search and the Indexing "Embed code" row.
import { describe, it, expect } from 'vitest';
import {
  SEMANTIC_SEARCH_LABEL,
  RETRIEVAL_MODE_OPTIONS,
  retrievalModeOptions,
  selectedRetrievalMode,
  embeddingModelView,
  embedStageLabels,
  EMBED_SKIP_REASONS,
} from '../../../src/renderer/lib/semanticSearchModel.js';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const OFF = 'Semantic search is off. Turn it on in Settings → Analysis → Semantic search.';

describe('semanticSearchModel', () => {
  it('names the setting and lists the three modes in order', () => {
    expect(SEMANTIC_SEARCH_LABEL).toBe('Semantic search');
    expect(RETRIEVAL_MODE_OPTIONS.map((o) => [o.value, o.label])).toEqual([
      ['lexical', 'Lexical'],
      ['semantic', 'Semantic'],
      ['hybrid', 'Hybrid'],
    ]);
  });

  describe('retrievalModeOptions', () => {
    it('disables unavailable modes and carries main’s reason as the tooltip', () => {
      const opts = retrievalModeOptions({
        modes: { lexical: { available: true, reason: null }, semantic: { available: false, reason: OFF }, hybrid: { available: false, reason: OFF } },
      });
      expect(opts.map((o) => o.disabled)).toEqual([false, true, true]);
      expect(opts[0].reason).toBeNull();
      expect(opts[1].reason).toBe(OFF);
      expect(opts[2].reason).toBe(OFF);
    });

    it('enables every mode when main says they are available', () => {
      const opts = retrievalModeOptions({
        modes: { lexical: { available: true, reason: null }, semantic: { available: true, reason: null }, hybrid: { available: true, reason: null } },
      });
      expect(opts.every((o) => !o.disabled && o.reason === null)).toBe(true);
    });

    it('keeps Lexical only when availability is unknown', () => {
      const opts = retrievalModeOptions(null);
      expect(opts.map((o) => o.disabled)).toEqual([false, true, true]);
      expect(opts[1].reason).toMatch(/\S/);
    });
  });

  describe('selectedRetrievalMode', () => {
    it('shows the saved default, else the effective default, else Lexical', () => {
      expect(selectedRetrievalMode({ savedDefaultMode: 'semantic', defaultMode: 'lexical' })).toBe('semantic');
      expect(selectedRetrievalMode({ savedDefaultMode: null, defaultMode: 'hybrid' })).toBe('hybrid');
      expect(selectedRetrievalMode(null)).toBe('lexical');
      expect(selectedRetrievalMode({ savedDefaultMode: 'bogus', defaultMode: 'nope' })).toBe('lexical');
    });
  });

  describe('embeddingModelView', () => {
    const model = { id: 'emb', name: 'Code Embed', sizeBytes: 1 * GB, licence: 'Apache-2.0', state: 'not_downloaded', downloadedBytes: 0 };

    it('offers Download while the model is not downloaded', () => {
      const v = embeddingModelView(model);
      expect(v).toMatchObject({ state: 'not_downloaded', canDownload: true, downloading: false, ready: false, size: '1.0 GB' });
      expect(v.stateLabel).toBe('Not downloaded');
    });

    it('shows progress and Cancel while downloading', () => {
      const v = embeddingModelView(model, { receivedBytes: 256 * MB, totalBytes: 1 * GB });
      expect(v).toMatchObject({ state: 'downloading', downloading: true, canDownload: false, pct: 25 });
      expect(v.progressText).toBe('256 MB of 1.0 GB');
    });

    it('reads as downloaded when ready, and offers a re-download when corrupt', () => {
      expect(embeddingModelView({ ...model, state: 'ready' })).toMatchObject({ state: 'ready', ready: true, canDownload: false, stateLabel: 'Downloaded' });
      const corrupt = embeddingModelView({ ...model, state: 'corrupt' });
      expect(corrupt.canDownload).toBe(true);
      expect(corrupt.error).toMatch(/verification/);
    });

    it('is null without a model', () => {
      expect(embeddingModelView(null)).toBeNull();
    });
  });

  describe('embedStageLabels', () => {
    it('ignores other stages', () => {
      expect(embedStageLabels({ id: 'transform', status: 'running' })).toBeNull();
    });

    it('shows chunk progress while running', () => {
      expect(embedStageLabels({ id: 'embed_code', status: 'running', message: 'src/a.js' })).toEqual({ unitLabel: 'chunks', note: 'src/a.js' });
    });

    it('shows either skip reason when skipped', () => {
      for (const reason of EMBED_SKIP_REASONS) {
        expect(embedStageLabels({ id: 'embed_code', status: 'skipped', message: reason })).toEqual({ unitLabel: 'Skipped', note: reason });
      }
      expect(EMBED_SKIP_REASONS).toEqual(['Semantic search is off', 'Embedding model not downloaded']);
    });
  });
});
