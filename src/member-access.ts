import {account,applyMemberRole,authorize,DomainError,string,type Context,type Workspace} from './domain';
import {capabilityProblem,includedCapabilities,isCapability,isPreset,portalAccess,presets,roleCeiling,
  type AccessProfile,type Capability,type Grant} from './access';
import {resetUnreadableReviews} from './portals';

/**
 * One atomic, audited change to a member's role preset, capabilities, Portal grants and entry Portal.
 * Only administrators may call it (resolver: `admin.permissions`, which only the admin role holds).
 */
export function updateMemberAccess(s:Workspace,input:Record<string,unknown>,c:Context):string {
  authorize(s,c.actor,'admin');
  const id=account(input.account);
  if(!isPreset(input.preset))throw new DomainError('Choose a role preset.');
  const preset=input.preset;
  const role=presets[preset].role;
  let capabilities:Capability[]|undefined;
  if(input.capabilities!==undefined&&input.capabilities!==null){
    if(!Array.isArray(input.capabilities)||input.capabilities.length>40)throw new DomainError('Choose valid capabilities.');
    if(!input.capabilities.every(isCapability))throw new DomainError('Choose valid capabilities.');
    const ceiling=roleCeiling(role);
    const chosen=[...new Set(input.capabilities as Capability[])];
    if(chosen.some(key=>!ceiling.has(key)))
      throw new DomainError(`The ${presets[preset].title} preset cannot include that capability. Choose a higher role instead.`);
    capabilities=chosen.filter(key=>!includedCapabilities.includes(key)).sort();
  }
  const problem=capabilityProblem([...(capabilities??presets[preset].capabilities),...includedCapabilities]);
  if(problem)throw new DomainError(problem);
  const scope=input.scope==='portals'?'portals':input.scope==='workspace'?'workspace':undefined;
  if(!scope)throw new DomainError('Choose organization-wide or selected Portal access.');
  const nodes=s.collaboration.portals?.nodes??{};
  if(!Array.isArray(input.grants)||input.grants.length>50)throw new DomainError('Grant up to 50 Portals.');
  const grants:Grant[]=[];
  for(const value of input.grants){
    if(!value||typeof value!=='object')throw new DomainError('Choose valid Portal access.');
    const raw=value as Record<string,unknown>;
    const portal=string(raw.portal,'portal');
    if(!Object.hasOwn(nodes,portal)||nodes[portal].archived)throw new DomainError('Portal unavailable.');
    if(grants.some(grant=>grant.portal===portal))throw new DomainError('Each Portal can be granted once.');
    const level=raw.level==='edit'?'edit':raw.level==='view'?'view':undefined;
    if(!level)throw new DomainError('Choose view or edit access for each Portal.');
    if(level==='edit'&&role==='viewer')throw new DomainError('Viewers can only receive view access.');
    grants.push({portal,nested:raw.nested===true,level});
  }
  if(scope==='portals'&&role!=='admin'&&!grants.length)throw new DomainError('Choose at least one Portal for selected access.');
  const reason=string(input.reason,'reason for the access change',300);
  if(id===c.actor&&role!=='admin'&&s.members[id]==='admin'&&input.confirmSelf!==true)
    throw new DomainError('Confirm that you are removing your own administrator access.');
  const added=!Object.hasOwn(s.members,id);
  const before=JSON.stringify({role:s.members[id],profile:s.collaboration.access?.[id]});
  applyMemberRole(s,id,role);
  const profile:AccessProfile={preset,scope,...(grants.length?{grants}:{}),...(capabilities?{capabilities}:{})};
  const access=s.collaboration.access??={};
  access[id]=profile;
  if(input.entry!==undefined&&input.entry!==null&&input.entry!==''){
    const entry=string(input.entry,'entry Portal');
    if(!Object.hasOwn(nodes,entry)||nodes[entry].archived||!portalAccess(s,id,entry))
      throw new DomainError('The entry Portal must be one this member can open.');
    profile.entry=entry;
  }
  if(!added&&JSON.stringify({role:s.members[id],profile:access[id]})===before)throw new DomainError('No access changes to save.');
  resetUnreadableReviews(s);
  s.audit.push({id:c.id,actor:c.actor,at:c.now,action:added?'member added with access':'member access changed',target:id,reason});
  return id;
}
