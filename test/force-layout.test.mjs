import {test} from 'node:test';
import assert from 'node:assert/strict';
import { layoutNetwork, zoomAt } from '../src/force-layout.ts';

test('force layout is stable, handles parallel edges and sizes by unique neighbors', () => {
  const records=['x','b','a','c','d'];
  const edges=[{from:'a',to:'b'},{from:'a',to:'c'},{from:'c',to:'a'},{from:'c',to:'missing'}];
  const nodes=layoutNetwork(records,edges);
  assert.deepEqual(nodes,layoutNetwork([...records].reverse(),[...edges].reverse()));
  assert.equal(nodes.get('a').degree,2);
  assert.equal(nodes.get('c').degree,1);
  assert.equal(nodes.get('d').degree,0);
  assert.ok(nodes.get('a').radius>nodes.get('d').radius);
  assert.ok([...nodes.values()].every(({x,y})=>Number.isFinite(x)&&Number.isFinite(y)));
  assert.ok(new Set([...nodes.values()].map(({y})=>Math.round(y))).size>2);
});

test('zoom keeps the same world point below the pointer and clamps the scale', () => {
  const camera={x:20,y:40,scale:1};
  assert.deepEqual(zoomAt(camera,2,70,100),{x:-30,y:-20,scale:2});
  assert.equal(zoomAt(camera,20,0,0).scale,2.5);
  assert.equal(zoomAt(camera,0,0,0).scale,.18);
});

test('initiative clusters keep their members closer than cross-initiative connections',()=>{
  const records=['a','b','c','d','e','f'].map((id,index)=>({id,group:index<3?'alpha':'beta',kind:index%3===0?'Decision':'Action'}));
  const edges=[{from:'a',to:'b',kind:'IMPLEMENTS'},{from:'a',to:'c',kind:'IMPLEMENTS'},
    {from:'d',to:'e',kind:'IMPLEMENTS'},{from:'d',to:'f',kind:'IMPLEMENTS'},{from:'b',to:'e',kind:'RELATED_TO'}];
  const nodes=layoutNetwork(records,edges);
  const distance=(from,to)=>Math.hypot(nodes.get(from).x-nodes.get(to).x,nodes.get(from).y-nodes.get(to).y);
  assert.ok(distance('a','b')<distance('b','e'));
  assert.ok(distance('d','e')<distance('b','e'));
});

test('a dense initiative leaves room for adjacent marker outlines',()=>{
  const records=Array.from({length:30},(_,i)=>({id:'record-'+i,group:'release',kind:i%3===0?'Decision':'Action'}));
  const edges=records.slice(1).flatMap(record=>records.slice(0,7).map(hub=>({
    from:record.id,to:hub.id,kind:'IMPLEMENTS',
  })));
  const positions=[...layoutNetwork(records,edges).values()];
  positions.forEach((a,i)=>positions.slice(i+1).forEach(b=>{
    assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>=a.radius+b.radius+12);
  }));
});

test('pinned nodes stay fixed while automatic positions clear their marker outlines',()=>{
 const records=Array.from({length:15},(_,i)=>({id:'node-'+i,size:5,kind:'Portal'}));
 const pins=new Map([['node-0',{x:0,y:0}],['node-1',{x:200,y:0}]]);
 const nodes=layoutNetwork(records,[],pins);
 assert.equal(nodes.get('node-0').x,0);assert.equal(nodes.get('node-0').y,0);
 assert.equal(nodes.get('node-1').x,200);assert.equal(nodes.get('node-1').y,0);
 for(const [id,a] of nodes)for(const [other,b] of nodes){
  if(id>=other||pins.has(id)&&pins.has(other))continue;
  assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>=a.radius+b.radius+20-.1);
 }
});

test('remembered unpinned coordinates survive layout changes and new nodes',()=>{
 const remembered=new Map([['a',{x:721,y:-413}],['b',{x:-520,y:380}]]);
 const pins=new Map();
 const nodes=layoutNetwork(['a','b','new'],[{from:'a',to:'new'}],pins,remembered);
 for(const [id,point] of remembered){assert.equal(nodes.get(id).x,point.x);assert.equal(nodes.get(id).y,point.y);}
 assert.equal(pins.size,0,'remembered coordinates do not become explicit pins');
 assert.ok(Number.isFinite(nodes.get('new').x));
 for(const id of ['a','b'])assert.ok(Math.hypot(nodes.get('new').x-nodes.get(id).x,nodes.get('new').y-nodes.get(id).y)>=nodes.get('new').radius+nodes.get(id).radius+23);
});
test('explicit pins override remembered coordinates and reset uses a fresh layout',()=>{
 const saved=new Map([['a',{x:876,y:123}]]);
 const pins=new Map([['a',{x:-456,y:-321}]]);
 const nodes=layoutNetwork(['a','b'],[],pins,saved);
 assert.equal(nodes.get('a').x,-456);assert.equal(nodes.get('a').y,-321);
 assert.notEqual(layoutNetwork(['a','b'],[],new Map(),new Map()).get('a').x,876);
});
