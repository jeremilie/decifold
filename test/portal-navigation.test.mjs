import {test} from 'node:test';
import assert from 'node:assert/strict';
test('slash paths resolve only visible complete Portal ancestry and reject ambiguity',async()=>{
 const {portalPaths,resolvePortalPath}=await import('../src/portal-navigation.ts');
 const nodes={a:{id:'a',title:'Operations'},b:{id:'b',title:'Support handover',parent:'a'},
  c:{id:'c',title:'Design / Research',parent:'b'},hidden:{id:'hidden',title:'Orphan',parent:'restricted'},
  cycle:{id:'cycle',title:'Loop',parent:'cycle'}};
 const paths=portalPaths(nodes);
 assert.deepEqual(paths.map(p=>p.id),['','a','b','c']);
 assert.equal(paths.at(-1).path,'Organization/Operations/Support handover/Design %2F Research');
 assert.equal(resolvePortalPath(nodes,'/organization/operations/support handover/'), 'b');
 assert.equal(resolvePortalPath(nodes,'Operations/Support handover/Design %2F Research'),'c');
 assert.equal(resolvePortalPath(nodes,'Organization'),'');
 assert.equal(resolvePortalPath(nodes,'Organization/Orphan'),undefined);
 assert.equal(resolvePortalPath(nodes,'Organization/%broken'),undefined);
 nodes.duplicate={id:'duplicate',title:'Operations'};
 assert.equal(resolvePortalPath(nodes,'Organization/Operations'),undefined);
});
