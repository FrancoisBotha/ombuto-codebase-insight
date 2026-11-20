import { describe, it, expect } from 'vitest';
import { placeTooltip } from '../../../src/renderer/lib/tooltipPosition.js';

// HELP-003 / NFR-043: the tooltip stays inside the window and never covers its anchor.
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const viewport = { width: 800, height: 600 };
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const tipRect = (p, size) => rect(p.left, p.top, size.width, p.maxHeight ?? size.height);

describe('placeTooltip', () => {
  it('places the tooltip above the anchor, centred, when there is room', () => {
    const anchor = rect(300, 300, 100, 20);
    const p = placeTooltip(anchor, { width: 200, height: 80 }, viewport);
    expect(p.side).toBe('top');
    expect(p.top).toBe(300 - 6 - 80);
    expect(p.left).toBe(250);
  });

  it('flips below the anchor when there is no room above', () => {
    const anchor = rect(300, 20, 100, 20);
    const size = { width: 200, height: 80 };
    const p = placeTooltip(anchor, size, viewport);
    expect(p.side).toBe('bottom');
    expect(p.top).toBe(40 + 6);
    expect(overlaps(tipRect(p, size), anchor)).toBe(false);
  });

  it('flips above when placement is bottom and there is no room below', () => {
    const anchor = rect(300, 560, 100, 20);
    const p = placeTooltip(anchor, { width: 200, height: 80 }, viewport, { placement: 'bottom' });
    expect(p.side).toBe('top');
  });

  it('clamps horizontally inside the window near the left and right edges', () => {
    const size = { width: 300, height: 60 };
    const left = placeTooltip(rect(2, 300, 40, 20), size, viewport);
    expect(left.left).toBe(8);
    const right = placeTooltip(rect(770, 300, 28, 20), size, viewport);
    expect(right.left).toBe(800 - 8 - 300);
    for (const p of [left, right]) {
      expect(p.left).toBeGreaterThanOrEqual(0);
      expect(p.left + size.width).toBeLessThanOrEqual(viewport.width);
    }
  });

  it('limits width to the window when the tooltip is wider than it', () => {
    const p = placeTooltip(rect(100, 300, 40, 20), { width: 1200, height: 60 }, viewport);
    expect(p.left).toBe(8);
    expect(p.maxWidth).toBe(800 - 16);
  });

  it('uses the roomier side and caps the height when neither side fits, still not covering the anchor', () => {
    const anchor = rect(300, 200, 100, 20);
    const size = { width: 200, height: 500 };
    const p = placeTooltip(anchor, size, viewport);
    expect(p.side).toBe('bottom');
    expect(p.top).toBe(226);
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(600 - 8);
    expect(overlaps(tipRect(p, size), anchor)).toBe(false);
  });
});
