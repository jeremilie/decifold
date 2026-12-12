import {randomUUID} from 'node:crypto';
import {portalCommand} from '../../src/portals.ts';
import {createWorkspace,mutate,type Context} from '../../src/domain.ts';

export function createRetentionFixture(c:Context) {
  const s=createWorkspace('Storage retention fixture',c);
  const act=(op:string,input:Record<string,unknown>)=>mutate(s,op,input,{...c,id:randomUUID()});
  const portal=(op:string,input:Record<string,unknown>)=>portalCommand(s,op,input,{...c,id:randomUUID()});
  const initiative=act('initiative',{title:'Customer onboarding',owner:c.actor});
  const operations=portal('portal',{title:'Operations'});
  const support=portal('portal',{title:'Support'});
  const handover=portal('portal',{title:'Customer handover',portal:support});
  const decision=act('decision',{initiative,title:'Introduce a shared onboarding checklist'});
  const action=act('action',{initiative,title:'Prepare the onboarding playbook',assignee:c.actor,
    description:'Document handover steps and the support escalation path.',priority:'HIGH'});
  act('edge',{kind:'IMPLEMENTS',from:action,to:decision});
  portal('portalPlace',{record:decision,portal:operations});
  portal('portalPlace',{record:action,portal:handover});
  portal('portalReference',{record:decision,portal:handover});
  act('proposal',{decision,title:'Introduce a shared onboarding checklist',owner:c.actor,reviewers:[],
    rationale:'A shared checklist gives operations and support a consistent handover. Add an independent reviewer before publication.'});
  // The seed is created atomically. Record the actual operation rather than each synthetic edit.
  s.audit=[{id:c.id,actor:c.actor,at:c.now,action:'create retention fixture',target:s.id}];
  return s;
}
