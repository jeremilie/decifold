import {portalColors,isNodeScale,legacySizeToScale,type PortalDependency} from './portal-map';
import {portalAccess} from './governance';
import {canEditInitiative} from './governance';
import {can,memberCapabilities,rootAccess} from './access';
export {portalAccess} from './governance';
import {graph,authorizeInitiative,authorize,DomainError,entry,string,resetProposal,type Workspace,type Context} from './domain';
export type Portal={id:string;title:string;parent?:string;owner:string;members?:string[];color?:keyof typeof portalColors;archived?:boolean};
// `sizes` holds legacy 1–5 importance values; `scales` holds the 1–10 values written since then.
export type PortalData={nodes:Record<string,Portal>;homes:Record<string,string>;references:Record<string,string[]>;shares:Record<string,string[]>;sizes?:Record<string,number>;scales?:Record<string,number>};
export function portalData(s:Workspace):PortalData {
  return s.collaboration.portals??{nodes:{},homes:{},references:{},shares:{}};
}
export function recordHome(s:Workspace,id:string):string|undefined {
  const data=portalData(s);
  if(Object.hasOwn(s.proposals,id))return recordHome(s,s.proposals[id].decision);
  if(Object.hasOwn(s.versions,id))return recordHome(s,s.versions[id].decision);
  if(Object.hasOwn(s.obligations,id))return recordHome(s,s.obligations[id].action);
  if(Object.hasOwn(data.homes,id))return data.homes[id];
  for(const collection of [s.decisions,s.actions,s.meetings,s.milestones,s.collaboration.documents??{}]){
    if(!Object.hasOwn(collection,id))continue;
    const scope=collection[id].initiative;
    if(scope&&Object.hasOwn(data.homes,scope))return data.homes[scope];
  }
  return undefined;
}
export function recordAccess(s:Workspace,actor:string,id:string,write=false) {
  const home=recordHome(s,id);
  // Records without a home Portal live on the organization canvas.
  if(home?portalAccess(s,actor,home,write):rootAccess(s,actor))return true;
  return !write&&(portalData(s).shares[id]??[]).includes(actor)&&Object.hasOwn(s.members,actor);
}
export function canReviewPortalProposal(s:Workspace,actor:string,decision:string) {
  const home=recordHome(s,decision);
  return home?portalAccess(s,actor,home):rootAccess(s,actor);
}
export function portalCommand(s:Workspace,op:string,input:Record<string,unknown>,c:Context):string|undefined {
  if(!['portal','portalUpdate','portalReference','portalShare','portalPlace','nodeSize','portalColor','decisionReview'].includes(op))return;
  authorize(s,c.actor,'editor');
  if(op==='decisionReview') {
    const id=string(input.record,'decision');const d=entry(s.decisions,id,'Decision');
    if(d.archived||d.supersededBy||!recordAccess(s,c.actor,id,true))throw new DomainError('Decision unavailable.');
    authorizeInitiative(s,c.actor,d.initiative);
    if(input.remove===true)delete d.review;
    else if(input.complete===true) {
      if(!d.review)throw new DomainError('No review is scheduled.');
      const {trigger:_trigger,...rest}=d.review;
      d.review={...rest,due:null,reviewedAt:c.now};
    } else {
      const due=string(input.due,'review date');
      if(!/^\d{4}-\d{2}-\d{2}$/.test(due)||!Number.isFinite(Date.parse(due))||new Date(due).toISOString().slice(0,10)!==due)
        throw new DomainError('Choose a valid review date.');
      const owner=string(input.owner,'responsible person');entry(s.members,owner,'Member');
      if(!recordAccess(s,owner,id))throw new DomainError('The responsible person needs access to this decision.');
      d.review={due,owner,schedule:c.id,...(d.review?.reviewedAt?{reviewedAt:d.review.reviewedAt}:{})};
    }
    s.audit.push({id:c.id,actor:c.actor,at:c.now,action:input.complete===true?'decision marked reviewed':input.remove===true?'decision review schedule removed':'decision review scheduled',target:id});
    return id;
  }
  const data=s.collaboration.portals??={nodes:{},homes:{},references:{},shares:{}};
  if(op==='portalColor') {
    const id=string(input.record,'portal');const p=entry(data.nodes,id,'Portal');
    if(!portalAccess(s,c.actor,id,true))throw new DomainError('Portal unavailable.');
    if(typeof input.color!=='string'||!Object.hasOwn(portalColors,input.color))throw new DomainError('Choose a valid Portal color.');
    p.color=input.color as keyof typeof portalColors;
    s.audit.push({id:c.id,actor:c.actor,at:c.now,action:'portal color changed',target:id});return id;
  }
  if(op==='nodeSize') {
    const id=string(input.record,'record');
    const portal=Object.hasOwn(data.nodes,id);
    const decision=Object.hasOwn(s.proposals,id)?s.proposals[id].decision:id;
    const collection=[s.decisions,s.actions,s.initiatives,s.milestones,s.collaboration.documents??{},s.meetings]
      .find(records=>Object.hasOwn(records,decision));
    const item=collection?.[decision];
    if(portal?!portalAccess(s,c.actor,id,true):
      (!item&&!Object.hasOwn(s.members,id))||!recordAccess(s,c.actor,id,true))throw new DomainError('Record unavailable.');
    const scope=Object.hasOwn(s.initiatives,id)?id:item&&'initiative' in item?item.initiative:undefined;
    if(!portal&&!canEditInitiative(s,c.actor,scope))throw new DomainError('Initiative edit permission required.');
    // Older clients send a 1–5 `size`; convert it to the equivalent 1–10 scale step.
    const scale=input.scale!==undefined?input.scale:legacySizeToScale(input.size);
    if(!isNodeScale(scale))throw new DomainError('Choose a node size from 1 to 10.');
    (data.scales??={})[id]=scale;
    if(data.sizes&&Object.hasOwn(data.sizes,id))delete data.sizes[id];
    s.audit.push({id:c.id,actor:c.actor,at:c.now,action:'node size changed',target:id});
    return id;
  }
  if(op==='portalUpdate')return updatePortal(s,data,input,c);
  const parent=input.portal?string(input.portal,'portal'):undefined;
  if(parent&&!portalAccess(s,c.actor,parent,true))throw new DomainError('Portal unavailable.');
  if(parent&&data.nodes[parent]?.archived)throw new DomainError('This Portal is archived. Restore it first.');
  if(op==='portal'){
    if(!parent&&!rootAccess(s,c.actor))throw new DomainError('Create new Portals inside a Portal you can access.');
    const members=input.members;
    if(members!==undefined&&(!Array.isArray(members)||members.length>50))throw new DomainError('Choose up to 50 members.');
    const allowed=members===undefined?undefined:[...new Set((members as unknown[]).map(id=>entry(s.members,id,'Member')&&String(id)))];
    data.nodes[c.id]={id:c.id,title:string(input.title,'portal title'),owner:c.actor,
      ...(parent?{parent}:{}),...(allowed?{members:allowed}:{})};
    // A member limited to one Portal (without nested access) would lose sight of a new nested Portal.
    if(!portalAccess(s,c.actor,c.id))throw new DomainError('Your access does not include nested Portals here. Ask an administrator for nested access.');
    s.audit.push({id:c.id,actor:c.actor,at:c.now,action:'portal created',target:c.id});
    return c.id;
  }
  const id=string(input.record,'record');
  const exists=[s.decisions,s.actions,s.meetings,s.initiatives,s.milestones,s.collaboration.documents??{}]
    .some(records=>Object.hasOwn(records,id))||op==='portalReference'&&Object.hasOwn(s.members,id);
  if(!exists||!recordAccess(s,c.actor,id,op!=='portalReference'))throw new DomainError('Record unavailable.');
  if(op==='portalReference'){
    const key=parent??'root';const refs=data.references[key]??[];
    if(refs.length>=200&&!refs.includes(id))throw new DomainError('Canvas reference limit reached.');
    data.references[key]=input.remove===true?refs.filter(item=>item!==id):[...new Set([...refs,id])];
  } else if(op==='portalPlace'){
    // Placing an existing record can change its visibility and requires administrator authority.
    authorize(s,c.actor,'admin');
    if(parent)data.homes[id]=parent;else delete data.homes[id];
    resetUnreadableReviews(s);
  } else {
    const home=recordHome(s,id);
    if(home&&!portalAccess(s,c.actor,home,true))throw new DomainError('Record unavailable.');
    if(!Array.isArray(input.members)||input.members.length>50)throw new DomainError('Choose up to 50 members.');
    data.shares[id]=[...new Set(input.members.map(value=>entry(s.members,value,'Member')&&String(value)))];
  }
  s.audit.push({id:c.id,actor:c.actor,at:c.now,action:op,target:id});
  return id;
}
// Portal lifecycle: rename, membership, ownership and archive. Access changes reset in-flight
// reviews whose designated reviewers can no longer read the decision, mirroring workspace removal.
function updatePortal(s:Workspace,data:PortalData,input:Record<string,unknown>,c:Context):string {
  const id=string(input.record,'portal');const portal=entry(data.nodes,id,'Portal');
  if(!portalAccess(s,c.actor,id,true))throw new DomainError('Portal unavailable.');
  // Validate every requested change first, then apply them together.
  const next:{title?:string;owner?:string;members?:string[]|null;archived?:boolean}={};
  const changes:string[]=[];
  if(input.title!==undefined){const title=string(input.title,'portal title');if(title!==portal.title){next.title=title;changes.push('renamed');}}
  if(input.owner!==undefined){
    const owner=string(input.owner,'portal owner');entry(s.members,owner,'Member');
    if(s.members[owner]==='viewer')throw new DomainError('A Portal owner needs editor access.');
    if(portal.parent&&!portalAccess(s,owner,portal.parent,true))throw new DomainError('The new owner needs management access to the parent Portal.');
    if(owner!==portal.owner){next.owner=owner;changes.push('owner changed');}
  }
  if(input.members!==undefined){
    if(input.members===null){if(portal.members){next.members=null;changes.push('opened to workspace');}}
    else {
      if(!Array.isArray(input.members)||input.members.length>50)throw new DomainError('Choose up to 50 members.');
      const members=[...new Set(input.members.map(value=>{const member=string(value,'member');entry(s.members,member,'Member');return member;}))].sort();
      if(JSON.stringify(members)!==JSON.stringify(portal.members?[...portal.members].sort():null)){next.members=members;changes.push('membership changed');}
    }
  }
  if(input.archived!==undefined){
    const archived=input.archived===true;
    if(archived&&!portal.archived){
      if(Object.values(data.nodes).some(child=>child.parent===id&&!child.archived))throw new DomainError('Archive or move nested Portals first.');
      if(Object.values(data.homes).includes(id))throw new DomainError('Move records out of this Portal before archiving it.');
      next.archived=true;changes.push('archived');
    } else if(!archived&&portal.archived){next.archived=false;changes.push('restored');}
  }
  if(!changes.length)throw new DomainError('No Portal changes to save.');
  const accessChanged=changes.some(change=>['owner changed','membership changed','opened to workspace'].includes(change));
  const reason=accessChanged?string(input.reason,'reason for the access change',300):input.reason?string(input.reason,'reason',300):undefined;
  if(next.title!==undefined)portal.title=next.title;
  if(next.owner!==undefined)portal.owner=next.owner;
  if(next.members===null)delete portal.members;else if(next.members)portal.members=next.members;
  if(next.archived===true)portal.archived=true;else if(next.archived===false)delete portal.archived;
  if(accessChanged)resetUnreadableReviews(s);
  s.audit.push({id:c.id,actor:c.actor,at:c.now,action:'portal '+changes.join(', '),target:id,...(reason?{reason}:{})});
  return id;
}
export function resetUnreadableReviews(s:Workspace){
  for(const p of Object.values(s.proposals)){
    if(!['IN_REVIEW','APPROVED'].includes(p.state)||!s.decisions[p.decision])continue;
    if(p.reviewers.some(reviewer=>!canReviewPortalProposal(s,reviewer,p.decision)))
      resetProposal(p,'A designated reviewer lost access to the decision’s Portal.');
    else if(p.reviewers.some(reviewer=>!can(s,reviewer,'gov.approve')))
      resetProposal(p,'A designated reviewer can no longer approve proposals.');
  }
}
export function portalProjection(source:Workspace,actor:string):Workspace {
  const s=structuredClone(source),data=portalData(source);
  // Only record identifiers are filtered; other strings (titles, people, states) are not records.
  const visible=(id:string)=>!knownRecord(source,id)||recordAccess(source,actor,id);
  for(const collection of [s.initiatives,s.decisions,s.meetings,s.actions,s.milestones,s.collaboration.documents??{}])
    for(const id of Object.keys(collection))if(!visible(id))delete collection[id];
  for(const [id,p] of Object.entries(s.proposals))
    if(!Object.hasOwn(s.decisions,p.decision)||!visible(id))delete s.proposals[id];
  for(const [id,v] of Object.entries(s.versions))
    if(!Object.hasOwn(s.decisions,v.decision)||!visible(id))delete s.versions[id];
  for(const [id,e] of Object.entries(s.edges))if(!visible(e.from)||!visible(e.to))delete s.edges[id];
  for(const [id,r] of Object.entries(s.constraints))if(!visible(r.left)||!visible(r.right))delete s.constraints[id];
  for(const [id,r] of Object.entries(s.collaboration.rules))
    if(!visible(r.initiative)||('target' in r.rule&&!visible(r.rule.target))||
      ('left' in r.rule&&(!visible(r.rule.left)||!visible(r.rule.right))))delete s.collaboration.rules[id];
  for(const table of [s.collaboration.comments,s.collaboration.raci,s.collaboration.sources,s.collaboration.outcomes])
    for(const id of Object.keys(table))if(!visible(id))delete table[id];
  for(const [id,o] of Object.entries(s.obligations))if(!visible(o.action)||!s.versions[o.version])delete s.obligations[id];
  s.reassessmentWork={};s.audit=[];
  s.collaboration.inbox={[actor]:(s.collaboration.inbox[actor]??[]).filter(item=>visible(item.target))};
  const sizeVisible=(id:string)=>Object.hasOwn(data.nodes,id)?portalAccess(source,actor,id):visible(id)&&
    [s.decisions,s.actions,s.initiatives,s.milestones,s.proposals,s.meetings,s.members,s.collaboration.documents??{}]
      .some(collection=>Object.hasOwn(collection,id));
  s.collaboration.portals={
    // A readable nested Portal does not reveal a hidden parent: it appears at the top level instead.
    nodes:Object.fromEntries(Object.entries(data.nodes).filter(([id])=>portalAccess(source,actor,id)).map(([id,node])=>{
      if(!node.parent||portalAccess(source,actor,node.parent))return [id,{...node}];
      const {parent:_hidden,...rest}=node;return [id,rest];
    })),
    homes:Object.fromEntries([...new Set([...Object.keys(s.decisions),...Object.keys(s.actions),...Object.keys(s.meetings),
      ...Object.keys(s.initiatives),...Object.keys(s.milestones),...Object.keys(s.collaboration.documents??{})])]
      .flatMap(id=>{const home=recordHome(source,id);return home&&portalAccess(source,actor,home)?[[id,home]]:[];})),
    references:Object.fromEntries(Object.entries(data.references).filter(([id])=>id==='root'?rootAccess(source,actor):portalAccess(source,actor,id))
      .map(([id,refs])=>[id,refs.filter(visible)])),
    // Recipients see only the shared snapshot. Managers need the saved grants to
    // edit sharing, but only for records whose home they can actually edit.
    shares:can(source,actor,'admin.portalMembers')?Object.fromEntries(Object.entries(data.shares)
      .filter(([id])=>recordAccess(source,actor,id,true))
      .map(([id,recipients])=>[id,recipients.filter(member=>Object.hasOwn(source.members,member))])):{},
    sizes:Object.fromEntries(Object.entries(data.sizes??{}).filter(([id])=>sizeVisible(id))),
    scales:Object.fromEntries(Object.entries(data.scales??{}).filter(([id])=>sizeVisible(id))),
  };
  for(const d of Object.values(s.decisions)){
    const home=recordHome(source,d.id);
    if(home&&!portalAccess(source,actor,home))delete d.review;
    // A readable dependent record does not grant access to its upstream publication.
    const trigger=d.review?.trigger;
    if(trigger&&(!visible(trigger.decision)||!visible(trigger.version)))delete d.review!.trigger;
  }
  // Shared snapshots carry only independently readable references.
  for(const v of Object.values(s.versions)){
    v.content.dependencies=v.content.dependencies.filter(visible);
    v.content.evidenceMeetings=v.content.evidenceMeetings?.filter(visible);
    delete v.publication;
  }
  for(const p of Object.values(s.proposals)){
    p.content.dependencies=p.content.dependencies.filter(visible);
    p.content.evidenceMeetings=p.content.evidenceMeetings?.filter(visible);
  }
  const scrub=(value:unknown):void=>{
    if(!value||typeof value!=='object')return;
    if(Array.isArray(value)){
      for(let i=value.length-1;i>=0;i--)if(typeof value[i]==='string'&&!visible(value[i]))value.splice(i,1);else scrub(value[i]);
    }else for(const [key,item] of Object.entries(value)){
      if(typeof item==='string'&&!visible(item))delete (value as Record<string,unknown>)[key];else scrub(item);
    }
  };
  for(const collection of [s.decisions,s.meetings,s.actions,s.milestones,s.proposals,s.versions])scrub(collection);
  // A decision share includes its published content, without the proposal or publication history.
  for(const decision of Object.values(s.decisions)) {
    const head=source.decisions[decision.id].head;
    if(!head||s.versions[head])continue;
    const version=source.versions[head];
    if(!version||version.decision!==decision.id) {
      decision.head=null;
      continue;
    }
    const {title,rationale,owner,date,budget,currency,dependencies}=version.content;
    decision.head=head;
    s.versions[head]={
      decision:decision.id,number:version.number,at:version.at,parent:null,
      proposal:'',reviewers:[],appliedBy:'',
      content:{title,rationale,owner,date,budget,currency,dependencies:dependencies.filter(visible)},
    };
  }
  return s;
}
/** Any record or Portal identifier anywhere in a request must be readable (writable for writes). */
export function knownRecord(s:Workspace,id:string):boolean {
  return [s.decisions,s.actions,s.meetings,s.initiatives,s.milestones,s.proposals,s.versions,s.obligations,s.collaboration.documents??{}]
    .some(collection=>Object.hasOwn(collection,id));
}
export function assertPortalRequest(s:Workspace,actor:string,input:Record<string,unknown>,write:boolean) {
  const nodes=portalData(s).nodes;
  const inspect=(value:unknown):void=>{
    if(typeof value==='string'){
      if(knownRecord(s,value)&&!recordAccess(s,actor,value,write))throw new DomainError('Record unavailable.');
      if(Object.hasOwn(nodes,value)&&!portalAccess(s,actor,value))throw new DomainError('Portal unavailable.');
      const edge=Object.hasOwn(s.edges,value)?s.edges[value]:undefined;
      if(edge){inspect(edge.from);inspect(edge.to);}
    }
    if(Array.isArray(value))value.forEach(inspect);
    else if(value&&typeof value==='object')Object.values(value).forEach(inspect);
  };
  inspect(input);
}
export function assertImpactAccess(s:Workspace,actor:string,report:{impact:{id:string}[];constraints:{left:string;right:string}[];structured:{rule:unknown}[]}) {
  assertPortalRequest(s,actor,{records:report.impact.map(item=>item.id),constraints:report.constraints.map(r=>[r.left,r.right]),
    rules:report.structured.map(r=>r.rule)},false);
}

/** Only authorized records with readable source Portals contribute counts or endpoint metadata. */
export function portalDependencyEdges(source:Workspace,actor:string):PortalDependency[] {
  authorize(source,actor);
  const view=portalProjection(source,actor);
  return graph(view).filter(edge=>['DEPENDS_ON','BLOCKS','IMPLEMENTS','CONTRIBUTES_TO'].includes(edge.kind)&&
    recordAccess(source,actor,edge.from)&&recordAccess(source,actor,edge.to))
    .flatMap(edge=>{
      const fromPortal=recordHome(source,edge.from)??'',toPortal=recordHome(source,edge.to)??'';
      if(fromPortal===toPortal||fromPortal&&!portalAccess(source,actor,fromPortal)||toPortal&&!portalAccess(source,actor,toPortal))return [];
      return [{...edge,fromPortal,toPortal}];
    });
}

/**
 * Viewing capabilities narrow an already authorized projection (ADR-0005). Without dependency
 * visibility, structured relationships, date rules and decision dependency lists are removed; without
 * history, only current published versions and open proposals remain.
 */
export function applyViewingCapabilities(view:Workspace,source:Workspace,actor:string):Workspace {
  const held=memberCapabilities(source,actor);
  if(!held.has('view.dependencies')){
    for(const [id,edge] of Object.entries(view.edges))if(edge.kind!=='RELATED_TO')delete view.edges[id];
    view.constraints={};
    for(const version of Object.values(view.versions))version.content.dependencies=[];
    for(const proposal of Object.values(view.proposals))proposal.content.dependencies=[];
  }
  if(!held.has('view.history')){
    const open=new Set(['DRAFT','IN_REVIEW','APPROVED','CHANGES_REQUESTED']);
    for(const [id,proposal] of Object.entries(view.proposals))if(!open.has(proposal.state))delete view.proposals[id];
    const keep=new Set([...Object.values(view.decisions).map(d=>d.head),...Object.values(view.proposals).map(p=>p.base)]
      .filter((id):id is string=>Boolean(id)));
    for(const id of Object.keys(view.versions))if(!keep.has(id))delete view.versions[id];
    const hidden=(id:string)=>Object.hasOwn(source.proposals,id)&&!Object.hasOwn(view.proposals,id)||
      Object.hasOwn(source.versions,id)&&!Object.hasOwn(view.versions,id);
    for(const table of [view.collaboration.comments,view.collaboration.raci,view.collaboration.sources,view.collaboration.outcomes])
      for(const id of Object.keys(table))if(hidden(id))delete table[id];
    for(const [account,items] of Object.entries(view.collaboration.inbox))
      view.collaboration.inbox[account]=items.filter(item=>!hidden(item.target));
  }
  return view;
}
