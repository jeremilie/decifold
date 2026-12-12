// Member access model: workspace role ceilings, role presets, optional capability narrowing and
// hierarchical Portal grants. Pure functions only (shared by resolver and UI); see ADR-0005.
import type {Role,Workspace} from './domain';

export const capabilityCatalog=[
  {group:'Viewing',items:[
    {key:'view.contents',title:'View Portal contents',fixed:'Included with Portal access'},
    {key:'view.records',title:'View decisions, proposals and actions',fixed:'Included with Portal access'},
    {key:'view.dependencies',title:'View authorized dependencies',note:'Needed to review or publish, because impact analysis shows dependencies.'},
    {key:'view.history',title:'View decision history',note:'Earlier versions, closed proposals and publication evidence.'},
  ]},
  {group:'Canvas',items:[
    {key:'canvas.navigate',title:'Pan and zoom',fixed:'Personal navigation, always available'},
    {key:'canvas.arrange',title:'Temporarily rearrange nodes for personal viewing',fixed:'Personal layout, always available'},
    {key:'canvas.place',title:'Permanently place records on shared canvases',note:'Reference records on a canvas. Moving a record’s home Portal stays with administrators.'},
    {key:'canvas.resize',title:'Resize nodes'},
    {key:'canvas.appearance',title:'Customize shared node appearance'},
    {key:'canvas.relationships',title:'Create and remove relationships'},
  ]},
  {group:'Content',items:[
    {key:'content.decisions',title:'Create and edit decisions'},
    {key:'content.proposals',title:'Create proposals'},
    {key:'content.actions',title:'Create and edit actions'},
    {key:'content.archive',title:'Archive records'},
    {key:'content.portals',title:'Create nested Portals'},
    {key:'content.portalSettings',title:'Modify Portal settings'},
  ]},
  {group:'Governance',items:[
    {key:'gov.review',title:'Review proposals'},
    {key:'gov.approve',title:'Approve or reject proposals'},
    {key:'gov.publish',title:'Publish decision versions'},
    {key:'gov.restore',title:'Restore previous versions'},
    {key:'gov.policies',title:'Manage decision policies'},
  ]},
  {group:'Administration',items:[
    {key:'admin.portalMembers',title:'Manage Portal membership'},
    {key:'admin.permissions',title:'Assign permissions'},
    {key:'admin.members',title:'Manage workspace membership'},
    {key:'admin.audit',title:'Access authorized audit records'},
  ]},
] as const;
type CatalogItem=(typeof capabilityCatalog)[number]['items'][number];
export type Capability=CatalogItem['key'];
export const allCapabilities:Capability[]=capabilityCatalog.flatMap(group=>group.items.map(item=>item.key));
/** Abilities that come with membership and Portal access; they are never configurable. */
export const includedCapabilities:Capability[]=capabilityCatalog.flatMap(group=>group.items.filter(item=>'fixed' in item).map(item=>item.key));
export function isCapability(value:unknown):value is Capability {return typeof value==='string'&&(allCapabilities as string[]).includes(value);}

const viewing:Capability[]=['view.contents','view.records','view.dependencies','view.history','canvas.navigate','canvas.arrange','admin.audit'];
const adminOnly:Capability[]=['content.archive','admin.permissions','admin.members'];
/** The workspace role is the ceiling. Custom settings can only remove abilities below it. */
export function roleCeiling(role:Role|undefined):Set<Capability> {
  if(role==='admin')return new Set(allCapabilities);
  if(role==='editor')return new Set(allCapabilities.filter(key=>!adminOnly.includes(key)));
  if(role==='viewer')return new Set(viewing);
  return new Set();
}

export const presets={
  viewer:{title:'Viewer',role:'viewer',summary:'Reads authorized Portals and their history.',capabilities:viewing},
  reviewer:{title:'Reviewer',role:'editor',summary:'Reads and reviews proposals; cannot change content.',
    capabilities:[...viewing,'gov.review','gov.approve']},
  contributor:{title:'Contributor',role:'editor',summary:'Proposes changes, manages actions and relationships; cannot publish.',
    capabilities:[...viewing,'content.proposals','content.actions','canvas.relationships','gov.review']},
  editor:{title:'Editor',role:'editor',summary:'Full content and governance work inside authorized Portals.',
    capabilities:[...roleCeiling('editor')]},
  admin:{title:'Administrator',role:'admin',summary:'Everything, including membership and permissions.',capabilities:allCapabilities},
} as const satisfies Record<string,{title:string;role:Role;summary:string;capabilities:readonly Capability[]}>;
export type Preset=keyof typeof presets;
export function isPreset(value:unknown):value is Preset {return typeof value==='string'&&Object.hasOwn(presets,value);}
export function defaultPreset(role:Role|undefined):Preset {return role==='admin'?'admin':role==='viewer'?'viewer':'editor';}

export type Grant={portal:string;nested:boolean;level:'view'|'edit'};
export type AccessProfile={preset?:Preset;capabilities?:Capability[];scope?:'workspace'|'portals';grants?:Grant[];entry?:string};
type AccessState=Pick<Workspace,'members'|'collaboration'>;

export function accessProfile(s:AccessState,actor:string):AccessProfile {
  const profiles=s.collaboration.access;
  return profiles&&Object.hasOwn(profiles,actor)?profiles[actor]:{};
}
/** Preset (or a custom list) intersected with the role ceiling. Administrators always hold every capability. */
export function memberCapabilities(s:AccessState,actor:string):Set<Capability> {
  const role=Object.hasOwn(s.members,actor)?s.members[actor]:undefined;
  if(!role)return new Set();
  const ceiling=roleCeiling(role);
  if(role==='admin')return ceiling;
  const profile=accessProfile(s,actor);
  const chosen:readonly Capability[]=profile.capabilities??(profile.preset&&presets[profile.preset].role===role?presets[profile.preset].capabilities:[...ceiling]);
  return new Set([...chosen,...includedCapabilities].filter(key=>ceiling.has(key)));
}
export function can(s:AccessState,actor:string,capability:Capability):boolean {
  return memberCapabilities(s,actor).has(capability);
}
/** Capabilities that only make sense together; checked whenever a profile is saved. */
export const capabilityRequirements:[Capability,Capability,string][]=[
  ['gov.review','view.dependencies','Reviewing shows impact analysis, which needs dependency visibility.'],
  ['gov.approve','view.dependencies','Approving shows impact analysis, which needs dependency visibility.'],
  ['gov.publish','view.dependencies','Publishing shows impact analysis, which needs dependency visibility.'],
  ['gov.restore','view.history','Restoring needs access to decision history.'],
  ['gov.restore','content.proposals','Restoring creates a proposal.'],
];
export function capabilityProblem(list:Iterable<Capability>):string|undefined {
  const set=new Set(list);
  return capabilityRequirements.find(([needs,requires])=>set.has(needs)&&!set.has(requires))?.[2];
}

/** Organization-level canvas and records without a home Portal. */
export function rootAccess(s:AccessState,actor:string):boolean {
  if(!Object.hasOwn(s.members,actor))return false;
  return s.members[actor]==='admin'||accessProfile(s,actor).scope!=='portals';
}

export type PortalResolution={read:boolean;write:boolean;
  via:'admin'|'workspace'|'grant'|'inherited'|'none';grant?:string;blockedBy?:string};
/**
 * Resolution (documented in ADR-0005):
 * 1. Non-members have no access; administrators have full access.
 * 2. Walk from the Portal up to the top level. The nearest administrator grant that covers the Portal
 *    (on the Portal itself, or on an ancestor with nested access) gives read access. That grant
 *    overrides restrictions at its own Portal and above. Restricted Portals between the grant and the
 *    target still apply.
 * 3. With no covering grant, organization-wide members pass only if every Portal in the path is open
 *    to them (open, listed member or owner). Members limited to selected Portals have no access.
 * 4. Write access needs an edit-level covering grant, or ownership of every Portal in the path
 *    (the earlier rule), and never applies to viewers.
 */
export function resolvePortal(s:AccessState,actor:string,id:string):PortalResolution {
  const none:PortalResolution={read:false,write:false,via:'none'};
  if(!Object.hasOwn(s.members,actor))return none;
  const nodes=s.collaboration.portals?.nodes;
  if(!nodes)return none;
  const chain:NonNullable<typeof nodes>[string][]=[];
  const seen=new Set<string>();
  for(let current:string|undefined=id;current;current=nodes[current].parent){
    if(seen.has(current)||!Object.hasOwn(nodes,current))return none;
    seen.add(current);chain.push(nodes[current]);
  }
  const role=s.members[actor];
  if(role==='admin')return {read:true,write:true,via:'admin'};
  const profile=accessProfile(s,actor);
  const grants=new Map((profile.grants??[]).map(grant=>[grant.portal,grant]));
  const owners=role!=='viewer'&&chain.every(node=>node.owner===actor);
  for(let index=0;index<chain.length;index++){
    const node=chain[index];
    const grant=grants.get(node.id);
    if(grant&&(index===0||grant.nested))
      return {read:true,write:role!=='viewer'&&(grant.level==='edit'||owners),via:index===0?'grant':'inherited',grant:node.id};
    if(node.members&&node.owner!==actor&&!node.members.includes(actor))return {...none,blockedBy:node.id};
  }
  if(profile.scope==='portals')return none;
  return {read:true,write:owners,via:'workspace'};
}
export function portalAccess(s:AccessState,actor:string,id:string,write=false):boolean {
  const result=resolvePortal(s,actor,id);
  return write?result.write:result.read;
}

/**
 * Capability needed by each resolver operation; `null` means no capability gate beyond the
 * operation's own role and record checks. An array means any one of the listed capabilities.
 */
export function operationCapability(op:string,input:Record<string,unknown>):Capability|Capability[]|null {
  switch(op){
    case 'initiative':case 'updateInitiative':case 'decision':case 'document':case 'raci':case 'outcome':case 'decisionReview':
      return 'content.decisions';
    case 'action':case 'updateAction':case 'milestone':case 'updateMilestone':
    case 'jiraCreate':case 'jiraLink':case 'jiraProjects':case 'jiraTypes':case 'jiraAssignable':
      return 'content.actions';
    case 'proposal':case 'editProposal':case 'submit':case 'withdraw':return 'content.proposals';
    case 'restore':return 'gov.restore';
    case 'comment':return ['gov.review','content.proposals'];
    case 'review':return input.outcome==='CHANGES'?'gov.review':'gov.approve';
    case 'apply':case 'supersede':return 'gov.publish';
    case 'archive':return 'content.archive';
    case 'edge':return 'canvas.relationships';
    case 'nodeSize':return 'canvas.resize';
    case 'portalColor':return 'canvas.appearance';
    case 'portalReference':case 'portalPlace':return 'canvas.place';
    case 'portal':return 'content.portals';
    case 'portalShare':return 'admin.portalMembers';
    case 'portalUpdate':return input.owner!==undefined||input.members!==undefined?'admin.portalMembers':'content.portalSettings';
    case 'constraint':case 'reviewPolicy':case 'structuredRule':case 'initiativeGovernance':return 'gov.policies';
    case 'member':return 'admin.members';
    case 'memberAccess':return 'admin.permissions';
    case 'auditPage':return 'admin.audit';
    case 'publicationEvidence':return 'view.history';
    case 'preview':case 'compareAlternatives':return 'view.dependencies';
    default:return null;
  }
}
export function requiredCapabilityMissing(s:AccessState,actor:string,op:string,input:Record<string,unknown>):Capability|undefined {
  const needed=operationCapability(op,input);
  if(!needed)return undefined;
  const list=Array.isArray(needed)?needed:[needed];
  const held=memberCapabilities(s,actor);
  return list.some(key=>held.has(key))?undefined:list[0];
}
export function capabilityTitle(key:Capability):string {
  for(const group of capabilityCatalog)for(const item of group.items)if(item.key===key)return item.title;
  return key;
}
