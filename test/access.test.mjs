import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspace,mutate,graph,authorize,applyMemberRole} from '../src/domain.ts';
import {portalCommand,portalProjection,portalAccess,recordAccess,assertPortalRequest,portalDependencyEdges,applyViewingCapabilities,canReviewPortalProposal} from '../src/portals.ts';
import {resolvePortal,rootAccess,memberCapabilities,requiredCapabilityMissing,presets,roleCeiling,can} from '../src/access.ts';
import {updateMemberAccess} from '../src/member-access.ts';
import {normalizePreferences,preferenceProblem,defaultPreferences} from '../src/preferences.ts';
import {collaborationCommand,publicCollaboration} from '../src/collaboration.ts';
import {syntheticResolver} from './fixtures/resolver.mjs';

const context=actor=>({actor,id:crypto.randomUUID(),now:'2026-12-05T00:00:00Z'});
/** Organization canvas → Engineering division (restricted) → Frontend → Frontend security (restricted); Design is a sibling. */
function organization() {
  const s=createWorkspace('Organization',context('admin'));
  const act=(op,input,actor='admin')=>mutate(s,op,input,context(actor));
  const portal=(op,input,actor='admin')=>portalCommand(s,op,input,context(actor));
  for(const [account,role] of [['frontend','editor'],['eng','editor'],['outsider','editor'],['reader','viewer'],['second','admin']])
    act('member',{account,role});
  const engineering=portal('portal',{title:'Engineering division',members:['eng']});
  const frontend=portal('portal',{title:'Frontend',portal:engineering});
  const design=portal('portal',{title:'Design studio',portal:engineering});
  const secret=portal('portal',{title:'Frontend security',portal:frontend,members:[]});
  const rootInit=act('initiative',{title:'Company plan'});
  const engInit=act('initiative',{title:'Engineering roadmap'});
  const feInit=act('initiative',{title:'Frontend roadmap'});
  const secretInit=act('initiative',{title:'Security review'});
  portal('portalPlace',{record:engInit,portal:engineering});
  portal('portalPlace',{record:feInit,portal:frontend});
  portal('portalPlace',{record:secretInit,portal:secret});
  const strategy=act('decision',{initiative:rootInit,title:'Company strategy'});
  const budget=act('decision',{initiative:engInit,title:'Engineering budget'});
  const framework=act('decision',{initiative:feInit,title:'Frontend framework'});
  const audit=act('decision',{initiative:secretInit,title:'Frontend audit findings'});
  const engAction=act('action',{initiative:engInit,title:'Provision build servers'});
  const feAction=act('action',{initiative:feInit,title:'Migrate components'});
  act('edge',{kind:'DEPENDS_ON',from:feAction,to:engAction});
  return {s,act,portal,ids:{engineering,frontend,design,secret,rootInit,engInit,feInit,strategy,budget,framework,audit,engAction,feAction}};
}
const grantAccess=(s,account,input,actor='admin')=>updateMemberAccess(s,{account,reason:'Team access',...input},context(actor));

test('legacy members keep the earlier restriction and ownership rules',()=>{
  const {s,ids}=organization();
  assert.equal(portalAccess(s,'eng',ids.engineering),true);
  assert.equal(portalAccess(s,'eng',ids.engineering,true),false,'membership alone never granted write access');
  assert.equal(portalAccess(s,'eng',ids.frontend),true);
  assert.equal(portalAccess(s,'outsider',ids.frontend),false,'restricted ancestor still hides nested Portals');
  assert.equal(portalAccess(s,'eng',ids.secret),false);
  assert.equal(rootAccess(s,'eng'),true);
  assert.deepEqual([...memberCapabilities(s,'eng')].sort(),[...roleCeiling('editor')].sort());
  assert.equal(resolvePortal(s,'admin',ids.secret).write,true);
});

test('a deeply nested grant opens only that Portal, without its parent or the organization canvas',()=>{
  const {s,ids}=organization();
  grantAccess(s,'frontend',{preset:'editor',scope:'portals',grants:[{portal:ids.frontend,nested:false,level:'edit'}],entry:ids.frontend});
  assert.deepEqual(resolvePortal(s,'frontend',ids.frontend),{read:true,write:true,via:'grant',grant:ids.frontend});
  assert.equal(portalAccess(s,'frontend',ids.engineering),false);
  assert.equal(portalAccess(s,'frontend',ids.design),false);
  assert.equal(portalAccess(s,'frontend',ids.secret),false,'nested Portals need nested access');
  assert.equal(rootAccess(s,'frontend'),false);
  assert.equal(recordAccess(s,'frontend',ids.framework,true),true);
  assert.equal(canReviewPortalProposal(s,'frontend',ids.framework),true);
  assert.equal(canReviewPortalProposal(s,'frontend',ids.strategy),false,'organization-canvas decisions need organization access to review');
  for(const hidden of [ids.strategy,ids.budget,ids.audit,ids.engAction,ids.rootInit])assert.equal(recordAccess(s,'frontend',hidden),false);
  const view=portalProjection(s,'frontend');
  assert.deepEqual(Object.keys(view.collaboration.portals.nodes),[ids.frontend]);
  assert.equal(view.collaboration.portals.nodes[ids.frontend].parent,undefined,'breadcrumb never names the hidden parent');
  assert.equal(view.collaboration.portals.references.root,undefined);
  const text=JSON.stringify(view);
  for(const secret of ['Company strategy','Engineering budget','Engineering division','Frontend audit findings','Provision build servers',ids.engineering,ids.engAction])
    assert.equal(text.includes(secret),false,secret);
  assert.equal(view.decisions[ids.framework].title,'Frontend framework');
  assert.equal(view.decisions[ids.framework].initiative,ids.feInit);
  assert.equal(graph(view).some(edge=>edge.to===ids.engAction||edge.from===ids.engAction),false);
  assert.deepEqual(portalDependencyEdges(s,'frontend'),[]);
  for(const attempt of [{record:ids.strategy},{initiative:ids.rootInit},{portal:ids.engineering},{nested:[{id:ids.budget}]}])
    assert.throws(()=>assertPortalRequest(s,'frontend',attempt,false),/unavailable/);
  assert.doesNotThrow(()=>assertPortalRequest(s,'frontend',{record:ids.framework,title:'Any text'},true));
});

test('nested access inherits downward but restricted descendants stay closed until listed',()=>{
  const {s,portal,ids}=organization();
  grantAccess(s,'frontend',{preset:'editor',scope:'portals',grants:[{portal:ids.frontend,nested:true,level:'view'}]});
  assert.equal(portalAccess(s,'frontend',ids.frontend,true),false,'view grants are read-only');
  assert.deepEqual(resolvePortal(s,'frontend',ids.secret),{read:false,write:false,via:'none',blockedBy:ids.secret});
  portal('portalUpdate',{record:ids.secret,members:['frontend'],reason:'Joins security review'});
  assert.equal(resolvePortal(s,'frontend',ids.secret).via,'inherited');
  grantAccess(s,'outsider',{preset:'editor',scope:'portals',grants:[{portal:ids.engineering,nested:true,level:'edit'}]});
  assert.equal(portalAccess(s,'outsider',ids.engineering),true,'an explicit grant overrides the grant Portal’s own member list');
  assert.equal(portalAccess(s,'outsider',ids.design,true),true);
  assert.equal(portalAccess(s,'outsider',ids.secret),false);
});

test('multiple independent Portals and organization-wide members with extra grants',()=>{
  const {s,ids}=organization();
  grantAccess(s,'frontend',{preset:'reviewer',scope:'portals',grants:[{portal:ids.frontend,nested:false,level:'view'},{portal:ids.design,nested:false,level:'view'}]});
  assert.equal(portalAccess(s,'frontend',ids.frontend),true);
  assert.equal(portalAccess(s,'frontend',ids.design),true);
  assert.equal(portalAccess(s,'frontend',ids.engineering),false);
  grantAccess(s,'outsider',{preset:'editor',scope:'workspace',grants:[{portal:ids.frontend,nested:false,level:'view'}]});
  assert.equal(rootAccess(s,'outsider'),true);
  assert.equal(portalAccess(s,'outsider',ids.frontend),true);
  assert.equal(portalAccess(s,'outsider',ids.engineering),false);
});

test('administrators assign presets and narrow capabilities without exceeding the role ceiling',()=>{
  const {s,ids}=organization();
  assert.throws(()=>grantAccess(s,'reader',{preset:'viewer',scope:'workspace',grants:[],capabilities:['content.decisions']}),/cannot include/);
  assert.throws(()=>grantAccess(s,'reader',{preset:'viewer',scope:'portals',grants:[{portal:ids.frontend,nested:false,level:'edit'}]}),/view access/);
  assert.throws(()=>grantAccess(s,'eng',{preset:'admin',scope:'workspace',grants:[]},'eng'),/Permission denied/,'no self-promotion');
  assert.throws(()=>grantAccess(s,'eng',{preset:'editor',scope:'portals',grants:[]}),/at least one Portal/);
  assert.throws(()=>grantAccess(s,'eng',{preset:'editor',scope:'workspace',grants:[],capabilities:['gov.review']}),/dependency visibility/);
  assert.throws(()=>grantAccess(s,'eng',{preset:'editor',scope:'portals',grants:[{portal:ids.design,nested:false,level:'view'}],entry:ids.frontend}),/entry Portal/);
  assert.throws(()=>updateMemberAccess(s,{account:'eng',preset:'editor',scope:'workspace',grants:[]},context('admin')),/reason/);
  grantAccess(s,'eng',{preset:'contributor',scope:'workspace',grants:[]});
  assert.equal(s.members.eng,'editor');
  assert.equal(requiredCapabilityMissing(s,'eng','apply',{}),'gov.publish');
  assert.equal(requiredCapabilityMissing(s,'eng','review',{outcome:'APPROVE'}),'gov.approve');
  assert.equal(requiredCapabilityMissing(s,'eng','review',{outcome:'CHANGES'}),undefined);
  assert.equal(requiredCapabilityMissing(s,'eng','proposal',{}),undefined);
  assert.equal(requiredCapabilityMissing(s,'eng','decision',{}),'content.decisions');
  assert.equal(requiredCapabilityMissing(s,'eng','memberAccess',{}),'admin.permissions');
  grantAccess(s,'eng',{preset:'editor',scope:'workspace',grants:[],capabilities:['view.dependencies','view.history','content.actions']});
  assert.equal(can(s,'eng','content.actions'),true);
  assert.equal(can(s,'eng','content.decisions'),false);
  assert.equal(can(s,'eng','view.contents'),true,'included capabilities cannot be removed');
  assert.throws(()=>grantAccess(s,'eng',{preset:'editor',scope:'workspace',grants:[],capabilities:['view.dependencies','view.history','content.actions']}),/No access changes/);
  applyMemberRole(s,'eng','viewer');
  assert.equal(s.collaboration.access.eng.capabilities,undefined,'a role change resets the custom list');
  assert.equal(can(s,'eng','content.actions'),false);
});

test('last administrator and self-demotion are protected; removal revokes every grant',()=>{
  const {s,ids}=organization();
  assert.throws(()=>grantAccess(s,'admin',{preset:'editor',scope:'workspace',grants:[]}),/Confirm/);
  grantAccess(s,'second',{preset:'editor',scope:'workspace',grants:[]});
  assert.throws(()=>grantAccess(s,'admin',{preset:'editor',scope:'workspace',grants:[],confirmSelf:true}),/last administrator/);
  grantAccess(s,'frontend',{preset:'editor',scope:'portals',grants:[{portal:ids.frontend,nested:false,level:'edit'}]});
  mutate(s,'member',{account:'frontend',role:'remove'},context('admin'));
  assert.equal(s.collaboration.access.frontend,undefined);
  assert.equal(portalAccess(s,'frontend',ids.frontend),false);
  assert.throws(()=>authorize(s,'frontend'),/Permission denied/);
});

test('narrowing access resets in-flight reviews whose reviewer lost Portal access or approval rights',()=>{
  const {s,act,ids}=organization();
  const draft=()=>{const id=act('proposal',{decision:ids.framework,title:'Frontend framework',rationale:'Chosen',owner:'admin',reviewers:['eng']});act('submit',{proposal:id});return id;};
  const first=draft();
  assert.equal(s.proposals[first].state,'IN_REVIEW');
  grantAccess(s,'eng',{preset:'editor',scope:'portals',grants:[{portal:ids.design,nested:false,level:'view'}]});
  assert.equal(s.proposals[first].state,'DRAFT');
  assert.match(s.proposals[first].approvalReset,/lost access/);
  grantAccess(s,'eng',{preset:'editor',scope:'workspace',grants:[]});
  const second=draft();
  grantAccess(s,'eng',{preset:'contributor',scope:'workspace',grants:[]});
  assert.equal(s.proposals[second].state,'DRAFT');
  assert.match(s.proposals[second].approvalReset,/approve/);
  assert.throws(()=>act('proposal',{decision:ids.framework,title:'Again',rationale:'x',owner:'admin',reviewers:['eng']}),/approve proposals/);
});

test('viewing capabilities narrow dependencies and history in the projection',()=>{
  const {s,ids}=organization();
  grantAccess(s,'outsider',{preset:'editor',scope:'workspace',grants:[{portal:ids.engineering,nested:true,level:'view'}],
    capabilities:['content.actions']});
  const view=applyViewingCapabilities(portalProjection(s,'outsider'),s,'outsider');
  assert.equal(Object.values(view.edges).some(edge=>edge.kind==='DEPENDS_ON'),false);
  assert.deepEqual(view.constraints,{});
});

test('departments are retired: no new departments, governance keeps the historical value, only admins see them',()=>{
  const {s,act,ids}=organization();
  s.collaboration.departments.legacy={id:'legacy',title:'Old department',members:['eng']};
  s.initiatives[ids.engInit].governance={editors:['eng'],maintainers:[],reviewers:[],minimum:1,department:'legacy',revision:1};
  assert.throws(()=>collaborationCommand(s,'department',{title:'New'},context('admin')),/retired/);
  act('initiativeGovernance',{id:ids.engInit,editors:['eng'],reviewers:[],minimum:1,reason:'Tidy',department:''});
  assert.equal(s.initiatives[ids.engInit].governance.department,'legacy');
  assert.deepEqual(publicCollaboration(s,'eng').departments,{});
  assert.equal(publicCollaboration(s,'admin').departments.legacy.title,'Old department');
  grantAccess(s,'frontend',{preset:'editor',scope:'portals',grants:[{portal:ids.frontend,nested:false,level:'edit'}]});
  assert.deepEqual(Object.keys(publicCollaboration(s,'eng').access),[]);
  assert.deepEqual(Object.keys(publicCollaboration(s,'frontend').access),['frontend']);
});

test('personal preferences validate strictly and read leniently',()=>{
  assert.deepEqual(normalizePreferences(undefined),defaultPreferences);
  assert.deepEqual(normalizePreferences({theme:'neon',fontSize:40,map:{nodeScale:7,grid:false}}).map,
    {...defaultPreferences.map,nodeScale:7,grid:false});
  const good={theme:'dark',fontSize:16,density:'compact',motion:'reduce',map:{nodeScale:4,background:'white',grid:false,labels:false,zoom:75}};
  assert.equal(preferenceProblem(good),undefined);
  assert.match(preferenceProblem({...good,fontSize:30}),/text size/);
  assert.match(preferenceProblem({...good,map:{...good.map,zoom:33}}),/zoom/);
  assert.match(preferenceProblem({...good,theme:'neon'}),/theme/);
});

test('the resolver enforces scoped access for direct API calls',async()=>{
  const {s,ids}=organization();
  grantAccess(s,'frontend',{preset:'editor',scope:'portals',grants:[{portal:ids.frontend,nested:false,level:'edit'}]});
  grantAccess(s,'eng',{preset:'contributor',scope:'workspace',grants:[]});
  let workspace=s,revision=0;const verified=[];const preferences=new Map();let auditFilter;
  globalThis.decifoldP0={
    store:{
      workspaceId:id=>id,
      load:async(_id,actor)=>{authorize(workspace,actor);return {s:structuredClone(workspace),revision};},
      save:async(_id,expected,_before,next)=>{assert.equal(expected,revision);workspace=structuredClone(next);revision++;},
      auditPage:async(_id,_actor,_before,allowed)=>{auditFilter=allowed;return {rows:[
        {id:'a',actor:'admin',at:'2026-12-05T00:00:00Z',action:'decision',target:ids.strategy},
        {id:'b',actor:'admin',at:'2026-12-05T00:00:00Z',action:'decision',target:ids.framework}],nextCursor:null};},
      loadPreferences:async actor=>preferences.get(actor),
      savePreferences:async(actor,value)=>{preferences.set(actor,value);},
      clearPreferences:async actor=>{preferences.delete(actor);},
    },
    jira:{needsConsent:()=>false,verifyMember:async id=>{verified.push(id);},
      searchUsers:async()=>[{accountId:'directory-person',displayName:'Directory person'}]},
  };
  try {
    const handle=await syntheticResolver();
    const call=(accountId,op,input={})=>handle({context:{accountId},payload:{workspace:s.id,op,...input}});
    assert.equal((await call('eng','userSearch',{query:'person@example.invalid'})).ok,false);
    const results=await call('admin','userSearch',{query:'directory-person',mode:'accountId'});
    assert.deepEqual(results.value,[{accountId:'directory-person',displayName:'Directory person',member:null}]);
    const add=await call('admin','memberAccess',{account:'directory-person',preset:'viewer',scope:'portals',
      grants:[{portal:ids.frontend,nested:false,level:'view'}],reason:'Add directory fixture'});
    assert.equal(add.ok,true,add.message);
    assert.deepEqual(verified,['directory-person']);
    assert.equal(workspace.members['directory-person'],'viewer');
    assert.equal((await call('directory-person','overview')).value.rootAccess,false);
    const overview=await call('frontend','overview');
    assert.equal(overview.ok,true);
    const text=JSON.stringify(overview.value);
    for(const hidden of ['Company strategy','Engineering budget','Engineering division','Provision build servers'])assert.equal(text.includes(hidden),false,hidden);
    assert.equal(overview.value.rootAccess,false);
    assert.equal(overview.value.capabilities.includes('content.decisions'),true);
    assert.equal((await call('frontend','decision',{initiative:ids.rootInit,title:'Sneaky'})).ok,false);
    assert.equal((await call('frontend','initiative',{title:'Root initiative'})).ok,false,'no records on the hidden organization canvas');
    assert.equal((await call('frontend','edge',{kind:'DEPENDS_ON',from:ids.feAction,to:ids.engAction})).ok,false);
    assert.equal((await call('frontend','portal',{title:'Top level'})).ok,false);
    assert.equal((await call('frontend','portal',{title:'Nested',portal:ids.frontend})).ok,false,'exact grants do not cover new nested Portals');
    const created=await call('frontend','decision',{initiative:ids.feInit,title:'Design tokens'});
    assert.equal(created.ok,true);
    assert.equal(workspace.decisions[created.value].title,'Design tokens');
    const audit=await call('frontend','auditPage');
    assert.equal(audit.value.partial,true);
    assert.deepEqual(audit.value.rows.map(row=>row.id),['b']);
    assert.equal(auditFilter.has(ids.strategy),false);
    const denied=await call('eng','apply',{proposal:'x'});
    assert.match(denied.message,/Publish decision versions/);
    assert.equal((await call('eng','memberAccess',{account:'reader',preset:'admin',scope:'workspace',grants:[],reason:'x'})).ok,false);
    assert.equal((await call('eng','member',{account:'eng',role:'admin'})).ok,false,'no self-promotion through the legacy membership call');
    assert.match((await call('admin','department',{title:'Ops'})).message,/retired/);
    const prefs={theme:'dark',fontSize:15,density:'spacious',motion:'reduce',map:{nodeScale:5,background:'cool',grid:false,labels:true,zoom:100}};
    assert.equal((await call('frontend','savePreferences',{preferences:prefs,entry:ids.engineering})).ok,false);
    const saved=await call('frontend','savePreferences',{preferences:prefs,entry:ids.frontend});
    assert.equal(saved.ok,true);
    assert.equal(saved.value.entry[s.id],ids.frontend);
    assert.equal((await call('frontend','preferences')).value.theme,'dark');
    assert.equal((await call('eng','preferences')).value.theme,'system','preferences are per person');
    assert.equal((await call('frontend','resetPreferences')).value.theme,'system');
    assert.equal(revision>0,true);
  } finally {delete globalThis.decifoldP0;}
});

test('preset catalog stays within role ceilings',()=>{
  for(const preset of Object.values(presets)){
    const ceiling=roleCeiling(preset.role);
    assert.equal(preset.capabilities.every(key=>ceiling.has(key)),true,preset.title);
  }
});

// Integration regressions exercise real resolver routing, with only external services replaced.
test('integration: narrowed history/dependency rights apply to direct reads and discussion metadata',async()=>{
  const {s,act,ids}=organization();
  const publish=()=>{
    const p=act('proposal',{decision:ids.strategy,title:'Strategy baseline',rationale:'Historical rationale',owner:'admin',reviewers:['second']});
    act('submit',{proposal:p});act('review',{proposal:p,outcome:'APPROVE'},'second');
    return {proposal:p,version:act('apply',{proposal:p})};
  };
  const published=publish();
  collaborationCommand(s,'comment',{proposal:published.proposal,text:'Historical discussion'},context('admin'));
  const alternative=act('proposal',{decision:ids.strategy,title:'Next strategy',rationale:'Current draft',owner:'admin',reviewers:['second']});
  grantAccess(s,'outsider',{preset:'editor',scope:'workspace',grants:[],capabilities:['view.history']});
  grantAccess(s,'reader',{preset:'viewer',scope:'workspace',grants:[],capabilities:['view.dependencies']});
  let evidenceReads=0;
  globalThis.decifoldP0={store:{workspaceId:id=>id,load:async(_id,actor)=>{authorize(s,actor);return {s:structuredClone(s),revision:0};},
    publicationEvidence:async()=>{evidenceReads++;return {report:{dependencies:['hidden']}};}},jira:{needsConsent:()=>false}};
  try{
    const handle=await syntheticResolver();
    const call=(accountId,op,input={})=>handle({context:{accountId},payload:{workspace:s.id,op,...input}});
    assert.equal((await call('outsider','publicationEvidence',{version:published.version})).ok,false);
    assert.equal(evidenceReads,0,'deny before fetching immutable dependency evidence');
    assert.equal((await call('reader','preview',{proposal:published.proposal})).ok,false);
    assert.equal((await call('reader','compareAlternatives',{first:published.proposal,second:alternative})).ok,false);
    assert.equal((await call('reader','preview',{proposal:alternative})).ok,true,'current drafts remain usable');
    const view=(await call('reader','overview')).value;
    assert.equal(view.proposals[published.proposal],undefined);
    assert.equal(view.collaboration.comments[published.proposal],undefined);
    assert.equal(JSON.stringify(view).includes('Historical discussion'),false);
  }finally{delete globalThis.decifoldP0;}
});

test('integration: selected-Portal members can read a shared root record without its drafts or history',()=>{
  const {s,act,portal,ids}=organization();
  const p=act('proposal',{decision:ids.strategy,title:'Published strategy',rationale:'Published content',owner:'admin',reviewers:['second']});
  act('submit',{proposal:p});act('review',{proposal:p,outcome:'APPROVE'},'second');const version=act('apply',{proposal:p});
  const draft=act('proposal',{decision:ids.strategy,title:'Private draft',rationale:'Not shared',owner:'admin',reviewers:['second']});
  grantAccess(s,'frontend',{preset:'editor',scope:'portals',grants:[{portal:ids.frontend,nested:false,level:'edit'}]});
  portal('portalShare',{record:ids.strategy,members:['frontend']});
  assert.equal(recordAccess(s,'frontend',ids.strategy),true);
  assert.equal(recordAccess(s,'frontend',ids.strategy,true),false);
  const view=portalProjection(s,'frontend');
  assert.equal(view.decisions[ids.strategy].title,'Published strategy');
  assert.equal(view.versions[version].content.rationale,'Published content');
  assert.equal(view.proposals[draft],undefined);
  assert.equal(Object.keys(view.proposals).length,0);
  assert.equal(view.versions[version].proposal,'','shared snapshot excludes history metadata');
});

test('integration: former members can reset only their own surviving personal preferences',async()=>{
  const rows=new Map([['former',{theme:'dark'}],['admin',{theme:'dark'}]]);
  globalThis.decifoldP0={store:{workspaceId:()=>{throw Error('No workspace');},clearPreferences:async actor=>rows.delete(actor)},jira:{needsConsent:()=>false}};
  try{
    const handle=await syntheticResolver();
    const result=await handle({context:{accountId:'former'},payload:{op:'resetPreferences',account:'admin'}});
    assert.equal(result.ok,true);assert.equal(result.value.theme,'system');
    assert.equal(rows.has('former'),false);assert.equal(rows.has('admin'),true);
  }finally{delete globalThis.decifoldP0;}
});

test('integration: stored and pending reassessments require current action access after revocation',async()=>{
  for(const pending of [false,true]){
    const {s,act,ids}=organization();
    s.actions[ids.feAction].assignee='frontend';
    const obligation=`published:${ids.feAction}`;
    if(pending)s.reassessmentWork.published={targets:[ids.feAction],cursor:0};
    else s.obligations[obligation]={action:ids.feAction,version:'published'};
    grantAccess(s,'frontend',{preset:'editor',scope:'portals',grants:[{portal:ids.design,nested:false,level:'edit'}]});
    let saves=0;
    globalThis.decifoldP0={store:{workspaceId:id=>id,load:async()=>({s:structuredClone(s),revision:0}),save:async()=>{saves++;}},jira:{needsConsent:()=>false}};
    try{
      const handle=await syntheticResolver();
      const result=await handle({context:{accountId:'frontend'},payload:{workspace:s.id,op:'reassess',id:obligation,reason:'Proceed'}});
      assert.equal(result.ok,false,`pending=${pending}`);assert.equal(saves,0);
    }finally{delete globalThis.decifoldP0;}
  }
});
