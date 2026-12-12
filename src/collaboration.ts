import { canManageInitiative } from './governance';
import { account, authorize, authorizeInitiative, preview, DomainError, entry, string, type Context, type Workspace } from './domain';
import type { GeneralRule } from './analysis';

export type InboxItem={id:string;type:string;target:string;at:string;read?:boolean};
type Comment={id:string;actor:string;text:string;at:string};
type Raci={responsible:string[];accountable:string;consulted:string[];informed:string[]};
export type RuleRecord={id:string;initiative:string;severity:'BLOCKING'|'ADVISORY';revision:number;enabled:boolean; rule:GeneralRule};
export type Collaboration={
  retiredRecords?:string[];
  portals?:import('./portals').PortalData;
  policy:{minimum:number; revision:number};
  comments:Record<string,Comment[]>;
  inbox:Record<string,InboxItem[]>;
  // Retired: departments are kept read-only as history. Portals are the organizational structure.
  departments:Record<string,{id:string;title:string;members:string[]}>;
  // Per-member role preset, optional capability narrowing and Portal grants (ADR-0005).
  access?:Record<string,import('./access').AccessProfile>;
  raci:Record<string,Raci>;
  rules:Record<string,RuleRecord>;
  outcomes:Record<string,{status:'MET'|'NOT_MET'|'UNKNOWN';measure:string;evidence:string;recordedAt:string}>;
  documents?:Record<string,{id:string;title:string;initiative?:string;url?:string;archived?:boolean}>;
  sources:Record<string,{id:string;meeting:string;pageId:string;version:number|null;attachedBy?:string;attachedAt?:string}>;
  // Present only on an optional fictional sample workspace (ADR-0007).
  sample?:import('./sample').SampleInfo;
};
export function emptyCollaboration():Collaboration {
  return {policy:{minimum:1,revision:0},comments:{},inbox:{},departments:{},raci:{},rules:{},outcomes:{},sources:{}};
}
export function notify(s:Workspace,recipients:string[],c:Context,type:string,target:string) {
  for(const user of new Set(recipients)) {
    if(user===c.actor||!Object.hasOwn(s.members,user))continue;
    const items=s.collaboration.inbox[user]??=[];
    items.push({id:`${c.id}:${type}:${target}`,type,target,at:c.now});
    if(items.length>40)items.splice(0,items.length-40);
  }
}
function members(s:Workspace,value:unknown):string[] {
  if(!Array.isArray(value)||value.length>12)throw new DomainError('Choose up to 12 workspace members.');
  const ids=[...new Set(value.map(account))].sort();
  for(const id of ids)authorize(s,id);
  return ids;
}
export function collaborationCommand(s:Workspace,op:string,input:Record<string,unknown>,c:Context):string|undefined {
  const data=s.collaboration;
  let target=c.id;
  let reason:string|undefined;
  switch(op) {
    case 'comment': {
      authorize(s,c.actor,'editor');
      const proposal=entry(s.proposals,input.proposal,'Proposal');
      authorizeInitiative(s,c.actor,s.decisions[proposal.decision]?.initiative);
      target=proposal.id;
      const comments=data.comments[target]??=[];
      if(comments.length>=80)throw new DomainError('This discussion has reached its message limit.');
      comments.push({id:c.id,actor:c.actor,text:string(input.text,'comment',1500),at:c.now});
      notify(s,[proposal.author,...proposal.reviewers],c,'proposal discussion',target);
      break;
    }
    case 'readInbox': {
      authorize(s,c.actor);
      const id=string(input.id,'notification');
      const item=data.inbox[c.actor]?.find(row=>row.id===id);
      if(!item)throw new DomainError('Notification unavailable.');
      item.read=true;
      return id;
    }
    case 'department':
      throw new DomainError('Departments have been retired. Use Portals to organize teams and access.');
    case 'raci': {
      authorize(s,c.actor,'editor');
      const decision=entry(s.decisions,input.decision,'Decision');
      authorizeInitiative(s,c.actor,decision.initiative);
      if(decision.archived||decision.supersededBy)throw new DomainError('This decision is no longer active.');
      const accountable=account(input.accountable);
      authorize(s,accountable);
      target=decision.id;
      data.raci[target]={accountable,responsible:members(s,input.responsible),consulted:members(s,input.consulted),
        informed:members(s,input.informed)};
      break;
    }
    case 'outcome': {
      authorize(s,c.actor,'editor');
      const initiative=entry(s.initiatives,input.initiative,'Initiative');
      authorizeInitiative(s,c.actor,initiative.id);
      const status=input.status;
      if(status!=='MET'&&status!=='NOT_MET'&&status!=='UNKNOWN')throw new DomainError('Choose an outcome status.');
      const measure=string(input.measure,'outcome measure',200);
      const evidence=string(input.evidence,'evidence or reason the outcome is unknown',1500);
      target=initiative.id;
      (data.outcomes??={})[target]={status,measure,evidence,recordedAt:c.now};
      reason=`${measure} · ${status} · ${evidence}`;
      break;
    }
    case 'reviewPolicy': {
      authorize(s,c.actor,'admin');
      if(typeof input.minimum!=='string'&&typeof input.minimum!=='number')throw new DomainError('Enter a reviewer count.');
      const minimum=Number(input.minimum);
      if(!Number.isSafeInteger(minimum)||minimum<1||minimum>12)throw new DomainError('Require between 1 and 12 reviewers.');
      reason=string(input.reason,'policy change reason',500);
      if(minimum===data.policy.minimum)return 'policy';
      data.policy={revision:data.policy.revision+1,minimum};
      for(const p of Object.values(s.proposals)) if(p.state==='IN_REVIEW'||p.state==='APPROVED') {
        p.state='DRAFT';p.approved=[];delete p.fingerprint;p.revision++;
        p.approvalReset='The approval policy changed. Submit again for fresh review.';
      }
      target='policy';
      break;
    }
    default:return undefined;
  }
  s.audit.push({id:c.id,actor:c.actor,action:op,target,at:c.now,...(reason?{reason}:{})});
  return target;
}
export function publicCollaboration(s:Workspace,actor:string) {
  // Access profiles reveal Portal identifiers; non-administrators receive only their own.
  const admin=s.members[actor]==='admin';
  const access=s.collaboration.access??{};
  return {...s.collaboration,inbox:{[actor]:s.collaboration.inbox[actor]??[]},sources:{},
    departments:admin?s.collaboration.departments:{},
    access:admin?access:Object.hasOwn(access,actor)?{[actor]:access[actor]}:{}};
}

export function updateStructuredRule(s:Workspace,input:Record<string,unknown>,c:Context):string {
  authorize(s,c.actor,'editor');
  const initiative=entry(s.initiatives,input.initiative,'Initiative').id;
  if(!canManageInitiative(s,c.actor,initiative))throw new DomainError('Initiative governance permission required.');
  const kind=input.kind;
  const severity=input.severity;
  if(severity!=='ADVISORY'&&severity!=='BLOCKING')throw new DomainError('Choose valid rule severity.');
  function operand(value:unknown,collection:Record<string,{id:string;initiative?:string;archived?:boolean;supersededBy?:string}>) {
    const item=entry(collection,value,'Rule operand');
    if(item.initiative!==initiative||item.archived||item.supersededBy)throw new DomainError('Rule operands must be active in the selected initiative.');
    return item.id;
  }
  function amount(value:unknown) {
    if((typeof value!=='number'&&typeof value!=='string')||String(value).trim()===''||
        !Number.isSafeInteger(Number(value))||Number(value)<0)throw new DomainError('Enter a nonnegative whole limit.');
    return Number(value);
  }
  let rule:GeneralRule;
  if(kind==='DATE_EQUAL'||kind==='MUTUALLY_EXCLUSIVE') {
    const left=operand(input.left,s.decisions),right=operand(input.right,s.decisions);
    if(left===right)throw new DomainError('Choose two distinct decisions.');
    rule={kind,left,right};
  } else if(kind==='BUDGET_MIN'||kind==='BUDGET_MAX') {
    const currency=string(input.currency,'currency',3).toUpperCase();
    if(!/^[A-Z]{3}$/.test(currency))throw new DomainError('Use a three-letter currency code.');
    rule={kind,target:operand(input.targetDecision,s.decisions),amount:amount(input.amount),currency};
  } else if(kind==='NUMBER_MIN'||kind==='NUMBER_MAX') {
    rule={kind,target:operand(input.targetAction,s.actions),amount:amount(input.amount),unit:'days'};
  } else if(kind==='COMPLETION_REQUIRED') {
    rule={kind,target:operand(input.targetAction,s.actions)};
  } else if(kind==='REVIEWER_MIN') {
    const count=amount(input.amount);
    if(count<1||count>12)throw new DomainError('Use 1 to 12 reviewers.');
    rule={kind,count};
  } else throw new DomainError('Choose a supported rule.');
  const before=input.id?entry(s.collaboration.rules,input.id,'Rule'):undefined;
  if(before&&!canManageInitiative(s,c.actor,before.initiative))throw new DomainError('Initiative governance permission required.');
  const reason=string(input.reason,'rule change reason',500);
  const id=before?.id??c.id;
  s.collaboration.rules[id]={id,initiative,rule,severity,revision:(before?.revision??0)+1,enabled:input.enabled!==false};
  for(const p of Object.values(s.proposals)) {
    if(!['IN_REVIEW','APPROVED'].includes(p.state))continue;
    const scope=s.decisions[p.decision]?.initiative;
    if(scope!==initiative&&scope!==before?.initiative) {
      try {
        const report=preview(s,p.id);
        if(!report.structured.some(check=>check.id===id)&&!before)continue;
        if(report.fingerprint===p.fingerprint)continue;
      } catch(error){if(!(error instanceof DomainError))throw error;}
    }
    p.state='DRAFT';p.approved=[];delete p.fingerprint;p.revision++;
    p.approvalReset='A structured rule changed. Submit again for fresh review.';
  }
  s.audit.push({id:c.id,actor:c.actor,action:'structured rule',target:id,at:c.now,reason});
  return id;
}
