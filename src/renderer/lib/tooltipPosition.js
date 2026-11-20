// Tooltip placement for OmTooltip (epic 21 HELP-003, NFR-043). Pure: works on
// plain rects so it can be tested without a layout engine.
//
// The tooltip goes above or below its anchor (never over it), centred on the
// anchor and clamped horizontally so it stays inside the window. It flips to
// the other side when the preferred side has no room; when neither side fits
// it takes the roomier side and caps its height (the tooltip then scrolls).

/** Space between the anchor and the tooltip, px. */
export const TOOLTIP_GAP = 6;
/** Smallest distance kept between the tooltip and the window edge, px. */
export const TOOLTIP_MARGIN = 8;

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/**
 * @param {{left: number, top: number, width: number, height: number, right?: number, bottom?: number}} anchor
 *   the anchor's viewport rect (getBoundingClientRect)
 * @param {{width: number, height: number}} size  the tooltip's natural size
 * @param {{width: number, height: number}} viewport  the window's inner size
 * @param {{placement?: 'top'|'bottom', gap?: number, margin?: number}} [opts]
 * @returns {{side: 'top'|'bottom', left: number, top: number, maxWidth: number, maxHeight?: number}}
 *   viewport coordinates for a position: fixed tooltip
 */
export function placeTooltip(anchor, size, viewport, opts = {}) {
  const { placement = 'top', gap = TOOLTIP_GAP, margin = TOOLTIP_MARGIN } = opts;
  const aLeft = Number(anchor?.left) || 0;
  const aTop = Number(anchor?.top) || 0;
  const aWidth = Number(anchor?.width) || 0;
  const aHeight = Number(anchor?.height) || 0;
  const aBottom = Number.isFinite(anchor?.bottom) ? anchor.bottom : aTop + aHeight;
  const vw = Math.max(0, Number(viewport?.width) || 0);
  const vh = Math.max(0, Number(viewport?.height) || 0);

  const maxWidth = Math.max(0, vw - 2 * margin);
  const width = Math.min(Math.max(0, Number(size?.width) || 0), maxWidth);
  const height = Math.max(0, Number(size?.height) || 0);

  const left = clamp(aLeft + aWidth / 2 - width / 2, margin, vw - margin - width);

  const room = {
    top: aTop - gap - margin,
    bottom: vh - margin - aBottom - gap,
  };
  const order = placement === 'bottom' ? ['bottom', 'top'] : ['top', 'bottom'];
  let side = order.find((s) => height <= room[s]);
  let maxHeight;
  if (!side) {
    side = room.bottom >= room.top ? 'bottom' : 'top';
    maxHeight = Math.max(0, room[side]);
  }
  const shown = maxHeight === undefined ? height : Math.min(height, maxHeight);
  const top = side === 'top' ? aTop - gap - shown : aBottom + gap;

  const result = { side, left, top, maxWidth };
  if (maxHeight !== undefined) result.maxHeight = maxHeight;
  return result;
}
