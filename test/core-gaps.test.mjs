import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createWorkspace,mutate,preview} from '../src/domain.ts';
import {portalCommand,portalProjection} from '../src/portals.ts';
import {collaborationCommand} from '../src/collaboration.ts';
import {seedLaunch} from './fixtures/launch.mjs';

const context=(actor,now='2027-02-01T09:00:00.000Z')=>({actor,id:crypto.randomUUID(),now});
const inboxTypes=(s,user)=>(s.collaboration.inbox[user]??[]).map(item=>item.type);

function dependentWorkspace() {
  const s=createWorkspace('Org',context('admin'));
  const act=(op,input,actor='admin')=>mutate(s,op,input,context(actor));
  for(const account of ['owner-b','reviewer','informed','consulted'])act('member',{account,role:'editor'});
  const initiative=act('initiative',{title:'Finance'});
  const publish=(decision,content,author='admin')=>{
    const proposal=act('proposal',{decision,rationale:'Initial',owner:author,reviewers:['reviewer'],...content},author);
    act('submit',{proposal},author);act('review',{proposal,outcome:'APPROVE'},'reviewer');
    act('apply',{proposal,acknowledge:preview(s,proposal).fingerprint},author);return proposal;
  };
  const budget=act('decision',{initiative,title:'Budget ceiling'});
  publish(budget,{title:'Budget ceiling',budget:5000,currency:'USD'});
  const hiring=act('decision',{initiative,title:'Hire contractors'});
  publish(hiring,{title:'Hire contractors',dependencies:[budget]},'owner-b');
  return {s,act,publish,budget,hiring};
}

test('review outcomes require reasons and are recorded with round and revision',()=>{
  const {s,act,budget}=dependentWorkspace();
  const proposal=act('proposal',{decision:budget,title:'Budget ceiling',rationale:'Lower',owner:'admin',budget:4000,currency:'USD',reviewers:['reviewer']});
  act('submit',{proposal});
  for(const outcome of ['REJECT','CHANGES'])assert.throws(()=>act('review',{proposal,outcome},'reviewer'),/reason|requested change/);
  act('review',{proposal,outcome:'REJECT',reason:'Conflicts with the signed vendor contract.'},'reviewer');
  const entry=s.proposals[proposal].reviews.at(-1);
  assert.deepEqual([entry.outcome,entry.reason,entry.round,entry.revision],['REJECT','Conflicts with the signed vendor contract.',s.proposals[proposal].reviewRound,s.proposals[proposal].revision]);
  assert.ok(inboxTypes(s,'admin').includes('proposal rejected'),'The author learns of the rejection');
  assert.ok(!inboxTypes(s,'reviewer').includes('proposal rejected'),'The reviewer is not notified of their own action');
});

test('publishing returns affected open proposals to draft and notifies their people',()=>{
  const {s,act,review,draft,apply,ids}=seedLaunch();
  review(ids.launch);
  assert.equal(s.proposals[ids.launch].state,'APPROVED');
  // Readiness <= launch is a date rule in the launch proposal's reviewed impact.
  const readiness=draft('readiness',{date:'2027-01-28'});
  review(readiness);apply(readiness);
  const launch=s.proposals[ids.launch];
  assert.equal(launch.state,'DRAFT');
  assert.match(launch.approvalReset,/Upstream change: reviewed context changed/);
  assert.ok(inboxTypes(s,'Maya').includes('proposal reset'));
  assert.throws(()=>act('apply',{proposal:ids.launch}),/Independent approval|Upstream/);
});

test('sibling alternatives are flagged on publish and can be closed as not selected with a reason',()=>{
  const {s,act,budget}=dependentWorkspace();
  const first=act('proposal',{decision:budget,title:'Budget ceiling',rationale:'A',owner:'admin',budget:4500,currency:'USD',alternative:'Option A',reviewers:['reviewer']});
  const second=act('proposal',{decision:budget,title:'Budget ceiling',rationale:'B',owner:'admin',budget:4000,currency:'USD',alternative:'Option B',reviewers:['reviewer']});
  act('submit',{proposal:first});act('submit',{proposal:second});
  act('review',{proposal:first,outcome:'APPROVE'},'reviewer');
  act('apply',{proposal:first,acknowledge:preview(s,first).fingerprint});
  const sibling=s.proposals[second];
  assert.equal(sibling.state,'DRAFT');
  assert.match(sibling.approvalReset,/alternative "Option A"/);
  assert.ok(inboxTypes(s,'reviewer').includes('alternative published'));
  assert.throws(()=>act('withdraw',{proposal:second,notSelected:true}),/not selected/);
  assert.throws(()=>act('withdraw',{proposal:second,notSelected:true,reason:'Too low'},'reviewer'),/Permission/);
  act('withdraw',{proposal:second,notSelected:true,reason:'Option A keeps hiring on schedule.'});
  assert.equal(sibling.state,'WITHDRAWN');
  assert.deepEqual([sibling.resolution.kind,sibling.resolution.reason,sibling.resolution.actor],['NOT_SELECTED','Option A keeps hiring on schedule.','admin']);
});

test('directly dependent decisions are scheduled for revalidation and RACI people are notified',()=>{
  const {s,act,publish,budget,hiring}=dependentWorkspace();
  collaborationCommand(s,'raci',{decision:budget,accountable:'admin',responsible:[],consulted:['consulted'],informed:['informed']},context('admin'));
  const proposal=act('proposal',{decision:budget,title:'Budget ceiling',rationale:'Lower',owner:'admin',budget:3000,currency:'USD',reviewers:['reviewer']});
  act('submit',{proposal});
  assert.ok(inboxTypes(s,'consulted').includes('consultation requested'));
  act('review',{proposal,outcome:'APPROVE'},'reviewer');
  const version=act('apply',{proposal,acknowledge:preview(s,proposal).fingerprint});
  const review=s.decisions[hiring].review;
  assert.equal(review.due,'2027-02-01');
  assert.equal(review.owner,'owner-b');
  assert.deepEqual(review.trigger,{decision:budget,version});
  assert.equal(review.notifiedFor,review.schedule,'Direct notification replaces the scheduled reminder');
  assert.ok(inboxTypes(s,'owner-b').includes('upstream decision changed'));
  assert.ok(inboxTypes(s,'informed').includes('decision published'));
  // An earlier existing due date is kept; marking reviewed clears the upstream marker.
  portalCommand(s,'decisionReview',{record:hiring,complete:true},context('owner-b'));
  assert.equal(s.decisions[hiring].review.due,null);
  assert.equal(s.decisions[hiring].review.trigger,undefined);
  void publish;
});

test('Portal owners manage name, membership and archive; access loss resets affected reviews',()=>{
  const s=createWorkspace('Org',context('admin'));
  const act=(op,input,actor='admin')=>mutate(s,op,input,context(actor));
  for(const account of ['owner','reviewer','outsider'])act('member',{account,role:'editor'});
  const portal=(op,input,actor='admin')=>portalCommand(s,op,input,context(actor));
  const team=portal('portal',{title:'Payments',members:['owner','reviewer']});
  portal('portalUpdate',{record:team,owner:'owner',reason:'Team lead change'});
  assert.equal(s.collaboration.portals.nodes[team].owner,'owner');
  assert.throws(()=>portal('portalUpdate',{record:team,title:'Hijack'},'outsider'),/unavailable/);
  assert.throws(()=>portal('portalUpdate',{record:team,title:'Hijack'},'reviewer'),/unavailable/);
  portal('portalUpdate',{record:team,title:'Payments platform'},'owner');
  assert.equal(s.collaboration.portals.nodes[team].title,'Payments platform');
  assert.throws(()=>portal('portalUpdate',{record:team,title:'Payments platform'},'owner'),/No Portal changes/);
  const initiative=act('initiative',{title:'Payments'});
  const decision=act('decision',{initiative,title:'Card provider'});
  portal('portalPlace',{record:decision,portal:team});
  const proposal=act('proposal',{decision,title:'Card provider',rationale:'Switch',owner:'owner',reviewers:['reviewer']},'owner');
  act('submit',{proposal},'owner');
  assert.throws(()=>portal('portalUpdate',{record:team,members:['owner']},'owner'),/reason/);
  assert.deepEqual(s.collaboration.portals.nodes[team].members,['owner','reviewer'],'A rejected update changes nothing');
  portal('portalUpdate',{record:team,members:['owner'],reason:'Reviewer moved teams'},'owner');
  assert.equal(s.proposals[proposal].state,'DRAFT');
  assert.match(s.proposals[proposal].approvalReset,/lost access/);
  assert.equal(portalProjection(s,'reviewer').decisions[decision],undefined);
  assert.throws(()=>portal('portalUpdate',{record:team,archived:true},'owner'),/Move records out/);
  portal('portalPlace',{record:decision});
  portal('portalUpdate',{record:team,archived:true},'owner');
  assert.equal(s.collaboration.portals.nodes[team].archived,true);
  assert.throws(()=>portal('portal',{title:'Child',portal:team},'owner'),/archived/);
  portal('portalUpdate',{record:team,archived:false},'owner');
  portal('portalUpdate',{record:team,members:null,reason:'Open to everyone'},'owner');
  assert.equal(s.collaboration.portals.nodes[team].members,undefined);
  assert.ok(s.audit.some(entry=>entry.target===team&&entry.action==='portal membership changed'&&entry.reason==='Reviewer moved teams'));
});

async function compileJira() {
  const output=await build({entryPoints:['src/jira.ts'],bundle:true,format:'esm',platform:'node',write:false,
    plugins:[{name:'synthetic-sdk',setup(builder){
      builder.onResolve({filter:/^@forge\//},args=>({path:args.path,namespace:'fixture'}));
      builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export class NeedsAuthenticationError extends Error {}
        export function route(parts,...values) {return parts.reduce((sum,value,index)=>sum+value+(values[index]??''),'');}
        export default {asUser:()=>({requestJira:(url,options)=>globalThis.syntheticJira(url,options)})};`}));
    }}]});
  return import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].text).toString('base64'));
}

test('batch Jira status is one caller-scoped search and omits issues the caller cannot see',async()=>{
  const jira=await compileJira();
  const calls=[];
  globalThis.syntheticJira=async(url,options)=>{
    calls.push(url);
    assert.equal(url,'/rest/api/3/search/jql');assert.equal(options.method,'POST');
    const body=JSON.parse(options.body);
    assert.equal(body.jql,'id in (10,11,12)');assert.deepEqual(body.fields,['status','updated']);
    return {ok:true,status:200,json:async()=>({isLast:true,issues:[
      {id:'10',key:'PAY-1',fields:{status:{statusCategory:{key:'done'}}}},
      {id:'11',key:'PAY-2',fields:{status:{statusCategory:{key:'indeterminate'}}}},
      {id:'99',key:'OTHER-1',fields:{status:{statusCategory:{key:'done'}}}},
    ]})};
  };
  try {
    const found=await jira.issues(['10','11','12','10']);
    assert.equal(calls.length,1);
    assert.deepEqual([...found.keys()].sort(),['10','11']);
    assert.equal(found.get('10').state,'COMPLETED');
    assert.equal(found.get('11').state,'IN_PROGRESS');
    await assert.rejects(jira.issues(['10) OR project = SECRET']),/issue IDs/);
  } finally {delete globalThis.syntheticJira;}
});

test('member lookup rejects a display name before contacting Jira',async()=>{
  const jira=await compileJira();
  globalThis.syntheticJira=async()=>assert.fail('Invalid lookup must not call Jira');
  try {
    await assert.rejects(jira.searchUsers('Taylor Reed'),/full Atlassian account email/);
  } finally {delete globalThis.syntheticJira;}
});

test('email selects only the exact visible account among duplicate names',async()=>{
  const jira=await compileJira();
  const person={accountType:'atlassian',active:true,displayName:'Taylor Reed'};
  let rows=[
    {...person,accountId:'same-name',emailAddress:'other@example.invalid'},
    {...person,accountId:'hidden-email'},
    {...person,accountId:'inactive',active:false,emailAddress:'taylor@example.invalid'},
    {...person,accountId:'target',emailAddress:'taylor@example.invalid'},
  ];
  globalThis.syntheticJira=async url=>({ok:true,status:200,json:async()=>
    url.includes('mypermissions')?{permissions:{USER_PICKER:{havePermission:true}}}:rows});
  try {
    assert.deepEqual(await jira.searchUsers('Taylor@Example.Invalid'),[{accountId:'target',displayName:'Taylor Reed'}]);
    rows=rows.filter(row=>row.accountId!=='target');
    assert.deepEqual(await jira.searchUsers('taylor@example.invalid'),[]);
    rows.push({...person,accountId:'first',emailAddress:'taylor@example.invalid'},
      {...person,accountId:'second',emailAddress:'taylor@example.invalid'});
    await assert.rejects(jira.searchUsers('taylor@example.invalid'),/more than one account/);
  } finally {delete globalThis.syntheticJira;}
});

test('name search discovers same-name accounts with hidden emails, and exact ID verifies one',async()=>{
  const jira=await compileJira();
  const first={accountId:'first',active:true,accountType:'atlassian',displayName:'Taylor Reed'};
  const second={...first,accountId:'712020:second'};
  let allowed=true;
  let profile=second;
  const calls=[];
  globalThis.syntheticJira=async url=>{
    calls.push(url);
    const data=url.includes('mypermissions')?{permissions:{USER_PICKER:{havePermission:allowed}}}:
      url.includes('/user/search?')?[first,second,{...first,accountId:'inactive',active:false},
        {...first,accountId:'app',accountType:'app'},{...first,accountId:'other',displayName:'Unrelated'}]:profile;
    return {ok:true,status:200,json:async()=>data};
  };
  try {
    assert.deepEqual(await jira.searchUsers('Reed Taylor','name'),[
      {accountId:'first',displayName:'Taylor Reed'},{accountId:'712020:second',displayName:'Taylor Reed'},
    ]);
    assert.deepEqual(await jira.searchUsers('taylor@example.invalid','email'),[]);
    assert.deepEqual(await jira.searchUsers(second.accountId,'accountId'),[{accountId:second.accountId,displayName:second.displayName}]);
    assert.match(calls.at(-1),/\/user\?accountId=/);
    profile=first;
    await assert.rejects(jira.searchUsers(second.accountId,'accountId'),/active Jira user/);
    profile={...second,active:false};
    await assert.rejects(jira.searchUsers(second.accountId,'accountId'),/active Jira user/);
    allowed=false;
    await assert.rejects(jira.searchUsers(second.accountId,'accountId'),/Browse users and groups/);
    assert.match(calls.at(-1),/mypermissions/);
  } finally {delete globalThis.syntheticJira;}
});

test('empty Jira search distinguishes missing browse permission from no eligible match',async()=>{
  const jira=await compileJira();
  let allowed=false;
  globalThis.syntheticJira=async url=>{
    if(url.startsWith('/rest/api/3/user/search?'))return {ok:true,status:200,json:async()=>[]};
    assert.equal(url,'/rest/api/3/mypermissions?permissions=USER_PICKER');
    return {ok:true,status:200,json:async()=>({permissions:{USER_PICKER:{havePermission:allowed}}})};
  };
  try {
    await assert.rejects(jira.searchUsers('fixture@example.invalid'),/Browse users and groups/);
    allowed=true;
    assert.deepEqual(await jira.searchUsers('fixture@example.invalid'),[]);
  } finally {delete globalThis.syntheticJira;}
});

// Integration boundary: propagation may touch decisions in a different restricted Portal.
test('upstream reset messages do not copy restricted decision titles into readable proposals',()=>{
  const {s,review,draft,apply,ids}=seedLaunch();
  review(ids.launch);
  const hidden=portalCommand(s,'portal',{title:'Private area',members:[]},context('Kevin'));
  portalCommand(s,'portalPlace',{record:ids.decisions.readiness,portal:hidden},context('Kevin'));
  const update=draft('readiness',{date:'2027-01-28'});review(update);apply(update);
  assert.equal(s.proposals[ids.launch].state,'DRAFT');
  const view=portalProjection(s,'Sarah');
  assert.equal(view.decisions[ids.decisions.readiness],undefined);
  assert.ok(!view.proposals[ids.launch].approvalReset.includes('Product readiness target'));
});

test('revalidation projections omit an inaccessible upstream trigger as a whole',()=>{
  const {s,act,budget,hiring}=dependentWorkspace();
  const hidden=portalCommand(s,'portal',{title:'Private finance',members:[]},context('admin'));
  portalCommand(s,'portalPlace',{record:budget,portal:hidden},context('admin'));
  const proposal=act('proposal',{decision:budget,title:'Budget ceiling',rationale:'Lower',owner:'admin',budget:3000,currency:'USD',reviewers:['reviewer']});
  act('submit',{proposal});act('review',{proposal,outcome:'APPROVE'},'reviewer');
  act('apply',{proposal,acknowledge:preview(s,proposal).fingerprint});
  const view=portalProjection(s,'owner-b');
  assert.equal(view.decisions[hiring].review.trigger,undefined);
  assert.ok(view.decisions[hiring].review.due);
});


test('revising a returned proposal preserves prior review reasons and provenance',()=>{
  const {s,act,budget}=dependentWorkspace();
  const proposal=act('proposal',{decision:budget,title:'Budget ceiling',rationale:'Adjust',owner:'admin',budget:4000,currency:'USD',reviewers:['reviewer']});
  act('submit',{proposal});act('review',{proposal,outcome:'CHANGES',reason:'Provide the contract evidence.'},'reviewer');
  const history=structuredClone(s.proposals[proposal].reviews);
  const old=s.proposals[proposal];
  act('editProposal',{proposal,...old.content,rationale:'Evidence supplied',reviewers:['reviewer']});
  assert.deepEqual(s.proposals[proposal].reviews,history,'Author revisions must retain review outcomes and reasons');
  act('submit',{proposal});act('review',{proposal,outcome:'APPROVE'},'reviewer');
  assert.equal(s.proposals[proposal].reviews.length,history.length+1);
  assert.equal(s.proposals[proposal].reviews[0].reason,'Provide the contract evidence.');
});


test('moving a decision or initiative into a restricted Portal invalidates unreadable approvals',()=>{
  for(const moveScope of ['decision','initiative']){
    const {s,act,budget}=dependentWorkspace();
    const proposal=act('proposal',{decision:budget,title:'Budget ceiling',rationale:'Adjust',owner:'admin',budget:4000,currency:'USD',reviewers:['reviewer']});
    act('submit',{proposal});act('review',{proposal,outcome:'APPROVE'},'reviewer');
    const target=portalCommand(s,'portal',{title:'Restricted finance',members:[]},context('admin'));
    portalCommand(s,'portalPlace',{record:moveScope==='decision'?budget:s.decisions[budget].initiative,portal:target},context('admin'));
    assert.equal(s.proposals[proposal].state,'DRAFT',moveScope+' move must require fresh review');
    assert.deepEqual(s.proposals[proposal].approved,[]);
    assert.equal(s.proposals[proposal].reviews[0].outcome,'APPROVE','Historical review remains an immutable fact');
  }
});

test('nested Portal ownership cannot transfer to a parent member without management access',()=>{
  const {s}=dependentWorkspace();
  const portal=(op,input)=>portalCommand(s,op,input,context('admin'));
  const parent=portal('portal',{title:'Parent',members:['reviewer']});
  const child=portal('portal',{title:'Child',portal:parent});
  assert.throws(()=>portal('portalUpdate',{record:child,owner:'reviewer',reason:'New lead'}),/parent Portal/);
  assert.equal(s.collaboration.portals.nodes[child].owner,'admin');
  portal('portalUpdate',{record:parent,owner:'reviewer',reason:'New lead'});
  portal('portalUpdate',{record:child,owner:'reviewer',reason:'New lead'});
  assert.equal(s.collaboration.portals.nodes[child].owner,'reviewer');
});
