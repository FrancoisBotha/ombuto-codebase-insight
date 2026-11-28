// DEPCK-004 (epic 47 FR-232): the dependency check counts as the shareable
// report states them, shared by the HTML and Markdown renderers so both read
// the same. Two separate checks: the advisory lookup (check_status) and the
// registry lookup (registry_status: latest version, licence, deprecation).
// When the registry missed packages, one sentence says what the outdated,
// licence and deprecation figures cover. Plain text: each renderer escapes it.

/** The sentence added when some packages were not checked against the registry. */
export const REGISTRY_COVERAGE_NOTE = 'Outdated, licence and deprecation figures cover the packages the registry answered for.';

/**
 * "N not checked for advisories, M not checked against the registry." plus
 * REGISTRY_COVERAGE_NOTE when M > 0.
 *
 * @param {{notChecked?: number, registryNotChecked?: number}} section  the report model's deps section
 * @param {(n: number) => string} [formatNumber]  the renderer's number format
 * @returns {string}
 */
export function dependencyCheckText(section, formatNumber = String) {
  const advisories = section?.notChecked ?? 0;
  const registry = section?.registryNotChecked ?? 0;
  const counts = `${formatNumber(advisories)} not checked for advisories, ${formatNumber(registry)} not checked against the registry.`;
  return registry > 0 ? `${counts} ${REGISTRY_COVERAGE_NOTE}` : counts;
}
