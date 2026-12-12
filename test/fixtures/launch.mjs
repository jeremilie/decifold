import { randomUUID } from 'node:crypto';
import { createWorkspace, mutate, preview, graph } from '../../src/domain.ts';

export function seedLaunch() {
  const context = actor => ({actor,id:randomUUID(),now:'2027-01-03T12:00:00.000Z'});
  const s=createWorkspace('Product Launch Initiative',context('Kevin'));
  const act=(kind,data,actor='Kevin')=>mutate(s,kind,data,context(actor));
  for(const actor of ['Maya','Alex','Sarah'])act('member',{account:actor,role:'editor'});
  const initiative=act('initiative',{title:'Product Launch'});
  const meeting=act('meeting',{initiative,title:'Launch kickoff',date:'2027-01-03',
    notes:'Agree the launch date, marketing budget, readiness target, and marketing preparation.'});
  const followup=act('meeting',{initiative,title:'Launch follow-up',date:'2027-01-07',follows:meeting,
    notes:'Review the revised marketing budget and updated readiness target.'});
  const decisions={};
  const snapshots={};
  const draft=(id,changes={})=>act('proposal',{decision:decisions[id],...snapshots[id],...changes});
  const review=id=>{act('submit',{proposal:id});act('review',{proposal:id,outcome:'APPROVE'},'Maya');};
  const apply=id=>act('apply',{proposal:id,acknowledge:preview(s,id).fingerprint});
  for(const [key,title,owner,content] of [
    ['launch','Launch on January 15','Kevin',{date:'2027-01-15'}],
    ['budget','Marketing budget','Maya',{budget:2_000_000,currency:'USD'}],
    ['readiness','Product readiness target','Alex',{date:'2027-01-10'}],
    ['marketing','Marketing preparation before launch','Sarah',{}],
  ]){
    decisions[key]=act('decision',{initiative,meeting,title});
    snapshots[key]={title,owner,rationale:'Agreed at the launch kickoff.',reviewers:['Maya'],...content};
    const id=draft(key);review(id);apply(id);
  }
  const actions={};
  for(const [key,title,decision,assignee] of [
    ['campaign','Prepare campaign','marketing','Sarah'],
    ['testing','Complete testing','readiness','Alex'],
    ['landing','Finalize landing page','launch','Kevin'],
    ['expenses','Approve advertising expenses','budget','Maya'],
    ['support','Prepare support materials','readiness','Alex'],
    ['check','Complete readiness review','readiness','Alex'],
  ]){
    actions[key]=act('action',{initiative,title,assignee});
    act('edge',{kind:'IMPLEMENTS',from:actions[key],to:decisions[decision]});
  }
  act('edge',{kind:'DEPENDS_ON',from:actions.campaign,to:actions.landing});
  const milestone=act('milestone',{initiative,title:'Product launch milestone'});
  act('edge',{kind:'CONTRIBUTES_TO',from:actions.campaign,to:milestone});
  act('constraint',{left:decisions.readiness,right:decisions.launch,operator:'<=',severity:'ADVISORY',
    reason:'Readiness must precede launch.'});
  const budget=draft('budget',{budget:1_200_000,evidenceMeetings:[followup],rationale:'Follow-up meeting proposed an updated budget.'});
  const readiness=draft('readiness',{date:'2027-01-25',evidenceMeetings:[followup],rationale:'Follow-up meeting proposed a revised readiness target.'});
  review(budget);apply(budget);review(readiness);apply(readiness);
  const launch=draft('launch',{title:'Launch on February 1',date:'2027-02-01',evidenceMeetings:[followup],rationale:'Align launch with the revised readiness date.'});
  return {s,act,review,apply,draft,graph:()=>graph(s),ids:{meeting,followup,launch,decisions,actions,milestone}};
}
