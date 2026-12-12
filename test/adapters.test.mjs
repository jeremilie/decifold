import {portalCommand} from '../src/portals.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { createWorkspace, graph, mutate } from '../src/domain.ts';
import { createRetentionFixture } from './fixtures/retention-workspace.ts';

async function storageModule() {
  const manifest = await readFile(new URL('../manifest.yml', import.meta.url), 'utf8');
  const workspaceSchema = manifest.split('      - name: workspace\n')[1].split('        indexes:')[0];
  return compile('src/store.ts','@forge/kvs',`
    const rows=new Map();
    let fail=false;
    globalThis.storageFixture={seed:(key,value)=>rows.set(key,value),snapshot:()=>new Map(rows),failNextCommit:()=>{fail=true;}};
    const workspaceAttributes=new Set(${JSON.stringify([...workspaceSchema.matchAll(/^          ([a-z]+):$/gm)].map(match=>match[1]))});
    export class Filter {and(key,value){this.key=key;this.value=value;return this;}}
    export const FilterConditions={equalTo:value=>value,notExists:()=>undefined};
    export const WhereConditions=FilterConditions;
    export const kvs={
      async batchGet(items){return {failedKeys:[],successfulKeys:items.map(({key,entityName})=>({key,value:structuredClone(rows.get(entityName+key))}))};},
      entity(entity){return {
        async get(key){return structuredClone(rows.get(entity+key));},
        async set(key,value){rows.set(entity+key,structuredClone(value));},
        query(){return {index(field,options){this.field=field;this.partition=options?.partition;return this;},where(value){this.expected=value;return this;},limit(value){this.max=value;return this;},
          async getMany(){return {results:[...rows].filter(([key,value])=>entity==='workspace-member'
            ? key.startsWith(entity+'member:')&&value.actor===this.partition?.[0]
            : key.startsWith(entity+'workspace:')&&(this.expected===undefined||value[this.field]===this.expected))
            .slice(0,this.max).map(([key,value])=>({key:key.slice(entity.length),value}))};}};}
      };},
      transact(){
        const writes=[];
        return {set(key,value,options){writes.push([key,value,options]);return this;},delete(key,options){writes.push([key,null,options]);return this;},async execute(){
          if(fail){fail=false;throw new Error('Injected storage outage');}
          if(writes.length>25)throw new Error('Forge transaction limit exceeded');
          for (const [key,value,{entityName,conditions}] of writes) {
            if (value && entityName==='workspace' && Object.keys(value).some(attribute=>!workspaceAttributes.has(attribute)))
              throw new Error('Undeclared workspace attribute');
            if (conditions && rows.get(entityName+key)?.[conditions.key]!==conditions.value)
              throw new Error('Conditional write failed');
          }
          for (const [key,value,{entityName}] of writes) {if(value===null)rows.delete(entityName+key);else rows.set(entityName+key,structuredClone(value));}
        }};
      },
    };`);
}
async function compile(entry, packageName, implementation) {
  const output=await build({entryPoints:[entry],bundle:true,format:'esm',platform:'node',write:false,
    plugins:[{name:'synthetic-sdk',setup(builder){
      builder.onResolve({filter:/^@forge\//},args=>args.path===packageName?{path:args.path,namespace:'fixture'}:null);
      builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:implementation}));
    }}]});
  return import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].text).toString('base64'));
}

test('Forge storage adapter uses one guarded publication commit and reloads history', async () => {
  const manifest = await readFile(new URL('../manifest.yml', import.meta.url), 'utf8');
  const workspaceSchema = manifest.split('      - name: workspace\n')[1].split('        indexes:')[0];
  const store=await storageModule();
  const context=actor=>({actor,id:crypto.randomUUID(),now:'2027-01-01T00:00:00Z'});
  const s=createWorkspace('Private workspace',context('owner'));
  const command=(op,data,actor='owner')=>mutate(s,op,data,context(actor));
  command('member',{account:'peer',role:'editor'});
  const initiative=command('initiative',{title:'A good initiative'});
  const decision=command('decision',{initiative,title:'A decision'});
  const action=command('action',{initiative,title:'An action'});
  const proposal=command('proposal',{decision,title:'A decision',rationale:'Agreed',owner:'owner',reviewers:['peer']});
  command('submit',{proposal});command('review',{proposal,outcome:'APPROVE'},'peer');
  await store.create(s);
  assert.deepEqual((await store.list('peer')).rows,[{id:s.id,title:s.title}]);
  assert.deepEqual((await store.list('outside')).rows,[]);
  await assert.rejects(store.load(s.id,'outside'),/Permission denied/);
  const link=await store.load(s.id,'owner');
  const initial=structuredClone(link.s);
  mutate(link.s,'edge',{kind:'IMPLEMENTS',from:action,to:decision},context('owner'));
  await store.save(s.id,link.revision,initial,link.s);
  const edges=await store.load(s.id,'owner');
  assert.equal(Object.values(edges.s.edges)[0].to,decision);
  const linked=structuredClone(edges.s);
  mutate(edges.s,'edge',{kind:'IMPLEMENTS',from:action,to:decision,remove:true},context('owner'));
  await store.save(s.id,edges.revision,linked,edges.s);
  assert.deepEqual((await store.load(s.id,'owner')).s.edges,{});
  // The added and removed edge changed the report and invalidated earlier approval.
  const unlinked=await store.load(s.id,'owner');
  const unlinkSnapshot=structuredClone(unlinked.s);
  mutate(unlinked.s,'edge',{kind:'IMPLEMENTS',from:action,to:decision},context('owner'));
  await store.save(s.id,unlinked.revision,unlinkSnapshot,unlinked.s);
  const changed=await store.load(s.id,'owner');
  const removed=structuredClone(changed.s);
  mutate(changed.s,'submit',{proposal},context('owner'));
  await store.save(s.id,changed.revision,removed,changed.s);
  const submitted=await store.load(s.id,'peer');
  const waiting=structuredClone(submitted.s);
  mutate(submitted.s,'review',{proposal,outcome:'APPROVE'},context('peer'));
  await store.save(s.id,submitted.revision,waiting,submitted.s);
  const left=await store.load(s.id,'owner'),right=await store.load(s.id,'owner');
  const before=structuredClone(left.s);
  const otherBefore=structuredClone(right.s);
  const winner=mutate(left.s,'apply',{proposal},context('owner'));
  mutate(right.s,'apply',{proposal},context('owner'));
  await store.save(s.id,left.revision,before,left.s);
  await assert.rejects(store.save(s.id,right.revision,otherBefore,right.s),/Workspace changed/);
  const after=await store.load(s.id,'owner');
  assert.deepEqual(Object.keys(after.s.versions),[winner]);
  assert.equal(mutate(after.s,'apply',{proposal},context('owner')),winner);
  assert.equal(after.s.reassessmentWork[winner].cursor,0);
  assert.equal(after.s.versions[winner].publication,undefined);
  assert.equal(after.s.audit.length,0);
  const auditPage=await store.auditPage(s.id,'owner');
  assert.equal(auditPage.rows[0].action,'apply');
  assert.ok(auditPage.rows.some(item=>item.action==='create workspace'));
  await assert.rejects(store.auditPage(s.id,'outside'),/Permission denied/);
  assert.equal((await store.publicationEvidence(s.id,'owner',winner)).report.proposalRevision,after.s.proposals[proposal].revision);
  await assert.rejects(store.publicationEvidence(s.id,'outside',winner),/Permission denied/);
  await store.reconcileWorkspaceWork();
  await store.reconcileWorkspaceWork();
  const reconciled=await store.load(s.id,'owner');
  assert.equal(reconciled.s.reassessmentWork[winner].cursor,1);
  assert.deepEqual(Object.keys(reconciled.s.obligations),[`${winner}:${action}`]);
  const beforeDocument=structuredClone(reconciled.s);
  const document=mutate(reconciled.s,'document',{title:'Delivery notes',initiative},context('owner'));
  await store.save(s.id,reconciled.revision,beforeDocument,reconciled.s);
  const documentRevision=await store.load(s.id,'owner');
  const beforeRelationship=structuredClone(documentRevision.s);
  const relationship=mutate(documentRevision.s,'edge',{kind:'RELATED_TO',from:decision,to:document,label:'Reference'},context('owner'));
  await store.save(s.id,documentRevision.revision,beforeRelationship,documentRevision.s);
  const graphRevision=await store.load(s.id,'owner');
  assert.equal(graph(graphRevision.s).find(edge=>edge.id===relationship).label,'Reference');
  assert.ok(graph(graphRevision.s).some(edge=>edge.kind==='IMPLEMENTS'&&edge.from===action&&edge.to===decision));
  assert.deepEqual((await store.publicationEvidence(s.id,'owner',winner)).report.impact.map(hit=>hit.id),[action]);
  const activeMembership=structuredClone(graphRevision.s);
  mutate(graphRevision.s,'member',{account:'peer',role:'remove'},context('owner'));
  await store.save(s.id,graphRevision.revision,activeMembership,graphRevision.s);
  assert.deepEqual((await store.list('peer')).rows,[]);
  for(let n=0;n<25;n++) {
    const loaded=await store.load(s.id,'owner');
    const unchanged=structuredClone(loaded.s);
    mutate(loaded.s,'initiative',{title:'Paging fixture '+n},context('owner'));
    await store.save(s.id,loaded.revision,unchanged,loaded.s);
  }
  const firstPage=await store.auditPage(s.id,'owner');
  assert.equal(firstPage.rows.length,25);
  assert.ok(firstPage.nextCursor);
  const loaded=await store.load(s.id,'owner');
  const beforeAppend=structuredClone(loaded.s);
  mutate(loaded.s,'initiative',{title:'Newer activity'},context('owner'));
  await store.save(s.id,loaded.revision,beforeAppend,loaded.s);
  const second=await store.auditPage(s.id,'owner',firstPage.nextCursor);
  assert.ok(second.rows.length>0);
  const priorKeys=new Set(firstPage.rows.map(row=>row.id));
  assert.ok(second.rows.every(row=>!priorKeys.has(row.id)));
  const oversized=createWorkspace('Oversized',context('owner'));
  oversized.collaboration.documents={};
  for(let n=0;n<500;n++)oversized.collaboration.documents['doc-'+n]={
    id:'doc-'+n,title:'x'.repeat(450)};
  await assert.rejects(store.create(oversized),/storage limit/);
  assert.deepEqual((await store.list('owner')).rows.some(row=>row.id===oversized.id),false);
  const legacy=createRetentionFixture(context('owner'));
  const legacyEdges=structuredClone(legacy.edges);legacy.edges={};
  await store.create(legacy);
  globalThis.storageFixture.seed('workspace-dataworkspace:'+legacy.id+':edges',
    {data:{format:2,keys:[],legacy:legacyEdges}});
  const legacyLoaded=await store.load(legacy.id,'owner');
  assert.deepEqual(legacyLoaded.s.edges,legacyEdges);
  const legacyBefore=structuredClone(legacyLoaded.s);
  mutate(legacyLoaded.s,'edge',{kind:'RELATED_TO',from:Object.keys(legacyLoaded.s.decisions)[0],
    to:Object.keys(legacyLoaded.s.actions)[0],label:'Cross-canvas context'},context('owner'));
  await store.save(legacy.id,legacyLoaded.revision,legacyBefore,legacyLoaded.s);
  assert.deepEqual((await store.load(legacy.id,'owner')).s.edges,legacyLoaded.s.edges);
  const demo=createRetentionFixture(context('owner'));
  await store.create(demo);
  const restoredDemo=(await store.load(demo.id,'owner')).s;
  assert.deepEqual(restoredDemo.edges,demo.edges);
  assert.equal(Object.keys(restoredDemo.edges).length,1);
  assert.deepEqual(restoredDemo.collaboration.portals,demo.collaboration.portals);
  assert.deepEqual((await store.auditPage(demo.id,'owner')).rows.map(row=>row.action),['create retention fixture']);
  globalThis.storageFixture.seed('workspace-dataworkspace:'+demo.id+':privacy',
    {data:{reportedAt:'2026-12-04T00:00:00Z',accounts:['owner'],attention:[]}});
  assert.deepEqual((await store.exportWorkspacePage(demo.id,'owner','privacy')).value.accounts,['owner']);
  const exported=await store.exportWorkspacePage(demo.id,'owner','collaboration');
  assert.deepEqual(exported.value.portals,demo.collaboration.portals);
  await assert.rejects(store.exportWorkspacePage(demo.id,'outside','members'),/Permission/);
  await assert.rejects(store.beginWorkspaceErasure(demo.id,'outside','ERASE '+demo.title,0),/Permission/);
  await assert.rejects(store.beginWorkspaceErasure(demo.id,'owner',demo.title,0),/Confirm/);
  await assert.rejects(store.beginWorkspaceErasure(demo.id,'owner','ERASE '+demo.title,1),/Confirm/);
  for(let n=0;n<18;n++) {
    const loaded=await store.load(demo.id,'owner');
    const before=structuredClone(loaded.s);
    mutate(loaded.s,'action',{initiative:Object.keys(demo.initiatives)[0],title:'Retention check '+n},context('owner'));
    await store.save(demo.id,loaded.revision,before,loaded.s);
  }
  await assert.rejects(store.exportWorkspacePage(demo.id,'owner','members',0,exported.revision),/changed/);
  const persist=async(op,input,actor='owner')=>{
    const loaded=await store.load(demo.id,actor),before=structuredClone(loaded.s);
    const result=mutate(loaded.s,op,input,context(actor));
    await store.save(demo.id,loaded.revision,before,loaded.s);
    return result;
  };
  await persist('member',{account:'retention-reviewer',role:'editor'});
  const demoDecision=Object.keys(demo.decisions)[0];
  for(let n=0;n<2;n++) {
    const proposal=await persist('proposal',{decision:demoDecision,title:'Published retention '+n,
      rationale:'Retained rationale '+n,owner:'owner',reviewers:['retention-reviewer']});
    await persist('submit',{proposal});
    await persist('review',{proposal,outcome:'APPROVE'},'retention-reviewer');
    await persist('apply',{proposal});
  }
  const versionPage=await store.exportWorkspacePage(demo.id,'owner','versions');
  assert.equal(versionPage.next,1);
  assert.equal(versionPage.value.value.number,1);
  const publicationPage=await store.exportWorkspacePage(demo.id,'owner','publication');
  assert.ok(publicationPage.value.value.report);
  await assert.rejects(store.exportWorkspacePage(demo.id,'retention-reviewer','members'),/Permission/);
  const ready=await store.load(demo.id,'owner');
  await store.beginWorkspaceErasure(demo.id,'owner','ERASE '+demo.title,ready.revision);
  await assert.rejects(store.load(demo.id,'owner'),/Permission/);
  const racing=structuredClone(ready.s);
  Object.values(racing.actions)[0].title='Race';
  await assert.rejects(store.save(demo.id,ready.revision,ready.s,racing),/changed/);
  await assert.rejects(store.resumeWorkspaceErasure(demo.id,'outside'),/unavailable/);
  globalThis.storageFixture.failNextCommit();
  await assert.rejects(store.resumeWorkspaceErasure(demo.id,'owner'),/outage/);
  assert.equal((await store.workspaceErasureStatus(demo.id,'owner')).phase,'audit');
  await store.reconcileWorkspaceErasures();
  for(let n=0;n<20&&(await store.workspaceErasureStatus(demo.id,'owner')).state!=='ABSENT';n++)
    await store.resumeWorkspaceErasure(demo.id,'owner');
  assert.deepEqual(await store.workspaceErasureStatus(demo.id,'owner'),{state:'ABSENT'});
  assert.equal([...globalThis.storageFixture.snapshot()].some(([key,value])=>key.includes(demo.id)||JSON.stringify(value).includes(demo.id)),false);
  assert.ok((await store.load(s.id,'owner')).s.decisions[decision]);
  const scoped=await store.auditPage(s.id,'owner',undefined,new Set([decision]));
  assert.ok(scoped.rows.every(row=>row.target===decision));
  if(scoped.nextCursor)assert.ok(scoped.rows.some(row=>row.id===scoped.nextCursor));
  const scheduled=await store.load(s.id,'owner');const previous=structuredClone(scheduled.s);
  portalCommand(scheduled.s,'decisionReview',{record:decision,due:'2020-01-01',owner:'owner'},context('owner'));
  await store.save(s.id,scheduled.revision,previous,scheduled.s);
  globalThis.storageFixture.failNextCommit();
  await store.reconcileDecisionReviews();
  assert.equal((await store.load(s.id,'owner')).s.decisions[decision].review.notifiedFor,undefined,'Failed guarded commit must not mark a reminder delivered');
  await store.reconcileDecisionReviews();
  const reminded=await store.load(s.id,'owner');
  assert.equal(reminded.s.collaboration.inbox.owner.filter(item=>item.type==='decision review due').length,1);
  assert.equal(reminded.s.decisions[decision].review.notifiedFor,reminded.s.decisions[decision].review.schedule);
  await store.reconcileDecisionReviews();
  assert.equal((await store.load(s.id,'owner')).s.collaboration.inbox.owner.filter(item=>item.type==='decision review due').length,1);


});

test('Jira adapter maps status, sends one request, and treats a timeout as uncertain', async () => {
  const jira=await compile('src/jira.ts','@forge/api',`
    export class NeedsAuthenticationError extends Error {}
    export function route(parts,...values) {return parts.reduce((sum,value,index)=>sum+value+(values[index]??''),'');}
    export default {asUser:()=>({requestJira:(url,options)=>globalThis.syntheticJira(url,options)})};`);
  let attempts=0;
  let reads=0;
  globalThis.syntheticJira=async (url,options)=>{
    if(options.method==='POST') {
      attempts++;
      assert.equal(JSON.parse(options.body).properties[0].value.id,'operation-1');
      assert.equal(JSON.parse(options.body).properties[0].key,'decifold.operation');
      throw new Error('Synthetic transport timeout');
    }
    if(url==='/rest/api/3/user?accountId=member-1')return {ok:true,json:async()=>({
      accountId:'member-1',active:true,accountType:'atlassian',displayName:'  Workspace Member  ',
      emailAddress:'private@example.invalid',avatarUrls:{},
    })};
    assert.equal(url,'/rest/api/3/issue/PROJ-123?fields=status,updated');
    if(++reads===1)return {ok:false,status:503,headers:new Headers({'retry-after':'0'})};
    return {ok:true,json:async()=>({id:'123',key:'PROJ-123',fields:{status:{statusCategory:{key:'done'}}}})};
  };
  try {
    assert.equal((await jira.issue('PROJ-123')).state,'COMPLETED');
    assert.equal(reads,2);
    assert.equal(await jira.memberDisplayName('member-1'),'Workspace Member');
    assert.deepEqual(await jira.send({summary:'Example'},'operation-1'),{state:'UNCERTAIN'});
    assert.equal(attempts,1);
  } finally { delete globalThis.syntheticJira; }
});


test('Jira correlation survives the product rename without bypassing access failures', async()=>{
  const jira=await compile('src/jira.ts','@forge/api',`
    export class NeedsAuthenticationError extends Error {}
    export function route(parts,...values){return parts.reduce((sum,value,index)=>sum+value+(values[index]??''),'');}
    export default {asUser:()=>({requestJira:(url,options)=>globalThis.renameJira(url,options)})};`);
  let calls=[];let status=404;
  globalThis.renameJira=async url=>{
    calls.push(url);
    if(url.endsWith('/decifold.operation'))return {ok:status===200,status,json:async()=>({value:{id:'new'}})};
    assert.ok(url.endsWith('/commitflow.operation'));
    return {ok:true,status:200,json:async()=>({value:{id:'legacy'}})};
  };
  try {
    assert.equal(await jira.matchesOperation('123','legacy'),true);
    assert.equal(calls.length,2);
    status=403;calls=[];
    assert.equal(await jira.matchesOperation('123','legacy'),false);
    assert.equal(calls.length,1);
    status=200;calls=[];
    assert.equal(await jira.matchesOperation('123','new'),true);
    assert.equal(calls.length,1);
    assert.equal(await jira.matchesOperation('123','legacy'),false);
  } finally {delete globalThis.renameJira;}
});

test('the fictional sample is stored in bounded chunks, becomes visible only when complete and reloads intact', async () => {
  const {buildSample}=await import('../src/sample.ts');
  const store=await storageModule();
  const built=[];
  const build=actor=>()=>{const s=buildSample(actor);built.push(s);return s;};
  const first=await store.createSample('judge',build('judge'));
  assert.equal(first.created,true);
  const source=built[0];
  assert.deepEqual((await store.list('judge')).rows,[{id:source.id,title:'Northwind Outdoor (sample)'}]);
  const {s}=await store.load(source.id,'judge');
  for(const key of ['decisions','proposals','actions','initiatives','milestones','constraints'])
    assert.deepEqual(Object.keys(s[key]).sort(),Object.keys(source[key]).sort(),key);
  assert.equal(Object.keys(s.versions).length,6);
  assert.equal(Object.keys(s.edges).length,Object.keys(source.edges).length);
  assert.deepEqual(s.collaboration.sample.people,source.collaboration.sample.people);
  assert.deepEqual((await store.auditPage(source.id,'judge')).rows.map(row=>row.action),['sample workspace created']);
  assert.deepEqual(await store.createSample('judge',build('judge')),{id:source.id,created:false},'Reopens instead of duplicating');
  assert.equal(built.length,1);
  // An interrupted write leaves nothing visible or loadable.
  globalThis.storageFixture.failNextCommit();
  await assert.rejects(store.createSample('second',build('second')),/Injected storage outage/);
  assert.deepEqual((await store.list('second')).rows,[]);
  const orphan=built[1];
  assert.equal(globalThis.storageFixture.snapshot().has('workspaceworkspace:'+orphan.id),false,'No root row for an incomplete sample');
  await assert.rejects(store.load(orphan.id,'second'),/Permission denied/);
  const retry=await store.createSample('second',build('second'));
  assert.equal(retry.created,true);
  // The sample can be erased through the normal guarded erasure.
  const loaded=await store.load(source.id,'judge');
  assert.equal(globalThis.storageFixture.snapshot().has('workspace-datasample-owner:judge'),true);
  assert.deepEqual(await store.beginWorkspaceErasure(source.id,'judge',`ERASE ${loaded.s.title}`,loaded.revision),{state:'ERASING'});
  assert.deepEqual((await store.list('judge')).rows,[]);
  assert.equal(globalThis.storageFixture.snapshot().has('workspace-datasample-owner:judge'),false,'The personal marker is erased with its sample');
  assert.equal(globalThis.storageFixture.snapshot().has('workspace-datasample-owner:second'),true,'Other people\u2019s markers are untouched');
  assert.equal((await store.createSample('judge',build('judge'))).created,true,'A new sample can be opened after erasure');
});

test('concurrent first opens publish exactly one personal sample', async () => {
  const {buildSample}=await import('../src/sample.ts');
  const store=await storageModule();
  const attempted=[];
  function build() {
    const sample=buildSample('same-person');
    attempted.push(sample.id);
    return sample;
  }
  const results=await Promise.all([
    store.createSample('same-person',build),
    store.createSample('same-person',build),
  ]);
  assert.equal(results.filter(result=>result.created).length,1);
  assert.equal(results[0].id,results[1].id);
  assert.equal((await store.list('same-person')).rows.length,1);
  assert.equal(attempted.length,2);
  const abandoned=attempted.find(id=>id!==results[0].id);
  assert.ok(![...globalThis.storageFixture.snapshot().keys()]
    .some(key=>key.startsWith('workspace-dataworkspace:'+abandoned+':')));
});
