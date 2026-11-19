// Handlers behind the epic 18 AI diagram channels (AIDIAG-005): diagrams:generateAi,
// diagrams:cancelAi, diagrams:getAi and the AI types' availability that
// diagrams:list reports. Pure of Electron, like ./aiIpc.js (the Ask IPC
// pattern): main injects the open repo, a writable insight.db opener, the
// provider resolver (aiHandlers.resolveProvider), the provider status
// (aiHandlers.providerStatus) and the guard decision broker, so unit tests
// drive the handlers with stubs. See src/shared/ipcChannels.js for the payloads.
//
// - generate(sender, kind, scope, options) validates, checks the kind is
//   available, and returns { ok: true, requestId } at once. The run
//   (./diagramGraph.js) follows after the reply has gone out; its events go to
//   the requesting window only, on DIAGRAMS_AI_EVENT, tagged with requestId:
//   node steps (building_skeleton, retrieving, checking, loading, generating,
//   validating, storing), tokens, and finally done | cancelled | error |
//   unavailable (the graph could not build the type for this target, e.g. no
//   Epic 19 call path for the route; { kind, code, reason }, nothing stored).
// - One run at a time. cancel(sender, requestId) aborts it (only the window that
//   started it can); the graph stores nothing for a cancelled run. A closed
//   window cancels its run.
// - The provider is resolved per run with request kind 'diagram': the local
//   provider, or the guarded wrapper for a remote one (NFR-019), with guard
//   confirmations sent to the requesting window. The skeleton cap follows the
//   provider class (./diagramSkeletons/skeletonCaps.js).
// - get(kind, scope, options) reads the latest stored result for the open
//   commit, kind and scope (and question) from ai_diagram, rebuilds the current
//   skeleton to say whether it is out of date, and adds the guard state from
//   guard_log. No AI request is made.
// - types() is each AI type's availability with a reason: no repository, the
//   sequence diagram without an Epic 19 call graph (./diagramSkeletons/callGraph.js),
//   a type the graph has no skeleton builder for (DIAGRAM_KIND_SPECS), or no AI
//   provider set up.
// - Results carry no prompt or key; error messages have the repo path redacted.
//   ai_diagram and guard_log are read here, inside src/main/ai/ (NFR-018).
import crypto from 'node:crypto';
import { IPC } from '../../shared/ipcChannels.js';
import { AI_DIAGRAM_KINDS, isAiDiagramKind } from '../../shared/diagrams/aiDiagramContract.js';
import { runDiagram as defaultRunDiagram, skeletonSha256, DIAGRAM_REQUEST_KIND, DIAGRAM_KIND_SPECS } from './diagramGraph.js';
import { resolveCallGraph } from './diagramSkeletons/callGraph.js';
import { skeletonCapFor } from './diagramSkeletons/skeletonCaps.js';
import { lookupDiagram } from './diagramStore.js';
import { getGuardLogEntry } from './guard/guardLog.js';

/** What the gallery calls each AI type. */
export const AI_DIAGRAM_LABELS = Object.freeze({
  sequence: 'Sequence diagram',
  c4: 'C4 · Containers',
  domain: 'Domain map',
  annotation: 'Annotation',
  question: 'Diagram from a question',
});

/** Why an AI type can't be generated right now (FR-119 style reasons for the gallery). */
export const AI_DIAGRAM_UNAVAILABLE = Object.freeze({
  no_repo: 'Open a repository first.',
  no_call_paths: 'Sequence diagrams need call paths for routes and functions (Epic 19), which this repository does not have yet.',
  no_builder: 'This AI diagram type is not available yet.',
  no_provider: 'No AI provider is set up. Choose one in Settings → LLM Provider.',
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const messageOf = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

function redact(text, hidden) {
  let out = String(text ?? '');
  for (const p of hidden) {
    if (typeof p !== 'string' || p === '') continue;
    for (const form of new Set([p, p.replace(/\\/g, '/')])) out = out.split(form).join('<repo>');
  }
  return out;
}

/** Validates (kind, scope, options) → { ok: true, kind, scopeRef, question } or a failure. */
function checkRequest(kind, scope, options) {
  if (!isAiDiagramKind(kind)) return fail('bad_request', `The AI diagram kind must be one of ${AI_DIAGRAM_KINDS.join(', ')}.`);
  if (scope !== undefined && scope !== null && typeof scope !== 'string') return fail('bad_request', 'The scope must be a string (a route, function, module or diagram id) or null.');
  if (options !== undefined && options !== null && !isPlainObject(options)) return fail('bad_request', 'The options must be an object.');
  const scopeRef = typeof scope === 'string' ? scope.trim() : '';
  let question = null;
  if (kind === 'question') {
    question = typeof options?.question === 'string' ? options.question.trim() : '';
    if (question === '') return fail('bad_request', 'A diagram from a question needs a question.');
  }
  return { ok: true, kind, scopeRef, question };
}

/**
 * @param {object} deps
 * @param {() => ({repoId: string, path: string, headSha: string} | null)} deps.currentRepo
 * @param {(repo: object) => import('better-sqlite3').Database} deps.openDb  a writable insight.db; closed after each call
 * @param {(opts: {db: object, requestKind: string, confirm?: Function}) =>
 *         ({ok: true, provider: object} | {ok: false, code: string, message: string})} deps.resolveProvider
 * @param {() => ({ok: true} | {ok: false, code: string, message: string})} [deps.providerStatus]
 *        whether an AI provider is set up, without making a request (aiHandlers.providerStatus)
 * @param {(request: object, context: {requestId: string, sender: object}) => Promise<string>} [deps.confirmSend]
 * @param {typeof defaultRunDiagram} [deps.runDiagram]
 * @param {Function|null} [deps.buildSkeleton]  one skeleton builder for every kind (tests); default
 *        each kind's own builder from the graph (DIAGRAM_KIND_SPECS[kind].buildSkeleton)
 * @param {object|null} [deps.callGraph]  the Epic 19 call graph source; default the registered one
 * @param {() => string} [deps.newRequestId]
 * @param {(fn: () => void) => void} [deps.defer]  runs the generation after the start reply has gone out
 * @param {() => number} [deps.now]  clock, unix seconds
 */
export function createAiDiagramHandlers({
  currentRepo,
  openDb,
  resolveProvider,
  providerStatus = null,
  confirmSend = null,
  runDiagram = defaultRunDiagram,
  buildSkeleton = null,
  callGraph = null,
  newRequestId = () => `diagram-${crypto.randomUUID()}`,
  defer = (fn) => setImmediate(fn),
  now,
} = {}) {
  if (typeof currentRepo !== 'function') throw new TypeError('createAiDiagramHandlers needs currentRepo()');
  if (typeof openDb !== 'function') throw new TypeError('createAiDiagramHandlers needs openDb(repo)');
  if (typeof resolveProvider !== 'function') throw new TypeError('createAiDiagramHandlers needs resolveProvider(opts)');

  /** requestId → { senderId, sender, controller, ended, detached } */
  const runs = new Map();
  const watched = new Set();

  const canSend = (sender) => sender && !(typeof sender.isDestroyed === 'function' && sender.isDestroyed());
  const send = (sender, payload) => {
    if (!canSend(sender)) return;
    try {
      sender.send(IPC.DIAGRAMS_AI_EVENT, payload);
    } catch {
      // The window went away between the check and the send.
    }
  };

  function watch(sender) {
    if (!sender || watched.has(sender.id)) return;
    watched.add(sender.id);
    sender.once?.('destroyed', () => {
      watched.delete(sender.id);
      for (const entry of runs.values()) {
        if (entry.senderId !== sender.id) continue;
        entry.detached = true;
        entry.controller.abort();
      }
    });
  }

  function providerReady() {
    if (typeof providerStatus !== 'function') return fail('no_provider', AI_DIAGRAM_UNAVAILABLE.no_provider);
    try {
      const status = providerStatus();
      return status?.ok ? { ok: true } : fail('no_provider', AI_DIAGRAM_UNAVAILABLE.no_provider, { providerCode: status?.code ?? null, detail: status?.message ?? null });
    } catch (err) {
      return fail('no_provider', AI_DIAGRAM_UNAVAILABLE.no_provider, { detail: messageOf(err) });
    }
  }

  const injectedBuilder = typeof buildSkeleton === 'function' ? buildSkeleton : null;

  /** The skeleton builder a run of `kind` uses: the injected one, else the graph's own for the kind; null when none. */
  function builderFor(kind) {
    if (injectedBuilder) return injectedBuilder;
    const build = DIAGRAM_KIND_SPECS[kind]?.buildSkeleton;
    if (typeof build !== 'function') return null;
    const source = resolveCallGraph(callGraph);
    return (req) => build({ ...req, ...(source ? { callGraph: source } : {}) });
  }

  /** Whether `kind` can be generated now: { ok: true } or { ok: false, code, message }. */
  function availability(kind, repo = currentRepo()) {
    if (!repo) return fail('no_repo', AI_DIAGRAM_UNAVAILABLE.no_repo);
    // Sequence diagrams draw an Epic 19 call path: without a call graph for this repo there is none.
    if (kind === 'sequence' && !resolveCallGraph(callGraph)) return fail('no_call_paths', AI_DIAGRAM_UNAVAILABLE.no_call_paths);
    if (!builderFor(kind)) return fail('no_builder', AI_DIAGRAM_UNAVAILABLE.no_builder);
    return providerReady();
  }

  /** The guard state of a result: guarded (a remote request went through guard_log) and its outcome. */
  function guardState(db, guardLogId) {
    if (!Number.isInteger(guardLogId)) return { guarded: false, guardLogId: null, action: null, findingCount: 0 };
    let entry = null;
    try {
      entry = getGuardLogEntry(db, guardLogId);
    } catch {
      entry = null;
    }
    return { guarded: true, guardLogId, action: entry?.action ?? null, findingCount: entry?.findingCount ?? 0 };
  }

  async function runOne(requestId, entry, repo, request) {
    const hidden = [repo.path];
    const emit = (event) => {
      if (entry.detached || entry.ended) return;
      if (event.type === 'done' || event.type === 'error' || event.type === 'cancelled' || event.type === 'unavailable') entry.ended = true;
      const payload =
        event.type === 'error'
          ? { ...event, error: { ...event.error, message: redact(event.error?.message ?? 'The diagram could not be generated.', hidden) } }
          : event;
      send(entry.sender, { requestId, ...payload });
    };

    let db = null;
    try {
      try {
        db = openDb(repo);
      } catch {
        emit({ type: 'error', error: { code: 'no_database', message: 'This repository has no analysis data yet. Wait for the analysis to finish, then try again.' } });
        return;
      }
      const resolved = resolveProvider({
        db,
        requestKind: DIAGRAM_REQUEST_KIND,
        ...(typeof confirmSend === 'function' ? { confirm: (req) => confirmSend(req, { requestId, sender: entry.sender }) } : {}),
      });
      if (!resolved?.ok || !resolved.provider) {
        emit({ type: 'error', error: { code: resolved?.code ?? 'no_provider', message: resolved?.message ?? AI_DIAGRAM_UNAVAILABLE.no_provider } });
        return;
      }
      const provider = resolved.provider;
      if (entry.controller.signal.aborted) {
        emit({ type: 'cancelled' });
        return;
      }
      const outcome = await runDiagram({
        db,
        commitSha: repo.headSha,
        kind: request.kind,
        scopeRef: request.scopeRef,
        ...(request.kind === 'question' ? { question: request.question } : {}),
        getProvider: () => provider,
        // The graph picks the kind's own builder unless one was injected.
        ...(injectedBuilder ? { buildSkeleton: injectedBuilder } : {}),
        ...(callGraph ? { callGraph } : {}),
        skeletonCap: skeletonCapFor(provider),
        signal: entry.controller.signal,
        ...(typeof now === 'function' ? { now } : {}),
        onEvent: (event) => {
          // The graph's final event is re-sent below with the guard state added.
          if (event.type === 'node' || event.type === 'token' || event.type === 'retry') emit(event);
        },
      });
      if (outcome?.status === 'done') {
        const { skeleton, ...rest } = outcome;
        emit({ type: 'done', result: { ...rest, skeleton, guard: guardState(db, outcome.guardLogId) } });
      } else if (outcome?.status === 'unavailable') {
        emit({ type: 'unavailable', kind: outcome.kind ?? request.kind, code: outcome.code ?? 'skeleton_unavailable', reason: redact(outcome.reason ?? AI_DIAGRAM_UNAVAILABLE.no_builder, hidden) });
      } else if (outcome?.status === 'error') {
        emit({ type: 'error', error: outcome.error ?? { code: 'diagram_failed', message: 'The diagram could not be generated.' } });
      } else {
        emit({ type: 'cancelled' });
      }
    } catch (err) {
      emit({ type: 'error', error: { code: err?.code ?? 'diagram_failed', message: messageOf(err) } });
    } finally {
      runs.delete(requestId);
      try {
        if (db?.open !== false) db?.close?.();
      } catch {
        // already closed
      }
    }
  }

  /** The current skeleton's hash for a stored result (built with that result's provider cap), or null. */
  async function currentSkeleton(db, repo, request, provider) {
    const build = builderFor(request.kind);
    if (!build) return null;
    try {
      const built = await build({
        db,
        commitSha: repo.headSha,
        kind: request.kind,
        scopeRef: request.scopeRef,
        question: request.question,
        cap: skeletonCapFor({ provider }),
      });
      if (!built) return null;
      const skeleton = { ...built, kind: built.kind ?? request.kind, scopeRef: built.scopeRef ?? request.scopeRef };
      return { skeleton, sha: skeletonSha256(skeleton) };
    } catch {
      return null;
    }
  }

  return {
    /**
     * DIAGRAMS_GENERATE_AI (kind, scope, options) → { ok: true, requestId, kind, scopeRef } or a failure
     * ({ ok: false, code: 'bad_request'|'no_repo'|'busy'|'no_provider'|'no_call_paths'|'no_builder', message }).
     * Events follow on DIAGRAMS_AI_EVENT, to this window only.
     */
    generate(sender, kind, scope, options) {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', AI_DIAGRAM_UNAVAILABLE.no_repo);
      const request = checkRequest(kind, scope, options);
      if (!request.ok) return request;
      const available = availability(kind, repo);
      if (!available.ok) return available;
      if (runs.size > 0) return fail('busy', 'A diagram is already being generated. Cancel it or wait for it to finish.');

      watch(sender);
      const requestId = newRequestId();
      const entry = { senderId: sender?.id, sender, controller: new AbortController(), ended: false, detached: false };
      runs.set(requestId, entry);
      defer(() => runOne(requestId, entry, repo, request));
      return { ok: true, requestId, kind, scopeRef: request.scopeRef };
    },

    /** DIAGRAMS_CANCEL_AI (requestId) → boolean; only the window that started the run can stop it. */
    cancel(sender, requestId) {
      const entry = typeof requestId === 'string' ? runs.get(requestId) : undefined;
      if (!entry || entry.senderId !== sender?.id) return false;
      entry.controller.abort();
      return true;
    },

    /**
     * DIAGRAMS_GET_AI (kind, scope, options) → { ok: true, kind, scopeRef, available, code, reason, result }
     * where result is the latest stored diagram for the open commit (or null) with provider, model,
     * dropped, citations, guard and outOfDate; or a failure. Never makes an AI request.
     */
    async get(kind, scope, options) {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', AI_DIAGRAM_UNAVAILABLE.no_repo);
      const request = checkRequest(kind, scope, options);
      if (!request.ok) return request;
      const available = availability(kind, repo);
      const head = { ok: true, kind, scopeRef: request.scopeRef, available: available.ok, code: available.ok ? null : available.code, reason: available.ok ? null : available.message };
      let db = null;
      try {
        try {
          db = openDb(repo);
        } catch {
          return { ...head, result: null };
        }
        const stored = lookupDiagram(db, { commitSha: repo.headSha, kind, scopeRef: request.scopeRef, question: request.question, skeletonSha256: '' });
        if (!stored) return { ...head, result: null };
        const current = await currentSkeleton(db, repo, request, stored.provider);
        return {
          ...head,
          result: {
            id: stored.id,
            kind: stored.kind,
            scopeRef: stored.scopeRef,
            question: stored.question ?? null,
            commitSha: stored.commitSha,
            provider: stored.provider,
            model: stored.model,
            createdAt: stored.createdAt,
            diagram: stored.diagram,
            dropped: stored.droppedCount ?? 0,
            citations: stored.citations,
            skeletonSha256: stored.skeletonSha256,
            skeleton: current?.skeleton ?? null,
            guard: guardState(db, stored.guardLogId),
            outOfDate: current === null || current.sha !== stored.skeletonSha256,
          },
        };
      } catch (err) {
        return fail('diagram_failed', redact(messageOf(err), [repo.path]));
      } finally {
        try {
          if (db?.open !== false) db?.close?.();
        } catch {
          // already closed
        }
      }
    },

    /** The AI types for diagrams:list: [{ kind, label, ai: true, available, code, reason }], in AI_DIAGRAM_KINDS order. */
    types() {
      const repo = currentRepo();
      return AI_DIAGRAM_KINDS.map((kind) => {
        const a = availability(kind, repo);
        return { kind, label: AI_DIAGRAM_LABELS[kind], ai: true, available: a.ok, code: a.ok ? null : a.code, reason: a.ok ? null : a.message };
      });
    },

    /** Running generations (tests, diagnostics). */
    activeCount: () => runs.size,

    /** App quit: cancels every running generation. */
    dispose() {
      for (const entry of runs.values()) entry.controller.abort();
    },
  };
}

/** Every AI type unavailable for `reason` (main's fallback before the AI services are up). */
export function unavailableAiTypes(reason = AI_DIAGRAM_UNAVAILABLE.no_provider, code = 'no_provider') {
  return AI_DIAGRAM_KINDS.map((kind) => ({ kind, label: AI_DIAGRAM_LABELS[kind], ai: true, available: false, code, reason }));
}
