// The phone-home audit's view model (EGRS-008, epic 35 §3 and §6).
//
// - auditDialog: what the confirmation dialog shows: the provider, local or
//   remote, the rough size, and for a remote provider the warning that code
//   excerpts leave the machine. The default is the preflight's local provider.
// - CLAIM_MARKS / claimGroups: the Audit tab's claims, verified first, then the
//   unverified (AI-found) ones listed separately, then the rejected ones, with
//   the Code Map validation list's treatment: verified mdi-check-decagram in
//   mint, Unverified mdi-help-circle-outline muted, rejected struck through.
// - auditResultText: the stat strip's last audit result.

export const CLAIM_MARKS = Object.freeze({
  verified: Object.freeze({ k: 'verified', icon: 'mdi-check-decagram', color: 'var(--om-mint)', label: 'Verified', strike: false }),
  unverified: Object.freeze({ k: 'unverified', icon: 'mdi-help-circle-outline', color: 'var(--om-text-muted)', label: 'Unverified', strike: false }),
  rejected: Object.freeze({ k: 'rejected', icon: 'mdi-close-circle-outline', color: 'var(--om-text-muted)', label: 'Rejected', strike: true }),
});

const GROUP_LABEL = {
  verified: 'Verified claims',
  unverified: 'Unverified (AI-found): no static evidence, not shown as fact',
  rejected: 'Rejected: invalid citation',
};

const TYPE_LABEL = { resolve: 'Resolves', missed: 'Missed by the inventory', judge: 'Judgement' };

export const REMOTE_WARNING =
  'This provider is remote: code excerpts leave this machine, with the inventory. The outbound guard checks what is sent.';
export const AGENT_WARNING =
  'This CLI agent is remote: code excerpts leave this machine. The CLI reads the repository itself with read-only tools and sends what it reads to its own provider; the run is logged in What was sent.';
export const LOCAL_NOTE = 'This provider runs on this machine: nothing leaves it.';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "~2.0k tokens · 3 destinations · 5 call sites" from preflight.size. */
export function sizeText(size) {
  if (!size) return '';
  const tokens = Number(size.tokens) || 0;
  const t = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
  return [`~${t} tokens`, plural(Number(size.destinations) || 0, 'destination'), plural(Number(size.sites) || 0, 'call site')].join(' · ');
}

/**
 * The dialog's content for the picked provider (default: the preflight's local one).
 *
 * @param {object} preflight  EGRESS_AUDIT_PREFLIGHT ({ ok: true, ... })
 * @param {string|null} [providerId]
 */
export function auditDialog(preflight, providerId) {
  const providers = Array.isArray(preflight?.providers) ? preflight.providers : [];
  const id = providerId ?? preflight?.defaultProvider ?? null;
  const provider = providers.find((p) => p.id === id) ?? null;
  return {
    providers: providers.map((p) => ({ ...p, where: p.remote ? 'Remote' : 'Local' })),
    provider,
    where: provider ? (provider.remote ? 'Remote' : 'Local') : '',
    size: sizeText(preflight?.size),
    remoteWarning: provider?.remote ? (provider.kind === 'agent' ? AGENT_WARNING : REMOTE_WARNING) : null,
    localNote: provider && !provider.remote ? LOCAL_NOTE : null,
    agent: provider?.kind === 'agent',
    canRun: Boolean(provider),
  };
}

function claimText(c) {
  if (c.type === 'resolve') {
    const what = c.destination === 'dynamic' ? 'a dynamic destination' : c.destination || 'a destination';
    return `${what} → ${c.host || c.literal || '?'}`;
  }
  if (c.type === 'missed') return [c.api, c.literal].filter(Boolean).join(' · ') || 'egress';
  return c.destination || 'a destination';
}

/** The Audit tab's claim groups, verified / unverified / rejected, without empty groups. */
export function claimGroups(audit) {
  const claims = Array.isArray(audit?.claims) ? audit.claims : [];
  const groups = { verified: [], unverified: [], rejected: [] };
  claims.forEach((c, i) => {
    const k = c?.verdict in groups ? c.verdict : 'rejected';
    groups[k].push({
      key: `${k}-${i}`,
      mark: CLAIM_MARKS[k],
      type: TYPE_LABEL[c?.type] ?? 'Claim',
      title: claimText(c ?? {}),
      statement: c?.statement ?? '',
      phonesHome: typeof c?.phonesHome === 'boolean' ? c.phonesHome : null,
      cite: c?.cite ?? '',
      path: c?.path ?? null,
      line: c?.line ?? null,
      reason: c?.reason ?? '',
      openable: k !== 'rejected' && Boolean(c?.path),
    });
  });
  return Object.entries(groups)
    .filter(([, rows]) => rows.length > 0)
    .map(([k, rows]) => ({ k, label: GROUP_LABEL[k], mark: CLAIM_MARKS[k], rows }));
}

/** "2 verified · 1 unverified · 0 rejected", "failed", or '' without an audit. */
export function auditResultText(lastAudit) {
  if (!lastAudit) return '';
  if (lastAudit.status === 'failed') return 'failed';
  const n = (v) => Number(v) || 0;
  return `${n(lastAudit.verified)} verified · ${n(lastAudit.unverified)} unverified · ${n(lastAudit.rejected)} rejected`;
}

/** The run states that mean an audit is going. */
export const AUDIT_ACTIVE_STATES = Object.freeze(['starting', 'running', 'validating']);
