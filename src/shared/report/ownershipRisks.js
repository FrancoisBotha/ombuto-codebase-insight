// The per-repo "single-owner risks" setting (epic 5 FR-150, OVHS-006): do
// files with bus factor 1 count as risks? 'auto' (the default, nothing stored)
// counts them only when the analysed history has more than one author: in a
// solo repo every file has one owner, so the signal is noise. true / false
// override that.
//
// When not counted, the report stage writes no 'ownership' risks and no
// 'ownership' sub-score (left out of the health score; the other weights
// rescale), and records report_snapshot.ownership_risks = 0. Bus factor,
// owners and metric_ownership are unchanged.
//
// Pure: no I/O. Shared by main (store, overview IPC) and the worker (report stage).

/** The default setting: decide from the number of authors in the analysed history. */
export const OWNERSHIP_RISKS_AUTO = 'auto';

/** True for a valid stored / sent setting: 'auto', true or false. */
export const isOwnershipRisksSetting = (value) => value === OWNERSHIP_RISKS_AUTO || value === true || value === false;

/** 'auto', true or false; anything else (absent, corrupt) reads as 'auto'. */
export function normaliseOwnershipRisksSetting(value) {
  return value === true || value === false ? value : OWNERSHIP_RISKS_AUTO;
}

/**
 * Resolves the setting for one snapshot.
 *
 * @param {unknown} setting  'auto' | true | false (normalised)
 * @param {number} authorCount  distinct authors of the commits in the snapshot's history window
 * @returns {{counted: boolean, fromAuto: boolean}}
 */
export function resolveOwnershipRisks(setting, authorCount) {
  const s = normaliseOwnershipRisksSetting(setting);
  if (s !== OWNERSHIP_RISKS_AUTO) return { counted: s, fromAuto: false };
  return { counted: Number.isFinite(authorCount) && authorCount > 1, fromAuto: true };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * What the overview IPC tells the UI: the stored resolved value (`counted`,
 * from report_snapshot.ownership_risks), the repo's current setting, whether
 * the value comes from 'auto', a reason for the UI ("Off for this repo" and
 * why), and `pending` when the setting changed since the snapshot was
 * reported (applies from the next analysis).
 *
 * @param {{counted: boolean, setting: unknown, authorCount: number}} input
 * @returns {{counted: boolean, setting: 'auto'|boolean, fromAuto: boolean, pending: boolean, authorCount: number, reason: string}}
 */
export function ownershipRisksStatus({ counted, setting, authorCount }) {
  const s = normaliseOwnershipRisksSetting(setting);
  const n = Number.isFinite(authorCount) ? authorCount : 0;
  const expected = resolveOwnershipRisks(s, n);
  const pending = expected.counted !== counted;
  const fromAuto = s === OWNERSHIP_RISKS_AUTO;
  let reason;
  if (fromAuto) {
    reason = counted
      ? `Counted automatically: ${plural(n, 'author')} in the analysed history.`
      : n === 0
        ? 'Off for this repo automatically: no authors in the analysed history.'
        : 'Off for this repo automatically: only one author in the analysed history, so every file has a single owner.';
  } else {
    reason = s ? 'Turned on for this repo in Settings.' : 'Turned off for this repo in Settings.';
  }
  if (pending) reason += ' The change applies from the next analysis.';
  return { counted, setting: s, fromAuto, pending, authorCount: n, reason };
}
