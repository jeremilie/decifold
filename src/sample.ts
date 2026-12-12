// Optional fictional sample workspace for first-time exploration (ADR-0007).
//
// Every sample record is produced by the normal domain commands, so it obeys the same rules as real work:
// fictional authors never review their own proposals, approvals are by designated independent reviewers, and
// publication passes the same gates. The fictional people are clearly labelled "(sample)" and are not
// Atlassian accounts. The audit trail records only what really happened: the caller created a sample workspace.
// The seeded history is described by the sample label, not by fabricated audit rows.
import { randomUUID } from 'node:crypto';
import { createWorkspace, drainReassessment, mutate, preview, type Context, type Workspace } from './domain';
import { collaborationCommand, updateStructuredRule } from './collaboration';
import { portalCommand } from './portals';

export const sampleTemplate = 'northwind-v1';
export const samplePeople = {
  'sample-maya': 'Maya Chen (sample)',
  'sample-alex': 'Alex Rivera (sample)',
  'sample-priya': 'Priya Nair (sample)',
  'sample-sam': 'Sam Okafor (sample)',
  'sample-lena': 'Lena Park (sample)',
} as const;
type Person = keyof typeof samplePeople;
export type SampleInfo = { template: string; createdBy: string; createdAt: string; people: Record<string, string>;
  /** Records the guided tour points to. */ tour: { proposal: string; decision: string; action: string; budget: string } };

export const isSamplePerson = (id: string) => Object.hasOwn(samplePeople, id);
/** Account-scoped marker row (workspace-data) holding only the account's sample workspace ID. Personal data:
 * removed when the sample is erased or the account is reported closed (see privacy.ts and store.ts). */
export const sampleOwnerKey = (account: string) => `sample-owner:${account}`;

/** Builds the complete sample in memory. `actor` is the real person creating it and becomes its administrator. */
export function buildSample(actor: string, nowIso = new Date().toISOString()): Workspace {
  const now = Date.parse(nowIso);
  const at = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();
  const day = (daysAhead: number) => new Date(now + daysAhead * 86_400_000).toISOString().slice(0, 10);
  const ctx = (who: string, daysAgo: number): Context => ({ actor: who, id: randomUUID(), now: at(daysAgo) });
  const s = createWorkspace('Northwind Outdoor (sample)', ctx(actor, 60));
  const act = (kind: string, input: Record<string, unknown>, who: string = actor, daysAgo = 60) => mutate(s, kind, input, ctx(who, daysAgo));
  const portal = (op: string, input: Record<string, unknown>) => portalCommand(s, op, input, ctx(actor, 60))!;
  const share = (op: string, input: Record<string, unknown>, who: string, daysAgo: number) => collaborationCommand(s, op, input, ctx(who, daysAgo));

  for (const id of Object.keys(samplePeople)) act('member', { account: id, role: 'editor' });

  // Organization structure: nested Portals, one restricted to Finance.
  const product = portal('portal', { title: 'Product' });
  const mobile = portal('portal', { title: 'Mobile app', portal: product });
  const market = portal('portal', { title: 'Go-to-market' });
  const finance = portal('portal', { title: 'Finance', members: [actor, 'sample-priya'] });

  const launch = act('initiative', { title: 'Spring launch', owner: 'sample-maya' });
  const app = act('initiative', { title: 'Mobile app v2', owner: 'sample-alex' });
  const pricing = act('initiative', { title: 'Pricing refresh', owner: 'sample-priya' });
  portal('portalPlace', { record: launch, portal: market });
  portal('portalPlace', { record: app, portal: mobile });
  portal('portalPlace', { record: pricing, portal: finance });
  const people = Object.keys(samplePeople);
  for (const [initiative, reviewers] of [[launch, ['sample-alex', 'sample-sam']], [app, ['sample-maya']], [pricing, ['sample-maya']]] as const)
    act('initiativeGovernance', { id: initiative, editors: [...people, actor], maintainers: [actor], reviewers: [...reviewers], minimum: 1,
      reason: 'Sample governance: one independent reviewer per proposal.' });

  // Publish a version through the real lifecycle: author drafts, submits; a different person reviews; author publishes.
  const publish = (decision: string, author: Person, reviewer: string, daysAgo: number, content: Record<string, unknown>) => {
    const proposal = act('proposal', { decision, reviewers: [reviewer], ...content }, author, daysAgo + 2);
    act('submit', { proposal }, author, daysAgo + 2);
    act('review', { proposal, outcome: 'APPROVE' }, reviewer, daysAgo + 1);
    act('apply', { proposal, acknowledge: preview(s, proposal).fingerprint }, author, daysAgo);
    for (const version of Object.keys(s.reassessmentWork)) drainReassessment(s, version, 100);
    return proposal;
  };

  const offline = act('decision', { initiative: app, title: 'Offline mode in the mobile app' }, 'sample-alex', 50);
  publish(offline, 'sample-alex', 'sample-maya', 48, { title: 'Offline mode in the mobile app', owner: 'sample-alex', date: day(40),
    rationale: 'Field teams lose signal on trails. Offline trip notes were the top request in beta interviews (41 of 60).',
    evidenceNote: 'Beta interview synthesis, fictional sample data.' });

  const budget = act('decision', { initiative: launch, title: 'Spring campaign budget' }, 'sample-priya', 46);
  publish(budget, 'sample-priya', 'sample-sam', 44, { title: 'Spring campaign budget', owner: 'sample-priya', budget: 25_000_000, currency: 'USD',
    rationale: 'Match last spring’s spend to protect share during the launch window.' });
  publish(budget, 'sample-priya', 'sample-alex', 20, { title: 'Spring campaign budget', owner: 'sample-priya', budget: 18_000_000, currency: 'USD',
    rationale: 'Reduced after the pricing refresh lowered expected margin. Paid social is cut first; partner events are kept.' });

  const date = act('decision', { initiative: launch, title: 'Spring launch date' }, 'sample-maya', 45);
  publish(date, 'sample-maya', 'sample-alex', 40, { title: 'Spring launch date', owner: 'sample-maya', date: day(55),
    rationale: 'Aligns with the start of the hiking season and the retail partner calendar.', dependencies: [budget] });
  const early = act('proposal', { decision: date, alternative: 'Launch two weeks earlier', reviewers: ['sample-alex'], title: 'Spring launch date',
    owner: 'sample-maya', date: day(41), rationale: 'Earlier launch beats a competitor announcement.', dependencies: [budget] }, 'sample-sam', 30);
  act('withdraw', { proposal: early, notSelected: true, reason: 'Offline mode would not be ready; launching without it fails the top beta request.' }, 'sample-sam', 29);
  publish(date, 'sample-maya', 'sample-sam', 25, { title: 'Spring launch date', owner: 'sample-maya', date: day(69),
    rationale: 'Moved two weeks so offline mode ships with the launch. Retail partners confirmed the later window.', dependencies: [budget] });

  const listPrice = act('decision', { initiative: pricing, title: 'Annual plan price' }, 'sample-priya', 35);
  publish(listPrice, 'sample-priya', 'sample-maya', 33, { title: 'Annual plan price', owner: 'sample-priya', budget: 5_900, currency: 'USD',
    rationale: 'Keeps the annual plan under the competitor’s price while covering offline sync hosting costs.' });

  const support = act('decision', { initiative: launch, title: 'Extended support hours at launch' }, 'sample-lena', 6);
  act('proposal', { decision: support, reviewers: ['sample-maya'], title: 'Extended support hours at launch', owner: 'sample-lena', date: day(69),
    rationale: 'Cover weekend hours for the first two weeks after launch.' }, 'sample-lena', 5);

  // Work that implements the decisions, including a cross-Portal dependency.
  const action = (title: string, assignee: string, initiative: string, extra: Record<string, unknown> = {}) =>
    act('action', { title, assignee, initiative, ...extra }, 'sample-maya', 24);
  const campaign = action('Prepare launch campaign', 'sample-sam', launch, { due: day(60), priority: 'HIGH',
    description: 'Creative, paid social and partner events for the spring launch.' });
  const listing = action('Finalize app store listing', 'sample-maya', launch, { due: day(62) });
  const training = action('Train support team on offline mode', 'sample-lena', launch, { due: day(64) });
  const sync = action('Ship offline sync', 'sample-alex', app, { due: day(38), priority: 'URGENT' });
  const priceList = action('Update price list in billing', 'sample-priya', pricing, { due: day(30) });
  act('updateAction', { id: sync, state: 'IN_PROGRESS', start: day(-14) }, 'sample-alex', 10);
  for (const [from, to] of [[campaign, date], [listing, date], [training, date], [campaign, budget], [sync, offline], [priceList, listPrice]])
    act('edge', { kind: 'IMPLEMENTS', from, to }, 'sample-maya', 24);
  act('edge', { kind: 'DEPENDS_ON', from: campaign, to: listing }, 'sample-maya', 24);
  act('edge', { kind: 'DEPENDS_ON', from: date, to: sync }, 'sample-maya', 24);
  const milestone = act('milestone', { initiative: launch, title: 'Public launch' }, 'sample-maya', 24);
  act('edge', { kind: 'CONTRIBUTES_TO', from: campaign, to: milestone }, 'sample-maya', 24);
  act('edge', { kind: 'CONTRIBUTES_TO', from: listing, to: milestone }, 'sample-maya', 24);
  act('edge', { kind: 'RELATED_TO', from: listPrice, to: budget, label: 'informs margin' }, 'sample-priya', 24);
  act('constraint', { left: support, right: date, operator: '<=', severity: 'ADVISORY', reason: 'Support coverage must start by launch.' }, actor, 22);
  updateStructuredRule(s, { initiative: launch, kind: 'BUDGET_MAX', targetDecision: budget, amount: 20_000_000, currency: 'USD', severity: 'BLOCKING', reason: 'Finance cap for the spring campaign.' }, ctx(actor, 22));
  share('raci', { decision: date, accountable: 'sample-maya', responsible: ['sample-sam'], consulted: ['sample-alex'], informed: ['sample-lena'] }, actor, 21);

  // The open proposal the caller can genuinely review: authored by a fictional person, with the caller as the
  // designated independent reviewer. Approving and publishing it are the caller's own real actions.
  const proposal = act('proposal', { decision: date, reviewers: [actor], title: 'Spring launch date', owner: 'sample-maya', date: day(83),
    rationale: 'Retail partners asked for two more weeks to stock the new tents. Moving the date keeps the campaign aligned with shelf availability.',
    dependencies: [budget] }, 'sample-maya', 2);
  act('submit', { proposal }, 'sample-maya', 2);
  share('comment', { proposal, text: 'Offline sync is on track either way; the later date gives support more training time.' }, 'sample-alex', 1);

  const sample: SampleInfo = { template: sampleTemplate, createdBy: actor, createdAt: nowIso, people: { ...samplePeople },
    tour: { proposal, decision: date, action: campaign, budget } };
  s.collaboration.sample = sample;
  // Only real activity is audited: this person created a sample workspace from the fictional template.
  s.audit = [{ id: randomUUID(), actor, action: 'sample workspace created', target: s.id, at: nowIso,
    reason: `Fictional template ${sampleTemplate}. People marked (sample) are not real accounts; seeded records are illustrative, not real activity.` }];
  for (const items of Object.values(s.collaboration.inbox)) items.splice(0);
  return s;
}
