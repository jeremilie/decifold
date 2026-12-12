import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspace,mutate} from '../src/domain.ts';
import {portalCommand,portalProjection} from '../src/portals.ts';
import {enqueueDecisionReviews} from '../src/decision-review.ts';
const c=actor=>({actor,id:crypto.randomUUID(),now:'2026-12-05T12:00:00Z'});
test('decision review scheduling validates dates, readable assignees, roles and Portal access',()=>{
 const s=createWorkspace('Company',c('owner'));mutate(s,'member',{account:'reader',role:'viewer'},c('owner'));
 const initiative=mutate(s,'initiative',{title:'Work'},c('owner'));
 const decision=mutate(s,'decision',{title:'Plan',initiative},c('owner'));
 const run=(data,actor='owner')=>portalCommand(s,'decisionReview',{record:decision,...data},c(actor));
 assert.throws(()=>run({due:'2026-02-30',owner:'owner'}),/date/);
 assert.throws(()=>run({due:'2026-12-06',owner:'unknown'}),/Member/);
 assert.throws(()=>run({due:'2026-12-06',owner:'reader'},'reader'),/Permission/);
 run({due:'2026-12-06',owner:'reader'});assert.equal(s.decisions[decision].review.due,'2026-12-06');
 assert.equal(enqueueDecisionReviews(s,'2026-12-05T23:59:00Z'),0);
 assert.equal(enqueueDecisionReviews(s,'2026-12-06T00:00:00Z'),1);
 assert.equal(enqueueDecisionReviews(s,'2026-12-06T12:00:00Z'),0);
 assert.equal(s.collaboration.inbox.reader.length,1);
 run({complete:true});assert.equal(s.decisions[decision].review.due,null);assert.ok(s.decisions[decision].review.reviewedAt);
 run({due:'2026-12-06',owner:'reader'});assert.equal(enqueueDecisionReviews(s,'2026-12-07T00:00:00Z'),1);
 const portal=portalCommand(s,'portal',{title:'Restricted',members:[]},c('owner'));
 portalCommand(s,'portalPlace',{record:decision,portal},c('owner'));
 assert.equal(portalProjection(s,'reader').collaboration.inbox.reader.length,0);
 assert.throws(()=>run({due:'2026-12-06',owner:'reader'}),/access/);
});


test('review scheduling preserves approval content and obeys initiative edit delegation',async()=>{
 const {seedLaunch}=await import('./fixtures/launch.mjs');
 const {s,ids,act}=seedLaunch();
 const before=structuredClone(s.versions);const proposal=structuredClone(s.proposals[ids.launch]);
 portalCommand(s,'decisionReview',{record:ids.decisions.launch,due:'2027-02-10',owner:'Maya'},c('Kevin'));
 assert.deepEqual(s.versions,before);assert.deepEqual(s.proposals[ids.launch],proposal);
 act('member',{account:'outside',role:'editor'});
 const initiative=s.decisions[ids.decisions.launch].initiative;
 act('initiativeGovernance',{id:initiative,editors:['Maya'],reviewers:['Maya'],minimum:1,reason:'Scope access'});
 assert.throws(()=>portalCommand(s,'decisionReview',{record:ids.decisions.launch,due:'2027-02-10',owner:'Maya'},c('outside')),/Initiative edit/);
});
