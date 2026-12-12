import {privacy} from '@forge/api';
import {kvs,Filter,FilterConditions,WhereConditions} from '@forge/kvs';
import {authorize,DomainError,type Workspace} from './domain';
import {load,privacyReportingSnapshot,workspaceId,migratePreferenceLifecycle,type PreferenceSubject} from './store';
import {sampleOwnerKey} from './sample';

const store=()=>kvs.entity<{data:unknown}>('workspace-data');
const key=(id:string)=>`workspace:${id}:privacy`;
type State={inventoryRevision?:number;reportedAt?:string;accounts?:string[];attention?:{accountId:string;status:'closed'|'updated'}[]};
const week=7*24*60*60*1000;
const single=new Set(['actor','author','revisionAuthor','submittedBy','owner','assignee','organizer',
  'appliedBy','attachedBy','accountable','stakeholder']);
const multiple=new Set(['members','participants','reviewers','approved','editors','maintainers','responsible','consulted','informed']);

export function privacyInventory(s:Workspace) {
  const accounts=new Set(Object.keys(s.members));
  function visit(value:unknown,name='') {
    if(name==='labels'||name==='homes'||name==='references'||name==='inbox')return;
    if(name==='members'&&value&&typeof value==='object'&&!Array.isArray(value)) {
      for(const actor of Object.keys(value))accounts.add(actor);
      return;
    }
    if(typeof value==='string'&&single.has(name))accounts.add(value);
    if(Array.isArray(value)) {
      for(const item of value) {
        if(typeof item==='string'&&multiple.has(name))accounts.add(item);
        else visit(item);
      }
    } else if(value&&typeof value==='object') {
      for(const [field,item] of Object.entries(value))visit(item,field);
    }
  }
  visit(s);
  for(const actor of Object.keys(s.collaboration.inbox))accounts.add(actor);
  for(const recipients of Object.values(s.collaboration.portals?.shares??{}))
    for(const actor of recipients)accounts.add(actor);
  const oldest=s.audit.map(row=>row.at).filter(at=>Number.isFinite(Date.parse(at))).sort()[0];
  if(!oldest)throw new DomainError('Cannot establish the age of stored user data.');
  // Fictional sample people (ADR-0007) are not Atlassian accounts and are never reported; the sample's real
  // creator is reported like any other member.
  const fictional=new Set(Object.keys(s.collaboration.sample?.people??{}));
  return [...accounts].filter(actor=>actor&&actor!=='unknown'&&!fictional.has(actor)).sort().map(accountId=>({accountId,updatedAt:oldest}));
}

export async function privacyStatus(id:string,actor:string) {
  const {s}=await load(id,actor);authorize(s,actor,'admin');
  const state=(await store().get(key(id)))?.data as State??{};
  return {...state,enabled:process.env.DECIFOLD_PRIVACY_REPORTING==='enabled'};
}
export async function reportWorkspacePrivacy(id:string) {
  if(process.env.DECIFOLD_PRIVACY_REPORTING!=='enabled')return;
  const roots=kvs.entity<{revision:number;work?:string}>('workspace');
  const initialRoot=await roots.get('workspace:'+id);
  if(!initialRoot||initialRoot.work==='erasing')throw new DomainError('Workspace unavailable for privacy reporting.');
  const state=(await store().get(key(id)))?.data as State|undefined;
  if(state?.inventoryRevision===initialRoot.revision&&state.reportedAt&&
    Date.now()-Date.parse(state.reportedAt)<week)return;
  const s=await privacyReportingSnapshot(id);
  const inventory=privacyInventory(s);
  const due=!state?.reportedAt||Date.now()-Date.parse(state.reportedAt)>=week;
  const accounts=due?inventory:inventory.filter(item=>!state.accounts?.includes(item.accountId));
  // Even when an edit introduced no new identities, checkpoint its revision so the
  // next scheduled sweep does not reread unchanged history indefinitely.
  const updates=accounts.length?await privacy.reportPersonalData(accounts):[];
  const latest=accounts.length?await privacyReportingSnapshot(id):s;
  const current=privacyInventory(latest).map(item=>item.accountId);
  const attention=new Map((state?.attention??[]).map(item=>[item.accountId,item]));
  for(const item of updates)attention.set(item.accountId,item);
  // Profile data is fetched transiently. A closure can still require erasing authored content,
  // so preserve an explicit operator task rather than silently deleting other users' records.
  const root=await roots.get('workspace:'+id);
  if(!root||root.work==='erasing'||root.revision!==initialRoot.revision)
    throw new DomainError('Workspace changed during privacy reporting.');
  const reported=new Set([...(state?.accounts??[]),...accounts.map(item=>item.accountId)]);
  await kvs.transact().set('workspace:'+id,{...root,revision:root.revision+1},{entityName:'workspace',
    conditions:new Filter<{revision:number}>().and('revision',FilterConditions.equalTo(initialRoot.revision))})
    .set(key(id),{data:{reportedAt:due?new Date().toISOString():state?.reportedAt,
      inventoryRevision:root.revision+1,accounts:current.filter(account=>reported.has(account)),attention:[...attention.values()]}},{entityName:'workspace-data'}).execute();
  // A closed account's personal sample marker holds only its own sample's ID and no one else's data, so it is
  // deleted. The workspace itself stays in the operator attention list above, like any other closure.
  for(const item of updates)if(item.status==='closed')await store().delete(sampleOwnerKey(item.accountId));
  console.info('decifold privacy report accepted',accounts.length);
}
export async function reconcilePrivacyReports() {
  if(process.env.DECIFOLD_PRIVACY_REPORTING!=='enabled')return;
  const position=(await store().get('privacy:sweep'))?.data;
  const cursor=typeof position==='string'?position:
    position&&typeof position==='object'&&'cursor' in position&&typeof position.cursor==='string'?position.cursor:'';
  const query=kvs.entity<{work?:string}>('workspace').query().index('title').limit(1);
  const page=await (cursor?query.cursor(cursor):query).getMany();
  for(const row of page.results) {
    if(row.value.work==='erasing')continue;
    try {await reportWorkspacePrivacy(workspaceId(row.key.slice('workspace:'.length)));}
    catch {console.warn('decifold privacy report deferred');}
  }
  await store().set('privacy:sweep',{data:{cursor:page.nextCursor??''}});
  console.info('decifold privacy sweep completed',page.results.length);
}

/** Independent of workspace membership/erasure; only account-owned preferences are deleted. */
export async function reconcilePreferencePrivacy() {
  if(process.env.DECIFOLD_PRIVACY_REPORTING!=='enabled')return;
  await migratePreferenceLifecycle();
  const subjects=kvs.entity<PreferenceSubject>('workspace-data');
  const page=await subjects.query().index('preferenceReportedAt')
    .where(WhereConditions.lessThan(new Date(Date.now()-week).toISOString())).limit(20).getMany();
  const pending:typeof page.results=[];
  const guard=(row:typeof page.results[number])=>({entityName:'workspace-data',
    conditions:new Filter<PreferenceSubject>().and('preferenceVersion',FilterConditions.equalTo(row.value.preferenceVersion))});
  for(const row of page.results) {
    if(await store().get(`preferences:${row.value.preferenceActor}`))pending.push(row);
    else try {await kvs.transact().delete(row.key,guard(row)).execute();}catch{/* Concurrent save; retry next sweep. */}
  }
  if(!pending.length)return;
  const updates=await privacy.reportPersonalData(pending.map(({value})=>({accountId:value.preferenceActor,updatedAt:value.data.updatedAt})));
  const closed=new Set(updates.filter(item=>item.status==='closed').map(item=>item.accountId));
  const now=new Date().toISOString();
  for(const row of pending) {
    let tx=kvs.transact();
    if(closed.has(row.value.preferenceActor))tx=tx.delete(`preferences:${row.value.preferenceActor}`,{entityName:'workspace-data'})
      .delete(row.key,guard(row));
    else tx=tx.set(row.key,{...row.value,preferenceReportedAt:now},guard(row));
    try {await tx.execute();}catch {console.warn('decifold personal privacy update deferred');}
  }
  console.info('decifold personal privacy report accepted',pending.length);
}
