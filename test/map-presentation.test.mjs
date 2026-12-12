import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspace,mutate,preview} from '../src/domain.ts';
import {portalCommand,portalProjection} from '../src/portals.ts';
import {layoutNetwork} from '../src/force-layout.ts';
import {nodeScale,scaleRadius,legacySizeToScale,portalColors} from '../src/portal-map.ts';
const c=actor=>({actor,id:crypto.randomUUID(),now:'2026-12-05T00:00:00Z'});
test('node importance persists ten levels without changing decision content or access',()=>{
 const s=createWorkspace('Organization',c('owner'));
 mutate(s,'member',{account:'editor',role:'editor'},c('owner'));
 mutate(s,'member',{account:'reader',role:'viewer'},c('owner'));
 const initiative=mutate(s,'initiative',{title:'Work'},c('owner'));
 const decision=mutate(s,'decision',{title:'Choice',initiative},c('owner'));
 const before=structuredClone(s.decisions[decision]);
 const proposal=mutate(s,'proposal',{decision,title:'Choice',rationale:'Reviewed intent',owner:'owner',reviewers:['editor']},c('owner'));
 mutate(s,'submit',{proposal},c('owner'));
 const fingerprint=preview(s,proposal).fingerprint;
 for(let scale=1;scale<=10;scale++){
  assert.equal(portalCommand(s,'nodeSize',{record:decision,scale},c('owner')),decision);
  assert.equal(s.collaboration.portals.scales[decision],scale);
 }
 assert.deepEqual(s.decisions[decision],before);
 assert.equal(preview(s,proposal).fingerprint,fingerprint);
 assert.equal(s.proposals[proposal].state,'IN_REVIEW');
 for(const scale of [0,11,2.5,'3',NaN,null])assert.throws(()=>portalCommand(s,'nodeSize',{record:decision,scale},c('owner')),/1 to 10/);
 for(const size of [0,6,2.5,'3'])assert.throws(()=>portalCommand(s,'nodeSize',{record:decision,size},c('owner')),/1 to 10/);
 assert.throws(()=>portalCommand(s,'nodeSize',{record:decision,scale:2},c('reader')),/Permission/);
 for(const record of ['missing','constructor','toString','__proto__'])
  assert.throws(()=>portalCommand(s,'nodeSize',{record,scale:2},c('owner')),/unavailable/);
 s.initiatives[initiative].governance={editors:[],minimum:1};
 assert.throws(()=>portalCommand(s,'nodeSize',{record:decision,scale:2},c('editor')),/edit permission/);
 const secret=portalCommand(s,'portal',{title:'Private',members:[]},c('owner'));
 portalCommand(s,'nodeSize',{record:secret,scale:10},c('owner'));
 assert.throws(()=>portalCommand(s,'nodeSize',{record:secret,scale:2},c('editor')),/unavailable/);
 portalCommand(s,'portalPlace',{record:decision,portal:secret},c('owner'));
 const view=portalProjection(s,'reader');
 assert.equal(view.collaboration.portals.scales[secret],undefined);
 assert.equal(view.collaboration.portals.scales[decision],undefined);
 portalCommand(s,'portalShare',{record:decision,members:['reader']},c('owner'));
 assert.equal(portalProjection(s,'reader').collaboration.portals.scales[decision],10);
});
test('ten marker sizes are ordered and collisions use their actual radius',()=>{
 const rows=Array.from({length:10},(_,i)=>({id:'n'+i,kind:'Decision',size:i+1}));
 const nodes=layoutNetwork(rows,[]);
 const radii=[...nodes.values()].map(n=>n.radius);
 assert.equal(new Set(radii).size,10);
 for(let i=1;i<radii.length;i++)assert.ok(radii[i]>radii[i-1]);
 for(const [i,a] of [...nodes.values()].entries())for(const b of [...nodes.values()].slice(i+1))
  assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>=a.radius+b.radius+12);
});
test('saved 1-5 node sizes migrate to the 1-10 scale without changing marker radius',()=>{
 const legacyRadii=[19,24,29,35,42];
 for(let size=1;size<=5;size++){
  assert.equal(legacySizeToScale(size),size*2);
  assert.equal(scaleRadius(nodeScale({sizes:{a:size}},'a')),legacyRadii[size-1]);
 }
 assert.equal(nodeScale({sizes:{a:3},scales:{a:7}},'a'),7,'A newer scale value takes precedence');
 assert.equal(nodeScale({sizes:{a:9}},'a'),undefined,'Invalid legacy values are ignored');
 assert.equal(nodeScale({scales:{a:11}},'a'),undefined);
 assert.equal(nodeScale({sizes:{},scales:{}},'constructor'),undefined);
 for(let scale=2;scale<=10;scale++)assert.ok(scaleRadius(scale)>scaleRadius(scale-1));
 const s=createWorkspace('Organization',c('owner'));
 const initiative=mutate(s,'initiative',{title:'Work'},c('owner'));
 const decision=mutate(s,'decision',{title:'Choice',initiative},c('owner'));
 // A workspace saved by the previous release keeps its value until someone resizes the record.
 s.collaboration.portals={nodes:{},homes:{},references:{},shares:{},sizes:{[decision]:4}};
 assert.equal(nodeScale(portalProjection(s,'owner').collaboration.portals,decision),8);
 // Older cached clients still send the five-step value; it is stored on the new scale.
 portalCommand(s,'nodeSize',{record:decision,size:2},c('owner'));
 assert.equal(s.collaboration.portals.scales[decision],4);
 assert.equal(Object.hasOwn(s.collaboration.portals.sizes,decision),false);
 portalCommand(s,'nodeSize',{record:decision,scale:9},c('owner'));
 assert.equal(nodeScale(s.collaboration.portals,decision),9);
});
test('curated Portal palette keeps existing color keys and readable contrast',()=>{
 for(const key of ['violet','blue','teal','amber','rose','slate'])assert.ok(Object.hasOwn(portalColors,key));
 const luminance=hex=>{const [r,g,b]=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b;};
 for(const [key,hex] of Object.entries(portalColors))assert.ok(1.05/(luminance(hex)+.05)>=4.5,key+' contrast against white');
 const s=createWorkspace('Organization',c('owner'));
 const portal=portalCommand(s,'portal',{title:'Gateway'},c('owner'));
 portalCommand(s,'portalColor',{record:portal,color:'plum'},c('owner'));
 assert.equal(portalProjection(s,'owner').collaboration.portals.nodes[portal].color,'plum');
});
