import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateStructuredRule } from '../src/collaboration.ts';
import { createWorkspace, graph, mutate, preview, visibleObligations } from '../src/domain.ts';

const ctx = actor => ({actor, now:'2027-01-01T12:00:00.000Z', id:crypto.randomUUID()});
function setup() {
  const s = createWorkspace('Launch', ctx('admin'));
  const act = (kind, input, actor = 'admin') => mutate(s, kind, input, ctx(actor));
  act('member',{account:'reviewer',role:'editor'});
  act('member',{account:'read',role:'viewer'});
  const initiative = act('initiative',{title:'Launch'});
  const meeting = act('meeting',{title:'Kickoff',initiative,notes:'Discussed the date'});
  const decision = act('decision',{title:'Launch date',initiative,meeting});
  const proposal = act('proposal',{decision,title:'Launch date',rationale:'Agreed at kickoff',date:'2027-01-15',owner:'admin',reviewers:['reviewer']});
  return {s,act,initiative,meeting,decision,proposal};
}
test('a draft can be previewed before an independent reviewer is assigned', () => {
  const {s,act,decision} = setup();
  const input={decision,title:'Launch date',rationale:'Draft pending reviewer assignment',owner:'admin'};
  const proposal=act('proposal',{...input,reviewers:[]});
  assert.equal(s.proposals[proposal].state,'DRAFT');
  assert.ok(preview(s,proposal).diff.length);
  assert.throws(()=>act('submit',{proposal}),/requires 1 designated reviewers/);
  assert.throws(()=>act('apply',{proposal}),/Independent approval is required/);
  assert.throws(()=>act('editProposal',{...input,proposal,reviewers:['admin']}),/independent/);
  act('editProposal',{...input,proposal,reviewers:['reviewer']});
  act('submit',{proposal});
  act('review',{proposal,outcome:'APPROVE'},'reviewer');
  assert.equal(s.versions[act('apply',{proposal})].number,1);
});
test('independent review publishes and replay returns the same version', () => {
  const {s,act,proposal,decision} = setup();
  act('submit',{proposal});
  assert.throws(()=>act('review',{proposal,outcome:'APPROVE'}), /designated/);
  assert.throws(()=>act('apply',{proposal},'read'), /permission/i);
  act('review',{proposal,outcome:'APPROVE'},'reviewer');
  assert.equal(s.decisions[decision].head,null);
  const version = act('apply',{proposal});
  assert.equal(act('apply',{proposal}),version);
  assert.equal(s.versions[version].number,1);
  assert.equal(Object.keys(s.versions).length,1);
});
test('stale competing changes cannot overwrite a published version', () => {
  const {s,act,proposal,decision} = setup();
  const approve = id => {act('submit',{proposal:id});act('review',{proposal:id,outcome:'APPROVE'},'reviewer');};
  approve(proposal); const first=act('apply',{proposal});
  const input={decision,title:'Launch date',rationale:'New evidence',owner:'admin',reviewers:['reviewer']};
  const a=act('proposal',{...input,date:'2027-02-01'});
  const b=act('proposal',{...input,date:'2027-02-03'});
  approve(a); approve(b); act('apply',{proposal:a});
  assert.throws(()=>act('apply',{proposal:b}), /stale/i);
  assert.equal(s.versions[first].content.date,'2027-01-15');
});
test('impact follows action dependencies and creates reassessment obligations', () => {
  const {s,act,proposal,decision,initiative} = setup();
  const a=act('action',{initiative,title:'Campaign'});
  const b=act('action',{initiative,title:'Landing page'});
  act('edge',{kind:'IMPLEMENTS',from:a,to:decision});
  act('edge',{kind:'DEPENDS_ON',from:b,to:a});
  assert.deepEqual(preview(s,proposal).impact.map(x=>x.id).sort(),[a,b].sort());
  assert.throws(()=>act('edge',{kind:'DEPENDS_ON',from:a,to:b}), /cycle/i);
  act('submit',{proposal});act('review',{proposal,outcome:'APPROVE'},'reviewer');
  act('apply',{proposal});
  assert.equal(Object.keys(visibleObligations(s)).length,2);
});
test('blocking date constraint can prevent publication', () => {
  const {s,act,proposal,decision,initiative} = setup();
  const other=act('decision',{initiative,title:'Readiness'});
  act('constraint',{left:decision,right:other,operator:'<=',severity:'BLOCKING',reason:'Readiness'});
  assert.equal(preview(s,proposal).constraints[0].proposed,'UNKNOWN');
  act('submit',{proposal});act('review',{proposal,outcome:'APPROVE'},'reviewer');
  assert.throws(()=>act('apply',{proposal}), /blocking/i);
});

test('restoring published content creates a fresh proposal, including evidence removal in the diff', () => {
  const {s,act,proposal,decision,meeting}=setup();
  const approve=id=>{act('submit',{proposal:id});act('review',{proposal:id,outcome:'APPROVE'},'reviewer');};
  approve(proposal);
  const first=act('apply',{proposal});
  const changed=act('proposal',{decision,title:'Changed title',rationale:'Updated evidence',owner:'admin',
    reviewers:['reviewer'],evidenceMeetings:[meeting],evidenceNote:'Approved extra context'});
  approve(changed);act('apply',{proposal:changed});
  const restore=act('restore',{version:first,rationale:'Restore first commitment',reviewers:['reviewer']});
  assert.equal(s.proposals[restore].state,'DRAFT');
  assert.equal(preview(s,restore).diff.find(change=>change.field==='evidenceNote').new,null);
  assert.throws(()=>act('apply',{proposal:restore}),/approval is required/i);
  approve(restore);
  assert.deepEqual(s.versions[act('apply',{proposal:restore})].content,s.versions[first].content);
});

test('context links connect different record types and initiatives without changing approved impact', () => {
  const {s,act,initiative,meeting,decision,proposal}=setup();
  const other=act('initiative',{title:'Customer rollout'});
  const milestone=act('milestone',{initiative:other,title:'Customer briefing'});
  const doc=act('document',{initiative:other,title:'Briefing notes',url:'https://example.com/briefing'});
  assert.throws(()=>act('document',{title:'Unsafe',url:'javascript:alert(1)'}),/HTTPS/);
  act('submit',{proposal});
  const fingerprint=preview(s,proposal).fingerprint;
  const id=act('edge',{kind:'RELATED_TO',from:decision,to:doc,label:'Background reading'});
  act('edge',{kind:'RELATED_TO',from:meeting,to:'reviewer'});
  act('edge',{kind:'RELATED_TO',from:'reviewer',to:milestone});
  act('edge',{kind:'RELATED_TO',from:milestone,to:meeting});
  assert.throws(()=>act('edge',{kind:'RELATED_TO',from:doc,to:decision}),/already exists/);
  assert.equal(act('edge',{id,kind:'RELATED_TO',from:doc,to:decision,label:'Briefing evidence'}),id);
  assert.equal(graph(s).filter(link=>link.id===id).length,1);
  assert.equal(graph(s).find(link=>link.id===id).label,'Briefing evidence');
  assert.equal(preview(s,proposal).fingerprint,fingerprint);
  assert.equal(s.proposals[proposal].state,'IN_REVIEW');
  assert.throws(()=>act('edge',{kind:'RELATED_TO',from:meeting,to:meeting}),/distinct/);
  assert.throws(()=>act('edge',{kind:'RELATED_TO',from:meeting,to:'outside'}),/unavailable/);
  assert.throws(()=>act('edge',{kind:'RELATED_TO',from:meeting,to:decision},'read'),/Permission/);
  act('edge',{id,remove:true});
  assert.ok(!graph(s).some(link=>link.id===id));
  const action=act('action',{initiative,title:'Follow up'});
  assert.throws(()=>act('edge',{kind:'CONTRIBUTES_TO',from:action,to:milestone}),/Unsupported relationship/);
});

test('meeting follow-up preserves the original notes and records an audit entry', () => {
  const {s,act,meeting}=setup();
  const original=s.meetings[meeting].notes;
  assert.throws(()=>act('meetingFollowUp',{id:meeting,notes:'Viewer text'},'read'),/Permission/);
  act('meetingFollowUp',{id:meeting,notes:'Add the agreed discussion context'});
  assert.equal(s.meetings[meeting].notes,original);
  assert.equal(s.meetings[meeting].followUps[0].notes,'Add the agreed discussion context');
  assert.equal(s.audit.at(-1).action,'meetingFollowUp');
});

test('contextual action edits preserve legacy fields and enforce permissions and Jira ownership',()=>{
  const {s,act,initiative}=setup();
  const id=act('action',{initiative,title:'Delivery',assignee:'reviewer',due:'2027-02-03'});
  assert.equal(s.actions[id].priority,undefined);
  const changes={id,title:'Delivery checklist',description:'Review roll-out readiness',start:'2027-02-01',priority:'HIGH',state:'IN_PROGRESS'};
  assert.throws(()=>act('updateAction',changes,'read'),/Permission/);
  assert.throws(()=>act('updateAction',{...changes,start:'2027-02-04'}),/on or before/);
  assert.throws(()=>act('updateAction',{...changes,priority:'OTHER'}),/Invalid action priority/);
  assert.equal(s.actions[id].title,'Delivery');
  act('updateAction',changes);
  assert.deepEqual([s.actions[id].assignee,s.actions[id].due,s.actions[id].priority,s.actions[id].description],
    ['reviewer','2027-02-03','HIGH','Review roll-out readiness']);
  act('updateAction',{id,due:'2027-02-06'});
  assert.equal(s.actions[id].state,'IN_PROGRESS');
  assert.equal(s.actions[id].assignee,'reviewer');
  s.actions[id].jira={id:'123'};
  assert.throws(()=>act('updateAction',{...changes,state:'COMPLETED'}),/Jira owns/);
  act('updateAction',{id,state:'UNKNOWN',start:'',description:'',priority:''});
  assert.equal(s.actions[id].state,'IN_PROGRESS');
  assert.equal(s.actions[id].start,undefined);
  assert.equal(s.audit.at(-1).target,id);
});

test('meeting metadata edits preserve notes, organizer, and follow-ups, and milestone rename preserves edges',()=>{
  const {s,act,initiative,meeting}=setup();
  act('meetingFollowUp',{id:meeting,notes:'Keep this context.'});
  const update={id:meeting,title:'Team kickoff',date:'2027-02-05',time:'10:00',timeZone:'UTC',participants:['reviewer']};
  assert.throws(()=>act('updateMeeting',update,'read'),/Permission/);
  assert.throws(()=>act('updateMeeting',{...update,participants:['outsider']}),/Permission/);
  act('updateMeeting',update);
  assert.equal(s.meetings[meeting].notes,'Discussed the date');
  assert.equal(s.meetings[meeting].organizer,'admin');
  assert.equal(s.meetings[meeting].followUps[0].notes,'Keep this context.');
  assert.equal(s.meetings[meeting].time,'10:00');
  const id=act('milestone',{initiative,title:'Launch day'});
  const relationship=act('edge',{kind:'RELATED_TO',from:meeting,to:id});
  assert.throws(()=>act('updateMilestone',{id,title:'New milestone'},'read'),/Permission/);
  act('updateMilestone',{id,title:'Revised milestone'});
  assert.equal(s.milestones[id].title,'Revised milestone');
  assert.ok(graph(s).some(edge=>edge.id===relationship));
});

test('editing a structured relationship replaces it atomically and invalidates changed impact', () => {
  const {s,act,decision,initiative,meeting,proposal}=setup();
  const action=act('action',{initiative,title:'Implement change'});
  const link=act('edge',{kind:'IMPLEMENTS',from:action,to:decision});
  act('submit',{proposal});
  assert.deepEqual(preview(s,proposal).impact.map(item=>item.id),[action]);
  assert.throws(()=>act('edge',{id:link,kind:'DEPENDS_ON',from:action,to:meeting}),/Reconnect/);
  assert.ok(s.edges[link]);
  const related=act('edge',{id:link,kind:'RELATED_TO',from:action,to:decision,label:'Background'});
  assert.equal(s.edges[link],undefined);
  assert.equal(graph(s).find(edge=>edge.id===related).label,'Background');
  assert.deepEqual(preview(s,proposal).impact,[]);
  assert.equal(s.proposals[proposal].state,'DRAFT');
});

test('mixed decision and action dependencies extend impact while labels preserve approval', () => {
  const {s,act,decision,initiative,meeting,proposal}=setup();
  const action=act('action',{initiative,title:'Brief delivery'});
  const next=act('decision',{initiative,title:'Start delivery'});
  const other=act('initiative',{title:'Other initiative'});
  const distant=act('action',{initiative:other,title:'Other work'});
  const depends=act('edge',{kind:'DEPENDS_ON',from:action,to:decision,label:'Release gate'});
  act('edge',{kind:'BLOCKS',from:action,to:next});
  const initial=preview(s,proposal);
  assert.deepEqual(initial.impact.find(item=>item.id===action).path,[decision,action]);
  assert.deepEqual(initial.impact.find(item=>item.id===next).relations,['DEPENDS_ON','BLOCKS']);
  assert.throws(()=>act('edge',{kind:'BLOCKS',from:next,to:action}),/cycle/);
  assert.throws(()=>act('edge',{kind:'DEPENDS_ON',from:decision,to:next}),/proposal/);
  assert.throws(()=>act('edge',{kind:'BLOCKS',from:meeting,to:action}),/relationship/);
  const cross=act('edge',{kind:'DEPENDS_ON',from:distant,to:decision});
  assert.deepEqual(preview(s,proposal).impact.find(hit=>hit.id===distant).path,[decision,distant]);
  act('edge',{id:cross,remove:true});
  act('submit',{proposal});
  act('review',{proposal,outcome:'APPROVE'},'reviewer');
  assert.equal(act('edge',{id:depends,kind:'DEPENDS_ON',from:action,to:decision,label:'Validated release gate'}),depends);
  assert.equal(act('edge',{kind:'DEPENDS_ON',from:action,to:decision}),depends);
  assert.equal(graph(s).find(edge=>edge.id===depends).label,'Validated release gate');
  assert.equal(preview(s,proposal).fingerprint,initial.fingerprint);
  assert.equal(s.proposals[proposal].state,'APPROVED');
  assert.throws(()=>act('edge',{id:depends,remove:true},'read'),/Permission/);
  act('edge',{id:depends,remove:true});
  assert.equal(s.proposals[proposal].state,'DRAFT');
});

test('older notes, structured keys, and proposal-managed relationships remain readable', () => {
  const {s,act,decision,initiative,meeting,proposal}=setup();
  const action=act('action',{initiative,title:'Legacy work'});
  const id=`IMPLEMENTS:${action}:${decision}`;
  s.edges[id]={kind:'IMPLEMENTS',from:action,to:decision};
  const doc=act('document',{initiative,title:'Reference index'});
  assert.deepEqual(graph(s).find(edge=>edge.id===id),{kind:'IMPLEMENTS',from:action,to:decision,id});
  assert.ok(graph(s).some(edge=>edge.kind==='PROPOSES'&&edge.from===proposal&&edge.to===decision&&!edge.id));
  assert.ok(graph(s).some(edge=>edge.kind==='BELONGS_TO'&&edge.from===doc&&edge.to===initiative&&!edge.id));
  assert.ok(graph(s).some(edge=>edge.kind==='DECIDED_IN'&&edge.from===decision&&edge.to===meeting&&!edge.id));
  assert.throws(()=>act('edge',{id:'PROPOSES:'+proposal+':'+decision,remove:true}),/Relationship unavailable/);
});

test('initiative maintainers delegate writes and independent reviewers without expanding workspace roles',()=>{
  const {s,act,initiative,decision}=setup();
  act('member',{account:'second',role:'editor'});
  act('member',{account:'outsider',role:'editor'});
  const other=act('initiative',{title:'Other business unit'});
  const remote=act('action',{title:'Remote work',initiative:other});
  act('initiativeGovernance',{id:initiative,editors:['reviewer','second'],maintainers:['reviewer'],
    reviewers:['reviewer','second'],minimum:1,reason:'Delegate delivery'});
  assert.throws(()=>act('decision',{initiative,title:'Unauthorized'},'outsider'),/Initiative edit/);
  assert.throws(()=>act('initiativeGovernance',{id:initiative,reason:'Unauthorized'},'second'),/governance/);
  assert.throws(()=>act('edge',{kind:'RELATED_TO',from:remote,to:decision},'outsider'),/Initiative edit/);
  const edge=act('edge',{kind:'DEPENDS_ON',from:remote,to:decision},'reviewer');
  assert.throws(()=>act('edge',{id:edge,remove:true},'outsider'),/Initiative edit/);
  const draft=act('proposal',{decision,title:'Publish launch',owner:'reviewer',rationale:'Confirm timing'},'reviewer');
  assert.deepEqual(s.proposals[draft].reviewers,['second']);
  act('submit',{proposal:draft},'reviewer');
  assert.throws(()=>act('review',{proposal:draft,outcome:'APPROVE'},'reviewer'),/independent/);
  act('review',{proposal:draft,outcome:'APPROVE'},'second');
  act('initiativeGovernance',{id:initiative,editors:['reviewer','second'],maintainers:['reviewer'],
    reviewers:['second'],minimum:2,reason:'Raise review threshold'},'reviewer');
  assert.equal(s.proposals[draft].state,'DRAFT');
  assert.deepEqual(s.proposals[draft].approved,[]);
  assert.throws(()=>act('submit',{proposal:draft},'reviewer'),/requires 2/);
  act('member',{account:'second',role:'viewer'});
  act('member',{account:'second',role:'editor'});
  assert.throws(()=>act('decision',{initiative,title:'Prior grant revoked'},'second'),/Initiative edit/);
});

test('downstream Decision Checks block cross-initiative publication with explainable evidence',()=>{
  const {s,act,decision,proposal}=setup();
  const downstream=act('initiative',{title:'Delivery'});
  const action=act('action',{initiative:downstream,title:'Required delivery work'});
  act('edge',{kind:'DEPENDS_ON',from:action,to:decision});
  act('submit',{proposal});
  act('review',{proposal,outcome:'APPROVE'},'reviewer');
  const check=updateStructuredRule(s,{initiative:downstream,kind:'COMPLETION_REQUIRED',targetAction:action,
    severity:'BLOCKING',reason:'Delivery evidence'},ctx('admin'));
  assert.equal(s.proposals[proposal].state,'DRAFT');
  const result=preview(s,proposal).structured.find(result=>result.id===check);
  assert.equal(result.proposed.outcome,'FAIL');
  assert.ok(result.proposed.evidence.reason);
  act('submit',{proposal});
  act('review',{proposal,outcome:'APPROVE'},'reviewer');
  assert.throws(()=>act('apply',{proposal}),/blocking structured rule/);
});
