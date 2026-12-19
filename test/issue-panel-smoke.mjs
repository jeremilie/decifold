// Browser check for the Jira issue context panel with a synthetic Forge bridge and real resolver logic.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { seedLaunch } from './fixtures/launch.mjs';
import { issueSummary } from '../src/assistant.ts';
import { drainReassessment } from '../src/domain.ts';

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.DECIFOLD_PLAYWRIGHT_MODULE || 'playwright');
const {s,ids,review,apply}=seedLaunch();
s.actions[ids.actions.landing].jira={id:'10042'};
review(ids.launch);apply(ids.launch); // Publishing v2 asks the linked work to be reassessed.
for(const version of Object.keys(s.reassessmentWork))drainReassessment(s,version,100); // the scheduled sweep
const deps={store:{list:async()=>({rows:[{id:s.id,title:s.title}]}),load:async()=>({s,revision:1})},names:async id=>`${id} (name)`};
const status=(id,key)=>async ref=>ref===id||ref===key?{id,key,state:'IN_PROGRESS',updated:null}:null;
const scenarios={
  linked:await issueSummary('Kevin','10042',{...deps,issue:status('10042','LAUNCH-7')}),
  unlinked:await issueSummary('Kevin','10050',{...deps,issue:status('10050','LAUNCH-9')}),
  denied:await issueSummary('Kevin','10060',{...deps,issue:async()=>null}),
};
assert.equal(scenarios.linked.links[0].reassessment.length,1,'Fixture publishes a new version that needs reassessment');

const html=await readFile(new URL('../static-issue/index.html',import.meta.url),'utf8');
const css=await readFile(new URL('../static-issue/issue.css',import.meta.url),'utf8');
const bundle=await build({entryPoints:['src/issue-panel.ts'],bundle:true,write:false,format:'esm',
  plugins:[{name:'synthetic-forge-bridge',setup(b) {
    b.onResolve({filter:/^@forge\/bridge$/},()=>({path:'fixture',namespace:'test'}));
    b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:`
      export const invoke = async op => op==='issueContext' ? {ok:true,value:window.fixtureIssue} : {ok:false,message:'unexpected'};
      export const view = {theme:{enable:async()=>undefined}};
      export const router = {navigate:async location=>{if(window.rejectNavigation)throw new Error('Navigation denied');window.fixtureNavigated=location;}};
      export const rovo = {isEnabled:async()=>Boolean(window.fixtureRovo),open:async payload=>{window.fixtureRovoOpened=payload;}};`}));
  }}]});
const browser=await chromium.launch(process.env.DECIFOLD_CHROME?{executablePath:process.env.DECIFOLD_CHROME}:{});
try {
  const errors=[];
  async function open(name,rovo,width=360) {
    const page=await browser.newPage({viewport:{width,height:900}});
    page.on('pageerror',error=>errors.push(String(error)));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.hostname!=='panel.test')return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
      if(url.pathname==='/issue.css')return route.fulfill({contentType:'text/css',body:css});
      if(url.pathname==='/issue.js')return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
      return route.fulfill({status:404});
    });
    await page.addInitScript(({data,rovo})=>{window.fixtureIssue=data;window.fixtureRovo=rovo;},{data:scenarios[name],rovo});
    await page.goto('https://panel.test/');
    return page;
  }
  const linked=await open('linked',true);
  await linked.getByRole('heading',{name:'Launch on February 1',exact:true}).waitFor();
  assert.ok(await linked.getByText('Version').count());
  assert.equal(await linked.locator('.lozenge').first().textContent(),'Active');
  await linked.getByText('Reassess whether this work still matches it.').waitFor();
  await linked.getByText('Kevin (name)').waitFor();
  assert.equal(await linked.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'No horizontal overflow at 360 px');
  if(process.env.DECIFOLD_CAPTURE_DIR)await linked.screenshot({path:process.env.DECIFOLD_CAPTURE_DIR+'/issue-panel-linked.png',fullPage:true});
  await linked.getByRole('button',{name:'Open in decifold',exact:true}).click();
  const target=await linked.evaluate(()=>window.fixtureNavigated);
  assert.deepEqual(target,{target:'module',moduleKey:'decifold',path:`/record/${s.id}/${ids.decisions.launch}`});
  await linked.getByRole('button',{name:'Ask Decifold',exact:true}).click();
  const asked=await linked.evaluate(()=>window.fixtureRovoOpened);
  assert.equal(asked.agentKey,'decifold-agent');
  assert.match(asked.prompt,/LAUNCH-7/);

  await linked.evaluate(()=>{window.rejectNavigation=true;});
  const jump=linked.getByRole('button',{name:'Open in decifold',exact:true});
  await jump.click();
  await linked.getByRole('alert').waitFor();
  await linked.evaluate(()=>{window.rejectNavigation=false;});
  await jump.click();
  assert.equal(await linked.getByRole('alert').count(),0);
  await linked.setViewportSize({width:280,height:640});
  await linked.evaluate(()=>document.querySelector('h2').textContent='LongTitle'.repeat(30));
  assert.ok(await linked.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Long titles wrap in narrow issue panels');

  const noRovo=await open('linked',false);
  await noRovo.getByRole('heading',{name:'Launch on February 1',exact:true}).waitFor();
  assert.equal(await noRovo.getByRole('button',{name:'Ask Decifold',exact:true}).count(),0,'The agent button needs Rovo');

  const unlinked=await open('unlinked',true);
  await unlinked.getByText('LAUNCH-9 isn’t linked to a decision you can access.').waitFor();
  await unlinked.getByRole('button',{name:'Open decifold',exact:true}).click();
  assert.deepEqual(await unlinked.evaluate(()=>window.fixtureNavigated),{target:'module',moduleKey:'decifold'});

  const denied=await open('denied',true);
  await denied.getByText('This Jira issue is unavailable to you.').waitFor();
  assert.equal(await denied.locator('button').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Issue panel smoke passed: linked, reassessment, unlinked, denied, Rovo on and off, deep link.');
} finally {
  await browser.close();
}
