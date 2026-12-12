// Read-only decision context for surfaces outside the main app: the Jira issue panel and the Rovo agent.
// Every function takes a caller's *projected* workspace (portalProjection + applyViewingCapabilities), so it
// can only describe records the caller could already open in decifold. Nothing here writes or approves.
import { graph, visibleObligations, type Action, type Workspace } from './domain';
import { mapNeighborhood } from './explore';

type View = Workspace;
type Decision = Workspace['decisions'][string];
export type DecisionState = 'ACTIVE' | 'DRAFT' | 'SUPERSEDED' | 'ARCHIVED';
const openStates = new Set(['DRAFT','IN_REVIEW','APPROVED','CHANGES_REQUESTED']);
const finished = new Set(['COMPLETED','CANCELLED']);

export function clip(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g,' ').trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
export function decisionState(d: Decision): DecisionState {
  return d.archived ? 'ARCHIVED' : d.supersededBy ? 'SUPERSEDED' : d.head ? 'ACTIVE' : 'DRAFT';
}
function head(v: View, d: Decision) {
  return d.head && Object.hasOwn(v.versions, d.head) ? v.versions[d.head] : undefined;
}
/** Jira owns a linked action's status; cached copies are never repeated outside the caller's live read. */
function actionState(a: Action) {
  return a.jira ? 'TRACKED_IN_JIRA' : a.state;
}
function initiativeTitle(v: View, id?: string) {
  return id && Object.hasOwn(v.initiatives, id) ? v.initiatives[id].title : null;
}
function where(v: View) {
  return { id: v.id, title: v.title };
}

export function decisionBrief(v: View, id: string) {
  const d = v.decisions[id];
  const version = head(v, d);
  return {
    id, title: d.title, workspace: where(v), initiative: initiativeTitle(v, d.initiative), state: decisionState(d),
    version: version?.number ?? null, publishedAt: version?.at ?? null,
    rationale: clip(version?.content.rationale, 280),
  };
}
export function decisionDetail(v: View, id: string) {
  const d = v.decisions[id];
  const version = head(v, d);
  const edges = graph(v);
  const implementedBy = edges.filter(e => e.kind === 'IMPLEMENTS' && e.to === id && Object.hasOwn(v.actions, e.from))
    .map(e => v.actions[e.from]).filter(a => !a.archived)
    .map(a => ({ id: a.id, title: a.title, state: actionState(a), due: a.due ?? null, assignee: a.assignee ?? null, jiraLinked: Boolean(a.jira) }));
  const proposals = Object.values(v.proposals).filter(p => p.decision === id);
  const considered = proposals.filter(p => p.resolution?.kind === 'NOT_SELECTED')
    .map(p => ({ title: p.alternative ?? p.content.title, reason: clip(p.resolution?.reason, 240) }));
  const dependsOn = (version?.content.dependencies ?? []).filter(dep => Object.hasOwn(v.decisions, dep))
    .map(dep => ({ id: dep, title: v.decisions[dep].title, state: decisionState(v.decisions[dep]) }));
  return {
    ...decisionBrief(v, id),
    rationale: clip(version?.content.rationale, 1200),
    evidence: clip(version?.content.evidenceNote, 400),
    owner: version?.content.owner ?? null,
    targetDate: version?.content.date ?? null,
    budget: version?.content.budget != null && version.content.currency ? { amount: version.content.budget, currency: version.content.currency } : null,
    publishedVersions: Object.values(v.versions).filter(item => item.decision === id).length,
    supersededBy: d.supersededBy && Object.hasOwn(v.decisions, d.supersededBy) ? v.decisions[d.supersededBy].title : null,
    review: d.review ? { due: d.review.due, lastReviewed: d.review.reviewedAt ?? null, revalidationRequested: Boolean(d.review.trigger) } : null,
    openProposals: proposals.filter(p => openStates.has(p.state)).map(p => ({
      title: p.alternative ?? p.content.title, state: p.state, approvals: p.approved.length, reviewers: p.reviewers.length })),
    consideredAlternatives: considered,
    dependsOn,
    implementedBy,
  };
}

/** All query terms must match; rank matches across titles, rationale, evidence and initiatives. */
export function searchDecisions(views: View[], query: string, limit = 8) {
  const phrase = query.toLowerCase().replace(/\s+/g,' ').trim();
  const tokens = [...new Set(phrase.split(/[^\p{L}\p{N}]+/u).filter(token => token.length >= 2))].slice(0, 12);
  if (!tokens.length) return [];
  const scored: { score: number; v: View; id: string }[] = [];
  for (const v of views) for (const d of Object.values(v.decisions)) {
    if (d.archived) continue;
    const content = head(v, d)?.content;
    const title = d.title.toLowerCase();
    const body = `${content?.rationale ?? ''} ${content?.evidenceNote ?? ''}`.toLowerCase();
    const context = (initiativeTitle(v, d.initiative) ?? '').toLowerCase();
    if(!tokens.every(token=>`${title} ${body} ${context}`.includes(token)))continue;
    let score = title.includes(phrase) ? 6 : 0;
    for (const token of tokens) score += (title.includes(token) ? 3 : 0) + (body.includes(token) ? 1 : 0) + (context.includes(token) ? 1 : 0);
    if (score > 0) scored.push({ score: score + (d.supersededBy ? 0 : 0.5), v, id: d.id });
  }
  return scored.sort((a, b) => b.score - a.score || a.v.decisions[a.id].title.localeCompare(b.v.decisions[b.id].title))
    .slice(0, limit).map(item => decisionBrief(item.v, item.id));
}

/** Finds a decision by exact ID, exact title, or a unique partial title, within the caller's views only. */
export function findDecision(views: View[], reference: string):
  { found: { v: View; id: string } } | { candidates: ReturnType<typeof decisionBrief>[] } {
  const wanted = reference.trim();
  for (const v of views) if (Object.hasOwn(v.decisions, wanted) && !v.decisions[wanted].archived) return { found: { v, id: wanted } };
  const lower = wanted.toLowerCase();
  const all = views.flatMap(v => Object.values(v.decisions).filter(d => !d.archived).map(d => ({ v, id: d.id, title: d.title.toLowerCase() })));
  const exact = all.filter(item => item.title === lower);
  const partial = exact.length ? exact : all.filter(item => item.title.includes(lower));
  const preferred = partial.filter(item => !item.v.decisions[item.id].supersededBy);
  const pool = preferred.length === 1 ? preferred : partial;
  if (pool.length === 1) return { found: { v: pool[0].v, id: pool[0].id } };
  return { candidates: (pool.length ? pool.map(item => decisionBrief(item.v, item.id)) : searchDecisions(views, wanted, 5)).slice(0, 5) };
}

/**
 * Deterministic downstream impact of changing a decision: the same structured relationships and traversal the
 * map's Impact Analysis uses. Informational links never count.
 */
export function decisionImpact(v: View, id: string) {
  const edges = graph(v);
  const reached = mapNeighborhood(edges, [id], 'Impact Analysis', true) ?? new Set<string>();
  reached.delete(id);
  const direct = new Set(edges.flatMap(e =>
    (e.kind === 'BLOCKS' || e.kind === 'CONTRIBUTES_TO') && e.from === id ? [e.to] :
    (e.kind === 'IMPLEMENTS' || e.kind === 'DEPENDS_ON') && e.to === id ? [e.from] : []));
  const decisions = [], actions = [], milestones = [];
  for (const target of reached) {
    const relation = direct.has(target) ? 'direct' : 'indirect';
    if (Object.hasOwn(v.decisions, target)) decisions.push({ ...decisionBrief(v, target), rationale: undefined, relation });
    else if (Object.hasOwn(v.actions, target)) {
      const a = v.actions[target];
      actions.push({ id: a.id, title: a.title, state: actionState(a), due: a.due ?? null, assignee: a.assignee ?? null, jiraLinked: Boolean(a.jira), relation });
    } else if (Object.hasOwn(v.milestones, target)) milestones.push({ id: target, title: v.milestones[target].title, relation });
  }
  const touches = (rule: object) => Object.values(rule).includes(id);
  const checks = Object.values(v.collaboration.rules).filter(r => r.enabled && touches(r.rule))
    .map(r => ({ kind: r.rule.kind, severity: r.severity }));
  const dateRules = Object.values(v.constraints).filter(r => r.enabled && (r.left === id || r.right === id)).length;
  return {
    decision: decisionBrief(v, id),
    summary: { decisions: decisions.length, actions: actions.length, milestones: milestones.length,
      jiraLinkedActions: actions.filter(a => a.jiraLinked).length, decisionChecks: checks.length, dateRules },
    decisions, actions, milestones, checks,
  };
}

/** The caller's open governance obligations, matching the in-app Inbox rules. */
export function attention(v: View, actor: string, day = new Date().toISOString().slice(0, 10)) {
  const live = Object.values(v.proposals).filter(p => Object.hasOwn(v.decisions, p.decision) && !v.decisions[p.decision].archived);
  const decisionTitle = (id: string) => v.decisions[id]?.title ?? null;
  return {
    workspace: where(v),
    reviewsAwaitingYou: live.filter(p => p.state === 'IN_REVIEW' && p.reviewers.includes(actor) && !p.approved.includes(actor))
      .map(p => ({ proposal: p.alternative ?? p.content.title, decision: decisionTitle(p.decision) })),
    returnedToYou: live.filter(p => p.author === actor && !p.resolution && (p.state === 'CHANGES_REQUESTED' || p.state === 'DRAFT' && Boolean(p.approvalReset)))
      .map(p => ({ proposal: p.alternative ?? p.content.title, decision: decisionTitle(p.decision), state: p.state })),
    actionsToReassess: Object.values(visibleObligations(v)).filter(o => !o.resolved && v.actions[o.action]?.assignee === actor && !v.actions[o.action].archived)
      .map(o => ({ action: v.actions[o.action].title, changedDecision: v.versions[o.version] ? decisionTitle(v.versions[o.version].decision) : null })),
    decisionsToRevalidate: Object.values(v.decisions).filter(d => d.review?.owner === actor && d.review.due && d.review.due <= day && !d.archived && !d.supersededBy)
      .map(d => ({ decision: d.title, due: d.review!.due })),
    overdueActions: Object.values(v.actions).filter(a => a.assignee === actor && !a.archived && !a.jira && a.due && a.due < day && !finished.has(a.state))
      .map(a => ({ action: a.title, due: a.due })),
  };
}

/** What a Jira issue implements: actions linked to this issue and the decisions they implement or depend on. */
export function issueContext(v: View, issueId: string) {
  const edges = graph(v);
  const obligations = Object.values(visibleObligations(v)).filter(o => !o.resolved);
  return Object.values(v.actions).filter(a => !a.archived && a.jira?.id === issueId).map(a => {
    const related = (kind: string) => edges.filter(e => e.kind === kind && e.from === a.id && Object.hasOwn(v.decisions, e.to))
      .map(e => decisionDetail(v, e.to));
    return {
      workspace: where(v),
      action: { id: a.id, title: a.title, due: a.due ?? null, assignee: a.assignee ?? null, initiative: initiativeTitle(v, a.initiative),
        description: clip(a.description, 400) },
      implements: related('IMPLEMENTS'),
      dependsOn: related('DEPENDS_ON').map(d => ({ id: d.id, title: d.title, state: d.state, version: d.version })),
      reassessment: obligations.filter(o => o.action === a.id).map(o => {
        const version = v.versions[o.version];
        return { decision: version ? v.decisions[version.decision]?.title ?? null : null, version: version?.number ?? null };
      }),
    };
  });
}
