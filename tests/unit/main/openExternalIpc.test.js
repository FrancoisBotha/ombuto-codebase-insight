// MDPRV-002 (epic 28 FR-172): shell:openExternal opens only http:, https: and
// mailto: URLs in the system browser / mail client. Everything else is
// rejected with an error result and Electron's shell.openExternal is never called.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createOpenExternalHandler, MAX_EXTERNAL_URL_LENGTH } from '../../../src/main/shell/openExternalIpc.js';

describe('shell:openExternal handler (MDPRV-002)', () => {
  let openExternal;
  let handler;
  beforeEach(() => {
    openExternal = vi.fn(async () => {});
    handler = createOpenExternalHandler({ openExternal });
  });

  it.each([
    ['https://example.com/docs?q=1#top', 'https://example.com/docs?q=1#top'],
    ['http://example.com', 'http://example.com/'],
    ['HTTPS://Example.com/Path', 'https://example.com/Path'],
    ['mailto:someone@example.com?subject=Hi', 'mailto:someone@example.com?subject=Hi'],
    ['  https://example.com/  ', 'https://example.com/'],
  ])('opens the allowed URL %s', async (input, expected) => {
    const result = await handler.openExternal(input);
    expect(result).toEqual({ ok: true, url: expected });
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith(expected);
  });

  it.each([
    ['javascript:alert(1)'],
    ['JavaScript:alert(1)'],
    ['  javascript:alert(1)'],
    ['file:///C:/Windows/System32/calc.exe'],
    ['file:///etc/passwd'],
    ['data:text/html,<script>alert(1)</script>'],
    ['vbscript:msgbox(1)'],
    ['ms-settings:privacy'],
    ['vscode://file/c:/x'],
    ['ftp://example.com/file'],
    ['smb://server/share'],
    ['docs/setup.md'],
    ['../src/index.js'],
    ['/absolute/path'],
    ['#installation'],
    ['//example.com/protocol-relative'],
    ['https://'],
    ['http://exa mple.com'],
    ['not a url'],
    [''],
    ['   '],
    ['https://example.com/' + 'a'.repeat(MAX_EXTERNAL_URL_LENGTH)],
    ['https://user:pass@example.com/'],
    ['java' + String.fromCharCode(9) + 'script:alert(1)'],
    ['https://example.com/' + String.fromCharCode(10) + 'path'],
    ['mailto:'],
  ])('rejects %s', async (input) => {
    const result = await handler.openExternal(input);
    expect(result.ok).toBe(false);
    expect(typeof result.message).toBe('string');
    expect(typeof result.code).toBe('string');
    expect(openExternal).not.toHaveBeenCalled();
  });

  it.each([[undefined], [null], [42], [true], [{ href: 'https://example.com' }], [['https://example.com']], [new URL('https://example.com')]])(
    'rejects the non-string %s',
    async (input) => {
      const result = await handler.openExternal(input);
      expect(result).toMatchObject({ ok: false, code: 'bad_request' });
      expect(openExternal).not.toHaveBeenCalled();
    },
  );

  it('rejects an overly long string with code too_long', async () => {
    const result = await handler.openExternal('https://example.com/' + 'a'.repeat(MAX_EXTERNAL_URL_LENGTH));
    expect(result).toMatchObject({ ok: false, code: 'too_long' });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('rejects a disallowed scheme with code scheme_not_allowed', async () => {
    const result = await handler.openExternal('file:///etc/passwd');
    expect(result).toMatchObject({ ok: false, code: 'scheme_not_allowed' });
  });

  it('rejects a relative or malformed URL with code invalid_url', async () => {
    expect(await handler.openExternal('docs/setup.md')).toMatchObject({ ok: false, code: 'invalid_url' });
    expect(await handler.openExternal('https://')).toMatchObject({ ok: false, code: 'invalid_url' });
  });

  it('returns an error result when shell.openExternal fails', async () => {
    openExternal.mockRejectedValueOnce(new Error('no handler'));
    const result = await handler.openExternal('https://example.com/');
    expect(result).toEqual({ ok: false, code: 'open_failed', message: 'no handler' });
  });
});
