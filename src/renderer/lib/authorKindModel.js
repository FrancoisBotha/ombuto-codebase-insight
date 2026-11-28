// Author kind badges (AUTHID-011, epic 46 FR-229). Queries name every author
// with its identity's kind, human | bot | agent (src/main/queries/
// identityQueries.js); the screens badge bots "Bot" and AI coding agents "AI
// agent" wherever an owner or a commit author is shown: the Hotspots
// inspector, the File view owners list, Commit History, the File History tab,
// the blame strip tooltip and the git graph diagram. Humans carry no badge.
// Pure, no DOM, no Vue (tests/unit/renderer/authorIdentityDisplay.test.js).

export const AUTHOR_KIND_BADGES = Object.freeze({
  bot: Object.freeze({ kind: 'bot', label: 'Bot', tone: 'neutral', icon: 'robot-outline', tip: 'Bot: an automated account. Never counted as an owner.' }),
  agent: Object.freeze({ kind: 'agent', label: 'AI agent', tone: 'eval', icon: 'creation', tip: 'AI agent: an AI coding agent. Never counted as an owner.' }),
});

/** True for a bot or agent kind. */
export const isMachineKind = (kind) => kind === 'bot' || kind === 'agent';

/**
 * The badge for an author kind: { kind, label, tone, icon, tip } for a bot or
 * an agent, null for a human or an unknown kind.
 * @param {string|null|undefined} kind
 */
export function authorKindBadge(kind) {
  return isMachineKind(kind) ? AUTHOR_KIND_BADGES[kind] : null;
}
