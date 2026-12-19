// End-to-end browser check of the optional sample workspace for a single, non-administrator account.
// The real UI talks to the real resolver and domain; only storage and Jira are in-memory fakes.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { authorize } from '../src/domain.ts';
import { normalizePreferences } from '../src/preferences.ts';
import { syntheticResolver } from './fixtures/resolver.mjs';

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.DECIFOLD_PLAYWRIGHT_MODULE || 'playwright');
const judge='judge-account-1';
let stored=null,revision=0,erased=false;
const preferences=new Map();
globalThis.decifoldP0={
  store:{
    workspaceId:id=>id,
    list:async actor=>({rows:stored&&!erased&&Object.hasOwn(stored.members,actor)?[{id:stored.id,title:stored.title}]:[]}),
    createSample:async(_actor,make)=>{if(stored&&!erased)return {id:stored.id,created:false};stored=make();erased=false;revision=0;return {id:stored.id,created:true};},
    load:async(id,actor)=>{if(!stored||erased||id!==stored.id)throw new (await import('../src/domain.ts')).DomainError('Permission denied.');authorize(stored,actor);return {s:structuredClone(stored),revision};},
    save:async(_id,expected,_before,next)=>{assert.equal(expected,revision);stored=structuredClone(next);revision++;},
    auditPage:async()=>({rows:[],nextCursor:null}),
    beginWorkspaceErasure:async(id,actor,confirmation,expected)=>{
      authorize(stored,actor,'admin');
      assert.equal(confirmation,`ERASE ${stored.title}`);assert.equal(expected,revision);erased=true;return {state:'ERASING'};},
    loadPreferences:async actor=>preferences.get(actor),savePreferences:async(actor,value)=>{preferences.set(actor,value);},clearPreferences:async()=>{},
  },
  jira:{needsConsent:()=>false,canCreateWorkspace:async()=>false,memberDisplayName:async()=>'Jordan Judge',verifyMember:async()=>{}},
};
const handle=await syntheticResolver();
const html=await readFile(new URL('../static/index.html',import.meta.url),'utf8');
const css=await readFile(new URL('../static/style.css',import.meta.url),'utf8');
const logo=await readFile(new URL('../static/brand/decifold-symbol.svg',import.meta.url),'utf8');
const bundle=await build({entryPoints:['src/ui.ts'],bundle:true,write:false,format:'esm',
  plugins:[{name:'synthetic-forge-bridge',setup(b) {
    b.onResolve({filter:/^@forge\/bridge$/},()=>({path:'fixture',namespace:'test'}));
    b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:`
      export const invoke = (_, payload) => window.fixtureRpc(payload);
      export const view = {createHistory: async () => ({location:{pathname:'/'},replace(){}})};
      export const rovo = {isEnabled: async () => false, open: async () => {}};
      export const router = {};`}));
  }}]});
const browser=await chromium.launch(process.env.DECIFOLD_CHROME?{executablePath:process.env.DECIFOLD_CHROME}:{});
try {
  const page=await browser.newPage({viewport:{width:1280,height:900}});
  const errors=[];
  page.setDefaultTimeout(8000);
  page.on('pageerror',error=>errors.push(String(error)));
  await page.exposeFunction('fixtureRpc',payload=>handle({context:{accountId:judge},payload}));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='decifold.test')return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/style.css')return route.fulfill({contentType:'text/css',body:css});
    if(url.pathname.startsWith('/brand/'))return route.fulfill({contentType:'image/svg+xml',body:logo});
    if(url.pathname==='/main.js')return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
    return route.fulfill({status:404});
  });
  await page.goto('https://decifold.test/');
  await page.getByRole('heading',{name:'Workspaces',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Open sample workspace'}).count(),0);
  assert.equal(await page.getByRole('heading',{name:'Explore a sample organization'}).count(),0);
  assert.equal(stored,null,'New users have no seeded workspace');
  assert.equal(await page.getByRole('button',{name:/Northwind Outdoor/}).count(),0);
  await page.getByLabel('Workspace JSON file').setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{}')});
  await page.getByRole('button',{name:'Import workspace',exact:true}).click();
  await page.getByRole('alert').waitFor();
  assert.equal(stored,null,'Rejected upload creates no workspace');
  await page.getByLabel('Workspace JSON file').setInputFiles({name:'northwind.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:'decifold-tutorial',version:1,template:'northwind-v1'}))});
  await page.getByRole('button',{name:'Import workspace',exact:true}).click();
  assert.equal(await page.getByRole('region',{name:'Sample workspace'}).count(),0,'No persistent sample banner');
  const openSampleTools=async()=>{
    await page.getByRole('button',{name:'Administration',exact:true}).click();
    await page.getByRole('button',{name:'Records',exact:true}).click();
  };
  await openSampleTools();
  const banner=page.getByRole('region',{name:'Sample workspace'});
  await banner.waitFor();

  await banner.getByText('everyone marked “(sample)” are fictional',{exact:false}).waitFor();
  assert.equal(await banner.locator('.sample-steps li').count(),6);
  if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/sample-guide.png'});
  assert.equal(stored.audit.length,1);
  assert.equal(stored.audit[0].actor,judge);

  // Step 3 and 4: a genuine independent review and publication by the one real person.
  await banner.locator('.sample-steps li').nth(2).getByRole('button',{name:'Open proposal'}).click();
  await page.getByRole('button',{name:'Approve',exact:true}).click();
  await page.getByText('Approved · ready to apply',{exact:true}).waitFor();
  const acknowledge=page.getByRole('checkbox',{name:'I acknowledge the advisory findings'});
  if(await acknowledge.count())await acknowledge.check();
  await page.getByRole('button',{name:'Apply approved change'}).click();
  await page.getByText('Applied · version 3',{exact:true}).waitFor();
  assert.ok(stored.audit.slice(1).length>=2&&stored.audit.slice(1).every(row=>row.actor===judge),'Only the real person’s real actions are audited');
  const published=Object.values(stored.versions).find(version=>version.number===3);
  assert.deepEqual(published.reviewers,[judge]);
  await openSampleTools();
  await banner.locator('.sample-steps li.is-done').nth(1).waitFor();
  assert.deepEqual(await banner.locator('.sample-steps li.is-done strong').allTextContents(),['Review a proposal assigned to you','Publish it and see the ripple effect']);
  await page.getByRole('button',{name:'Hide guide'}).click();
  await page.getByRole('button',{name:'Guided tour · 2 of 4'}).waitFor();

  // Names are labelled; fictional people are never shown as real.
  await page.getByRole('button',{name:'Decisions',exact:true}).click();
  await page.getByRole('button',{name:'Spring campaign budget',exact:true}).click();
  await page.getByText('Priya Nair (sample)').first().waitFor();

  // The person's own proposal waits for an independent reviewer; no approve control appears for its author.
  const mine=await page.evaluate(async budget=>window.fixtureRpc({op:'proposal',workspace:document.querySelector('.workspace-name')?'':'',decision:budget,
    title:'Spring campaign budget',owner:'sample-priya',budget:15000000,currency:'USD',rationale:'Smaller test budget.'}),stored.collaboration.sample.tour.budget);
  assert.equal(mine.ok,false,'Requests without the workspace are refused');
  const proposal=await page.evaluate(async ({workspace,budget})=>window.fixtureRpc({op:'proposal',workspace,decision:budget,
    title:'Spring campaign budget',owner:'sample-priya',budget:15000000,currency:'USD',rationale:'Smaller test budget.'}),{workspace:stored.id,budget:stored.collaboration.sample.tour.budget});
  assert.equal(proposal.ok,true,proposal.message);
  assert.ok(!stored.proposals[proposal.value].reviewers.includes(judge));
  await page.getByRole('button',{name:'Proposals',exact:true}).click();
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.locator('.register-row').filter({hasText:'Spring campaign budget'}).filter({hasText:'Draft'}).first().click();
  await page.getByRole('button',{name:'Submit for review',exact:true}).click();
  await page.getByText('In review',{exact:true}).first().waitFor();
  assert.equal(await page.getByRole('button',{name:'Approve',exact:true}).count(),0,'An author never sees an approve control');

  // Mobile layout stays within the viewport without a persistent sample banner.
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'No horizontal overflow at 390 px');
  if(process.env.DECIFOLD_CAPTURE_DIR)await page.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/sample-mobile.png',fullPage:true});
  await page.setViewportSize({width:1280,height:900});

  // Deleting the sample uses the guarded erasure and returns to the workspace list.
  await openSampleTools();
  await page.getByRole('button',{name:'Delete sample',exact:true}).click();
  await page.getByRole('button',{name:'Members',exact:true}).click();
  await page.getByRole('button',{name:'Records',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Delete sample permanently',exact:true}).count(),0,'Leaving Records cancels deletion confirmation');
  await page.getByRole('button',{name:'Delete sample',exact:true}).click();
  await page.getByRole('button',{name:'Delete sample permanently',exact:true}).click();
  await page.getByText('Sample workspace erasure queued.').waitFor();
  await page.getByRole('heading',{name:'Workspaces',exact:true}).waitFor();
  assert.equal(erased,true);
  assert.deepEqual(errors,[]);
  console.log('Sample smoke passed: single non-admin account, independent review and publication, author gate, labels, deletion.');
} finally {
  await browser.close();
  delete globalThis.decifoldP0;
}
