import {enqueueDecisionReviews} from '../src/decision-review.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import {portalCommand,portalDependencyEdges,portalProjection,applyViewingCapabilities} from '../src/portals.ts';
import {memberCapabilities,rootAccess} from '../src/access.ts';
import {updateMemberAccess} from '../src/member-access.ts';
import {normalizePreferences,preferenceProblem} from '../src/preferences.ts';
import { seedLaunch } from './fixtures/launch.mjs';
import { assertProposalIntent, preview, visibleObligations } from '../src/domain.ts';

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.DECIFOLD_PLAYWRIGHT_MODULE || 'playwright');
import { draftMeetingNotes } from '../src/intake.ts';
import { collaborationCommand, publicCollaboration, updateStructuredRule } from '../src/collaboration.ts';
import { criticalPath, weightedProgress } from '../src/analysis.ts';
const {s,act,review,graph,ids}=seedLaunch();
// A size saved by the previous five-step release must render at the equivalent 1-10 step.
s.collaboration.portals={nodes:{},homes:{},references:{},shares:{},sizes:{[ids.decisions.budget]:5}};
const initiative=Object.keys(s.initiatives)[0];
let jiraReads=0;
let overviewDenied=false;
let sourceDenied=false;
const sizeWrites=[];
let actor='Kevin';
const preferenceStore=new Map();
review(ids.launch);
act('member',{account:'GraphViewer',role:'viewer'});
act('updateAction',{id:ids.actions.campaign,state:'IN_PROGRESS',start:'2027-01-07',due:'2027-01-25',
  priority:'HIGH',description:'Coordinate the release materials.'});
const html=await readFile(new URL('../static/index.html',import.meta.url),'utf8');
const font=await readFile(new URL('../static/fonts/ibm-plex-sans-latin.woff2',import.meta.url));
const interFonts=Object.fromEntries(await Promise.all([400,500,600].map(async weight=>[
  '/fonts/inter-'+weight+'.ttf',await readFile(new URL('../static/fonts/inter-'+weight+'.ttf',import.meta.url))])));
const logo=await readFile(new URL('../static/brand/decifold-symbol.svg',import.meta.url),'utf8');
const css=await readFile(new URL('../static/style.css',import.meta.url),'utf8');
const bundle=await build({entryPoints:['src/ui.ts'],bundle:true,write:false,format:'esm',
  plugins:[{name:'synthetic-forge-bridge',setup(build) {
    build.onResolve({filter:/^@forge\/bridge$/},()=>({path:'fixture',namespace:'test'}));
    build.onLoad({filter:/.*/,namespace:'test'},()=>({contents:`
      export const invoke = (_, payload) => window.fixtureRpc(payload);
      export const view = {createHistory: async () => ({location:{pathname:window.fixtureDeepLink ?? '/'},replace(path){window.fixtureDeepLinkReplaced=path;}})};
      export const rovo = {isEnabled: async () => Boolean(window.fixtureRovo), open: async payload => { window.fixtureRovoOpened = payload; }};
      export const router = {};`}));
  }}]});
const browser=await chromium.launch(process.env.DECIFOLD_CHROME?{executablePath:process.env.DECIFOLD_CHROME}:{});
try {
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  const errors=[];
  page.setDefaultTimeout(8000);
  page.on('pageerror',error=>errors.push(String(error)));
  await page.exposeFunction('fixtureRpc',({op,...data})=>{
    switch(op) {
      case 'portalColor':case 'decisionReview':case 'portal':case 'portalUpdate':case 'portalPlace':case 'portalReference':case 'portalShare':case 'nodeSize':{if(op==='nodeSize')sizeWrites.push({workspace:data.workspace,record:data.record});return {ok:true,value:portalCommand(s,op,data,{actor,id:crypto.randomUUID(),now:'2026-12-03T00:00:00Z'})};}
      case 'edge':case 'document':case 'updateAction':case 'proposal':return {ok:true,value:act(op,data,actor)};
      case 'decision':return {ok:false,message:'Choose a different title.'};
      case 'list':return {ok:true,value:{rows:overviewDenied?[]:[{id:s.id,title:s.title}]}};
      case 'canCreateWorkspace':return {ok:true,value:actor==='Kevin'};
      case 'preferences':return {ok:true,value:normalizePreferences(preferenceStore.get(actor))};
      case 'savePreferences':{
        const problem=preferenceProblem(data.preferences);if(problem)return {ok:false,message:problem};
        const next=normalizePreferences(data.preferences);next.entry={...normalizePreferences(preferenceStore.get(actor)).entry};
        if(data.entry)next.entry[data.workspace]=data.entry;else if(data.entry===null)delete next.entry[data.workspace];
        preferenceStore.set(actor,next);return {ok:true,value:next};
      }
      case 'resetPreferences':preferenceStore.delete(actor);return {ok:true,value:normalizePreferences(undefined)};
      case 'structuredRule':return {ok:true,value:updateStructuredRule(s,data,{actor,id:crypto.randomUUID(),now:'2026-12-05T00:00:00Z'})};
      case 'memberAccess':return {ok:true,value:updateMemberAccess(s,data,{actor,id:crypto.randomUUID(),now:'2026-12-05T00:00:00Z'})};
      case 'overview':if(!overviewDenied&&s.collaboration.access?.[actor]&&actor!=='Kevin'){
        // Members with an access profile receive the same projection as the resolver.
        const view=applyViewingCapabilities(portalProjection(s,actor),s,actor);
        return {ok:true,value:{...view,actor,revision:0,capabilities:[...memberCapabilities(s,actor)],rootAccess:rootAccess(s,actor),
          portalDependencies:portalDependencyEdges(s,actor),graph:graph().filter(edge=>[edge.from,edge.to].every(id=>
            Object.hasOwn(s.members,id)||[view.decisions,view.actions,view.initiatives,view.milestones,view.meetings,view.proposals].some(c=>Object.hasOwn(c,id)))),
          obligations:visibleObligations(view),collaboration:publicCollaboration(view,actor)}};
      }
      return overviewDenied?{ok:false,message:'Permission denied.'}:{ok:true,value:{
        ...s,actor,portalDependencies:portalDependencyEdges(s,actor),graph:graph(),obligations:visibleObligations(s),collaboration:publicCollaboration(portalProjection(s,actor),actor),
      }};
      case 'jiraStatuses': {
        jiraReads++;
        return {ok:true,value:{temporary:false,rows:Object.fromEntries(data.actions.map(id=>[id,{
          available:true,key:'TEST-1',state:'IN_PROGRESS',checkedAt:new Date().toISOString()
        }]))}};
      }
      case 'userSearch': {
        const person={accountId:'directory-fixture',displayName:'Directory fixture person',member:null};
        return {ok:true,value:data.mode==='name'?[person,{...person,accountId:'directory-duplicate'}]:[person]};
      }
      case 'privacyReport':return {ok:true,value:{enabled:true,reportedAt:'2026-12-04T00:00:00Z',attention:[]}};
      case 'privacyExport': {
        assert.equal(data.workspace,s.id);
        if(data.revision!==undefined)assert.equal(data.revision,0);
        const history=['audit','versions','publication'].includes(data.section);
        return {ok:true,value:{revision:0,value:history?null:s[data.section],next:null}};
      }
      case 'preview':return {ok:true,value:preview(s,data.proposal)};
      case 'memberProfiles':return {ok:true,value:Object.fromEntries(data.accounts.filter(id=>Object.hasOwn(s.members,id))
        .map(id=>[id,id==='Sarah'?'Sarah Nguyen':id==='Kevin'?'Kevin Lee':id]))};
      case 'jiraProjects':return {ok:true,value:{rows:[{key:'FIX',name:'Fixture project'}],more:data.start===0}};
      case 'auditPage':return {ok:true,value:{rows:s.audit.slice().reverse().slice(0,25),nextCursor:null}};
      case 'publicationEvidence':return {ok:true,value:s.versions[data.version]?.publication??null};
      case 'apply':
        assertProposalIntent(s,data.proposal,data.expectedRevision,data.expectedFingerprint,true,data.expectedReviewRound);
        return {ok:true,value:act(op,data)};
      case 'readSource':return {ok:true,value:sourceDenied?null:{title:'Private fixture page',
        draft:draftMeetingNotes('Decision: Refer to the synthetic page',{kind:'confluence',pageId:'123'})}};
      case 'comment':return {ok:true,value:collaborationCommand(s,op,data,
        {actor:'Kevin',id:crypto.randomUUID(),now:'2027-01-25T00:00:00Z'})};
      case 'initiativeAnalysis':return {ok:true,value:{
        summary:{approved:4,pendingReview:0,unresolved:2},outcome:null,
        schedule:criticalPath([{id:ids.actions.campaign,durationDays:2}],[]),
        progress:weightedProgress([{id:ids.actions.campaign,weight:2,status:'UNKNOWN'}]),
      }};
      default:throw new Error('Unexpected fixture command '+op);
    }
  });
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='decifold.test')return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/fonts/ibm-plex-sans-latin.woff2')return route.fulfill({contentType:'font/woff2',body:font});
    if(interFonts[url.pathname])return route.fulfill({contentType:'font/ttf',body:interFonts[url.pathname]});
    if(url.pathname.startsWith('/brand/decifold-'))return route.fulfill({contentType:'image/svg+xml',body:logo});
    if(url.pathname==='/style.css')return route.fulfill({contentType:'text/css',body:css});
    if(url.pathname==='/main.js')return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
    return route.fulfill({status:404});
  });
  await page.addInitScript(({workspace})=>localStorage.setItem(`commitflow:views:${workspace}:Kevin`,JSON.stringify([{name:'Existing saved view',initiative:'',department:'',mode:'Overview',type:'',relationship:'',status:'',expanded:false}])),{workspace:s.id});
  const chooseWorkspace=async()=>{
    await page.waitForFunction(()=>!document.querySelector('#app[aria-busy]'));
    const choice=page.getByRole('button',{name:s.title,exact:true});
    if(await choice.count())await choice.click();
  };
  await page.goto('https://decifold.test/');
  await page.getByRole('heading',{name:'Workspaces',exact:true}).waitFor();
  await page.waitForTimeout(5200);
  await page.getByRole('heading',{name:'Workspaces',exact:true}).waitFor();
  await chooseWorkspace();
  await page.getByRole('heading',{name:'Decision map',exact:true}).waitFor();
  assert.ok(await page.evaluate(({workspace})=>localStorage.getItem(`decifold:views:${workspace}:Kevin`)?.includes('Existing saved view'),{workspace:s.id}),'Existing saved graph views migrate without losing data');
  assert.equal(await page.title(),'decifold');
  assert.equal(await page.getByRole('button',{name:'Open sample workspace'}).count(),0);
  assert.equal((await page.locator('.brand').textContent()).trim(),'decifold');
  assert.equal(await page.locator('.brand img').evaluate(img=>img.complete&&img.naturalWidth>0),true);
  const nav=page.getByRole('navigation',{name:'Workspace navigation'});
  assert.deepEqual((await nav.getByRole('button').allTextContents()).map(text=>text.replace(/\d+$/,'')),['Decision map','Inbox','Decisions','Proposals','Actions','Evidence','Settings','Administration']);
  const viewport=page.locator('.network.force-viewport');
  const world=viewport.locator('.force-world');
  const nodes=viewport.locator('.force-node');
  await viewport.waitFor();
  const measure=async locator=>{await locator.waitFor();return locator.boundingBox();};
  const until=async(check,message)=>{for(let i=0;i<80;i++){if(check())return;await page.waitForTimeout(50);}assert.fail(message);};
  assert.equal(await viewport.getByRole('button',{name:'Decision Marketing budget',exact:true}).getAttribute('data-size'),'10','Legacy size 5 maps to scale 10');
  for(const size of [{width:320,height:568},{width:667,height:375}]){
    await page.setViewportSize(size);
    const filters=page.locator('.map-filters summary');
    await filters.click();
    const bounds=await page.locator('.map-filters .bar').boundingBox();
    assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=size.width&&bounds.y+bounds.height<=size.height,'Map filters fit a narrow or short screen');
    await filters.press('Escape');
    assert.equal(await page.locator('.map-filters[open]').count(),0);
  }
  await page.setViewportSize({width:1280,height:850});
  const longTitle='Marketing preparation before launch';
  const longTitleNode=viewport.getByRole('button',{name:`Decision ${longTitle}`,exact:true});
  await longTitleNode.locator('.force-node-dot').hover();
  await viewport.locator('.force-preview').getByText(longTitle,{exact:true}).waitFor();
  assert.ok(await viewport.locator('.force-node:not(.dimmed)').count()>1,'Hover should retain the selected record and its neighbors');
  assert.ok(await viewport.locator('.force-node.dimmed').count()>0,'Hover should dim unrelated records');
  assert.equal(await viewport.locator('.force-node.dimmed').first().evaluate(el=>getComputedStyle(el).opacity),'1');

  const campaignNode=viewport.getByRole('button',{name:'Action Prepare campaign',exact:true});
  await campaignNode.focus();
  await campaignNode.press('ArrowRight');
  const campaignDot=campaignNode.locator('.force-node-dot');
  const campaignCenter=await campaignDot.boundingBox();
  assert.ok(campaignCenter);
  const startX=campaignCenter.x+campaignCenter.width/2;
  const startY=campaignCenter.y+campaignCenter.height/2;
  await page.mouse.move(startX,startY);
  await page.mouse.down();
  await page.mouse.move(startX+34,startY+20,{steps:8});
  await page.mouse.up();
  const campaignMoved=await campaignDot.boundingBox();
  assert.ok(campaignMoved&&Math.hypot(campaignMoved.x-campaignCenter.x,campaignMoved.y-campaignCenter.y)>12);
  assert.notEqual(await campaignNode.getAttribute('aria-pressed'),'true','Dragging must leave node selection unchanged');
  assert.equal((await campaignNode.getAttribute('class')).includes('pinned'),false,'Dragging saves coordinates without pinning');
  const coordinates=()=>nodes.evaluateAll(rows=>Object.fromEntries(rows.map(el=>[el.getAttribute('aria-label'),[el.style.left,el.style.top]])));
  const rememberedCoordinates=await coordinates();
  const savedLayout=await page.evaluate(({workspace})=>JSON.parse(localStorage.getItem(`decifold:layout:${workspace}:Kevin:root`)??'null'),{workspace:s.id});
  assert.ok(savedLayout.positions.length>=await nodes.count(),'Every rendered node is saved, not only dragged nodes');
  assert.equal(savedLayout.pins.length,0);
  await page.reload();
  await chooseWorkspace();
  await campaignNode.waitFor();
  assert.deepEqual(await coordinates(),rememberedCoordinates,'Refresh restores every node coordinate exactly');
  assert.equal((await campaignNode.getAttribute('class')).includes('pinned'),false);
  await page.getByRole('button',{name:'Reset positions',exact:true}).click();
  await campaignNode.waitFor();
  assert.notDeepEqual(await coordinates(),rememberedCoordinates,'Reset positions creates a fresh automatic arrangement');
  assert.equal(await viewport.locator('.force-node.pinned').count(),0);



  const readCamera=()=>world.evaluate(el=>{
    const {a,e,f}=new DOMMatrixReadOnly(getComputedStyle(el).transform);
    return {a,e,f};
  });
  const background=await viewport.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    for (let y=56;y<rect.height-48;y+=32) {
      for(let x=48;x<rect.width-48;x+=40) {
        const position={x:rect.left+x,y:rect.top+y};
        const target=document.elementFromPoint(position.x,position.y);
        if(target&&el.contains(target)&&!target.closest('button,input,[role="button"],.force-preview'))return position;
      }
    }
    throw new Error('Graph fixture has no available background for pan');
  });
  const beforePan=await readCamera();
  await page.mouse.move(background.x,background.y);
  await page.mouse.down();
  await page.mouse.move(background.x+31,background.y+25,{steps:8});
  await page.mouse.up();
  await page.waitForFunction(before=>{
    const world=document.querySelector('.force-world');
    const after=new DOMMatrixReadOnly(getComputedStyle(world).transform);
    return Math.hypot(after.e-before.e,after.f-before.f)>15;
  },beforePan);
  const afterPan=await readCamera();
  await page.mouse.wheel(0,-180);
  await page.waitForFunction(scale=>{
    const world=document.querySelector('.force-world');
    return new DOMMatrixReadOnly(getComputedStyle(world).transform).a>scale+0.01;
  },afterPan.a);
  await page.getByRole('button',{name:'Fit graph',exact:true}).click();

  await page.getByRole('button',{name:'Inspect records',exact:true}).click();
  await page.getByRole('searchbox',{name:'Find a record on the map'}).fill('Launch kickoff');
  await page.locator('.record-picker').getByRole('button',{name:'Launch kickoff',exact:true}).press('Enter');
  const meetingNode=viewport.getByRole('button',{name:'Meeting Launch kickoff',exact:true});
  assert.equal(await meetingNode.getAttribute('aria-pressed'),'true');
  const unfilteredCount=await nodes.count();
  assert.equal(await page.getByRole('button',{name:'Focus connected records',exact:true}).count(),0);
  await meetingNode.press('Shift+F10');
  assert.ok(await nodes.count()<unfilteredCount,'Focused view should hide unrelated records');
  await page.getByRole('button',{name:'See connected records',exact:true}).click();
  await page.getByRole('region',{name:'Record inspector'}).getByRole('heading',{name:'Connected records',exact:true}).waitFor();
  await page.getByRole('region',{name:'Record inspector'}).getByRole('button',{name:'Details',exact:true}).click();
  await page.waitForFunction(()=>{
    const group=document.querySelector('.record-management');if(!group)return false;
    const buttons=[...group.querySelectorAll('button')].filter(button=>button.checkVisibility());
    const move=buttons.find(button=>button.textContent==='Move to Portal')?.getBoundingClientRect();
    const share=buttons.find(button=>button.textContent==='Share record')?.getBoundingClientRect();
    return move&&share&&Math.max(share.left-move.right,share.top-move.bottom)>=7;
  });
  await page.getByRole('button',{name:'Share record',exact:true}).click();
  const shareDialog=page.getByRole('dialog');
  await shareDialog.getByLabel('Workspace members').selectOption(['GraphViewer']);
  await shareDialog.getByRole('button',{name:'Save',exact:true}).click();
  await shareDialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Share record',exact:true}).click();
  assert.deepEqual(await shareDialog.getByLabel('Workspace members').evaluate(select=>[...select.selectedOptions].map(option=>option.value)),['GraphViewer'],
    'Reopening sharing preserves existing recipients');
  await shareDialog.getByLabel('Workspace members').selectOption([]);
  await shareDialog.getByRole('button',{name:'Save',exact:true}).click();
  await shareDialog.waitFor({state:'hidden'});

  await page.locator('.graph-display > summary').click();
  if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/focused-graph-display.png'});
  await page.getByRole('button',{name:'Show full map',exact:true}).click();
  const inspector=page.getByRole('region',{name:'Record inspector'});
  await inspector.getByText('Kevin Lee',{exact:true}).waitFor();
  const separator=page.getByRole('separator',{name:'Resize record inspector'});
  await page.waitForFunction(()=>Number(document.querySelector('.inspector-resize').getAttribute('aria-valuenow'))>280);
  const initialWidth=Number(await separator.getAttribute('aria-valuenow'));
  await separator.press('ArrowLeft');
  assert.equal(Number(await separator.getAttribute('aria-valuenow')),initialWidth+16);
  const grip=await separator.boundingBox();
  assert.ok(grip);
  await page.mouse.move(grip.x+grip.width/2,grip.y+48);
  await page.mouse.down();await page.mouse.move(grip.x-24,grip.y+48);await page.mouse.up();
  assert.ok(Number(await separator.getAttribute('aria-valuenow'))>initialWidth+16);
  assert.equal(await page.getByRole('button',{name:'Search workspace'}).getAttribute('aria-keyshortcuts'),'Meta+K Control+K');
  await page.keyboard.press('Control+k');
  const palette=page.getByRole('dialog',{name:'Search workspace'});
  const searchViewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
  for(const size of [{width:1440,height:850},{width:390,height:400}]) {
    await page.setViewportSize(size);
    const scroll=await palette.evaluate(dialog=>{
      const results=dialog.querySelector('.command-results');
      results.scrollTop=results.scrollHeight;
      return {outer:dialog.scrollHeight-dialog.clientHeight,inner:results.scrollHeight-results.clientHeight,
        moved:results.scrollTop,thin:getComputedStyle(results).scrollbarWidth};
    });
    assert.ok(scroll.outer<=1,'Search dialog does not create a second scrolling area');
    assert.ok(scroll.inner>0&&scroll.moved>0,'Search results remain scrollable');
    assert.equal(scroll.thin,'thin','Search uses a compact scrollbar');
    await palette.getByRole('searchbox').press('ArrowUp');
    assert.ok(await palette.getByRole('searchbox').isVisible(),'Search header stays visible during keyboard navigation');
    if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+`/search-scroll-${size.width}.png`});
  }
  await page.setViewportSize(searchViewport);
  await palette.getByRole('searchbox').fill('Prepare campaign');
  await palette.getByRole('searchbox').press('Enter');
  await inspector.getByRole('heading',{name:'Prepare campaign'}).waitFor();
  await inspector.getByText('Sarah Nguyen',{exact:true}).waitFor();
  await inspector.getByText('Coordinate the release materials.',{exact:true}).waitFor();
  assert.equal(await inspector.locator('dt').getByText('Priority',{exact:true}).count(),1);
  await inspector.getByRole('button',{name:'Edit due date',exact:true}).click();
  const inline=inspector.locator('.inline-editor:visible');
  await inline.getByLabel('Due date').fill('2027-01-27');
  await inline.getByRole('button',{name:'Save',exact:true}).click();
  await inspector.getByText('2027-01-27',{exact:true}).waitFor();
  await inspector.getByRole('button',{name:'Edit priority',exact:true}).click();
  await inline.getByLabel('Priority').press('Escape');
  assert.equal(await inline.count(),0);
  await inspector.getByRole('button',{name:'Edit action'}).click();
  const actionDialog=page.getByRole('dialog',{name:'Edit action'});
  await actionDialog.getByLabel('Due date').fill('2027-01-28');
  await actionDialog.getByRole('button',{name:'Save',exact:true}).click();
  await inspector.getByText('2027-01-28',{exact:true}).waitFor();
  await inspector.getByRole('button',{name:'Activity',exact:true}).click();
  await inspector.getByRole('button',{name:'Load recent activity'}).click();
  await inspector.getByText('Update action',{exact:true}).first().waitFor();
  await inspector.getByRole('button',{name:'Relationships',exact:true}).click();
  await inspector.getByRole('button',{name:'Product launch milestone',exact:true}).click();
  await inspector.getByRole('heading',{name:'Product launch milestone'}).waitFor();
  assert.equal(await inspector.getByText('Priority',{exact:true}).count(),0);
  assert.ok(await viewport.isVisible());
  await inspector.getByRole('button',{name:'Collapse inspector'}).click();
  await inspector.waitFor({state:'hidden'});
  await meetingNode.locator('.force-node-dot').click();
  await page.getByRole('button',{name:'Connect from here'}).click();
  // The drag fixture intentionally pins this node under another label; use its keyboard action.
  await campaignNode.press('Enter');
  await page.getByLabel('Relationship label').fill('Kickoff follow-up');
  await page.getByRole('button',{name:'Connect records',exact:true}).click();
  await inspector.getByText('Related to · Kickoff follow-up',{exact:true}).waitFor();
  await viewport.getByText('Kickoff follow-up',{exact:true}).waitFor();
  const relatedRow=page.locator('.map-inspector .row').filter({hasText:'Kickoff follow-up'});
  await relatedRow.getByRole('button',{name:'Edit relationship'}).click();
  await page.getByLabel('Relationship label').fill('Updated kickoff context');
  await page.getByRole('button',{name:'Save relationship'}).click();
  await inspector.getByText('Related to · Updated kickoff context',{exact:true}).waitFor();
  await page.locator('.map-inspector .row').filter({hasText:'Updated kickoff context'})
    .getByRole('button',{name:'Remove relationship'}).click();
  await page.locator('.map-inspector').getByRole('button',{name:'Remove',exact:true}).click();
  await inspector.getByText('Related to · Updated kickoff context',{exact:true}).waitFor({state:'hidden'});

  const budgetDecision=viewport.getByRole('button',{name:'Decision Marketing budget',exact:true});
  await budgetDecision.locator('.force-node-dot').click();
  await page.getByRole('button',{name:'Connect from here'}).click();
  await viewport.getByRole('button',{name:'Action Complete testing',exact:true}).locator('.force-node-dot').click();
  await page.getByLabel('Relationship type',{exact:true}).selectOption({label:'Implemented by'});
  await page.getByLabel('Relationship label').fill('Supports budget assurance');
  await page.getByRole('button',{name:'Connect records',exact:true}).click();
  const implementationRow=page.locator('.map-inspector .row').filter({hasText:'Supports budget assurance'});
  await implementationRow.waitFor();
  assert.ok(await implementationRow.getByText(/Incoming.*Implements/).isVisible());
  await implementationRow.getByRole('button',{name:'Remove relationship'}).click();
  await page.locator('.map-inspector').getByRole('button',{name:'Remove',exact:true}).click();
  await implementationRow.waitFor({state:'hidden'});
  await page.getByText('Add to map',{exact:true}).click();
  await page.getByRole('button',{name:'Add document',exact:true}).click();
  await page.getByRole('dialog',{name:'Add document'}).getByLabel('Document title').fill('Launch briefing');
  await page.getByRole('button',{name:'Save document',exact:true}).click();
  await page.getByRole('button',{name:'Document Launch briefing',exact:true}).waitFor();
  await page.getByRole('button',{name:'Decisions',exact:true}).click();
  await page.getByRole('button',{name:'New decision',exact:true}).click();
  const draftDialog=page.getByRole('dialog',{name:'New decision'});
  await draftDialog.getByLabel('Decision title').fill('Keep this draft input');
  await draftDialog.getByRole('combobox',{name:'Initiative'}).selectOption(initiative);
  await draftDialog.getByRole('button',{name:'Add decision'}).click();
  await draftDialog.getByText('Choose a different title.').waitFor();
  assert.equal(await draftDialog.getByLabel('Decision title').inputValue(),'Keep this draft input');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog',{name:'New decision'}).waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Proposals',exact:true}).click();
  await page.getByRole('button',{name:'Launch on February 1',exact:true}).click();
  await page.getByText('FAIL · 2027-01-25 / 2027-01-15',{exact:true}).waitFor();
  await page.getByText('PASS · 2027-01-25 / 2027-02-01',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Show path',exact:true}).last().click();
  await page.getByRole('heading',{name:'Dependency graph'}).waitFor();
  assert.ok(await page.locator('.network button.highlighted').count()>=2);
  await inspector.getByRole('progressbar').waitFor();
  if(process.env.DECIFOLD_CAPTURE_DIR)for(const width of [1440,768,390]) {
    await page.setViewportSize({width,height:900});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Workspace overflows at ${width}px`);
    await page.getByRole('button',{name:'Fit graph',exact:true}).click();
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:`${process.env.DECIFOLD_CAPTURE_DIR}/after-${width}.png`,fullPage:width===390});
  }
  await page.setViewportSize({width:1280,height:850});
  await inspector.getByRole('button',{name:'Versions',exact:true}).click();
  await inspector.getByText('Version 1',{exact:true}).click();
  await inspector.getByText('View publication evidence',{exact:true}).waitFor();
  await inspector.getByRole('button',{name:'Details',exact:true}).click();
  await inspector.getByRole('button',{name:'Propose a change',exact:true}).click();
  const proposalDialog=page.getByRole('dialog',{name:'Propose a change'});
  await proposalDialog.getByLabel('Decision title').fill('Inspector draft');
  await proposalDialog.getByLabel('Rationale').fill('Create a separate revision from the map.');
  await proposalDialog.getByRole('button',{name:'Create draft'}).click();
  await inspector.getByRole('heading',{name:'Inspector draft'}).waitFor();
  await inspector.getByRole('heading',{name:'Review status'}).waitFor();
  assert.ok(await viewport.isVisible());
  assert.equal(await inspector.getByRole('button',{name:'Approve',exact:true}).count(),0);
  await page.getByRole('button',{name:'Proposals',exact:true}).click();
  await page.getByRole('button',{name:'Launch on February 1',exact:true}).click();
  const diffTable=page.locator('.table-scroll table').filter({has:page.getByRole('columnheader',{name:'Current base',exact:true})});
  await diffTable.waitFor();
  assert.ok(await diffTable.getByRole('columnheader',{name:'Current base',exact:true}).evaluate(el=>el.getBoundingClientRect().width>=150));
  assert.ok(await diffTable.getByRole('cell',{name:'Target date',exact:true}).count()>0);
  if(process.env.DECIFOLD_CAPTURE_DIR){
    await page.setViewportSize({width:1440,height:960});
    await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/proposals.png',fullPage:true});
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Proposal tables must scroll inside their content area');
    await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/proposals-mobile.png',fullPage:true});
    await page.setViewportSize({width:1280,height:850});
  }

  await page.getByRole('button',{name:'Apply approved change'}).click();
  await page.getByText('Applied · version 2',{exact:true}).waitFor();
  // Rationale search finds the decision by why it was made, not only by title.
  await page.getByRole('button',{name:'Decisions',exact:true}).click();
  await page.getByRole('searchbox',{name:'Search decisions'}).fill('align launch with');
  await page.getByRole('searchbox',{name:'Search decisions'}).press('Enter');
  assert.deepEqual(await page.locator('.register-title').allTextContents(),['Launch on February 1']);
  await page.getByRole('searchbox',{name:'Search decisions'}).fill('');
  await page.getByRole('searchbox',{name:'Search decisions'}).press('Enter');
  await page.getByRole('button',{name:'Launch on February 1',exact:true}).click();
  await page.getByRole('heading',{name:'Compare versions',exact:true}).waitFor();
  await page.locator('.timeline-event').filter({hasText:'Published version 2'}).waitFor();
  await page.locator('.timeline-event').filter({hasText:'Approved “Launch on February 1”'}).waitFor();
  await page.locator('.compare-form').getByRole('button',{name:'Compare',exact:true}).click();
  await page.locator('.record-view .table-scroll').filter({has:page.getByRole('columnheader',{name:'Version 2',exact:true})}).waitFor();
  await page.getByRole('button',{name:'Proposals',exact:true}).click();
  await page.getByRole('button',{name:'Launch on February 1',exact:true}).click();
  await page.getByRole('button',{name:'Add a comment',exact:true}).click();
  await page.getByLabel('Comment',{exact:true}).fill('Proceed with the revised launch and check the campaign.');
  await page.getByRole('button',{name:'Post comment'}).click();
  await page.getByText('Proceed with the revised launch and check the campaign.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Actions',exact:true}).click();
  await page.getByRole('button',{name:'Initiative planning',exact:true}).click();
  await page.getByRole('heading',{name:'Initiative planning',exact:true}).waitFor();
  await page.locator('form').filter({has:page.getByRole('heading',{name:'Analyze an initiative',exact:true})})
    .getByRole('combobox',{name:'Initiative',exact:true}).selectOption(initiative);
  await page.getByRole('button',{name:'Analyze',exact:true}).click();
  await page.getByRole('heading',{name:'Critical path',exact:true}).waitFor();
  await page.getByText('2 estimated days · Prepare campaign',{exact:true}).waitFor();
  await page.getByRole('dialog',{name:'Initiative planning'}).getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Actions',exact:true}).click();
  await page.getByRole('button',{name:'Prepare campaign',exact:true}).click();
  await page.getByRole('button',{name:'Reassess after version 2',exact:true}).click();
  await page.getByRole('heading',{name:'Reassess after version 2'}).waitFor();
  await page.keyboard.press('Escape');
  if(process.env.DECIFOLD_SCREENSHOT)await page.screenshot({path:process.env.DECIFOLD_SCREENSHOT,fullPage:true});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByRole('combobox',{name:'Workspace section'}).selectOption('Graph');
  await viewport.waitFor();
  await page.getByRole('button',{name:'Fit graph',exact:true}).click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByRole('button',{name:'Inspect records',exact:true}).click();
  await page.getByRole('searchbox',{name:'Find a record on the map'}).fill('Launch briefing');
  await page.locator('.record-picker').getByRole('button',{name:'Launch briefing',exact:true}).click();
  assert.equal(await viewport.getByRole('button',{name:'Document Launch briefing',exact:true}).getAttribute('aria-pressed'),'true');
  await page.getByRole('combobox',{name:'Workspace section'}).selectOption('Evidence');
  await page.getByRole('button',{name:'Launch kickoff',exact:true}).click();
  await page.getByRole('button',{name:'Read linked Confluence page'}).click();
  await page.getByText('Private fixture page',{exact:true}).waitFor();
  sourceDenied=true;
  await page.getByRole('button',{name:'Read linked Confluence page'}).click();
  await page.getByText('Confluence source unavailable.',{exact:true}).waitFor();
  assert.equal(await page.getByText('Private fixture page',{exact:true}).count(),0);
  actor='GraphViewer';
  await page.reload();
  await chooseWorkspace();
  await viewport.getByRole('button',{name:'Meeting Launch kickoff',exact:true}).locator('.force-node-dot').click();
  assert.equal(await page.getByRole('button',{name:'Connect from here'}).count(),0,'Viewers can inspect but cannot author links');
  assert.equal(await inspector.getByRole('button',{name:'Edit meeting',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Add document',exact:true}).count(),0);
  await page.getByRole('combobox',{name:'Workspace section'}).selectOption('Evidence');
  await page.getByRole('button',{name:'Launch kickoff',exact:true}).click();
  overviewDenied=true;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.getByRole('heading',{name:'Workspaces',exact:true}).first().waitFor();
  assert.equal(await page.getByText('Launch kickoff',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:s.title,exact:true}).count(),0,'Revoked workspace is removed from the chooser without reloading');
  overviewDenied=false;actor='Kevin';
  for(let i=0;i<3;i++){
    const group=act('initiative',{title:'Department initiative '+i});
    for(let a=0;a<28;a++)act('action',{title:`Department task ${i}-${a}`,initiative:group,assignee:a===0?'Kevin':undefined});
  }
  await page.reload();
  await chooseWorkspace();
  await page.locator('.graph-display > summary').click();
  await page.getByRole('button',{name:'Expand initiative records'}).waitFor();
  assert.equal(await nodes.count(),4);
  await page.getByRole('button',{name:'Expand initiative records'}).click();
  assert.equal(await nodes.count(),75);
  await page.getByRole('button',{name:/Show more records/}).click();
  assert.ok(await nodes.count()>75);
  await page.getByRole('button',{name:'Expand initiative records'}).click();
  await viewport.getByRole('button',{name:'Initiative Department initiative 2'}).press('Enter');
  await viewport.getByRole('button',{name:'Action Department task 2-0',exact:true}).waitFor();
  assert.equal(await viewport.getByRole('button',{name:'Action Department task 1-0',exact:true}).count(),0);
  await page.getByText('Filters',{exact:true}).click();
  await page.getByRole('combobox',{name:'Map mode'}).selectOption('My Work');
  assert.equal(await viewport.getByRole('button',{name:'Action Department task 2-1',exact:true}).count(),0);
  await page.getByRole('button',{name:'Save graph view'}).click();
  await page.getByRole('dialog',{name:'Save graph view'}).getByLabel('View name').fill('My delivery work');
  await page.getByRole('dialog',{name:'Save graph view'}).getByRole('button',{name:'Save',exact:true}).click();
  await page.getByRole('combobox',{name:'Map mode'}).selectOption('Overview');
  await page.getByText('Filters',{exact:true}).click();
  await page.getByRole('combobox',{name:'Saved graph views'}).selectOption('My delivery work');
  assert.equal(await page.getByRole('combobox',{name:'Map mode'}).inputValue(),'My Work');
  await page.reload();
  await chooseWorkspace();
  await page.getByText('Add to map',{exact:true}).click();
  await page.getByRole('button',{name:'New portal',exact:true}).click();
  const portalDialog=page.getByRole('dialog',{name:'New portal'});
  await portalDialog.getByLabel('Portal name').fill('Product gateway');
  await portalDialog.getByRole('button',{name:'Save',exact:true}).click();
  await page.getByText('Add a record, reference, or nested portal to this canvas.',{exact:true}).waitFor();
  assert.equal(await nodes.count(),0);
  await page.getByText('Add to map',{exact:true}).click();
  await page.getByRole('button',{name:'New portal',exact:true}).click();
  await page.getByRole('dialog',{name:'New portal'}).getByLabel('Portal name').fill('Delivery gateway');
  await page.getByRole('dialog',{name:'New portal'}).getByRole('button',{name:'Save',exact:true}).click();
  assert.equal(await nodes.count(),0);
  await page.getByText('Portal appearance',{exact:true}).click();
  const appearanceSize=page.locator('.portal-appearance').getByRole('slider',{name:'Node size',exact:true});
  assert.equal(await appearanceSize.getAttribute('aria-valuetext'),'6 of 10');
  await appearanceSize.fill('10');
  assert.equal(await page.locator('.portal-appearance .node-size-value').textContent(),'10');
  const deliveryPortal=Object.values(s.collaboration.portals.nodes).find(p=>p.title==='Delivery gateway');
  await until(()=>s.collaboration.portals.scales?.[deliveryPortal.id]===10,'Portal size slider saves the committed value');
  assert.ok(await page.locator('.portal-appearance').evaluate(el=>el.open),'Appearance panel stays open after saving');
  await appearanceSize.focus();
  await appearanceSize.press('ArrowLeft');
  await until(()=>s.collaboration.portals.scales[deliveryPortal.id]===9,'Keyboard changes are saved');
  await page.waitForFunction(()=>document.activeElement?.classList.contains('node-size-slider'));
  assert.equal(await page.locator('.portal-appearance').getByRole('slider',{name:'Node size'}).getAttribute('aria-valuetext'),'9 of 10');
  await page.locator('.portal-appearance').getByRole('slider',{name:'Node size'}).fill('10');
  await until(()=>s.collaboration.portals.scales[deliveryPortal.id]===10,'Slider returns to the largest step');
  await page.locator('.portal-appearance summary').click();
  await page.getByText('Go to path',{exact:true}).click();
  await page.evaluate(()=>{
    window.savedAnimationFrame=window.requestAnimationFrame;
    window.requestAnimationFrame=()=>0;
  });
  await page.locator('.portal-path-form input').fill('Organization/Product gateway');
  await page.locator('.portal-path-form input').press('Enter');
  await viewport.getByRole('button',{name:'Portal Delivery gateway',exact:true}).waitFor();
  assert.equal(await viewport.getByRole('button',{name:'Portal Delivery gateway',exact:true}).getAttribute('data-size'),'10');
  const gateway=viewport.getByRole('button',{name:'Portal Delivery gateway',exact:true});
  const gatewayDot=await gateway.locator('.force-node-dot').boundingBox();
  const gatewayLabel=await gateway.locator('.force-node-label').boundingBox();
  const canvasBounds=await viewport.boundingBox();
  assert.ok(gatewayDot.x>canvasBounds.x+20&&gatewayDot.y>canvasBounds.y+20,
    'Initial graph framing must not depend on animation frames');
  await page.evaluate(()=>{window.requestAnimationFrame=window.savedAnimationFrame;});
  assert.ok(gatewayLabel.y>=gatewayDot.y+gatewayDot.height+2,'Portal title must sit outside its marker');
  await viewport.getByRole('button',{name:'Portal Delivery gateway',exact:true}).press('Shift+F10');
  await inspector.getByRole('button',{name:'Open portal',exact:true}).waitFor();
  const portalBefore=await measure(gateway.locator('.force-node-dot'));
  await inspector.getByRole('slider',{name:'Node size',exact:true}).fill('4');
  await until(()=>s.collaboration.portals.scales[deliveryPortal.id]===4,'Inspector slider saves');
  const portalAfter=await measure(viewport.getByRole('button',{name:'Portal Delivery gateway',exact:true}).locator('.force-node-dot'));
  assert.ok(portalAfter.width<portalBefore.width-10,'Marker shrinks to the selected size');
  const label=await measure(viewport.getByRole('button',{name:'Portal Delivery gateway',exact:true}).locator('.force-node-label'));
  assert.ok(label.y>=portalAfter.y+portalAfter.height,'Label stays outside the resized marker');
  await page.getByText('Go to path',{exact:true}).click();
  await page.locator('.portal-path-form input').fill('/Organization/Product gateway/Delivery gateway');
  await page.locator('.portal-path-form input').press('Enter');
  await page.getByText('Add a record, reference, or nested portal to this canvas.',{exact:true}).waitFor();
  await page.getByText('Add to map',{exact:true}).click();
  await page.getByRole('button',{name:'Reference existing record',exact:true}).click();
  const reference=page.getByRole('dialog',{name:'Reference existing record'});
  await reference.getByRole('searchbox',{name:'Search authorized records'}).fill('Prepare campaign');
  await reference.getByLabel('Authorized record',{exact:true}).selectOption(ids.actions.campaign);
  await reference.getByRole('button',{name:'Save',exact:true}).click();
  await viewport.getByRole('button',{name:'Action Prepare campaign',exact:true}).waitFor();
  await page.getByRole('button',{name:'Product gateway',exact:true}).click();
  await viewport.getByRole('button',{name:'Portal Delivery gateway',exact:true}).press('Enter');
  await viewport.getByRole('button',{name:'Action Prepare campaign',exact:true}).press('Enter');
  const campaignBefore=await measure(viewport.getByRole('button',{name:'Action Prepare campaign',exact:true}).locator('.force-node-dot'));
  await inspector.getByRole('slider',{name:'Node size',exact:true}).fill('9');
  await page.waitForFunction(()=>document.querySelector('.force-node[aria-pressed="true"]')?.dataset.size==='9');
  await page.waitForTimeout(280);
  const campaignLive=await measure(viewport.getByRole('button',{name:'Action Prepare campaign',exact:true}).locator('.force-node-dot'));
  assert.ok(campaignLive.width>campaignBefore.width+8,'Marker grows immediately while adjusting');
  await until(()=>s.collaboration.portals.scales[ids.actions.campaign]===9,'Record size saves');
  await inspector.getByRole('button',{name:'Jump to source',exact:true}).click();
  await viewport.getByRole('button',{name:'Action Prepare campaign',exact:true}).waitFor();
  await page.getByRole('combobox',{name:'Workspace section'}).selectOption('Administration');
  await page.getByRole('navigation',{name:'Administration sections'}).getByRole('button',{name:'Privacy and data',exact:true}).click();
  await page.getByRole('button',{name:'Check privacy reporting',exact:true}).click();
  await page.getByText(/^Last report /).waitFor();
  const downloaded=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export workspace data',exact:true}).click();
  assert.equal((await downloaded).suggestedFilename(),'decifold-workspace.json');
  await page.getByText('Workspace export downloaded',{exact:true}).waitFor();
  // New features use the same persisted fixture and authorization-aware overview.
  await page.setViewportSize({width:1440,height:960});
  const fixtureContext={actor:'Kevin',id:crypto.randomUUID(),now:'2026-12-05T00:00:00Z'};
  const product=Object.values(s.collaboration.portals.nodes).find(p=>p.title==='Product gateway');
  const operations=portalCommand(s,'portal',{title:'Operations gateway'},{...fixtureContext,id:crypto.randomUUID()});
  const first=act('action',{initiative,title:'Platform deployment contract'});
  const second=act('action',{initiative,title:'Operations rollout checklist'});
  portalCommand(s,'portalPlace',{record:first,portal:product.id},{...fixtureContext,id:crypto.randomUUID()});
  portalCommand(s,'portalPlace',{record:second,portal:operations},{...fixtureContext,id:crypto.randomUUID()});
  act('edge',{kind:'DEPENDS_ON',from:first,to:second});
  await page.reload();
  await chooseWorkspace();
  await viewport.getByRole('button',{name:'Portal Operations gateway',exact:true}).waitFor();
  assert.ok(await viewport.locator('.force-edge[data-kind="CONTAINS"]').count()>=2);
  assert.equal(await viewport.locator('.force-node.portal .force-node-label').first().evaluate(el=>getComputedStyle(el,'::before').content),'none');
  await viewport.locator('.force-edge-label.aggregate-label').click();
  await inspector.getByRole('heading',{name:'Depends on across Portals',exact:true}).waitFor();
  await inspector.getByText('Platform deployment contract',{exact:true}).waitFor();
  await inspector.getByText('Operations rollout checklist',{exact:true}).waitFor();
  const referenceCount=JSON.stringify(s.collaboration.portals.references);
  await inspector.getByRole('button',{name:'Platform deployment contract',exact:true}).click();
  await inspector.getByRole('heading',{name:'Platform deployment contract',exact:true}).waitFor();
  assert.equal(JSON.stringify(s.collaboration.portals.references),referenceCount,'Inspecting an aggregate must not create references');
  await inspector.getByRole('button',{name:'Collapse inspector',exact:true}).click();
  if(!await page.locator('.graph-display').evaluate(el=>el.open))await page.locator('.graph-display > summary').click();
  await page.getByRole('button',{name:'Show dependency connections',exact:true}).click();
  assert.equal(await viewport.locator('.force-edge:not([data-kind="CONTAINS"])').count(),0);
  assert.ok(await viewport.locator('.force-edge[data-kind="CONTAINS"]').count()>=2);
  if(!await page.locator('.graph-display').evaluate(el=>el.open))await page.locator('.graph-display > summary').click();
  await page.getByRole('button',{name:'Show dependency connections',exact:true}).click();
  await page.getByRole('button',{name:'Show organizational connections',exact:true}).click();
  assert.equal(await viewport.locator('.force-edge[data-kind="CONTAINS"]').count(),0);
  assert.ok(await viewport.locator('.force-edge-label.aggregate-label').count()>0);
  await viewport.getByRole('button',{name:'Portal Operations gateway',exact:true}).press('Shift+F10');
  await inspector.getByRole('button',{name:'See connected records',exact:true}).click();
  await inspector.getByRole('heading',{name:'Connected Portals',exact:true}).waitFor();
  if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/portal-connections.png'});
  await inspector.getByRole('button',{name:'Details',exact:true}).click();
  await inspector.getByRole('button',{name:'Teal',exact:true}).click();
  assert.equal(s.collaboration.portals.nodes[operations].color,'teal');
  // Saving refreshes the model and replaces graph DOM; wait for the attached rendered node.
  await page.waitForFunction(()=>{
    const node=document.querySelector('.force-node[aria-label="Portal Operations gateway"]');
    return node&&getComputedStyle(node).getPropertyValue('--entity').trim()==='#00856a';
  });
  assert.equal(await viewport.getByRole('button',{name:'Portal Operations gateway',exact:true}).evaluate(el=>getComputedStyle(el).getPropertyValue('--entity').trim()),'#00856a');
  assert.equal(await inspector.getByRole('button',{name:'Teal',exact:true}).getAttribute('aria-pressed'),'true');
  await inspector.getByRole('button',{name:'Manage Portal',exact:true}).click();
  const manage=page.getByRole('dialog',{name:'Manage Portal'});
  await manage.getByLabel('Portal name').fill('Operations hub');
  await manage.getByRole('button',{name:'Save Portal',exact:true}).click();
  assert.equal(s.collaboration.portals.nodes[operations].title,'Operations hub');
  await inspector.getByRole('heading',{name:'Operations hub',exact:true}).waitFor();
  await inspector.getByRole('button',{name:'Manage Portal',exact:true}).click();
  await page.getByRole('dialog',{name:'Manage Portal'}).getByLabel('Portal name').fill('Operations gateway');
  await page.getByRole('dialog',{name:'Manage Portal'}).getByRole('button',{name:'Save Portal',exact:true}).click();
  assert.equal(s.collaboration.portals.nodes[operations].title,'Operations gateway');
  await inspector.getByRole('button',{name:'Pin position',exact:true}).click();
  assert.ok((await viewport.getByRole('button',{name:'Portal Operations gateway',exact:true}).getAttribute('class')).includes('pinned'));
  assert.equal(await viewport.getByRole('button',{name:'Portal Operations gateway',exact:true}).locator('.force-node-dot')
    .evaluate(el=>getComputedStyle(el,'::after').content),'none','Pinned Portals no longer show a floating dot');
  await inspector.getByRole('button',{name:'Unpin position',exact:true}).waitFor();
  await page.reload();
  await chooseWorkspace();
  assert.ok((await viewport.getByRole('button',{name:'Portal Operations gateway',exact:true}).getAttribute('class')).includes('pinned'));
  assert.equal(await viewport.getByRole('button',{name:'Portal Operations gateway',exact:true}).evaluate(el=>getComputedStyle(el).getPropertyValue('--entity').trim()),'#00856a','Portal color persists after reload');
  assert.equal(await viewport.getByRole('button',{name:'Portal Delivery gateway',exact:true}).count(),0);
  await viewport.getByRole('button',{name:'Portal Operations gateway',exact:true}).press('p');
  assert.equal((await viewport.getByRole('button',{name:'Portal Operations gateway',exact:true}).getAttribute('class')).includes('pinned'),false);
  await page.getByRole('button',{name:'Inspect records',exact:true}).click();
  await page.getByRole('searchbox',{name:'Find a record on the map'}).fill('Launch on February 1');
  await page.locator('.record-picker').getByRole('button',{name:'Launch on February 1',exact:true}).first().click();
  await inspector.getByRole('button',{name:'Set review date',exact:true}).click();
  const reviewDialog=page.getByRole('dialog',{name:'Set review date',exact:true});
  // Keep the review in the future regardless of when this regression runs.
  const reviewDay=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  await reviewDialog.getByLabel('Review date',{exact:true}).fill(reviewDay);
  await reviewDialog.getByLabel('Responsible person',{exact:true}).selectOption('Kevin');
  await reviewDialog.getByRole('button',{name:'Save review date',exact:true}).click();
  assert.equal(s.decisions[ids.decisions.launch].review.due,reviewDay);
  await inspector.getByText(`Review on · ${reviewDay}`,{exact:true}).waitFor();
  assert.equal(enqueueDecisionReviews(s,`${reviewDay}T00:00:00Z`),1);
  assert.equal(enqueueDecisionReviews(s,`${reviewDay}T01:00:00Z`),0);
  await page.getByRole('button',{name:/^Inbox/}).click();
  await page.getByRole('heading',{name:'Inbox',exact:true}).waitFor();
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.getByRole('heading',{name:'Your queue',exact:true}).waitFor();
  await page.locator('.inbox-view h3').filter({hasText:'Actions to reassess'}).waitFor();
  assert.ok(Number(await page.locator('.workspace-nav .nav-count').textContent())>0,'Navigation shows the waiting count');
  const history=page.locator('details.notifications');
  if(!await history.evaluate(el=>el.open))await history.locator('summary').click();
  const reminder=page.locator('.row').filter({hasText:'decision review due'});
  assert.equal(await reminder.count(),1);
  await reminder.getByRole('button',{name:'Open',exact:true}).click();
  await page.getByRole('heading',{name:'Decisions',exact:true}).waitFor();
  await page.getByRole('heading',{name:'Launch on February 1',exact:true}).waitFor();
  await page.getByRole('button',{name:'Mark reviewed',exact:true}).click();
  assert.equal(s.decisions[ids.decisions.launch].review.due,null);
  await page.getByRole('button',{name:'Decision map',exact:true}).click();
  if(!await page.locator('.graph-display').evaluate(el=>el.open))await page.locator('.graph-display > summary').click();
  if(await page.getByRole('button',{name:'Show organizational connections',exact:true}).getAttribute('aria-pressed')==='false')await page.getByRole('button',{name:'Show organizational connections',exact:true}).click();
  await page.getByRole('button',{name:'Fit graph',exact:true}).click();
  if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/organization-map.png',fullPage:true});
  // Workspace exits must clear pending writes and private directory/filter state.
  await page.getByRole('button',{name:'Inspect records',exact:true}).click();
  await page.getByRole('searchbox',{name:'Find a record on the map'}).fill('Launch on February 1');
  await page.locator('.record-picker').getByRole('button',{name:'Launch on February 1',exact:true}).first().click();
  const sizeBeforeExit=sizeWrites.length;
  await inspector.getByRole('slider',{name:'Node size',exact:true}).evaluate(input=>{
    input.value='7';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));
    document.querySelector('button.switch-workspace').click();
  });
  await page.getByRole('heading',{name:'Workspaces',exact:true}).waitFor();
  await page.waitForTimeout(650);
  assert.equal(sizeWrites.length,sizeBeforeExit,'Leaving a workspace cancels its delayed node-size write');
  await page.getByRole('button',{name:s.title,exact:true}).click();
  await page.getByRole('button',{name:'Decisions',exact:true}).click();
  await page.locator('.register-options > summary').click();
  await page.getByRole('group',{name:'Filter decisions by status'}).getByRole('button',{name:/^Active /}).click();
  await page.getByRole('button',{name:'Administration',exact:true}).click();
  const adminNav=page.getByRole('navigation',{name:'Administration sections'});
  assert.deepEqual(await adminNav.getByRole('button').allTextContents(),
    ['Members','Roles and permissions','Portal access','Governance','Records','Audit history','Privacy and data']);
  await page.getByRole('button',{name:'Add people',exact:true}).click();
  await page.getByRole('textbox',{name:'Find a Jira user'}).fill('Directory');
  await page.locator('.member-editor').getByRole('button',{name:'Search',exact:true}).click();
  const duplicates=page.getByRole('button',{name:'Directory fixture person',exact:true});
  await duplicates.nth(1).waitFor();
  assert.equal(await duplicates.first().isEnabled(),false);
  assert.equal(await duplicates.nth(1).isEnabled(),false);
  await page.getByRole('combobox',{name:'Search people by'}).selectOption('accountId');
  await page.getByRole('textbox',{name:'Find a Jira user'}).fill('directory-fixture');
  await page.locator('.member-editor').getByRole('button',{name:'Search',exact:true}).click();
  await page.getByRole('button',{name:'Directory fixture person',exact:true}).waitFor();
  await page.getByRole('textbox',{name:'Find a Jira user'}).fill('other@example.invalid');
  assert.equal(await page.getByRole('button',{name:'Directory fixture person',exact:true}).count(),0);

  if(process.env.DECIFOLD_CAPTURE_DIR){
    await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/settings.png',fullPage:true});
  }
  await page.getByRole('button',{name:'Switch workspace',exact:true}).click();
  await page.getByRole('button',{name:s.title,exact:true}).click();
  const directory=page.getByRole('textbox',{name:'Find a Jira user'});
  assert.ok(!await directory.count()||await directory.inputValue()==='','Directory queries must not survive workspace exit');
  assert.equal(await page.getByRole('button',{name:'Directory fixture person',exact:true}).count(),0,'Directory results must not survive workspace exit');
  await page.getByRole('button',{name:'Decisions',exact:true}).click();
  await page.locator('.register-options > summary').click();
  assert.equal(await page.getByRole('group',{name:'Filter decisions by status'}).getByRole('button',{name:'All',exact:true}).getAttribute('aria-pressed'),'true','Workspace decision filters reset');
  // SET-01: personal preferences are applied live, persisted per person, and reset.
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  assert.deepEqual(await page.getByRole('navigation',{name:'Settings sections'}).getByRole('button').allTextContents(),['Appearance','Map preferences']);
  await page.emulateMedia({colorScheme:'dark'});
  await page.getByRole('group',{name:'Theme'}).getByRole('button',{name:'Light',exact:true}).click();
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(255, 255, 255)','Light theme uses a pure white base');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).color),'rgb(17, 17, 20)','Light theme uses near-black text');
  await page.getByRole('group',{name:'Theme'}).getByRole('button',{name:'System',exact:true}).click();
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(16, 16, 18)','System follows a dark device');
  await page.emulateMedia({colorScheme:'light'});
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(255, 255, 255)','System follows a light device');
  await page.getByRole('group',{name:'Theme'}).getByRole('button',{name:'Dark',exact:true}).click();
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'dark');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(16, 16, 18)','Dark theme uses a matte near-black base');
  await page.getByRole('slider',{name:'Text size',exact:true}).fill('16');
  await page.getByRole('group',{name:'Interface density'}).getByRole('button',{name:'Compact',exact:true}).click();
  await page.getByRole('switch',{name:'Reduce motion',exact:true}).check();
  await until(()=>preferenceStore.get('Kevin')?.theme==='dark'&&preferenceStore.get('Kevin')?.fontSize===16&&preferenceStore.get('Kevin')?.density==='compact'&&preferenceStore.get('Kevin')?.motion==='reduce','Appearance preferences save');
  assert.equal(await page.evaluate(()=>document.documentElement.style.getPropertyValue('--text-scale')),String(16/14));
  if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/settings-dark.png',fullPage:true});
  await page.getByRole('navigation',{name:'Settings sections'}).getByRole('button',{name:'Map preferences',exact:true}).click();
  await page.getByRole('switch',{name:'Show relationship labels',exact:true}).uncheck();
  await page.getByRole('switch',{name:'Show dot grid',exact:true}).uncheck();
  await page.getByRole('radio',{name:'Cool blue',exact:true}).click();
  await page.getByRole('slider',{name:'Default node size',exact:true}).fill('3');
  await page.getByRole('combobox',{name:'Default zoom',exact:true}).selectOption('75');
  await page.getByRole('combobox',{name:'Default Portal',exact:true}).selectOption({label:'Organization/Product gateway'});
  await until(()=>{const p=preferenceStore.get('Kevin');return p&&!p.map.labels&&!p.map.grid&&p.map.background==='cool'&&p.map.nodeScale===3&&p.map.zoom===75&&p.entry[s.id]===product.id;},'Map preferences save');
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.grid),'off');
  await page.getByRole('button',{name:'Switch workspace',exact:true}).click();
  await page.getByRole('button',{name:s.title,exact:true}).click();
  await page.getByRole('button',{name:'Decision map',exact:true}).click();
  await page.locator('.portal-breadcrumb').getByRole('button',{name:'Product gateway',exact:true}).waitFor();
  assert.equal(await viewport.locator('.force-edge-label:not([hidden])').count(),0,'Relationship labels follow the personal preference');
  assert.equal(await viewport.evaluate(el=>getComputedStyle(el).backgroundImage),'none');
  if(process.env.DECIFOLD_CAPTURE_DIR){
    await page.locator('.portal-breadcrumb').getByRole('button',{name:'Organization',exact:true}).click();
    await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/map-dark.png'});
    await page.getByRole('button',{name:'Decisions',exact:true}).click();
    await page.getByRole('button',{name:'Launch on February 1',exact:true}).first().click();
    await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/decisions-dark.png'});
  }
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('button',{name:'Reset to defaults',exact:true}).click();
  await page.getByRole('button',{name:'Confirm reset',exact:true}).click();
  await until(()=>!preferenceStore.has('Kevin'),'Preferences reset');
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),undefined);
  // SET-01: administrators assign a preset, narrow Portal access and preview effective access.
  await page.getByRole('button',{name:'Administration',exact:true}).click();
  await page.getByRole('searchbox',{name:'Search existing members',exact:true}).fill('Sarah');
  await page.locator('.member-list').getByRole('listitem').filter({hasText:'Sarah Nguyen'}).click();
  const editor=page.locator('.member-editor');
  await editor.getByRole('radio',{name:/Contributor/}).check();
  await editor.getByRole('group',{name:'Access scope'}).getByRole('button',{name:'Selected Portals only',exact:true}).click();
  await editor.getByRole('checkbox',{name:'Grant access to Product gateway',exact:true}).check();
  await editor.locator('.access-chip',{hasText:'Explicit · Can edit'}).first().waitFor();
  await editor.getByText('Inherited from Product gateway').first().waitFor();
  assert.equal(await editor.getByRole('checkbox',{name:'Publish decision versions',exact:true}).isChecked(),false);
  await editor.getByRole('checkbox',{name:'Create and remove relationships',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-capability="canvas.relationships"]')?.checked===false);
  await editor.getByText('Changed from preset').first().waitFor();
  await editor.getByRole('combobox',{name:'Entry Portal',exact:true}).selectOption({label:'Product gateway'});
  await editor.getByRole('textbox',{name:'Reason for the change',exact:true}).fill('Limit to product work');
  if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/administration-member.png',fullPage:true});
  await editor.getByRole('button',{name:'Save access',exact:true}).click();
  await until(()=>s.collaboration.access?.Sarah?.scope==='portals','Member access saves');
  assert.equal(s.collaboration.access.Sarah.preset,'contributor');
  assert.equal(s.collaboration.access.Sarah.entry,product.id);
  assert.equal(s.collaboration.access.Sarah.capabilities.includes('canvas.relationships'),false);
  await page.getByRole('navigation',{name:'Administration sections'}).getByRole('button',{name:'Roles and permissions',exact:true}).click();
  await page.getByRole('table').getByRole('columnheader',{name:'Contributor',exact:true}).waitFor();
  await page.getByRole('navigation',{name:'Administration sections'}).getByRole('button',{name:'Portal access',exact:true}).click();
  await page.locator('.portal-tree').getByRole('button',{name:'Product gateway',exact:true}).click();
  await page.locator('.portal-detail').getByText('Explicit · Can edit').waitFor();
  if(process.env.DECIFOLD_CAPTURE_DIR)for(const width of [1440,768,390]){
    await page.setViewportSize({width,height:900});
    await page.waitForTimeout(200);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Administration overflows at ${width}px`);
    await page.screenshot({path:`${process.env.DECIFOLD_CAPTURE_DIR}/administration-${width}.png`,fullPage:width===390});
  }
  await page.setViewportSize({width:1440,height:960});
  // The restricted member opens in the entry Portal and never sees the organization canvas or hidden records.
  actor='Sarah';
  await page.reload();
  await chooseWorkspace();
  await page.locator('.portal-breadcrumb').getByRole('button',{name:'Product gateway',exact:true}).waitFor();
  assert.equal(await page.locator('.portal-breadcrumb').getByRole('button',{name:'Organization',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Administration',exact:true}).count(),0,'Administration is for administrators only');
  await page.getByRole('button',{name:'Search workspace',exact:true}).click();
  await page.getByRole('searchbox',{name:'Search records or commands'}).fill('Operations rollout');
  await page.getByText('No matching records or sections.').waitFor();
  await page.getByRole('button',{name:'Close search',exact:true}).click();
  await page.getByRole('dialog',{name:'Search workspace'}).waitFor({state:'hidden'});
  assert.equal(await page.getByRole('combobox',{name:'Workspace section'}).locator('option',{hasText:'Administration'}).count(),0);
  actor='Kevin';
  await page.reload();
  await chooseWorkspace();
  await page.getByRole('heading',{name:'Decision map',exact:true}).waitFor();
  // Decision Checks are edited on the initiative page, including by non-admin initiative maintainers.
  const openInitiative=async()=>{
    await page.getByRole('button',{name:'Search workspace',exact:true}).click();
    await page.getByRole('searchbox',{name:'Search records or commands'}).fill('Product Launch');
    await page.locator('.command-option').filter({has:page.getByText('Product Launch',{exact:true})}).filter({hasText:'Initiative'}).first().click();
    await inspector.getByRole('heading',{name:'Product Launch',exact:true}).waitFor();
    return inspector.locator('.inspector-section').filter({has:page.getByRole('heading',{name:'Decision Checks',exact:true})});
  };
  let checks=await openInitiative();
  await checks.getByRole('button',{name:'New Decision Check',exact:true}).click();
  const checkDialog=page.getByRole('dialog',{name:'New Decision Check'});
  await checkDialog.getByRole('combobox',{name:'Rule type'}).selectOption('REVIEWER_MIN');
  await checkDialog.getByLabel('Limit or reviewer count').fill('2');
  await checkDialog.getByRole('combobox',{name:'Severity'}).selectOption('ADVISORY');
  await checkDialog.getByLabel('Reason').fill('Launch decisions need two reviewers');
  await checkDialog.getByRole('button',{name:'Save rule',exact:true}).click();
  await until(()=>Object.values(s.collaboration.rules).some(rule=>rule.initiative===initiative&&rule.rule.kind==='REVIEWER_MIN'&&rule.rule.count===2),'Initiative Decision Check saves');
  checks=await openInitiative();
  await checks.locator('.check-text').getByText('At least 2 independent reviewers',{exact:true}).waitFor();
  if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/initiative-checks.png'});
  act('initiativeGovernance',{id:initiative,editors:['Maya'],maintainers:['Maya'],reviewers:[],minimum:1,reason:'Maya maintains launch policy'});
  actor='Maya';
  await page.reload();
  await chooseWorkspace();
  await page.getByRole('heading',{name:'Decision map',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Administration',exact:true}).count(),0);
  checks=await openInitiative();
  await checks.getByRole('button',{name:'Edit check: At least 2 independent reviewers',exact:true}).click();
  const editDialog=page.getByRole('dialog',{name:/^Edit check:/});
  await editDialog.getByLabel('Limit or reviewer count').fill('3');
  await editDialog.getByLabel('Reason').fill('Three reviewers for launch');
  await editDialog.getByRole('button',{name:'Save rule',exact:true}).click();
  await until(()=>Object.values(s.collaboration.rules).some(rule=>rule.initiative===initiative&&rule.rule.kind==='REVIEWER_MIN'&&rule.rule.count===3),'Maintainer edits the check');
  actor='GraphViewer';
  await page.reload();
  await chooseWorkspace();
  await page.getByRole('heading',{name:'Decision map',exact:true}).waitFor();
  checks=await openInitiative();
  await checks.locator('.check-text').getByText('At least 3 independent reviewers',{exact:true}).waitFor();
  assert.equal(await checks.getByRole('button',{name:'New Decision Check',exact:true}).count(),0,'Viewers read checks without editing');
  actor='Kevin';
  await page.reload();
  await chooseWorkspace();
  await page.getByRole('heading',{name:'Decision map',exact:true}).waitFor();
  // UI-04: real long registers must not push secondary navigation below the viewport.
  for(let index=0;index<150;index++)act('action',{initiative,title:`Operations readiness task ${index+1}`});
  await page.reload();
  await chooseWorkspace();
  await page.getByRole('heading',{name:'Decision map',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'New decision',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(32, 32, 36)','Light primary action is neutral charcoal');
  await page.getByRole('button',{name:'Actions',exact:true}).click();
  for(const [width,height] of [[1440,960],[1280,650]]){
    await page.setViewportSize({width,height});
    const footerBounds=()=>page.locator('.nav-secondary').evaluate(el=>{const r=el.getBoundingClientRect();return {top:r.top,bottom:r.bottom};});
    const before=await footerBounds();
    assert.ok(before.bottom>before.top&&before.top>=0&&before.bottom<=height,`Secondary navigation visible on long list at ${width}px`);
    const scroll=page.locator('.shell');
    assert.ok(await scroll.evaluate(el=>el.scrollHeight>el.clientHeight),'Long register has an independent scroll region');
    await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    assert.deepEqual(await footerBounds(),before,'Settings and Administration stay in place while the register scrolls');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),'Workspace does not grow to fit the long list');
    if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+`/long-actions-${width}.png`});
  }
  for(const width of [1024,390]){
    await page.setViewportSize({width,height:844});
    const mobileNav=page.getByRole('combobox',{name:'Workspace section',exact:true});
    const bounds=await mobileNav.boundingBox();
    assert.ok(bounds&&bounds.y>=0&&bounds.y+bounds.height<=844,'Responsive section navigation stays visible');
    const labels=await mobileNav.locator('option').allTextContents();
    assert.ok(labels.includes('Settings')&&labels.includes('Administration'),'Responsive navigation retains both secondary destinations');
  }
  await page.getByRole('combobox',{name:'Workspace section',exact:true}).selectOption('Settings');
  await page.getByRole('group',{name:'Theme'}).getByRole('button',{name:'Dark',exact:true}).click();
  await until(()=>preferenceStore.get('Kevin')?.theme==='dark','Dark preference saved for neutral controls');
  await page.setViewportSize({width:1440,height:960});
  await page.getByRole('button',{name:'Decision map',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'New decision',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(228, 228, 231)','Dark primary action is neutral off-white');
  await page.getByRole('button',{name:'Actions',exact:true}).click();
  if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/long-actions-dark.png'});
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('group',{name:'Theme'}).getByRole('button',{name:'System',exact:true}).click();
  await until(()=>preferenceStore.get('Kevin')?.theme==='system','Original theme restored');
  // UI-05: filter and direction apply together, using persisted properties only.
  for(const suffix of ['A','B','C']){
    const action=act('action',{initiative,title:'Sort check '+suffix});
    s.actions[action].state=suffix==='B'?'NOT_STARTED':'COMPLETED';
  }
  const sortDecision=act('decision',{initiative,title:'Sort decision A'});
  act('decision',{initiative,title:'Sort decision B'});
  for(const suffix of ['A','B','C'])act('proposal',{decision:sortDecision,title:'Sort proposal '+suffix,rationale:'Sorting fixture',owner:'Kevin',reviewers:[]});
  await page.reload();
  await chooseWorkspace();
  await page.getByRole('heading',{name:'Decision map',exact:true}).waitFor();
  const registerTitles=()=>page.locator('.register .register-title').allTextContents();
  for(const kind of ['Actions','Decisions','Proposals']){
    await page.getByRole('button',{name:kind,exact:true}).click();
    const prefix=kind==='Actions'?'Sort check':kind==='Decisions'?'Sort decision':'Sort proposal';
    await page.getByPlaceholder('Search '+kind.toLowerCase(),{exact:true}).fill(prefix);
    await page.locator('.register-options > summary').click();
    const group=page.getByRole('group',{name:`Filter ${kind.toLowerCase()} by status`});
    await group.getByRole('button',{name:kind==='Actions'?/^Completed /:kind==='Decisions'?/^Draft /:'Draft',exact:kind==='Proposals'}).click();
    await page.getByRole('combobox',{name:`Sort ${kind.toLowerCase()} by`,exact:true}).selectOption('title');
    await page.getByRole('group',{name:`Sort ${kind.toLowerCase()} direction`}).getByRole('button',{name:'Descending',exact:true}).click();
    assert.deepEqual(await registerTitles(),kind==='Actions'?['Sort check C','Sort check A']:kind==='Decisions'?['Sort decision B','Sort decision A']:['Sort proposal C','Sort proposal B','Sort proposal A']);
    await page.getByRole('group',{name:`Sort ${kind.toLowerCase()} direction`}).getByRole('button',{name:'Ascending',exact:true}).click();
    const titles=await registerTitles();assert.equal(titles[0],prefix+' A');
    if(kind==='Actions'){
      await group.getByRole('button',{name:'All',exact:true}).click();
      await page.getByRole('combobox',{name:'Sort actions by',exact:true}).selectOption('completion');
      await page.getByRole('group',{name:'Sort actions direction'}).getByRole('button',{name:'Descending',exact:true}).click();
      assert.deepEqual(await registerTitles(),['Sort check A','Sort check C','Sort check B']);
    }
    if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+`/sort-${kind.toLowerCase()}.png`});
  }
  // Inspect the actual register detail DOM: it must retain Jira layout classes.
  await page.setViewportSize({width:1440,height:960});
  await page.getByRole('button',{name:'Actions',exact:true}).click();
  if(await page.locator('.register-options[open]').count())await page.locator('.register-options > summary').click();
  await page.getByRole('button',{name:'Sort check A',exact:true}).click();
  await page.getByRole('button',{name:'Load Jira projects',exact:true}).click();
  await page.getByRole('button',{name:'More Jira projects',exact:true}).waitFor();
  const jira=page.locator('.record-view .jira-section');
  for(const width of [1440,390]) {
    await page.setViewportSize({width,height:960});
    const rects=await jira.getByRole('button',{name:/^(Link existing issue|Load Jira projects|More Jira projects)$/}).evaluateAll(buttons=>buttons.map(button=>{
      const r=button.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};}));
    assert.equal(rects.length,3);
    for(let index=1;index<rects.length;index++) {
      const a=rects[index-1],b=rects[index];
      assert.ok(Math.max(b.left-a.right,b.top-a.bottom)>=8,'Jira detail buttons must have a visible gap even after class decoration');
    }
    if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+`/jira-detail-gap-${width}.png`,fullPage:true});
  }
  await page.setViewportSize({width:1440,height:960});
  await page.getByRole('button',{name:'Proposals',exact:true}).click();
  if(await page.locator('.register-options[open]').count())await page.locator('.register-options > summary').click();
  await page.getByRole('button',{name:'Sort proposal A',exact:true}).click();
  const diff=page.locator('.record-view td.diff-new').first();await diff.waitFor();
  for(const theme of ['light','dark']) {
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    const tones=await diff.evaluate(cell=>{
      const sample=document.createElement('span');sample.style.color='var(--ink)';sample.style.backgroundColor='var(--wash)';cell.append(sample);
      const a=getComputedStyle(cell),b=getComputedStyle(sample);const value={ink:a.color,expectedInk:b.color,background:a.backgroundColor,expectedBackground:b.backgroundColor};sample.remove();return value;
    });
    assert.equal(tones.ink,tones.expectedInk,'Proposed changes use neutral text');
    assert.equal(tones.background,tones.expectedBackground,'Proposed changes use neutral background');
    if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+`/proposal-neutral-${theme}.png`,fullPage:true});
  }
  // READY-01: Jira issue panel deep links open the record; Rovo users can ask the Decifold agent about a decision.
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'Dark phone layout stays within the viewport');
  if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/proposal-dark-phone.png',fullPage:true});
  await page.setViewportSize({width:1440,height:960});
  assert.equal(await page.getByRole('button',{name:'Ask Decifold',exact:true}).count(),0,'No agent button without Rovo');
  actor='Kevin';
  await page.addInitScript(({workspace,record})=>{window.fixtureDeepLink=`/record/${workspace}/${record}`;window.fixtureRovo=true;},{workspace:s.id,record:ids.decisions.readiness});
  await page.reload();
  await chooseWorkspace();
  await page.getByRole('heading',{name:'Product readiness target',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.fixtureDeepLinkReplaced),'/','The deep link is consumed so later navigation starts clean');
  await page.getByRole('button',{name:'Ask Decifold',exact:true}).click();
  const asked=await page.evaluate(()=>window.fixtureRovoOpened);
  assert.equal(asked.agentKey,'decifold-agent');
  assert.equal(asked.type,'forge');
  assert.match(asked.prompt,/Product readiness target/);
  await page.addInitScript(({workspace})=>{window.fixtureDeepLink=`/record/${workspace}/${'2'.repeat(8)}-2222-4222-8222-${'2'.repeat(12)}`;},{workspace:s.id});
  await page.reload();
  await chooseWorkspace();
  await page.getByText('That record is not available to you.').waitFor();
  s.actions[ids.actions.campaign].jira={linked:true};
  await page.getByRole('button',{name:'Actions',exact:true}).click();
  const refreshActions=page.getByRole('button',{name:'Refresh',exact:true});
  await refreshActions.click();
  await until(()=>jiraReads===1,'A linked action fetches its Jira status');
  await refreshActions.click();
  await until(()=>jiraReads===2,'Explicit refresh on the same tab reloads Jira status');
  delete s.actions[ids.actions.campaign].jira;
  await page.getByRole('button',{name:'Switch workspace',exact:true}).click();
  await page.getByRole('heading',{name:'Workspaces',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Create demo workspace',exact:true}).count(),0);
  await page.getByRole('button',{name:'Create a workspace',exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  console.log('Browser smoke passed with synthetic Forge bridge at desktop and mobile widths.');
} finally {
  await browser.close();
}
