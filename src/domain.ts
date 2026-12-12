import { canEditInitiative, canManageInitiative, reviewMinimum } from './governance';
import { can } from './access';
import { evaluateRule } from './analysis';
import { createHash } from 'node:crypto';
import { emptyCollaboration, notify, type Collaboration } from './collaboration';
import { structuredRelationshipKinds, type StructuredRelationshipKind } from './relationships';

export type Role = 'admin' | 'editor' | 'viewer';
export type Context = { actor: string; now: string; id: string };
type Item = { id: string; title: string; initiative?: string; archived?: boolean };
type Meeting = Item & { notes: string; date: string | null; follows?: string; participants: string[]; organizer: string; timeZone: string; time?:string; description?:string; agenda?:string; followUps?:{notes:string;actor:string;at:string}[] };
export type Content = {
  title: string; rationale: string; owner: string; date: string | null;
  budget: number | null; currency: string | null; dependencies: string[];
  evidenceMeetings?:string[]; evidenceNote?:string;
};
// `review.trigger` records an upstream publication that asked this decision's owner to revalidate it.
type Decision = Item & { meeting?: string; head: string | null; supersededBy?:string; review?:{due:string|null;owner:string;schedule:string;notifiedFor?:string;reviewedAt?:string;trigger?:{decision:string;version:string}} };
type Initiative=Item & { owner?:string; governance?:{editors:string[]; maintainers?:string[]; reviewers:string[]; minimum:number; department?:string; revision:number} };
type Version = { decision: string; number: number; parent: string | null; content: Content;
  proposal: string; reviewers: string[]; appliedBy: string; at: string;
  publication?: {revision:number; submittedBy:string; revisionAuthor?:string; reviewRound?:string; acknowledged:boolean; labels?:Record<string,string>; report:ReturnType<typeof preview>} };
type Status = 'DRAFT' | 'IN_REVIEW' | 'CHANGES_REQUESTED' | 'APPROVED' | 'REJECTED' | 'APPLIED' | 'WITHDRAWN';
type Proposal = { id: string; decision: string; base: string | null; author: string;
  revisionAuthor?:string; submittedBy?:string; reviewRound?:string; content: Content; reviewers: string[]; approved: string[]; fingerprint?: string;
  revision: number; state: Status; alternative?:string; policyRevision?:number; result?: string; reason?:string; approvalReset?: string;
  // Append-only review outcomes (bounded) and, for closed alternatives, why they were not selected.
  reviews?: ReviewEntry[]; resolution?: {kind:'NOT_SELECTED'; reason:string; actor:string; at:string} };
export type ReviewEntry = {actor:string; outcome:'APPROVE'|'CHANGES'|'REJECT'; reason?:string; at:string; round?:string; revision:number};
type Execution = 'NOT_STARTED' | 'IN_PROGRESS' | 'BLOCKED' | 'COMPLETED' | 'UNKNOWN' | 'CANCELLED';
export const actionPriorities = ['LOW','NORMAL','HIGH','URGENT'] as const;
type ActionPriority = typeof actionPriorities[number];
export type Action = Item & { weight?:number; durationDays?:number; sourceMeeting?:string; assignee?: string; due?: string | null; state: Execution;
  description?: string; start?: string | null; priority?: ActionPriority;
  jira?: { id: string; checkedAt?:string; state?:Execution }; operation?: { id: string; actor?:string; state: 'SENDING' | 'UNCERTAIN' | 'FAILED' | 'DONE'; at: string } };
type EdgeKind = StructuredRelationshipKind;
type Edge = {kind:EdgeKind;from:string;to:string;label?:string};
type ContextEdge = {kind:'RELATED_TO';from:string;to:string;label?:string};
export type GraphEdge = {kind:string;from:string;to:string;id?:string;label?:string};
type Constraint = { id: string; left: string; right: string; operator: '<' | '<=';
  severity: 'BLOCKING' | 'ADVISORY'; revision: number; enabled: boolean };
type Finding = 'PASS' | 'FAIL' | 'UNKNOWN';
export type Workspace = { id: string; title: string; members: Record<string,Role>;
  initiatives: Record<string, Initiative>; meetings: Record<string,Meeting>; decisions: Record<string,Decision>;
  versions: Record<string,Version>; proposals: Record<string,Proposal>; actions: Record<string,Action>;
  milestones: Record<string,Item>; edges: Record<string,Edge|ContextEdge>; constraints: Record<string,Constraint>;
  obligations: Record<string,{action:string; version:string; resolved?:string}>;
  collaboration:Collaboration;
  reassessmentWork:Record<string,{targets:string[];cursor:number}>;
  audit: { id:string; actor:string; action:string; target:string; at:string; reason?:string }[] };
type Input = Record<string,unknown>;

export class DomainError extends Error {}
function requireThat(value: unknown, message: string): asserts value {
  if (!value) throw new DomainError(message);
}
export function string(value: unknown, label: string, max = 160): string {
  requireThat(typeof value === 'string' && value.trim() && value.length <= max, `Enter a valid ${label}.`);
  return value.trim();
}
export function account(value: unknown): string {
  const id = string(value,'account ID');
  requireThat(/^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/.test(id) && !Object.hasOwn(Object.prototype,id), 'Invalid account ID.');
  return id;
}
export function entry<T>(items: Record<string,T>, value: unknown, label: string): T {
  const id = string(value,label);
  requireThat(Object.hasOwn(items,id), `${label} unavailable.`);
  return items[id];
}
export function record(value: unknown): Input {
  requireThat(value && typeof value === 'object' && !Array.isArray(value), 'Invalid request.');
  return value as Input;
}
function date(value: unknown): string | null {
  if (value == null || value === '') return null;
  requireThat(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), 'Use a calendar date.');
  const parsed = new Date(value);
  requireThat(!isNaN(+parsed) && parsed.toISOString().slice(0,10) === value, 'Use a valid calendar date.');
  return value;
}
function actionDetails(input:Input, existing?:Action) {
  const start=Object.hasOwn(input,'start')?date(input.start):existing?.start;
  const due=Object.hasOwn(input,'due')?date(input.due):existing?.due;
  requireThat(!start||!due||start<=due,'Start date must be on or before the due date.');
  const description=Object.hasOwn(input,'description')?
    input.description==null||input.description===''?undefined:string(input.description,'action description',2000):existing?.description;
  const value=Object.hasOwn(input,'priority')?input.priority:existing?.priority;
  requireThat(value==null||value===''||actionPriorities.some(priority=>priority===value),'Invalid action priority.');
  return {start,due,description,priority:value as ActionPriority||undefined};
}
function meetingDetails(s:Workspace,input:Input,previous:Meeting['participants']=[]) {
  const participants=arrayOfIds(input.participants??[],'participants').map(account);
  for(const participant of participants)if(!previous.includes(participant))authorize(s,participant);
  const timeZone=input.timeZone?string(input.timeZone,'time zone',80):'UTC';
  try { new Intl.DateTimeFormat('en',{timeZone}); } catch {throw new DomainError('Enter an IANA time zone, such as Asia/Jakarta.');}
  const meetingDate=date(input.date);
  const time=input.time?string(input.time,'meeting time',5):undefined;
  requireThat(!time||(meetingDate&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)),'Enter a date and valid meeting time.');
  const description=input.description?string(input.description,'meeting description',2000):undefined;
  const agenda=input.agenda?string(input.agenda,'meeting agenda',2000):undefined;
  return {date:meetingDate,participants,timeZone,...(time?{time}:{}),...(description?{description}:{}),...(agenda?{agenda}:{})};
}
function audit(s: Workspace, c: Context, action: string, target: string, reason?: string) {
  s.audit.push({id:c.id,actor:c.actor,action,target,at:c.now,...(reason ? {reason} : {})});
}
export function authorize(s: Workspace, actor: string, role: Role = 'viewer') {
  const actual = Object.hasOwn(s.members, actor) ? s.members[actor] : undefined;
  const rank = {viewer:0,editor:1,admin:2};
  requireThat(actual && rank[actual] >= rank[role], 'Permission denied.');
}
export function authorizeInitiative(s:Workspace,actor:string,id?:string) {
  requireThat(canEditInitiative(s,actor,id),'Initiative edit permission required.');
}
export function defaultReviewers(s:Workspace,decision:Decision,author:string,revisionAuthor:string) {
  const initiative=decision.initiative?s.initiatives[decision.initiative]:undefined;
  const roles=s.collaboration.raci[decision.id];
  const candidates=[...(initiative?.governance?.reviewers??[]),roles?.accountable,
    ...(roles?.responsible??[]),initiative?.owner,current(s,decision)?.owner];
  return [...new Set(candidates)].filter((id):id is string=>Boolean(id&&id!==author&&id!==revisionAuthor&&
    Object.hasOwn(s.members,id)&&canEditInitiative(s,id,decision.initiative)&&can(s,id,'gov.approve'))).slice(0,reviewMinimum(s,decision.initiative));
}
export function invalidateInitiativeReview(s:Workspace,id:string,reason:string) {
  for(const p of Object.values(s.proposals))if(s.decisions[p.decision]?.initiative===id&&
    (p.state==='IN_REVIEW'||p.state==='APPROVED'))reset(p,reason);
}
export function createWorkspace(title: unknown, c: Context): Workspace {
  const s: Workspace = {id:c.id,title:string(title,'workspace name'),members:{[account(c.actor)]:'admin'},
    initiatives:{}, meetings:{}, decisions:{}, versions:{}, proposals:{}, actions:{}, milestones:{},
    edges:{}, constraints:{}, obligations:{}, reassessmentWork:{}, collaboration:emptyCollaboration(), audit:[]};
  audit(s,c,'create workspace',s.id);
  return s;
}
function reset(p: Proposal, reason:string) {
  p.state='DRAFT'; p.approved=[]; delete p.fingerprint; p.revision++;p.approvalReset=reason;
}
export const resetProposal=reset;
const openStates=['DRAFT','IN_REVIEW','APPROVED','CHANGES_REQUESTED'];
function recordReview(p:Proposal,entry:ReviewEntry){(p.reviews??=[]).push(entry);if(p.reviews.length>60)p.reviews.splice(0,p.reviews.length-60);}
// After a publication, tell everything downstream: sibling alternatives, other open proposals whose
// reviewed impact changed, owners of directly dependent decisions, and RACI accountable/informed people.
function propagatePublication(s:Workspace,c:Context,d:Decision,p:Proposal,version:Version,impactIds:{id:string;direct:boolean}[]) {
  const label=`"${p.content.title}" version ${version.number}`;
  for(const other of Object.values(s.proposals)) {
    if(other.id===p.id||!openStates.includes(other.state))continue;
    if(other.decision===d.id) {
      const message=`${label} was published from ${p.alternative?`alternative "${p.alternative}"`:'another proposal'}. Rebase or close this proposal as not selected.`;
      if(other.state==='IN_REVIEW'||other.state==='APPROVED')reset(other,message);else other.approvalReset=message;
      notify(s,[other.author,...other.reviewers],c,'alternative published',other.id);
      continue;
    }
    const target=s.decisions[other.decision];
    if(!['IN_REVIEW','APPROVED'].includes(other.state)||!target||target.archived||target.supersededBy||target.head!==other.base)continue;
    let changed=false;
    try { changed=other.fingerprint!==preview(s,other.id).fingerprint; }
    catch(error) { if(!(error instanceof DomainError))throw error; changed=true; }
    if(!changed)continue;
    reset(other,'Upstream change: reviewed context changed. Submit for fresh review.');
    notify(s,[other.author,...other.reviewers],c,'proposal reset',other.id);
  }
  const today=c.now.slice(0,10);
  for(const hit of impactIds) {
    const dependent=s.decisions[hit.id];
    if(!hit.direct||!dependent||dependent.archived||dependent.supersededBy||!dependent.head)continue;
    const owner=dependent.review&&Object.hasOwn(s.members,dependent.review.owner)?dependent.review.owner:current(s,dependent)?.owner;
    if(!owner||!Object.hasOwn(s.members,owner))continue;
    const due=dependent.review?.due&&dependent.review.due<today?dependent.review.due:today;
    const schedule=`${c.id}:${dependent.id}`;
    dependent.review={due,owner,schedule,notifiedFor:schedule,trigger:{decision:d.id,version:c.id},
      ...(dependent.review?.reviewedAt?{reviewedAt:dependent.review.reviewedAt}:{})};
    notify(s,[owner],c,'upstream decision changed',dependent.id);
  }
  const roles=s.collaboration.raci[d.id];
  if(roles)notify(s,[roles.accountable,...roles.informed],c,'decision published',d.id);
}
function proposalRecord(s: Workspace, id: unknown) { return entry(s.proposals,id,'Proposal'); }
function optionalMeasure(value:unknown,label:string,max:number) {
  if(value==null||value==='')return undefined;
  requireThat(typeof value==='string'||typeof value==='number',`Enter a valid ${label}.`);
  const number=Number(value);
  requireThat(Number.isSafeInteger(number)&&number>0&&number<=max,`Use a positive whole ${label} up to ${max}.`);
  return number;
}
function current(s: Workspace, d: Decision):Content|null { return d.head ? s.versions[d.head].content : null; }
function active<T extends Item>(item: T): T { requireThat(!item.archived,'Record is archived.'); return item; }
function activeDecision(d:Decision):Decision {active(d);requireThat(!d.supersededBy,'Decision has been superseded.');return d;}
function arrayOfIds(value: unknown, label: string): string[] {
  requireThat(Array.isArray(value) && value.length <= 12, `Use up to 12 ${label}.`);
  return [...new Set(value.map(id=>string(id,label)))].sort();
}
function content(s: Workspace, d: Decision, input: Input): Content {
  const owner = account(input.owner);
  authorize(s,owner);
  const evidenceMeetings=arrayOfIds(input.evidenceMeetings??current(s,d)?.evidenceMeetings??(d.meeting?[d.meeting]:[]),'source meetings');
  for(const id of evidenceMeetings) {
    const meeting=entry(s.meetings,id,'Source meeting');
    requireThat(meeting.initiative===d.initiative,'Evidence must belong to the decision initiative.');
  }
  const evidenceNote=input.evidenceNote?string(input.evidenceNote,'evidence note',1500):undefined;
  requireThat(input.budget==null||typeof input.budget==='number'||typeof input.budget==='string','Use whole minor currency units.');
  const budget = input.budget == null || input.budget === '' ? null : Number(input.budget);
  requireThat(budget === null || (Number.isSafeInteger(budget) && budget >= 0), 'Use whole minor currency units.');
  const currency = budget === null ? null : string(input.currency,'currency',3).toUpperCase();
  requireThat(currency === null || /^(USD|IDR|EUR|GBP|JPY|AUD|CAD)$/.test(currency), 'Use a supported currency code.');
  const dependencies = arrayOfIds(input.dependencies ?? [],'dependencies');
  for (const id of dependencies) {
    const target = activeDecision(entry(s.decisions,id,'Decision dependency'));
    requireThat(id !== d.id && target.initiative && d.initiative, 'Invalid decision dependency.');
  }
  return {title:string(input.title,'decision title'),rationale:string(input.rationale,'rationale',3000),
    owner,date:date(input.date),budget,currency,dependencies,...(evidenceMeetings.length?{evidenceMeetings}:{}),...(evidenceNote?{evidenceNote}:{})};
}

function edgesFor(s: Workspace, overlay?: Proposal): Edge[] {
  const dependencies = Object.values(s.decisions).flatMap(d => {
    if (d.archived||d.supersededBy) return [];
    const data = d.id === overlay?.decision ? overlay.content : current(s,d);
    return (data?.dependencies ?? []).filter(to=>Object.hasOwn(s.decisions,to)&&!s.decisions[to].archived)
      .map(to=>({kind:'DEPENDS_ON' as const,from:d.id,to}));
  });
  return [...Object.values(s.edges).filter((edge):edge is Edge=>edge.kind!=='RELATED_TO'),...dependencies].filter(e => {
    const a = s.actions[e.from] ?? s.decisions[e.from] ?? s.milestones[e.from];
    const b = s.actions[e.to] ?? s.decisions[e.to] ?? s.milestones[e.to];
    return a && b && !a.archived && !b.archived&&!s.decisions[e.from]?.supersededBy&&!s.decisions[e.to]?.supersededBy;
  });
}
export function verifyCycles(edges: Edge[]) {
  const arcs = new Map<string,string[]>();
  for (const e of edges) {
    if (e.kind !== 'DEPENDS_ON' && e.kind !== 'BLOCKS') continue;
    const [from,to] = e.kind === 'BLOCKS' ? [e.to,e.from] : [e.from,e.to];
    if(!arcs.has(from))arcs.set(from,[]);
    arcs.get(from)!.push(to);
  }
  const incoming=new Map<string,number>();
  for(const [from,targets] of arcs) {
    if(!incoming.has(from))incoming.set(from,0);
    for(const to of targets)incoming.set(to,(incoming.get(to)??0)+1);
  }
  const queue=[...incoming].filter(([,count])=>count===0).map(([id])=>id);
  for(let i=0;i<queue.length;i++)for(const next of arcs.get(queue[i])??[]) {
    const count=incoming.get(next)!-1;
    incoming.set(next,count);
    if(!count)queue.push(next);
  }
  requireThat(queue.length===incoming.size,'This relationship creates a dependency cycle.');
}
function isPrerequisite(edge:Edge,id:string) {
  return edge.kind==='BLOCKS'?edge.from===id:
    (edge.kind==='DEPENDS_ON'||edge.kind==='IMPLEMENTS')&&edge.to===id;
}
function impact(s: Workspace, p: Proposal, links: Edge[]) {
  const adjacency = new Map<string,{id:string;kind:EdgeKind}[]>();
  for (const edge of links) {
    const forward = edge.kind === 'BLOCKS' || edge.kind === 'CONTRIBUTES_TO';
    const [from,to] = forward ? [edge.from,edge.to] : [edge.to,edge.from];
    if(!adjacency.has(from))adjacency.set(from,[]);
    adjacency.get(from)!.push({id:to,kind:edge.kind});
  }
  const queue = [{id:p.decision,path:[p.decision],relations:[] as EdgeKind[]}];
  const seen = new Set([p.decision]);
  for (let i=0; i<queue.length; i++) {
    const from = queue[i];
    const options = (adjacency.get(from.id) ?? []).sort((a,b)=>a.id.localeCompare(b.id)||a.kind.localeCompare(b.kind));
    for (const next of options) {
      if (seen.has(next.id)) continue;
      requireThat(queue.length < 101 && from.path.length <= 12,'Impact exceeds current workspace limits.');
      seen.add(next.id);
      queue.push({id:next.id,path:[...from.path,next.id],relations:[...from.relations,next.kind]});
    }
  }
  return queue.slice(1).map(x=>({...x,direct:x.path.length===2,
    stakeholder:s.actions[x.id]?.assignee ?? (s.decisions[x.id] ? current(s,s.decisions[x.id])?.owner : undefined) ?? null,
    reassessment:Boolean(s.actions[x.id])})).sort((a,b)=>a.id.localeCompare(b.id));
}
function evaluate(left: string|null, right: string|null, op: Constraint['operator']): Finding {
  if (!left || !right) return 'UNKNOWN';
  return (op === '<' ? left < right : left <= right) ? 'PASS' : 'FAIL';
}
export function preview(s: Workspace, id: unknown) {
  const p = proposalRecord(s,id);
  const d = activeDecision(entry(s.decisions,p.decision,'Decision'));
  const base = p.base ? s.versions[p.base].content : null;
  const links = edgesFor(s,p);
  const affected = impact(s,p,links);
  const ids = new Set([d.id,...affected.map(a=>a.id)]);
  const constraints = Object.values(s.constraints).filter(r=>r.enabled&&(ids.has(r.left)||ids.has(r.right)))
    .sort((a,b)=>a.id.localeCompare(b.id)).map(rule=>{
      const value = (id: string, proposed: boolean) =>
        (proposed && id === d.id ? p.content : current(s,s.decisions[id]))?.date ?? null;
      const baselineValues = [value(rule.left,false),value(rule.right,false)] as const;
      const proposedValues = [value(rule.left,true),value(rule.right,true)] as const;
      return {...rule,baselineValues,proposedValues,baseline:evaluate(...baselineValues,rule.operator),
        proposed:evaluate(...proposedValues,rule.operator)};
    });
  const fields = [...new Set([...Object.keys(base??{}),...Object.keys(p.content)])].sort() as (keyof Content)[];
  const diff = fields.filter(k=>JSON.stringify(base?.[k])!==JSON.stringify(p.content[k]))
    .map(field=>({field,old:base?.[field] ?? null,new:p.content[field] ?? null}));
  const conflicting = fields.filter(k=>JSON.stringify(base?.[k])!==JSON.stringify(current(s,d)?.[k])
    && JSON.stringify(base?.[k])!==JSON.stringify(p.content[k])
    && JSON.stringify(current(s,d)?.[k])!==JSON.stringify(p.content[k]));
  const latest=current(s,d);
  const mergeDraft=latest&&d.head!==p.base
    ? Object.fromEntries(fields.filter(field=>!conflicting.includes(field)).map(field=>[
        field, JSON.stringify(base?.[field])===JSON.stringify(p.content[field])?latest[field]:p.content[field],
      ]))
    : null;
  const decisionInputs=(proposed:boolean)=>Object.fromEntries(Object.values(s.decisions)
    .map(decision=>[decision.id,decision.archived||decision.supersededBy?null:proposed&&decision.id===d.id?p.content:current(s,decision)]));
  function structuredInputs(proposed:boolean) {
    const decisions=Object.entries(decisionInputs(proposed));
    return {
      dates:Object.fromEntries(decisions.map(([id,item])=>[id,item?.date??null])),
      budgets:Object.fromEntries(decisions.flatMap(([id,item])=>item?.budget!=null&&item.currency?[[id,{amount:item.budget,currency:item.currency}]]:[])),
      numbers:Object.fromEntries(Object.values(s.actions).flatMap(item=>!item.archived&&item.durationDays?[[item.id,{amount:item.durationDays,unit:'days'}]]:[])),
      completion:Object.fromEntries(Object.values(s.actions).flatMap(item=>item.archived||item.jira?[]:[[item.id,{state:item.state,source:'LOCAL' as const,confirmed:true}]])),
      activeDecisions:Object.fromEntries(decisions.map(([id,item])=>[id,item!==null])),
      reviewers:p.reviewers,
    };
  }
  const enabled=Object.values(s.collaboration.rules).filter(r=>r.enabled&&(
    r.rule.kind==='REVIEWER_MIN'&&r.initiative===d.initiative||('target' in r.rule&&ids.has(r.rule.target))||
    ('left' in r.rule&&(ids.has(r.rule.left)||ids.has(r.rule.right)))
  ));
  const baselineInputs=enabled.length?structuredInputs(false):{};
  const proposedInputs=enabled.length?structuredInputs(true):{};
  const structured=enabled.sort((a,b)=>a.id.localeCompare(b.id)).map(r=>({...r,
    baseline:evaluateRule(r.rule,baselineInputs),proposed:evaluateRule(r.rule,proposedInputs)}));
  const material = {constraints,...(structured.length?{structured}:{}),owner:p.content.owner,affected:affected.map(({id,direct,stakeholder,reassessment,relations})=>
    ({id,direct,stakeholder,reassessment,relations}))};
  const fingerprint = createHash('sha256').update(JSON.stringify(material,(_key,value)=>{
    if(!value||typeof value!=='object'||Array.isArray(value))return value;
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]));
  })).digest('hex');
  return {proposalRevision:p.revision,reviewRound:p.reviewRound,fingerprint,diff,impact:affected,constraints,structured,stale:d.head!==p.base,
    base,current:latest,proposed:p.content,conflicting,mergeDraft};
}
export function assertProposalIntent(s:Workspace,id:unknown,revision:unknown,fingerprint:unknown,withReport:boolean,reviewRound?:unknown) {
  const p=proposalRecord(s,id);
  requireThat(revision===p.revision,'The proposal revision changed. Reload before continuing.');
  if(withReport)requireThat((p.reviewRound&&reviewRound===p.reviewRound)||
    (p.state==='APPLIED'&&p.reviewRound===undefined&&reviewRound===undefined),
    'The review round changed. Reopen the proposal or submit it again before approving.');
  if(withReport)requireThat(typeof fingerprint==='string'&&fingerprint===p.fingerprint,
    'The reviewed impact changed. Refresh the proposal or submit it for fresh review.');
}
export function drainReassessment(s:Pick<Workspace,'reassessmentWork'|'obligations'>,version:string,limit=20):number {
  const item=s.reassessmentWork[version];
  if (!item) return 0;
  const end=Math.min(item.targets.length,item.cursor+limit);
  const count=end-item.cursor;
  for(const action of item.targets.slice(item.cursor,end)) {
    s.obligations[`${version}:${action}`]??={action,version};
  }
  item.cursor=end;
  return count;
}
export function visibleObligations(s:Workspace):Workspace['obligations'] {
  const visible={...s.obligations};
  for(const [version,work] of Object.entries(s.reassessmentWork)) {
    for(const action of work.targets.slice(work.cursor))visible[`${version}:${action}`]??={version,action};
  }
  return visible;
}
function graphRecord(s: Workspace,id: string): Item|undefined {
  if(Object.hasOwn(s.members,id))return {id,title:id};
  if(Object.hasOwn(s.proposals,id)) {
    const proposal=s.proposals[id];
    const decision=s.decisions[proposal.decision];
    if(decision&&!decision.archived&&!decision.supersededBy)return {id,title:proposal.alternative??proposal.content.title,initiative:decision.initiative};
  }
  for(const records of [s.initiatives,s.meetings,s.decisions,s.actions,s.milestones,s.collaboration.documents??{}]) {
    if(Object.hasOwn(records,id)&&!records[id].archived&&!s.decisions[id]?.supersededBy)return records[id];
  }
}
function structuredEndpoint(s:Workspace,id:unknown) {
  const key=string(id,'record');
  const record=graphRecord(s,key);
  requireThat(record,'Record unavailable.');
  const kind=Object.hasOwn(s.actions,key)?'Action':Object.hasOwn(s.decisions,key)?'Decision':
    Object.hasOwn(s.milestones,key)?'Milestone':'Context';
  return {id:key,kind,initiative:record.initiative};
}
export function graph(s: Workspace): GraphEdge[] {
  const links:GraphEdge[]=edgesFor(s).map(edge=>{
    const id=`${edge.kind}:${edge.from}:${edge.to}`;
    return Object.hasOwn(s.edges,id)?{...edge,id}:edge;
  });
  for(const [id,edge] of Object.entries(s.edges)) {
    if(edge.kind==='RELATED_TO'&&graphRecord(s,edge.from)&&graphRecord(s,edge.to))links.push({...edge,id});
  }
  const add=(kind:string,from:string,to:string|undefined)=>{if(to)links.push({kind,from,to});};
  for(const d of Object.values(s.decisions)) if(!d.archived) {
    add('BELONGS_TO',d.id,d.initiative);
    add('SUPERSEDES',d.supersededBy??'',d.supersededBy?d.id:undefined);
    if(d.meeting&&!s.meetings[d.meeting]?.archived)add('DECIDED_IN',d.id,d.meeting);
    const owner=current(s,d)?.owner;
    if(owner&&Object.hasOwn(s.members,owner))add('OWNED_BY',d.id,owner);
  }
  for(const a of Object.values(s.actions)) if(!a.archived) {
    add('BELONGS_TO',a.id,a.initiative);
    if(a.sourceMeeting&&s.meetings[a.sourceMeeting]&&!s.meetings[a.sourceMeeting].archived)
      add('SOURCED_FROM',a.id,a.sourceMeeting);
    if(a.assignee&&Object.hasOwn(s.members,a.assignee))add('ASSIGNED_TO',a.id,a.assignee);
  }
  for(const m of Object.values(s.meetings)) if(!m.archived) {
    add('BELONGS_TO',m.id,m.initiative);
    if(m.follows&&!s.meetings[m.follows]?.archived)add('FOLLOWS_UP',m.id,m.follows);
  }
  for(const i of Object.values(s.initiatives)) if(i.owner&&Object.hasOwn(s.members,i.owner))add('OWNED_BY',i.id,i.owner);
  for(const m of Object.values(s.milestones))if(!m.archived)add('BELONGS_TO',m.id,m.initiative);
  for(const document of Object.values(s.collaboration.documents??{}))
    if(!document.archived)add('BELONGS_TO',document.id,document.initiative);
  for(const p of Object.values(s.proposals))
    if(graphRecord(s,p.id))add('PROPOSES',p.id,p.decision);
  return links;
}

/**
 * Role changes and removal, with the cleanup that keeps governance consistent: removed or downgraded
 * people leave initiative policies, RACI and in-flight reviews. The last administrator is protected.
 * A role change resets any custom capability list to the new role's defaults; Portal grants remain.
 */
export function applyMemberRole(s:Workspace,id:string,role:Role|'remove') {
  if (s.members[id] === 'admin' && role !== 'admin') {
    requireThat(Object.values(s.members).filter(x=>x==='admin').length>1,'The last administrator cannot be removed.');
  }
  const access=s.collaboration.access;
  if (role === 'remove') {
    requireThat(Object.hasOwn(s.members,id),'Member unavailable.');
    delete s.members[id];delete s.collaboration.inbox[id];
    if(access)delete access[id];
    for(const group of Object.values(s.collaboration.departments))group.members=group.members.filter(member=>member!==id);
    for(const [decision,raci] of Object.entries(s.collaboration.raci)) {
      if(raci.accountable===id)delete s.collaboration.raci[decision];
      else for(const key of ['responsible','consulted','informed'] as const)raci[key]=raci[key].filter(member=>member!==id);
    }
  } else {
    if(s.members[id]!==role&&access&&Object.hasOwn(access,id)){
      const {capabilities:_custom,preset:_preset,...rest}=access[id];
      access[id]=rest;
    }
    s.members[id]=role;
  }
  if(role==='remove'||role==='viewer')for(const initiative of Object.values(s.initiatives)){
    const policy=initiative.governance;
    if(!policy)continue;
    const old=JSON.stringify(policy);
    policy.editors=policy.editors.filter(member=>member!==id);
    policy.maintainers=policy.maintainers?.filter(member=>member!==id)??[];
    policy.reviewers=policy.reviewers.filter(member=>member!==id);
    if(JSON.stringify(policy)!==old||initiative.owner===id)invalidateInitiativeReview(s,initiative.id,'Initiative membership changed.');
    if(initiative.owner===id)delete initiative.owner;
  }
  if (role === 'remove' || role === 'viewer') for (const p of Object.values(s.proposals)) {
    if (['IN_REVIEW','APPROVED'].includes(p.state) && p.reviewers.includes(id)) reset(p,'A designated reviewer lost eligibility.');
  }
}
export function mutate(s: Workspace, kind: string, input: Input, c: Context): string {
  authorize(s,c.actor, ['member','constraint','archive','supersede'].includes(kind) ? 'admin' : kind==='reassess'?'viewer':'editor');
  let target = c.id;
  let reason: string | undefined;
  let relationshipImpactChanged=false;
  switch (kind) {
    case 'member': {
      const id = account(input.account);
      const role = input.role;
      requireThat(role === 'admin' || role === 'editor' || role === 'viewer' || role === 'remove','Invalid role.');
      applyMemberRole(s,id,role);
      target=id;reason='Membership role: '+role;
      break;
    }
    case 'initiativeGovernance': {
      const initiative=active(entry(s.initiatives,input.id,'Initiative'));
      requireThat(canManageInitiative(s,c.actor,initiative.id),'Initiative governance permission required.');
      const readEditors=(value:unknown,field:string)=>arrayOfIds(value??[],field).map(id=>{
        id=account(id);authorize(s,id,'editor');return id;
      });
      const editors=readEditors(input.editors,'editors');
      const maintainers=readEditors(input.maintainers,'maintainers');
      const reviewers=readEditors(input.reviewers,'reviewers');
      // Departments are retired; an existing historical value is preserved but no longer edited.
      const department=initiative.governance?.department;
      const minimum=optionalMeasure(input.minimum,'reviewer count',12)??1;
      requireThat(reviewers.every(id=>editors.includes(id)||maintainers.includes(id)||id===initiative.owner||s.members[id]==='admin'),
        'Default reviewers must be initiative editors or maintainers.');
      requireThat(s.members[c.actor]==='admin'||initiative.owner===c.actor||maintainers.includes(c.actor),
        'Keep yourself as a maintainer or ask the owner to update governance.');
      reason=string(input.reason,'governance change reason',500);
      initiative.governance={editors,maintainers,reviewers,minimum,...(department?{department}:{}),
        revision:(initiative.governance?.revision??0)+1};
      invalidateInitiativeReview(s,initiative.id,'The initiative review policy or membership changed.');
      target=initiative.id;break;
    }
    case 'initiative':
    case 'updateInitiative': {
      const previous=kind==='updateInitiative'?active(entry(s.initiatives,input.id,'Initiative')):undefined;
      if(previous) {
        authorizeInitiative(s,c.actor,previous.id);
        if(previous.governance)requireThat(canManageInitiative(s,c.actor,previous.id),'Initiative governance permission required.');
      }
      target=previous?.id??target;
      const owner=input.owner?account(input.owner):previous?undefined:c.actor;
      if(previous&&previous.owner!==owner)requireThat(canManageInitiative(s,c.actor,previous.id),'Initiative governance permission required.');
      if(owner)authorize(s,owner,'editor');
      const title=string(input.title,'initiative name');
      if(previous?.governance?.reviewers.includes(previous.owner??'')&&previous.owner!==owner&&
          !previous.governance.editors.includes(previous.owner!)&&!previous.governance.maintainers?.includes(previous.owner!)&&s.members[previous.owner!]!=='admin')
        throw new DomainError('Update default reviewers before transferring this initiative.');
      s.initiatives[target]={...previous,id:target,title};
      if(owner)s.initiatives[target].owner=owner;else delete s.initiatives[target].owner;
      if(previous?.governance&&previous.owner!==owner)invalidateInitiativeReview(s,target,'Initiative ownership changed.');
      if(previous?.owner!==owner)reason=`Owner: ${previous?.owner??'Unassigned'} → ${owner??'Unassigned'}`;
      break;
    }
    case 'meeting':
    case 'milestone':
    case 'action':
    case 'decision': {
      const initiative=active(entry(s.initiatives,input.initiative,'Initiative')).id;
      authorizeInitiative(s,c.actor,initiative);
      const item={id:target,initiative,title:string(input.title,'title')};
      if (kind==='meeting') {
        const parent = input.follows ? active(entry(s.meetings,input.follows,'Earlier meeting')) : undefined;
        requireThat(!parent || parent.initiative===initiative,'Meeting must belong to this initiative.');
        s.meetings[target]={...item,notes:string(input.notes,'meeting notes',8000),organizer:c.actor,...meetingDetails(s,input),
          ...(parent ? {follows:parent.id} : {})};
      }
      if (kind==='decision') {
        const source=input.meeting ? active(entry(s.meetings,input.meeting,'Meeting')) : undefined;
        requireThat(!source || source.initiative===initiative,'Meeting must belong to this initiative.');
        s.decisions[target]={...item,head:null,...(source ? {meeting:source.id} : {})};
      }
      if (kind==='milestone') s.milestones[target]=item;
      if (kind==='action') {
        const assignee=input.assignee ? account(input.assignee) : undefined;
        if (assignee) authorize(s,assignee);
        const source=input.sourceMeeting?active(entry(s.meetings,input.sourceMeeting,'Meeting')):undefined;
        requireThat(!source||source.initiative===initiative,'Meeting must belong to this initiative.');
        const weight=optionalMeasure(input.weight,'weight',1000),durationDays=optionalMeasure(input.durationDays,'duration in days',3650);
        const {start,due,description,priority}=actionDetails(input);
        s.actions[target]={...item,state:'NOT_STARTED',due:due??null,
          ...(start?{start}:{}),...(description?{description}:{}),...(priority?{priority}:{}),
          ...(weight?{weight}:{}),...(durationDays?{durationDays}:{}),
          ...(source?{sourceMeeting:source.id}:{}),...(assignee ? {assignee} : {})};
        if(assignee)notify(s,[assignee],c,'action assigned',target);
      }
      break;
    }
    case 'updateMeeting': {
      const meeting=active(entry(s.meetings,input.id,'Meeting'));
      authorizeInitiative(s,c.actor,meeting.initiative);
      const title=string(input.title,'title');
      const details=meetingDetails(s,input,meeting.participants);
      delete meeting.time;delete meeting.description;delete meeting.agenda;
      Object.assign(meeting,{title,...details});
      target=meeting.id;
      break;
    }
    case 'updateMilestone': {
      const milestone=active(entry(s.milestones,input.id,'Milestone'));
      authorizeInitiative(s,c.actor,milestone.initiative);
      milestone.title=string(input.title,'title');
      target=milestone.id;
      break;
    }
    case 'updateAction': {
      const action=active(entry(s.actions,input.id,'Action'));
      authorizeInitiative(s,c.actor,action.initiative);
      const state=Object.hasOwn(input,'state')?input.state:action.jira?'UNKNOWN':action.state;
      requireThat(state==='NOT_STARTED'||state==='IN_PROGRESS'||state==='BLOCKED'||state==='COMPLETED'||state==='CANCELLED'||(state==='UNKNOWN'&&action.jira),'Invalid action status.');
      if (action.jira) requireThat(state==='UNKNOWN'||state===action.state,'Jira owns linked action status.');
      const next=Object.hasOwn(input,'assignee')?(input.assignee?account(input.assignee):undefined):action.assignee;
      if(next&&next!==action.assignee)authorize(s,next);
      const details=actionDetails(input,action);
      const title=Object.hasOwn(input,'title')?string(input.title,'title'):action.title;
      if(next!==action.assignee)reason=`Assignee: ${action.assignee??'Unassigned'} → ${next??'Unassigned'}. ${string(input.reason,'assignment change reason',300)}`;
      if(next&&next!==action.assignee)notify(s,[next],c,'action assigned',action.id);
      if(next)action.assignee=next;else delete action.assignee;
      for(const [key,label,max] of [['weight','weight',1000],['durationDays','duration in days',3650]] as const) {
        if(!Object.hasOwn(input,key))continue;
        const measure=optionalMeasure(input[key],label,max);
        if(measure)action[key]=measure;else delete action[key];
      }
      action.title=title;
      action.due=details.due??null;
      if(details.start)action.start=details.start;else delete action.start;
      if(details.description)action.description=details.description;else delete action.description;
      if(details.priority)action.priority=details.priority;else delete action.priority;
      if(!action.jira)action.state=state as Execution;target=action.id;
      break;
    }
    case 'meetingFollowUp': {
      const meeting=active(entry(s.meetings,input.id,'Meeting'));
      authorizeInitiative(s,c.actor,meeting.initiative);
      const notes=string(input.notes,'follow-up notes',2000);
      const followUps=meeting.followUps??=[];
      requireThat(followUps.length<20,'Use a new meeting record for additional follow-ups.');
      followUps.push({notes,actor:c.actor,at:c.now});
      target=meeting.id;
      break;
    }
    case 'document': {
      const documents=s.collaboration.documents??={};
      const existing=input.id?active(entry(documents,input.id,'Document')):undefined;
      target=existing?.id??target;
      if(existing)authorizeInitiative(s,c.actor,existing.initiative);
      const title=string(input.title,'document title');
      const initiative=input.initiative?active(entry(s.initiatives,input.initiative,'Initiative')).id:undefined;
      authorizeInitiative(s,c.actor,initiative);
      let url:string|undefined;
      if(input.url) {
        try {
          const address=new URL(string(input.url,'document URL',2048));
          if(address.protocol!=='https:'||address.username||address.password)throw new Error();
          url=address.href;
        } catch {throw new DomainError('Enter an HTTPS document URL without credentials.');}
      }
      documents[target]={id:target,title,...(initiative?{initiative}:{}),...(url?{url}:{})};
      break;
    }
    case 'edge': {
      const authorizeEndpoint=(id:string)=>{
        const item=graphRecord(s,id)??[s.actions,s.decisions,s.meetings,s.milestones,s.collaboration.documents??{}]
          .find(records=>Object.hasOwn(records,id))?.[id];
        const proposal=Object.hasOwn(s.proposals,id)?s.proposals[id]:undefined;
        authorizeInitiative(s,c.actor,Object.hasOwn(s.initiatives,id)?id:proposal?s.decisions[proposal.decision]?.initiative:item?.initiative);
      };
      if(input.id&&input.remove===true) {
        const id=string(input.id,'relationship',500);
        const edge=entry(s.edges,id,'Relationship');
        authorizeEndpoint(edge.from);authorizeEndpoint(edge.to);
        relationshipImpactChanged=edge.kind!=='RELATED_TO';
        delete s.edges[id];
        reason='Removed relationship.';
        target=id;
        break;
      }
      const replacedId=input.id?string(input.id,'relationship',500):undefined;
      const replaced=replacedId?entry(s.edges,replacedId,'Relationship'):undefined;
      if(replaced)requireThat((replaced.from===input.from&&replaced.to===input.to)||
        (replaced.to===input.from&&replaced.from===input.to),'Reconnect records to change endpoints.');
      const label=Object.hasOwn(input,'label')?(input.label?string(input.label,'relationship label',80):undefined):replaced?.label;
      if(input.kind==='RELATED_TO') {
        const left=string(input.from,'source record');
        const right=string(input.to,'target record');
        requireThat(left!==right,'Choose distinct records.');
        requireThat(graphRecord(s,left)&&graphRecord(s,right),'Record unavailable.');
        authorizeEndpoint(left);authorizeEndpoint(right);
        const [from,to]=[left,right].sort();
        const key=`RELATED_TO:${from.length}:${from}:${to}`;
        if(input.remove===true)delete s.edges[key];
        else {
          requireThat(replacedId===key||!Object.hasOwn(s.edges,key),'That relationship already exists.');
          if(replacedId&&replacedId!==key)delete s.edges[replacedId];
          s.edges[key]={kind:'RELATED_TO',from,to,...(label?{label}:{})};
          relationshipImpactChanged=Boolean(replaced&&replaced.kind!=='RELATED_TO');
        }
        reason=input.remove===true?'Removed relationship.':replaced?'Edited relationship.':'Added relationship.';
        target=key;
        break;
      }
      const from=structuredEndpoint(s,input.from);
      const edgeKind=input.kind;
      requireThat(edgeKind==='IMPLEMENTS'||edgeKind==='DEPENDS_ON'||edgeKind==='BLOCKS'||edgeKind==='CONTRIBUTES_TO','Unsupported relationship.');
      const to=structuredEndpoint(s,input.to);
      requireThat(from.id!==to.id,'Relationship must connect distinct records.');
      authorizeInitiative(s,c.actor,from.initiative);authorizeInitiative(s,c.actor,to.initiative);
      requireThat(structuredRelationshipKinds(from,to).includes(edgeKind),
        from.kind==='Decision'&&to.kind==='Decision'?'Change decision dependencies in a proposal.':'Unsupported relationship for these records.');
      const key=`${edgeKind}:${from.id}:${to.id}`;
      const previous=s.edges[key];
      const savedLabel=Object.hasOwn(input,'label')?label:label??previous?.label;
      const edge:Edge={kind:edgeKind,from:from.id,to:to.id,...(savedLabel?{label:savedLabel}:{})};
      relationshipImpactChanged=input.remove===true?Object.hasOwn(s.edges,key):replacedId!==key&&!Object.hasOwn(s.edges,key);
      if (input.remove===true) delete s.edges[key];
      else {
        requireThat(!replacedId||replacedId===key||!Object.hasOwn(s.edges,key),'That relationship already exists.');
        const links=edgesFor(s).filter(link=>!replaced||
          link.kind!==replaced.kind||link.from!==replaced.from||link.to!==replaced.to);
        verifyCycles([...links,edge]);
        if(replacedId&&replacedId!==key)delete s.edges[replacedId];
        s.edges[key]=edge;
      }
      reason=input.remove===true?'Removed relationship.':replaced?'Edited relationship.':'Added relationship.';
      target=key;
      break;
    }
    case 'constraint': {
      reason=string(input.reason,'constraint change reason',500);
      const old=input.id ? entry(s.constraints,input.id,'Rule') : undefined;
      const left=active(entry(s.decisions,input.left,'Left decision'));
      const right=active(entry(s.decisions,input.right,'Right decision'));
      requireThat(left.id!==right.id && left.initiative===right.initiative,'Choose distinct decisions in one initiative.');
      const operator=input.operator, severity=input.severity;
      requireThat(operator==='<'||operator==='<=','Invalid date operator.');
      requireThat(severity==='BLOCKING'||severity==='ADVISORY','Invalid severity.');
      target=old?.id??target;
      const affected = new Set([left.id,right.id,old?.left,old?.right]);
      for (const p of Object.values(s.proposals)) {
        if (!['IN_REVIEW','APPROVED'].includes(p.state) || s.decisions[p.decision].archived) continue;
        // A rule can be relevant to a proposal through a cross-initiative impact path.
        let relevant = true;
        try { relevant=affected.has(p.decision)||preview(s,p.id).impact.some(x=>affected.has(x.id)); }
        catch (error) { if (!(error instanceof DomainError)) throw error; }
        if (relevant) reset(p,'A relevant date rule changed.');
      }
      s.constraints[target]={id:target,left:left.id,right:right.id,operator,severity,
        revision:(old?.revision??0)+1,enabled:input.enabled!==false};
      break;
    }
    case 'proposal':
    case 'editProposal':
    case 'restore': {
      const old=kind==='editProposal'?proposalRecord(s,input.proposal):undefined;
      const snapshot=kind==='restore'?entry(s.versions,input.version,'Version'):undefined;
      const d=activeDecision(entry(s.decisions,old?.decision??snapshot?.decision??input.decision,'Decision'));
      if (old) {
        requireThat(old.author===c.actor||s.members[c.actor]==='admin','Permission denied.');
        requireThat(['DRAFT','IN_REVIEW','APPROVED','CHANGES_REQUESTED'].includes(old.state),'Proposal cannot be edited.');
      }
      const author=old?.author??c.actor;
      authorizeInitiative(s,c.actor,d.initiative);
      const explicit=arrayOfIds(input.reviewers??[],'reviewers').map(account);
      const reviewers=explicit.length?explicit:defaultReviewers(s,d,author,c.actor);
      requireThat(!reviewers.includes(author)&&!reviewers.includes(c.actor),'Choose a reviewer independent of the proposal and revision authors.');
      for(const r of reviewers) {
        authorizeInitiative(s,r,d.initiative);
        requireThat(can(s,r,'gov.approve'),'Each reviewer needs permission to approve proposals.');
      }
      const proposed=content(s,d,snapshot?.content ?? {...input,evidenceMeetings:input.evidenceMeetings??old?.content.evidenceMeetings??current(s,d)?.evidenceMeetings});
      const alternative=Object.hasOwn(input,'alternative')?(input.alternative?string(input.alternative,'alternative name',100):undefined):old?.alternative;
      target=old?.id??target;
      const p: Proposal={id:target,decision:d.id,base:old&&!input.rebase?old.base:d.head,author,revisionAuthor:c.actor,content:proposed,
        reviewers,approved:[],...(old?.reviews?{reviews:old.reviews}:{}),...(alternative?{alternative}:{}),revision:(old?.revision??0)+1,state:old?.state==='CHANGES_REQUESTED'?'CHANGES_REQUESTED':'DRAFT',
        ...(snapshot?{reason:string(input.rationale,'restore reason',1000)}:old?.reason?{reason:old.reason}:{})};
      verifyCycles(edgesFor(s,p));
      s.proposals[target]=p;
      break;
    }
    case 'submit':
    case 'review':
    case 'withdraw':
    case 'apply': {
      const p=proposalRecord(s,input.proposal);
      target=p.id;
      const decision=entry(s.decisions,p.decision,'Decision');
      authorizeInitiative(s,c.actor,decision.initiative);
      if (kind==='withdraw') {
        requireThat(!['APPLIED','REJECTED','WITHDRAWN'].includes(p.state),'Proposal is closed.');
        requireThat(c.actor===p.author||s.members[c.actor]==='admin','Permission denied.');
        if(input.notSelected===true) {
          reason=string(input.reason,'reason this alternative was not selected',500);
          p.resolution={kind:'NOT_SELECTED',reason,actor:c.actor,at:c.now};
        }
        p.state='WITHDRAWN'; break;
      }
      if (kind==='apply' && p.state==='APPLIED' && p.result) return p.result;
      const d=activeDecision(entry(s.decisions,p.decision,'Decision'));
      requireThat(d.head===p.base,'Proposal has a stale base. Rebase and request fresh review.');
      for(const r of p.reviewers) authorizeInitiative(s,r,d.initiative);
      const minimum=reviewMinimum(s,d.initiative);
      requireThat(!p.reviewers.includes(p.author)&&!p.reviewers.includes(p.revisionAuthor??p.author),
        'An author cannot review their own revision. Choose independent reviewers.');
      const report=preview(s,p.id);
      verifyCycles(edgesFor(s,p));
      if (kind==='submit') {
        requireThat(c.actor===p.author||s.members[c.actor]==='admin','Permission denied.');
        requireThat(['DRAFT','CHANGES_REQUESTED'].includes(p.state),'Proposal is not ready to submit.');
        requireThat(p.reviewers.length>=minimum,`This initiative requires ${minimum} designated reviewers.`);
        requireThat(report.diff.length,'The proposal has no changes.');
        p.policyRevision=s.collaboration.policy.revision;p.submittedBy=c.actor;p.reviewRound=c.id;
        notify(s,p.reviewers,c,'review requested',p.id);
        const roles=s.collaboration.raci[decision.id];
        if(roles?.consulted.length)notify(s,roles.consulted.filter(id=>!p.reviewers.includes(id)),c,'consultation requested',p.id);
        p.fingerprint=report.fingerprint;p.state='IN_REVIEW';p.approved=[];delete p.approvalReset;break;
      }
      requireThat((p.policyRevision??0)===s.collaboration.policy.revision,'The approval policy changed. Submit again.');
      if (kind==='review') {
        requireThat(p.reviewers.includes(c.actor)&&p.author!==c.actor&&p.revisionAuthor!==c.actor,'Only a designated independent reviewer can review.');
        requireThat(p.state==='IN_REVIEW','Proposal is not in review.');
        requireThat(p.fingerprint===report.fingerprint,'Impact changed. Edit and resubmit for fresh review.');
        if (input.outcome==='REJECT'||input.outcome==='CHANGES') {
          // A returned or rejected proposal must say why; the reason is part of the decision record.
          reason=string(input.reason,input.outcome==='REJECT'?'rejection reason':'requested change',500);
          p.state=input.outcome==='REJECT'?'REJECTED':'CHANGES_REQUESTED';
          recordReview(p,{actor:c.actor,outcome:input.outcome,reason,at:c.now,round:p.reviewRound,revision:p.revision});
          notify(s,[p.author],c,p.state==='REJECTED'?'proposal rejected':'revision requested',p.id);
          break;
        }
        requireThat(input.outcome==='APPROVE','Invalid review outcome.');
        if(!p.approved.includes(c.actor))recordReview(p,{actor:c.actor,outcome:'APPROVE',at:c.now,round:p.reviewRound,revision:p.revision});
        if (!p.approved.includes(c.actor)) p.approved.push(c.actor);
        if (p.reviewers.every(r=>p.approved.includes(r))) {p.state='APPROVED';notify(s,[p.author],c,'proposal approved',p.id);}
        break;
      }
      requireThat(p.state==='APPROVED'&&p.reviewers.length>=minimum&&p.reviewers.every(r=>p.approved.includes(r)),p.approvalReset??'Independent approval is required.');
      requireThat(p.fingerprint===report.fingerprint,'Impact changed. Edit and resubmit for fresh review.');
      requireThat(!report.constraints.some(x=>x.severity==='BLOCKING'&&x.proposed!=='PASS'),'A blocking date rule failed or has unknown inputs.');
      requireThat(!report.structured.some(x=>x.severity==='BLOCKING'&&x.proposed.outcome!=='PASS'),'A blocking structured rule failed or has unknown inputs.');
      requireThat((!report.constraints.some(x=>x.severity==='ADVISORY'&&x.proposed!=='PASS')&&
        !report.structured.some(x=>x.severity==='ADVISORY'&&x.proposed.outcome!=='PASS'))||
        input.acknowledge===report.fingerprint,'Acknowledge the advisory findings.');
      const referenced=new Set([
        ...report.impact.flatMap(hit=>hit.path),
        ...report.constraints.flatMap(rule=>[rule.left,rule.right]),
      ]);
      const labels=Object.fromEntries([...referenced].map(id=>[id,
        id===d.id?p.content.title:(s.decisions[id]??s.actions[id]??s.milestones[id])?.title??id]));
      const version={decision:d.id,number:d.head?s.versions[d.head].number+1:1,parent:d.head,
        content:structuredClone(p.content),proposal:p.id,reviewers:[...p.approved],appliedBy:c.actor,at:c.now,
        publication:{revision:p.revision,submittedBy:p.submittedBy??p.author,revisionAuthor:p.revisionAuthor??p.author,reviewRound:p.reviewRound,acknowledged:input.acknowledge===report.fingerprint,
          labels,report:structuredClone(report)}};
      s.versions[c.id]=version;d.head=c.id;d.title=p.content.title;p.result=c.id;p.state='APPLIED';
      const targets=report.impact.filter(hit=>hit.reassessment).map(hit=>hit.id);
      if(targets.length)s.reassessmentWork[c.id]={targets,cursor:0};
      notify(s,[p.author,...p.reviewers],c,'proposal published',p.id);
      const byOwner=new Map<string,string>();
      for(const id of targets) {
        const owner=s.actions[id]?.assignee;
        if(owner&&!byOwner.has(owner))byOwner.set(owner,id);
      }
      for(const [owner,id] of byOwner)notify(s,[owner],c,'action reassessment',id);
      propagatePublication(s,c,d,p,version,report.impact);
      audit(s,c,kind,p.id,report.fingerprint);
      return c.id;
    }
    case 'reassess': {
      const obligation=entry(visibleObligations(s),input.id,'Reassessment');
      if(s.actions[obligation.action]?.assignee!==c.actor)authorizeInitiative(s,c.actor,s.actions[obligation.action]?.initiative);
      requireThat(!obligation.resolved,'Reassessment is already resolved.');
      reason=string(input.reason,'disposition and reason',500);
      target=string(input.id,'obligation');s.obligations[target]={...obligation,resolved:c.now};
      break;
    }
    case 'supersede': {
      const decision=activeDecision(entry(s.decisions,input.id,'Decision'));
      const replacement=activeDecision(entry(s.decisions,input.replacement,'Replacement'));
      requireThat(decision.id!==replacement.id&&decision.initiative===replacement.initiative&&decision.head&&replacement.head,
        'Choose two distinct approved decisions in the same initiative.');
      requireThat(!Object.values(s.constraints).some(r=>r.enabled&&(r.left===decision.id||r.right===decision.id)),
        'Revise the referencing rule before superseding.');
      requireThat(!edgesFor(s).some(e=>isPrerequisite(e,decision.id)),
        'Resolve active dependencies before superseding.');
      reason=string(input.reason,'supersession reason',500);
      decision.supersededBy=replacement.id;
      target=decision.id;
      break;
    }
    case 'archive': {
      reason=string(input.reason,'archive reason',500);
      const items={...s.meetings,...s.decisions,...s.actions,...s.milestones,...s.collaboration.documents};
      const item=active(entry<Item>(items,input.id,'Record'));
      authorizeInitiative(s,c.actor,item.initiative);
      requireThat(!Object.values(s.constraints).some(r=>r.enabled&&(r.left===item.id||r.right===item.id)),'Disable the referencing rule before archiving.');
      requireThat(!edgesFor(s).some(e=>isPrerequisite(e,item.id)),'Resolve active dependencies before archiving.');
      requireThat(!Object.values(s.collaboration.rules).some(x=>x.enabled&&
        (('target' in x.rule&&x.rule.target===item.id)||('left' in x.rule&&(x.rule.left===item.id||x.rule.right===item.id)))),
        'Disable the referencing structured rule before archiving.');
      item.archived=true;target=item.id;break;
    }
    default: throw new DomainError('Unsupported operation.');
  }
  if(relationshipImpactChanged||['updateAction','archive','member','supersede'].includes(kind)) {
    for(const p of Object.values(s.proposals)) {
      if(!['IN_REVIEW','APPROVED'].includes(p.state)||s.decisions[p.decision].archived||s.decisions[p.decision].supersededBy||s.decisions[p.decision].head!==p.base)continue;
      try { if(p.fingerprint!==preview(s,p.id).fingerprint)reset(p,'Impact changed. Submit for fresh review.'); }
      catch(error) {
        if(!(error instanceof DomainError))throw error;
        reset(p,'Impact needs to be recalculated. Submit for fresh review.');
      }
    }
  }
  audit(s,c,kind,target,reason);
  return target;
}
