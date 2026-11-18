// Pure view-model for the epic 6 module-structure UI (MODST-008). Turns the
// files:dependencies answer (FR-038: the Files Dependencies tab and header
// CYCLE badge) and the hotspots:cochange answer (FR-040: the Hotspots
// "Changes Together With" list) from src/main/queries/moduleQueries.js into
// the rows the views render. No DOM, no IPC, no Vue
// (tests/unit/renderer/structureModel.test.js).
import { splitPath } from './overviewModel.js';

const notAnalysed = () => ({ analysed: false, inCycle: false, imports: [], importers: [] });

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function depRow(d) {
  const { name, dir } = splitPath(d.path);
  const module = d.modulePath || dir || '.';
  return {
    key: d.path,
    path: d.path,
    name,
    dir,
    cycle: !!d.inCycle,
    importCount: d.importCount ?? 0,
    tip: `${d.path} · module ${module}${d.inCycle ? ' (in an import cycle)' : ''} · ${plural(d.importCount ?? 0, 'import')}`,
  };
}

/**
 * The Files Dependencies tab: { analysed, inCycle, imports, importers }.
 * Not analysed (empty lists) when there is no answer or Transform wrote no
 * module graph for the commit (modulePath null).
 */
export function fileDependencyView(deps) {
  if (!deps || deps.modulePath === null || deps.modulePath === undefined) return notAnalysed();
  return {
    analysed: true,
    inCycle: !!deps.inCycle,
    imports: (deps.imports ?? []).map(depRow),
    importers: (deps.importers ?? []).map(depRow),
  };
}

/**
 * "Changes Together With" rows: { key, path, name, dir, score, hidden, tip }.
 * score = confidence (the coupling score) to two decimals; hidden = the pair
 * has no import edge either way (the NO IMPORT tag).
 */
export function cochangeRows(cochange) {
  return (cochange?.partners ?? []).map((p) => {
    const { name, dir } = splitPath(p.path);
    const confidence = Number(p.confidence) || 0;
    return {
      key: p.path,
      path: p.path,
      name,
      dir,
      score: confidence.toFixed(2),
      hidden: !p.hasImportEdge,
      tip:
        `${p.path} · changed together in ${plural(p.coCommits ?? 0, 'commit')} · coupling ${confidence.toFixed(2)}` +
        (p.hasImportEdge ? '' : ' · neither file imports the other'),
    };
  });
}
