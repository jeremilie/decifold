import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createWorkspace,mutate} from '../src/domain.ts';

test('privacy inventory reports historical authors, throttles repeats and retains required follow-up',async()=>{
  const context=actor=>({actor,id:crypto.randomUUID(),now:'2026-12-04T00:00:00Z'});
  const s=createWorkspace('Privacy fixture',context('owner'));
  mutate(s,'member',{account:'former',role:'editor'},context('owner'));
  const initiative=mutate(s,'initiative',{title:'Delivery'},context('former'));
  mutate(s,'member',{account:'former',role:'remove'},context('owner'));
  const rows=new Map([['sample-owner:former',{data:{workspace:'sample-id'}}],['sample-owner:owner',{data:{workspace:'own-sample'}}]]);let reports=0;let erasing=false;let revision=1;let snapshots=0;
  globalThis.privacyFixture={
    load:async()=>({s:structuredClone(s)}),trackPreferenceLifecycle:async()=>{},privacyReportingSnapshot:async()=>{snapshots++;return structuredClone(s); },workspaceId:id=>id,
    entity:entity=>({get:async key=>entity==='workspace'?{revision,work:erasing?'erasing':'idle'}:rows.get(key),
      set:async(key,value)=>{if(value.data===null)throw new Error('Value for attribute data cannot be null');rows.set(key,value);},
      delete:async key=>{rows.delete(key);},
      query:()=>({index(){return this;},limit(){return this;},cursor(){return this;},
        async getMany(){return {results:[],nextCursor:undefined};}})}),
    transact:()=>{const writes=[];return {check(){return this;},set(key,value){writes.push([key,value]);return this;},
      async execute(){if(erasing)throw new Error('Conditional conflict');for(const [key,value] of writes){rows.set(key,value);if(key==='workspace:'+s.id)revision=value.revision;}}};},
    report:async accounts=>{reports++;assert.ok(accounts.some(item=>item.accountId==='former'));
      return [{accountId:'former',status:'closed'}];},
  };
  const bundle=await build({entryPoints:['src/privacy.ts'],bundle:true,format:'esm',platform:'node',write:false,plugins:[{
    name:'privacy-sdk-fixture',setup(plugin){
      plugin.onResolve({filter:/^(@forge\/(api|kvs)|\.\/store)$/},args=>({path:args.path,namespace:'privacy-fixture'}));
      plugin.onLoad({filter:/.*/,namespace:'privacy-fixture'},({path})=>({contents:path==='@forge/api'?
        'export const privacy={reportPersonalData:(...args)=>globalThis.privacyFixture.report(...args)};':path==='@forge/kvs'?
        'export const kvs={entity:(...args)=>globalThis.privacyFixture.entity(...args),transact:()=>globalThis.privacyFixture.transact()};export class Filter{and(){return this;}};export const FilterConditions={equalTo:x=>x};export const WhereConditions={lessThan:x=>x};':
        ['load','privacyReportingSnapshot','workspaceId','migratePreferenceLifecycle'].map(name=>`export const ${name}=(...args)=>globalThis.privacyFixture.${name}(...args);`).join('\n')}));
    },
  }]});
  const prior=process.env.DECIFOLD_PRIVACY_REPORTING;
  process.env.DECIFOLD_PRIVACY_REPORTING='enabled';
  try {
    const module=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
    const accounts=module.privacyInventory(s);
    assert.deepEqual(accounts.map(item=>item.accountId),['former','owner']);
    assert.equal(accounts[0].updatedAt,'2026-12-04T00:00:00Z');
    await module.reportWorkspacePrivacy(s.id);
    const initialSnapshots=snapshots;
    await module.reportWorkspacePrivacy(s.id);
    assert.equal(snapshots,initialSnapshots,'Unchanged current privacy reports avoid full workspace and audit scans');
    assert.equal(reports,1);
    revision++;
    await module.reportWorkspacePrivacy(s.id);
    assert.ok(snapshots>initialSnapshots,'A workspace revision change invalidates the cached inventory');
    const checkedSnapshots=snapshots;
    await module.reportWorkspacePrivacy(s.id);
    assert.equal(snapshots,checkedSnapshots,'An inventory with no newly reportable accounts is checkpointed too');
    assert.equal(rows.has('sample-owner:former'),false,'A closed account\u2019s sample marker is deleted');
    assert.equal(rows.has('sample-owner:owner'),true,'Other accounts\u2019 markers are untouched');
    await module.reconcilePrivacyReports();
    assert.deepEqual(rows.get('privacy:sweep').data,{cursor:''});
    const status=await module.privacyStatus(s.id,'owner');
    assert.deepEqual(status.attention,[{accountId:'former',status:'closed'}]);
    await assert.rejects(module.privacyStatus(s.id,'former'),/Permission/);
    const before=structuredClone(status);
    rows.set('workspace:'+s.id+':privacy',{data:{...status,reportedAt:'2000-01-01T00:00:00Z'}});
    erasing=true;
    await assert.rejects(module.reportWorkspacePrivacy(s.id),/unavailable/);
    assert.deepEqual(rows.get('workspace:'+s.id+':privacy').data.attention,before.attention);
    assert.ok(s.initiatives[initiative]);
    const {buildSample}=await import('../src/sample.ts');
    const sample=buildSample('creator-account');
    assert.deepEqual(module.privacyInventory(sample).map(item=>item.accountId),['creator-account'],
      'Fictional sample people are never reported as Atlassian accounts; the real creator is');
  } finally {
    if(prior===undefined)delete process.env.DECIFOLD_PRIVACY_REPORTING;
    else process.env.DECIFOLD_PRIVACY_REPORTING=prior;
    delete globalThis.privacyFixture;
  }
});
