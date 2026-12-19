import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTutorial} from '../src/workspace-import.ts';
const json=JSON.stringify({format:'decifold-tutorial',version:1,template:'northwind-v1'});
test('tutorial import binds ownership to caller and creates a fresh complete fictional workspace',()=>{
 const a=importTutorial(json,'reader','2026-12-20T00:00:00Z');
 const b=importTutorial(json,'other','2026-12-20T00:00:00Z');
 assert.notEqual(a.id,b.id);assert.equal(a.members.reader,'admin');assert.equal(b.members.reader,undefined);
 assert.ok(Object.keys(a.decisions).length>0);assert.ok(Object.keys(a.versions).length>0);
 assert.equal(a.collaboration.sample.createdBy,'reader');
 assert.ok(Object.values(a.actions).every(row=>!row.jira));
});
test('tutorial importer rejects malformed, oversized, unknown and identity-injecting uploads',()=>{
 for(const input of [null,'{','[]','x'.repeat(4097),JSON.stringify({format:'decifold-tutorial',version:2,template:'northwind-v1'}),JSON.stringify({...JSON.parse(json),members:{attacker:'admin'}})])
  assert.throws(()=>importTutorial(input,'reader','2026-12-20T00:00:00Z'));
});
