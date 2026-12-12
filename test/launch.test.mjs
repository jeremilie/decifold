import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedLaunch } from './fixtures/launch.mjs';
import { authorize, preview } from '../src/domain.ts';

test('launch fixture resolves the readiness conflict and marks previously linked actions', () => {
  const {s,ids,review,apply,draft,act}=seedLaunch();
  const before=preview(s,ids.launch);
  assert.equal(before.constraints[0].baseline,'FAIL');
  assert.equal(before.constraints[0].proposed,'PASS');
  assert.deepEqual(before.impact.find(row=>row.id===ids.milestone).path,
    [ids.decisions.launch,ids.actions.landing,ids.actions.campaign,ids.milestone]);
  assert.equal(s.versions[s.decisions[ids.decisions.launch].head].content.date,'2027-01-15');
  const competing=draft('launch',{date:'2027-02-04'});
  review(ids.launch);review(competing);
  const applied=apply(ids.launch);
  assert.equal(s.versions[applied].content.date,'2027-02-01');
  assert.equal(s.versions[s.versions[applied].parent].content.date,'2027-01-15');
  assert.throws(()=>apply(competing),/stale base/);
  const obligation=applied+':'+ids.actions.campaign;
  act('reassess',{id:obligation,reason:'Campaign timing reconsidered.'},'Sarah');
  assert.ok(s.obligations[obligation].resolved);
});
test('workspace membership does not follow Jira accounts across workspace boundaries', () => {
  const {s,act}=seedLaunch();
  assert.throws(()=>authorize(s,'other-tenant-user'),/Permission denied/);
  assert.throws(()=>authorize(s,'toString'),/Permission denied/);
  assert.throws(()=>act('member',{account:'Kevin',role:'remove'}),/last administrator/);
});
test('a new impact target invalidates review and leaves the approved version intact', () => {
  const {s,ids,act,review,apply}=seedLaunch();
  review(ids.launch);
  act('edge',{kind:'DEPENDS_ON',from:ids.actions.testing,to:ids.actions.campaign});
  assert.throws(()=>apply(ids.launch),/Impact changed/);
  assert.equal(s.versions[s.decisions[ids.decisions.launch].head].content.date,'2027-01-15');
});

test('published revisions preserve reviewed evidence and durable reassessment cursors', async () => {
  const {drainReassessment}=await import('../src/domain.ts');
  const {s,ids,review,apply}=seedLaunch();
  review(ids.launch);
  const version=apply(ids.launch);
  const evidence=s.versions[version].publication;
  assert.equal(evidence.report.constraints[0].baseline,'FAIL');
  assert.equal(evidence.report.constraints[0].proposed,'PASS');
  assert.equal(evidence.revision,s.proposals[ids.launch].revision);
  const expected=evidence.report.impact.filter(x=>x.reassessment).length;
  assert.equal(s.reassessmentWork[version].cursor,0);
  assert.equal(drainReassessment(s,version,1),1);
  assert.equal(s.reassessmentWork[version].cursor,1);
  const reloaded=JSON.parse(JSON.stringify(s));
  assert.equal(drainReassessment(reloaded,version),expected-1);
  assert.equal(drainReassessment(reloaded,version),0);
  assert.equal(Object.keys(reloaded.obligations).filter(x=>x.startsWith(version+':')).length,expected);
});

test('a changed relationship meaning invalidates approval for the same affected records', () => {
  const {s,ids,act,review,apply}=seedLaunch();
  act('edge',{kind:'BLOCKS',from:ids.actions.landing,to:ids.actions.campaign});
  review(ids.launch);
  const earlier=preview(s,ids.launch);
  const campaign=earlier.impact.find(row=>row.id===ids.actions.campaign);
  assert.equal(campaign.relations.at(-1),'BLOCKS');
  act('edge',{kind:'BLOCKS',from:ids.actions.landing,to:ids.actions.campaign,remove:true});
  const revised=preview(s,ids.launch);
  assert.deepEqual(revised.impact.map(row=>row.id),earlier.impact.map(row=>row.id));
  assert.equal(revised.impact.find(row=>row.id===ids.actions.campaign).relations.at(-1),'DEPENDS_ON');
  assert.equal(s.proposals[ids.launch].state,'DRAFT');
  assert.throws(()=>apply(ids.launch),/Impact changed/);
});
