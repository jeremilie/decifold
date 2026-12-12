import {authorize,DomainError,type Workspace,type Context} from './domain';

const legacyTitle='CommitFlow P0 Live Verification';
const fixtureTitles=new Set(['Fictional launch P0','P0 launch kickoff','Set fictional launch readiness date',
  'Set fictional launch date','Verify app-created Jira task','Verify existing Jira link']);
export function hasLegacyFixtures(s:Workspace) {
  return s.title===legacyTitle&&!s.collaboration.retiredRecords?.length;
}
export function retireVerificationRecords(s:Workspace,c:Context) {
  authorize(s,c.actor,'admin');
  if(!hasLegacyFixtures(s))throw new DomainError('No obsolete sample records found.');
  const records=[s.initiatives,s.meetings,s.decisions,s.actions,s.milestones,s.collaboration.documents??{}];
  const ids=new Set(records.flatMap(collection=>Object.values(collection).filter(item=>fixtureTitles.has(item.title)).map(item=>item.id)));
  if(!ids.size)throw new DomainError('No obsolete sample records found.');
  // Preserve real work that depends on a former sample before retiring it.
  if(records.some(collection=>Object.values(collection).some(item=>!ids.has(item.id)&&item.initiative&&ids.has(item.initiative)))||
    Object.values(s.edges).some(edge=>ids.has(edge.from)!==ids.has(edge.to))||
    Object.values(s.decisions).some(decision=>!ids.has(decision.id)&&decision.head&&
      s.versions[decision.head].content.dependencies.some(id=>ids.has(id))))
    throw new DomainError('Other records use these samples. Review their connections before archiving.');
  for(const collection of records)for(const item of Object.values(collection))if(ids.has(item.id))item.archived=true;
  for(const p of Object.values(s.proposals))if(ids.has(p.decision))ids.add(p.id);
  for(const [id,v] of Object.entries(s.versions))if(ids.has(v.decision))ids.add(id);
  for(const [id,rule] of Object.entries(s.constraints))if(ids.has(rule.left)||ids.has(rule.right)){
    rule.enabled=false;ids.add(id);
  }
  s.collaboration.retiredRecords=[...ids];
  s.title='Organization';
  s.audit.push({id:c.id,actor:c.actor,action:'Obsolete sample records archived',target:s.id,at:c.now});
  return s.id;
}
export function cleanPresentation(s:Workspace) {
  const hidden=new Set(s.collaboration.retiredRecords??[]);
  if(!hidden.size)return s;
  for(const collection of [s.initiatives,s.meetings,s.decisions,s.actions,s.proposals,s.versions,s.milestones,
    s.constraints,s.collaboration.documents??{}])
    for(const id of hidden)delete collection[id];
  for(const [id,e] of Object.entries(s.edges))if(hidden.has(e.from)||hidden.has(e.to))delete s.edges[id];
  for(const [id,o] of Object.entries(s.obligations))if(hidden.has(o.action)||hidden.has(o.version))delete s.obligations[id];
  for(const items of Object.values(s.collaboration.inbox))for(let i=items.length-1;i>=0;i--)
    if(hidden.has(items[i].target))items.splice(i,1);
  return s;
}
