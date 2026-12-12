import {enqueueDecisionReviews} from './decision-review';
import { sampleOwnerKey } from './sample';
import { emptyCollaboration } from './collaboration';
import { Filter, FilterConditions, kvs, WhereConditions } from '@forge/kvs';
import { authorize, DomainError, drainReassessment, type Workspace } from './domain';

type Root = {revision:number; title:string; work?:string; directory?:'v2'};
const sections = ['members','initiatives','meetings','decisions','proposals','actions',
  'milestones','edges','constraints','obligations','reassessmentWork','collaboration','audit','versions'] as const;
type Section = typeof sections[number];
const root = (id: string) => `workspace:${id}`;
const memberKey=(id:string,actor:string)=>`member:${id}:${actor}`;
const part = (id: string, key: Section) => `${root(id)}:${key}`;
const historyKey=(id:string,section:'audit'|'versions',key:string)=>`${part(id,section)}:${key}`;

const evidenceKey=(id:string,version:string)=>`${historyKey(id,'versions',version)}:evidence`;
function versionRecord(value:unknown) {
  const {publication,...summary}=value as Workspace['versions'][string];
  return {publication,summary};
}
function historyEntries(s:Workspace,section:'audit'|'versions'): [string,unknown][] {
  return section==='audit'?s.audit.map(row=>[row.id,row]):Object.entries(s.versions);
}
type EdgeIndex={format:2;keys:string[];legacy:Workspace['edges']};
function edgeIndex(value:unknown):EdgeIndex {
  if(value && (value as EdgeIndex).format===2)return value as EdgeIndex;
  return {format:2,keys:[],legacy:(value??{}) as Workspace['edges']};
}
const edgeKey=(id:string,edge:string)=>`${part(id,'edges')}:${edge}`;
const dataStore=()=>kvs.entity<{data:unknown}>('workspace-data');
async function readRows(keys:string[],requireAll=true):Promise<Map<string,unknown>> {
  const found=new Map<string,unknown>();
  for(let start=0;start<keys.length;start+=25) {
    const batch=keys.slice(start,start+25);
    const result=await kvs.batchGet<{data:unknown}>(batch.map(key=>({key,entityName:'workspace-data'})));
    for(const row of result.successfulKeys) if(row.value)found.set(row.key,row.value.data);
    if(requireAll&&batch.some(key=>!found.has(key)))throw new DomainError('Workspace data unavailable.');
  }
  return found;
}
export function workspaceId(id: unknown): string {
  if (typeof id !== 'string'||!/^[a-f0-9-]{36}$/.test(id)) throw new DomainError('Workspace unavailable.');
  return id;
}
export async function create(s: Workspace) {
  const edgeIds=Object.keys(s.edges).sort();
  const evidenceCount=Object.values(s.versions).filter(version=>version.publication).length;
  const operations=1+sections.length+s.audit.length+Object.keys(s.versions).length+
    evidenceCount+edgeIds.length+Object.keys(s.members).length;
  if(operations>25)throw new DomainError('Initial workspace exceeds the transaction budget.');
  for(const section of sections) {
    if(Buffer.byteLength(JSON.stringify({data:s[section]}))>200*1024)
      throw new DomainError('Initial workspace exceeds the storage limit.');
  }
  let tx=kvs.transact().set(root(s.id),{revision:0,title:s.title,work:'idle',directory:'v2'},{entityName:'workspace'});
  for(const section of sections) {
    if(section==='audit'||section==='versions') {
      const entries=historyEntries(s,section);
      tx=tx.set(part(s.id,section),{data:entries.map(([id])=>id)},{entityName:'workspace-data'});
      for(const [id,data] of entries) {
        const version=section==='versions'?versionRecord(data):null;
        tx=tx.set(historyKey(s.id,section,id),{data:version?.summary??data},{entityName:'workspace-data'});
        if(version?.publication)tx=tx.set(evidenceKey(s.id,id),{data:version.publication},{entityName:'workspace-data'});
      }
    } else if(section==='edges') {
      tx=tx.set(part(s.id,section),{data:{format:2,keys:edgeIds,legacy:{}}},{entityName:'workspace-data'});
      for(const id of edgeIds)tx=tx.set(edgeKey(s.id,id),{data:s.edges[id]},{entityName:'workspace-data'});
    } else tx=tx.set(part(s.id,section),{data:s[section]},{entityName:'workspace-data'});
  }
  for(const actor of Object.keys(s.members))tx=tx.set(memberKey(s.id,actor),{actor,workspace:s.id},{entityName:'workspace-member'});
  try {
    await tx.execute();
  } catch (error) {
    const details=error as {responseDetails?:{status?:unknown}}|null;
    const status=details?.responseDetails?.status;
    console.warn('decifold workspace storage rejected',typeof status==='number'?status:0);
    throw error;
  }
}
/**
 * Writes a larger initial workspace (the fictional sample) in bounded chunks. Data rows are written first and the
 * root, membership and owner marker together, so a sample is visible only after all its rows exist.
 */
async function createLarge(s: Workspace, owner: string) {
  for(const section of sections)
    if(Buffer.byteLength(JSON.stringify({data:s[section]}))>200*1024)throw new DomainError('Initial workspace exceeds the storage limit.');
  const rows:{key:string;value:unknown}[]=[];
  const edgeIds=Object.keys(s.edges).sort();
  for(const section of sections) {
    if(section==='audit'||section==='versions') {
      const entries=historyEntries(s,section);
      rows.push({key:part(s.id,section),value:{data:entries.map(([id])=>id)}});
      for(const [id,data] of entries) {
        const version=section==='versions'?versionRecord(data):null;
        rows.push({key:historyKey(s.id,section,id),value:{data:version?.summary??data}});
        if(version?.publication)rows.push({key:evidenceKey(s.id,id),value:{data:version.publication}});
      }
    } else if(section==='edges') {
      rows.push({key:part(s.id,section),value:{data:{format:2,keys:edgeIds,legacy:{}}}});
      for(const id of edgeIds)rows.push({key:edgeKey(s.id,id),value:{data:s.edges[id]}});
    } else rows.push({key:part(s.id,section),value:{data:s[section]}});
  }
  if(rows.length>200)throw new DomainError('Initial workspace exceeds the transaction budget.');
  let phase='data';
  try {
    for(let offset=0;offset<rows.length;offset+=20) {
      let tx=kvs.transact();
      for(const row of rows.slice(offset,offset+20))tx=tx.set(row.key,row.value,{entityName:'workspace-data'});
      await tx.execute();
    }
    phase='publish';
    let tx=kvs.transact().set(root(s.id),{revision:0,title:s.title,work:'idle',directory:'v2'},{entityName:'workspace'});
    for(const actor of Object.keys(s.members))tx=tx.set(memberKey(s.id,actor),{actor,workspace:s.id},{entityName:'workspace-member'});
    if(Object.keys(s.members).length>20)throw new DomainError('Initial workspace exceeds the transaction budget.');
    tx=tx.set(sampleOwnerKey(owner),{data:{workspace:s.id},sampleWorkspace:s.id},{entityName:'workspace-data',
      conditions:new Filter<{sampleWorkspace:string}>().and('sampleWorkspace',FilterConditions.notExists())});
    await tx.execute();
  } catch(error) {
    // An acknowledged or ambiguously successful publish must never lose its rows.
    const detail=error as {code?:unknown;responseDetails?:{status?:unknown}};
    console.warn('decifold sample storage failed',phase,JSON.stringify({code:detail.code,status:detail.responseDetails?.status}));
    const published=await kvs.entity<Root>('workspace').get(root(s.id));
    if(published)return;
    for(let offset=0;offset<rows.length;offset+=20) {
      let cleanup=kvs.transact();
      for(const row of rows.slice(offset,offset+20))cleanup=cleanup.delete(row.key,{entityName:'workspace-data'});
      await cleanup.execute();
    }
    throw error;
  }
}
export async function load(id: string, actor: string): Promise<{s:Workspace;revision:number}> {
  for(let attempt=0;attempt<3;attempt++) {
    const before=await kvs.entity<Root>('workspace').get(root(id));
    if(!before||before.work==='erasing') throw new DomainError('Permission denied.');
    const member=await kvs.entity<{data:Workspace['members']}>('workspace-data').get(part(id,'members'));
    if (!member) throw new DomainError('Workspace unavailable.');
    authorize({members:member.data} as Workspace,actor);
    const data=await readRows(sections.filter(key=>key!=='members'&&key!=='audit').map(key=>part(id,key)),false);
    const buckets=sections.map(key=>[key,key==='members'?member.data:key==='audit'?[]:data.get(part(id,key))]);
    const values=Object.fromEntries(buckets);
    values.reassessmentWork??={};
    values.collaboration??=emptyCollaboration();
    values.audit=[];
    const versionIds=values.versions;
    if(!Array.isArray(versionIds))throw new DomainError('Workspace history unavailable.');
    const versions=await readRows(versionIds.map(key=>historyKey(id,'versions',key)));
    values.versions=Object.fromEntries(versionIds.map(key=>[key,versions.get(historyKey(id,'versions',key))]));
    const storedEdges=edgeIndex(values.edges);
    let edgeRows:Map<string,unknown>;
    try {
      edgeRows=await readRows(storedEdges.keys.map(key=>edgeKey(id,key)));
    } catch(error) {
      // A concurrent deletion may have invalidated the index read.
      const latest=await kvs.entity<Root>('workspace').get(root(id));
      if(latest?.revision!==before.revision)continue;
      throw error;
    }
    values.edges={...storedEdges.legacy,...Object.fromEntries(storedEdges.keys.map(key=>[key,edgeRows.get(edgeKey(id,key))]))};
    const after=await kvs.entity<Root>('workspace').get(root(id));
    if(after?.revision!==before.revision) continue;
    if(buckets.some(([key,data])=>key!=='reassessmentWork'&&key!=='collaboration'&&data===undefined)) throw new DomainError('Workspace data unavailable.');
    const s={id,title:before.title,...values} as Workspace;
    authorize(s,actor);
    return {s,revision:before.revision};
  }
  throw new DomainError('Workspace is busy. Try again.');
}
export async function save(id: string, revision: number, before: Workspace, s: Workspace) {
  const changes=sections.filter(key=>JSON.stringify(s[key])!==JSON.stringify(before[key]));
  if(!changes.length) return;
  const work=Object.values(s.reassessmentWork).some(job=>job.cursor<job.targets.length)?'pending':'idle';
  const previousRoot=await kvs.entity<Root>('workspace').get(root(id));
  if(previousRoot?.work==='erasing'||previousRoot?.revision!==revision)throw new DomainError('Workspace changed or the write completed. Refresh before retrying.');
  let tx=kvs.transact().set(root(id),{...previousRoot,revision:revision+1,title:s.title,work},{
    entityName:'workspace',conditions:new Filter<Root>().and('revision',FilterConditions.equalTo(revision)),
  });
  let operationCount=1;
  for(const key of changes) {
    let data:unknown=s[key];
    if(key==='audit'||key==='versions') {
      const entries=historyEntries(s,key);
      const previous=historyEntries(before,key);
      const existing=new Map(entries);
      if(previous.some(([row,value])=>JSON.stringify(existing.get(row))!==JSON.stringify(value)))
        throw new DomainError('Published history is immutable.');
      const added=entries.slice(previous.length);
      // Domain writes append one audit entry and at most one version per operation.
      if(added.length>1)throw new DomainError('Commit produced multiple records for one history stream.');
      for(const [row,item] of added) {
        if(Buffer.byteLength(JSON.stringify(item))>195*1024)throw new DomainError('Publication evidence exceeds the storage limit.');
        const version=key==='versions'?versionRecord(item):null;
        tx=tx.set(historyKey(id,key,row),{data:version?.summary??item},{entityName:'workspace-data'});
        operationCount++;
        if(version?.publication) {
          tx=tx.set(evidenceKey(id,row),{data:version.publication},{entityName:'workspace-data'});
          operationCount++;
        }
      }
      if(key==='audit') {
        const persisted=(await dataStore().get(part(id,key)))?.data;
        if(!Array.isArray(persisted)||added.some(([row])=>persisted.includes(row)))
          throw new DomainError('Audit history unavailable.');
        data=[...persisted,...added.map(([row])=>row)];
      } else data=entries.map(([row])=>row);
    }
    if(key==='edges') {
      const index=edgeIndex((await dataStore().get(part(id,key)))?.data);
      const keys=new Set(index.keys);
      const changed=new Set([...Object.keys(before.edges),...Object.keys(s.edges)].filter(
        id=>JSON.stringify(before.edges[id])!==JSON.stringify(s.edges[id])));
      // Migrate a few unchanged legacy records on each edge write.
      for(const oldKey of Object.keys(index.legacy).slice(0,5))changed.add(oldKey);
      for(const edge of changed) {
        delete index.legacy[edge];
        if(s.edges[edge]) {
          tx=tx.set(edgeKey(id,edge),{data:s.edges[edge]},{entityName:'workspace-data'});
          keys.add(edge);operationCount++;
        } else if(keys.delete(edge)) {
          tx=tx.delete(edgeKey(id,edge),{entityName:'workspace-data'});
          operationCount++;
        }
      }
      data={...index,keys:[...keys].sort()};
    }
    if(key==='members') {
      for(const actor of new Set([...Object.keys(before.members),...Object.keys(s.members)])) {
        if(Object.hasOwn(s.members,actor)===Object.hasOwn(before.members,actor))continue;
        if(Object.hasOwn(s.members,actor))tx=tx.set(memberKey(id,actor),{actor,workspace:id},{entityName:'workspace-member'});
        else tx=tx.delete(memberKey(id,actor),{entityName:'workspace-member'});
        operationCount++;
      }
    }
    const value={data};
    if(Buffer.byteLength(JSON.stringify(value))>200*1024) throw new DomainError('Workspace storage limit reached.');
    tx=tx.set(part(id,key),value,{entityName:'workspace-data'});
    operationCount++;
  }
  if(operationCount>25)throw new DomainError('Workspace mutation exceeds the transaction budget.');
  try { await tx.execute(); }
  catch (error) {
    const current=await kvs.entity<Root>('workspace').get(root(id));
    if (current?.revision!==revision) throw new DomainError('Workspace changed or the write completed. Refresh before retrying.');
    throw error;
  }
}
async function guardedRead<T>(workspace:string,actor:string,read:()=>Promise<T>):Promise<T> {
  for(let attempt=0;attempt<3;attempt++) {
    const prior=await kvs.entity<Root>('workspace').get(root(workspace));
    if(!prior||prior.work==='erasing')throw new DomainError('Permission denied.');
    const membership=await kvs.entity<{data:Workspace['members']}>('workspace-data').get(part(workspace,'members'));
    if(!membership)throw new DomainError('Permission denied.');
    authorize({members:membership.data} as Workspace,actor);
    const result=await read();
    const latest=await kvs.entity<Root>('workspace').get(root(workspace));
    if(latest?.revision===prior.revision)return result;
  }
  throw new DomainError('Workspace is busy. Try again.');
}
export async function publicationEvidence(workspace:string,actor:string,id:unknown) {
  if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw new DomainError('Version unavailable.');
  return guardedRead(workspace,actor,async()=>{
    const [record,evidence]=await Promise.all([
      dataStore().get(historyKey(workspace,'versions',id)),dataStore().get(evidenceKey(workspace,id)),
    ]);
    if(!record)throw new DomainError('Version unavailable.');
    return evidence?.data??versionRecord(record.data).publication??null;
  });
}
export async function auditPage(workspace:string,actor:string,before?:string,allowedTargets?:Set<string>) {
  return guardedRead(workspace,actor,async()=>{
    const index=(await dataStore().get(part(workspace,'audit')))?.data;
    if(!Array.isArray(index))throw new DomainError('Audit history unavailable.');
    let end=index.length;
    if(before) {
      end=index.indexOf(before);
      if(end<0)throw new DomainError('Audit history position is unavailable.');
      const anchor=await dataStore().get(historyKey(workspace,'audit',before));
      const entry=anchor?.data as Workspace['audit'][number]|undefined;
      if(!entry||entry.action==='Confluence source attached'||allowedTargets&&!allowedTargets.has(entry.target))
        throw new DomainError('Audit history position is unavailable.');
    }
    const rows:Workspace['audit']=[];
    while(end>0&&rows.length<26) {
      const start=Math.max(0,end-25);
      const chunk=index.slice(start,end).reverse().map(id=>historyKey(workspace,'audit',id));
      const entries=await readRows(chunk);
      for(const key of chunk) {
        const item=entries.get(key) as Workspace['audit'][number];
        if(item.action==='Confluence source attached'||allowedTargets&&!allowedTargets.has(item.target))continue;
        rows.push(item);
        if(rows.length===26)break;
      }
      end=start;
    }
    return {rows:rows.slice(0,25),nextCursor:rows.length===26?rows[24].id:null};
  });
}
export async function list(actor:string,cursorValue?:unknown) {
  const query=kvs.entity<{actor:string;workspace:string}>('workspace-member')
    .query().index('by-actor',{partition:[actor]}).limit(25);
  const cursorInput=typeof cursorValue==='string'&&cursorValue.length<=1500?cursorValue:undefined;
  const indexed=await (cursorInput?query.cursor(cursorInput):query).getMany();
  const items=await Promise.all(indexed.results.filter(row=>row.value.actor===actor).map(async ({value})=>{
    const id=workspaceId(value.workspace);
    const membership=await kvs.entity<{data:Workspace['members']}>('workspace-data').get(part(id,'members'));
    if(!membership||!Object.hasOwn(membership.data,actor))return null;
    const workspace=await kvs.entity<Root>('workspace').get(root(id));
    return workspace&&workspace.work!=='erasing'?{id,title:workspace.title}:null;
  }));
  const discovered=items.filter(item=>item!==null);
  if(cursorInput)
    return {rows:discovered,cursor:indexed.nextCursor};
  // Compatibility discovery for workspaces created before the membership index.

  const rows:{id:string;title:string}[]=[...discovered];
  const known=new Set(rows.map(row=>row.id));
  let cursor:string|undefined;
  // Keep installation-wide cursors server-side. They may encode unrelated workspace metadata.
  for(let pageIndex=0;pageIndex<8;pageIndex++) {
    const query=kvs.entity<Root>('workspace').query().index('title').limit(25);
    const page=await (cursor ? query.cursor(cursor) : query).getMany();
    const authorized=await Promise.all(page.results.map(async item=>{
      const id=item.key.slice('workspace:'.length);
      if(known.has(id)||item.value.directory==='v2'||item.value.work==='erasing')return null;
      const members=await kvs.entity<{data:Workspace['members']}>('workspace-data').get(part(id,'members'));
      return members && Object.hasOwn(members.data,actor) ? {id,title:item.value.title} : null;
    }));
    rows.push(...authorized.filter(item=>item!==null));
    cursor=page.nextCursor;
    if(!cursor)break;
  }
  return {rows,cursor:indexed.nextCursor};
}

export async function reconcileWorkspaceWork() {
  const {results}=await kvs.entity<Root>('workspace').query().index('work')
    .where(WhereConditions.equalTo('pending')).limit(5).getMany();
  for(const item of results) {
    const id=workspaceId(item.key.slice('workspace:'.length));
    try {
      const current=await kvs.entity<Root>('workspace').get(root(id));
      if(current?.work!=='pending')continue;
      const rows=await readRows([part(id,'reassessmentWork'),part(id,'obligations')]);
      const pending={
        reassessmentWork:rows.get(part(id,'reassessmentWork')) as Workspace['reassessmentWork'],
        obligations:rows.get(part(id,'obligations')) as Workspace['obligations'],
      };
      let remaining=20;
      for(const version of Object.keys(pending.reassessmentWork)) {
        remaining-=drainReassessment(pending,version,remaining);
        if(remaining===0)break;
      }
      const work=Object.values(pending.reassessmentWork).some(job=>job.cursor<job.targets.length)?'pending':'idle';
      const transaction=kvs.transact().set(root(id),{...current,work,revision:current.revision+1},
        {entityName:'workspace',conditions:new Filter<Root>().and('revision',FilterConditions.equalTo(current.revision))});
      for(const [section,data] of Object.entries(pending)) {
        if(Buffer.byteLength(JSON.stringify(data))>195*1024)throw new DomainError('Reassessment storage limit reached.');
        transaction.set(part(id,section as Section),{data},{entityName:'workspace-data'});
      }
      await transaction.execute();
      const processed=20-remaining;
      if(processed>0)console.info('decifold reassessment targets processed',processed);
    } catch (error) {
      // A later scheduled invocation rediscovers unfinished jobs after a failed or lost commit.
      console.warn('decifold reassessment chunk deferred',error instanceof DomainError?'guard-or-data':'storage');
    }
  }
}

const erasureKey=(id:string)=>`${root(id)}:erasure`;
type Erasure={actor:string;phase:'audit'|'versions'|'edges'|'members'|'finish'};
export const exportSections=[...sections,'publication','privacy'] as const;

export async function exportWorkspacePage(id:string,actor:string,section:string,offset=0,expectedRevision?:number) {
  if(!exportSections.includes(section as typeof exportSections[number])||!Number.isSafeInteger(offset)||offset<0)
    throw new DomainError('Invalid export page.');
  const loaded=await load(id,actor);
  authorize(loaded.s,actor,'admin');
  if(expectedRevision!==undefined&&loaded.revision!==expectedRevision)
    throw new DomainError('Workspace changed. Start a new export.');
  let value:unknown;
  let next:number|null=null;
  if(section==='privacy') {
    value=(await dataStore().get(`${root(id)}:privacy`))?.data??null;
  } else if(section==='audit'||section==='versions'||section==='publication') {
    const stream=section==='publication'?'versions':section;
    const index=(await dataStore().get(part(id,stream)))?.data;
    if(!Array.isArray(index))throw new DomainError('Export history unavailable.');
    if(offset<index.length) {
      const key=section==='publication'?evidenceKey(id,index[offset]):historyKey(id,stream,index[offset]);
      value={id:index[offset],value:(await dataStore().get(key))?.data??null};
      if(offset+1<index.length)next=offset+1;
    } else value=null;
  } else value=loaded.s[section as Section];
  if((await kvs.entity<Root>('workspace').get(root(id)))?.revision!==loaded.revision)
    throw new DomainError('Workspace changed. Start a new export.');
  return {workspace:id,title:loaded.s.title,revision:loaded.revision,section,value,next};
}

export async function beginWorkspaceErasure(id:string,actor:string,confirmation:unknown,revision:unknown) {
  const loaded=await load(id,actor);
  authorize(loaded.s,actor,'admin');
  if(confirmation!==`ERASE ${loaded.s.title}`||revision!==loaded.revision)
    throw new DomainError('Confirm the current workspace name and revision before erasure.');
  if(Object.values(loaded.s.actions).some(action=>action.operation?.state==='SENDING'))
    throw new DomainError('Resolve pending Jira creation before erasing this workspace.');
  const current=await kvs.entity<Root>('workspace').get(root(id));
  if(!current||current.revision!==loaded.revision)throw new DomainError('Workspace changed. Refresh before erasure.');
  // A sample's account-scoped marker is personal data that only points at this workspace; it goes with it.
  const owner=loaded.s.collaboration.sample?.createdBy;
  const marker=owner?(await dataStore().get(sampleKey(owner)))?.data as {workspace?:unknown}|undefined:undefined;
  let tx=kvs.transact()
    .set(root(id),{...current,revision:current.revision+1,work:'erasing'},
      {entityName:'workspace',conditions:new Filter<Root>().and('revision',FilterConditions.equalTo(current.revision))})
    .set(erasureKey(id),{data:{actor,phase:'audit'} satisfies Erasure},{entityName:'workspace-data'});
  if(owner&&marker?.workspace===id)tx=tx.delete(sampleKey(owner),{entityName:'workspace-data'});
  await tx.execute();
  return {state:'ERASING'};
}

export async function workspaceErasureStatus(id:string,actor:string) {
  const current=await kvs.entity<Root>('workspace').get(root(id));
  if(!current)return {state:'ABSENT'};
  const job=(await dataStore().get(erasureKey(id)))?.data as Erasure|undefined;
  if(current.work!=='erasing'||job?.actor!==actor)throw new DomainError('Erasure unavailable.');
  return {state:'ERASING',phase:job.phase};
}

export async function resumeWorkspaceErasure(id:string,actor?:string) {
  const current=await kvs.entity<Root>('workspace').get(root(id));
  if(!current)return;
  const job=(await dataStore().get(erasureKey(id)))?.data as Erasure|undefined;
  if(current.work!=='erasing'||!job||actor&&job.actor!==actor)throw new DomainError('Erasure unavailable.');
  const conditions=new Filter<Root>().and('revision',FilterConditions.equalTo(current.revision));
  let tx=kvs.transact();
  if(job.phase==='finish') {
    for(const section of sections)tx=tx.delete(part(id,section),{entityName:'workspace-data'});
    tx=tx.delete(`${root(id)}:privacy`,{entityName:'workspace-data'})
      .delete(erasureKey(id),{entityName:'workspace-data'})
      .delete(root(id),{entityName:'workspace',conditions});
  } else {
    const phase=job.phase;
    const stored=(await dataStore().get(part(id,phase)))?.data;
    let remaining:unknown;
    let next:Erasure['phase']=phase;
    if(phase==='members') {
      if(!stored||typeof stored!=='object'||Array.isArray(stored))throw new DomainError('Membership data unavailable.');
      const members={...stored as Workspace['members']};
      for(const member of Object.keys(members).slice(0,10)) {
        tx=tx.delete(memberKey(id,member),{entityName:'workspace-member'});
        delete members[member];
      }
      remaining=members;
      if(!Object.keys(members).length)next='finish';
    } else {
      const keys=phase==='edges'?edgeIndex(stored).keys:stored;
      if(!Array.isArray(keys))throw new DomainError('History index unavailable.');
      for(const key of keys.slice(0,7)) {
        tx=tx.delete(phase==='edges'?edgeKey(id,key):historyKey(id,phase,key),{entityName:'workspace-data'});
        if(phase==='versions')tx=tx.delete(evidenceKey(id,key),{entityName:'workspace-data'});
      }
      remaining=phase==='edges'?{format:2,keys:keys.slice(7),legacy:{}}:keys.slice(7);
      if(keys.length<=7)next=phase==='audit'?'versions':phase==='versions'?'edges':'members';
    }
    tx=tx.set(part(id,phase),{data:remaining},{entityName:'workspace-data'})
      .set(erasureKey(id),{data:{...job,phase:next}},{entityName:'workspace-data'})
      .set(root(id),{...current,revision:current.revision+1},{entityName:'workspace',conditions});
  }
  await tx.execute();
  console.info(job.phase==='finish'?'decifold workspace erasure completed':'decifold workspace erasure chunk completed',job.phase);
}

export async function reconcileWorkspaceErasures() {
  const page=await kvs.entity<Root>('workspace').query().index('work')
    .where(WhereConditions.equalTo('erasing')).limit(5).getMany();
  for(const item of page.results) {
    try {await resumeWorkspaceErasure(workspaceId(item.key.slice('workspace:'.length)));}
    catch {console.warn('decifold erasure chunk deferred');}
  }
}

export async function privacyReportingSnapshot(id:string) {
  const members=(await dataStore().get(part(id,'members')))?.data as Workspace['members']|undefined;
  const administrator=Object.keys(members??{}).find(actor=>members?.[actor]==='admin');
  if(!administrator)throw new DomainError('Privacy reporting requires workspace administration.');
  const loaded=await load(id,administrator);
  const index=(await dataStore().get(part(id,'audit')))?.data;
  if(!Array.isArray(index))throw new DomainError('Privacy history unavailable.');
  const rows=await readRows(index.map(key=>historyKey(id,'audit',key)));
  loaded.s.audit=index.map(key=>rows.get(historyKey(id,'audit',key)) as Workspace['audit'][number]);
  if((await kvs.entity<Root>('workspace').get(root(id)))?.revision!==loaded.revision)
    throw new DomainError('Workspace changed during privacy inventory.');
  return loaded.s;
}

/** One workspace per scheduled pass; no synthetic end-user command or identity is invoked. */
export async function reconcileDecisionReviews() {
  const key='review:sweep';
  const position=(await dataStore().get(key))?.data;
  const query=kvs.entity<Root>('workspace').query().index('title').limit(1);
  const page=await (typeof position==='string'&&position?query.cursor(position):query).getMany();
  for(const row of page.results) {
    if(row.value.work==='erasing')continue;
    try {
      const id=workspaceId(row.key.slice('workspace:'.length));
      const decisions=(await dataStore().get(part(id,'decisions')))?.data as Workspace['decisions']|undefined;
      const today=new Date().toISOString().slice(0,10);
      const due=Object.values(decisions??{}).some(decision=>{
        const review=decision.review;
        return review?.due&&review.due<=today&&!decision.archived&&!decision.supersededBy&&
          review.notifiedFor!==review.schedule;
      });
      if(!due)continue;
      const members=(await dataStore().get(part(id,'members')))?.data as Workspace['members']|undefined;
      const admin=Object.keys(members??{}).find(actor=>members?.[actor]==='admin');
      if(!admin)continue;
      const {s,revision}=await load(id,admin);const before=structuredClone(s);
      if(enqueueDecisionReviews(s,new Date().toISOString())){
        await save(id,revision,before,s);console.info('decifold decision review reminders committed');
      }
    }catch{console.warn('decifold decision review sweep deferred');}
  }
  await dataStore().set(key,{data:page.nextCursor??''});
}

// Personal preferences are one small record per account, outside every workspace document and lock.
const preferenceKey=(actor:string)=>`preferences:${actor}`;
export const preferenceSubjectKey=(actor:string)=>`personal-subject:${actor}`;
export type PreferenceSubject={data:{updatedAt:string};preferenceActor:string;preferenceReportedAt:string;preferenceVersion:string};
const personalStore=()=>kvs.entity<PreferenceSubject>('workspace-data');
const unreported='1970-01-01T00:00:00.000Z';
/** Enroll legacy rows without copying their preferences into a second data model. */
export async function trackPreferenceLifecycle(actor:string) {
  if(await personalStore().get(preferenceSubjectKey(actor)))return;
  if(!(await dataStore().get(preferenceKey(actor))))return;
  try {await kvs.transact().set(preferenceSubjectKey(actor),{data:{updatedAt:unreported},preferenceActor:actor,
    preferenceReportedAt:unreported,preferenceVersion:crypto.randomUUID()},{entityName:'workspace-data',
    conditions:new Filter<PreferenceSubject>().and('preferenceActor',FilterConditions.notExists())}).execute();}
  catch(error){if(!(await personalStore().get(preferenceSubjectKey(actor))))throw error;}
}
/** One bounded migration page per sweep includes accounts whose last workspace was erased. */
export async function migratePreferenceLifecycle() {
  const key='personal-privacy:migration';
  const state=(await dataStore().get(key))?.data as {cursor?:string;complete?:boolean}|undefined;
  if(state?.complete)return;
  const query=dataStore().query().index('by-key').where(WhereConditions.beginsWith('preferences:')).limit(20);
  const page=await (state?.cursor?query.cursor(state.cursor):query).getMany();
  for(const row of page.results)await trackPreferenceLifecycle(row.key.slice('preferences:'.length));
  await dataStore().set(key,{data:page.nextCursor?{cursor:page.nextCursor}:{complete:true}});
}
export async function loadPreferences(actor:string):Promise<unknown> {
  const row=await dataStore().get(preferenceKey(actor));
  if(row)await trackPreferenceLifecycle(actor);
  return row?.data;
}
export async function savePreferences(actor:string,value:unknown) {
  const subject=await personalStore().get(preferenceSubjectKey(actor));
  const updatedAt=subject?.data.updatedAt??((await dataStore().get(preferenceKey(actor)))?unreported:new Date().toISOString());
  await kvs.transact().set(preferenceKey(actor),{data:value},{entityName:'workspace-data'})
    .set(preferenceSubjectKey(actor),{data:{updatedAt},preferenceActor:actor,
      preferenceReportedAt:subject?.preferenceReportedAt??unreported,preferenceVersion:crypto.randomUUID()},{entityName:'workspace-data'}).execute();
}
export async function clearPreferences(actor:string) {
  await kvs.transact().delete(preferenceKey(actor),{entityName:'workspace-data'})
    .delete(preferenceSubjectKey(actor),{entityName:'workspace-data'}).execute();
}

// One personal sample workspace per account; the marker makes "Explore a sample" reopen it instead of duplicating.
const sampleKey=sampleOwnerKey;
export async function createSample(actor:string,build:()=>Workspace):Promise<{id:string;created:boolean}> {
  const marker=(await dataStore().get(sampleKey(actor)))?.data as {workspace?:unknown}|undefined;
  if(typeof marker?.workspace==='string'&&/^[a-f0-9-]{36}$/.test(marker.workspace)) {
    const existing=await kvs.entity<Root>('workspace').get(root(marker.workspace));
    const members=existing&&existing.work!=='erasing'?await dataStore().get(part(marker.workspace,'members')):undefined;
    if(members&&Object.hasOwn(members.data as Record<string,unknown>,actor))return {id:marker.workspace,created:false};
  }
  const s=build();
  try {
    await createLarge(s,actor);
  } catch(error) {
    const winner=(await dataStore().get(sampleKey(actor)))?.data as {workspace?:unknown}|undefined;
    if(typeof winner?.workspace!=='string')throw error;
    const id=workspaceId(winner.workspace);
    await load(id,actor);
    return {id,created:false};
  }
  return {id:s.id,created:true};
}
