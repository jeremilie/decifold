// Read-only entry points for the Rovo agent actions and the Jira issue context panel.
// Identity always comes from the Forge invocation context, never from model-provided inputs. Each workspace is
// loaded through the normal membership check and reduced to the caller's projection before anything is read.
import { applyViewingCapabilities, portalProjection } from './portals';
import { cleanPresentation } from './setup';
import { account, DomainError, type Workspace } from './domain';
import { attention, decisionDetail, decisionImpact, findDecision, issueContext, searchDecisions } from './context';
import * as store from './store';
import * as jira from './jira';

const workspaceLimit = 10;
type InvocationContext = { principal?: { accountId?: string }; accountId?: string; extension?: { type?: string; issue?: { id?: string; key?: string } } };
type Loaded = { views: Workspace[]; truncated: boolean; note?: string };

export function caller(context: InvocationContext | undefined) {
  const id = context?.principal?.accountId ?? context?.accountId;
  if (!id) throw new DomainError('Sign in to Atlassian to use decifold.');
  return account(id);
}
export function project(s: Workspace, actor: string) {
  return applyViewingCapabilities(cleanPresentation(portalProjection(s, actor)), s, actor);
}
function text(value: unknown, max = 200) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

/** The caller's workspaces (optionally one, by ID or exact title), each as the caller's projection. */
export async function callerViews(actor: string, workspace?: string, deps = { store }): Promise<Loaded> {
  const listed = await deps.store.list(actor);
  let rows = listed.rows;
  const wanted = text(workspace)?.toLowerCase();
  if (wanted) {
    const match = rows.filter(row => row.id === wanted || row.title.toLowerCase() === wanted);
    rows = match.length ? match : rows;
  }
  const views: Workspace[] = [];
  for (const row of rows.slice(0, workspaceLimit)) {
    try { views.push(project((await deps.store.load(row.id, actor)).s, actor)); }
    catch (error) { if (!(error instanceof DomainError)) throw error; }
  }
  const truncated = rows.length > workspaceLimit || Boolean(listed.cursor);
  return { views, truncated, ...(truncated ? { note: `Only the first ${workspaceLimit} workspaces you belong to were searched. Name a workspace to narrow the search.` } : {}) };
}

/** Replaces member account IDs with display names (caller-scoped, never stored). */
async function named<T>(value: T, lookup: (id: string) => Promise<string | null> = jira.memberDisplayName): Promise<T> {
  const ids = new Set<string>();
  const visit = (node: unknown) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === 'object') for (const [key, item] of Object.entries(node)) {
      if ((key === 'owner' || key === 'assignee') && typeof item === 'string') ids.add(item);
      else visit(item);
    }
  };
  visit(value);
  const names = new Map<string, string>();
  await Promise.all([...ids].slice(0, 12).map(async id => { names.set(id, (await lookup(id)) ?? 'a workspace member'); }));
  const replace = (node: unknown): unknown => Array.isArray(node) ? node.map(replace) :
    node && typeof node === 'object' ? Object.fromEntries(Object.entries(node).map(([key, item]) =>
      [key, (key === 'owner' || key === 'assignee') && typeof item === 'string' ? names.get(item) ?? 'a workspace member' : replace(item)])) : node;
  return replace(value) as T;
}

/** Fictional sample people resolve to their labelled names; everyone else through Jira. */
function lookup(views: Workspace[], fallback: (id: string) => Promise<string | null> = jira.memberDisplayName) {
  const fictional = new Map(views.flatMap(v => Object.entries(v.collaboration.sample?.people ?? {})));
  return async (id: string) => fictional.get(id) ?? fallback(id);
}
async function guarded(work: () => Promise<unknown>) {
  try { return await work(); }
  catch (error) {
    if (jira.needsConsent(error)) throw error;
    return { error: error instanceof DomainError ? error.message : 'decifold could not complete this request. Try again shortly.' };
  }
}
const noWorkspaces = { error: 'You are not a member of any decifold workspace yet. Ask a workspace administrator to add you, or open decifold in Jira to create one.' };

export type Deps = { store: typeof store; names?: (id: string) => Promise<string | null> };
const defaults: Deps = { store };

export const actions = {
  async searchDecisions(payload: Record<string, unknown>, context: InvocationContext, deps = defaults) {
    return guarded(async () => {
      const query = text(payload.query, 200);
      if (!query) return { error: 'Say what the decision is about, for example “data residency”.' };
      const loaded = await callerViews(caller(context), text(payload.workspace), deps);
      if (!loaded.views.length) return noWorkspaces;
      const results = searchDecisions(loaded.views, query);
      return { query, results, ...(results.length ? {} : { message: 'No decision you can access matches. Try other words.' }), ...(loaded.note ? { note: loaded.note } : {}) };
    });
  },
  async decisionDetails(payload: Record<string, unknown>, context: InvocationContext, deps = defaults) {
    return guarded(async () => {
      const reference = text(payload.decision, 200);
      if (!reference) return { error: 'Name the decision you want to know about.' };
      const loaded = await callerViews(caller(context), text(payload.workspace), deps);
      if (!loaded.views.length) return noWorkspaces;
      const match = findDecision(loaded.views, reference);
      if ('candidates' in match) return { message: match.candidates.length ? 'Several decisions match. Ask which one is meant.' : 'No decision you can access matches.', candidates: match.candidates };
      return named(decisionDetail(match.found.v, match.found.id), lookup(loaded.views, deps.names));
    });
  },
  async decisionImpact(payload: Record<string, unknown>, context: InvocationContext, deps = defaults) {
    return guarded(async () => {
      const reference = text(payload.decision, 200);
      if (!reference) return { error: 'Name the decision you are considering changing.' };
      const loaded = await callerViews(caller(context), text(payload.workspace), deps);
      if (!loaded.views.length) return noWorkspaces;
      const match = findDecision(loaded.views, reference);
      if ('candidates' in match) return { message: match.candidates.length ? 'Several decisions match. Ask which one is meant.' : 'No decision you can access matches.', candidates: match.candidates };
      return named({ ...decisionImpact(match.found.v, match.found.id),
        limits: 'Only records you can open are included. Changes require a proposal and independent review in decifold.' }, lookup(loaded.views, deps.names));
    });
  },
  async myAttention(payload: Record<string, unknown>, context: InvocationContext, deps = defaults) {
    return guarded(async () => {
      const actor = caller(context);
      const loaded = await callerViews(actor, text(payload.workspace), deps);
      if (!loaded.views.length) return noWorkspaces;
      const workspaces = loaded.views.map(v => attention(v, actor));
      const total = workspaces.reduce((sum, w) => sum + w.reviewsAwaitingYou.length + w.returnedToYou.length + w.actionsToReassess.length + w.decisionsToRevalidate.length + w.overdueActions.length, 0);
      return { total, workspaces: workspaces.filter(w => w.reviewsAwaitingYou.length + w.returnedToYou.length + w.actionsToReassess.length + w.decisionsToRevalidate.length + w.overdueActions.length > 0), ...(loaded.note ? { note: loaded.note } : {}) };
    });
  },
  async issueDecisions(payload: Record<string, unknown>, context: InvocationContext, deps: Deps & { issue?: typeof jira.issue } = defaults) {
    return guarded(async () => {
      // Rovo supplies the viewed issue deterministically in payload.context; a typed key is the fallback.
      const reference = text((payload.context as { jira?: { issueKey?: string } } | undefined)?.jira?.issueKey, 40) ?? text(payload.issueKey, 40);
      if (!reference) return { error: 'Open a Jira issue or give its key, for example PROJ-123.' };
      return issueSummary(caller(context), reference, deps);
    });
  },
};

/** Shared by the issue panel and the Rovo action: the caller must be able to browse the issue in Jira. */
export async function issueSummary(actor: string, reference: string, deps: Deps & { issue?: typeof jira.issue } = defaults) {
  const status = await (deps.issue ?? jira.issue)(reference);
  if (!status) return { available: false, message: 'This Jira issue is unavailable to you.' };
  const loaded = await callerViews(actor, undefined, deps);
  const links = loaded.views.flatMap(v => issueContext(v, status.id));
  return named({ available: true, issue: { key: status.key, state: status.state }, links, ...(loaded.note ? { note: loaded.note } : {}) }, lookup(loaded.views, deps.names));
}
