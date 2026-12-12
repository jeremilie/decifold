import {test} from 'node:test';
import assert from 'node:assert/strict';
import {authorize,mutate,preview,visibleObligations,drainReassessment} from '../src/domain.ts';
import {buildSample,samplePeople,sampleTemplate} from '../src/sample.ts';
import {portalAccess} from '../src/portals.ts';
import {searchDecisions,decisionDetail} from '../src/context.ts';
import {project} from '../src/assistant.ts';
import {syntheticResolver} from './fixtures/resolver.mjs';

const judge='judge-account-1';
const ctx=actor=>({actor,id:crypto.randomUUID(),now:'2026-12-07T12:00:00.000Z'});

test('the sample is labelled fictional and its only audit entry is the real creation', () => {
  const s=buildSample(judge,'2026-12-07T12:00:00.000Z');
  assert.match(s.title,/\(sample\)/);
  assert.deepEqual(s.members[judge],'admin');
  for(const [id,name] of Object.entries(samplePeople)) {
    assert.match(name,/\(sample\)$/,'Every fictional person is labelled');
    assert.equal(s.members[id],'editor');
  }
  assert.equal(s.audit.length,1);
  assert.equal(s.audit[0].actor,judge);
  assert.equal(s.audit[0].action,'sample workspace created');
  assert.match(s.audit[0].reason,/not real accounts/);
  assert.equal(s.collaboration.sample.template,sampleTemplate);
  assert.deepEqual(Object.values(s.collaboration.inbox).flat(),[],'No seeded notifications');
  assert.equal(Object.keys(s.collaboration.portals.nodes).length,4);
});

test('seeded history obeys independent review: no author approves their own work and the creator approved nothing', () => {
  const s=buildSample(judge);
  const published=Object.values(s.versions);
  assert.equal(published.length,6);
  for(const version of published) {
    const proposal=s.proposals[version.proposal];
    assert.ok(version.reviewers.length>=1);
    assert.ok(!version.reviewers.includes(proposal.author),'Approver differs from author');
    assert.ok(!version.reviewers.includes(judge),'The real person is never shown approving seeded history');
    assert.ok(proposal.reviews.every(review=>review.actor!==proposal.author&&proposal.reviewers.includes(review.actor)));
  }
  const closed=Object.values(s.proposals).filter(p=>p.resolution?.kind==='NOT_SELECTED');
  assert.equal(closed.length,1);
  assert.equal(Object.values(s.proposals).filter(p=>p.state==='DRAFT').length,1);
  const decision=decisionDetail(project(s,judge),s.collaboration.sample.tour.decision);
  assert.equal(decision.version,2);
  assert.equal(decision.consideredAlternatives.length,1);
  assert.equal(decision.implementedBy.length,3);
  assert.ok(searchDecisions([project(s,judge)],'budget')[0].title.includes('budget'));
});

test('one person can genuinely review, approve and publish the tour proposal, which triggers reassessment', () => {
  const s=buildSample(judge);
  const {proposal}=s.collaboration.sample.tour;
  const p=s.proposals[proposal];
  assert.equal(p.state,'IN_REVIEW');
  assert.equal(p.author,'sample-maya');
  assert.deepEqual(p.reviewers,[judge]);
  mutate(s,'review',{proposal,outcome:'APPROVE'},ctx(judge));
  assert.equal(s.proposals[proposal].state,'APPROVED');
  const report=preview(s,proposal);
  assert.ok(report.impact.length>=3,'Impact includes the implementing work and milestone');
  mutate(s,'apply',{proposal,acknowledge:report.fingerprint},ctx(judge));
  assert.equal(s.proposals[proposal].state,'APPLIED');
  const version=Object.values(s.versions).find(v=>v.proposal===proposal);
  assert.equal(version.number,3);
  assert.deepEqual(version.reviewers,[judge]);
  for(const id of Object.keys(s.reassessmentWork))drainReassessment(s,id,100);
  assert.ok(Object.values(visibleObligations(s)).length>=3,'Linked actions are asked to reassess');
  assert.equal(s.audit[0].action,'sample workspace created');
  assert.ok(s.audit.slice(1).every(row=>row.actor===judge),'Only the real person\u2019s own actions are added to history');
});

test('a proposal by the single person waits for an independent reviewer and cannot be self-approved', () => {
  const s=buildSample(judge);
  const {budget}=s.collaboration.sample.tour;
  const mine=mutate(s,'proposal',{decision:budget,title:'Spring campaign budget',owner:'sample-priya',budget:15_000_000,currency:'USD',
    rationale:'Try a smaller budget.'},ctx(judge));
  assert.ok(!s.proposals[mine].reviewers.includes(judge),'Default reviewers are independent of the author');
  mutate(s,'submit',{proposal:mine},ctx(judge));
  assert.throws(()=>mutate(s,'review',{proposal:mine,outcome:'APPROVE'},ctx(judge)),/independent reviewer/);
  assert.throws(()=>mutate(s,'apply',{proposal:mine,acknowledge:preview(s,mine).fingerprint},ctx(judge)),/Independent approval is required/);
  assert.throws(()=>mutate(s,'proposal',{decision:budget,reviewers:[judge],title:'x',owner:judge,rationale:'x'},ctx(judge)),/independent/);
});

test('the Finance Portal is restricted and the creator can see it as administrator', () => {
  const s=buildSample(judge);
  const finance=Object.values(s.collaboration.portals.nodes).find(node=>node.title==='Finance');
  assert.deepEqual(finance.members.sort(),[judge,'sample-priya'].sort());
  assert.equal(portalAccess(s,judge,finance.id),true);
  assert.equal(portalAccess(s,'sample-sam',finance.id),false);
});

test('the resolver opens one personal sample per account, keeps it personal and names fictional people without Jira', async () => {
  let stored=null,revision=0,builds=0,verified=[],looked=[];
  const markers=new Map();
  globalThis.decifoldP0={
    store:{
      workspaceId:id=>id,
      createSample:async(actor,build)=>{
        if(markers.has(actor))return {id:markers.get(actor),created:false};
        builds++;stored=build();markers.set(actor,stored.id);return {id:stored.id,created:true};
      },
      load:async(_id,actor)=>{authorize(stored,actor);return {s:structuredClone(stored),revision};},
      save:async(_id,expected,_before,next)=>{assert.equal(expected,revision);stored=structuredClone(next);revision++;},
    },
    jira:{needsConsent:()=>false,verifyMember:async id=>{verified.push(id);},memberDisplayName:async id=>{looked.push(id);return 'Real person';}},
  };
  try {
    const handle=await syntheticResolver();
    const call=(accountId,op,input={})=>handle({context:{accountId},payload:{op,...input}});
    const first=await call(judge,'createSampleWorkspace',{demo:true,actor:'someone-else'});
    assert.equal(first.ok,true);
    assert.equal(first.value.created,true);
    assert.equal(stored.members[judge],'admin','The caller from Forge context owns the sample, not a payload field');
    assert.equal(Object.hasOwn(stored.members,'someone-else'),false);
    const again=await call(judge,'createSampleWorkspace');
    assert.deepEqual(again.value,{id:first.value.id,created:false});
    assert.equal(builds,1);
    const inWorkspace=(op,input)=>call(judge,op,{workspace:stored.id,...input});
    const names=await inWorkspace('memberProfiles',{accounts:['sample-maya',judge]});
    assert.equal(names.value['sample-maya'],'Maya Chen (sample)');
    assert.deepEqual(looked,[judge],'Fictional people are never looked up in Jira');
    const invite=await inWorkspace('member',{account:'557058:real-colleague',role:'editor'});
    assert.match(invite.message,/personal sandboxes/);
    assert.match((await inWorkspace('memberAccess',{account:'557058:real-colleague',preset:'editor',scope:'workspace',grants:[],reason:'x'})).message,/personal sandboxes/);
    const review=await inWorkspace('review',{proposal:stored.collaboration.sample.tour.proposal,outcome:'APPROVE',
      expectedRevision:stored.proposals[stored.collaboration.sample.tour.proposal].revision,
      expectedFingerprint:stored.proposals[stored.collaboration.sample.tour.proposal].fingerprint,
      expectedReviewRound:stored.proposals[stored.collaboration.sample.tour.proposal].reviewRound});
    assert.equal(review.ok,true,review.message);
    assert.equal(stored.audit.at(-1).actor,judge,'The real review is audited as the real person');
    assert.equal((await inWorkspace('member',{account:'sample-lena',role:'viewer'})).ok,true,'Fictional roles can change without Jira verification');
    assert.deepEqual(verified,[]);
    const asMaya=await call('sample-maya','overview',{workspace:stored.id});
    assert.equal(asMaya.ok,true,'Fictional IDs are ordinary members; no one can sign in as them in Atlassian');
  } finally {
    delete globalThis.decifoldP0;
  }
});

test('stored property order does not change a submitted review fingerprint',()=>{
  const original=buildSample(judge);
  const reorder=value=>Array.isArray(value)?value.map(reorder):
    value&&typeof value==='object'?Object.fromEntries(Object.entries(value).reverse().map(([key,item])=>[key,reorder(item)])):value;
  const loaded=reorder(original);
  const proposal=original.collaboration.sample.tour.proposal;
  assert.equal(preview(loaded,proposal).fingerprint,original.proposals[proposal].fingerprint);
});
