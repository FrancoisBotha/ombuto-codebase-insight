// Files complexity heat gutter (FR-016). Turns a file's functions (from the
// files:metrics IPC query) into a per-line heat in 0..1, and that heat into
// the gutter bar's width and colour. Pure functions; CodeView renders them.
import { HEAT, ramp } from './color.js';

/** The screen's default warn/critical pair (mirrors complexityQueries). */
export const DEFAULT_HEAT_THRESHOLDS = Object.freeze({ warn: 10, critical: 20 });

/** Widest bar the 28px gutter can hold. */
export const HEAT_BAR_MAX_PX = 24;

/**
 * Heat (0..1) for a cyclomatic value under a threshold pair: cc 1 is faintly
 * warm, warn sits at 0.5, critical at 0.85, and twice critical saturates.
 * Piecewise linear so the two threshold pairs re-colour the gutter consistently.
 */
export function cyclomaticHeat(cyclomatic, thresholds = DEFAULT_HEAT_THRESHOLDS) {
  const cc = Number(cyclomatic);
  if (!Number.isFinite(cc) || cc < 1) return 0;
  const warn = Math.max(2, Number(thresholds?.warn) || DEFAULT_HEAT_THRESHOLDS.warn);
  const critical = Math.max(warn + 1, Number(thresholds?.critical) || DEFAULT_HEAT_THRESHOLDS.critical);
  if (cc <= warn) return 0.12 + (0.38 * (cc - 1)) / (warn - 1);
  if (cc <= critical) return 0.5 + (0.35 * (cc - warn)) / (critical - warn);
  return Math.min(1, 0.85 + (0.15 * (cc - critical)) / critical);
}

/**
 * Per-line heat lookup for one file. Every line of a function takes that
 * function's heat; where functions nest, the innermost (shortest) one wins;
 * lines outside any function are 0.
 *
 * @param {Array<{startLine: number, endLine: number, cyclomatic: number}>|null} functions
 * @param {{warn: number, critical: number}} [thresholds]
 * @returns {(lineNo: number) => number}
 */
export function lineHeatFn(functions, thresholds = DEFAULT_HEAT_THRESHOLDS) {
  const fns = (Array.isArray(functions) ? functions : [])
    .map((f) => {
      const a = Math.floor(Number(f?.startLine));
      const b = Math.floor(Number(f?.endLine));
      if (!Number.isFinite(a) || !Number.isFinite(b) || a < 1) return null;
      return { a, b: Math.max(a, b), heat: cyclomaticHeat(f.cyclomatic, thresholds) };
    })
    .filter(Boolean)
    // Longest first, so shorter (nested) functions overwrite their parents.
    .sort((x, y) => y.b - y.a - (x.b - x.a));
  if (fns.length === 0) return () => 0;
  const max = fns.reduce((m, f) => Math.max(m, f.b), 0);
  const heat = new Float64Array(max + 1);
  for (const f of fns) heat.fill(f.heat, f.a, f.b + 1);
  return (lineNo) => {
    const n = Math.floor(Number(lineNo));
    return n >= 1 && n <= max ? heat[n] : 0;
  };
}

/**
 * Gutter bar style for a heat value: width grows with heat, colour follows the
 * prototype's dark heat ramp (grey → amber → red).
 * @returns {{width: string, background: string}}
 */
export function heatBarStyle(heat) {
  const t = Math.max(0, Math.min(1, Number(heat) || 0));
  return { width: Math.round(t * HEAT_BAR_MAX_PX) + 'px', background: ramp(HEAT.dark, t) };
}
