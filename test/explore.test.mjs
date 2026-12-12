import {test} from 'node:test';
import assert from 'node:assert/strict';
import {graphPage,mapNeighborhood} from '../src/explore.ts';
import {verifyCycles} from '../src/domain.ts';

test('organization exploration bounds rendering and preserves focused records across a large inventory',()=>{
  const inventory=Array.from({length:3000},(_,index)=>({id:'item-'+index,kind:'Decision',initiative:'initiative-'+index%24}));
  const page=graphPage(inventory,new Set(['item-2999']),75);
  assert.equal(page.length,75);
  assert.equal(page[0].id,'item-2999');
  assert.equal(graphPage(inventory,new Set(),135).length,135);
  const edges=[
    {from:'delivery',to:'decision',kind:'IMPLEMENTS'},
    {from:'delivery',to:'launch',kind:'BLOCKS'},
    {from:'launch',to:'readout',kind:'RELATED_TO'},
    {from:'decision',to:'prerequisite',kind:'DEPENDS_ON'},
  ];
  assert.deepEqual([...mapNeighborhood(edges,['decision'],'Impact Analysis',false)],['decision','delivery','launch']);
  assert.deepEqual([...mapNeighborhood(edges,['launch'],'Overview',true)],['launch','delivery','readout']);
});
test('dependency cycle checks handle a 12,000-edge chain iteratively',()=>{
  const edges=Array.from({length:12000},(_,index)=>({from:'step-'+index,to:'step-'+(index+1),kind:'DEPENDS_ON'}));
  verifyCycles(edges);
  assert.throws(()=>verifyCycles([...edges,{from:'step-12000',to:'step-0',kind:'DEPENDS_ON'}]),/cycle/);
});

test('impact exploration reaches twelve hops and excludes informational connections',()=>{
  const edges=Array.from({length:14},(_,n)=>({from:'node-'+n,to:'node-'+(n+1),kind:'BLOCKS'}));
  edges.push({from:'node-0',to:'context',kind:'RELATED_TO'});
  const result=mapNeighborhood(edges,['node-0'],'Impact Analysis',false);
  assert.equal(result.has('node-12'),true);
  assert.equal(result.has('node-13'),false);
  assert.equal(result.has('context'),false);
});
