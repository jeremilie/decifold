import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspace,mutate} from '../src/domain.ts';
import {portalCommand} from '../src/portals.ts';
import {updateMemberAccess} from '../src/member-access.ts';
import {attention,decisionDetail,decisionImpact,findDecision,issueContext,searchDecisions} from '../src/context.ts';
import {actions,caller,issueSummary,project} from '../src/assistant.ts';
import {seedLaunch} from './fixtures/launch.mjs';

const context=actor=>({actor,id:crypto.randomUUID(),now:'2026-12-05T00:00:00Z'});
const storeFor=s=>({list:async()=>({rows:[{id:s.id,title:s.title}]}),load:async(id,actor)=>{
  if(id!==s.id||!Object.hasOwn(s.members,actor))throw new Error('unexpected load');return {s,revision:1};}});
const names=async id=>`Name of ${id}`;
const as=accountId=>({principal:{accountId}});

test('issue context names the implemented decision, its version, open proposals and reassessment', () => {
  const {s,ids}=seedLaunch();
  s.actions[ids.actions.landing].jira={id:'10042'};
  const [link,...rest]=issueContext(project(s,'Kevin'),'10042');
  assert.equal(rest.length,0);
  assert.equal(link.action.title,'Finalize landing page');
  assert.equal(link.implements.length,1);
  const decision=link.implements[0];
  assert.equal(decision.title,'Launch on January 15');
  assert.equal(decision.state,'ACTIVE');
  assert.equal(decision.version,1);
  assert.equal(decision.rationale,'Agreed at the launch kickoff.');
  assert.equal(decision.openProposals.length,1,'The drafted February proposal is reported');
  assert.deepEqual(issueContext(project(s,'Kevin'),'99999'),[],'Unlinked issues have no context');
  // Jira owns linked status; the cached state is never repeated.
  const detail=decisionDetail(project(s,'Kevin'),ids.decisions.launch);
  assert.equal(detail.implementedBy.find(a=>a.id===ids.actions.landing).state,'TRACKED_IN_JIRA');
});

test('impact uses structured relationships only and separates direct from indirect effects', () => {
  const {s,ids,act}=seedLaunch();
  act('edge',{kind:'RELATED_TO',from:ids.decisions.readiness,to:ids.decisions.budget,label:'informs'});
  const report=decisionImpact(project(s,'Kevin'),ids.decisions.readiness);
  assert.deepEqual(report.actions.map(a=>a.title).sort(),['Complete readiness review','Complete testing','Prepare support materials']);
  assert.ok(report.actions.every(a=>a.relation==='direct'));
  assert.equal(report.summary.decisions,0,'Informational links never count as impact');
  assert.equal(report.summary.dateRules,1);
  const marketing=decisionImpact(project(s,'Kevin'),ids.decisions.marketing);
  assert.equal(marketing.milestones[0].title,'Product launch milestone');
  assert.equal(marketing.milestones[0].relation,'indirect');
});

test('search ranks decisions by title and rationale; lookup resolves unique titles and lists ambiguous ones', () => {
  const {s}=seedLaunch();
  const view=project(s,'Kevin');
  assert.equal(searchDecisions([view],'budget')[0].title,'Marketing budget');
  assert.equal(searchDecisions([view],'revised readiness')[0].title,'Product readiness target');
  assert.deepEqual(searchDecisions([view],'  '),[]);
  assert.deepEqual(searchDecisions([view],'CANARY-PRIVATE-READINESS'),[],
    'A hyphenated identifier must not match an unrelated decision through its last word alone');
  assert.ok('found' in findDecision([view],'January'));
  const ambiguous=findDecision([view],'launch');
  assert.ok('candidates' in ambiguous&&ambiguous.candidates.length===2);
});

test('attention matches the Inbox: reviews awaiting the caller only', () => {
  const {s,ids,act}=seedLaunch();
  act('submit',{proposal:ids.launch});
  const maya=attention(project(s,'Maya'),'Maya');
  assert.deepEqual(maya.reviewsAwaitingYou.map(r=>r.decision),['Launch on January 15']);
  assert.equal(attention(project(s,'Alex'),'Alex').reviewsAwaitingYou.length,0);
});

/** Organization → Engineering (restricted) → Frontend; a Frontend-only member must learn nothing else. */
function organization() {
  const s=createWorkspace('Organization',context('admin'));
  const act=(op,input,actor='admin')=>mutate(s,op,input,context(actor));
  const portal=(op,input)=>portalCommand(s,op,input,context('admin'));
  for(const account of ['frontend','eng'])act('member',{account,role:'editor'});
  const engineering=portal('portal',{title:'Engineering division',members:['eng']});
  const frontend=portal('portal',{title:'Frontend',portal:engineering});
  const secret=portal('portal',{title:'Frontend security',portal:frontend,members:[]});
  const rootInit=act('initiative',{title:'Company plan'});
  const engInit=act('initiative',{title:'Engineering roadmap'});
  const feInit=act('initiative',{title:'Frontend roadmap'});
  const secretInit=act('initiative',{title:'Security review'});
  portal('portalPlace',{record:engInit,portal:engineering});
  portal('portalPlace',{record:feInit,portal:frontend});
  portal('portalPlace',{record:secretInit,portal:secret});
  const strategy=act('decision',{initiative:rootInit,title:'Company framework strategy'});
  const budget=act('decision',{initiative:engInit,title:'Engineering framework budget'});
  const framework=act('decision',{initiative:feInit,title:'Frontend framework'});
  const audit=act('decision',{initiative:secretInit,title:'Frontend framework audit'});
  const feAction=act('action',{initiative:feInit,title:'Migrate components'});
  const secretAction=act('action',{initiative:secretInit,title:'Patch audit finding'});
  const engAction=act('action',{initiative:engInit,title:'Provision servers'});
  act('edge',{kind:'IMPLEMENTS',from:feAction,to:framework});
  act('edge',{kind:'IMPLEMENTS',from:secretAction,to:audit});
  act('edge',{kind:'DEPENDS_ON',from:engAction,to:feAction});
  s.actions[feAction].jira={id:'201'};
  s.actions[secretAction].jira={id:'202'};
  updateMemberAccess(s,{account:'frontend',reason:'Team access',preset:'editor',scope:'portals',
    grants:[{portal:frontend,nested:true,level:'view'}]},context('admin'));
  return {s,ids:{strategy,budget,framework,audit,feAction,secretAction,engAction}};
}

test('a Portal-limited member sees only granted decisions in search, lookup, impact and issue context', () => {
  const {s,ids}=organization();
  const view=project(s,'frontend');
  assert.deepEqual(searchDecisions([view],'framework').map(d=>d.title),['Frontend framework'],
    'Organization canvas, restricted parent and restricted child decisions stay hidden');
  assert.ok('candidates' in findDecision([view],ids.budget),'Hidden identifiers do not resolve');
  assert.ok('candidates' in findDecision([view],'Frontend framework audit'));
  const impact=decisionImpact(view,ids.framework);
  assert.equal(impact.summary.actions,1);
  assert.equal(impact.actions[0].title,'Migrate components');
  assert.ok(!JSON.stringify(impact).includes('Provision servers'),'Hidden downstream work is not reported');
  assert.equal(issueContext(view,'201').length,1);
  assert.deepEqual(issueContext(view,'202'),[],'A linked issue in a restricted Portal reveals nothing');
  const admin=project(s,'admin');
  assert.equal(searchDecisions([admin],'framework').length,4);
});

test('Rovo actions take identity from the invocation context and never from inputs', async () => {
  const {s,ids}=organization();
  const deps={store:storeFor(s),names};
  const spoof=await actions.searchDecisions({query:'framework',accountId:'admin',principal:{accountId:'admin'}},as('frontend'),deps);
  assert.deepEqual(spoof.results.map(d=>d.title),['Frontend framework']);
  assert.match((await actions.searchDecisions({query:'framework'},{},deps)).error,/Sign in/);
  assert.throws(()=>caller({principal:{accountId:'bad id!'}}),/Invalid account/);
  const outsider=await actions.myAttention({},as('stranger'),{store:{list:async()=>({rows:[]}),load:async()=>{throw new Error('no');}},names});
  assert.match(outsider.error,/not a member/);
  const hidden=await actions.decisionDetails({decision:ids.audit},as('frontend'),deps);
  assert.ok(hidden.candidates&&!JSON.stringify(hidden).includes('audit'),'Hidden decisions are not described');
  const impact=await actions.decisionImpact({decision:'Frontend framework'},as('frontend'),deps);
  assert.equal(impact.decision.title,'Frontend framework');
  assert.match(impact.limits,/independent review/);
});

test('decision details replace account IDs with display names', async () => {
  const {s,ids}=seedLaunch();
  const detail=await actions.decisionDetails({decision:'Marketing budget'},as('Kevin'),{store:storeFor(s),names});
  assert.equal(detail.owner,'Name of Maya');
  assert.equal(detail.version,2);
  assert.ok(detail.implementedBy.every(a=>a.assignee.startsWith('Name of ')));
  assert.equal(detail.id,ids.decisions.budget);
});

test('issue summaries require Jira browse access to the issue and use its live key and status', async () => {
  const {s,ids}=organization();
  const deps={store:storeFor(s),names};
  const denied=await issueSummary('frontend','FE-1',{...deps,issue:async()=>null});
  assert.equal(denied.available,false);
  assert.ok(!('links' in denied));
  const shown=await issueSummary('frontend','FE-1',{...deps,issue:async()=>({id:'201',key:'FE-1',state:'IN_PROGRESS',updated:null})});
  assert.equal(shown.issue.key,'FE-1');
  assert.equal(shown.links[0].implements[0].title,'Frontend framework');
  const restricted=await issueSummary('frontend','SEC-9',{...deps,issue:async()=>({id:'202',key:'SEC-9',state:'NOT_STARTED',updated:null})});
  assert.deepEqual(restricted.links,[]);
  const viaRovo=await actions.issueDecisions({context:{jira:{issueKey:'FE-1'}},issueKey:'SEC-9'},as('frontend'),
    {...deps,issue:async key=>key==='FE-1'?{id:'201',key,state:'IN_PROGRESS',updated:null}:null});
  assert.equal(viaRovo.issue.key,'FE-1','The viewed issue from Rovo context wins over a typed key');
  assert.equal(ids.feAction.length,36);
});
