import {test} from 'node:test';
import assert from 'node:assert/strict';
import {syntheticResolver} from './fixtures/resolver.mjs';
import {createWorkspace,mutate,authorize,preview} from '../src/domain.ts';

test('workspace creation no longer accepts the retired demo mode',async()=>{
 let created=0;
 globalThis.decifoldP0={store:{create:async()=>{created++;}},jira:{canCreateWorkspace:async()=>true,needsConsent:()=>false}};
 try {
  const handle=await syntheticResolver();
  const reply=await handle({context:{accountId:'owner'},payload:{op:'createWorkspace',title:'Organization',demo:true}});
  assert.equal(reply.ok,false);
  assert.match(reply.message,/no longer available/);
  assert.equal(created,0);
 }finally{delete globalThis.decifoldP0;}
});

test('P0 resolver preserves trusted reviewer identity and uses a separate audit cursor',async()=>{
  const c=actor=>({actor,id:crypto.randomUUID(),now:'2027-01-01T00:00:00Z'});
  let workspace=createWorkspace('P0 workspace',c('author'));
  const act=(kind,input)=>mutate(workspace,kind,input,c('author'));
  act('member',{account:'reviewer',role:'editor'});
  act('member',{account:'viewer',role:'viewer'});
  const initiative=act('initiative',{title:'Release'});
  const decision=act('decision',{initiative,title:'Release plan'});
  const proposal=act('proposal',{decision,title:'Release plan',rationale:'Scope agreed',owner:'author',reviewers:['reviewer']});
  let revision=0;
  const lookedUp=[];
  globalThis.decifoldP0={
    store:{
      workspaceId:id=>id,
      load:async(id,actor)=>{
        assert.equal(id,workspace.id);
        authorize(workspace,actor);
        return {s:structuredClone(workspace),revision};
      },
      save:async(id,expected,before,next)=>{
        assert.equal(id,workspace.id);assert.equal(expected,revision);
        workspace=structuredClone(next);revision++;
      },
      auditPage:async(id,actor,before)=>{
        assert.equal(id,workspace.id);authorize(workspace,actor);
        return {rows:[],nextCursor:null,observedCursor:before};
      },
    },
    jira:{needsConsent:()=>false,memberDisplayName:async id=>{lookedUp.push(id);return id==='author'?'Project Author':null;}},
  };
  try {
    const handle=await syntheticResolver();
    const call=(accountId,op,input={})=>handle({
      context:{accountId},payload:{workspace:workspace.id,op,...input},
    });
    assert.equal((await call('author','submit',{proposal,expectedRevision:1})).ok,true);
    const report=(await call('reviewer','preview',{proposal})).value;
    const binding={proposal,expectedRevision:report.proposalRevision,
      expectedFingerprint:report.fingerprint,expectedReviewRound:report.reviewRound};
    assert.equal((await call('viewer','review',{...binding,outcome:'APPROVE',actor:'reviewer'})).ok,false);
    assert.equal((await call('author','review',{...binding,outcome:'APPROVE',actor:'reviewer'})).ok,false);
    assert.equal((await call('reviewer','review',{...binding,outcome:'APPROVE'})).ok,true);
    const applied=await call('author','apply',binding);
    assert.equal(applied.ok,true);
    assert.equal((await call('author','apply',binding)).value,applied.value);
    assert.equal(Object.keys(workspace.versions).length,1);
    assert.equal(workspace.versions[applied.value].number,1);
    assert.equal((await call('outsider','overview')).ok,false);
    assert.equal((await call('outsider','memberProfiles',{accounts:['author']})).ok,false);
    assert.equal((await call('viewer','memberProfiles',{accounts:Array(13).fill('author')})).ok,false);
    assert.equal((await call('viewer','memberProfiles',{accounts:[{}]})).ok,false);
    assert.deepEqual((await call('viewer','memberProfiles',{accounts:['author','reviewer','unrelated','author']})).value,
      {author:'Project Author',reviewer:null});
    assert.deepEqual(lookedUp,['author','reviewer']);
    const portal=(await call('author','portal',{title:'Restricted evidence',members:[]})).value;
    assert.ok(portal);
    const hidden=(await call('author','decision',{initiative,title:'Private portal decision',portal})).value;
    assert.ok(hidden);
    const projected=await call('reviewer','overview');
    assert.equal(projected.ok,true);
    assert.equal(projected.value.decisions[hidden],undefined);
    assert.equal(projected.value.collaboration.portals.nodes[portal],undefined);
    assert.equal((await call('reviewer','proposal',{decision:hidden,title:'Attempt',rationale:'Attempt',owner:'reviewer',reviewers:['author']})).ok,false);
    assert.equal((await call('reviewer','portalReference',{record:hidden})).ok,false);
    assert.equal((await call('author','portalShare',{record:hidden,members:['reviewer']})).ok,true);
    assert.equal((await call('reviewer','overview')).value.decisions[hidden].title,'Private portal decision');
    assert.equal((await call('reviewer','proposal',{decision:hidden,title:'Attempt',rationale:'Attempt',owner:'reviewer',reviewers:['author']})).ok,false);

    const reviewPortal=(await call('author','portal',{title:'Review area',members:['reviewer']})).value;
    const nested=(await call('author','portal',{portal:reviewPortal,title:'Nested review area'})).value;
    const portalDecision=(await call('author','decision',{initiative,title:'Portal decision',portal:nested})).value;
    const draft=await call('author','proposal',{decision:portalDecision,title:'Portal decision',
      rationale:'Published decision',owner:'author',reviewers:['reviewer']});
    assert.equal(draft.ok,true);
    const reviewProposal=draft.value;
    const reviewAndApply=async (proposal, revision=1)=>{
      assert.equal((await call('author','submit',{proposal,expectedRevision:revision})).ok,true);
      const preview=await call('reviewer','preview',{proposal});
      assert.equal(preview.ok,true);
      const {proposalRevision, fingerprint, reviewRound}=preview.value;
      const intent={proposal,expectedRevision:proposalRevision,expectedFingerprint:fingerprint,expectedReviewRound:reviewRound};
      assert.equal((await call('viewer','review',{...intent,outcome:'APPROVE'})).ok,false);
      assert.equal((await call('reviewer','apply',intent)).ok,false);
      assert.equal((await call('reviewer','review',{...intent,outcome:'APPROVE'})).ok,true);
      const published=await call('author','apply',intent);
      assert.equal(published.ok,true);
      return published.value;
    };
    const firstVersion=await reviewAndApply(reviewProposal);
    const update=(await call('author','proposal',{decision:portalDecision,title:'Portal decision',
      rationale:'Current published decision',owner:'author',reviewers:['reviewer']})).value;
    const head=await reviewAndApply(update);
    const privateDraft=(await call('author','proposal',{decision:portalDecision,title:'Private draft',
      rationale:'Future revision',owner:'author',reviewers:['reviewer']})).value;
    const invalidReviewers=(await call('author','proposal',{decision:portalDecision,title:'Other draft',
      rationale:'Requires portal access',owner:'author',reviewers:['viewer']})).value;
    assert.equal((await call('author','submit',{proposal:invalidReviewers,expectedRevision:1})).ok,false);
    assert.equal((await call('author','portalShare',{record:portalDecision,members:['viewer']})).ok,true);
    const shared=(await call('viewer','overview')).value;
    assert.equal(shared.decisions[portalDecision].head,head);
    assert.equal(shared.versions[head].content.rationale,'Current published decision');
    assert.equal(shared.versions[head].parent,null);
    assert.equal(shared.versions[head].publication,undefined);
    assert.equal(shared.versions[firstVersion],undefined);
    assert.equal(shared.proposals[privateDraft],undefined);
    assert.equal(shared.proposals[update],undefined);
    assert.equal(shared.graph.some(edge=>edge.from===privateDraft||edge.to===privateDraft),false);
    assert.equal((await call('author','portalShare',{record:portalDecision,members:[]})).ok,true);
    const revoked=(await call('viewer','overview')).value;
    assert.equal(revoked.decisions[portalDecision],undefined);
    assert.equal(revoked.versions[head],undefined);

    for(const op of ['meeting','updateMeeting','meetingFollowUp','draftMeeting'])
      assert.equal((await call('author',op,{initiative,title:'Retired workflow'})).ok,false);
    assert.equal((await call('viewer','initiativeAnalysis',{initiative})).ok,false);
    const accessible=(await call('reviewer','initiative',{title:'Reader planning'})).value;
    assert.equal((await call('reviewer','initiativeAnalysis',{initiative:accessible})).ok,true);
    assert.equal((await call('reviewer','auditPage')).ok,true);
    assert.equal((await call('reviewer','structuredRule',{initiative:accessible,kind:'REVIEWER_MIN',amount:2,
      severity:'ADVISORY',reason:'Independent initiative policy'})).ok,true);
    assert.equal((await call('viewer','structuredRule',{initiative:accessible,kind:'REVIEWER_MIN',amount:2,
      severity:'ADVISORY',reason:'Unauthorized policy'})).ok,false);


    const cursor=crypto.randomUUID();
    assert.equal((await call('author','auditPage',{before:cursor})).value.observedCursor,cursor);
    assert.equal((await call('viewer','auditPage',{before:1.5})).ok,false);
  } finally {
    delete globalThis.decifoldP0;
  }
});


test('batch Jira and user search recheck authorization after remote calls',async()=>{
  const c={actor:'admin',id:crypto.randomUUID(),now:'2027-01-01T00:00:00Z'};
  const s=createWorkspace('Access race',c);
  mutate(s,'member',{account:'reader',role:'editor'},{...c,id:crypto.randomUUID()});
  const initiative=mutate(s,'initiative',{title:'Delivery'},{...c,id:crypto.randomUUID()});
  const action=mutate(s,'action',{initiative,title:'Work',assignee:'reader'},{...c,id:crypto.randomUUID()});
  s.actions[action].jira={id:'10',key:'WORK-1'};
  const privatePortal='private-race';
  globalThis.decifoldP0={store:{workspaceId:id=>id,load:async(id,actor)=>{authorize(s,actor);return {s:structuredClone(s),revision:1};}},
    jira:{needsConsent:()=>false,issues:async()=>{
      s.collaboration.portals={nodes:{[privatePortal]:{id:privatePortal,title:'Restricted',owner:'admin',members:[]}},homes:{[action]:privatePortal},references:{},shares:{}};
      return new Map([['10',{id:'10',key:'WORK-1',state:'COMPLETED'}]]);
    },searchUsers:async()=>{s.members.admin='editor';return [{accountId:'found',displayName:'Found person'}];}}};
  try {
    const handle=await syntheticResolver();
    const batch=await handle({context:{accountId:'reader'},payload:{workspace:s.id,op:'jiraStatuses',actions:[action]}});
    assert.equal(batch.ok,false,'Revoked Portal access must block the remote result');
    const people=await handle({context:{accountId:'admin'},payload:{workspace:s.id,op:'userSearch',query:'person@example.invalid'}});
    assert.equal(people.ok,false,'Revoked administrator access must block the directory result');
  }finally{delete globalThis.decifoldP0;}
});


test('apply rechecks Portal eligibility of previously approved reviewers',async()=>{
  const ctx=actor=>({actor,id:crypto.randomUUID(),now:'2027-01-01T00:00:00Z'});
  const s=createWorkspace('Review eligibility',ctx('admin'));
  const act=(op,input,actor='admin')=>mutate(s,op,input,ctx(actor));
  act('member',{account:'reviewer',role:'editor'});
  const initiative=act('initiative',{title:'Delivery'});
  const decision=act('decision',{initiative,title:'Plan'});
  const proposal=act('proposal',{decision,title:'Plan',rationale:'Scoped',owner:'admin',reviewers:['reviewer']});
  act('submit',{proposal});act('review',{proposal,outcome:'APPROVE'},'reviewer');
  // Persisted legacy state or an access change outside the normal Portal mutation path.
  s.collaboration.portals={nodes:{restricted:{id:'restricted',title:'Private',owner:'admin',members:[]}},homes:{[decision]:'restricted'},references:{},shares:{}};
  const report=preview(s,proposal);let saves=0;
  globalThis.decifoldP0={store:{workspaceId:id=>id,load:async(id,actor)=>{authorize(s,actor);return {s:structuredClone(s),revision:1};},save:async(id,revision,before,next)=>{saves++;Object.assign(s,next);}},jira:{needsConsent:()=>false}};
  try{
    const handle=await syntheticResolver();
    const reply=await handle({context:{accountId:'admin'},payload:{workspace:s.id,op:'apply',proposal,expectedRevision:report.proposalRevision,expectedFingerprint:report.fingerprint,expectedReviewRound:report.reviewRound}});
    assert.equal(reply.ok,false);assert.match(reply.message,/reviewer.*access/i);assert.equal(saves,0);
    delete s.collaboration.portals.homes[decision];
    const payload={workspace:s.id,op:'apply',proposal,expectedRevision:report.proposalRevision,expectedFingerprint:report.fingerprint,expectedReviewRound:report.reviewRound};
    const first=await handle({context:{accountId:'admin'},payload});assert.equal(first.ok,true);
    s.collaboration.portals.homes[decision]='restricted';
    const retry=await handle({context:{accountId:'admin'},payload});
    assert.equal(retry.ok,true,'A completed publication remains idempotent after later access changes');assert.equal(retry.value,first.value);
    assert.equal(Object.keys(s.versions).length,1);
  }finally{delete globalThis.decifoldP0;}
});
