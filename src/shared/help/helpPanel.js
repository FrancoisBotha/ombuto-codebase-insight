// Help panel geometry and saved state (epic 21 HELP-006, FR-144, §6 UI notes).
// Shared by main (the app-settings store) and the renderer (the drag handle),
// so both clamp the width the same way.

/** Width of the panel when nothing is saved (epic 21 §6). */
export const HELP_PANEL_DEFAULT_WIDTH = 340;
/** Narrowest and widest the panel can be dragged. */
export const HELP_PANEL_MIN_WIDTH = 280;
export const HELP_PANEL_MAX_WIDTH = 560;

/** The panel's saved state when nothing (or something corrupt) is stored. */
export const HELP_PANEL_DEFAULTS = Object.freeze({ open: false, width: HELP_PANEL_DEFAULT_WIDTH });

/** A whole-pixel width within 280–560; the default for anything that is not a finite number. */
export function clampHelpPanelWidth(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return HELP_PANEL_DEFAULT_WIDTH;
  return Math.min(HELP_PANEL_MAX_WIDTH, Math.max(HELP_PANEL_MIN_WIDTH, Math.round(value)));
}

/** `{ open, width }` from any stored value: booleans and finite widths are kept (width clamped), the rest default. */
export function normaliseHelpPanelState(value) {
  const v = value !== null && typeof value === 'object' ? value : {};
  return {
    open: typeof v.open === 'boolean' ? v.open : HELP_PANEL_DEFAULTS.open,
    width: clampHelpPanelWidth(v.width),
  };
}
