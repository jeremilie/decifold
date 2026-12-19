// Jira issue context panel: which decision (and version) this issue implements, and whether its work must be
// reassessed. All data comes from the `issueContext` resolver, which projects every workspace for the caller.
import { invoke, router, rovo, view } from '@forge/bridge';

type Brief = { id: string; title: string; state: 'ACTIVE' | 'DRAFT' | 'SUPERSEDED' | 'ARCHIVED'; version: number | null };
type Detail = Brief & {
  publishedAt: string | null; rationale: string | null; owner: string | null; targetDate: string | null; supersededBy: string | null;
  openProposals: { title: string; state: string; approvals: number; reviewers: number }[];
  review: { due: string | null; revalidationRequested: boolean } | null;
};
type Link = {
  workspace: { id: string; title: string };
  action: { id: string; title: string; due: string | null; assignee: string | null; initiative: string | null };
  implements: Detail[]; dependsOn: Brief[]; reassessment: { decision: string | null; version: number | null }[];
};
export type IssueSummary = { available: false; message: string } |
  { available: true; issue: { key: string; state: string }; links: Link[]; note?: string };

const stateNames: Record<Brief['state'], string> = { ACTIVE: 'Active', DRAFT: 'Draft', SUPERSEDED: 'Superseded', ARCHIVED: 'Archived' };
const agent = { type: 'forge' as const, agentKey: 'decifold-agent', agentName: 'Decifold' };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: (Node | string | null | false)[]) {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children) if (child) node.append(child);
  return node;
}
function day(value: string | null) {
  if (!value) return '';
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(+date) ? value : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
function button(label: string, onClick: () => Promise<unknown>, primary = false) {
  const b = el('button', { type: 'button', textContent: label, className: primary ? 'primary' : '' });
  const error = el('p', { className: 'notice warn', role: 'alert' });
  b.addEventListener('click', async () => {
    b.disabled = true;
    error.remove();
    try { await onClick(); }
    catch {
      error.textContent = 'Could not open ' + (label.startsWith('Ask') ? 'the Decifold agent' : 'decifold') + '. Try again.';
      b.after(error);
    } finally { b.disabled = false; }
  });
  return b;
}
/** Opens the record in decifold's global page; the page reads this path on start. */
export function recordPath(workspace: string, record: string) {
  return `/record/${encodeURIComponent(workspace)}/${encodeURIComponent(record)}`;
}
const open = (workspace: string, record: string) =>
  router.navigate({ target: 'module', moduleKey: 'decifold', path: recordPath(workspace, record) } as Parameters<typeof router.navigate>[0]);

function lozenge(state: Brief['state']) {
  const tag = el('span', { className: 'lozenge', textContent: stateNames[state] });
  tag.dataset.state = state;
  return tag;
}
function decision(link: Link, d: Detail) {
  const meta = el('dl');
  const row = (term: string, value: string | null | false) => { if (value) meta.append(el('dt', { textContent: term }), el('dd', { textContent: value })); };
  row('Version', d.version ? `v${d.version}${d.publishedAt ? ` · published ${day(d.publishedAt)}` : ''}` : 'Not yet published');
  row('Owner', d.owner);
  row('Target date', day(d.targetDate));
  row('Initiative', link.action.initiative);
  const pending = d.openProposals.filter(p => p.state === 'IN_REVIEW' || p.state === 'APPROVED');
  return el('section', { className: 'decision' },
    el('h3', { textContent: 'Implements decision' }),
    el('div', { className: 'head' }, el('h2', { textContent: d.title }), lozenge(d.state)),
    d.rationale ? el('p', { className: 'rationale', textContent: d.rationale }) : el('p', { className: 'muted', textContent: 'No rationale recorded yet.' }),
    meta,
    d.state === 'SUPERSEDED' && el('p', { className: 'notice warn', textContent: `This decision was superseded${d.supersededBy ? ` by “${d.supersededBy}”` : ''}. Check that this work still applies.` }),
    pending.length > 0 && el('p', { className: 'notice info', textContent: `${pending.length === 1 ? 'A proposal is' : `${pending.length} proposals are`} in review and may change this decision.` }),
    Boolean(d.review?.revalidationRequested) && el('p', { className: 'notice info', textContent: 'An upstream decision changed; this decision is due for revalidation.' }),
  );
}
export function renderSummary(root: HTMLElement, data: IssueSummary, rovoEnabled: boolean) {
  root.replaceChildren();
  if (!data.available) { root.append(el('p', { className: 'muted', textContent: data.message })); return; }
  if (!data.links.length) {
    root.append(
      el('p', { textContent: `${data.issue.key} isn’t linked to a decision you can access.` }),
      el('p', { className: 'small', textContent: 'In decifold, open an action that implements a decision and link this issue to it. Everyone who can open that decision will then see why this work exists.' }),
      el('div', { className: 'actions' }, button('Open decifold', () => router.navigate({ target: 'module', moduleKey: 'decifold' } as Parameters<typeof router.navigate>[0]))));
    return;
  }
  for (const link of data.links) {
    const group = el('article', { className: 'link-group' });
    group.append(el('p', { className: 'small', textContent: `${link.workspace.title} · Action: ${link.action.title}${link.action.due ? ` · due ${day(link.action.due)}` : ''}` }));
    for (const item of link.reassessment) group.append(el('p', { className: 'notice warn',
      textContent: `${item.decision ? `“${item.decision}”` : 'A decision'}${item.version ? ` changed to v${item.version}` : ' changed'}. Reassess whether this work still matches it.` }));
    if (link.implements.length) for (const d of link.implements) group.append(decision(link, d));
    else group.append(el('p', { className: 'muted', textContent: 'This action is not connected to a decision yet.' }));
    if (link.dependsOn.length) group.append(el('section', {}, el('h3', { textContent: 'Also depends on' }),
      el('ul', {}, ...link.dependsOn.map(d => el('li', { textContent: `${d.title}${d.version ? ` (v${d.version})` : ''} · ${stateNames[d.state]}` })))));
    const target = link.implements[0]?.id ?? link.action.id;
    group.append(el('div', { className: 'actions' },
      button('Open in decifold', () => open(link.workspace.id, target), true),
      rovoEnabled && button('Ask Decifold', () => rovo.open({ ...agent, prompt: `Why does ${data.issue.key} exist? Explain the decision it implements and what would happen if that decision changed.` }))));
    root.append(group);
  }
  if (data.note) root.append(el('p', { className: 'small', textContent: data.note }));
}

async function start() {
  const root = document.getElementById('app')!;
  try { await view.theme.enable(); } catch { /* Theme tokens fall back to light values. */ }
  try {
    const [result, enabled] = await Promise.all([
      invoke<{ ok: true; value: IssueSummary } | { ok: false; message: string }>('issueContext'),
      rovo.isEnabled().catch(() => false),
    ]);
    const body = 'body' in result ? result.body : result;
    if (!body.ok) throw new Error(body.message);
    renderSummary(root, body.value, enabled);
  } catch (error) {
    root.replaceChildren(el('p', { className: 'muted', textContent: error instanceof Error && error.message ? error.message : 'Decision context is unavailable.' }));
  }
}
if (typeof document !== 'undefined' && document.getElementById('app')) void start();
