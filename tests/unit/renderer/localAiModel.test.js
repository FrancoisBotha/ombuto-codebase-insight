// ASK-008 (epic 10 FR-061, FR-098, FR-099, NFR-017): view-model helpers for
// the Settings → LLM Provider local panes.
import { describe, it, expect } from 'vitest';
import {
  endpointKind, formatModelSize, recommendationLabel, backendLabel, downloadErrorText, progressPercent,
  localBadge, LOOPBACK_EXPLANATION,
} from '../../../src/renderer/lib/localAiModel.js';

describe('localAiModel', () => {
  describe('endpointKind (NFR-017)', () => {
    it('accepts the three loopback hosts, with or without a scheme', () => {
      for (const e of ['http://localhost:11434', 'http://127.0.0.1:11434', 'http://[::1]:11434', 'localhost:11434', 'https://127.0.0.1']) {
        expect(endpointKind(e)).toBe('loopback');
      }
    });
    it('flags any other host as remote', () => {
      for (const e of ['http://192.168.1.10:11434', 'ollama.example.com', 'http://10.0.0.2', 'http://localhost.evil.com']) {
        expect(endpointKind(e)).toBe('remote');
      }
    });
    it('treats empty or unparseable input as invalid, not remote', () => {
      expect(endpointKind('')).toBe('invalid');
      expect(endpointKind('   ')).toBe('invalid');
      expect(endpointKind('http://')).toBe('invalid');
    });
  });

  it('explains why non-loopback endpoints are refused', () => {
    expect(LOOPBACK_EXPLANATION).toMatch(/localhost/);
    expect(LOOPBACK_EXPLANATION).toMatch(/127\.0\.0\.1/);
    expect(LOOPBACK_EXPLANATION).toMatch(/::1/);
    expect(LOOPBACK_EXPLANATION).toMatch(/off this machine/);
  });

  it('formats model sizes in GB or MB', () => {
    expect(formatModelSize(2_104_932_768)).toBe('2.0 GB');
    expect(formatModelSize(1_117_320_736)).toBe('1.0 GB');
    expect(formatModelSize(500 * 1024 * 1024)).toBe('500 MB');
    expect(formatModelSize(null)).toBe('—');
  });

  it('labels the RAM recommendation', () => {
    expect(recommendationLabel({ recommended: true, minRamMb: 4096 })).toBe('Recommended for this machine');
    expect(recommendationLabel({ recommended: false, minRamMb: 16384 })).toBe('Not recommended (needs 16 GB RAM)');
    expect(recommendationLabel({ recommended: false, minRamMb: 6000 })).toBe('Not recommended (needs 6 GB RAM)');
  });

  it('labels the runtime backend (FR-099)', () => {
    expect(backendLabel('vulkan')).toBe('GPU · Vulkan');
    expect(backendLabel('cuda')).toBe('GPU · CUDA');
    expect(backendLabel('metal')).toBe('GPU · Metal');
    expect(backendLabel('cpu')).toBe('CPU');
    expect(backendLabel(null)).toMatch(/not loaded/i);
  });

  it('turns download error codes into readable text', () => {
    expect(downloadErrorText({ code: 'CHECKSUM_MISMATCH', message: 'The download failed its SHA-256 check.' }))
      .toBe('Checksum check failed: The download failed its SHA-256 check.');
    expect(downloadErrorText({ code: 'NETWORK_ERROR', message: 'socket hang up' })).toBe('Network error: socket hang up');
    expect(downloadErrorText({ code: 'HTTP_ERROR', message: 'HTTP 404' })).toBe('Download failed: HTTP 404');
    expect(downloadErrorText({ code: 'WHATEVER' })).toBe('Download failed.');
  });

  it('computes download progress as a whole percentage', () => {
    expect(progressPercent(50, 200)).toBe(25);
    expect(progressPercent(0, 0)).toBe(0);
    expect(progressPercent(300, 200)).toBe(100);
  });

  it('maps the local provider to its privacy badge (FR-067)', () => {
    expect(localBadge('embedded')).toBe('Local · Embedded');
    expect(localBadge('ollama')).toBe('Local · Ollama');
    expect(localBadge(undefined)).toBe('Local · Embedded');
  });
});
