import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspace,mutate,graph} from '../src/domain.ts';
import {portalCommand,portalProjection} from '../src/portals.ts';
import {layoutNetwork} from '../src/force-layout.ts';

test('bounded organization projection and maximum rendered canvas remain finite',()=>{
  const context=()=>({actor:'owner',id:crypto.randomUUID(),now:'2026-12-04T00:00:00Z'});
  const s=createWorkspace('Capacity fixture',context());
  const act=(op,input)=>mutate(s,op,input,context());
  act('member',{account:'reader',role:'viewer'});
  const initiative=act('initiative',{title:'Capacity'});
  const restricted=portalCommand(s,'portal',{title:'Restricted',members:[]},context());
  for(let n=0;n<100;n++){
    const decision=act('decision',{initiative,title:'Decision '+n});
    const action=act('action',{initiative,title:'Action '+n});
    act('edge',{kind:'IMPLEMENTS',from:action,to:decision});
    if(n%2===0){
      portalCommand(s,'portalPlace',{record:decision,portal:restricted},context());
      portalCommand(s,'portalPlace',{record:action,portal:restricted},context());
    }
  }
  const started=performance.now();
  const visible=portalProjection(s,'reader');
  const projectionMs=performance.now()-started;
  assert.equal(Object.keys(visible.actions).length,50);
  assert.equal(Object.keys(visible.decisions).length,50);
  assert.equal(Object.keys(visible.collaboration.portals.nodes).length,0);
  for(const section of ['actions','decisions','collaboration'])
    assert.ok(Buffer.byteLength(JSON.stringify(s[section]))<200*1024);
  const records=Array.from({length:240},(_,n)=>({id:'render-'+n,kind:n%2?'Action':'Decision',group:'team-'+n%8}));
  const edges=records.slice(1).map((record,n)=>({from:records[n].id,to:record.id,kind:'IMPLEMENTS'}));
  const layoutStart=performance.now();
  const positions=layoutNetwork(records,edges);
  const layoutMs=performance.now()-layoutStart;
  assert.equal(positions.size,240);
  assert.ok([...positions.values()].every(position=>Number.isFinite(position.x)&&Number.isFinite(position.y)));
  assert.ok(graph(visible).every(edge=>!s.collaboration.portals.homes[edge.from]&&!s.collaboration.portals.homes[edge.to]));
  console.log(JSON.stringify({capacityFixture:{records:200,renderedNodes:240,projectionMs,layoutMs}}));
});
