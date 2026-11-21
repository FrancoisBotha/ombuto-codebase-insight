// Handlers behind IPC.REPORT_BADGES, REPORT_COPY and REPORT_SAVE_BADGES
// (epic 22 FR-155, NFR-001, SHARE-005). README badges for the open repo's
// analysed commit: health score, critical hotspots, cycles and tested files,
// rendered locally by src/shared/report/badges.js.
//
// The app never writes into the analysed repo by itself: the only write is
// saveBadges, and only to the folder the user picks in the dialog (it may be
// inside the repo; that is the user's choice). badges() and copy() never
// touch the file system. The Markdown snippet's path is relative to the repo
// root when that folder is inside the repo, and just the file name otherwise
// (also before any folder has been chosen). The last folder is remembered per
// repo for this session so later snippets point at the saved files.
//
// Electron-free so it can be unit tested: main passes its query() (runs a
// function against the open repo's readonly insight.db, or returns null),
// currentRepo(), dialog.showOpenDialog, fs.promises.writeFile,
// clipboard.writeText and the default folder (Downloads).
import path from 'node:path';
import { getReportOverview } from '../queries/reportQueries.js';
import {
  BADGE_IDS,
  BADGE_NOTE,
  BADGE_STYLES,
  DEFAULT_BADGE_STYLE,
  buildBadges,
  badgeMarkdown,
  badgeFileName,
} from '../../shared/report/badges.js';
import { NO_REPO_REASON, NOT_ANALYSED_REASON } from './reportModel.js';

const COPY_FORMATS = Object.freeze(['svg', 'markdown']);

/**
 * The badge figures for `commitSha` from the reporting tables.
 *   - healthScore: report_snapshot.health_score;
 *   - criticalHotspots: ranked hotspot files (report_hotspot) that a
 *     critical report_risk targets;
 *   - cycles: metric_cycle rows (import cycles between modules);
 *   - testedFiles: source files with a mapped test over source files
 *     (report_snapshot), a file count, not line coverage.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 */
export function getBadgeValues(db, commitSha) {
  const overview = getReportOverview(db, commitSha);
  if (!overview.available) return { available: false, reason: NOT_ANALYSED_REASON, healthScore: null, criticalHotspots: null, cycles: null, testedFiles: null };
  const { sourceFiles, untestedFiles } = overview.summary.coverage;
  const tested = Math.max(0, sourceFiles - untestedFiles);
  const criticalHotspots = db
    .prepare(
      `SELECT COUNT(DISTINCT h.path) AS n
         FROM report_hotspot h
         JOIN report_risk r ON r.commit_sha = h.commit_sha AND r.target_kind = 'file' AND r.target_ref = h.path
        WHERE h.commit_sha = ? AND r.severity = 'critical'`,
    )
    .get(commitSha).n;
  return {
    available: true,
    reason: null,
    healthScore: overview.healthScore,
    criticalHotspots,
    cycles: overview.summary.cycles,
    testedFiles: { sourceFiles, tested, share: sourceFiles > 0 ? tested / sourceFiles : null },
  };
}

/**
 * The path a README in the repo uses for a saved badge: relative to the repo
 * root (forward slashes) when `folder` is the root or inside it, otherwise
 * just `fileName`.
 *
 * @param {string|null} folder
 * @param {string|null} repoRoot
 * @param {string} fileName
 */
export function badgeSnippetPath(folder, repoRoot, fileName) {
  const parts = partsInside(folder, repoRoot);
  return parts ? [...parts, fileName].join('/') : fileName;
}

/** `folder`'s path segments below `repoRoot` ([] for the root itself), or null when it is outside (or either is unknown). */
function partsInside(folder, repoRoot) {
  if (typeof folder !== 'string' || typeof repoRoot !== 'string' || !folder || !repoRoot) return null;
  const rel = path.relative(path.resolve(repoRoot), path.resolve(folder));
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) return null;
  return rel.split(path.sep).filter(Boolean);
}

function validStyle(style) {
  const s = style ?? DEFAULT_BADGE_STYLE;
  if (!BADGE_STYLES.includes(s)) throw new TypeError(`report: badge style must be one of ${BADGE_STYLES.join(', ')}`);
  return s;
}

function validId(id) {
  if (!BADGE_IDS.includes(id)) throw new TypeError(`report: unknown badge "${id}"`);
  return id;
}

/**
 * @param {object} deps
 * @param {(fn: (db: import('better-sqlite3').Database, repo: {repoId: string, headSha: string, path?: string}) => any) => any} deps.query
 * @param {() => ({repoId: string, headSha?: string, path?: string} | null)} deps.currentRepo
 * @param {(options: object, win?: any) => Promise<{canceled: boolean, filePaths?: string[]}>} deps.showOpenDialog
 * @param {(filePath: string, data: string) => Promise<void>} deps.writeFile
 * @param {(text: string) => void} deps.writeClipboard
 * @param {() => string} deps.defaultDir
 */
export function createReportBadgeHandlers({ query, currentRepo, showOpenDialog, writeFile, writeClipboard, defaultDir } = {}) {
  if (typeof query !== 'function') throw new TypeError('createReportBadgeHandlers needs query(fn)');
  if (typeof currentRepo !== 'function') throw new TypeError('createReportBadgeHandlers needs currentRepo()');
  /** repoId → the folder badges were last saved to (this session). */
  const savedFolders = new Map();

  /** The badges for the open snapshot, each with its Markdown snippet, or an unavailable result. */
  function list(style, ids = null) {
    const repo = currentRepo();
    const result = query((db, open) => ({ open, values: getBadgeValues(db, open.headSha) }));
    if (!repo || !result) return { available: false, reason: NO_REPO_REASON, commitSha: repo?.headSha ?? null, badges: [], repo: null };
    const { open, values } = result;
    if (!values.available) return { available: false, reason: values.reason, commitSha: open.headSha, badges: [], repo: open };
    const folder = savedFolders.get(open.repoId) ?? null;
    const badges = buildBadges(values, { style, ids }).map((b) => ({
      ...b,
      markdown: badgeMarkdown(b, badgeSnippetPath(folder, open.path ?? null, b.fileName)),
    }));
    return { available: true, reason: null, commitSha: open.headSha, badges, repo: open, folder };
  }

  return {
    /**
     * @param {{style?: string} | null} [options]
     * @returns {{available: boolean, reason: string|null, commitSha: string|null, shortSha: string|null,
     *            style: string, styles: string[], folder: string|null, note: string, badges: object[]}}
     */
    badges(options = null) {
      const style = validStyle(options?.style);
      const { available, reason, commitSha, badges, folder = null } = list(style);
      return {
        available,
        reason,
        commitSha,
        shortSha: typeof commitSha === 'string' ? commitSha.slice(0, 7) : null,
        style,
        styles: [...BADGE_STYLES],
        folder,
        note: BADGE_NOTE,
        badges,
      };
    },

    /**
     * Copy SVG / Copy Markdown. `{ id, format, style? }` copies that badge
     * for the open snapshot; `{ format, text }` copies the given text.
     * @returns {{ok: true, format: string} | {ok: false, message: string}}
     */
    copy(request) {
      if (!request || typeof request !== 'object') throw new TypeError('report: copy needs { id, format } or { format, text }');
      const { format } = request;
      if (!COPY_FORMATS.includes(format)) throw new TypeError(`report: copy format must be one of ${COPY_FORMATS.join(', ')}`);
      if (typeof request.text === 'string' && request.id === undefined) {
        writeClipboard(request.text);
        return { ok: true, format };
      }
      const id = validId(request.id);
      const style = validStyle(request.style);
      const res = list(style, [id]);
      if (!res.available) return { ok: false, message: res.reason };
      const badge = res.badges[0];
      writeClipboard(format === 'svg' ? badge.svg : badge.markdown);
      return { ok: true, format };
    },

    /**
     * "Save badges...": asks for a folder and writes `<id>.svg` there for
     * each requested badge. Nothing is written unless the dialog returns a
     * folder.
     *
     * @param {{ids: string[], style: string}} request
     * @param {any} [win]  the window the dialog belongs to
     * @returns {Promise<{ok: true, folder: string, insideRepo: boolean, files: Array<{id: string, path: string, markdown: string}>}
     *   | {ok: false, canceled: boolean, error?: string, message?: string}>}
     */
    async saveBadges(request, win = null) {
      if (!request || typeof request !== 'object' || !Array.isArray(request.ids) || request.ids.length === 0) {
        throw new TypeError('report: saveBadges needs { ids: [...], style }');
      }
      const ids = request.ids.map(validId);
      const style = validStyle(request.style);
      const before = list(style, ids);
      if (!before.available) return { ok: false, canceled: false, message: before.reason };

      const picked = await showOpenDialog(
        {
          title: 'Save badges',
          buttonLabel: 'Save badges here',
          defaultPath: savedFolders.get(before.repo.repoId) ?? defaultDir(),
          properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
        },
        win,
      );
      const folder = picked && !picked.canceled && Array.isArray(picked.filePaths) ? picked.filePaths[0] : null;
      if (typeof folder !== 'string' || folder === '') return { ok: false, canceled: true };

      const repoRoot = before.repo.path ?? null;
      const files = [];
      try {
        for (const b of before.badges) {
          const filePath = path.join(folder, badgeFileName(b.id));
          await writeFile(filePath, b.svg);
          files.push({ id: b.id, path: filePath, markdown: badgeMarkdown(b, badgeSnippetPath(folder, repoRoot, b.fileName)) });
        }
      } catch (err) {
        return { ok: false, canceled: false, error: err?.message || String(err) };
      }
      savedFolders.set(before.repo.repoId, folder);
      return { ok: true, folder, insideRepo: partsInside(folder, repoRoot) !== null, files };
    },
  };
}
