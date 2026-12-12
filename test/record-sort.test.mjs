import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sortRecords} from '../src/record-sort.ts';

test('record sorting combines with filters without modifying source order',()=>{
 const rows=[{id:'b',title:'Task 10',state:'DONE'},{id:'a',title:'task 2',state:'OPEN'},{id:'c',title:'Task 1',state:'DONE'}];
 const before=structuredClone(rows);
 const complete=rows.filter(row=>row.state==='DONE');
 assert.deepEqual(sortRecords(complete,row=>row.title,'asc').map(r=>r.id),['c','b']);
 assert.deepEqual(sortRecords(complete,row=>row.title,'desc').map(r=>r.id),['b','c']);
 assert.deepEqual(rows,before);
});
test('missing dates remain last in both directions and ties are stable',()=>{
 const rows=[{id:'missing',date:null},{id:'a',date:'2027-01-01'},{id:'b',date:'2027-01-01'},{id:'c',date:'2027-02-01'}];
 assert.deepEqual(sortRecords(rows,r=>r.date,'asc').map(r=>r.id),['a','b','c','missing']);
 assert.deepEqual(sortRecords(rows,r=>r.date,'desc').map(r=>r.id),['c','a','b','missing']);
 assert.deepEqual(sortRecords(rows,r=>null,'desc'),rows);
});
test('numeric completion sorts completed first or last without inventing percentages',()=>{
 const rows=[{id:'open',complete:0},{id:'done',complete:1},{id:'other',complete:0}];
 assert.deepEqual(sortRecords(rows,r=>r.complete,'desc').map(r=>r.id),['done','open','other']);
});
