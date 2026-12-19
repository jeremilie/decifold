import {importTutorial} from './workspace-import';
import {privacyStatus,reportWorkspacePrivacy} from './privacy';
import {cleanPresentation,retireVerificationRecords} from './setup';
import {portalDependencyEdges,portalCommand,portalData,portalAccess,portalProjection,assertPortalRequest,assertImpactAccess,canReviewPortalProposal,recordAccess,recordHome,applyViewingCapabilities} from './portals';
import { canEditInitiative } from './governance';
import { capabilityTitle, memberCapabilities, requiredCapabilityMissing, rootAccess, can } from './access';
import { updateMemberAccess } from './member-access';
import { normalizePreferences, preferenceProblem } from './preferences';
import { compareScenario, criticalPath, weightedProgress, type Scenario } from './analysis';
import { draftMeetingNotes } from './intake';
import { readConfluencePage } from './confluence';
import { collaborationCommand, publicCollaboration, updateStructuredRule } from './collaboration';
import Resolver from '@forge/resolver';
import { randomUUID } from 'node:crypto';
import { account, assertProposalIntent, authorize, authorizeInitiative, createWorkspace, DomainError, entry, graph, mutate, preview, record, string, visibleObligations,
  type Action, type Context, type Workspace } from './domain';
import * as store from './store';
import * as jira from './jira';
import { issueSummary } from './assistant';
import { isSamplePerson } from './sample';
const personalSample='Sample workspaces are personal sandboxes with fictional people. Create a workspace to invite colleagues.';

const resolver=new Resolver();
type Envelope={ok:true;value:unknown}|{ok:false;message:string};
const requestHandler:Parameters<Resolver['define']>[1]=async ({payload,context}):Promise<Envelope>=>{
  try {
    const actor=account(context.accountId);
    const input=record(payload);
    const op=string(input.op,'operation');
    const c={actor,id:randomUUID(),now:new Date().toISOString()};
    const result=await run(op,input,c);
    return {ok:true,value:result};
  } catch (error) {
    if(jira.needsConsent(error))throw error;
    return {ok:false,message:error instanceof DomainError?error.message:'The request could not be completed. Refresh before retrying.'};
  }
};
resolver.define('decifold',requestHandler);
// Jira issue context panel: the issue comes from the Forge extension context, never from the payload.
resolver.define('issueContext',async ({context}):Promise<Envelope>=>{
  try {
    const extension=(context as {extension?:{type?:string;issue?:{id?:unknown}}}).extension;
    if(extension?.type!=='jira:issueContext'||typeof extension.issue?.id!=='string')throw new DomainError('Open this panel from a Jira issue.');
    return {ok:true,value:await issueSummary(account(context.accountId),extension.issue.id)};
  } catch(error) {
    if(jira.needsConsent(error))throw error;
    return {ok:false,message:error instanceof DomainError?error.message:'Decision context is unavailable. Refresh the issue to retry.'};
  }
});
// Cached frontends from before the rename use the same authorization boundary.
resolver.define('commitflow',requestHandler);
function log(s:Workspace,c:Context,action:string,target:string) {
  s.audit.push({id:randomUUID(),actor:c.actor,action,target,at:new Date().toISOString()});
}
function assertAction(s:Workspace,id:unknown) {
  const a=entry(s.actions,id,'Action');
  if(a.archived)throw new DomainError('Action is archived.');
  return a;
}
function safeStatus(a:Action) {
  const {operation,jira:link,...action}=a;
  return {...action,...(link?{jira:{linked:true},state:'UNKNOWN'}:{}),
    ...(operation?{operation:{state:operation.state,at:operation.at}}:{})};
}
function jiraPage(value:unknown) {
  const page=Number(value??0);
  if(!Number.isSafeInteger(page)||page<0||page>5000)throw new DomainError('Invalid page.');
  return page;
}
function auditCursor(value:unknown) {
  if(value===undefined||value===null)return undefined;
  if(typeof value!=='string'||!/^[a-f0-9-]{36}$/.test(value))
    throw new DomainError('Invalid audit history position.');
  return value;
}
async function run(op:string,input:Record<string,unknown>,c:Context):Promise<unknown> {
  if(op==='list') return store.list(c.actor,input.cursor);
  if(op==='canCreateWorkspace') return jira.canCreateWorkspace();
  if(op==='createWorkspace') {
    if(!await jira.canCreateWorkspace()) throw new DomainError('Jira administration permission is required to create a workspace.');
    if(input.demo!==undefined)throw new DomainError('Demo workspace creation is no longer available.');
    const s=createWorkspace(input.title,c);
    await store.create(s);
    return s.id;
  }
  if(op==='importWorkspace') {
    const workspace=importTutorial(input.json,c.actor,c.now);
    return store.createSample(c.actor,()=>workspace);
  }
  // Retired onboarding operation. Existing personal workspaces remain available through normal membership.
  if(op==='createSampleWorkspace')throw new DomainError('New sample workspaces are no longer available. Ask a Jira administrator to create a workspace.');
  // Personal preferences belong to the caller only; reading needs no workspace.
  if(op==='preferences')return normalizePreferences(await store.loadPreferences(c.actor));
  if(op==='resetPreferences') {
    await store.clearPreferences(c.actor);
    return normalizePreferences(undefined);
  }
  const id=store.workspaceId(input.workspace);


  if(op==='privacyErasureStatus')return store.workspaceErasureStatus(id,c.actor);
  if(op==='privacyResumeErasure') {
    await store.resumeWorkspaceErasure(id,c.actor);
    return store.workspaceErasureStatus(id,c.actor);
  }
  const {s,revision}=await store.load(id,c.actor);
  if(op==='privacyStatus')return privacyStatus(id,c.actor);
  if(op==='privacyReport') {
    authorize(s,c.actor,'admin');
    await reportWorkspacePrivacy(id);
    return privacyStatus(id,c.actor);
  }
  if(op==='privacyExport') {
    authorize(s,c.actor,'admin');
    return store.exportWorkspacePage(id,c.actor,string(input.section,'export section'),
      Number(input.offset??0),input.revision===undefined?undefined:Number(input.revision));
  }
  if(op==='privacyErase') {
    authorize(s,c.actor,'admin');
    return store.beginWorkspaceErasure(id,c.actor,input.confirmation,input.revision);
  }

  if(['meeting','updateMeeting','meetingFollowUp','draftMeeting'].includes(op))
    throw new DomainError('Meeting workflows have been retired. Use decisions, actions and supporting documents.');

  const reading=new Set(['overview','preview','compareAlternatives','initiativeAnalysis','draftMeeting','previewConfluence','readSource','jiraStatus','jiraStatuses','userSearch','memberProfiles','publicationEvidence','auditPage']);
  assertPortalRequest(s,c.actor,input,op!=='review'&&!reading.has(op)&&op!=='savePreferences');
  // Capability gate (ADR-0005). Role, Portal and record checks below still apply.
  const missing=requiredCapabilityMissing(s,c.actor,op,input);
  if(missing)throw new DomainError(`Your access does not include “${capabilityTitle(missing)}”.`);
  if(op==='savePreferences') {
    // Saving needs current workspace membership (checked by load); only the caller's record changes.
    const problem=preferenceProblem(input.preferences);
    if(problem)throw new DomainError(problem);
    const stored=normalizePreferences(await store.loadPreferences(c.actor));
    const next=normalizePreferences(input.preferences);
    next.entry={...stored.entry};
    if(input.entry!==undefined) {
      if(input.entry===null||input.entry==='')delete next.entry[id];
      else {
        const portal=string(input.entry,'Portal');
        if(!Object.hasOwn(portalData(s).nodes,portal)||portalData(s).nodes[portal].archived||!portalAccess(s,c.actor,portal))
          throw new DomainError('Choose a Portal you can open.');
        next.entry[id]=portal;
      }
    }
    if(Object.keys(next.entry).length>50)throw new DomainError('Too many saved entry Portals. Clear one first.');
    await store.savePreferences(c.actor,next);
    return next;
  }
  if(op==='memberAccess') {
    const target=account(input.account);
    if(s.collaboration.sample&&!Object.hasOwn(s.members,target))throw new DomainError(personalSample);
    if(!Object.hasOwn(s.members,target))await jira.verifyMember(target);
    const before=structuredClone(s);
    const result=updateMemberAccess(s,input,c);
    await store.save(id,revision,before,s);
    return result;
  }
  if(op==='retireVerificationRecords'){
    const before=structuredClone(s);const result=retireVerificationRecords(s,c);
    await store.save(id,revision,before,s);return result;
  }
  if(op==='auditPage'){
    const partial=!rootAccess(s,c.actor)||Object.values(portalData(s).nodes).some(node=>!portalAccess(s,c.actor,node.id));
    const hidden=new Set(s.collaboration.retiredRecords??[]);
    const view=portalProjection(s,c.actor);
    const targets=new Set([s.id,...Object.keys(view.decisions),...Object.keys(view.actions),...Object.keys(view.proposals),
      ...Object.keys(view.versions),...Object.keys(view.meetings),...Object.keys(view.initiatives),
      ...Object.keys(view.milestones),...Object.keys(view.collaboration.documents??{}),
      ...Object.keys(view.collaboration.portals?.nodes??{})]);
    if(partial)for(const target of targets) {
      const home=recordHome(s,target);
      if(home&&!portalAccess(s,c.actor,home))targets.delete(target);
    }
    const page=await store.auditPage(id,c.actor,auditCursor(input.before),partial?targets:undefined);
    if((await store.load(id,c.actor)).revision!==revision)
      throw new DomainError('Workspace changed. Refresh before reading history.');
    return {...page,partial,rows:page.rows.filter(item=>!hidden.has(item.target)&&(!partial||targets.has(item.target)))
      .map(item=>partial?{id:item.id,actor:item.actor,at:item.at,action:item.action,target:item.target}:item)};
  }
  if(op==='publicationEvidence'){
    if(!can(s,c.actor,'view.dependencies'))throw new DomainError('Dependency visibility is required to read publication evidence.');
    const version=entry(s.versions,input.version,'Version');
    assertPortalRequest(s,c.actor,{record:version.decision},false);
    const evidence=await store.publicationEvidence(id,c.actor,input.version);
    if((await store.load(id,c.actor)).revision!==revision)
      throw new DomainError('Workspace changed. Refresh before reading publication evidence.');
    if(evidence)assertPortalRequest(s,c.actor,{evidence},false);
    return evidence;
  }
  if(op==='overview') {
    const view=applyViewingCapabilities(cleanPresentation(portalProjection(s,c.actor)),s,c.actor);
    const {edges:_edges,reassessmentWork:_jobs,...records}=view;
    const dependencies=can(s,c.actor,'view.dependencies')?portalDependencyEdges(cleanPresentation(structuredClone(s)),c.actor):[];
    return {...records,revision,actor:c.actor,capabilities:[...memberCapabilities(s,c.actor)],rootAccess:rootAccess(s,c.actor),
      portalDependencies:dependencies,graph:graph(view),obligations:visibleObligations(view),
      audit:[],collaboration:publicCollaboration(view,c.actor),
      actions:Object.fromEntries(Object.values(view.actions).map(a=>[a.id,safeStatus(a)]))};
  }
  if(op==='memberProfiles') {
    if(!Array.isArray(input.accounts)||input.accounts.length>12)throw new DomainError('Request up to 12 workspace members.');
    const accounts=[...new Set(input.accounts.map(account))];
    const fictional=s.collaboration.sample?.people??{};
    return Object.fromEntries(await Promise.all(accounts.filter(id=>Object.hasOwn(s.members,id))
      .map(async id=>[id,Object.hasOwn(fictional,id)?fictional[id]:await jira.memberDisplayName(id)] as const)));
  }
  const assertProposalHistory=(proposal:unknown)=>{
    const p=entry(s.proposals,proposal,'Proposal');
    if(!['DRAFT','IN_REVIEW','APPROVED','CHANGES_REQUESTED'].includes(p.state)&&!can(s,c.actor,'view.history'))
      throw new DomainError('History visibility is required to read closed proposals.');
  };
  if(op==='reassess') {
    const obligation=entry(visibleObligations(s),input.id,'Reassessment');
    assertPortalRequest(s,c.actor,{record:obligation.action},true);
  }
  if(op==='preview') {assertProposalHistory(input.proposal);const report=preview(s,input.proposal);assertImpactAccess(s,c.actor,report);assertPortalRequest(s,c.actor,report,false);return report;}
  if(op==='compareAlternatives') {
    assertProposalHistory(input.first);assertProposalHistory(input.second);
    const first=entry(s.proposals,input.first,'Alternative');
    const second=entry(s.proposals,input.second,'Alternative');
    if(first.id===second.id||first.decision!==second.decision)
      throw new DomainError('Choose two alternatives for the same decision.');
    const scenario=(id:string):Scenario=>{
      const report=preview(s,id);assertImpactAccess(s,c.actor,report);assertPortalRequest(s,c.actor,report,false);
      const p=s.proposals[id];
      return {
        affected:report.impact.map(hit=>({
          id:hit.id,stakeholder:hit.stakeholder,kind:s.actions[hit.id]?'ACTION':s.milestones[hit.id]?'MILESTONE':'DECISION',
        })),
        constraints:[...report.constraints.map(value=>({id:value.id,outcome:value.proposed})),
          ...report.structured.map(value=>({id:value.id,outcome:value.proposed.outcome}))],
        date:report.proposed.date,
        budget:report.proposed.budget!=null&&report.proposed.currency?
          {amount:report.proposed.budget,currency:report.proposed.currency}:null,
        dependencies:report.proposed.dependencies.map(predecessor=>({predecessor,successor:p.decision})),
      };
    };
    return compareScenario(scenario(first.id),scenario(second.id));
  }
  if(op==='initiativeAnalysis') {
    const initiative=entry(s.initiatives,input.initiative,'Initiative').id;
    const scopedRecords=[...Object.values(s.decisions),...Object.values(s.actions),...Object.values(s.milestones)]
      .filter(item=>item.initiative===initiative);
    if(scopedRecords.some(item=>!recordAccess(s,c.actor,item.id)))
      throw new DomainError('Planning requires access to every record in this initiative.');

    const actions=Object.values(s.actions).filter(x=>x.initiative===initiative&&!x.archived&&x.state!=='CANCELLED');
    const ids=new Set(actions.map(a=>a.id));
    const dependencies=Object.values(s.edges).filter(e=>e.kind!=='RELATED_TO'&&ids.has(e.from)&&ids.has(e.to))
      .flatMap(e=>e.kind==='DEPENDS_ON'?[{predecessor:e.to,successor:e.from}]:
        e.kind==='BLOCKS'?[{predecessor:e.from,successor:e.to}]:[]);
    const decisions=Object.values(s.decisions).filter(d=>d.initiative===initiative&&!d.archived);
    const decisionIds=new Set(decisions.map(d=>d.id));
    const proposals=Object.values(s.proposals).filter(p=>decisionIds.has(p.decision));
    const outcome=s.collaboration.outcomes?.[initiative]??null;
    return {outcome,summary:{approved:decisions.filter(d=>d.head&&!d.supersededBy).length,
      pendingReview:proposals.filter(p=>p.state==='IN_REVIEW').length,
      unresolved:Object.values(visibleObligations(s)).filter(item=>!item.resolved&&ids.has(item.action)).length},
      schedule:criticalPath(actions,dependencies),progress:weightedProgress(actions.map(a=>(
      {id:a.id,weight:a.weight,status:a.jira?'UNKNOWN':a.state})))};
  }
  if(op==='draftMeeting') {
    authorize(s,c.actor,'editor');
    const meeting=entry(s.meetings,input.meeting,'Meeting');
    if(meeting.archived)throw new DomainError('Meeting is archived.');
    return draftMeetingNotes(meeting.notes);
  }
  if(op==='previewConfluence') {
    const page=await readConfluencePage(input.pageId);
    await store.load(id,c.actor);
    return previewSource(page);
  }
  if(op==='structuredRule') {
    const previous=input.id?entry(s.collaboration.rules,input.id,'Rule'):undefined;
    const scopes=new Set([input.initiative,previous?.initiative]);
    const affected=[...Object.values(s.decisions),...Object.values(s.actions),...Object.values(s.milestones)]
      .filter(item=>scopes.has(item.initiative));
    if(affected.some(item=>!recordAccess(s,c.actor,item.id,true)))
      throw new DomainError('Rule changes require write access to all records in the affected initiative.');
    if(previous)assertPortalRequest(s,c.actor,{initiative:previous.initiative,rule:previous.rule},true);
  }
  if(op==='readSource'||op==='attachSource') {
    const meeting=entry(s.meetings,input.meeting,'Meeting');
    if(meeting.archived)throw new DomainError('Meeting is archived.');
    if(op==='attachSource')authorizeInitiative(s,c.actor,meeting.initiative);
    const linked=s.collaboration.sources[meeting.id];
    if(op==='readSource'&&!linked)return null;
    let page:Awaited<ReturnType<typeof readConfluencePage>>;
    try { page=await readConfluencePage(op==='readSource'?linked.pageId:input.pageId); }
    catch(error) { if(op==='readSource')return null;throw error; }
    // Recheck app authorization after the remote read. Restricted source material is ephemeral.
    const latest=await store.load(id,c.actor);
    const recordNow=entry(latest.s.meetings,meeting.id,'Meeting');
    assertPortalRequest(latest.s,c.actor,{meeting:meeting.id},op==='attachSource');
    if(recordNow.archived)throw new DomainError('Meeting is archived.');
    if(op==='readSource'&&latest.s.collaboration.sources[meeting.id]?.pageId!==page.id)
      throw new DomainError('Meeting source changed. Refresh and try again.');
    if(op==='attachSource') {
      authorizeInitiative(latest.s,c.actor,recordNow.initiative);
      if(latest.s.collaboration.sources[meeting.id]?.id!==linked?.id)
        throw new DomainError('Meeting source changed. Refresh and try again.');
      const old=structuredClone(latest.s);
      latest.s.collaboration.sources[meeting.id]={id:c.id,meeting:meeting.id,pageId:page.id,version:page.version??null,
        attachedBy:c.actor,attachedAt:c.now};
      await store.save(id,latest.revision,old,latest.s);
    }
    return {...previewSource(page),sourceChanged:op==='readSource'&&linked.version!=null&&page.version!=null&&linked.version!==page.version};
  }

  if(op==='jiraStatuses') {
    // Batch, caller-scoped: the result is returned to this caller only and never persisted or projected.
    if(!Array.isArray(input.actions)||input.actions.length>100)throw new DomainError('Request up to 100 actions.');
    const linked=[...new Set(input.actions.map(value=>string(value,'action')))].map(value=>assertAction(s,value)).filter(a=>a.jira);
    let found:Awaited<ReturnType<typeof jira.issues>>;
    try { found=await jira.issues(linked.map(a=>a.jira!.id)); }
    catch(error) { if(jira.needsConsent(error))throw error;return {temporary:true,rows:{}}; }
    const latest=await store.load(id,c.actor);
    for(const action of linked){
      assertPortalRequest(latest.s,c.actor,{action:action.id},false);
      const current=assertAction(latest.s,action.id);
      if(current.jira?.id!==action.jira!.id)throw new DomainError('Action mapping changed.');
    }
    const checkedAt=new Date().toISOString();
    return {temporary:false,rows:Object.fromEntries(linked.map(a=>{
      const status=found.get(a.jira!.id);
      return [a.id,status?{available:true,key:status.key,state:status.state,checkedAt}:{available:false,checkedAt}];
    }))};
  }
  if(op==='userSearch') {
    authorize(s,c.actor,'admin');
    const mode=input.mode??'email';
    if(mode!=='name'&&mode!=='email'&&mode!=='accountId')throw new DomainError('Choose a valid directory search method.');
    const query=string(input.query,'member search',254);
    const rows=await jira.searchUsers(query,mode);
    const latest=await store.load(id,c.actor);
    authorize(latest.s,c.actor,'admin');
    return rows.map(row=>({...row,member:Object.hasOwn(latest.s.members,row.accountId)?latest.s.members[row.accountId]:null}));
  }
  if(op==='jiraStatus') {
    const a=assertAction(s,input.action);
    if(!a.jira) throw new DomainError('Link a Jira issue first.');
    let current:Awaited<ReturnType<typeof jira.issue>>;
    try { current=await jira.issue(a.jira.id); }
    catch (error) { if(jira.needsConsent(error))throw error;return {available:false,temporary:true}; }
    const latest=await store.load(id,c.actor);
    assertPortalRequest(latest.s,c.actor,{action:a.id},false);
    if(latest.s.actions[a.id]?.archived||latest.s.actions[a.id]?.jira?.id!==a.jira.id) throw new DomainError('Action mapping changed.');
    if (!current) return {available:false};
    const checkedAt=new Date().toISOString();
    if(recordAccess(latest.s,c.actor,a.id,true)&&canEditInitiative(latest.s,c.actor,a.initiative)) {
      const existing=structuredClone(latest.s);
      latest.s.actions[a.id].jira!.checkedAt=checkedAt;
      latest.s.actions[a.id].jira!.state=current.state;
      await store.save(id,latest.revision,existing,latest.s);
    }
    return {available:true,key:current.key,state:current.state,updated:current.updated,checkedAt};
  }
  const before=structuredClone(s);
  const portalResult=portalCommand(s,op,input,c);
  if(portalResult!==undefined){await store.save(id,revision,before,s);return portalResult;}
  if(['submit','review','apply'].includes(op)){
    const p=entry(s.proposals,input.proposal,'Proposal');
    const report=preview(s,p.id);
    if(op==='review') {
      if(!canReviewPortalProposal(s,c.actor,p.decision))throw new DomainError('Record unavailable.');
      assertPortalRequest(s,c.actor,report,false);
    } else {
      assertPortalRequest(s,c.actor,{decision:p.decision},true);
      if((op!=='apply'||p.state!=='APPLIED')&&p.reviewers.some(reviewer=>!canReviewPortalProposal(s,reviewer,p.decision)))
        throw new DomainError('Each reviewer needs access to the decision’s portal.');
      if(op==='submit'&&p.reviewers.some(reviewer=>!can(s,reviewer,'gov.approve')))
        throw new DomainError('Each reviewer needs permission to approve proposals.');
    }
    assertImpactAccess(s,c.actor,report);
  }
  const collaborationResult=op==='structuredRule'?updateStructuredRule(s,input,c):collaborationCommand(s,op,input,c);
  if(collaborationResult!==undefined) {
    await store.save(id,revision,before,s);
    return collaborationResult;
  }
  if(op!=='reassess')authorize(s,c.actor,'editor');
  if(op==='jiraReconcileExpired') {
    authorize(s,c.actor,'admin');
    const a=assertAction(s,input.action);
    const elapsed=Date.parse(c.now)-Date.parse(a.operation?.at??'');
    if(a.jira||a.operation?.state!=='SENDING'||!(elapsed>=15*60_000))
      throw new DomainError('Only a Jira submission pending for at least 15 minutes can enter manual recovery.');
    a.operation.state='UNCERTAIN';
    log(s,c,'jira creation marked uncertain',a.id);
    await store.save(id,revision,before,s);
    return a.id;
  }
  if(op==='jiraProjects') return jira.projects(jiraPage(input.start));
  if(op==='jiraTypes') return jira.types(string(input.project,'project'),jiraPage(input.start));
  if(op==='jiraAssignable') return jira.assignable(string(input.project,'project'),string(input.query,'search'),jiraPage(input.start));
  if(op==='jiraCreate'||op==='jiraLink') {
    const a=assertAction(s,input.action);
    authorizeInitiative(s,c.actor,a.initiative);
    if(a.jira)throw new DomainError('This action already has a Jira issue.');
    if(op==='jiraLink') {
      const result=await jira.issue(string(input.issue,'Jira issue key').toUpperCase());
      if(!result) throw new DomainError('Jira issue is unavailable or access was denied.');
      const existing=a.operation;
      if(existing&&['SENDING','UNCERTAIN'].includes(existing.state)) {
        if(existing.actor!==c.actor)authorize(s,c.actor,'admin');
        if(input.confirmRecovery!==true)throw new DomainError('Confirm that you located the original Jira issue before recovering this attempt.');
        if(!await jira.matchesOperation(result.id,existing.id))
          throw new DomainError('This Jira issue could not be matched to the original creation attempt.');
        existing.state='DONE';
      }
      assertUniqueIssue(s,result.id,a.id);
      a.jira={id:result.id};
      log(s,c,op,a.id);await store.save(id,revision,before,s);
      return a.id;
    }
    if(a.operation&&a.operation.state!=='FAILED') throw new DomainError('Creation is unresolved. Locate and link the issue using its Jira key.');
    const project=string(input.project,'project',50),type=string(input.type,'issue type',30);
    const assignee=input.assign===true?a.assignee:undefined;
    const fields=await jira.prepareCreate(project,type,a.title,a.due,assignee,input.description?string(input.description,'description',2000):undefined);
    a.operation={id:c.id,actor:c.actor,state:'SENDING',at:c.now};
    log(s,c,'jira creation started',a.id);
    await store.save(id,revision,before,s);
    const result=await jira.send(fields,c.id);
    // Retry only the local result recording. The remote request is never repeated.
    for(let attempt=0;attempt<3;attempt++) {
      const latest=await store.load(id,c.actor);
      authorize(latest.s,c.actor,'editor');
      const latestBefore=structuredClone(latest.s);
      const current=entry(latest.s.actions,a.id,'Action');
      if(current.operation?.id!==c.id||current.operation.state!=='SENDING') break;
      if(result.id) {assertUniqueIssue(latest.s,result.id,a.id);current.jira={id:result.id};}
      current.operation.state=result.state;
      log(latest.s,c,'jira creation '+result.state.toLowerCase(),a.id);
      try {await store.save(id,latest.revision,latestBefore,latest.s);break;}
      catch (error) {if(attempt===2)throw error;}
    }
    if(result.consent)throw result.consent;
    if(result.state!=='DONE') throw new DomainError(result.state==='UNCERTAIN'?'Jira creation is uncertain. Locate the issue in Jira, then link it here.':'Jira rejected creation. Review project configuration and permissions before retrying.');
    return a.id;
  }
  if(op==='member') {
    authorize(s,c.actor,'admin');
    const target=account(input.account);
    if(s.collaboration.sample&&!Object.hasOwn(s.members,target))throw new DomainError(personalSample);
    if(input.role!=='remove'&&!(s.collaboration.sample&&isSamplePerson(target))) await jira.verifyMember(target);
  }
  if(['submit','review','withdraw','apply','editProposal'].includes(op))
    assertProposalIntent(s,input.proposal,input.expectedRevision,input.expectedFingerprint,op==='review'||op==='apply',input.expectedReviewRound);
  const result=mutate(s,op,input,c);
  if(input.portal&&['meeting','action','decision','milestone','document','initiative'].includes(op)){
    const portal=string(input.portal,'portal');
    if(!portalAccess(before,c.actor,portal,true))throw new DomainError('Portal unavailable.');
    (s.collaboration.portals??={nodes:{},homes:{},references:{},shares:{}}).homes[result]=portal;
  }
  // A new record must stay inside the creator's access (members limited to selected Portals cannot
  // create records on the organization canvas they cannot see).
  if(['meeting','action','decision','milestone','document','initiative'].includes(op)&&!recordAccess(s,c.actor,result,true))
    throw new DomainError('Create this record inside a Portal you can edit.');
  await store.save(id,revision,before,s);
  return result;
}
function previewSource(page:Awaited<ReturnType<typeof readConfluencePage>>) {
  const draft=draftMeetingNotes(page.text,{kind:'confluence',pageId:page.id});
  if(page.truncated) {draft.truncated=true;draft.warnings.push('Only the first part of the Confluence page was reviewed.');}
  return {title:page.title,truncated:page.truncated,version:page.version??null,draft};
}
function assertUniqueIssue(s:Workspace,issueId:string,actionId:string) {
  if(Object.values(s.actions).some(a=>a.id!==actionId&&a.jira?.id===issueId))
    throw new DomainError('That Jira issue is already mapped in this workspace.');
}
export const handler=resolver.getDefinitions();
