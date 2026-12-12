import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

test('preferences have an independent reported, guarded and erasable account lifecycle',async()=>{
  const rows=new Map([['preferences:legacy',{data:{theme:'dark'}}],['preferences:offline',{data:{theme:'light'}}]]);
  let updates=[],reported=[],race;
  class Filter { rules=[];and(field,condition){this.rules.push([field,condition]);return this;} }
  const conditions={equalTo:value=>({equal:value}),notExists:()=>({absent:true}),lessThan:value=>({less:value}),beginsWith:value=>({prefix:value})};
  const matches=(row,filter)=>!filter||filter.rules.every(([field,c])=>c.absent?row?.[field]===undefined:row?.[field]===c.equal);
  globalThis.preferencePrivacyFixture={Filter,conditions,
    entity:()=>({get:async key=>structuredClone(rows.get(key)),set:async(key,value)=>rows.set(key,structuredClone(value)),delete:async key=>rows.delete(key),
      query:()=>({field:'',index(field){this.field=field;return this;},where(c){this.condition=c;return this;},limit(){return this;},cursor(){return this;},
        async getMany(){return {results:[...rows].filter(([k,v])=>this.field==='by-key'?k.startsWith(this.condition.prefix):typeof v[this.field]==='string'&&v[this.field]<this.condition.less).map(([key,value])=>({key,value:structuredClone(value)}))};}})}),
    transact:()=>{const writes=[];return {set(key,value,options){writes.push({key,value,options});return this;},delete(key,options){writes.push({key,options});return this;},
      async execute(){for(const w of writes)if(!matches(rows.get(w.key),w.options?.conditions))throw new Error('Conditional conflict');
        for(const w of writes)if('value' in w)rows.set(w.key,structuredClone(w.value));else rows.delete(w.key);}};},
    report:async accounts=>{reported.push(accounts);if(race){const fn=race;race=null;await fn();}return updates;},
  };
  const bundle=await build({stdin:{contents:"export {loadPreferences,savePreferences,clearPreferences,trackPreferenceLifecycle} from './src/store.ts';export {reconcilePreferencePrivacy} from './src/privacy.ts';",resolveDir:process.cwd()},bundle:true,format:'esm',platform:'node',write:false,plugins:[{
    name:'preference-privacy-sdk',setup(plugin){plugin.onResolve({filter:/^@forge\/(api|kvs)$/},args=>({path:args.path,namespace:'fixture'}));
      plugin.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:path==='@forge/api'?
        'export const privacy={reportPersonalData:(...a)=>globalThis.preferencePrivacyFixture.report(...a)};':
        'const f=globalThis.preferencePrivacyFixture;export const kvs={entity:f.entity,transact:f.transact};export const Filter=f.Filter;export const FilterConditions=f.conditions;export const WhereConditions=f.conditions;'}));},
  }]});
  const prior=process.env.DECIFOLD_PRIVACY_REPORTING;process.env.DECIFOLD_PRIVACY_REPORTING='enabled';
  try {
    const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
    assert.deepEqual(await Promise.all([api.loadPreferences('legacy'),api.loadPreferences('legacy')]),[{theme:'dark'},{theme:'dark'}]);
    await api.savePreferences('other',{theme:'light'});
    assert.ok(rows.has('personal-subject:legacy'),'Legacy preferences are enrolled without changing their data');
    assert.ok(rows.has('personal-subject:other'));
    await api.reconcilePreferencePrivacy();
    assert.deepEqual(reported[0].map(x=>x.accountId).sort(),['legacy','offline','other'],'Legacy preferences are discovered even without workspace membership or login');
    assert.equal(reported[0].find(x=>x.accountId==='legacy').updatedAt,'1970-01-01T00:00:00.000Z','Unknown legacy age is conservative');
    await api.reconcilePreferencePrivacy();assert.equal(reported.length,1,'Current rows are not repeatedly reported');
    const key='personal-subject:legacy';rows.get(key).preferenceReportedAt='1970-01-01T00:00:00.000Z';
    updates=[{accountId:'legacy',status:'closed'}];
    race=()=>api.savePreferences('legacy',{theme:'system'});
    await api.reconcilePreferencePrivacy();
    assert.deepEqual(rows.get('preferences:legacy').data,{theme:'system'},'A stale closure cannot delete a concurrent preference write');
    await api.reconcilePreferencePrivacy();
    assert.equal(rows.has('preferences:legacy'),false);assert.equal(rows.has(key),false);
    assert.ok(rows.has('preferences:other'),'Another account is preserved');
    await api.clearPreferences('other');
    assert.equal(rows.has('preferences:other'),false);assert.equal(rows.has('personal-subject:other'),false);
    rows.set('personal-subject:orphan',{data:{updatedAt:'1970-01-01T00:00:00.000Z'},preferenceActor:'orphan',preferenceVersion:'fixture-version',preferenceReportedAt:'1970-01-01T00:00:00.000Z'});
    await api.reconcilePreferencePrivacy();assert.equal(rows.has('personal-subject:orphan'),false,'Orphan lifecycle rows are pruned');
  } finally {if(prior===undefined)delete process.env.DECIFOLD_PRIVACY_REPORTING;else process.env.DECIFOLD_PRIVACY_REPORTING=prior;delete globalThis.preferencePrivacyFixture;}
});
