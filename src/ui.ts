import {sortRecords,type SortDirection} from './record-sort';
import {readCanvasLayout,writeCanvasLayout} from './canvas-layout';
import {aggregatePortalEdges,nodeScale,nodeScaleRange,portalColorNames,portalColors,scaleRadius,type PortalColor,type PortalDependency} from './portal-map';
import type {PortalData} from './portals';
import {portalPaths,resolvePortalPath} from './portal-navigation';
import { canEditInitiative, canManageInitiative, portalAccess, reviewMinimum } from './governance';
import { graphPage, mapModes, mapNeighborhood, type MapMode } from './explore';
import { invoke, router, rovo, view } from '@forge/bridge';
import type { IntakeDraft } from './intake';
import type { compareScenario, criticalPath, weightedProgress } from './analysis';
import type { GraphEdge, Workspace } from './domain';
import type { RuleRecord } from './collaboration';
import { edgeTone, forceGraph, type GraphView } from './force-graph';
import { structuredRelationshipKinds } from './relationships';
import { resizeInspector } from './inspector-resize';
import { icon,recordIcons,type Icon } from './icons';
import { canvasBackgrounds, densities, fontSizeRange, normalizePreferences, themes, zoomLevels, type Preferences } from './preferences';
import { capabilityCatalog, capabilityProblem, defaultPreset, includedCapabilities, presets, resolvePortal, roleCeiling,
  type AccessProfile, type Capability, type Grant, type Preset } from './access';

type NodeAttr = {className?:string;text?:string};
function elem<K extends keyof HTMLElementTagNameMap>(tag:K,{className,text}:NodeAttr={},...children:(Node|string)[]) {
  const n=document.createElement(tag);
  if(className)n.className=className;if(text)n.textContent=text;n.append(...children);return n;
}
const heading=(text:string)=>elem('h2',{text});
const sub=(text:string)=>elem('p',{className:'muted',text});
function button(text:string,run:()=>unknown,style='') {
  const b=elem('button',{className:style,text});b.type='button';b.onclick=()=>{void run();};return b;
}
function iconButton(caption:string,glyph:Icon,action:()=>unknown,style='',visible=true) {
  const control=button(visible?caption:'',action,style+' with-icon');
  control.prepend(icon(glyph));
  if(!visible){control.setAttribute('aria-label',caption);control.title=caption;}
  return control;
}
type RenderedAction=Omit<Workspace['actions'][string],'jira'|'operation'> & {jira?:{linked:true};operation?:{state:string;at:string}};
type Model=Omit<Workspace,'actions'|'edges'|'reassessmentWork'> & {actor:string;revision:number;graph:GraphEdge[];capabilities?:Capability[];rootAccess?:boolean;portalDependencies?:PortalDependency[];actions:Record<string,RenderedAction>};
type Report=ReturnType<typeof import('./domain').preview>;
let model:Model|null=null;
let project='';let tab='Graph';let selected='';let initiative='';let query='';
let status='';let isError=false;let busy=false;let canCreate=false;
let composerDraft:{title:string;project:string;tab:string;data:Record<string,unknown>}|null=null;
let workspaces:{id:string;title:string}[]=[];
let workspaceCursor:string|undefined;
let rovoEnabled=false;
let report:Report|null=null;
let sourceDraft:{meeting:string;title?:string;draft:IntakeDraft;sourceChanged?:boolean}|null=null;
let sourceExpiry:number|undefined;
let suggestedTitle='';
let suggestedDue='';
let scenario:ReturnType<typeof compareScenario>|null=null;
let planningOpen=false;
let plan:{schedule:ReturnType<typeof criticalPath>;progress:ReturnType<typeof weightedProgress>;
  outcome:Workspace['collaboration']['outcomes'][string]|null;summary:{approved:number;pendingReview:number;unresolved:number}}|null=null;
let mine=false;
let relationshipFilter='';
let graphType='';
let graphStatus='';
let highlightedPath:string[]=[];
let highlightedRelations:string[]=[];
let auditCursor:string|null=null;
let auditPrevious:(string|null)[]=[];
let historyAudit:Workspace['audit']|null=null;
let nextAudit:string|null=null;
const jiraResults=new Map<string,{available:boolean;temporary?:boolean;key?:string;state?:string;checkedAt?:string}>();
type PrivacyReview={workspace:string;actor:string;enabled:boolean;reportedAt?:string;attention?:{accountId:string;status:string}[]};
let privacyReview:PrivacyReview|null=null;
const people=new Map<string,string|null>();
const pendingPeople=new Set<string>();
const root=document.querySelector<HTMLElement>('#app')!;
/** Mirrors the server's capability resolution for presentation only; the resolver enforces it. */
function permits(capability:Capability,s:Model|null=model){
  if(!s)return false;
  return s.capabilities?s.capabilities.includes(capability):roleCeiling(s.members[s.actor]).has(capability);
}
// Personal preferences: applied to this document only and saved to the person's own record.
const preferenceCache='decifold:preferences';
let preferences:Preferences=(()=>{try{return normalizePreferences(JSON.parse(localStorage.getItem(preferenceCache)??'null'));}catch{return normalizePreferences(undefined);}})();
let preferenceTimer=0;
let preferenceNote='';
function applyPreferences(){
  const html=document.documentElement;
  if(preferences.theme==='system')delete html.dataset.theme;else html.dataset.theme=preferences.theme;
  html.style.setProperty('--text-scale',String(preferences.fontSize/fontSizeRange.default));
  html.dataset.density=preferences.density;
  if(preferences.motion==='reduce')html.dataset.motion='reduce';else delete html.dataset.motion;
  html.dataset.canvas=preferences.map.background;
  html.dataset.grid=preferences.map.grid?'on':'off';
  try{const {entry:_entry,...appearance}=preferences;localStorage.setItem(preferenceCache,JSON.stringify(appearance));}catch{/* Cache is optional. */}
}
applyPreferences();
async function loadPreferences(){
  try{preferences=await call<Preferences>('preferences');applyPreferences();}catch{/* Defaults remain usable. */}
}
function paintPreferenceNote(){const note=root.querySelector('.preference-note');if(note)note.textContent=preferenceNote;}
async function persistPreferences(entry?:string|null){
  const {entry:_entry,...rest}=preferences;
  try {
    const saved=await call<Preferences>('savePreferences',{preferences:rest,...(entry!==undefined?{entry}:{})});
    preferences={...preferences,entry:saved.entry};preferenceNote='Preferences saved';
  } catch(error){preferenceNote=error instanceof Error?error.message:'Preferences could not be saved.';}
  paintPreferenceNote();
}
/** Apply a change immediately; save after the interaction settles. Re-render only for discrete controls. */
function updatePreferences(change:(next:Preferences)=>void,{redraw=true,focus=''}={}){
  const next=structuredClone(preferences);change(next);preferences=next;applyPreferences();
  preferenceNote='Saving…';paintPreferenceNote();
  window.clearTimeout(preferenceTimer);preferenceTimer=window.setTimeout(()=>void persistPreferences(),400);
  if(redraw){render();if(focus)root.querySelector<HTMLElement>(`[data-pref="${focus}"]`)?.focus();}
}
/** Personal default, then the administrator's designated entry, then the organization or first Portal. */
function entryPortal(s:Model):string {
  const nodes=s.collaboration.portals?.nodes??{};
  const usable=(id?:string)=>Boolean(id&&Object.hasOwn(nodes,id)&&!nodes[id].archived);
  const personal=preferences.entry[s.id];
  if(usable(personal))return personal;
  const designated=s.collaboration.access?.[s.actor]?.entry;
  if(usable(designated))return designated!;
  if(s.rootAccess!==false)return '';
  return Object.values(nodes).find(node=>!node.archived&&!node.parent)?.id??'';
}
async function call<T>(op:string,input:Record<string,unknown>={}):Promise<T> {
  const response=await invoke<{ok:true;value:T}|{ok:false;message:string}>('decifold',{op,workspace:project,...input});
  const result='body' in response?response.body:response;
  if(!result.ok)throw new Error(result.message);
  return result.value;
}
async function loadWorkspaces(append=false) {
  const [page,allowed]=await Promise.all([call<{rows:typeof workspaces;cursor?:string}>('list',{cursor:append?workspaceCursor:undefined}),
    call<boolean>('canCreateWorkspace').catch(()=>false)]);
  workspaces=append?[...new Map([...workspaces,...page.rows].map(x=>[x.id,x])).values()]:page.rows;
  workspaceCursor=page.cursor;canCreate=allowed;
}
function clearSource() {sourceDraft=null;window.clearTimeout(sourceExpiry);}
function showSource(value:NonNullable<typeof sourceDraft>) {
  clearSource();sourceDraft=value;
  if(value.draft.source.kind==='confluence')sourceExpiry=window.setTimeout(()=>{clearSource();render();},5*60_000);
}
async function refresh() {
  clearSource();
  if(!project)return;
  try {
    model=await call<Model>('overview');
    for(const [id,name] of Object.entries(model.collaboration.sample?.people??{}))if(Object.hasOwn(model.members,id))people.set(id,name);
    for(const id of people.keys())if(!Object.hasOwn(model.members,id))people.delete(id);
  }
  catch(error) {
    model=null;project='';report=null;scenario=null;plan=null;historyAudit=null;
    clearJiraStatuses();clearProfiles();
    // Reconcile the chooser with current membership after access is lost.
    workspaces=[];workspaceCursor=undefined;
    await loadWorkspaces().catch(()=>{});
    throw error;
  }
}
async function go(workspace:string) {
  sampleDeleteArmed=false;currentPortal='';actionFilter='';decisionFilter='';proposalFilter='';mine=false;resetRecordOrders();
  planningOpen=false;settingsSection='';adminSection='';accessDraft=null;
  model=null;project=workspace;linkSource='';linkTarget='';editingLink='';focused=false;resetGraphView();selected='';initiative='';report=null;sourceDraft=null;scenario=null;plan=null;historyAudit=null;auditCursor=null;auditPrevious=[];nextAudit=null;clearJiraStatuses();clearProfiles();await refresh();
  if(model)currentPortal=entryPortal(model);
}
async function run(action:()=>Promise<unknown>,message='') {
  if(busy)return;busy=true;status='';isError=false;
  document.querySelectorAll('button').forEach(b=>b.disabled=true);
  root.setAttribute('aria-busy','true');
  try { await action();status=message;composerDraft=null; }
  catch(error){status=error instanceof Error?error.message:'Request unavailable.';isError=true;}
  finally{busy=false;root.removeAttribute('aria-busy');render();}
}
async function write(op:string,input:Record<string,unknown>,open=false,destination?:string) {
  const proposal=typeof input.proposal==='string'?model?.proposals[input.proposal]:undefined;
  const bound=proposal&&['submit','review','withdraw','apply','editProposal'].includes(op)
    ? {...input,expectedRevision:proposal.revision,expectedFingerprint:report?.fingerprint,expectedReviewRound:report?.reviewRound}:input;
  await run(async()=>{try {
    const id=await call<string>(op,{...bound,...(tab==='Graph'&&currentPortal?{portal:currentPortal}:{})});
    if(open){selected=id;inspectorPage='Details';report=null;scenario=null;selectedGraphEdge=undefined;}
    if(destination)tab=destination;
  }
    finally {await refresh();}
    historyAudit=null;auditCursor=null;auditPrevious=[];nextAudit=null;inspectorActivity=null;
    if((tab==='Proposals'||tab==='Graph'&&inspectorPage==='Review')&&model?.proposals[selected]) {
      report=null;if(openProposal(model.proposals[selected]))await inspectReport();
    }
  },'Saved');
}
type Option=readonly [string,string];
type Field={name:string;label:string;type?:string;options?:Option[];value?:unknown;optional?:boolean};
function form(title:string,fields:Field[],save:(data:Record<string,unknown>)=>unknown,submit='Save') {
  const panel=elem('form',{className:'surface'},heading(title));
  const controls=elem('div',{className:'form-grid'});
  for(const f of fields) {
    const label=elem('label',{className:'field'},elem('span',{text:f.label}));
    const control=f.options?elem('select'):f.type==='textarea'?elem('textarea'):elem('input');
    control.name=f.name;control.required=!f.optional;control.setAttribute('aria-label',f.label);
    if(control instanceof HTMLInputElement)control.type=f.type||'text';
    if(control instanceof HTMLSelectElement) {
      control.multiple=f.type==='multiple';
      if(!control.multiple) {
        const placeholder = new Option(f.optional?'None':'Choose…','');
        placeholder.disabled=!f.optional;
        placeholder.selected=true;
        control.append(placeholder);
      }
      for(const [id,text] of f.options??[]){
        const option=new Option(text,id);const role=model?.members[id];
        if(role&&text.endsWith(' · '+role))option.dataset.memberOption=role;
        control.append(option);
      }
      if(Array.isArray(f.value)) {
        for(const item of control.options)item.selected=f.value.includes(item.value);
      } else if(f.value!=null&&f.value!=='')control.value=String(f.value);
    } else if(control instanceof HTMLInputElement&&control.type==='checkbox')control.checked=Boolean(f.value);
    else if(f.value!=null)control.value=String(f.value);
    label.append(control);controls.append(label);
  }
  const submitButton=elem('button',{className:'primary',text:submit});
  panel.append(controls,submitButton);
  panel.onsubmit=e=>{e.preventDefault();const data=new FormData(panel);const out:Record<string,unknown>={};
    for(const f of fields)out[f.name]=f.type==='multiple'?data.getAll(f.name):f.type==='checkbox'?data.has(f.name):data.get(f.name);
    if(panel.closest('dialog'))composerDraft={title,project,tab,data:out};
    void save(out);
  };
  return panel;
}
function composer(panel:HTMLFormElement, title?:string, primary=false) {
  const caption=title??panel.querySelector('h2')?.textContent??'Edit';
  const dialog=elem('dialog',{className:'composer-dialog'});
  if(caption==='Reference existing record'){
    const search=elem('input');search.type='search';search.placeholder='Search authorized records';
    search.setAttribute('aria-label','Search authorized records');
    const select=panel.querySelector<HTMLSelectElement>('select[name="record"]')!;
    const choices=Array.from(select.options).map(option=>({value:option.value,text:option.text}));
    search.oninput=()=>{
      const query=search.value.trim().toLowerCase();
      select.replaceChildren(...choices.filter(option=>!option.value||option.text.toLowerCase().includes(query))
        .map(option=>new Option(option.text,option.value)));
    };
    panel.querySelector('.form-grid')?.prepend(elem('label',{className:'field'},elem('span',{text:'Search'}),search));
  }
  const open=()=>{
    dialog.showModal();
    panel.querySelector<HTMLElement>('input, textarea, select')?.focus();
    populatePeople();
  };
  const trigger=button(caption,open,primary?'primary':'');
  dialog.setAttribute('aria-label',caption);
  dialog.append(panel);
  panel.prepend(button('Close',()=>dialog.close(),'close-composer'));
  dialog.onclose=()=>{composerDraft=null;trigger.focus();};
  const draft=composerDraft;
  if(isError&&draft&&draft.project===project&&draft.tab===tab&&draft.title===panel.querySelector('h2')?.textContent) {
    panel.insertBefore(elem('p',{className:'status error',text:status}),panel.querySelector('.form-grid'));
    for(const control of panel.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('[name]')) {
      const value=draft.data[control.name];
      if(control instanceof HTMLSelectElement&&control.multiple&&Array.isArray(value)) {
        for(const option of control.options)option.selected=value.includes(option.value);
      } else if(control instanceof HTMLInputElement&&control.type==='checkbox')control.checked=Boolean(value);
      else if(typeof value==='string')control.value=value;
    }
    queueMicrotask(()=>{
      if(!dialog.isConnected||dialog.open)return;
      const menu=dialog.closest('details');
      if(menu)menu.open=true;
      open();
    });
  }
  return elem('div',{className:'composer-trigger'},trigger,dialog);
}
const field=(name:string,label:string,props:Partial<Field>={}):Field=>({name,label,...props});
const optionField=(name:string,label:string,options:Option[],props:Partial<Field>={}):Field=>field(name,label,{options,...props});
const choices=(values:string[]):Option[]=>values.map(v=>[v,v.replaceAll('_',' ')]);
const box=(title:string,...body:Node[])=>elem('section',{className:'surface'},heading(title),...body);
const row=(...body:Node[])=>elem('div',{className:'row'},...body);
const pill=(text:string)=>elem('span',{className:'pill',text});
const label=(text:string)=>elem('span',{text});
function options(items:Record<string,{id:string;title:string;archived?:boolean;initiative?:string}>, scoped=false):Option[]{
  return Object.values(items).filter(x=>!x.archived&&(!scoped||!initiative||x.initiative===initiative)).map(x=>[x.id,x.title]);
}
function visible<T extends {id:string;title:string;initiative?:string}>(items:Record<string,T>) {
  return Object.values(items).filter(x=>(!initiative||!x.initiative||x.initiative===initiative)&&x.title.toLowerCase().includes(query.toLowerCase()));
}
function name(id:string) {
  const s=model!;
  return (s.decisions[id]??s.actions[id]??s.milestones[id]??s.meetings[id]??s.initiatives[id]??s.collaboration.documents?.[id])?.title??s.proposals[id]?.alternative??s.proposals[id]?.content.title??id;
}
function change(next:string,id='') {composerDraft=null;planningOpen=false;if(next==='Graph'&&id){relationshipFilter='';graphType='';graphStatus='';}linkSource='';linkTarget='';editingLink='';selectedGraphEdge=undefined;browseGraph=false;graphView.camera=undefined;focused=false;highlightedPath=[];highlightedRelations=[];scenario=null;plan=null;clearSource();suggestedTitle='';suggestedDue='';tab=next;selected=id;query='';report=null;inspectorPage='Details';inspectorActivity=null;status='';isError=false;render();}
const navIcons:Record<string,Icon>={Graph:'map',Decisions:'decision',Proposals:'proposal',Evidence:'document',
  Actions:'action',Inbox:'inbox',History:'history',Planning:'initiative',Search:'search',Settings:'settings',Administration:'shield'};
function navItem(t:string) {
  const b=iconButton(t==='Graph'?'Decision map':t,navIcons[t],()=>change(t));
  const pending=t==='Inbox'&&model?attentionCount(model):0;
  if(pending){b.append(elem('span',{className:'nav-count',text:String(pending)}));b.setAttribute('aria-label',`Inbox, ${pending} waiting`);}
  if(tab===t)b.setAttribute('aria-current','page');return b;
}
// Table cells may carry a semantic tone (pass/fail) or a diff role (old/new value).
type Cell=string|{text:string;tone?:string;className?:string};
function table(head:string[],rows:Cell[][]) {
  const t=elem('table');
  const headingRow=elem('tr',{},...head.map(text=>{const cell=elem('th',{text});cell.scope='col';return cell;}));
  const body=rows.map(c=>elem('tr',{},...c.map(value=>{
    if(typeof value==='string')return elem('td',{text:value});
    const cell=elem('td',{text:value.text,className:value.className});
    if(value.tone)cell.dataset.tone=value.tone;
    return cell;
  })));
  t.append(elem('thead',{},headingRow),elem('tbody',{},...body));
  const scroll=elem('div',{className:'table-scroll'},t);scroll.tabIndex=0;scroll.setAttribute('aria-label',head.join(', '));return scroll;
}
function openDetails(id:string) {clearSource();selected=id;render();}
const fieldTitle=(key:string)=>({budget:'Budget',currency:'Currency',date:'Target date',dependencies:'Dependencies',owner:'Owner',rationale:'Rationale',title:'Title',evidenceMeetings:'Supporting evidence',evidenceNote:'Evidence note'}[key]??recordState(key));
function diffValue(s:Model,key:string,value:unknown){return key==='owner'&&typeof value==='string'?personName(s,value):format(value);}
function format(value:unknown):string {return value==null?'—':Array.isArray(value)?value.map(x=>name(String(x))).join(', ')||'—':typeof value==='object'?JSON.stringify(value):String(value);}
function listPanel(title:string,rows:Node[]) {return box(title,...(rows.length?rows:[sub('No matching records.') ]));}
function workspacePage() {
  const select=box('Choose a workspace',...workspaces.map(w=>row(button(w.title,()=>run(()=>go(w.id))))));
  if(workspaceCursor)select.append(button('More workspaces',()=>run(()=>loadWorkspaces(true))));
  if(!workspaces.length)select.append(sub('Workspaces appear here after you are added as a member.'));
  // ADR-0007: an optional fictional sandbox so one person can explore every part of decifold.
  const sample=box('Explore a sample organization',
    sub('See decifold with fictional data: decisions with version history, a proposal waiting for your independent review, nested Portals, dependencies, Decision Checks and actions you can connect to Jira.'),
    sub('Everyone marked “(sample)” is fictional. You are the only real member, and you can delete the sample at any time.'),
    button('Open sample workspace',()=>run(async()=>{
      const opened=await call<{id:string;created:boolean}>('createSampleWorkspace');
      sampleGuide=true;await go(opened.id);
    }),'primary'));
  sample.classList.add('sample-offer');
  const create=canCreate?[form('Create a workspace',[field('title','Workspace name',{value:'Organization'})],data=>run(async()=>go(await call<string>('createWorkspace',data))),'Create workspace')]:[];
  return workspaces.length?[select,...create,sample]:[sample,select,...create];
}
let sampleGuide=false;
let sampleDeleteArmed=false;
/** Labels a fictional sample workspace and guides one person through the full decision lifecycle. */
function sampleBanner(s:Model):HTMLElement {
  const info=s.collaboration.sample!;
  const proposal=s.proposals[info.tour.proposal];
  const steps:{title:string;text:string;done?:boolean;label:string;go:()=>unknown}[]=[
    {title:'Explore the organization',text:'Product › Mobile app, Go-to-market and a Finance Portal restricted to two people, each with its own decision map.',label:'Open map',go:()=>change('Graph')},
    {title:'Read why a decision was made',text:'Spring launch date has two published versions, the rationale for each, and an alternative closed as not selected.',label:'Open decision',go:()=>change('Decisions',info.tour.decision)},
    {title:'Review a proposal assigned to you',text:'Maya Chen (sample) proposes moving the launch. You are the designated independent reviewer: check the changes and impact, then approve, request changes or reject.',
      done:Boolean(proposal&&(proposal.approved.includes(s.actor)||proposal.state==='APPLIED'||proposal.reviews?.some(r=>r.actor===s.actor))),label:'Open proposal',go:()=>openProposalRecord(info.tour.proposal)},
    {title:'Publish it and see the ripple effect',text:'After approval, publish the new version. Linked work is asked to reassess, and the impact report shows the affected actions, milestone and rules.',
      done:proposal?.state==='APPLIED',label:'Open proposal',go:()=>openProposalRecord(info.tour.proposal)},
    {title:'Propose a change yourself',text:'Propose a new Spring campaign budget. It waits for a fictional reviewer, who never acts: decifold never lets you approve your own proposal. In a real workspace, a colleague reviews it.',
      done:Object.values(s.proposals).some(p=>p.author===s.actor),label:'Open budget',go:()=>change('Decisions',info.tour.budget)},
    {title:'Connect the work to Jira',text:'Create or link a Jira issue for Prepare launch campaign with your own Jira access. The issue’s Decision panel then shows why the work exists.',
      done:Boolean(s.actions[info.tour.action]?.jira),label:'Open action',go:()=>change('Actions',info.tour.action)},
    ...(rovoEnabled?[{title:'Ask Rovo',text:'Ask the Decifold agent what changing the launch date would affect.',label:'Ask Decifold',
      go:()=>run(()=>rovo.open({type:'forge',agentKey:'decifold-agent',agentName:'Decifold',prompt:'What would changing the Spring launch date affect?'}))}]:[]),
  ];
  const tracked=steps.filter(step=>step.done!==undefined);
  const admin=s.members[s.actor]==='admin';
  const remove=!admin?[]:sampleDeleteArmed?[
    button('Delete sample permanently',()=>run(async()=>{
      await call('privacyErase',{workspace:s.id,confirmation:`ERASE ${s.title}`,revision:s.revision});
      sampleDeleteArmed=false;sampleGuide=false;project='';model=null;clearSource();clearJiraStatuses();clearProfiles();await loadWorkspaces();
    },'Sample workspace erasure queued.'),'danger'),
    button('Cancel',()=>{sampleDeleteArmed=false;render();})]:
    [button('Delete sample',()=>{sampleDeleteArmed=true;render();})];
  const banner=elem('section',{className:'sample-banner'},
    elem('div',{className:'sample-banner-head'},
      elem('div',{className:'sample-banner-text'},elem('strong',{text:'Sample workspace'}),
        elem('span',{className:'muted',text:'Northwind Outdoor and everyone marked “(sample)” are fictional. What you do here is real and recorded in this workspace’s history.'})),
      elem('div',{className:'sample-banner-actions'},
        button(sampleGuide?'Hide guide':`Guided tour · ${tracked.filter(step=>step.done).length} of ${tracked.length}`,()=>{sampleGuide=!sampleGuide;render();}),...remove)));
  banner.setAttribute('aria-label','Sample workspace');
  if(sampleGuide)banner.append(elem('ol',{className:'sample-steps'},...steps.map(step=>{
    const item=elem('li',{className:step.done?'is-done':''},
      elem('div',{className:'sample-step-text'},elem('strong',{text:step.title}),elem('span',{className:'muted',text:step.text})),
      step.done?elem('span',{className:'sample-step-state',text:'Done'}):button(step.label,step.go));
    return item;
  })));
  return banner;
}
function meetingIntake(meeting:Workspace['meetings'][string],editor:boolean) {
  const panel=box('Source review',sub('Review suggested records before creating anything. Confluence text appears only in this preview.'));
  if(editor)panel.append(button('Draft from meeting notes',()=>run(async()=>{
    showSource({meeting:meeting.id,draft:await call<IntakeDraft>('draftMeeting',{meeting:meeting.id})});
  })));
  panel.append(button('Read linked Confluence page',()=>run(async()=>{
    sourceDraft=null;
    const payload=await call<{title:string;draft:IntakeDraft;sourceChanged?:boolean}|null>('readSource',{meeting:meeting.id});
    if(!payload)throw new Error('Confluence source unavailable.');
    showSource({meeting:meeting.id,...payload});
  })));
  if(editor)panel.append(form('Link a Confluence source',[field('pageId','Confluence page ID')],data=>run(async()=>{
    sourceDraft=null;
    const payload=await call<{title:string;draft:IntakeDraft}>('attachSource',{...data,meeting:meeting.id});
    showSource({meeting:meeting.id,...payload});
  },'Confluence source linked'),'Link and preview'));
  panel.append(form('Preview Confluence page',[field('pageId','Page ID')],data=>run(async()=>{
    clearSource();
    const payload=await call<{title:string;draft:IntakeDraft}>('previewConfluence',data);
    showSource({meeting:meeting.id,...payload});
  }),'Preview page'));
  const result=sourceDraft?.meeting===meeting.id?sourceDraft:null;
  if(!result)return panel;
  const {draft}=result;
  const local=draft.source.kind==='meetingNotes';
  const cite=(part:{value:string|null;citation:{line:number;excerpt:string}|null})=>
    part.citation?`${part.value} · line ${part.citation.line}`:'Unknown';
  panel.append(elem('h3',{text:result.title??'Drafts from meeting notes'}));
  if(result.sourceChanged)panel.append(sub('This page has changed since it was linked. The preview shows the current page.'));
  for(const warning of draft.warnings)panel.append(sub(warning));
  if(!draft.decisions.length&&!draft.actions.length)panel.append(sub('No explicitly marked decisions or actions were found.'));
  for(const d of draft.decisions)panel.append(row(label('Decision · '+cite(d.statement)),sub('Rationale · '+cite(d.rationale)),
    ...(local&&editor&&d.statement.value?[button('Prepare decision',()=>{
      change('Decisions');initiative=meeting.initiative??'';suggestedTitle=d.statement.value??'';render();
    })]:[])));
  for(const a of draft.actions)panel.append(row(label('Action · '+cite(a.summary)),
    sub(`Owner as written · ${cite(a.owner)} · Due · ${cite(a.dueDate)}`),
    ...(local&&editor&&a.summary.value?[button('Prepare action',()=>{
      change('Actions');initiative=meeting.initiative??'';suggestedTitle=a.summary.value??'';suggestedDue=a.dueDate.value??'';render();
    })]:[])));
  return panel;
}
function initiativesAndMeetings(s:Model,editor:boolean) {
  const detail=s.meetings[selected];
  return [registerPanel('Historical evidence',visible(s.meetings).map(m=>registerRow(m.id,m.title,()=>openDetails(m.id),null,[m.initiative?name(m.initiative):null,m.date??'No date']))),
    ...(detail?[box(detail.title,elem('p',{className:'note',text:detail.notes}),sub(`Organizer ${detail.organizer??'Unknown'} · ${detail.timeZone??'UTC'}`),
      ...(detail.description?[sub(detail.description)]:[]),
      ...(detail.time?[sub('Time '+detail.time)]:[]),
      ...(detail.agenda?[elem('p',{className:'note',text:detail.agenda})]:[]),
      ...(detail.followUps?.length?[elem('h3',{text:'Follow-ups'}),...detail.followUps.map(entry=>row(
        elem('p',{className:'note',text:entry.notes}),sub(when(entry.at))))]:[]),
      ...(detail.participants?.length?[sub('Participants: '+detail.participants.join(', '))]:[]),
      ...(detail.follows?[sub('Follows '+name(detail.follows))]:[]),
      // Records decided in this meeting, as one spaced group of links.
      elem('div',{className:'button-group meeting-links'},
        ...Object.values(s.decisions).filter(d=>d.meeting===detail.id).map(d=>button(d.title,()=>change('Decisions',d.id))),
        ...Object.values(s.actions).filter(a=>a.sourceMeeting===detail.id).map(a=>button(a.title,()=>change('Actions',a.id))),button('View on map',()=>change('Graph',detail.id)))),meetingIntake(detail,false),

      ]:[]),
    ...(editor?[
    ...(!initiative||canManageInitiative(s,s.actor,initiative)?[form(initiative?'Edit initiative':'New initiative',[field('title','Name',{value:s.initiatives[initiative]?.title}),
      optionField('owner','Owner',members(s),{optional:true,value:s.initiatives[initiative]?.owner})],
      data=>write(initiative?'updateInitiative':'initiative',{...data,id:initiative}),initiative?'Update initiative':'Add initiative')]:[])]:[])];
}
function writableInitiatives(s:Model) {return options(s.initiatives).filter(([id])=>canEditInitiative(s,s.actor,id));}
function members(s:Model,reviewers=false):Option[] {return Object.entries(s.members).filter(([,v])=>!reviewers||v!=='viewer').map(([id,role])=>[id,`${people.get(id)??(id===s.actor?'You':id)} · ${role}`]);}
function contentFields(s:Model,author:string,existing?:Workspace['proposals'][string]['content'],reviewers?:string[],scope?:string):Field[] {
  return [field('title','Decision title',{value:existing?.title}),field('rationale','Rationale',{type:'textarea',value:existing?.rationale}),
    optionField('owner','Owner',members(s),{value:existing?.owner??s.actor}),
    field('date','Target date',{type:'date',optional:true,value:existing?.date}),
    field('budget','Budget (minor currency units)',{type:'number',optional:true,value:existing?.budget}),
    field('currency','Currency code',{optional:true,value:existing?.currency}),
    optionField('dependencies','Decision dependencies',options(s.decisions),{type:'multiple',optional:true,value:existing?.dependencies}),
    field('evidenceNote','Evidence note',{type:'textarea',optional:true,value:existing?.evidenceNote}),
    optionField('reviewers','Independent reviewers',members(s,true).filter(([id])=>id!==author&&id!==s.actor&&canEditInitiative(s,id,scope)),{type:'multiple',optional:true,value:reviewers})];
}
function proposalForm(s:Model,d:Workspace['decisions'][string],onMap=false){
  const current=d.head?s.versions[d.head].content:undefined;
  return form(d.head?'Propose a change':'Propose initial publication',[...contentFields(s,s.actor,current??{
    title:d.title,rationale:'',owner:s.actor,date:null,budget:null,currency:null,dependencies:[],evidenceMeetings:d.meeting?[d.meeting]:[],
  },undefined,d.initiative),field('alternative','Alternative name (optional)',{optional:true})],data=>run(async()=>{
    selected=await call<string>('proposal',{...data,decision:d.id});
    tab=onMap?'Graph':'Proposals';inspectorPage=onMap?'Review':'Details';report=null;
    await refresh();await inspectReport();
  },'Proposal created'),'Create draft');
}
// Shared record-view building blocks for the Decisions, Proposals and Actions screens.
// They reuse the map inspector vocabulary (eyebrow, properties, sections) so every view reads alike.
function recordHeader(kind:string,title:string,badges:Node[],tools:Node[]=[]) {
  const header=elem('div',{className:'record-header'},elem('div',{className:'record-eyebrow',text:kind}),heading(title));
  if(badges.length)header.append(elem('div',{className:'record-badges'},...badges));
  if(tools.length)header.append(elem('div',{className:'record-toolbar'},...tools));
  return header;
}
function registerPanel(title:string,rows:Node[],...lead:Node[]) {
  const panel=elem('section',{className:'surface register'},elem('div',{className:'register-heading'},heading(title),elem('span',{className:'register-count',text:String(rows.length)})),...lead);
  panel.append(...(rows.length?rows:[sub('No matching records.')]));
  return panel;
}
function registerRow(id:string,title:string,open:()=>unknown,status:Node|null,meta:(Node|string|null|undefined|false)[]) {
  const link=button(title,open,'link register-title');
  const details=meta.filter((item):item is Node|string=>Boolean(item));
  const row=elem('div',{className:'register-row'},elem('div',{className:'register-main'},link,
    ...(details.length?[elem('div',{className:'register-meta'},...details.flatMap((item,index)=>index?[elem('span',{className:'meta-separator',text:'·'}),item]:[item]))]:[])),
    ...(status?[status]:[]));
  if(id===selected){row.classList.add('is-selected');link.setAttribute('aria-current','true');}
  return row;
}
function segmented(label:string,options:[string,string][],value:string,choose:(next:string)=>void) {
  const group=elem('div',{className:'segmented'});group.setAttribute('role','group');group.setAttribute('aria-label',label);
  for(const [id,text] of options){
    const control=button(text,()=>choose(id));control.setAttribute('aria-pressed',String(id===value));group.append(control);
  }
  return group;
}
function recordProperties(){return elem('dl',{className:'inspector-properties record-properties'});}
function callout(text:string,tone='amber'){const note=elem('p',{className:'callout',text});note.dataset.tone=tone;return note;}
const today=()=>new Date().toISOString().slice(0,10);
function dueLabel(due:string|null|undefined,done=false) {
  if(!due)return null;
  const late=!done&&due<today();
  const text=elem('span',{className:'due-date'+(late?' is-overdue':''),text:late?`Overdue · ${due}`:`Due ${due}`});
  return text;
}
function decisionState(d:Workspace['decisions'][string]){return d.archived?'ARCHIVED':d.supersededBy?'SUPERSEDED':d.head?'ACTIVE':'DRAFT';}
function openProposalRecord(id:string){change('Proposals',id);if(model?.proposals[id]&&openProposal(model.proposals[id]))void run(inspectReport);}
let decisionFilter='';
let proposalFilter='';
type RecordOrder={field:string;direction:SortDirection;open:boolean};
const recordOrders:Record<string,RecordOrder>={};
function resetRecordOrders(){for(const key of Object.keys(recordOrders))delete recordOrders[key];}
function recordOrder(kind:string){return recordOrders[kind]??={field:'none',direction:'asc',open:false};}
function registerOptions(kind:string,fields:[string,string][],...filters:Node[]){
  const order=recordOrder(kind);
  const sort=elem('select');sort.setAttribute('aria-label',`Sort ${kind.toLowerCase()} by`);
  sort.append(...[['none','Default order'],['title','Title'],['status','Status'],...fields].map(([id,label])=>new Option(label,id)));
  sort.value=order.field;sort.onchange=()=>{order.field=sort.value;order.open=true;render();};
  const menu=elem('details',{className:'register-options'},elem('summary',{text:'View options'}),
    elem('div',{className:'register-options-menu'},...filters,elem('label',{className:'sort-property'},'Sort by',sort),
      segmented(`Sort ${kind.toLowerCase()} direction`,[['asc','Ascending'],['desc','Descending']],order.direction,next=>{order.direction=next as SortDirection;if(order.field==='none')order.field='title';order.open=true;render();})));
  menu.open=order.open;menu.ontoggle=()=>{if(menu.isConnected)order.open=menu.open;};
  menu.onkeydown=event=>{if(event.key==='Escape'){menu.open=false;menu.querySelector('summary')?.focus();}};
  return menu;
}

let compareSelection:{decision:string;from:string;to:string}|null=null;
// Field-by-field comparison of any two published versions (client-side, from authorized snapshots).
function versionComparison(s:Model,id:string) {
  const versions=Object.entries(s.versions).filter(([,v])=>v.decision===id).sort((a,b)=>a[1].number-b[1].number);
  if(versions.length<2)return null;
  const options:Option[]=versions.map(([key,v])=>[key,`Version ${v.number}`]);
  const chosen=compareSelection?.decision===id?compareSelection:{decision:id,from:versions.at(-2)![0],to:versions.at(-1)![0]};
  const picker=form('Compare versions',[optionField('from','From',options,{value:chosen.from}),optionField('to','To',options,{value:chosen.to})],
    data=>{compareSelection={decision:id,from:String(data.from),to:String(data.to)};render();},'Compare');
  picker.classList.add('inline-form','compare-form');picker.querySelector('h2')?.remove();
  const section=inspectorSection('Compare versions',picker);
  const from=s.versions[chosen.from],to=s.versions[chosen.to];
  if(compareSelection?.decision===id&&from&&to){
    const fields=[...new Set([...Object.keys(from.content),...Object.keys(to.content)])].sort() as (keyof typeof from.content)[];
    const changed=fields.filter(key=>JSON.stringify(from.content[key])!==JSON.stringify(to.content[key]));
    section.append(changed.length?table(['Field',`Version ${from.number}`,`Version ${to.number}`],changed.map(key=>[fieldTitle(key),
      {text:diffValue(s,key,from.content[key]),className:'diff-old'},{text:diffValue(s,key,to.content[key]),className:'diff-new'}])):
      sub('These versions have identical content.'));
  }
  return section;
}
// Chronological record: publications, review outcomes with reasons, and closed alternatives.
function decisionTimeline(s:Model,id:string) {
  type Event={at:string;actor:string;text:string;reason?:string;tone:string};
  const events:Event[]=[];
  for(const v of Object.values(s.versions))if(v.decision===id)
    events.push({at:v.at,actor:v.appliedBy,text:`Published version ${v.number}`,tone:'PUBLISHED'});
  const verbs={APPROVE:'Approved',CHANGES:'Requested changes to',REJECT:'Rejected'} as const;
  const tones={APPROVE:'APPROVED',CHANGES:'CHANGES_REQUESTED',REJECT:'REJECTED'} as const;
  for(const p of Object.values(s.proposals))if(p.decision===id){
    const title=p.alternative??p.content.title;
    for(const entry of p.reviews??[])events.push({at:entry.at,actor:entry.actor,text:`${verbs[entry.outcome]} “${title}”`,reason:entry.reason,tone:tones[entry.outcome]});
    if(p.resolution)events.push({at:p.resolution.at,actor:p.resolution.actor,text:`Closed “${title}” as not selected`,reason:p.resolution.reason,tone:'NOT_SELECTED'});
  }
  if(!events.length)return null;
  events.sort((a,b)=>b.at.localeCompare(a.at));
  return inspectorSection('Timeline',...events.slice(0,30).map(event=>{
    const marker=elem('span',{className:'timeline-dot'});marker.dataset.tone=stateTones[event.tone]??'neutral';
    return elem('div',{className:'timeline-event'},marker,elem('div',{className:'timeline-body'},
      elem('div',{className:'comment-meta'},person(s,event.actor),elem('small',{text:stamp(event.at)})),
      elem('p',{text:event.text}),...(event.reason?[elem('p',{className:'note timeline-reason',text:event.reason})]:[])));
  }));
}
function decisions(s:Model,editor:boolean) {
  const d=s.decisions[selected];
  // Search covers the published rationale, evidence note, owner and initiative, not only titles.
  const needle=query.trim().toLowerCase();
  const matches=Object.values(s.decisions).filter(x=>{
    if(initiative&&x.initiative&&x.initiative!==initiative)return false;
    if(decisionFilter&&decisionState(x)!==decisionFilter)return false;
    if(!needle)return true;
    const content=x.head?s.versions[x.head]?.content:undefined;
    return [x.title,content?.rationale,content?.evidenceNote,content?personName(s,content.owner):'',x.initiative?name(x.initiative):'']
      .join(' ').toLowerCase().includes(needle);
  });
  const counts=new Map<string,number>();
  for(const x of Object.values(s.decisions))if(!initiative||!x.initiative||x.initiative===initiative)counts.set(decisionState(x),(counts.get(decisionState(x))??0)+1);
  const decisionFilters:[string,string][]=[['','All'],...['ACTIVE','DRAFT','SUPERSEDED','ARCHIVED'].filter(state=>counts.get(state)||state===decisionFilter)
    .map((state):[string,string]=>[state,`${recordState(state)} ${counts.get(state)??0}`])];
  const order=recordOrder('Decisions');
  const ordered=sortRecords(matches,x=>order.field==='title'?x.title:order.field==='status'?decisionState(x):
    order.field==='review'?x.review?.due:order.field==='date'?s.versions[x.head??'']?.content.date:null,order.direction);
  const list=registerPanel('Decision register',ordered.map(x=>{
    const version=x.head?s.versions[x.head]:undefined;
    const pending=Object.values(s.proposals).filter(p=>p.decision===x.id&&openProposal(p)).length;
    return registerRow(x.id,x.title,()=>openDetails(x.id),stateBadge(decisionState(x)),[
      version?`Version ${version.number}`:'Unpublished',
      version?person(s,version.content.owner):null,
      version?.content.date?`Target ${version.content.date}`:null,
      pending?elem('span',{className:'meta-attention',text:`${pending} open ${pending===1?'proposal':'proposals'}`}):null,
      x.review?.trigger&&x.review.due?elem('span',{className:'meta-attention',text:'Upstream change to revalidate'}):null,
    ]);
  }),registerOptions('Decisions',[['review','Review date'],['date','Target date']],segmented('Filter decisions by status',decisionFilters,decisionFilter,next=>{decisionFilter=next;render();})));
  const detail:Node[]=[];
  if(d) {
    const mayEdit=editor&&canEditInitiative(s,s.actor,d.initiative);
    const active=!d.archived&&!d.supersededBy;
    const current=d.head?s.versions[d.head]:null;
    const content=current?.content;
    const roles=s.collaboration.raci[d.id];
    const linked=s.graph.filter(e=>e.kind==='IMPLEMENTS'&&e.to===d.id).map(e=>s.actions[e.from])
      .filter(a=>a&&!a.archived&&a.state!=='CANCELLED');
    const tools:Node[]=[];
    if(mayEdit&&active)tools.push(composer(proposalForm(s,d),undefined,true));
    tools.push(iconButton('View on map','map',()=>change('Graph',d.id)));
    if(mayEdit&&active)tools.push(composer(responsibilities(s,d)));
    if(rovoEnabled)tools.push(button('Ask Decifold',()=>run(()=>rovo.open({type:'forge',agentKey:'decifold-agent',agentName:'Decifold',
      prompt:`Explain the decision “${d.title}”: its rationale, the alternatives considered, and what would be affected if it changed.`}))));
    const view=elem('article',{className:'surface record-view'},recordHeader('Decision',d.title,[
      stateBadge(decisionState(d)),...(current?[elem('span',{className:'version-tag',text:`Version ${current.number}`})]:[]),
    ],tools));
    const props=recordProperties();
    if(content){
      property(props,'Owner',person(s,content.owner));
      property(props,'Target date',content.date);
      if(content.budget!=null)property(props,'Budget',`${content.budget} minor units · ${content.currency??''}`.trim());
    } else property(props,'Publication','Awaiting first publication');
    if(d.initiative)property(props,'Initiative',name(d.initiative));
    if(d.meeting)property(props,'Source meeting',button(name(d.meeting),()=>change('Evidence',d.meeting),'link'));
    if(roles){
      property(props,'Accountable',person(s,roles.accountable));
      for(const role of ['responsible','consulted','informed'] as const)
        if(roles[role].length)property(props,recordState(role),peopleList(s,roles[role]));
    }
    property(props,'Execution',actionProgress(linked)??'No implementing actions');
    const linkedJira=linkedJiraActions(linked);
    if(linkedJira.length)property(props,'Jira status',jiraRefreshButton(linkedJira));
    view.append(props);
    if(content?.rationale)view.append(inspectorSection('Rationale',elem('p',{className:'note',text:content.rationale})));
    if(d.supersededBy)view.append(inspectorSection('Replaced by',button(name(d.supersededBy),()=>openDetails(d.supersededBy!),'link')));
    const open=Object.values(s.proposals).filter(p=>p.decision===d.id&&openProposal(p));
    if(open.length)view.append(inspectorSection('Open proposals',...open.map(p=>elem('div',{className:'linked-row'},
      button(p.alternative??p.content.title,()=>openProposalRecord(p.id),'link'),
      elem('span',{className:'linked-meta',text:`${p.approved.length} of ${p.reviewers.length} approved`}),stateBadge(p.state)))));
    const considered=Object.values(s.proposals).filter(p=>p.decision===d.id&&(p.resolution||p.state==='REJECTED'));
    if(considered.length)view.append(inspectorSection('Considered alternatives',...considered.map(p=>{
      const why=p.resolution?.reason??(p.reviews??[]).filter(entry=>entry.outcome==='REJECT').at(-1)?.reason;
      return elem('div',{className:'considered'},elem('div',{className:'linked-row'},
        button(p.alternative??p.content.title,()=>openProposalRecord(p.id),'link'),stateBadge(proposalState(p))),
        ...(why?[elem('p',{className:'note considered-reason',text:why})]:[]));
    })));
    view.append(decisionDependencies(s,d.id,content?.dependencies??[]));
    if(linked.length)view.append(inspectorSection('Implementing actions',...linked.map(a=>elem('div',{className:'linked-row'},
      button(a.title,()=>change('Actions',a.id),'link'),...(a.assignee?[person(s,a.assignee)]:[]),stateBadge(executionState(a))))));
    view.append(decisionReviewPanel(s,d.id,mayEdit));
    if(d.head)view.append(decisionVersions(s,d.id));
    const compare=versionComparison(s,d.id);if(compare)view.append(compare);
    const timeline=decisionTimeline(s,d.id);if(timeline)view.append(timeline);
    detail.push(view);
  }
  if(editor&&permits('content.decisions'))detail.push(newDecisionForm(s));
  return [list,...detail];
}
// Decision-level dependencies: published content dependencies plus structured graph edges, in both directions.
function decisionDependencies(s:Model,id:string,dependencies:string[]) {
  const rows:Node[]=[];
  const entry=(other:string,relation:string,tone:string)=>{
    const tag=elem('span',{className:'relation-tag',text:relation});tag.style.setProperty('--edge-tone',tone);
    const target=s.decisions[other]?button(name(other),()=>openDetails(other),'link'):recordJump(s,other);
    return elem('div',{className:'linked-row'},tag,target);
  };
  for(const other of dependencies)if(s.decisions[other])rows.push(entry(other,'Depends on',edgeTone('DEPENDS_ON')));
  for(const [other,d] of Object.entries(s.decisions))if(other!==id&&d.head&&s.versions[d.head]?.content.dependencies.includes(id))
    rows.push(entry(other,'Required by',edgeTone('DEPENDS_ON')));
  for(const edge of s.graph)if(['DEPENDS_ON','BLOCKS'].includes(edge.kind)&&(edge.from===id||edge.to===id)){
    const other=edge.from===id?edge.to:edge.from;
    const inverse:Record<string,string>={DEPENDS_ON:'Required by',BLOCKS:'Blocked by'};
    rows.push(entry(other,edge.from===id?relationName(edge.kind):inverse[edge.kind],edgeTone(edge.kind)));
  }
  return inspectorSection('Dependencies',...(rows.length?rows:[sub('No decision dependencies.')]));
}
function newDecisionForm(s:Model,onMap=false) {
  return form('New decision',[optionField('initiative','Initiative',writableInitiatives(s),{value:initiative}),
    field('title','Decision title',{value:suggestedTitle})],
    data=>write('decision',data,true,onMap?'Graph':'Decisions'),'Add decision');
}
async function inspectReport(){
  const p=model?.proposals[selected], decision=p&&model?.decisions[p.decision];
  report=decision&&(decision.archived||decision.supersededBy)?null:await call<Report>('preview',{proposal:selected});
  if(report&&(report.proposalRevision!==p?.revision||report.reviewRound!==p?.reviewRound)) {
    report=null;
    await refresh();
    throw new Error('The proposal changed. Open it again to view and review the latest revision.');
  }
}
const openProposal=(p:Workspace['proposals'][string])=>!['APPLIED','WITHDRAWN','REJECTED'].includes(p.state);
function proposals(s:Model,editor:boolean){
  const p=s.proposals[selected];
  const awaiting=(x:Workspace['proposals'][string])=>x.state==='IN_REVIEW'&&x.reviewers.includes(s.actor)&&!x.approved.includes(s.actor);
  const pending=Object.values(s.proposals).filter(awaiting).length;
  const candidates=visible(Object.fromEntries(Object.values(s.proposals).map(x=>[x.id,{...x,title:x.content.title,initiative:s.decisions[x.decision]?.initiative}])))
    .filter(x=>!mine||awaiting(s.proposals[x.id]));
  const states=[...new Set([...candidates.map(x=>proposalState(s.proposals[x.id])),...(proposalFilter?[proposalFilter]:[])])];
  const statusFilters:[string,string][]=[['','All'],...states.map((state):[string,string]=>[state,recordState(state)])];
  const order=recordOrder('Proposals');
  const rows=sortRecords(candidates.filter(x=>!proposalFilter||proposalState(s.proposals[x.id])===proposalFilter),x=>{
    const item=s.proposals[x.id];return order.field==='title'?item.alternative??x.title:order.field==='status'?proposalState(item):order.field==='date'?item.content.date:null;
  },order.direction).map(x=>{
    const item=s.proposals[x.id];
    return registerRow(x.id,item.alternative??x.title,()=>run(async()=>{selected=x.id;report=null;scenario=null;if(openProposal(item))await inspectReport();}),
      stateBadge(proposalState(item)),[
        s.decisions[item.decision]&&name(item.decision)!==(item.alternative??x.title)?`For ${name(item.decision)}`:null,
        `Revision ${item.revision}`,
        item.reviewers.length&&openProposal(item)?`${item.approved.length} of ${item.reviewers.length} approved`:null,
        awaiting(item)?elem('span',{className:'meta-attention',text:'Needs your review'}):null,
      ]);
  });
  const list=registerPanel('Change proposals',rows,registerOptions('Proposals',[['date','Target date']],
    segmented('Filter proposals by status',statusFilters,proposalFilter,next=>{proposalFilter=next;selected='';report=null;render();}),
    segmented('Proposal filter',[['all','All proposals'],['mine',`Needs my review (${pending})`]],mine?'mine':'all',
      next=>{mine=next==='mine';selected='';report=null;render();})));
  return p?[list,proposalDetail(s,p,editor)]:[list];
}
// Review lifecycle as a compact stepper; terminal or returned states are shown on the step they interrupt.
function reviewStepper(p:Workspace['proposals'][string]) {
  const steps=['Draft','In review','Approved','Applied'];
  const position:Record<string,number>={DRAFT:0,CHANGES_REQUESTED:1,IN_REVIEW:1,REJECTED:1,APPROVED:2,APPLIED:3,WITHDRAWN:0};
  const at=position[p.state]??0;
  const list=elem('ol',{className:'review-steps'});list.setAttribute('aria-label','Review progress');
  steps.forEach((step,index)=>{
    const interrupted=index===at&&['CHANGES_REQUESTED','REJECTED','WITHDRAWN'].includes(p.state);
    const item=elem('li',{text:interrupted?recordState(p.state):step});
    item.dataset.step=index<at||index===at&&p.state==='APPLIED'?'done':index===at?'current':'upcoming';
    if(interrupted)item.dataset.tone=stateTones[p.state]??'neutral';
    if(index===at)item.setAttribute('aria-current','step');
    list.append(item);
  });
  return list;
}
const proposalState=(p:Workspace['proposals'][string])=>p.resolution?'NOT_SELECTED':p.state;
function reviewHistory(s:Model,p:Workspace['proposals'][string]) {
  const entries=(p.reviews??[]).slice().reverse();
  if(!entries.length)return null;
  const tone={APPROVE:'APPROVED',CHANGES:'CHANGES_REQUESTED',REJECT:'REJECTED'} as const;
  return inspectorSection('Review outcomes',...entries.map(entry=>elem('div',{className:'comment'},
    elem('div',{className:'comment-meta'},person(s,entry.actor),stateBadge(tone[entry.outcome]),
      elem('small',{text:`${stamp(entry.at)} · revision ${entry.revision}`})),
    ...(entry.reason?[elem('p',{className:'note',text:entry.reason})]:[]))));
}
// Other open branches that this proposal's publication could invalidate (and vice versa).
function concurrentProposals(s:Model,p:Workspace['proposals'][string],current:Report) {
  const touched=new Set(current.impact.map(hit=>hit.id));
  const others=Object.values(s.proposals).filter(other=>other.id!==p.id&&openProposal(other)&&!other.resolution&&
    (other.decision===p.decision||touched.has(other.decision)));
  if(!others.length)return elem('span');
  return inspectorSection('Concurrent proposals',
    callout('Publishing one of these returns the others to draft when their reviewed impact changes.','neutral'),
    ...others.map(other=>elem('div',{className:'linked-row'},button(other.alternative??other.content.title,()=>openProposalRecord(other.id),'link'),
      elem('span',{className:'linked-meta',text:other.decision===p.decision?'Same decision':`Affects ${name(other.decision)}`}),stateBadge(other.state))));
}
function reviewerList(s:Model,p:Workspace['proposals'][string]) {
  if(!p.reviewers.length)return sub('No independent reviewers assigned.');
  return elem('div',{className:'reviewer-list'},...p.reviewers.map(id=>{
    const approved=p.approved.includes(id);
    const latest=(p.reviews??[]).filter(entry=>entry.actor===id&&entry.round===p.reviewRound).at(-1);
    const returned=!approved&&latest&&latest.outcome!=='APPROVE'&&['CHANGES_REQUESTED','REJECTED'].includes(p.state)?latest:undefined;
    const state=elem('span',{className:'reviewer-state',text:approved?'Approved':returned?.outcome==='REJECT'?'Rejected':
      returned?'Requested changes':p.state==='IN_REVIEW'?'Awaiting review':'Not yet reviewed'});
    state.dataset.tone=approved?'green':returned?.outcome==='REJECT'?'red':returned?'amber':'neutral';
    return elem('div',{className:'reviewer'},person(s,id),state);
  }));
}
function proposalDetail(s:Model,p:Workspace['proposals'][string],editor:boolean,onMap=false) {
  const scope=s.decisions[p.decision].initiative;
  editor=editor&&canEditInitiative(s,s.actor,scope);
  const home=sourcePortal(s,p.decision);
  const mayWrite=editor&&(!home||portalAccess(s,s.actor,home,true));
  const unavailable=s.decisions[p.decision].archived||Boolean(s.decisions[p.decision].supersededBy);
  const actionBar=elem('div',{className:'record-toolbar'});
  const canEdit=mayWrite&&(s.actor===p.author||s.members[s.actor]==='admin');
  if(canEdit&&permits('content.proposals')&&!unavailable&&['DRAFT','CHANGES_REQUESTED'].includes(p.state)) actionBar.append(button('Submit for review',()=>write('submit',{proposal:p.id}),'primary'));
  if(editor&&report?.reviewRound&&!unavailable&&p.state==='IN_REVIEW'&&p.reviewers.includes(s.actor)&&p.author!==s.actor&&p.revisionAuthor!==s.actor)
    actionBar.append(...(permits('gov.approve')?[button('Approve',()=>write('review',{proposal:p.id,outcome:'APPROVE'}),'primary')]:[]),
      ...(permits('gov.review')?[composer(form('Request changes',[field('reason','What needs to change',{type:'textarea'})],
        data=>write('review',{proposal:p.id,outcome:'CHANGES',reason:data.reason}),'Send back for changes'))]:[]),
      ...(permits('gov.approve')?[composer(form('Reject proposal',[field('reason','Reason for rejection',{type:'textarea'})],
        data=>write('review',{proposal:p.id,outcome:'REJECT',reason:data.reason}),'Reject proposal'))]:[]));
  if(mayWrite&&permits('gov.publish')&&report?.reviewRound&&!unavailable&&p.state==='APPROVED'){
    if(report?.constraints.some(x=>x.severity==='ADVISORY'&&x.proposed!=='PASS')||report?.structured?.some(x=>x.severity==='ADVISORY'&&x.proposed.outcome!=='PASS')) {
      const check=elem('input');check.type='checkbox';
      actionBar.append(elem('label',{className:'acknowledge'},check,' I acknowledge the advisory findings'),
        button('Apply approved change',()=>write('apply',{proposal:p.id,acknowledge:check.checked?report?.fingerprint:null}),'primary'));
    } else actionBar.append(button('Apply approved change',()=>write('apply',{proposal:p.id}),'primary'));
  }
  const closed=['APPLIED','REJECTED','WITHDRAWN'].includes(p.state);
  if(canEdit&&!closed&&!unavailable)actionBar.append(composer(form('Revise proposal',[...contentFields(s,p.author,p.content,p.reviewers,scope),
    field('alternative','Alternative name (optional)',{optional:true,value:p.alternative}),
    field('rebase','Use latest approved version',{type:'checkbox',optional:true,value:report?.stale})],
    data=>write('editProposal',{...data,proposal:p.id}),'Save revision')));
  const siblings=Object.values(s.proposals).filter(other=>other.id!==p.id&&other.decision===p.decision);
  if(canEdit&&!closed&&(p.alternative||siblings.length))actionBar.append(composer(form('Close as not selected',
    [field('reason','Why this alternative was not selected',{type:'textarea'})],
    data=>write('withdraw',{proposal:p.id,notSelected:true,reason:data.reason}),'Close proposal')));
  if(canEdit&&!closed)actionBar.append(button('Withdraw',()=>write('withdraw',{proposal:p.id}),'subtle'));
  const status=stateBadge(proposalState(p));
  status.textContent=p.state==='APPROVED'?'Approved · ready to apply':p.state==='APPLIED'?`Applied · version ${s.versions[p.result??'']?.number??''}`:recordState(proposalState(p));
  const review=elem('article',{className:'surface record-view proposal-view'});
  if(onMap)review.append(elem('div',{className:'record-header'},heading('Review status'),elem('div',{className:'record-badges'},status)));
  else review.append(recordHeader('Proposal',p.content.title,[status,
    ...(p.alternative?[elem('span',{className:'version-tag',text:p.alternative})]:[]),
    elem('span',{className:'version-tag',text:`Revision ${p.revision}`})]));
  review.append(reviewStepper(p));
  if(actionBar.childElementCount)review.append(actionBar);
  // On the map, the inspector's Details tab already lists decision, author and approvals.
  if(!onMap){
    const props=recordProperties();
    property(props,'Decision',button(name(p.decision),()=>change('Decisions',p.decision),'link'));
    property(props,'Author',person(s,p.author));
    property(props,'Approvals',recordProgress(p.approved.length,p.reviewers.length,0,'approved')??'No reviewers assigned');
    review.append(props);
  }
  review.append(inspectorSection('Reviewers',reviewerList(s,p)));
  if(p.resolution)review.append(callout(`Not selected: ${p.resolution.reason}`,'neutral'));
  if(canEdit&&['DRAFT','CHANGES_REQUESTED'].includes(p.state)&&p.reviewers.length<reviewMinimum(s,scope))
    review.append(callout('Assign eligible independent reviewers before submitting for review.'));
  if(!p.reviewRound&&(p.state==='IN_REVIEW'||p.state==='APPROVED'))
    review.append(callout('This proposal was submitted before review rounds were recorded. An editor must revise it and submit again.'));
  if(unavailable)review.append(callout('The target decision is no longer active. Publication is unavailable.','neutral'));
  if(p.reason)review.append(callout('Restore reason: '+p.reason,'neutral'));
  if(p.approvalReset)review.append(callout(p.approvalReset));
  if(!onMap)review.append(inspectorSection('Proposed rationale',elem('p',{className:'note',text:p.content.rationale})));
  if(report?.stale)review.append(inspectorSection('Three-way comparison',
    callout('The approved decision advanced. Compare all three versions and rebase for fresh review.'),
    table(['Field','Base','Current','Proposed'],Object.keys(report.proposed).map(k=>{
      const key=k as keyof Report['proposed'];const overlap=report!.conflicting.includes(key);
      return [overlap?fieldTitle(key)+' · overlap':fieldTitle(key),
        {text:diffValue(s,key,report!.base?.[key]),className:'diff-old'},{text:diffValue(s,key,report!.current?.[key]),className:'diff-old'},
        {text:diffValue(s,key,report!.proposed[key]),className:'diff-new',tone:overlap?'amber':undefined}];
    }))));
  if(report){
    review.append(inspectorSection('Proposed changes',report.diff.length?table(['Field','Current base','Proposed'],report.diff.map(x=>[fieldTitle(x.field),
      {text:diffValue(s,x.field,x.old),className:'diff-old'},{text:diffValue(s,x.field,x.new),className:'diff-new'}])):sub('No field changes.')));
    review.append(inspectorSection('Potential impact',...(report.impact.length?report.impact.map(x=>{
      const path=elem('div',{className:'impact-path'},...x.path.flatMap((id,index)=>[
        ...(index?[elem('span',{className:'impact-arrow',text:'→'})]:[]),elem('span',{className:'impact-node',text:name(id)})]));
      const scope=stateBadge(x.direct?'DIRECT':'INDIRECT');
      return elem('div',{className:'impact-row'},path,elem('div',{className:'impact-meta'},scope,
        ...(x.stakeholder?[elem('span',{className:'linked-meta',text:x.stakeholder})]:[]),
        button('Show path',()=>{change('Graph',x.path[0]);highlightedPath=x.path;highlightedRelations=x.relations;focused=false;graphType='';graphStatus='';relationshipFilter='';render();
          if(matchMedia('(max-width: 760px)').matches)root.querySelector<HTMLElement>('.map-inspector h2')?.focus();
        },'link')));
    }):[sub('No linked records in the impact path.')])));
    if(report.constraints.length)review.append(inspectorSection('Date rules',table(['Rule','Baseline','Proposed'],report.constraints.map(x=>[
      `${name(x.left)} ${x.operator} ${name(x.right)} · ${x.severity}`,
      {text:`${x.baseline} · ${x.baselineValues.map(format).join(' / ')}`,tone:outcomeTone(x.baseline)},
      {text:`${x.proposed} · ${x.proposedValues.map(format).join(' / ')}`,tone:outcomeTone(x.proposed)}]))));
  }
  if(report?.structured?.length)review.append(inspectorSection('Decision Checks',
    table(['Rule','Baseline','Proposed','Evidence'],report.structured.map(r=>[
      r.rule.kind.replaceAll('_',' ')+' · '+r.severity,{text:r.baseline.outcome,tone:outcomeTone(r.baseline.outcome)},
      {text:r.proposed.outcome,tone:outcomeTone(r.proposed.outcome)},r.proposed.evidence.reason,
    ]))));
  const alternatives=Object.values(s.proposals).filter(other=>other.id!==p.id&&other.decision===p.decision&&other.alternative);
  if(alternatives.length&&!unavailable){
    const compare=form('Compare alternatives',[
      optionField('second','Alternative',alternatives.map(other=>[other.id,other.alternative!])),
    ],data=>run(async()=>{scenario=await call<ReturnType<typeof compareScenario>>('compareAlternatives',{first:p.id,second:data.second});}),'Compare');
    compare.classList.add('inline-form');compare.querySelector('h2')?.remove();
    review.append(inspectorSection('Compare alternatives',compare));
  }
  if(scenario)review.append(inspectorSection('Scenario comparison',table(['Measure','Selected','Comparison'],[
    ['Affected records',String(scenario.baselineCounts.entities),String(scenario.proposedCounts.entities)],
    ['Stakeholders',String(scenario.baselineCounts.stakeholders),String(scenario.proposedCounts.stakeholders)],
    ['Milestones',String(scenario.baselineCounts.milestones),String(scenario.proposedCounts.milestones)],
    ['Date',scenario.date?.before??'Unknown',scenario.date?.after??'Unknown'],
    ['Budget (minor units)',format(scenario.budget?.before),format(scenario.budget?.after)],
  ]),sub(`${scenario.conflicts.introduced.length} conflicts introduced · ${scenario.conflicts.resolved.length} resolved · ${scenario.conflicts.unknown.length} unknown`)));
  if(report)review.append(concurrentProposals(s,p,report));
  const history=reviewHistory(s,p);if(history)review.append(history);
  if(report?.stale&&report.mergeDraft)review.append(inspectorSection('Merge guidance',
    sub('These values combine non-overlapping edits. Resolve overlapping fields in the draft and submit a new review.'),
    table(['Field','Suggested value'],Object.entries(report.mergeDraft).map(([field,value])=>[field,format(value)]))));
  const discussion=s.collaboration.comments[p.id]??[];
  const thread=inspectorSection('Discussion',...(discussion.length?discussion.map(comment=>elem('div',{className:'comment'},
    elem('div',{className:'comment-meta'},person(s,comment.actor),elem('small',{text:when(comment.at)})),
    elem('p',{className:'note',text:comment.text}))):[sub('No comments yet.')]));
  if(editor)thread.append(composer(form('Add a comment',[field('text','Comment',{type:'textarea'})],data=>write('comment',{...data,proposal:p.id}),'Post comment')));
  review.append(thread);
  return review;
}
const outcomeTone=(value:string)=>value==='PASS'?'green':value==='FAIL'?'red':'neutral';
let jiraProjects:{key:string;name:string}[]=[];
let jiraTypes:{id:string;name:string}[]=[];
let jiraProject='';let jiraProjectPage=0;let jiraTypePage=0;
let moreProjects=false;let moreTypes=false;
function jiraControls(a:RenderedAction,editor:boolean,onMap=false) {
  const saved=jiraResults.get(a.id);
  const panel=box('Jira execution');
  panel.classList.add('jira-controls');
  if(a.jira) {
    const stale=Boolean(saved?.checkedAt&&Date.now()-Date.parse(saved.checkedAt)>=15*60_000);
    panel.append(sub(saved?.available?`${stale?'Stale status':`${saved.key} · ${saved.state?.replaceAll('_',' ')}`} · Checked ${when(saved.checkedAt!)}`:
      saved?.temporary?'Jira is temporarily unavailable. Refresh later.':saved?'Jira issue unavailable or access denied.':'Linked issue · status unknown until refreshed'),
      button('Refresh Jira status',()=>run(async()=>{
        jiraResults.delete(a.id);
        const generation=jiraGeneration;
        const row=await call<NonNullable<typeof saved>>('jiraStatus',{action:a.id});
        if(generation!==jiraGeneration)return;
        jiraResults.set(a.id,row);
        window.setTimeout(()=>{if(generation===jiraGeneration&&jiraResults.size)render();},15*60_000);
      })));
    if(saved?.key&&!stale)panel.append(button('Open in Jira',()=>run(async()=>{
      const context=await view.getContext();
      const site=(context as {siteUrl?:string}).siteUrl;
      if(!site)throw new Error('The Jira site URL is unavailable.');
      await router.open(new URL('/browse/'+encodeURIComponent(saved.key!),site).href);
    })));
    return panel;
  }
  if(!editor)return panel;
  const recovering=a.operation?.state==='UNCERTAIN'||a.operation?.state==='SENDING';
  const link=form('Link existing issue',[field('issue','Jira issue key'),
    ...(recovering?[field('confirmRecovery','I located the issue created by the original attempt',{type:'checkbox'})]:[]) ],data=>write('jiraLink',{...data,action:a.id}),'Link issue');
  panel.append(onMap?composer(link):link);
  if(a.operation&&a.operation.state!=='FAILED') {
    panel.append(sub('Creation is unresolved. Find the created issue in Jira and link its key to verify the original attempt.'));
    if(model?.members[model.actor]==='admin'&&a.operation.state==='SENDING'&&Date.now()-Date.parse(a.operation.at)>=15*60_000)
      panel.append(button('Mark the expired attempt for recovery',()=>write('jiraReconcileExpired',{action:a.id})));
    return panel;
  }
  panel.append(button('Load Jira projects',()=>run(async()=>{
    jiraProjectPage=0;jiraTypes=[];jiraProject='';
    const result=await call<{rows:typeof jiraProjects;more:boolean}>('jiraProjects',{start:0});
    jiraProjects=result.rows;moreProjects=result.more;
  })));
  if(jiraProjects.length)panel.append(form('Choose Jira project',[optionField('project','Project',jiraProjects.map(p=>[p.key,p.name]),{value:jiraProject})],
    data=>run(async()=>{
      jiraProject=String(data.project);jiraTypePage=0;
      const r=await call<{rows:typeof jiraTypes;more:boolean}>('jiraTypes',{project:jiraProject,start:0});
      jiraTypes=r.rows;moreTypes=r.more;
    }),'Load issue types'));
  if(moreProjects)panel.append(button('More Jira projects',()=>run(async()=>{
    const next=jiraProjectPage+25;
    const r=await call<{rows:typeof jiraProjects;more:boolean}>('jiraProjects',{start:next});
    jiraProjectPage=next;jiraProjects.push(...r.rows);moreProjects=r.more;
  })));
  if(jiraTypes.length)panel.append(form('Create Jira issue',[optionField('type','Issue type',jiraTypes.map(x=>[x.id,x.name])),
    field('description','Jira description',{type:'textarea',optional:true}),
    ...(a.assignee?[field('assign','Assign the local owner in Jira',{type:'checkbox',optional:true})]:[])],
    data=>write('jiraCreate',{...data,action:a.id,project:jiraProject}),'Create in Jira'));
  if(moreTypes)panel.append(button('More Jira issue types',()=>run(async()=>{
    const next=jiraTypePage+25;
    const r=await call<{rows:typeof jiraTypes;more:boolean}>('jiraTypes',{project:jiraProject,start:next});
    jiraTypePage=next;jiraTypes.push(...r.rows);moreTypes=r.more;
  })));
  return panel;
}
// Caller-scoped batch read of linked Jira issues; results live only in this session (15-minute freshness).
let jiraAutoKey='';
let jiraGeneration=0;
function clearJiraStatuses(){
  jiraGeneration++;
  jiraResults.clear();
  jiraAutoKey='';
}
async function refreshJiraStatuses(ids:string[]) {
  const generation=jiraGeneration;
  for(let offset=0;offset<ids.length;offset+=100){
    const result=await call<{temporary:boolean;rows:Record<string,{available:boolean;key?:string;state?:string;checkedAt:string}>}>('jiraStatuses',{actions:ids.slice(offset,offset+100)});
    if(generation!==jiraGeneration)return;
    if(result.temporary)throw new Error('Jira is temporarily unavailable. Try again later.');
    for(const [id,row] of Object.entries(result.rows))jiraResults.set(id,row);
  }
  window.setTimeout(()=>{if(generation===jiraGeneration&&jiraResults.size)render();},15*60_000);
}
function linkedJiraActions(actions:RenderedAction[]){return actions.filter(action=>action.jira&&!action.archived).map(action=>action.id);}
function jiraRefreshButton(ids:string[]) {
  return iconButton(`Refresh Jira status (${ids.length})`,'history',()=>run(()=>refreshJiraStatuses(ids),'Jira status refreshed'),'subtle jira-refresh');
}
function executionState(action:RenderedAction):string {
  if(!action.jira)return action.state;
  const status=jiraResults.get(action.id);
  return status?.checkedAt&&Date.now()-Date.parse(status.checkedAt)<15*60_000?status.state??'UNKNOWN':'UNKNOWN';
}
function actionFields(a?:RenderedAction):Field[] {
  return [field('title','Action name',{value:a?.title??suggestedTitle}),
    field('description','Description',{type:'textarea',value:a?.description,optional:true}),
    field('start','Start date',{type:'date',value:a?.start,optional:true}),
    field('due','Due date',{type:'date',value:a?.due??(a?undefined:suggestedDue),optional:true}),
    optionField('priority','Priority',choices(['LOW','NORMAL','HIGH','URGENT']),{value:a?.priority,optional:true}),
    field('weight','Progress weight',{type:'number',value:a?.weight,optional:true}),
    field('durationDays','Estimated duration (days)',{type:'number',value:a?.durationDays,optional:true})];
}
function actionEditor(s:Model,a:RenderedAction) {
  const assignees=members(s);
  if(a.assignee&&!Object.hasOwn(s.members,a.assignee))assignees.unshift([a.assignee,'Former workspace member']);
  return form('Update action',[...actionFields(a),
    optionField('assignee','Assignee',assignees,{value:a.assignee,optional:true}),
    field('reason','Reason (required when changing assignee)',{optional:true}),
    optionField('state',a.jira?'Status managed by Jira':'Status',choices(a.jira?[a.state]:['NOT_STARTED','IN_PROGRESS','BLOCKED','COMPLETED','CANCELLED']),{value:a.state})],
    data=>write('updateAction',{...data,id:a.id}));
}
let actionFilter='';
function actions(s:Model,editor:boolean){
  const a=s.actions[selected];
  const eligible=Object.values(s.actions).filter(x=>(!initiative||!('initiative' in x)||x.initiative===initiative)&&!x.archived&&x.state!=='CANCELLED');
  const reassess=(id:string)=>Object.values(s.obligations).some(o=>o.action===id&&!o.resolved);
  const counts=new Map<string,number>();
  for(const x of eligible)counts.set(executionState(x),(counts.get(executionState(x))??0)+1);
  const filters:[string,string][]=[['','All'],...['NOT_STARTED','IN_PROGRESS','BLOCKED','COMPLETED','UNKNOWN']
    .filter(state=>counts.get(state)||state===actionFilter).map((state):[string,string]=>[state,`${recordState(state)} ${counts.get(state)??0}`])];
  const filtered=visible(s.actions).map(x=>s.actions[x.id]).filter(x=>!actionFilter||executionState(x)===actionFilter);
  const order=recordOrder('Actions');
  const rows=sortRecords(filtered,x=>order.field==='title'?x.title:order.field==='status'?executionState(x):
    order.field==='date'?x.due:order.field==='completion'?(executionState(x)==='UNKNOWN'?null:Number(executionState(x)==='COMPLETED')):null,order.direction).map(x=>{
    const state=executionState(x);
    return registerRow(x.id,x.title,()=>{jiraProjects=[];jiraTypes=[];jiraProject='';openDetails(x.id);},stateBadge(state),[
      x.assignee?person(s,x.assignee):'Unassigned',
      dueLabel(x.due,state==='COMPLETED'||state==='CANCELLED'),
      x.priority==='HIGH'||x.priority==='URGENT'?stateBadge(x.priority):null,
      reassess(x.id)?elem('span',{className:'meta-attention',text:'Reassessment required'}):null,
    ]);
  });
  const linked=linkedJiraActions(eligible);
  const summary=elem('div',{className:'register-summary'},actionProgress(eligible)??sub('No eligible actions'),...(linked.length?[jiraRefreshButton(linked)]:[]));
  const list=registerPanel('Action items',rows,summary,registerOptions('Actions',[['date','Due date'],['completion','Completion']],segmented('Filter actions by status',filters,actionFilter,next=>{actionFilter=next;render();})));
  const extra:Node[]=[];
  if(a&&!a.archived) {
    const mayEdit=editor&&canEditInitiative(s,s.actor,a.initiative);
    const state=executionState(a);
    const open=Object.entries(s.obligations).filter(([,o])=>o.action===a.id);
    const tools:Node[]=[];
    if(mayEdit)tools.push(composer(actionEditor(s,a),'Update action',true));
    tools.push(iconButton('View on map','map',()=>change('Graph',a.id)));
    const view=elem('article',{className:'surface record-view'},recordHeader('Action',a.title,[stateBadge(state),
      ...(a.priority?[stateBadge(a.priority)]:[]),
      ...(open.some(([,o])=>!o.resolved)?[stateBadge('REASSESSMENT_REQUIRED')]:[])],tools));
    const props=recordProperties();
    property(props,'Assignee',a.assignee?person(s,a.assignee):'Unassigned');
    property(props,'Start date',a.start);
    property(props,'Due date',dueLabel(a.due,state==='COMPLETED'||state==='CANCELLED'));
    if(a.durationDays)property(props,'Estimated duration',`${a.durationDays} days`);
    if(a.weight!=null)property(props,'Progress weight',String(a.weight));
    if(a.initiative)property(props,'Initiative',name(a.initiative));
    if(a.sourceMeeting)property(props,'Source meeting',button(name(a.sourceMeeting),()=>change('Evidence',a.sourceMeeting),'link'));
    if(a.jira)property(props,'Execution','Managed in Jira');
    view.append(props);
    if(a.description)view.append(inspectorSection('Description',elem('p',{className:'note',text:a.description})));
    for(const [id,o] of open){
      const version=s.versions[o.version];
      if(o.resolved)view.append(inspectorSection('Reassessment resolved',sub(`Decision version ${version.number} · ${when(o.resolved)}`)));
      else if(mayEdit||s.actor===a.assignee)view.append(elem('div',{className:'callout-row'},
        callout(`The implemented decision published version ${version.number}. Confirm this action is still appropriate.`),
        composer(form(`Reassess after version ${version.number}`,[
          optionField('disposition','Disposition',choices(['ACTION_STILL_APPROPRIATE','LOCAL_ACTION_REVISED','FOLLOW_UP_RECORDED'])),
          field('reason','Reason')], data=>write('reassess',{id,reason:`${data.disposition} — ${data.reason}`}),'Resolve reassessment'))));
      else view.append(callout(`Reassessment required after decision version ${version.number}.`));
    }
    view.append(actionLinks(s,a.id));
    if(a.jira||mayEdit){
      const jira=jiraControls(a,mayEdit,true);
      jira.classList.remove('surface');
      jira.classList.add('inspector-section','jira-section');
      jira.querySelector('h2')?.replaceWith(elem('h3',{text:'Jira execution'}));
      view.append(jira);
    }
    extra.push(view);
  }
  if(editor&&permits('content.actions'))extra.push(actionForm(s));
  return [list,...extra];
}
// Structured relationships that explain why an action exists and what it waits on.
function actionLinks(s:Model,id:string) {
  const groups:[string,Node[]][]=[['Implements',[]],['Contributes to',[]],['Depends on',[]],['Required by',[]],['Blocks',[]],['Blocked by',[]]];
  const add=(group:string,other:string)=>{
    const target=s.decisions[other]?button(name(other),()=>change('Decisions',other),'link'):
      s.actions[other]?button(name(other),()=>openDetails(other),'link'):recordJump(s,other);
    groups.find(([title])=>title===group)![1].push(elem('div',{className:'linked-row'},target,
      ...(s.actions[other]?[stateBadge(executionState(s.actions[other]))]:s.decisions[other]?[stateBadge(decisionState(s.decisions[other]))]:[])));
  };
  for(const edge of s.graph){
    if(edge.from===id&&edge.kind==='IMPLEMENTS')add('Implements',edge.to);
    if(edge.from===id&&edge.kind==='CONTRIBUTES_TO')add('Contributes to',edge.to);
    if(edge.from===id&&edge.kind==='DEPENDS_ON')add('Depends on',edge.to);
    if(edge.to===id&&edge.kind==='DEPENDS_ON')add('Required by',edge.from);
    if(edge.from===id&&edge.kind==='BLOCKS')add('Blocks',edge.to);
    if(edge.to===id&&edge.kind==='BLOCKS')add('Blocked by',edge.from);
  }
  const present=groups.filter(([,rows])=>rows.length);
  return inspectorSection('Relationships',...(present.length?present.map(([title,rows])=>
    elem('div',{className:'link-group'},elem('div',{className:'link-group-title',text:title}),...rows)):[sub('No structured relationships.')]));
}
function actionForm(s:Model) {
  return form('New action',[optionField('initiative','Initiative',writableInitiatives(s),{value:initiative}),
    ...actionFields(),
    optionField('assignee','Assignee',members(s),{optional:true})],data=>write('action',data,true),'Add action');
}
let focused=false;
type InspectorPage='Details'|'Relationships'|'Versions'|'Review'|'Activity';
let inspectorPage:InspectorPage='Details';
let inspectorWidth=390;
let currentPortal='';
const portalInfo=(s:Model):PortalData=>s.collaboration.portals??{nodes:{},homes:{},references:{},shares:{}};
function sourcePortal(s:Model,id:string){return portalInfo(s).homes[s.proposals[id]?.decision??id]??'';}
function enterPortal(id:string){
  if(id!==currentPortal)appearanceOpen=false;
  currentPortal=id;initiative='';selected='';linkSource='';linkTarget='';editingLink='';report=null;
  resetGraphView();render();
}
// 1–10 importance slider. Input events resize the marker live on the canvas;
// the committed value is saved once the pointer or key interaction settles.
let activeGraph:ReturnType<typeof forceGraph>|null=null;
let pendingSize:{id:string;scale:number}|null=null;
let sizeTimer=0;
function scheduleSizeSave(id:string,scale:number){
  pendingSize={id,scale};window.clearTimeout(sizeTimer);sizeTimer=window.setTimeout(()=>void flushSizeSave(),350);
}
async function flushSizeSave(){
  if(!pendingSize)return;
  if(busy){sizeTimer=window.setTimeout(()=>void flushSizeSave(),200);return;}
  const {id,scale}=pendingSize;pendingSize=null;
  if(model&&nodeScale(portalInfo(model),id)===scale)return;
  const active=document.activeElement;
  const refocus=active instanceof HTMLInputElement&&active.classList.contains('node-size-slider')&&active.dataset.record===id;
  await run(async()=>{await call('nodeSize',{record:id,scale});await refresh();},'Node size saved');
  if(refocus)root.querySelector<HTMLInputElement>(`.node-size-slider[data-record="${CSS.escape(id)}"]`)?.focus();
}
function nodeSizeControl(s:Model,id:string) {
  const current=nodeScale(portalInfo(s),id)??preferences.map.nodeScale;
  const slider=elem('input',{className:'node-size-slider'});
  slider.type='range';slider.min=String(nodeScaleRange.min);slider.max=String(nodeScaleRange.max);slider.step='1';
  slider.value=String(current);slider.dataset.record=id;
  slider.setAttribute('aria-label','Node size');
  const value=elem('output',{className:'node-size-value'});
  value.setAttribute('aria-hidden','true');
  const sample=elem('span',{className:'node-size-sample'});sample.setAttribute('aria-hidden','true');
  const paint=(scale:number)=>{
    value.textContent=String(scale);
    slider.setAttribute('aria-valuetext',`${scale} of ${nodeScaleRange.max}`);
    slider.style.setProperty('--fill',`${(scale-1)/(nodeScaleRange.max-1)*100}%`);
    sample.style.setProperty('--sample',`${Math.round(scaleRadius(scale)*0.9)}px`);
  };
  paint(current);
  slider.oninput=()=>{const scale=Number(slider.value);paint(scale);activeGraph?.resize(id,scale);};
  slider.onchange=()=>scheduleSizeSave(id,Number(slider.value));
  return elem('div',{className:'node-size-control'},
    elem('div',{className:'node-size-track'},elem('span',{className:'node-size-sample-box'},sample),slider,value));
}
let appearanceOpen=false;
const portalTone=(portal?:{color?:PortalColor})=>portalColors[portal?.color&&Object.hasOwn(portalColors,portal.color)?portal.color:'violet'];
function activePortals(s:Model){return Object.fromEntries(Object.entries(portalInfo(s).nodes).filter(([,portal])=>!portal.archived));}
function portalManageForm(s:Model,id:string) {
  const portal=portalInfo(s).nodes[id];
  const owners=members(s).filter(([member])=>s.members[member]!=='viewer');
  return form('Manage Portal',[field('title','Portal name',{value:portal.title}),
    optionField('owner','Owner',owners,{value:portal.owner}),
    field('restricted','Restrict access to the selected members',{type:'checkbox',optional:true,value:Boolean(portal.members)}),
    optionField('members','Members with access (the owner always has access)',members(s),{type:'multiple',optional:true,value:portal.members??[]}),
    field('reason','Reason (required when owner or access changes)',{optional:true})],
    data=>write('portalUpdate',{record:id,title:data.title,owner:data.owner,
      members:data.restricted?data.members:null,...(data.reason?{reason:data.reason}:{})}),'Save Portal');
}
function moveRecordForm(s:Model,id:string) {
  const destinations:Option[]=[['root','Organization (no Portal)'],...portalPaths(activePortals(s)).filter(path=>path.id).map((path):Option=>[path.id,path.path])];
  return form('Move to Portal',[optionField('portal','Destination',destinations,{value:sourcePortal(s,id)||'root'})],
    data=>run(async()=>{await call('portalPlace',{record:id,...(data.portal&&data.portal!=='root'?{portal:data.portal}:{})});await refresh();},'Record moved'),'Move record');
}
function portalLocation(s:Model,editor:boolean) {
  const data=portalInfo(s),paths=portalPaths(activePortals(s));
  const location=paths.find(p=>p.id===currentPortal)??paths[0];
  const crumbs=elem('nav',{className:'portal-breadcrumb'});
  crumbs.setAttribute('aria-label','Portal path');
  const ids=['',...location.chain];
  ids.forEach((id,index)=>{
    if(index)crumbs.append(elem('span',{className:'path-separator',text:'/'}));
    // Members limited to selected Portals have no organization canvas; their top level lists only their Portals.
    const link=button(id?data.nodes[id].title:s.rootAccess===false?'Your Portals':'Organization',()=>enterPortal(id),'link');
    if(id){link.prepend(icon('portal'));link.classList.add('portal-crumb');link.style.setProperty('--portal-color',portalTone(data.nodes[id]));}
    if(index===ids.length-1)link.setAttribute('aria-current','location');
    crumbs.append(link);
  });
  const input=elem('input');input.type='text';input.value=location.path;
  input.setAttribute('aria-label','Portal path');input.setAttribute('list','portal-path-suggestions');
  input.autocomplete='off';input.spellcheck=false;
  const suggestions=elem('datalist');suggestions.id='portal-path-suggestions';
  paths.forEach(path=>{const option=elem('option');option.value=path.path;suggestions.append(option);});
  const go=elem('form',{className:'portal-path-form'},input,button('Go',()=>navigate(),'primary'),suggestions);
  const navigate=()=>run(async()=>{
    const id=resolvePortalPath(activePortals(s),input.value);
    if(id===undefined)throw new Error('Choose a unique, accessible Portal path.');
    enterPortal(id);
  });
  go.onsubmit=event=>{event.preventDefault();void navigate();};
  const edit=elem('details',{className:'portal-path-editor'},elem('summary',{},icon('edit'),'Go to path'),go);
  edit.ontoggle=()=>{if(edit.open){input.focus();input.select();}};
  const strip=elem('div',{className:'portal-location'},crumbs,edit);
  if(currentPortal&&editor&&portalAccess(s,s.actor,currentPortal,true)&&(permits('canvas.appearance')||permits('canvas.resize'))){
    const summary=elem('summary',{},elem('span',{className:'portal-swatch'}),'Portal appearance');
    summary.style.setProperty('--portal-color',portalTone(data.nodes[currentPortal]));
    const panel=elem('details',{className:'portal-appearance'},summary,elem('div',{className:'portal-appearance-panel'},
      ...(permits('canvas.appearance')?[elem('div',{className:'appearance-label',text:'Color'}),portalColorPicker(s,currentPortal)]:[]),
      ...(permits('canvas.resize')?[elem('div',{className:'appearance-label',text:'Size on parent canvas'}),nodeSizeControl(s,currentPortal)]:[])));
    panel.open=appearanceOpen;panel.ontoggle=()=>{appearanceOpen=panel.open;};
    strip.append(panel);
  }
  return strip;
}
let mapMode:MapMode='Overview';
let graphLimit=75;
let expandGroups=false;
// `department` is retained so earlier saved views still load; departments no longer filter the map.
type SavedView={name:string;initiative:string;department:string;mode:MapMode;type:string;relationship:string;status:string;expanded:boolean};
function viewKey(){return `decifold:views:${project}:${model?.actor}`;}
function savedViews():SavedView[] {
  try {
    const key=viewKey();
    const legacy=localStorage.getItem(`commitflow:views:${project}:${model?.actor}`);
    const raw=localStorage.getItem(key)??legacy??'[]';
    const value:unknown=JSON.parse(raw);
    if(legacy&&!localStorage.getItem(key))localStorage.setItem(key,raw);
    if(!Array.isArray(value))return [];
    return value.filter((item):item is SavedView=>item&&mapModes.includes(item.mode)&&
      ['name','initiative','department','type','relationship','status'].every(key=>typeof item[key]==='string')).slice(-8);
  } catch {return [];}

}
function putViews(views:SavedView[]) {
  try{localStorage.setItem(viewKey(),JSON.stringify(views));}
  catch{throw new Error('This browser does not allow saving graph views.');}
}
function resetMapFilters(){
  mapMode='Overview';graphLimit=75;expandGroups=false;
  graphType='';graphStatus='';relationshipFilter='';focused=false;
}

let inlineDraft:{workspace:string;action:string;name:string;data:Record<string,unknown>}|null=null;
let inspectorActivity:{project:string;target:string;rows:Workspace['audit'];cursor:string|null}|null=null;
let linkSource='';
let linkTarget='';
let editingLink='';
let graphView:GraphView={positions:new Map(),pins:new Map()};
let layoutKey='';
let showOrganization=true;
let showDependencies=true;
let graphDisplayOpen=false;
function useCanvasLayout(s:Model){
  const key=`decifold:layout:${s.id}:${s.actor}:${currentPortal||'root'}`;
  if(layoutKey===key)return;
  layoutKey=key;graphView={positions:new Map(),pins:new Map()};
  try{Object.assign(graphView,readCanvasLayout(localStorage.getItem(key)));}
  catch{/* Layout preferences are optional. */}
}
function saveCanvasLayout(){const control=root.querySelector('.pin-action');if(control)control.textContent=graphView.pins.has(selected)?'Unpin position':'Pin position';try{localStorage.setItem(layoutKey,writeCanvasLayout(graphView));}catch{/* Keep the in-memory view usable. */}}

let selectedGraphEdge:GraphEdge|undefined;
let browseGraph=false;
function resetGraphView(){graphDisplayOpen=false;resetMapFilters();layoutKey='';graphView={positions:new Map(),pins:new Map()};selectedGraphEdge=undefined;browseGraph=false;}
const relationNames:Record<string,string>={RELATED_TO:'Related to',IMPLEMENTS:'Implements',DEPENDS_ON:'Depends on',BLOCKS:'Blocks',CONTRIBUTES_TO:'Contributes to'};
const relationName=(kind:string)=>relationNames[kind]??kind.toLowerCase().replaceAll('_',' ');
const graphGroups=[
  ['Context',['Portal','Initiative','Meeting','Document']],['Decisions',['Decision','Proposal']],
  ['Delivery',['Action','Milestone']],['People',['Stakeholder']],
] as const;
type GraphRecord={id:string;title:string;kind:string;initiative?:string;archived?:boolean};
function graphRecords(s:Model):GraphRecord[] {
  return [
    ...Object.values(portalInfo(s).nodes).map(x=>({...x,kind:'Portal'})),
    ...Object.values(s.initiatives).map(x=>({...x,kind:'Initiative'})),
    ...Object.values(s.meetings).map(x=>({...x,kind:'Meeting'})),
    ...Object.values(s.collaboration.documents??{}).map(x=>({...x,kind:'Document'})),
    ...Object.values(s.decisions).map(x=>({...x,kind:'Decision'})),
    ...Object.values(s.proposals).filter(x=>s.decisions[x.decision]&&!s.decisions[x.decision].archived)
      .map(x=>({id:x.id,title:x.alternative??x.content.title,initiative:s.decisions[x.decision].initiative,kind:'Proposal'})),
    ...Object.values(s.actions).map(x=>({...x,kind:'Action'})),
    ...Object.values(s.milestones).map(x=>({...x,kind:'Milestone'})),
    ...Object.entries(s.members).map(([id,role],index)=>({id,title:people.get(id)??(id===s.actor?'You':`Member ${index+1}`),kind:'Stakeholder',role})),
  ].filter(x=>!('archived' in x&&x.archived));
}
function relationshipKinds(s:Model,from:GraphRecord,to:GraphRecord):Option[] {
  const structured=(source:GraphRecord,target:GraphRecord)=>
    s.decisions[source.id]?.supersededBy||s.decisions[target.id]?.supersededBy?[]:structuredRelationshipKinds(source,target);
  const inverse:Record<string,string>={IMPLEMENTS:'Implemented by',DEPENDS_ON:'Required by',BLOCKS:'Blocked by',CONTRIBUTES_TO:'Receives work from'};
  return [
    ['RELATED_TO','Related to'],
    ...structured(from,to).map((kind):Option=>[kind,relationName(kind)]),
    ...structured(to,from).map((kind):Option=>['reverse:'+kind,inverse[kind]]),
  ];
}
function chooseGraphRecord(id:string) {
  if(model&&Object.hasOwn(portalInfo(model).nodes,id)&&!linkSource){enterPortal(id);return;}
  selectedGraphEdge=undefined;browseGraph=false;
  if(linkSource&&!editingLink&&id!==linkSource){
    linkTarget=id;render();root.querySelector<HTMLElement>('.map-inspector select')?.focus();return;
  }
  inspectorPage='Details';report=null;scenario=null;inspectorActivity=null;
  jiraProjects=[];jiraTypes=[];jiraProject='';moreProjects=false;moreTypes=false;
  openDetails(id);
  if(window.matchMedia('(max-width: 760px)').matches){
    root.querySelector<HTMLElement>('.map-inspector h2')?.focus();return;
  }
  const selectedNode=root.querySelector<HTMLElement>('.network [aria-pressed="true"]');
  selectedNode?.focus({preventScroll:true});
}
function recordSearch(records:GraphRecord[],choose:(id:string)=>void) {
  const input=elem('input');input.type='search';input.placeholder='Find a record';input.setAttribute('aria-label','Find a record on the map');
  const results=elem('div',{className:'map-search-results'});
  const update=()=>{
    const needle=input.value.trim().toLowerCase();
    const matches=records.filter(record=>(record.title+' '+record.kind).toLowerCase().includes(needle));
    results.replaceChildren(...matches.slice(0,30).map(record=>
      button(record.title,()=>choose(record.id),'record-choice '+record.kind.toLowerCase())));
    if(!matches.length)results.append(sub('No matching records.'));
    if(matches.length>30)results.append(sub('Search to narrow the list.'));
  };
  input.oninput=update;update();
  return elem('details',{className:'record-picker'},elem('summary',{text:'Find a record'}),input,results);
}
function personName(s:Model,id:string) {
  if(!Object.hasOwn(s.members,id))return 'Former workspace member';
  return people.get(id)??(id===s.actor?'You':`Member ${Object.keys(s.members).indexOf(id)+1}`);
}
function paintPerson(item:HTMLElement,name:string) {
  item.querySelector('.person-name')!.textContent=name;
  item.querySelector('.person-avatar')!.textContent=name.split(/\s+/).slice(0,2).map(part=>Array.from(part)[0]).join('').toUpperCase();
}
function person(s:Model,id:string) {
  const avatar=elem('span',{className:'person-avatar'});
  avatar.setAttribute('aria-hidden','true');
  const item=elem('span',{className:'person'},avatar,elem('span',{className:'person-name'}));
  if(Object.hasOwn(s.members,id))item.dataset.person=id;
  paintPerson(item,personName(s,id));
  return item;
}
function peopleList(s:Model,ids:string[]) {
  return elem('div',{className:'people-list'},...Array.from(new Set(ids),id=>person(s,id)));
}
let profileSession=0;
function clearProfiles(){
  profileSession++;people.clear();pendingPeople.clear();privacyReview=null;
  memberSearch=null;addingPeople=false;accessDraft=null;memberQuery='';memberFilter='';portalFocus='';resetArmed=false;
  // A delayed presentation write belongs to the workspace that scheduled it.
  pendingSize=null;window.clearTimeout(sizeTimer);
}
function populatePeople() {
  if(pendingPeople.size)return;
  const ids=[...new Set([
    ...Array.from(root.querySelectorAll<HTMLElement>('[data-person]'),el=>el.dataset.person!),
    ...Array.from(root.querySelectorAll<HTMLOptionElement>('dialog[open] [data-member-option],.inline-editor:not([hidden]) [data-member-option]'),option=>option.value),
  ])]
    .filter(id=>!people.has(id)&&!pendingPeople.has(id)).slice(0,12);
  if(!ids.length)return;
  const session=profileSession;
  for(const id of ids)pendingPeople.add(id);
  void call<Record<string,string|null>>('memberProfiles',{accounts:ids}).then(profiles=>{
    if(profileSession!==session)return;
    for(const id of ids)if(model&&Object.hasOwn(model.members,id))people.set(id,profiles[id]??null);
    for(const item of root.querySelectorAll<HTMLElement>('[data-person]')) {
      const id=item.dataset.person!;
      const display=people.get(id);
      if(display)paintPerson(item,display);
    }
    for(const option of root.querySelectorAll<HTMLOptionElement>('[data-member-option]')) {
      const display=people.get(option.value);
      if(display)option.textContent=display+' · '+option.dataset.memberOption;
    }
    for(const item of root.querySelectorAll<HTMLElement>('[data-stakeholder]')){
      const display=people.get(item.dataset.stakeholder!);
      if(!display)continue;
      if(item.matches('.force-node')){
        item.querySelector('.force-node-label')!.textContent=display;
        item.setAttribute('aria-label','Stakeholder '+display);
      } else item.textContent=display;
    }
  }).catch(()=>{
    if(profileSession===session)for(const id of ids)people.set(id,null);
  }).finally(()=>{
    if(profileSession!==session)return;
    for(const id of ids)pendingPeople.delete(id);
    if(model)populatePeople();
  });
}
function property(list:HTMLElement,label:string,value?:Node|string|null) {
  if(value==null||value==='')return;
  list.append(elem('dt',{text:label}),elem('dd',{},value));
}
function editableActionProperty(list:HTMLElement,label:string,value:Node|string|null|undefined,edit:Field,action:RenderedAction) {
  const open=elem('div',{className:'property-edit'});
  const cancelEdit=()=>{inlineDraft=null;panel.hidden=true;trigger.hidden=false;trigger.focus();};
  const trigger=iconButton('Edit '+label.toLowerCase(),'edit',()=>{
    root.querySelectorAll<HTMLFormElement>('.inline-editor:not([hidden])').forEach(existing=>{
      if(existing!==panel){existing.hidden=true;existing.parentElement?.querySelector<HTMLButtonElement>('.property-edit-trigger')?.removeAttribute('hidden');}
    });
    trigger.hidden=true;
    panel.hidden=false;
    panel.querySelector<HTMLElement>('input, select, textarea')?.focus();
    populatePeople();
  },'property-edit-trigger',false);
  const panel=form('Edit '+label.toLowerCase(),[edit,...(edit.name==='assignee'?
    [field('reason','Reason (required when changing assignee)',{optional:true})]:[])],data=>run(async()=>{
    inlineDraft={workspace:project,action:action.id,name:edit.name,data};
    await call('updateAction',{...data,id:action.id});
    inlineDraft=null;
      await refresh();inspectorActivity=null;
    },'Saved'));
  panel.className='inline-editor';
  panel.querySelector('h2')?.remove();
  panel.append(button('Cancel',cancelEdit,'subtle'));
  panel.onkeydown=event=>{
    if(event.key==='Escape'){event.stopPropagation();cancelEdit();}
  };
  panel.hidden=true;
  if(isError&&inlineDraft?.workspace===project&&inlineDraft.action===action.id&&inlineDraft.name===edit.name) {
    panel.hidden=false;trigger.hidden=true;
    for(const control of panel.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('[name]')){
      const value=inlineDraft.data[control.name];
      if(typeof value==='string')control.value=value;
    }
    panel.prepend(elem('p',{className:'inline-error',text:status}));
  }
  open.append(elem('span',{className:'property-value'},value??'—'),trigger,panel);
  property(list,label,open);
}
const recordState=(value:string)=>value.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().replaceAll('_',' ')
  .replace(/^./,letter=>letter.toUpperCase());
// Semantic status colors: green settled, blue moving, violet awaiting review, amber needs attention,
// red stopped or failing, neutral not started/inactive.
const stateTones:Record<string,string>={
  PUBLISHED:'green',ACTIVE:'green',APPROVED:'green',APPLIED:'green',COMPLETED:'green',MET:'green',PASS:'green',
  IN_PROGRESS:'blue',IN_REVIEW:'violet',CHANGES_REQUESTED:'amber',HIGH:'amber',SUPERSEDED:'amber',
  REASSESSMENT_REQUIRED:'amber',DIRECT:'amber',NOT_SELECTED:'neutral',ADVISORY:'amber',BLOCKING:'red',DISABLED:'neutral',
  BLOCKED:'red',REJECTED:'red',URGENT:'red',NOT_MET:'red',FAIL:'red',NORMAL:'blue',LOW:'teal',
};
function stateBadge(value:string) {
  const badge=elem('span',{className:'state-badge',text:recordState(value)});
  badge.dataset.tone=stateTones[value]??'neutral';
  return badge;
}
function recordProgress(done:number,total:number,unknown=0,suffix='complete') {
  if(!total)return null;
  const text=`${done} of ${total} ${suffix}${unknown?` · ${unknown} unknown`:''}`;
  const bar=elem('progress',{className:'record-progress-bar'});
  bar.max=total;bar.value=done;bar.setAttribute('aria-label',text);
  return elem('div',{className:'record-progress'},elem('span',{text}),bar);
}
function actionProgress(actions:RenderedAction[]) {
  const states=actions.map(executionState);
  return recordProgress(states.filter(state=>state==='COMPLETED').length,states.length,
    states.filter(state=>state==='UNKNOWN').length);
}
const stamp=(value:string)=>new Date(value).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});
/** Date and time without seconds, matching stamp(): used for activity, audit, comments and notifications. */
const when=(value:string|number|Date)=>new Date(value).toLocaleString(undefined,{day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit'});
function recordJump(s:Model,id:string) {
  const title=Object.hasOwn(s.members,id)?personName(s,id):name(id);
  const link=button(title,()=>jumpToRecord(id),'link');
  if(Object.hasOwn(s.members,id))link.dataset.stakeholder=id;
  return link;
}
function jumpToRecord(id:string) {
  if(model&&tab==='Graph'&&sourcePortal(model,id)!==currentPortal&&
    !Object.hasOwn(portalInfo(model).nodes,id)&&!(portalInfo(model).references[currentPortal||'root']??[]).includes(id)){
    void run(async()=>{
      await call('portalReference',{record:id,portal:currentPortal||undefined});
      await refresh();chooseGraphRecord(id);
    },'Record referenced');
    return;
  }
  if(mapMode!=='Overview'){resetMapFilters();initiative='';}
  if(tab!=='Graph'){initiative='';change('Graph',id);return;}
  if(!root.querySelector('.network .force-node[aria-pressed]')||focused||initiative||graphType||graphStatus||relationshipFilter) {
    initiative='';graphType='';graphStatus='';relationshipFilter='';focused=false;graphView.camera=undefined;
  }
  chooseGraphRecord(id);
}
function focusInspectorPage() {
  root.querySelector<HTMLElement>('.inspector-tabs [aria-pressed="true"]')?.focus({preventScroll:true});
}
function inspectorSection(title:string,...body:Node[]) {
  return elem('section',{className:'inspector-section'},elem('h3',{text:title}),...body);
}
function responsibilities(s:Model,d:Workspace['decisions'][string]) {
  const roles=s.collaboration.raci[d.id];
  return form('Assign responsibilities',[
    optionField('accountable','Accountable',members(s),{value:roles?.accountable}),
    ...(['responsible','consulted','informed'] as const).map(role=>optionField(role,recordState(role),members(s),{
      type:'multiple',optional:true,value:roles?.[role],
    })),
  ],data=>write('raci',{...data,decision:d.id}),'Save roles');
}
function decisionReviewPanel(s:Model,id:string,editable:boolean) {
  const review=s.decisions[id].review;
  const due=review?.due;
  const today=new Date().toISOString().slice(0,10);
  const summary=elem('div',{className:'review-summary'},
    elem('span',{text:due?`${due<today?'Overdue':due===today?'Due today':'Review on'} · ${due}`:'No review scheduled'}),
    ...(review?[person(s,review.owner)]:[]));
  if(due&&due<=today)summary.classList.add('review-due');
  const trigger=review?.trigger;
  const panel=inspectorSection('Decision review',summary,
    ...(trigger&&due?[callout(`${name(trigger.decision)} published version ${s.versions[trigger.version]?.number??'—'}, which this decision depends on. Revalidate it, then mark it reviewed or propose a change.`)]:[]),
    ...(review?.reviewedAt?[sub('Last reviewed '+stamp(review.reviewedAt))]:[]));
  if(editable&&!s.decisions[id].archived&&!s.decisions[id].supersededBy){
    panel.append(composer(form('Schedule decision review',[
      field('due','Review date',{type:'date',value:due??undefined}),
      optionField('owner','Responsible person',members(s),{value:review?.owner??s.actor}),
    ],data=>write('decisionReview',{...data,record:id}),'Save review date'),due?'Reschedule review':'Set review date'));
    if(due)panel.append(button('Mark reviewed',()=>write('decisionReview',{record:id,complete:true})));
    if(review)panel.append(button('Remove review schedule',()=>write('decisionReview',{record:id,remove:true}),'link'));
  }
  return panel;
}
function portalColorPicker(s:Model,id:string) {
  const current=portalInfo(s).nodes[id]?.color??'violet';
  const group=elem('div',{className:'portal-color-picker'});group.setAttribute('role','group');group.setAttribute('aria-label','Portal color');
  for(const [color,tone] of Object.entries(portalColors) as [PortalColor,string][]){
    const choice=button('',()=>{if(color!==current)void write('portalColor',{record:id,color});},'portal-color-choice');
    choice.style.setProperty('--portal-color',tone);choice.setAttribute('aria-label',portalColorNames[color]);
    choice.title=portalColorNames[color];choice.setAttribute('aria-pressed',String(current===color));group.append(choice);
  }
  // Arrow keys move between swatches; the group is one tab stop's worth of choices.
  group.onkeydown=event=>{
    const items=[...group.querySelectorAll<HTMLButtonElement>('button')];
    const index=items.indexOf(document.activeElement as HTMLButtonElement);
    const step={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[event.key];
    if(index<0||!step)return;
    event.preventDefault();items[(index+step+items.length)%items.length].focus();
  };
  return elem('div',{className:'portal-color-field'},group,elem('span',{className:'portal-color-name',text:portalColorNames[current]}));
}
function recordOverview(s:Model,record:GraphRecord,editor:boolean) {
  const id=record.id;
  const body=elem('div',{className:'inspector-overview'});
  const props=elem('dl',{className:'inspector-properties'});
  const primary=elem('div',{className:'inspector-actions'});
  const notes:Node[]=[];
  if(record.initiative)property(props,'Initiative',recordJump(s,record.initiative));
  const d=s.decisions[id],p=s.proposals[id],a=s.actions[id],m=s.meetings[id],i=s.initiatives[id];
  const doc=s.collaboration.documents?.[id];
  if(d) {
    notes.push(decisionReviewPanel(s,id,editor));
    const version=d.head?s.versions[d.head]:undefined;
    const content=version?.content;
    const roles=s.collaboration.raci[id];
    property(props,'Status',stateBadge(d.supersededBy?'SUPERSEDED':version?'PUBLISHED':'DRAFT'));
    if(d.supersededBy)property(props,'Replacement',recordJump(s,d.supersededBy));
    if(version)property(props,'Approved version',String(version.number));
    if(content) {
      property(props,'Owner',person(s,content.owner));
      property(props,'Target date',content.date);
      if(content.budget!=null)property(props,'Budget',`${content.budget} minor units · ${content.currency}`);
      notes.push(inspectorSection('Decision rationale',elem('p',{className:'note',text:content.rationale})));
    }
    if(roles) {
      property(props,'Accountable',person(s,roles.accountable));
      for(const role of ['responsible','consulted','informed'] as const)
        if(roles[role].length)property(props,recordState(role),peopleList(s,roles[role]));
    }
    if(d.meeting)property(props,'Source meeting',recordJump(s,d.meeting));
    const linked=s.graph.filter(e=>e.kind==='IMPLEMENTS'&&e.to===id).map(e=>s.actions[e.from])
      .filter(a=>a&&!a.archived&&a.state!=='CANCELLED');
    property(props,'Execution',actionProgress(linked));
    if(editor&&!d.supersededBy)primary.append(composer(proposalForm(s,d,true),undefined,true),composer(responsibilities(s,d)));
  } else if(p) {
    property(props,'Decision',recordJump(s,p.decision));
    property(props,'Status',stateBadge(p.state));
    property(props,'Revision',String(p.revision));
    property(props,'Author',person(s,p.author));
    property(props,'Proposed owner',person(s,p.content.owner));
    property(props,'Target date',p.content.date);
    if(p.reviewers.length)property(props,'Reviewers',peopleList(s,p.reviewers));
    property(props,'Approvals',recordProgress(p.approved.length,p.reviewers.length,0,'approved')??'No reviewers assigned');
    if(p.result&&s.versions[p.result])property(props,'Published version',String(s.versions[p.result].number));
    notes.push(inspectorSection('Proposed rationale',elem('p',{className:'note',text:p.content.rationale})));
  } else if(a) {
    const actionProp=(title:string,value:Node|string|null|undefined,edit:Field,allowed=true)=>{
      if(editor&&allowed)editableActionProperty(props,title,value,edit,a);
      else property(props,title,value);
    };
    const localStatuses=['NOT_STARTED','IN_PROGRESS','BLOCKED','COMPLETED','CANCELLED'];
    actionProp('Status',stateBadge(executionState(a)),
      optionField('state','Status',choices(localStatuses),{value:a.state}),!a.jira);
    const assignees=members(s);
    if(a.assignee&&!Object.hasOwn(s.members,a.assignee))assignees.unshift([a.assignee,'Former workspace member']);
    actionProp('Assignee',a.assignee?person(s,a.assignee):'Unassigned',
      optionField('assignee','Assignee',assignees,{value:a.assignee,optional:true}));
    if(a.assignee) {
    }
    actionProp('Start date',a.start,field('start','Start date',{type:'date',value:a.start,optional:true}));
    actionProp('Due date',a.due,field('due','Due date',{type:'date',value:a.due,optional:true}));
    actionProp('Priority',a.priority?stateBadge(a.priority):undefined,
      optionField('priority','Priority',choices(['LOW','NORMAL','HIGH','URGENT']),{value:a.priority,optional:true}));
    if(a.durationDays)property(props,'Estimated duration',`${a.durationDays} days`);
    if(a.sourceMeeting)property(props,'Source meeting',recordJump(s,a.sourceMeeting));
    if(a.description)notes.push(inspectorSection('Description',elem('p',{className:'note',text:a.description})));
    if(a.jira||editor)notes.push(jiraControls(a,editor,true));
    const obligations=Object.values(s.obligations).filter(o=>o.action===id&&!o.resolved);
    if(obligations.length)property(props,'Reassessment',pill(`${obligations.length} open`));
    if(editor)primary.append(composer(actionEditor(s,a),'Edit action',true));
  } else if(m) {
    property(props,'Date',m.date);
    if(m.time)property(props,'Time',`${m.time} · ${m.timeZone??'UTC'}`);
    if(m.organizer)property(props,'Organizer',person(s,m.organizer));
    if(m.participants?.length)property(props,'Participants',peopleList(s,m.participants));
    if(m.description)notes.push(inspectorSection('Description',elem('p',{className:'note',text:m.description})));
    if(m.agenda)notes.push(inspectorSection('Agenda',elem('p',{className:'note',text:m.agenda})));
    notes.push(inspectorSection('Historical evidence',elem('p',{className:'note',text:m.notes})));

  } else if(i) {
    if(i.owner){property(props,'Owner',person(s,i.owner));}
    const outcome=s.collaboration.outcomes[id];
    if(outcome){
      property(props,'Outcome',stateBadge(outcome.status));
      notes.push(inspectorSection('Outcome evidence',elem('p',{text:outcome.measure}),elem('p',{className:'note',text:outcome.evidence})));
    }
    if(editor&&(!i.governance||canManageInitiative(s,s.actor,id)))primary.append(composer(form('Edit initiative',[field('title','Name',{value:i.title}),
      optionField('owner','Owner',members(s),{optional:true,value:i.owner})],
      data=>write('updateInitiative',{...data,id})),undefined,true));
    if(canManageInitiative(s,s.actor,id))primary.append(composer(governanceForm(s,id)));
    notes.push(initiativeChecks(s,id));
  } else if(doc) {
    if(doc.url)primary.append(button('Open document',()=>run(()=>router.open(doc.url!)),'primary'));
    if(editor)primary.append(composer(documentForm(s,doc),'Edit document'));
  } else if(s.milestones[id]) {
    const work=s.graph.filter(edge=>edge.to===id&&edge.kind==='CONTRIBUTES_TO').map(edge=>s.actions[edge.from])
      .filter(a=>a&&!a.archived&&a.state!=='CANCELLED');
    property(props,'Contributing actions',actionProgress(work));
    if(editor)primary.append(composer(form('Edit milestone',[field('title','Name',{value:record.title})],
      data=>write('updateMilestone',{...data,id})),undefined,true));
  } else if(Object.hasOwn(s.members,id)) {
    property(props,'Member',person(s,id));
    property(props,'Workspace role',recordState(s.members[id]));
    const assignments=Object.values(s.actions).filter(a=>a.assignee===id&&!a.archived);
    if(assignments.length)property(props,'Assigned actions',String(assignments.length));
    const ownership=Object.values(s.decisions).filter(d=>d.head&&s.versions[d.head]?.content.owner===id&&!d.archived);
    if(ownership.length)property(props,'Owned decisions',String(ownership.length));
  }
  if(primary.childElementCount)body.append(primary);
  if(props.childElementCount)body.append(props);
  body.append(...notes);
  return body;
}
function decisionVersions(s:Model,id:string) {
  const versions=Object.entries(s.versions).filter(([,version])=>version.decision===id).sort((a,b)=>b[1].number-a[1].number);
  if(!versions.length)return sub('This decision has no approved versions.');
  return inspectorSection('Published versions',...versions.map(([versionId,version])=>
    elem('details',{className:'version-item'},elem('summary',{},label(`Version ${version.number}`),elem('small',{text:stamp(version.at)}),
      ...(versionId===s.decisions[id].head?[elem('span',{className:'version-current',text:'Current'})]:[])),
      elem('div',{className:'inspector-version-body'},elem('p',{className:'note',text:version.content.rationale}),
        ...(version.appliedBy?[elem('div',{className:'version-people'},sub('Published by'),person(s,version.appliedBy))]:[]),
        ...(version.reviewers.length?[elem('div',{className:'version-people'},sub('Reviewed by'),peopleList(s,version.reviewers))]:[]),
        ...(version.appliedBy?[publicationEvidenceButton(versionId,'View publication evidence')]:[]),
        ...(version.appliedBy&&canEditInitiative(s,s.actor,s.decisions[id].initiative)&&!s.decisions[id].archived&&!s.decisions[id].supersededBy?[
          composer(form('Restore as a proposal',[field('rationale','Reason'),
            optionField('reviewers','Independent reviewers',members(s,true).filter(([member])=>member!==s.actor&&
              canEditInitiative(s,member,s.decisions[id].initiative)),{type:'multiple',optional:true})],
            data=>run(async()=>{selected=await call<string>('restore',{...data,version:versionId});tab='Proposals';await refresh();await inspectReport();},'Restore draft created'),
            'Create restore draft')),
        ]:[])))));
}
function activityPanel(s:Model,record:GraphRecord) {
  const m=s.meetings[record.id];
  const current=inspectorActivity?.project===project&&inspectorActivity.target===record.id?inspectorActivity:null;
  const events=(current?.rows??[]);
  return inspectorSection('Recent activity',
    ...(m?.followUps?.length?[inspectorSection('Meeting follow-ups',...m.followUps.slice().reverse().map(item=>
      elem('div',{className:'inspector-event'},person(s,item.actor),elem('small',{text:stamp(item.at)}),elem('p',{className:'note',text:item.notes}))))]:[]),
    ...events.map(item=>elem('div',{className:'inspector-event'},person(s,item.actor),elem('small',{text:stamp(item.at)}),
      elem('p',{text:recordState(item.action)}),...(item.reason?[sub(item.reason)]:[]))),
    ...(current&&!events.length?[sub(current.cursor?'No matching entries in the audit pages loaded so far.':'No matching audit entries.')]:[]),
    ...(!current||current.cursor?[button(current?'Search older activity':'Load recent activity',()=>{
      const workspace=project;
      return run(async()=>{
        const result=await call<{rows:Workspace['audit'];nextCursor:string|null}>('auditPage',{before:current?.cursor});
        if(project!==workspace||selected!==record.id)return;
        const targets=new Set([record.id]);
        for(const edge of s.graph)if(edge.id&&(edge.from===record.id||edge.to===record.id))targets.add(edge.id);
        inspectorActivity={project:workspace,target:record.id,rows:[...events,...result.rows.filter(item=>targets.has(item.target))],
          cursor:result.nextCursor};
      });
    })]:[]));
}

function network(s:Model,editor:boolean) {
  useCanvasLayout(s);
  const inventory=graphRecords(s);
  const records=inventory.some(record=>record.kind!=='Stakeholder')?inventory:[];
  const byId=new Map(records.map(record=>[record.id,record]));
  const source=byId.get(linkSource),target=byId.get(linkTarget);
  const active=byId.get(selected);
  const mayEdit=(record?:GraphRecord)=>editor&&canEditInitiative(s,s.actor,record?.initiative??(record?.kind==='Initiative'?record.id:undefined))&&
    (!record||record.kind==='Portal'?(!record||portalAccess(s,s.actor,record.id,true)):
      !sourcePortal(s,record.id)||portalAccess(s,s.actor,sourcePortal(s,record.id),true));
  const canvas=portalInfo(s);
  if(currentPortal&&(!Object.hasOwn(canvas.nodes,currentPortal)||canvas.nodes[currentPortal].archived))currentPortal='';
  const anchor=currentPortal||s.id;
  const portalConnections=aggregatePortalEdges(canvas,s.portalDependencies??[],currentPortal);
  const aggregates=showDependencies?portalConnections.filter(edge=>!relationshipFilter||edge.kind===relationshipFilter):[];
  const organizationEdges:GraphEdge[]=showOrganization?records.filter(record=>record.kind==='Portal'&&(canvas.nodes[record.id].parent??'')===currentPortal)
    .map(record=>({id:'containment:'+record.id,from:anchor,to:record.id,kind:'CONTAINS',label:'Contains'})):[];
  const displayedEdges=(showDependencies?s.graph:[]).filter(e=>(!relationshipFilter||e.kind===relationshipFilter)&&
    (mapMode!=='Impact Analysis'||['DEPENDS_ON','BLOCKS','IMPLEMENTS','CONTRIBUTES_TO'].includes(e.kind)));
  const statusOf=(id:string)=>s.actions[id]?executionState(s.actions[id]):s.decisions[id]?.supersededBy?'SUPERSEDED':
    s.decisions[id]?.head?'ACTIVE':s.decisions[id]?'DRAFT':'';
  const seeds=new Set<string>();
  if(selected&&(focused||mapMode==='Impact Analysis'))seeds.add(focused?selected:s.proposals[selected]?.decision??selected);
  if(mapMode==='My Work'){
    for(const action of Object.values(s.actions))if(!action.archived&&action.assignee===s.actor&&
      !['CANCELLED','COMPLETED'].includes(executionState(action)))seeds.add(action.id);
    for(const proposal of Object.values(s.proposals))if(openProposal(proposal)&&
      (proposal.author===s.actor||proposal.state==='IN_REVIEW'&&proposal.reviewers.includes(s.actor)&&!proposal.approved.includes(s.actor)))seeds.add(proposal.id);
    for(const decision of Object.values(s.decisions))if(!decision.archived&&
      (s.versions[decision.head??'']?.content.owner===s.actor||s.collaboration.raci[decision.id]?.responsible.includes(s.actor)))seeds.add(decision.id);
  }
  if(mapMode==='Blockers'){
    for(const edge of displayedEdges)if(edge.kind==='BLOCKS'){seeds.add(edge.from);seeds.add(edge.to);}
    for(const action of Object.values(s.actions))if(executionState(action)==='BLOCKED')seeds.add(action.id);
  }
  if(mapMode==='Impact Analysis'&&!selected) {
    for(const decision of Object.values(s.decisions))if(!decision.archived&&!decision.supersededBy&&
      (!initiative||decision.initiative===initiative))seeds.add(decision.id);
  }
  const included=mapNeighborhood([...displayedEdges,...aggregates,...organizationEdges],seeds,mapMode,focused);
  const priority=new Set([selected,linkSource,linkTarget,...highlightedPath]);
  const grouped=!currentPortal&&!initiative&&!expandGroups&&mapMode==='Overview'&&!focused&&!graphType&&!graphStatus&&!relationshipFilter&&records.length>75;
  const scopedNeighbors=new Set<string>();
  if(initiative)for(const edge of displayedEdges) {
    if(byId.get(edge.from)?.initiative===initiative)scopedNeighbors.add(edge.to);
    if(byId.get(edge.to)?.initiative===initiative)scopedNeighbors.add(edge.from);
  }
  const references=new Set(canvas.references[currentPortal||'root']??[]);
  const matches=records.filter(x=>{
    if(x.kind==='Portal')return (canvas.nodes[x.id].parent??'')===currentPortal&&(!included||included.has(x.id));
    if(sourcePortal(s,x.id)!==currentPortal&&!references.has(x.id))return false;
    if(priority.has(x.id))return true;
    const scope=x.initiative??(x.kind==='Initiative'?x.id:undefined);
    return (!initiative||scope===initiative||scopedNeighbors.has(x.id))&&
      (!grouped||x.kind==='Initiative')&&(!included||included.has(x.id))&&
      (!graphType||graphType===x.kind)&&(!graphStatus||statusOf(x.id)===graphStatus);
  });
  const visible=graphPage(matches,priority,graphLimit);
  const clusterLinks=new Map<string,typeof displayedEdges[number]>();
  if(grouped)for(const edge of displayedEdges) {
    if(!['DEPENDS_ON','BLOCKS','RELATED_TO'].includes(edge.kind))continue;
    const from=byId.get(edge.from),to=byId.get(edge.to);
    const a=from?.initiative??(from?.kind==='Initiative'?from.id:undefined);
    const b=to?.initiative??(to?.kind==='Initiative'?to.id:undefined);
    if(a&&b&&a!==b)clusterLinks.set(JSON.stringify([a,b,edge.kind]),{from:a,to:b,kind:edge.kind});
  }
  const children=visible.filter(record=>record.kind==='Portal');
  const containment=organizationEdges.filter(edge=>children.some(record=>record.id===edge.to));
  const anchorRecord={id:anchor,title:currentPortal?canvas.nodes[currentPortal]?.title??'Organization':s.title,kind:'Organization'};
  const canvasRecords:GraphRecord[]=containment.length?[anchorRecord,...visible]:visible;
  const graphEdges=[...(grouped?[...displayedEdges,...clusterLinks.values()]:displayedEdges),...aggregates,...containment];
  const groupCounts=new Map<string,number>();
  if(grouped)for(const record of records)if(record.initiative)
    groupCounts.set(record.initiative,(groupCounts.get(record.initiative)??0)+1);
  const graph=forceGraph(canvasRecords.map(record=>({...record,color:canvas.nodes[record.id]?.color,size:nodeScale(canvas,record.id)??preferences.map.nodeScale,group:record.initiative??(record.kind==='Initiative'?record.id:undefined),
    preview:grouped&&record.kind==='Initiative'?`${groupCounts.get(record.id)??0} records · Select to expand`:s.actions[record.id]?executionState(s.actions[record.id]).toLowerCase().replaceAll('_',' '):
    s.decisions[record.id]?.head?'Approved version '+s.versions[s.decisions[record.id].head!]?.number:
      s.proposals[record.id]?.state.toLowerCase().replaceAll('_',' ')})),graphEdges,graphView,{
    selected,source:linkSource,target:linkTarget,path:highlightedPath,pathKinds:highlightedRelations,pinChanged:saveCanvasLayout,
    labels:preferences.map.labels,zoom:preferences.map.zoom,
    inspect:id=>{if(id===anchor&&containment.length)return;selectedGraphEdge=undefined;inspectorPage='Details';browseGraph=true;selected=id;focused=true;mapMode='Overview';initiative='';graphType='';graphStatus='';relationshipFilter='';graphView.camera=undefined;render();},
    choose:id=>{
      if(grouped&&byId.get(id)?.kind==='Initiative'&&!linkSource){initiative=id;graphLimit=75;graphView.camera=undefined;}
      if(id===anchor&&containment.length)return;chooseGraphRecord(id);
    },
    inspectEdge:edge=>{if(linkSource)return;report=null;scenario=null;inspectorActivity=null;selectedGraphEdge=edge;browseGraph=true;selected=edge.from;inspectorPage='Relationships';render();
      root.querySelector<HTMLElement>('.map-inspector h2')?.focus();},
  });
  activeGraph=graph;
  const filter=elem('select');filter.setAttribute('aria-label','Filter relationship type');
  filter.append(new Option('All relationships',''),...[...new Set(s.graph.map(e=>e.kind))].sort().map(k=>new Option(relationName(k),k)));
  filter.value=relationshipFilter;filter.onchange=()=>{relationshipFilter=filter.value;graphView.camera=undefined;render();};
  const type=elem('select');type.setAttribute('aria-label','Filter record type');
  type.append(new Option('All record types',''),...graphGroups.flatMap(([,kinds])=>[...kinds]).map(x=>new Option(x,x)));
  type.value=graphType;type.onchange=()=>{graphType=type.value;graphView.camera=undefined;render();};
  const state=elem('select');state.setAttribute('aria-label','Filter graph status');
  state.append(new Option('All statuses',''),...['DRAFT','ACTIVE','SUPERSEDED','NOT_STARTED','IN_PROGRESS','BLOCKED','COMPLETED','UNKNOWN'].map(x=>new Option(x.replaceAll('_',' '),x)));
  state.value=graphStatus;state.onchange=()=>{graphStatus=state.value;graphView.camera=undefined;render();};
  const mode=elem('select');mode.setAttribute('aria-label','Map mode');
  mode.append(...mapModes.map(value=>new Option(value,value)));mode.value=mapMode;
  mode.onchange=()=>{mapMode=mode.value as MapMode;graphLimit=75;focused=false;graphView.camera=undefined;render();};
  const saved=elem('select');saved.setAttribute('aria-label','Saved graph views');
  const views=savedViews();saved.append(new Option('Saved views',''),...views.map(view=>new Option(view.name,view.name)));
  saved.onchange=()=>{
    const view=views.find(item=>item.name===saved.value);if(!view)return;
    resetMapFilters();selected='';report=null;linkSource='';linkTarget='';editingLink='';
    initiative=Object.hasOwn(s.initiatives,view.initiative)?view.initiative:'';
    mapMode=view.mode;graphType=view.type;relationshipFilter=view.relationship;graphStatus=view.status;expandGroups=view.expanded;
    graphView.camera=undefined;render();
  };
  const filters=elem('details',{className:'map-filters'},elem('summary',{text:'Filters'}),
    elem('div',{className:'bar'},mode,filter,type,state,saved,
      composer(form('Save graph view',[field('name','View name')],data=>run(async()=>{
        const name=String(data.name).trim();if(!name||name.length>65)throw new Error('Use a view name up to 65 characters.');
        putViews([...views.filter(view=>view.name!==name),{name,initiative,department:'',
          mode:mapMode,type:graphType,relationship:relationshipFilter,status:graphStatus,expanded:expandGroups}].slice(-8));
      },'Graph view saved'))),
      ...(views.length?[composer(form('Remove saved view',[optionField('name','View',views.map(item=>[item.name,item.name]))],
        data=>run(async()=>putViews(views.filter(view=>view.name!==data.name)),'Graph view removed')))]:[])));
  // Each filter shows its name above it; the accessible name stays on the select.
  const shown:Record<string,string>={'Map mode':'Mode','Filter relationship type':'Relationships','Filter record type':'Record types','Filter graph status':'Status','Saved graph views':'Saved views'};
  filters.querySelectorAll<HTMLSelectElement>('.bar > select').forEach(select=>{
    const text=shown[select.getAttribute('aria-label')??''];if(!text)return;
    const wrap=elem('div',{className:'filter-field'},elem('span',{text}));select.replaceWith(wrap);wrap.append(select);
  });
  filters.open=Boolean(relationshipFilter||graphStatus||graphType||mapMode!=='Overview');
  filters.onkeydown=event=>{
    if(event.key==='Escape'&&!event.defaultPrevented&&
      !(event.target instanceof Element&&event.target.closest('dialog'))){
      filters.open=false;filters.querySelector('summary')?.focus();
    }
  };
  filters.querySelector('summary')?.prepend(icon('filter'));
  const controls=elem('div',{className:'map-controls'},
    iconButton('Inspect records','search',()=>{
      if(active){root.querySelector<HTMLButtonElement>('.workspace-search')?.click();return;}
      browseGraph=true;render();
      const picker=root.querySelector<HTMLDetailsElement>('.record-picker');
      if(picker){picker.open=true;picker.querySelector('input')?.focus();}
    },'jump-inspector'),
    filters);
  const connections=elem('div',{className:'map-connections'});
  const orgToggle=button('Organization',()=>{showOrganization=!showOrganization;graphView.camera=undefined;render();});
  orgToggle.setAttribute('aria-label','Show organizational connections');orgToggle.setAttribute('aria-pressed',String(showOrganization));
  const dependencyToggle=button('Dependencies',()=>{showDependencies=!showDependencies;selectedGraphEdge=undefined;render();});
  dependencyToggle.setAttribute('aria-label','Show dependency connections');dependencyToggle.setAttribute('aria-pressed',String(showDependencies));
  const expanded=expandGroups||Boolean(initiative);
  const expandToggle=button('Expand initiative records',()=>{expandGroups=!expanded;initiative='';selected='';focused=false;graphView.camera=undefined;render();});
  expandToggle.setAttribute('aria-pressed',String(expanded));
  connections.append(orgToggle,dependencyToggle,expandToggle,...(focused?[button('Show full map',()=>{focused=false;graphView.camera=undefined;render();})]:[]));
  const display=elem('details',{className:'graph-display'},elem('summary',{text:'Display'}),connections);
  display.open=graphDisplayOpen;display.ontoggle=()=>{if(display.isConnected)graphDisplayOpen=display.open;};
  display.onkeydown=event=>{if(event.key==='Escape'){display.open=false;display.querySelector('summary')?.focus();}};
  controls.append(display);
  const zoomTools=elem('div',{className:'graph-zoom-tools'},
    button('Reset positions',()=>{graphView.pins.clear();graphView.positions.clear();saveCanvasLayout();graphView.camera=undefined;render();},'reset-layout'),
    iconButton('Zoom out','minus',()=>graph.zoom(1/1.25),'graph-icon',false),
    iconButton('Zoom in','plus',()=>graph.zoom(1.25),'graph-icon',false),
    iconButton('Fit graph','fit',()=>graph.fit(),'graph-icon',false));
  const legend=elem('div',{className:'map-legend'},...['IMPLEMENTS','DEPENDS_ON','BLOCKS','CONTRIBUTES_TO','RELATED_TO','DERIVED',...(showOrganization?['CONTAINS']:[])]
    .map(kind=>{
      const key=elem('span',{className:'line-key'+(kind==='RELATED_TO'?' contextual':''),text:kind==='DERIVED'?'Record context':relationName(kind)});
      key.dataset.kind=kind;key.style.setProperty('--edge-tone',edgeTone(kind));return key;
    }));
  const pane=box('Dependency graph',...(highlightedPath.length?[elem('p',{className:'path-banner',text:highlightedPath.map(name).join(' → ')})]:[]),
    ...(matches.length>graphLimit&&graphLimit<240?[button(`Show more records (${visible.length} of ${matches.length})`,
      ()=>{graphLimit=Math.min(240,graphLimit+60);graphView.camera=undefined;render();})]:[]),
    ...(matches.length>240&&graphLimit===240?[sub('Showing 240 records. Narrow the scope or search for a record.')]:[]),
    ...(visible.length?[graph.zone]:[elem('div',{className:'map-empty',text:currentPortal?'Add a record, reference, or nested portal to this canvas.':records.length?'No records match these filters.':'Add a decision to start the map.'})]),
    elem('div',{className:'graph-footer'},legend,zoomTools));
  pane.classList.add('map-board');
  const panel=elem('section',{className:'map-inspector'});
  panel.setAttribute('aria-label','Record inspector');
  const title=heading(source?'Connect records':active?active.title:'Find a record');
  title.tabIndex=-1;
  if(!source&&active?.kind==='Stakeholder')title.dataset.stakeholder=active.id;
  const close=iconButton('Collapse inspector','close',()=>{
    selected='';selectedGraphEdge=undefined;browseGraph=false;focused=false;linkSource='';linkTarget='';editingLink='';
    highlightedPath=[];highlightedRelations=[];inspectorActivity=null;report=null;scenario=null;render();
    root.querySelector<HTMLElement>('.jump-inspector')?.focus({preventScroll:true});
  },'close-inspector',false);
  const kind=elem('div',{className:'inspector-kind'},icon(active?recordIcons[active.kind]:'link'),source?'Relationships':active?.kind??'Decision map');
  if(active&&!source)kind.dataset.entity=active.kind.toLowerCase();
  if(active?.kind==='Portal'&&!source)kind.style.setProperty('--portal-color',portalTone(portalInfo(s).nodes[active.id]));
  const header=elem('div',{className:'inspector-header'},
    elem('div',{},kind,title),close);
  panel.append(header);
  const inner=elem('div',{className:'inspector-content'});
  const contextActions=elem('div',{className:'inspector-actions node-context-actions'});
  if(active&&!source&&inspectorPage!=='Relationships')contextActions.append(button('See connected records',()=>{inspectorPage='Relationships';selectedGraphEdge=undefined;render();focusInspectorPage();},'link connected-records-action'));
  if(active&&canvasRecords.some(record=>record.id===active.id))contextActions.append(button(graphView.pins.has(active.id)?'Unpin position':'Pin position',()=>{graph.togglePin(active.id);render();},'link pin-action'));
  if(contextActions.childElementCount)inner.append(contextActions);
  const picker=recordSearch(records,id=>{
    if(!linkSource){graphView.camera=undefined;relationshipFilter='';graphType='';graphStatus='';focused=false;initiative='';}
    chooseGraphRecord(id);
  });
  if(browseGraph&&!active&&!source)picker.open=true;
  if(!source&&!active&&!browseGraph)return {controls,panels:[pane]};
  const aggregate=portalConnections.find(edge=>edge.id===selectedGraphEdge?.id);
  if(aggregate){
    header.querySelector('h2')!.textContent=relationName(aggregate.kind)+' across Portals';
    inner.append(sub(`${aggregate.dependencies.length} visible ${aggregate.dependencies.length===1?'dependency':'dependencies'}. Counts include only records you can access.`));
    const inspectRecord=(id:string)=>button(byId.get(id)?.title??'Record',()=>{selectedGraphEdge=undefined;selected=id;inspectorPage='Details';render();},'link');
    const sourceLink=(id:string)=>button('Open source canvas',()=>{enterPortal(sourcePortal(s,id));selected=id;render();},'link');
    for(const edge of aggregate.dependencies)inner.append(inspectorSection(relationName(edge.kind),
      elem('div',{className:'aggregate-path'},inspectRecord(edge.from),elem('span',{text:'→'}),inspectRecord(edge.to)),
      ...(edge.label?[sub(edge.label)]:[]),sourceLink(edge.from)));
    inner.append(button('Close dependency summary',()=>{selectedGraphEdge=undefined;render();}));
    panel.append(inner);return {controls,panels:[pane,panel]};
  }
  if(source||!active)inner.append(picker);
  if(source) {
    inner.append(sub(target?source.title+' → '+target.title:'Select a second record on the map or use Find a record.'));
    if(target&&!mayEdit(target))inner.append(sub('Editing a connection requires edit access to both initiatives.'));
    if(target&&mayEdit(target)&&!permits('canvas.relationships'))inner.append(sub('Your access does not include creating relationships.'));
    if(target&&mayEdit(target)&&permits('canvas.relationships')) {
      const existing=s.graph.find(e=>e.id===editingLink);
      inner.append(form(existing?'Edit relationship':'Relationship',[
        optionField('kind','Relationship type',relationshipKinds(s,source,target),{value:existing?.kind??'RELATED_TO'}),
        field('label','Relationship label',{optional:true,value:existing?.label}),
      ],data=>run(async()=>{
        const kind=String(data.kind);
        const reverse=kind.startsWith('reverse:');
        await call('edge',{kind:reverse?kind.slice(8):kind,label:data.label,
          from:reverse?target.id:source.id,to:reverse?source.id:target.id,id:existing?.id});
        linkSource='';linkTarget='';editingLink='';selectedGraphEdge=undefined;inspectorPage='Relationships';inspectorActivity=null;await refresh();
      },'Relationship saved'),existing?'Save relationship':'Connect records'));
      inner.append(sub('Related to adds context. Structured links can affect impact and reviews. Labels describe the connection.'));
    }
    inner.append(button('Cancel connection',()=>{linkSource='';linkTarget='';editingLink='';render();}));
    if(!target)inner.querySelector('details')!.open=true;
    panel.append(inner);
    return {controls,panels:[pane,panel]};
  }
  if(active) {
    if(selectedGraphEdge&&!s.graph.some(edge=>edge.id===selectedGraphEdge?.id))selectedGraphEdge=undefined;
    const pages:InspectorPage[]=['Details','Relationships',
      ...(active.kind==='Decision'?['Versions' as const]:[]),...(active.kind==='Proposal'?['Review' as const]:[]),'Activity'];
    if(!pages.includes(inspectorPage))inspectorPage='Details';
    const tabs=elem('div',{className:'inspector-tabs'});
    tabs.setAttribute('role','group');tabs.setAttribute('aria-label','Inspector sections');
    for(const page of pages){
      const tabButton=button(page,async()=>{
        inspectorPage=page;selectedGraphEdge=undefined;
        const proposal=s.proposals[active.id];
        if(page==='Review'&&proposal&&openProposal(proposal)&&!report)await run(inspectReport);
        else render();
        focusInspectorPage();
      });
      tabButton.setAttribute('aria-pressed',String(page===inspectorPage));tabs.append(tabButton);
    }
    panel.append(tabs);
    const open:Record<string,string>={Decision:'Decisions',Proposal:'Proposals',Action:'Actions',Meeting:'Evidence'};
    if(inspectorPage==='Details'){
      const home=sourcePortal(s,active.id);
      const data=portalInfo(s);
      if(active.kind!=='Portal'&&home!==currentPortal){
        inner.append(sub('Reference to an existing record'),button('Jump to source',()=>{
          enterPortal(home);chooseGraphRecord(active.id);
        },'link'));
        if(editor)inner.append(button('Remove canvas reference',()=>write('portalReference',
          {record:active.id,portal:currentPortal||undefined,remove:true})));
      }
      const backlinks=Object.entries(data.references).filter(([,ids])=>ids.includes(active.id));
      if(backlinks.length)inner.append(inspectorSection('Referenced in',...backlinks.map(([id])=>
        button(id==='root'?'Organization':data.nodes[id]?.title??'Portal',()=>enterPortal(id==='root'?'':id),'link'))));
      if(active.kind==='Portal'&&mayEdit(active)&&permits('canvas.appearance'))inner.append(inspectorSection('Portal color',portalColorPicker(s,active.id)));
      if(active.kind==='Portal'){
        const portal=data.nodes[active.id];
        const access=portal.members?`Restricted · ${portal.members.length} ${portal.members.length===1?'member':'members'} plus owner`:'Everyone in the workspace';
        inner.append(button('Open portal',()=>enterPortal(active.id),'primary'),
          inspectorSection('Portal',person(s,portal.owner),sub(access),
            ...(portal.members?.length?[peopleList(s,portal.members)]:[])));
        if(mayEdit(active)&&(permits('content.portalSettings')||permits('admin.portalMembers')))inner.append(elem('div',{className:'inspector-actions'},composer(portalManageForm(s,active.id)),
          ...(permits('content.portalSettings')?[button('Archive Portal',()=>write('portalUpdate',{record:active.id,archived:true}),'subtle')]:[])));
      }
      else inner.append(recordOverview(s,active,mayEdit(active)));
      if(mayEdit(active)&&permits('canvas.resize'))inner.append(inspectorSection('Node size',nodeSizeControl(s,active.id)));
      const management=elem('div',{className:'inspector-actions record-management'});
      if(s.members[s.actor]==='admin'&&active.kind!=='Portal'&&active.kind!=='Stakeholder'&&active.kind!=='Proposal')management.append(composer(moveRecordForm(s,active.id)));
      if(editor&&permits('admin.portalMembers')&&active.kind!=='Portal')management.append(composer(form('Share record',[optionField('members','Workspace members',members(s),
        {type:'multiple',optional:true,value:s.collaboration.portals?.shares[active.id]??[]})],data=>write('portalShare',{...data,record:active.id}))));
      if(management.childElementCount)inner.append(management);
      const neighbors=[...new Set(s.graph.filter(edge=>edge.from===active.id||edge.to===active.id)
        .map(edge=>edge.from===active.id?edge.to:edge.from))].filter(id=>byId.has(id));
      if(neighbors.length)inner.append(inspectorSection('Connected records',
        ...neighbors.slice(0,4).map(id=>{
          const kind=byId.get(id)!.kind;
          const category=elem('small',{className:'entity-tag'},icon(recordIcons[kind]),kind);
          category.dataset.entity=kind.toLowerCase();
          return elem('div',{className:'inspector-related'},recordJump(s,id),category);
        }),
        ...(neighbors.length>4?[button(`See all ${neighbors.length} connected records`,()=>{
          inspectorPage='Relationships';render();focusInspectorPage();
        },'link')]:[])));
      if(open[active.kind])inner.append(button('Open record',()=>{
        change(open[active.kind],active.id);
        if(s.proposals[active.id]&&openProposal(s.proposals[active.id]))void run(inspectReport);
      },'link inspector-full-record'));
    }
    if(inspectorPage==='Versions')inner.append(decisionVersions(s,active.id));
    if(inspectorPage==='Review')inner.append(proposalDetail(s,s.proposals[active.id],editor,true));
    if(inspectorPage==='Activity')inner.append(activityPanel(s,active));
    if(inspectorPage==='Details'||inspectorPage==='Relationships'){
      if(active.kind!=='Portal'&&mayEdit(active)&&!s.decisions[active.id]?.supersededBy){
        const connect=iconButton('Connect from here','link',()=>{
        linkSource=active.id;linkTarget='';render();
        root.querySelector<HTMLElement>('.map-inspector input[type="search"]')?.focus({preventScroll:true});
        },'connect-record');
        if(inspectorPage==='Details'){
          const actions=inner.querySelector('.inspector-actions');
          if(actions)actions.append(connect);else inner.prepend(connect);
        } else inner.append(connect);
      }
    }
    if(inspectorPage!=='Relationships'){panel.append(inner);return {controls,panels:[pane,panel]};}
    if(active.kind==='Portal'){
      const portalLinks=portalConnections.filter(edge=>edge.from===active.id||edge.to===active.id);
      const contents=records.filter(record=>record.kind==='Portal'?canvas.nodes[record.id]?.parent===active.id:sourcePortal(s,record.id)===active.id);
      if(portalLinks.length)inner.append(inspectorSection('Connected Portals',...portalLinks.map(edge=>{
        const other=edge.from===active.id?edge.to:edge.from;
        return elem('div',{className:'inspector-related'},button(byId.get(other)?.title??'Portal',()=>{selected=other;graphView.camera=undefined;render();},'link'),
          button(`${relationName(edge.kind)} · ${edge.dependencies.length}`,()=>{selectedGraphEdge=edge;render();},'link'));
      })));
      if(contents.length)inner.append(inspectorSection('Canvas records',...contents.slice(0,100).map(record=>recordJump(s,record.id)),
        ...(contents.length>100?[button('Open Portal to browse all records',()=>enterPortal(active.id),'link')]:[])));
      if(!portalLinks.length&&!contents.length)inner.append(sub('No connected records in your accessible graph.'));
      panel.append(inner);return {controls,panels:[pane,panel]};
    }

    if(selectedGraphEdge)inner.append(sub('Selected relationship · '+relationName(selectedGraphEdge.kind)+
      (selectedGraphEdge.label?' · '+selectedGraphEdge.label:'')),
      button('Show all relationships',()=>{selectedGraphEdge=undefined;render();}));
  } else {
    panel.append(inner);return {controls,panels:[pane,panel]};
  }
  const allowed=new Set(records.map(record=>record.id));
  const links=s.graph.filter(e=>allowed.has(e.from)&&allowed.has(e.to)&&(!selected||e.from===selected||e.to===selected));
  const rows=(selectedGraphEdge?links.filter(edge=>edge.id===selectedGraphEdge?.id):links).slice(0,active?100:10).map(e=>{
    const other=e.from===selected?e.to:e.from;
    const description=active?byId.get(other)!.title:byId.get(e.from)!.title+(e.kind==='RELATED_TO'?' ↔ ':' → ')+byId.get(e.to)!.title;
    const direction=active&&e.kind!=='RELATED_TO'?(e.from===selected?'Outgoing · ':'Incoming · '):'';
    const related=button(description,()=>jumpToRecord(other),'link');
    if(byId.get(other)?.kind==='Stakeholder')related.dataset.stakeholder=other;
    const relation=sub(direction+relationName(e.kind)+(e.label?' · '+e.label:''));
    relation.classList.add('relationship-kind');relation.style.setProperty('--edge-tone',edgeTone(e.kind));
    const item=row(related,relation,
      ...(mayEdit(byId.get(e.from))&&mayEdit(byId.get(e.to))&&e.id?[elem('div',{className:'relationship-actions'},
        button('Edit relationship',()=>{editingLink=e.id!;linkSource=e.from;linkTarget=e.to;render();}),
        button('Remove relationship',()=>{const confirmation:HTMLDivElement=elem('div',{className:'bar'},label('Remove this relationship?'),
          button('Remove',()=>write('edge',{id:e.id,remove:true})),button('Cancel',()=>confirmation.remove()));
          item.querySelector('.relationship-confirmation')?.remove();confirmation.classList.add('relationship-confirmation');
          item.append(confirmation);confirmation.querySelector('button')?.focus();}))]:[]));
    return item;
  });
  const list=listPanel('Connected records',rows);
  if(!selectedGraphEdge&&links.length>rows.length)list.append(sub(active?'Showing the first 100 relationships. Filter by type to narrow the list.':'Select a record to see its relationships.'));
  inner.append(list);panel.append(inner);
  return {controls,panels:[pane,panel]};
}
function documentForm(s:Model,existing?:NonNullable<Workspace['collaboration']['documents']>[string]) {
  return form(existing?'Edit document':'Add document',[
    field('title','Document title',{value:existing?.title}),
    field('url','Shared HTTPS URL (visible to workspace members)',{type:'url',optional:true,value:existing?.url}),
    optionField('initiative','Initiative',options(s.initiatives),{optional:true,value:existing?.initiative??initiative}),
  ],data=>write('document',{...data,id:existing?.id},true),'Save document');
}
function publicationEvidenceButton(id:string,caption='Show publication evidence') {
  const evidence=elem('div',{className:'publication-evidence'});
  return elem('div',{},button(caption,async()=>{
      try {
        const value=await call<NonNullable<Workspace['versions'][string]['publication']>|null>('publicationEvidence',{version:id});
        evidence.replaceChildren(...(!value?[sub('This older version has no stored impact report.')]:[
          table(['Changed field','Previous','Published'],value.report.diff.map(x=>[fieldTitle(x.field),model?diffValue(model,x.field,x.old):format(x.old),model?diffValue(model,x.field,x.new):format(x.new)])),
          ...value.report.impact.map(x=>row(label(x.path.map(id=>value.labels?.[id]??name(id)).join(' → ')),pill(x.direct?'Direct':'Indirect'))),
          ...value.report.constraints.map(rule=>row(label(`${value.labels?.[rule.left]??name(rule.left)} ${rule.operator} ${value.labels?.[rule.right]??name(rule.right)}`),pill(`${rule.baseline} → ${rule.proposed}`))),
        ]));
      } catch(error) {evidence.replaceChildren(sub(error instanceof Error?error.message:'Evidence unavailable.'));}
    },'link'),evidence);
}
function auditTarget(s:Model,id:string) {
  if(Object.hasOwn(s.members,id))return personName(s,id);
  if(portalInfo(s).nodes[id])return portalInfo(s).nodes[id].title;
  const label=name(id);
  return label===id&&/^[0-9a-f-]{30,}|:/.test(id)?'Workspace record':label;
}
type MemberLookupMode='name'|'email'|'accountId';
let memberSearch:{mode:MemberLookupMode;query:string;rows:{accountId:string;displayName:string;member:string|null}[]}|null=null;
function workspaceAudit(s:Model) {
  // Readable audit: people by display name and events in plain language; raw identifiers stay out of view.
  const rows=(historyAudit??s.audit.slice().reverse()).map(log=>elem('tr',{},elem('td',{text:when(log.at)}),
    elem('td',{},person(s,log.actor)),elem('td',{text:recordState(log.action)}),elem('td',{text:auditTarget(s,log.target)}),elem('td',{text:/^[0-9a-f]{64}$/.test(log.reason??'')?'Reviewed impact fingerprint recorded':log.reason??'—'})));
  const head=elem('tr',{},...['When','Person','Event','Record','Reason'].map(text=>{const cell=elem('th',{text});cell.scope='col';return cell;}));
  const scroll=elem('div',{className:'table-scroll'},elem('table',{},elem('thead',{},head),elem('tbody',{},...rows)));
  scroll.tabIndex=0;scroll.setAttribute('aria-label','Audit history');
  const audit=box('Audit history',scroll);
  function page(before:string|null,previous:(string|null)[]) {return run(async()=>{
    const value=await call<{rows:Workspace['audit'];nextCursor:string|null}>('auditPage',{before});
    historyAudit=value.rows;nextAudit=value.nextCursor;auditCursor=before;auditPrevious=previous;
  });}
  const actions=elem('div',{className:'record-tools audit-actions'});
  if(historyAudit===null)actions.append(button('Load recent audit entries',()=>page(null,[])));
  if(auditPrevious.length)actions.append(button('Newer audit entries',()=>page(auditPrevious.at(-1)??null,auditPrevious.slice(0,-1))));
  if(nextAudit!==null)actions.append(button('Older audit entries',()=>page(nextAudit,[...auditPrevious,auditCursor])));
  if(actions.childElementCount)audit.append(actions);
  return audit;
}
function metric(title:string,value:number) {
  return elem('section',{className:'metric'},elem('strong',{text:String(value)}),elem('span',{text:title}));
}
function planning(s:Model) {
  const summary=box('Initiative planning',sub('Planning estimates use explicit action durations and dependencies. They do not predict a delivery date.'));
  summary.append(form('Analyze an initiative',[optionField('initiative','Initiative',options(s.initiatives),{value:initiative})],
    data=>run(async()=>{plan=await call<NonNullable<typeof plan>>('initiativeAnalysis',data);}), 'Analyze'));
  if(plan) {
    const p=plan.progress, schedule=plan.schedule;
    summary.append(elem('div',{className:'metric-grid'},
      metric('Approved decisions',plan.summary.approved),
      metric('Awaiting review',plan.summary.pendingReview),
      metric('Open reassessments',plan.summary.unresolved)));
    if(plan.outcome)summary.append(box('Recorded initiative outcome',pill(plan.outcome.status.replaceAll('_',' ')),
      label(plan.outcome.measure),sub(plan.outcome.evidence)));
    summary.append(box('Weighted progress',sub(p.fraction===null?
      `No complete estimate · ${p.missingWeightIds.length} missing weights · ${p.unknownStatuses} unknown statuses`:
      `${p.completedWeight} of ${p.totalWeight} weighted units confirmed complete · ${p.unknownStatuses} unknown statuses`)));
    summary.append(schedule.status==='KNOWN'?box('Critical path',sub(`${schedule.durationDays} estimated days · ${schedule.path.map(name).join(' → ')}`),
      table(['Action','Earliest start','Earliest finish'],schedule.schedule.map(x=>[name(x.id),String(x.earliestStartDays),String(x.earliestFinishDays)]))):
      box('Critical path unavailable',sub(schedule.reason.replaceAll('_',' ')),sub(schedule.ids.map(name).join(', '))));
  }
  const writable=options(s.initiatives).filter(([id])=>canEditInitiative(s,s.actor,id));
  if(writable.length)summary.append(form('Record a measured outcome',[
    optionField('initiative','Initiative',writable,{value:initiative}),
    optionField('status','Outcome status',choices(['MET','NOT_MET','UNKNOWN'])),
    field('measure','Measure'),field('evidence','Evidence or reason it is unknown',{type:'textarea'}),
  ],data=>run(async()=>{
    await call('outcome',data);await refresh();
    plan=await call<NonNullable<typeof plan>>('initiativeAnalysis',{initiative:data.initiative});
  },'Outcome recorded'),'Record outcome'));
  return summary;
}
// Decision Checks: one shared editor, used on the initiative page and in Administration › Governance.
const checkKinds=['DATE_EQUAL','BUDGET_MIN','BUDGET_MAX','NUMBER_MIN','NUMBER_MAX','COMPLETION_REQUIRED','MUTUALLY_EXCLUSIVE','REVIEWER_MIN'];
const checkKindNames:Record<string,string>={DATE_EQUAL:'Same date',BUDGET_MIN:'Minimum budget',BUDGET_MAX:'Maximum budget',
  NUMBER_MIN:'Minimum duration',NUMBER_MAX:'Maximum duration',COMPLETION_REQUIRED:'Completion required',
  MUTUALLY_EXCLUSIVE:'Mutually exclusive',REVIEWER_MIN:'Minimum reviewers'};
function checkSummary(rule:RuleRecord['rule']):string {
  switch(rule.kind){
    case 'DATE_EQUAL':return `${name(rule.left)} and ${name(rule.right)} share a date`;
    case 'MUTUALLY_EXCLUSIVE':return `Only one of ${name(rule.left)} or ${name(rule.right)} is active`;
    case 'BUDGET_MIN':return `${name(rule.target)} budget at least ${rule.amount} ${rule.currency}`;
    case 'BUDGET_MAX':return `${name(rule.target)} budget at most ${rule.amount} ${rule.currency}`;
    case 'NUMBER_MIN':return `${name(rule.target)} takes at least ${rule.amount} days`;
    case 'NUMBER_MAX':return `${name(rule.target)} takes at most ${rule.amount} days`;
    case 'COMPLETION_REQUIRED':return `${name(rule.target)} must be complete`;
    case 'REVIEWER_MIN':return `At least ${rule.count} independent ${rule.count===1?'reviewer':'reviewers'}`;
  }
}
/** Rule operands must be active records of the rule's initiative; `scope` fixes the initiative. */
function decisionCheckForm(s:Model,title:string,manageable:Option[],existing?:RuleRecord,scope?:string) {
  const current=existing?.rule;
  const inScope=<T extends {id:string;title:string;initiative?:string;archived?:boolean;supersededBy?:string}>(items:Record<string,T>):Option[]=>
    Object.values(items).filter(x=>!x.archived&&!x.supersededBy&&(!scope||x.initiative===scope)).map(x=>[x.id,x.title]);
  const decisions=scope?inScope(s.decisions):options(s.decisions),actions=scope?inScope(s.actions):options(s.actions);
  return form(title,[
    ...(scope?[]:[optionField('initiative','Initiative',manageable,{value:existing?.initiative??initiative})]),
    optionField('kind','Rule type',checkKinds.map(kind=>[kind,checkKindNames[kind]]),{value:current?.kind}),
    optionField('left','First decision (same date or exclusivity)',decisions,{optional:true,value:current&&'left' in current?current.left:undefined}),
    optionField('right','Second decision (same date or exclusivity)',decisions,{optional:true,value:current&&'right' in current?current.right:undefined}),
    optionField('targetDecision','Decision (budget rules)',decisions,{optional:true,value:current&&'target' in current&&s.decisions[current.target]?current.target:undefined}),
    optionField('targetAction','Action (completion or duration rules)',actions,{optional:true,value:current&&'target' in current&&s.actions[current.target]?current.target:undefined}),
    field('amount','Limit or reviewer count',{type:'number',optional:true,value:current&&'amount' in current?current.amount:current&&'count' in current?current.count:undefined}),
    field('currency','Currency (budget rules)',{optional:true,value:current&&'currency' in current?current.currency:undefined}),
    optionField('severity','Severity',choices(['ADVISORY','BLOCKING']),{value:existing?.severity}),
    field('enabled','Enabled',{type:'checkbox',optional:true,value:existing?.enabled??true}),field('reason','Reason'),
  ],data=>write('structuredRule',{...data,...(scope?{initiative:scope}:{}),id:existing?.id}),'Save rule');
}
function checkRow(rule:RuleRecord,...tools:Node[]) {
  return elem('div',{className:'check-row'},elem('div',{className:'check-text'},
    elem('span',{className:'check-kind',text:checkKindNames[rule.rule.kind]??rule.rule.kind}),
    elem('span',{text:checkSummary(rule.rule)})),
    stateBadge(rule.enabled?rule.severity:'DISABLED'),...tools);
}
/** Decision Checks section of an initiative's page. Readers see the rules; maintainers with policy rights edit them. */
function initiativeChecks(s:Model,id:string) {
  const rules=Object.values(s.collaboration.rules).filter(rule=>rule.initiative===id);
  const manage=permits('gov.policies')&&canManageInitiative(s,s.actor,id);
  const editor=(rule:RuleRecord)=>{
    // A short visible "Edit" with a distinct accessible name per rule.
    const title=`Edit check: ${checkSummary(rule.rule)}`;
    const control=composer(decisionCheckForm(s,title,[],rule,id),'Edit');
    control.querySelector('button')!.setAttribute('aria-label',title);
    control.querySelector('dialog')!.setAttribute('aria-label',title);
    return control;
  };
  const rows=rules.map(rule=>checkRow(rule,...(manage?[editor(rule)]:[])));
  return inspectorSection('Decision Checks',
    ...(rows.length?rows:[sub('No Decision Checks for this initiative. Checks run in every impact report.')]),
    ...(manage?[composer(decisionCheckForm(s,'New Decision Check',[],undefined,id))]:[]));
}
function structuredChecks(s:Model) {
  const rules=Object.values(s.collaboration.rules).filter(rule=>!initiative||rule.initiative===initiative);
  const registry=listPanel('Decision Checks',rules.map(r=>checkRow(r,button('Edit',()=>openDetails(r.id),'link'),label(name(r.initiative)))));
  const manageable=Object.values(s.initiatives).filter(repo=>canManageInitiative(s,s.actor,repo.id));
  if(!manageable.length)return [registry];
  const rule=s.collaboration.rules[selected];
  const existing=rule&&canManageInitiative(s,s.actor,rule.initiative)?rule:undefined;
  return [registry,decisionCheckForm(s,existing?'Edit Decision Check':'New Decision Check',manageable.map(repo=>[repo.id,repo.title]),existing)];
}
function inbox(s:Model) {
  return [listPanel('Notifications',(s.collaboration.inbox[s.actor]??[]).slice().reverse().map(item=>{
    const entry=elem('div',{className:'notification'+(item.read?'':' is-unread')},
      elem('div',{className:'register-main'},elem('span',{className:'notification-type',text:recordState(item.type.replaceAll(' ','_'))}),
        elem('span',{className:'register-meta',text:`${name(item.target)} · ${when(item.at)}`})),
      button('Open',()=>openTarget(s,item.target),'link'),
      ...(!item.read?[button('Mark read',()=>write('readInbox',{id:item.id}),'subtle')]:[]));
    entry.classList.add('row');entry.dataset.type=item.type;
    return entry;
  }))];
}
function openTarget(s:Model,id:string) {
  change(s.proposals[id]?'Proposals':s.decisions[id]?'Decisions':'Actions',id);
  if(s.proposals[id]&&openProposal(s.proposals[id]))void run(inspectReport);
}
// Governance obligations for the current person, computed from authorized state (never pruned).
function attention(s:Model) {
  const me=s.actor,day=today();
  const proposals=Object.values(s.proposals).filter(p=>s.decisions[p.decision]&&!s.decisions[p.decision].archived);
  return {
    reviews:proposals.filter(p=>p.state==='IN_REVIEW'&&p.reviewers.includes(me)&&!p.approved.includes(me)),
    returned:proposals.filter(p=>p.author===me&&!p.resolution&&(p.state==='CHANGES_REQUESTED'||p.state==='DRAFT'&&Boolean(p.approvalReset))),
    reassess:Object.entries(s.obligations).filter(([,o])=>!o.resolved&&s.actions[o.action]?.assignee===me&&!s.actions[o.action].archived),
    revalidate:Object.values(s.decisions).filter(d=>d.review?.owner===me&&d.review.due&&d.review.due<=day&&!d.archived&&!d.supersededBy),
    overdue:Object.values(s.actions).filter(a=>a.assignee===me&&!a.archived&&a.due&&a.due<day&&!['COMPLETED','CANCELLED'].includes(executionState(a))),
  };
}
function attentionCount(s:Model){const q=attention(s);return q.reviews.length+q.returned.length+q.reassess.length+q.revalidate.length+q.overdue.length;}
function inboxPage(s:Model) {
  const q=attention(s);
  const group=(title:string,rows:Node[])=>rows.length?inspectorSection(`${title} · ${rows.length}`,...rows):null;
  const groups=[
    group('Reviews awaiting you',q.reviews.map(p=>elem('div',{className:'linked-row'},button(p.alternative??p.content.title,()=>openTarget(s,p.id),'link'),
      elem('span',{className:'linked-meta',text:`For ${name(p.decision)} · by ${personName(s,p.author)}`}),stateBadge(p.state)))),
    group('Returned to you',q.returned.map(p=>elem('div',{className:'considered'},elem('div',{className:'linked-row'},
      button(p.alternative??p.content.title,()=>openTarget(s,p.id),'link'),stateBadge(p.state)),
      elem('p',{className:'note considered-reason',text:p.state==='CHANGES_REQUESTED'?
        (p.reviews??[]).filter(entry=>entry.outcome==='CHANGES').at(-1)?.reason??'Changes requested':p.approvalReset??''})))),
    group('Decisions to revalidate',q.revalidate.map(d=>elem('div',{className:'linked-row'},button(d.title,()=>openTarget(s,d.id),'link'),
      elem('span',{className:'linked-meta',text:d.review?.trigger?`Upstream: ${name(d.review.trigger.decision)}`:`Review due ${d.review?.due}`})))),
    group('Actions to reassess',q.reassess.map(([,o])=>elem('div',{className:'linked-row'},button(name(o.action),()=>openTarget(s,o.action),'link'),
      elem('span',{className:'linked-meta',text:`After decision version ${s.versions[o.version]?.number??'—'}`})))),
    group('Your overdue actions',q.overdue.map(a=>elem('div',{className:'linked-row'},button(a.title,()=>openTarget(s,a.id),'link'),
      dueLabel(a.due)??'',stateBadge(executionState(a))))),
  ].filter((section):section is HTMLElement=>Boolean(section));
  const panel=elem('section',{className:'surface record-view inbox-view'},
    recordHeader('Needs your attention',groups.length?'Your queue':'You are all caught up',[],
      [button('Refresh',()=>run(async()=>{clearJiraStatuses();await refresh();}),'subtle')]),
    ...(groups.length?groups:[sub('No reviews, returned proposals, revalidations, reassessments or overdue actions are waiting for you.')]));
  const [notifications]=inbox(s);notifications.querySelector('h2')?.remove();
  const history=elem('details',{className:'notifications'},elem('summary',{},elem('span',{text:'Notification history'})),notifications);
  history.open=(s.collaboration.inbox[s.actor]??[]).some(item=>!item.read);
  panel.append(history);
  return [panel];
}
function governanceForm(s:Model,id:string) {
  const policy=s.initiatives[id].governance;
  const eligible=members(s,true);
  return form('Initiative governance',[
    optionField('editors','Initiative editors',eligible,{type:'multiple',optional:true,value:policy?.editors}),
    optionField('maintainers','Initiative maintainers',eligible,{type:'multiple',optional:true,value:policy?.maintainers}),
    optionField('reviewers','Default independent reviewers',eligible,{type:'multiple',optional:true,value:policy?.reviewers}),
    field('minimum','Minimum independent reviewers',{type:'number',value:policy?.minimum??1}),
    field('reason','Reason'),
  ],data=>write('initiativeGovernance',{...data,id}),'Save governance');
}
function planningDetails(s:Model) {
  const dialog=elem('dialog',{className:'composer-dialog'});
  dialog.setAttribute('aria-label','Initiative planning');
  const summary=planning(s);
  dialog.append(summary);
  const trigger=button('Initiative planning',()=>{planningOpen=true;dialog.showModal();});
  summary.prepend(button('Close',()=>dialog.close(),'close-composer'));
  dialog.onclose=()=>{planningOpen=false;trigger.focus();};
  if(planningOpen)queueMicrotask(()=>{if(dialog.isConnected&&!dialog.open)dialog.showModal();});
  return elem('div',{className:'composer-trigger'},trigger,dialog);
}
async function exportWorkspaceData(s:Model) {
  const workspace=s.id;
  const sections=['members','initiatives','meetings','decisions','proposals','actions','milestones','edges',
    'constraints','obligations','reassessmentWork','collaboration','audit','versions','publication','privacy'];
  const output:Record<string,unknown>={workspace,title:s.title};
  let revision:number|undefined;
  for(const section of sections) {
    const history=['audit','versions','publication'].includes(section);
    const rows:unknown[]=[];
    let offset:number|null=0;
    do {
      const page:{revision:number;value:unknown;next:number|null}=await call('privacyExport',{workspace,section,offset,revision});
      revision=page.revision;
      if(history&&page.value)rows.push(page.value);
      else if(!history)output[section]=page.value;
      offset=page.next;
    } while(offset!==null);
    if(history)output[section]=rows;
  }
  output.revision=revision;
  const url=URL.createObjectURL(new Blob([JSON.stringify(output,null,2)],{type:'application/json'}));
  const anchor=elem('a');anchor.href=url;anchor.download='decifold-workspace.json';anchor.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
// ── Settings (personal) and Administration (workspace) ─────────────────────────────────────────
let settingsSection='';
let adminSection='';
type AccessDraft={account:string;name:string;preset:Preset;custom:Set<Capability>|null;scope:'workspace'|'portals';
  grants:Map<string,Grant>;entry:string;reason:string;confirmSelf:boolean;adding:boolean;removing:boolean};
let accessDraft:AccessDraft|null=null;
let memberQuery='';
let memberFilter='';
let addingPeople=false;
let resetArmed=false;
let portalFocus='';
const collapsedPortals=new Set<string>();

function settingsLayout(label:string,sections:{key:string;title:string}[],active:string,choose:(key:string)=>void,content:Node[]) {
  const nav=elem('nav',{className:'settings-nav'});nav.setAttribute('aria-label',label+' sections');
  for(const section of sections){
    const item=button(section.title,()=>choose(section.key),'settings-tab');
    if(section.key===active)item.setAttribute('aria-current','page');
    nav.append(item);
  }
  return elem('div',{className:'settings-page'},nav,elem('div',{className:'settings-body'},...content));
}
function settingGroup(title:string,intro:string,...rows:Node[]) {
  return elem('section',{className:'setting-group'},elem('h2',{text:title}),...(intro?[elem('p',{className:'setting-intro',text:intro})]:[]),...rows);
}
function settingRow(title:string,hint:string,...control:Node[]) {
  return elem('div',{className:'setting-row'},
    elem('div',{className:'setting-text'},elem('span',{className:'setting-title',text:title}),...(hint?[elem('span',{className:'setting-hint',text:hint})]:[])),
    elem('div',{className:'setting-control'},...control));
}
function switchControl(label:string,checked:boolean,change:(value:boolean)=>void,key:string) {
  const input=elem('input',{className:'switch'});input.type='checkbox';input.setAttribute('role','switch');
  input.checked=checked;input.setAttribute('aria-label',label);input.dataset.pref=key;input.onchange=()=>change(input.checked);
  return input;
}
function choiceGroup(label:string,options:[string,string][],value:string,choose:(next:string)=>void,key:string) {
  const group=segmented(label,options,value,choose);group.dataset.pref=key;return group;
}
function rangeControl(label:string,range:{min:number;max:number},value:number,format:(value:number)=>string,
  live:(value:number)=>void,commit:(value:number)=>void,key:string) {
  const input=elem('input',{className:'setting-range'});
  input.type='range';input.min=String(range.min);input.max=String(range.max);input.step='1';input.value=String(value);
  input.setAttribute('aria-label',label);input.dataset.pref=key;
  const output=elem('output',{className:'setting-range-value'});output.setAttribute('aria-hidden','true');
  const paint=()=>{const current=Number(input.value);output.textContent=format(current);input.setAttribute('aria-valuetext',format(current));
    input.style.setProperty('--fill',`${(current-range.min)/(range.max-range.min)*100}%`);};
  paint();input.oninput=()=>{paint();live(Number(input.value));};input.onchange=()=>commit(Number(input.value));
  return elem('div',{className:'setting-range-field'},input,output);
}
function settingsPage(s:Model) {
  const sections=[{key:'appearance',title:'Appearance'},{key:'map',title:'Map preferences'}];
  const active=sections.some(section=>section.key===settingsSection)?settingsSection:'appearance';
  const choose=(key:string)=>{settingsSection=key;resetArmed=false;render();root.querySelector<HTMLElement>('.settings-nav [aria-current]')?.focus();};
  const p=preferences;
  const content:Node[]=[];
  if(active==='appearance')content.push(settingGroup('Appearance','These settings apply only to you and only change how Decifold looks for you.',
    settingRow('Theme','System follows your device setting.',
      choiceGroup('Theme',themes.map(value=>[value,value==='system'?'System':value==='light'?'Light':'Dark']),p.theme,
        value=>updatePreferences(next=>{next.theme=value as Preferences['theme'];},{focus:'theme'}),'theme')),
    settingRow('Text size','Scales text throughout the app.',
      rangeControl('Text size',fontSizeRange,p.fontSize,value=>`${value} px`,
        value=>{preferences={...preferences,fontSize:value};applyPreferences();},
        value=>updatePreferences(next=>{next.fontSize=value;},{redraw:false}),'fontSize')),
    settingRow('Density','Spacing between rows, fields and controls.',
      choiceGroup('Interface density',densities.map(value=>[value,value[0].toUpperCase()+value.slice(1)]),p.density,
        value=>updatePreferences(next=>{next.density=value as Preferences['density'];},{focus:'density'}),'density')),
    settingRow('Reduce motion','Turns off animated transitions. When off, your system setting still applies.',
      switchControl('Reduce motion',p.motion==='reduce',value=>updatePreferences(next=>{next.motion=value?'reduce':'system';},{focus:'motion'}),'motion'))));
  if(active==='map'){
    const paths=portalPaths(activePortals(s)).filter(path=>path.id);
    const entry=elem('select');entry.setAttribute('aria-label','Default Portal');entry.dataset.pref='entry';
    entry.append(new Option(s.rootAccess===false?'Workspace default':'Workspace default (organization canvas)',''),...paths.map(path=>new Option(path.path,path.id)));
    entry.value=paths.some(path=>path.id===p.entry[s.id])?p.entry[s.id]:'';
    entry.onchange=()=>{preferenceNote='Saving…';paintPreferenceNote();void persistPreferences(entry.value||null);};
    const zoom=elem('select');zoom.setAttribute('aria-label','Default zoom');zoom.dataset.pref='zoom';
    zoom.append(...zoomLevels.map(value=>new Option(value?`${value}%`:'Fit to screen',String(value))));
    zoom.value=String(p.map.zoom);
    zoom.onchange=()=>updatePreferences(next=>{next.map.zoom=Number(zoom.value) as Preferences['map']['zoom'];},{redraw:false});
    const swatches=elem('div',{className:'canvas-swatches'});swatches.setAttribute('role','radiogroup');swatches.setAttribute('aria-label','Canvas background');
    swatches.dataset.pref='background';
    const keys=Object.keys(canvasBackgrounds) as Preferences['map']['background'][];
    keys.forEach((key,index)=>{
      const swatch=button('',()=>updatePreferences(next=>{next.map.background=key;},{focus:'background'}),'canvas-swatch');
      swatch.setAttribute('role','radio');swatch.setAttribute('aria-checked',String(p.map.background===key));
      swatch.setAttribute('aria-label',canvasBackgrounds[key]);swatch.title=canvasBackgrounds[key];swatch.dataset.canvas=key;
      swatch.tabIndex=p.map.background===key?0:-1;
      swatch.onkeydown=event=>{
        const step=event.key==='ArrowRight'||event.key==='ArrowDown'?1:event.key==='ArrowLeft'||event.key==='ArrowUp'?-1:0;
        if(!step)return;event.preventDefault();
        const nextKey=keys[(index+step+keys.length)%keys.length];
        updatePreferences(next=>{next.map.background=nextKey;},{focus:'background'});
      };
      swatches.append(swatch);
    });
    content.push(settingGroup('Map preferences','Your Decision map defaults. Shared node sizes and Portal colors set by editors are not affected.',
      settingRow('Default node size','Used for records that have no shared size.',
        rangeControl('Default node size',nodeScaleRange,p.map.nodeScale,value=>`${value} of ${nodeScaleRange.max}`,()=>undefined,
          value=>updatePreferences(next=>{next.map.nodeScale=value;},{redraw:false}),'nodeScale')),
      settingRow('Canvas background','',swatches,elem('span',{className:'setting-value',text:canvasBackgrounds[p.map.background]})),
      settingRow('Dot grid','Show the dotted grid behind the map.',
        switchControl('Show dot grid',p.map.grid,value=>updatePreferences(next=>{next.map.grid=value;},{focus:'grid'}),'grid')),
      settingRow('Relationship labels','Show captions such as “Depends on” along connections.',
        switchControl('Show relationship labels',p.map.labels,value=>updatePreferences(next=>{next.map.labels=value;},{focus:'labels'}),'labels')),
      settingRow('Default zoom','Applied when a canvas opens.',zoom),
      settingRow('Default Portal','Opens first in this workspace. You only see Portals you can access.',entry)));
  }
  const reset=button(resetArmed?'Confirm reset':'Reset to defaults',()=>{
    if(!resetArmed){resetArmed=true;render();root.querySelector<HTMLElement>('.preference-reset')?.focus();return;}
    resetArmed=false;
    void run(async()=>{preferences=await call<Preferences>('resetPreferences');applyPreferences();},'Preferences reset to defaults');
  },resetArmed?'preference-reset danger':'preference-reset subtle');
  const note=elem('p',{className:'preference-note',text:preferenceNote});note.setAttribute('role','status');
  content.push(elem('div',{className:'setting-footer'},reset,...(resetArmed?[button('Cancel',()=>{resetArmed=false;render();},'subtle')]:[]),note));
  return settingsLayout('Settings',sections,active,choose,content);
}

// Administration is shown to workspace administrators only. Other members' capabilities still apply
// where they work (for example record Activity); the resolver enforces every operation regardless.
function adminSections(s:Model) {
  if(s.members[s.actor]!=='admin')return [];
  return [{key:'members',title:'Members'},{key:'roles',title:'Roles and permissions'},{key:'portals',title:'Portal access'},
    {key:'governance',title:'Governance'},{key:'records',title:'Records'},{key:'audit',title:'Audit history'},{key:'privacy',title:'Privacy and data'}];
}
function administrationPage(s:Model) {
  const sections=adminSections(s);
  const active=sections.some(section=>section.key===adminSection)?adminSection:sections[0]?.key??'';
  const choose=(key:string)=>{adminSection=key;selected='';render();root.querySelector<HTMLElement>('.settings-nav [aria-current]')?.focus();};
  const content:Node[]=active==='members'?membersSection(s):active==='roles'?rolesSection(s):active==='portals'?portalAccessSection(s):
    active==='governance'?governanceSection(s):active==='records'?recordsSection(s):active==='audit'?[workspaceAudit(s)]:
    active==='privacy'?[privacySection(s)]:[sub('You have no administration permissions in this workspace.')];
  return settingsLayout('Administration',sections,active,choose,content);
}

// Members ─────────────────────────────────────────────────────────────────────────────────────────
function profileOf(s:Model,id:string):AccessProfile {return s.collaboration.access?.[id]??{};}
function presetOf(s:Model,id:string):Preset {
  const profile=profileOf(s,id),role=s.members[id];
  return profile.preset&&presets[profile.preset].role===role?profile.preset:defaultPreset(role);
}
function accessSummary(s:Model,id:string) {
  const profile=profileOf(s,id);
  if(s.members[id]==='admin')return 'Entire organization';
  const count=profile.grants?.length??0;
  if(profile.scope==='portals')return `${count} selected ${count===1?'Portal':'Portals'}`;
  return count?`Entire organization + ${count} ${count===1?'grant':'grants'}`:'Entire organization';
}
function draftFor(s:Model,id:string,name=''):AccessDraft {
  const profile=profileOf(s,id);
  const member=Object.hasOwn(s.members,id);
  return {account:id,name,preset:member?presetOf(s,id):'editor',custom:profile.capabilities?new Set(profile.capabilities):null,
    scope:profile.scope??'workspace',grants:new Map((profile.grants??[]).map(grant=>[grant.portal,{...grant}])),
    entry:profile.entry??'',reason:'',confirmSelf:false,adding:!member,removing:false};
}
function draftCapabilities(d:AccessDraft):Set<Capability> {
  const role=presets[d.preset].role;
  if(role==='admin')return roleCeiling('admin');
  const ceiling=roleCeiling(role);
  return new Set([...(d.custom??presets[d.preset].capabilities),...includedCapabilities].filter(key=>ceiling.has(key)));
}
function simulatedAccess(s:Model,d:AccessDraft):Pick<Workspace,'members'|'collaboration'> {
  const profile:AccessProfile={preset:d.preset,scope:d.scope,grants:[...d.grants.values()],...(d.custom?{capabilities:[...d.custom]}:{})};
  return {members:{...s.members,[d.account]:presets[d.preset].role},
    collaboration:{...s.collaboration,access:{...(s.collaboration.access??{}),[d.account]:profile}}} as Pick<Workspace,'members'|'collaboration'>;
}
function membersSection(s:Model):Node[] {
  const search=elem('input');search.type='search';search.placeholder='Search existing members';search.value=memberQuery;
  search.setAttribute('aria-label','Search existing members');
  search.oninput=()=>{memberQuery=search.value;paintMembers();};
  const filter=elem('select');filter.setAttribute('aria-label','Filter members');
  filter.append(new Option('All members',''),...Object.entries(presets).map(([key,preset])=>new Option(preset.title+'s',key)),
    new Option('Organization-wide access','scope:workspace'),new Option('Selected Portals only','scope:portals'),new Option('Custom capabilities','custom'));
  filter.value=memberFilter;filter.onchange=()=>{memberFilter=filter.value;paintMembers();};
  const add=button(addingPeople?'Close':'Add people',()=>{addingPeople=!addingPeople;memberSearch=null;render();},addingPeople?'subtle':'primary');
  const list=elem('div',{className:'member-list'});list.setAttribute('role','list');
  const ids=Object.keys(s.members).sort((a,b)=>personName(s,a).localeCompare(personName(s,b)));
  function paintMembers() {
    const query=memberQuery.trim().toLowerCase();
    const rows=ids.filter(id=>{
      const profile=profileOf(s,id);
      if(query&&!personName(s,id).toLowerCase().includes(query))return false;
      if(!memberFilter)return true;
      if(memberFilter==='custom')return Boolean(profile.capabilities);
      if(memberFilter.startsWith('scope:'))return s.members[id]!=='admin'&&(profile.scope??'workspace')===memberFilter.slice(6);
      return presetOf(s,id)===memberFilter;
    });
    list.replaceChildren(...rows.map(id=>{
      const profile=profileOf(s,id);
      const open=button('',()=>{accessDraft=draftFor(s,id);addingPeople=false;render();root.querySelector<HTMLElement>('.member-editor h2')?.focus();},'member-row');
      open.append(person(s,id),elem('span',{className:'member-meta',text:`${presets[presetOf(s,id)].title}${profile.capabilities?' · Custom':''} · ${accessSummary(s,id)}`}));
      open.setAttribute('role','listitem');
      if(accessDraft?.account===id)open.setAttribute('aria-current','true');
      return open;
    }));
    if(!rows.length)list.append(sub('No members match.'));
    count.textContent=`${rows.length} of ${ids.length} ${ids.length===1?'member':'members'}`;
  }
  const count=elem('p',{className:'register-count'});count.setAttribute('role','status');
  paintMembers();
  const left=elem('div',{className:'admin-list'},elem('div',{className:'admin-toolbar'},search,filter,add),count,list);
  const right=addingPeople?addPeoplePanel(s):accessDraft?memberEditor(s,accessDraft):
    elem('div',{className:'record-empty'},icon('person'),elem('p',{text:'Select a member to review or change their access.'}));
  return [settingGroup('Members','People must already have access to this Atlassian site. Decifold does not send invitations or create accounts.',
    elem('div',{className:'admin-split'},left,right))];
}
// Discover existing Jira accounts without granting access until the administrator confirms it.
function addPeoplePanel(s:Model) {
  const panel=elem('section',{className:'member-editor'},elem('h2',{text:'Add people'}),
    sub('Find someone who already has Jira access on this site. You choose their role and Portal access before adding them.'));
  const mode=elem('select');mode.setAttribute('aria-label','Search people by');
  mode.append(new Option('Name','name'),new Option('Email','email'),new Option('Account ID','accountId'));
  mode.value=memberSearch?.mode??'name';
  const input=elem('input');input.required=true;input.maxLength=254;input.value=memberSearch?.query??'';
  input.setAttribute('aria-label','Find a Jira user');
  const help=sub('');help.id='member-lookup-help';input.setAttribute('aria-describedby',help.id);
  const searchButton=elem('button',{className:'subtle',text:'Search'});searchButton.type='submit';
  const search=elem('form',{className:'admin-toolbar'},mode,input,searchButton);
  const clearResults=()=>{memberSearch=null;panel.querySelector('.member-results')?.remove();};
  const setSearchType=()=>{
    input.type=mode.value==='email'?'email':'text';
    input.placeholder=mode.value==='name'?'Display name':mode.value==='email'?'Atlassian sign-in email':'Atlassian account ID';
    help.textContent=mode.value==='accountId'?'Copy the account ID from the end of the person’s Jira profile URL.':
      mode.value==='email'?'If Jira hides the email, search by name or enter the account ID.':'If people share a name, search using the correct account ID.';
  };
  setSearchType();
  input.oninput=clearResults;
  mode.onchange=()=>{clearResults();input.value='';setSearchType();input.focus();};
  search.onsubmit=event=>{
    event.preventDefault();
    void run(async()=>{
      const query=input.value;
      const method=mode.value as MemberLookupMode;
      clearResults();
      input.readOnly=true;mode.disabled=true;
      memberSearch={query,mode:method,rows:await call('userSearch',{query,mode:method})};
    });
  };
  panel.append(search,help);
  if(memberSearch){
    const results=elem('div',{className:'member-results'});results.setAttribute('role','list');
    for(const row of memberSearch.rows){
      const choose=button(row.displayName,()=>{
        addingPeople=false;memberSearch=null;
        accessDraft=draftFor(s,row.accountId,row.displayName);
        if(!row.member)accessDraft.reason='Added to the workspace';
        render();
      },'link');
      const duplicate=memberSearch.mode==='name'&&memberSearch.rows.some(other=>
        other.accountId!==row.accountId&&other.displayName.toLowerCase()===row.displayName.toLowerCase());
      if(duplicate)choose.disabled=true;
      results.append(elem('div',{className:'linked-row'},choose,...(duplicate?[sub('Same display name. Search by account ID.')]:[]),
        ...(row.member?[elem('span',{className:'version-tag',text:'Already a member'})]:[])));
    }
    if(!memberSearch.rows.length)results.append(sub(memberSearch.mode==='email'
      ? 'No exact visible email match. Try searching by name or Atlassian account ID.'
      : 'No matching active Jira users. Check Jira access on this site or search by account ID.'));
    panel.append(results);
  }
  if(!memberSearch)queueMicrotask(()=>input.isConnected&&input.focus());
  return panel;
}
function memberEditor(s:Model,d:AccessDraft) {
  const role=presets[d.preset].role;
  const held=draftCapabilities(d);
  const name=d.name||personName(s,d.account);
  const panel=elem('section',{className:'member-editor'});
  const title=elem('h2',{text:d.adding?`Add ${name}`:name});title.tabIndex=-1;
  panel.append(elem('div',{className:'member-editor-head'},title,
    elem('span',{className:'member-meta',text:d.adding?'Not yet a member':`Currently ${presets[presetOf(s,d.account)].title}${d.account===s.actor?' · You':''}`})));
  // Role preset
  const presetList=elem('div',{className:'preset-list'});presetList.setAttribute('role','radiogroup');presetList.setAttribute('aria-label','Role preset');
  for(const [key,preset] of Object.entries(presets) as [Preset,typeof presets[Preset]][]){
    const option=elem('label',{className:'preset-option'});
    const radio=elem('input');radio.type='radio';radio.name='preset';radio.value=key;radio.checked=d.preset===key;
    radio.onchange=()=>{d.preset=key;d.custom=null;if(preset.role==='viewer')for(const grant of d.grants.values())grant.level='view';render();
      root.querySelector<HTMLInputElement>(`.preset-option input[value="${key}"]`)?.focus();};
    option.append(radio,elem('span',{className:'preset-text'},elem('strong',{text:preset.title}),elem('span',{text:preset.summary})));
    presetList.append(option);
  }
  panel.append(elem('h3',{text:'Role'}),presetList);
  // Capabilities
  const caps=elem('div',{className:'capability-groups'});
  const ceiling=roleCeiling(role);
  const base=new Set<Capability>([...presets[d.preset].capabilities]);
  for(const group of capabilityCatalog){
    const set=elem('fieldset',{className:'capability-group'},elem('legend',{text:group.group}));
    for(const item of group.items){
      const key=item.key as Capability;
      const box=elem('input');box.type='checkbox';box.checked=held.has(key);box.dataset.capability=key;
      const fixed='fixed' in item?item.fixed:'';
      box.disabled=Boolean(fixed)||role==='admin'||!ceiling.has(key);
      box.onchange=()=>{
        const next=new Set(d.custom??[...presets[d.preset].capabilities].filter(cap=>!includedCapabilities.includes(cap)));
        if(box.checked)next.add(key);else next.delete(key);
        const same=[...base].filter(cap=>!includedCapabilities.includes(cap)).length===next.size&&[...next].every(cap=>base.has(cap));
        d.custom=same?null:next;render();root.querySelector<HTMLInputElement>(`[data-capability="${key}"]`)?.focus();
      };
      const note=fixed||(role==='admin'?'':!ceiling.has(key)?(role==='viewer'?'Not available to viewers':'Administrators only'):
        d.custom&&base.has(key)!==held.has(key)?'Changed from preset':'note' in item?item.note:'');
      const line=elem('label',{className:'capability'+(d.custom&&base.has(key)!==held.has(key)?' is-changed':'')},box,
        elem('span',{className:'capability-text'},elem('span',{text:item.title}),...(note?[elem('small',{text:note})]:[])));
      set.append(line);
    }
    caps.append(set);
  }
  const problem=capabilityProblem(held);
  panel.append(elem('div',{className:'section-head'},elem('h3',{text:'Capabilities'}),
    ...(d.custom?[button('Reset to preset',()=>{d.custom=null;render();},'link')]:[])),
    sub(role==='admin'?'Administrators hold every capability.':'The role sets the maximum. Uncheck abilities this person should not have.'),
    caps,...(problem?[callout(problem,'red')]:[]));
  // Portal access
  panel.append(elem('h3',{text:'Portal access'}),
    segmented('Access scope',[['workspace','Entire organization'],['portals','Selected Portals only']],d.scope,value=>{
      d.scope=value as AccessDraft['scope'];render();root.querySelector<HTMLElement>('.member-editor .segmented [aria-pressed="true"]')?.focus();}),
    sub(d.scope==='workspace'?'Opens the organization canvas and every Portal not restricted to other people. Grants below add restricted Portals.':
      'Opens only the Portals granted below. The organization canvas and other Portals stay hidden.'));
  const simulation=simulatedAccess(s,d);
  const nodes=activePortals(s);
  panel.append(portalTree(nodes,(node,toggle)=>{
    const grant=d.grants.get(node.id);
    const result=resolvePortal(simulation,d.account,node.id);
    const check=elem('input');check.type='checkbox';check.checked=Boolean(grant);check.dataset.grant=node.id;
    check.setAttribute('aria-label',`Grant access to ${node.title}`);
    check.onchange=()=>{
      if(check.checked)d.grants.set(node.id,{portal:node.id,nested:true,level:role==='viewer'?'view':'edit'});else d.grants.delete(node.id);
      render();root.querySelector<HTMLInputElement>(`[data-grant="${node.id}"]`)?.focus();
    };
    const row=elem('div',{className:'portal-tree-row'},toggle,elem('label',{className:'portal-tree-label'},check,elem('span',{text:node.title})),
      ...(node.members?[elem('span',{className:'restricted-tag',text:'Restricted'})]:[]));
    if(grant){
      const level=elem('select');level.setAttribute('aria-label',`Access level for ${node.title}`);
      level.append(new Option('Can view','view'),new Option('Can edit','edit'));level.value=grant.level;
      level.options[1].disabled=role==='viewer';
      level.onchange=()=>{grant.level=level.value as Grant['level'];render();};
      const nested=elem('input');nested.type='checkbox';nested.checked=grant.nested;
      nested.onchange=()=>{grant.nested=nested.checked;render();};
      row.append(level,elem('label',{className:'nested-toggle'},nested,' Include nested'));
    }
    row.append(accessChip(result,s));
    return row;
  }));
  // Entry Portal and effective summary
  const readable=Object.values(nodes).filter(node=>resolvePortal(simulation,d.account,node.id).read);
  const writable=readable.filter(node=>resolvePortal(simulation,d.account,node.id).write);
  const entry=elem('select');entry.setAttribute('aria-label','Entry Portal');
  entry.append(new Option('None (organization canvas or first Portal)',''),...readable.map(node=>new Option(node.title,node.id)));
  entry.value=readable.some(node=>node.id===d.entry)?d.entry:'';entry.onchange=()=>{d.entry=entry.value;};
  const root_=role==='admin'||d.scope==='workspace';
  panel.append(elem('h3',{text:'Effective access'}),
    elem('p',{className:'effective-summary',text:`${root_?'Organization canvas and ':''}${readable.length} of ${Object.keys(nodes).length} Portals · can edit in ${writable.length}.`}),
    elem('label',{className:'field'},elem('span',{text:'Entry Portal (where Decifold opens for this person)'}),entry),
    sub('The entry Portal is a starting point only. Access is always checked on the server.'));
  // Save
  const reason=elem('input');reason.value=d.reason;reason.setAttribute('aria-label','Reason for the change');reason.placeholder='Reason for the change';
  reason.oninput=()=>{d.reason=reason.value;};
  const demotingSelf=d.account===s.actor&&s.members[s.actor]==='admin'&&role!=='admin';
  const confirm=elem('input');confirm.type='checkbox';confirm.checked=d.confirmSelf;confirm.onchange=()=>{d.confirmSelf=confirm.checked;};
  const save=button(d.adding?'Add to workspace':'Save access',()=>write('memberAccess',{account:d.account,preset:d.preset,
    capabilities:d.custom?[...d.custom]:null,scope:d.scope,grants:[...d.grants.values()],entry:d.entry||null,reason:d.reason,confirmSelf:d.confirmSelf})
    .then(()=>{if(!isError){accessDraft=null;render();}}),'primary');
  save.disabled=Boolean(problem);
  const actions=elem('div',{className:'member-actions'},save,button('Cancel',()=>{accessDraft=null;render();},'subtle'));
  if(!d.adding){
    if(d.removing)actions.append(button('Confirm removal',()=>write('member',{account:d.account,role:'remove'}).then(()=>{if(!isError){accessDraft=null;render();}}),'danger'),
      button('Keep member',()=>{d.removing=false;render();},'subtle'));
    else actions.append(button('Remove from workspace',()=>{d.removing=true;render();root.querySelector<HTMLElement>('.member-actions .danger')?.focus();},'subtle remove-member'));
  }
  panel.append(elem('label',{className:'field'},elem('span',{text:'Reason (recorded in audit history)'}),reason),
    ...(demotingSelf?[elem('label',{className:'acknowledge'},confirm,' I am removing my own administrator access')]:[]),
    ...(d.removing?[callout('Removal revokes every grant and removes this person from reviews, RACI roles and initiative policies. Their past records and audit history remain.','red')]:[]),
    actions);
  return panel;
}
function accessChip(result:ReturnType<typeof resolvePortal>,s:Model) {
  const title=(id?:string)=>id?portalInfo(s).nodes[id]?.title??'a Portal':'';
  const text=result.via==='admin'?'Administrator':result.via==='grant'?(result.write?'Explicit · Can edit':'Explicit · Can view'):
    result.via==='inherited'?`Inherited from ${title(result.grant)}${result.write?' · Can edit':''}`:
    result.via==='workspace'?(result.write?'Organization-wide · Owner':'Organization-wide'):
    result.blockedBy?`Blocked by restricted ${title(result.blockedBy)}`:'No access';
  const chip=elem('span',{className:'access-chip',text});
  chip.dataset.via=result.via;
  return chip;
}
/** Expandable Portal hierarchy. `row` receives the node and its expand control. */
function portalTree(nodes:Record<string,PortalData['nodes'][string]>,row:(node:PortalData['nodes'][string],toggle:Node)=>HTMLElement) {
  const children=new Map<string,PortalData['nodes'][string][]>();
  for(const node of Object.values(nodes)){
    const parent=node.parent&&Object.hasOwn(nodes,node.parent)?node.parent:'';
    children.set(parent,[...(children.get(parent)??[]),node]);
  }
  const list=(parent:string,depth:number):HTMLElement=>{
    const ul=elem('ul',{className:'portal-tree'});ul.setAttribute('role',depth?'group':'tree');
    for(const node of (children.get(parent)??[]).sort((a,b)=>a.title.localeCompare(b.title))){
      const nested=children.get(node.id)?.length;
      const open=!collapsedPortals.has(node.id);
      const toggle=nested?button('',()=>{if(open)collapsedPortals.add(node.id);else collapsedPortals.delete(node.id);render();
        root.querySelector<HTMLElement>(`[data-toggle="${node.id}"]`)?.focus();},'tree-toggle'):elem('span',{className:'tree-spacer'});
      if(toggle instanceof HTMLButtonElement){toggle.append(icon('chevron'));toggle.setAttribute('aria-expanded',String(open));
        toggle.setAttribute('aria-label',`${open?'Hide':'Show'} nested Portals in ${node.title}`);toggle.dataset.toggle=node.id;}
      const li=elem('li',{},row(node,toggle));li.setAttribute('role','treeitem');
      if(nested)li.setAttribute('aria-expanded',String(open));
      li.style.setProperty('--depth',String(depth));
      if(nested&&open)li.append(list(node.id,depth+1));
      ul.append(li);
    }
    return ul;
  };
  if(!Object.keys(nodes).length)return sub('No Portals yet. Create Portals on the Decision map to organize teams.');
  return list('',0);
}

// Roles and Portal access ─────────────────────────────────────────────────────────────────────────
function rolesSection(s:Model):Node[] {
  const keys=Object.keys(presets) as Preset[];
  const counts=new Map<Preset,number>();for(const id of Object.keys(s.members))counts.set(presetOf(s,id),(counts.get(presetOf(s,id))??0)+1);
  const head=elem('tr',{},elem('th',{text:'Capability'}),...keys.map(key=>elem('th',{text:presets[key].title})));
  head.querySelectorAll('th').forEach(cell=>cell.scope='col');
  const body=elem('tbody');
  for(const group of capabilityCatalog){
    const label=elem('th',{text:group.group});label.colSpan=keys.length+1;label.scope='colgroup';
    body.append(elem('tr',{className:'matrix-group'},label));
    for(const item of group.items){
      const rowHead=elem('th',{text:item.title});rowHead.scope='row';
      body.append(elem('tr',{},rowHead,...keys.map(key=>{
        const fixed='fixed' in item;const has=fixed||(presets[key].capabilities as readonly string[]).includes(item.key);
        const cell=elem('td',{className:has?'has-capability':'no-capability',text:fixed?'Always':has?'✓':'—'});
        if(!fixed)cell.setAttribute('aria-label',has?'Included':'Not included');
        return cell;
      })));
    }
  }
  body.append(elem('tr',{className:'matrix-count'},elem('th',{text:'Members using this preset'}),...keys.map(key=>elem('td',{text:String(counts.get(key)??0)}))));
  const table=elem('div',{className:'table-scroll'},elem('table',{className:'capability-matrix'},elem('thead',{},head),body));
  table.tabIndex=0;table.setAttribute('aria-label','Role presets and capabilities');
  return [settingGroup('Roles and permissions','Presets are starting points. Administrators can uncheck individual capabilities for a member; they cannot exceed the preset’s role.',table),
    settingGroup('How access is resolved','',elem('ol',{className:'resolution-rules'},
      ...['Only workspace members have access. Administrators can open and change everything.',
        'A member’s role is the ceiling. Custom capabilities can only remove abilities from it.',
        'An administrator grant on a Portal opens it even if its parent is hidden. “Include nested” extends the grant downward, but restricted Portals inside still need their own grant or membership.',
        'Without a covering grant, organization-wide members open every Portal on the path that is not restricted to other people. Members limited to selected Portals see nothing else, including the organization canvas.',
        'Editing in a Portal needs a “Can edit” grant or ownership of every Portal on the path. Viewers never edit.',
        'Everything is checked on the server for every request, search, export, notification and impact report. Hidden records are never counted or named.',
      ].map(text=>elem('li',{text}))))];
}
function portalAccessSection(s:Model):Node[] {
  const nodes=activePortals(s);
  const focus=Object.hasOwn(nodes,portalFocus)?portalFocus:'';
  const tree=portalTree(nodes,(node,toggle)=>{
    const open=button(node.title,()=>{portalFocus=node.id;render();root.querySelector<HTMLElement>('.portal-detail h2')?.focus();},'link portal-tree-name');
    if(node.id===focus)open.setAttribute('aria-current','true');
    const explicit=Object.keys(s.members).filter(id=>profileOf(s,id).grants?.some(grant=>grant.portal===node.id)).length;
    return elem('div',{className:'portal-tree-row'},toggle,open,
      ...(node.members?[elem('span',{className:'restricted-tag',text:'Restricted'})]:[]),
      ...(explicit?[elem('span',{className:'member-meta',text:`${explicit} ${explicit===1?'grant':'grants'}`})]:[]));
  });
  const detail=focus?portalAccessDetail(s,focus):elem('div',{className:'record-empty'},icon('portal'),elem('p',{text:'Select a Portal to see who can open and edit it.'}));
  return [settingGroup('Portal access','Each Portal’s effective access, including inherited and explicit grants. Change a person’s grants from Members.',
    elem('div',{className:'admin-split'},elem('div',{className:'admin-list'},tree),detail))];
}
function portalAccessDetail(s:Model,id:string) {
  const node=portalInfo(s).nodes[id];
  const path=portalPaths(activePortals(s)).find(item=>item.id===id)?.path??node.title;
  const title=elem('h2',{text:node.title});title.tabIndex=-1;
  const rows=Object.keys(s.members).map(member=>({member,result:resolvePortal(s,member,id)}))
    .sort((a,b)=>Number(b.result.read)-Number(a.result.read)||personName(s,a.member).localeCompare(personName(s,b.member)));
  const table=elem('table',{},elem('thead',{},elem('tr',{},...['Person','Access','Why'].map(text=>{const cell=elem('th',{text});cell.scope='col';return cell;}))),
    elem('tbody',{},...rows.map(({member,result})=>elem('tr',{},elem('td',{},person(s,member)),
      elem('td',{text:result.write?'Can edit':result.read?'Can view':'No access'}),elem('td',{},accessChip(result,s))))));
  const scroll=elem('div',{className:'table-scroll'},table);scroll.tabIndex=0;scroll.setAttribute('aria-label',`Access to ${node.title}`);
  return elem('section',{className:'member-editor portal-detail'},title,sub(path),
    elem('dl',{className:'inspector-properties'},elem('dt',{text:'Owner'}),elem('dd',{},person(s,node.owner)),
      elem('dt',{text:'Membership'}),elem('dd',{text:node.members?`Restricted to ${node.members.length} ${node.members.length===1?'member':'members'} plus the owner`:'Open to organization-wide members'})),
    elem('div',{className:'member-actions'},composer(portalManageForm(s,id)),button('Open on map',()=>{change('Graph');enterPortal(id);},'subtle')),
    scroll);
}

// Governance, records, privacy ────────────────────────────────────────────────────────────────────
function governanceSection(s:Model):Node[] {
  const admin=s.members[s.actor]==='admin';
  const content:Node[]=[];
  if(admin)content.push(settingGroup('Review policy','Minimum independent reviewers for every proposal. Changing it resets proposals in review.',
    form('Review policy',[field('minimum','Minimum independent reviewers',{type:'number',value:s.collaboration.policy.minimum}),field('reason','Reason')],
      data=>write('reviewPolicy',data),'Save policy')));
  const checks=structuredChecks(s);checks[0]?.querySelector?.('h2')?.remove();
  content.push(settingGroup('Decision Checks','Rules evaluated in every impact report.',...checks));
  if(admin){
    const current=s.constraints[selected];
    content.push(settingGroup('Date rules','Ordering rules between decision dates.',
      ...Object.values(s.constraints).map(x=>row(button(`${name(x.left)} ${x.operator} ${name(x.right)}`,()=>openDetails(x.id),'link'),pill(x.enabled?x.severity:'Disabled'))),
      form(current?'Edit date rule':'New date rule',[
        optionField('left','Earlier decision',options(s.decisions,true),{value:current?.left}),
        optionField('right','Later decision',options(s.decisions,true),{value:current?.right}),
        optionField('operator','Operator',choices(['<=','<']),{value:current?.operator}),
        optionField('severity','Severity',choices(['ADVISORY','BLOCKING']),{value:current?.severity}),
        field('enabled','Enabled',{type:'checkbox',optional:true,value:current?.enabled??true}),field('reason','Reason')],
        data=>write('constraint',{...data,id:current?.id}))));
    const approved=options(Object.fromEntries(Object.entries(s.decisions).filter(([,d])=>d.head&&!d.supersededBy)),true);
    if(approved.length>1)content.push(settingGroup('Supersede a decision','Replace a published decision with another one.',
      form('Supersede a decision',[optionField('id','Decision',approved),optionField('replacement','Replacement',approved),field('reason','Reason')],
        data=>write('supersede',data))));
  }
  return content;
}
function recordsSection(s:Model):Node[] {
  const content:Node[]=[...(s.collaboration.sample?[sampleBanner(s)]:[]),settingGroup('Archive records','Archived records leave the map and registers; their history is kept.',
    form('Archive record',[optionField('id','Record',options({...s.actions,...s.decisions,...s.meetings,...s.milestones,...s.collaboration.documents},true)),
      field('reason','Reason')],data=>write('archive',data)))];
  const archived=Object.values(portalInfo(s).nodes).filter(portal=>portal.archived&&portalAccess(s,s.actor,portal.id,true));
  content.push(settingGroup('Archived Portals','',...(archived.length?archived.map(portal=>elem('div',{className:'linked-row'},
    label(portal.title),button('Restore',()=>write('portalUpdate',{record:portal.id,archived:false}),'subtle'))):[sub('No archived Portals.')])));
  if(s.title==='CommitFlow P0 Live Verification'&&!s.collaboration.retiredRecords?.length)
    content.push(settingGroup('Workspace maintenance','',button('Archive obsolete samples',()=>write('retireVerificationRecords',{}))));
  const legacy=Object.values(s.collaboration.departments??{});
  if(legacy.length)content.push(settingGroup('Retired departments','Departments were labels only and never controlled access. They are kept for history; use Portals to organize teams.',
    ...legacy.map(team=>elem('div',{className:'linked-row'},label(team.title),elem('span',{className:'member-meta',text:`${team.members.length} ${team.members.length===1?'member':'members'}`})))));
  return content;
}
function privacySection(s:Model) {
  const review=privacyReview?.workspace===s.id&&privacyReview.actor===s.actor?privacyReview:null;
  const feedback=elem('div',{},...(review?[
    sub(!review.enabled?'Privacy reporting requires operator approval and installation upgrade':review.reportedAt?'Last report '+stamp(review.reportedAt):'Reporting is pending'),
    ...(review.attention??[]).map(item=>sub(personName(s,item.accountId)+' · '+item.status+' · Review stored content and erasure obligations')),
  ]:[]));
  return settingGroup('Privacy and data','Reporting, export and permanent erasure for this workspace.',
    settingRow('Privacy reporting','Checks stored people against Atlassian account status.',
      button('Check privacy reporting',()=>run(async()=>{
        const result=await call<{enabled:boolean;reportedAt?:string;attention?:{accountId:string;status:string}[]}>('privacyReport',{workspace:s.id});
        privacyReview={workspace:s.id,actor:s.actor,...result};
      }),'subtle')),
    feedback,
    settingRow('Export workspace data','Downloads every section as JSON, including history.',
      button('Export workspace data',()=>run(()=>exportWorkspaceData(s),'Workspace export downloaded'),'subtle')),
    settingRow('Erase workspace data','Permanently removes this workspace, including versions and history. Export required records first. Jira issues and Confluence pages need separate retention review.',
      composer(form('Erase workspace data',[field('confirmation',`Type ERASE ${s.title}`)],data=>run(async()=>{
        await call('privacyErase',{workspace:s.id,confirmation:data.confirmation,revision:s.revision});
        project='';model=null;clearSource();clearProfiles();clearJiraStatuses();
        await loadWorkspaces();
      },'Workspace erasure queued. The scheduled worker will remove its stored data.'),'Permanently erase workspace'),'Erase workspace data')));
}
function commandSearch(s:Model) {
  const dialog=elem('dialog',{className:'command-dialog'});
  dialog.setAttribute('aria-label','Search workspace');
  const input=elem('input');input.type='search';input.placeholder='Search records or jump to a section';
  input.setAttribute('aria-label','Search records or commands');
  const results=elem('div',{className:'command-results'});
  const feedback=elem('div',{className:'command-feedback'});feedback.setAttribute('role','status');
  const close=button('Esc',()=>dialog.close());close.setAttribute('aria-label','Close search');
  dialog.append(elem('div',{className:'command-input'},input,close),results,feedback);
  let records:GraphRecord[]=[];
  let index=0;let entries:HTMLButtonElement[]=[];
  function select(next:number){
    if(!entries.length)return;
    index=(next+entries.length)%entries.length;
    entries.forEach((entry,position)=>entry.dataset.highlight=String(index===position));
    entries[index].scrollIntoView({block:'nearest'});
    feedback.textContent=entries[index].textContent??'';
  }
  function update(){
    const query=input.value.trim().toLowerCase();
    const commands=['Graph','Inbox','Decisions','Proposals','Actions','Settings',...(adminSections(s).length?['Administration']:[]),...(Object.keys(s.meetings).length?['Evidence']:[])];
    const rationale=(id:string)=>{const d=s.decisions[id];return d?.head?s.versions[d.head]?.content.rationale??'':'';};
    const hits:GraphRecord[]=[];
    for(const record of records){
      if(!query||(record.title+' '+record.kind+' '+rationale(record.id)).toLowerCase().includes(query))hits.push(record);
      if(hits.length===12)break;
    }
    entries=[];
    function entry(name:string,kind:string,action:()=>void){
      const result=button('',()=>{dialog.close();action();},'command-option');
      result.append(label(name),elem('small',{text:kind}));
      entries.push(result);return result;
    }
    const sections=commands.filter(section=>(section==='Graph'?'Decision map graph':section).toLowerCase().includes(query));
    results.replaceChildren(
      ...(hits.length?[elem('h3',{text:'Records'}),...hits.map(record=>
        entry(record.title,record.kind,()=>{
          linkSource='';linkTarget='';editingLink='';
          jumpToRecord(record.id);
        }))]:[]),
      ...(sections.length?[elem('h3',{text:'Go to'}),...sections.map(section=>
        entry(section==='Graph'?'Decision map':section,'Section',()=>change(section)))]:[]));
    if(!entries.length){results.append(sub('No matching records or sections.'));feedback.textContent='No results';}
    else select(0);
  }
  input.oninput=update;
  input.onkeydown=e=>{
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();select(index+(e.key==='ArrowDown'?1:-1));}
    if(e.key==='Enter'&&entries[index]){e.preventDefault();entries[index].click();}
  };
  const trigger=iconButton('Search','search',()=>{records=graphRecords(s);input.value='';dialog.showModal();input.focus();update();},'workspace-search');
  trigger.setAttribute('aria-label','Search workspace');
  trigger.setAttribute('aria-keyshortcuts','Meta+K Control+K');
  trigger.append(elem('kbd',{text:/Mac/.test(navigator.platform)?'⌘ K':'Ctrl K'}));
  dialog.onclose=()=>{records=[];trigger.focus();};
  return {trigger,dialog};
}
function render() {
  if(tab!=='Administration'||adminSection!=='records')sampleDeleteArmed=false;
  const mark=elem('img',{className:'mark'});
  mark.src='./brand/decifold-symbol.svg';mark.alt='';
  mark.setAttribute('aria-hidden','true');
  const brand=elem('div',{className:'brand'},mark,'decifold');
  const bar=elem('header',{},brand);
  const command=model?commandSearch(model):null;
  const switcher=project?iconButton('Switch workspace','swap',()=>run(async()=>{
    project='';model=null;clearSource();clearJiraStatuses();clearProfiles();await loadWorkspaces();
  }),'switch-workspace',false):null;
  const shell=elem('main',{className:!model?'shell workspace-chooser':tab==='Graph'?'shell graph-shell':'shell'});
  const frame=elem('div',{className:model?'frame has-workspace':'frame'});
  if(model) {
    const mainTabs=['Graph','Inbox','Decisions','Proposals','Actions',...(Object.keys(model.meetings).length?['Evidence']:[])];
    const secondaryTabs=['Settings',...(adminSections(model).length?['Administration']:[])];
    if(tab==='Administration'&&!secondaryTabs.includes(tab))tab='Settings';
    const nav=elem('nav',{className:'workspace-nav'},
      elem('div',{className:'nav-main'},...mainTabs.map(navItem)),
      elem('div',{className:'nav-secondary'},...secondaryTabs.map(navItem)));
    nav.setAttribute('aria-label','Workspace navigation');
    const mobileNav=elem('select',{className:'nav-mobile'});
    mobileNav.setAttribute('aria-label','Workspace section');
    const waiting=attentionCount(model);
    mobileNav.append(...[...mainTabs,...secondaryTabs].map(t=>new Option(t==='Graph'?'Decision map':t==='Inbox'&&waiting?`Inbox (${waiting})`:t,t)));
    mobileNav.value=tab;
    mobileNav.onchange=()=>change(mobileNav.value);
    const identity=elem('div',{className:'workspace-identity'},
      elem('div',{className:'workspace-identity-text'},brand,elem('span',{className:'workspace-name',text:model.title})),
      ...(switcher?[switcher]:[]));
    frame.append(elem('aside',{className:'workspace-sidebar'},identity,command!.trigger,nav,mobileNav));
  }
  frame.append(shell);
  if(status){const message=elem('div',{className:'status'+(isError?' error':''),text:status});message.setAttribute('role',isError?'alert':'status');shell.append(message);}
  if(!model) shell.append(elem('h1',{text:'Workspaces'}),...workspacePage().map(panel=>panel instanceof HTMLFormElement?composer(panel):panel));
  else {
    const s=model;const editor=s.members[s.actor]!=='viewer';
    const scope=elem('select');scope.setAttribute('aria-label','Filter by initiative');scope.append(new Option('All initiatives',''),
      ...options(s.initiatives).map(([id,title])=>new Option(title,id)));scope.value=initiative;
    scope.onchange=()=>{clearSource();graphView.camera=undefined;selectedGraphEdge=undefined;linkSource='';linkTarget='';editingLink='';focused=false;highlightedPath=[];highlightedRelations=[];initiative=scope.value;graphLimit=75;plan=null;selected='';report=null;render();};
    const settingsView=tab==='Settings'?settingsPage(s):tab==='Administration'?administrationPage(s):null;
    const mast=elem('div',{className:'mast'},elem('h1',{text:tab==='Graph'?'Decision map':tab}),...(settingsView?[]:[scope]));
    shell.append(mast);
    let registerTools:HTMLElement|null=null;
    if(['Decisions','Proposals','Evidence','Actions'].includes(tab)){
      const search=elem('input');search.type='search';search.value=query;search.placeholder='Search '+tab.toLowerCase();
      search.setAttribute('aria-label',search.placeholder);search.oninput=()=>{
        const caret=search.selectionStart;query=search.value;render();
        const replacement=root.querySelector<HTMLInputElement>('.register-tools input[type="search"]');
        replacement?.focus({preventScroll:true});if(replacement&&caret!==null)replacement.setSelectionRange(caret,caret);
      };
      registerTools=elem('div',{className:'register-tools'},search,button('Refresh',()=>run(async()=>{clearJiraStatuses();report=null;await refresh();if(tab==='Proposals'&&model?.proposals[selected]&&!['APPLIED','WITHDRAWN','REJECTED'].includes(model.proposals[selected].state))await inspectReport();}),'subtle'));
    }
    const map=tab==='Graph'?network(s,editor):null;
    if(!map)activeGraph=null;
    if(map){
      mast.insertBefore(map.controls,scope);
      shell.append(portalLocation(s,editor));
    }
    const panels=tab==='Decisions'?decisions(s,editor):tab==='Proposals'?proposals(s,editor):tab==='Evidence'?initiativesAndMeetings(s,editor):
      tab==='Actions'?actions(s,editor):tab==='Inbox'?inboxPage(s):map?map.panels:[];
    const reading:Node[]=[];
    const primary=elem('div',{className:'screen-actions'});
    const tools=elem('div',{className:'record-tools'});
    for(const panel of panels) {
      if(!(panel instanceof HTMLFormElement)){reading.push(panel);continue;}
      const title=panel.querySelector('h2')?.textContent??'Edit';
      if(['New decision','New action','Record a meeting','New initiative'].includes(title))
        primary.append(composer(panel,title,title!=='New initiative'));
      else tools.append(composer(panel,title));
    }
    if(tab==='Graph'&&editor) {
      if(permits('content.portals')&&(currentPortal||s.rootAccess!==false))primary.append(composer(form('New portal',[field('title','Portal name'),
        optionField('members','Restrict to workspace members (leave empty for workspace access)',members(s),
          {type:'multiple',optional:true})],data=>run(async()=>{
            const id=await call<string>('portal',{title:data.title,portal:currentPortal||undefined,
              ...(Array.isArray(data.members)&&data.members.length?{members:data.members}:{})});
            await refresh();enterPortal(id);
          },'Portal created'))));
      if(permits('canvas.place'))primary.append(composer(form('Reference existing record',[
        optionField('record','Authorized record',graphRecords(s).filter(record=>record.kind!=='Portal'&&
          sourcePortal(s,record.id)!==currentPortal).map(record=>[record.id,record.title])),
      ],data=>write('portalReference',{...data,portal:currentPortal||undefined}))));
      if(permits('content.decisions')){
        if(Object.keys(s.initiatives).length)primary.append(composer(newDecisionForm(s,true),'New decision',true));
        else primary.append(composer(form('New initiative',[field('title','Name')],data=>write('initiative',data,true),'Add initiative'),'Add initiative',true));
      }
      const more=elem('details',{className:'map-tools'},elem('summary',{text:'Add to map'}),elem('div',{className:'map-add-menu'},
        ...(permits('content.actions')?[composer(actionForm(s),'New action')]:[]),
        ...(permits('content.decisions')?[composer(documentForm(s),'Add document')]:[]),
        ...(permits('content.actions')?[composer(form('New milestone',[optionField('initiative','Initiative',options(s.initiatives),{value:initiative}),field('title','Name')],
          data=>write('milestone',data,true),'Save milestone'),'Add milestone')]:[])));
      more.querySelector('.map-add-menu')!.prepend(...Array.from(primary.children).filter(
        element=>['New portal','Reference existing record'].includes(element.querySelector('button')?.textContent??'')));
      if(more.querySelector('.map-add-menu')!.childElementCount)primary.append(more);
    }
    if(tab==='Graph'||tab==='Actions')primary.append(planningDetails(s));
    if(primary.childElementCount)mast.append(primary);
    if(settingsView)shell.append(settingsView);
    else if(tab==='Graph'){
      const layout=elem('div',{className:'map-layout graph-workspace'+(reading.length>1?' has-inspector':'')},...reading);
      if(reading.length>1){
        const grip=elem('div',{className:'inspector-resize'});
        grip.tabIndex=0;grip.setAttribute('role','separator');grip.setAttribute('aria-orientation','vertical');
        grip.setAttribute('aria-label','Resize record inspector');
        layout.append(grip);
        resizeInspector(layout,grip,inspectorWidth,width=>{inspectorWidth=width;});
      }
      shell.append(layout);
    }
    else {
      const [first,...rest]=reading;
      const recordTab=['Decisions','Evidence','Actions','Proposals'].includes(tab);
      const chosen=rest.some(panel=>panel instanceof HTMLElement&&panel.classList.contains('record-view'))||(tab==='Evidence'&&Boolean(s.meetings[selected]));
      if(recordTab&&!chosen)rest.unshift(elem('div',{className:'record-empty'},
        icon(navIcons[tab]),elem('p',{text:`Select ${tab==='Proposals'?'a proposal':tab==='Actions'?'an action':tab==='Evidence'?'a meeting':'a decision'} to see its details.`})));
      else if(rest.length===0&&tools.childElementCount===0&&recordTab)
        rest.push(box('Record details',sub('Choose a record from the list.')));
      if(rest.length||tools.childElementCount) {
        const detail=elem('div',{className:'record-detail'},...rest);
        if(tools.childElementCount)detail.append(tools);
        const register=elem('div',{className:'record-register'},...(registerTools?[registerTools]:[]),first);
        const inner=elem('div',{className:'layout'+(recordTab?' record-layout':'')},register,detail);
        shell.append(inner);
      } else if(first) shell.append(first);
    }
  }
  root.replaceChildren(...(model?[]:[bar]),frame,...(command?[command.dialog]:[]));
  // One automatic caller-scoped refresh per workspace tab visit when linked statuses are missing or stale.
  if(model&&!document.hidden&&['Actions','Decisions'].includes(tab)&&!busy){
    const key=`${project}:${tab}`;
    const stale=linkedJiraActions(Object.values(model.actions)).filter(id=>{const row=jiraResults.get(id);
      return !row?.checkedAt||Date.now()-Date.parse(row.checkedAt)>=15*60_000;});
    if(stale.length&&jiraAutoKey!==key){jiraAutoKey=key;queueMicrotask(()=>{if(!document.hidden&&jiraAutoKey===key)void run(()=>refreshJiraStatuses(stale));});}
  }
  if(!['Actions','Decisions'].includes(tab))jiraAutoKey='';
  if(model)populatePeople();
}
document.addEventListener('keydown',event=>{
  if(busy||event.defaultPrevented||event.altKey||event.shiftKey||!(event.metaKey||event.ctrlKey)||event.key.toLowerCase()!=='k'||
    document.querySelector('dialog[open]'))return;
  const trigger=root.querySelector<HTMLButtonElement>('.workspace-search');
  if(trigger){event.preventDefault();trigger.click();}
});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){
    const sensitive=Boolean(sourceDraft||jiraResults.size);
    clearSource();clearJiraStatuses();
    if(sensitive)render();
  }else if(model&&['Actions','Decisions'].includes(tab)&&linkedJiraActions(Object.values(model.actions)).length)render();
});
// Deep links from the Jira issue panel: /record/<workspace>/<record>. Access is checked by the normal overview.
async function linkedRecord():Promise<{workspace:string;record:string}|null> {
  try {
    const history=await view.createHistory();
    const match=/^\/record\/([a-f0-9-]{36})\/([a-f0-9-]{36})\/?$/.exec(history.location.pathname);
    if(match)history.replace('/');
    return match?{workspace:match[1],record:match[2]}:null;
  } catch { return null; }
}
void rovo.isEnabled().then(enabled=>{if(enabled){rovoEnabled=true;render();}}).catch(()=>undefined);
void run(async()=>{
  await loadPreferences();await loadWorkspaces();
  const link=await linkedRecord();
  if(link) {
    await go(link.workspace);
    if(model&&(model.decisions[link.record]||model.actions[link.record]||model.proposals[link.record]))openTarget(model,link.record);
    else if(model)throw new Error('That record is not available to you.');
    return;
  }
  // Workspace entry is always an explicit choice unless a record deep link was supplied.
});
