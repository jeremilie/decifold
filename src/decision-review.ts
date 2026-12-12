import type {Workspace} from './domain';
import {recordAccess} from './portals';
/** Pure scheduling pass; a guarded workspace save makes reminders and the sent marker atomic. */
export function enqueueDecisionReviews(s:Workspace,now:string):number {
  const today=now.slice(0,10);let sent=0;
  for(const d of Object.values(s.decisions)) {
    const r=d.review;
    if(!r?.due||d.archived||d.supersededBy||r.due>today||r.notifiedFor===r.schedule||
      !Object.hasOwn(s.members,r.owner)||!recordAccess(s,r.owner,d.id))continue;
    const items=s.collaboration.inbox[r.owner]??=[];
    const id=`review:${d.id}:${r.schedule}`;
    if(!items.some(item=>item.id===id))items.push({id,type:'decision review due',target:d.id,at:now});
    if(items.length>40)items.splice(0,items.length-40);
    r.notifiedFor=r.schedule;sent++;
  }
  return sent;
}
