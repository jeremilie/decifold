import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readCanvasLayout,writeCanvasLayout} from '../src/canvas-layout.ts';

test('canvas cache preserves automatic coordinates separately from explicit pins',()=>{
 const layout={positions:new Map([['a',{x:42,y:-84}],['b',{x:300,y:100}]]),pins:new Map([['b',{x:300,y:100}]])};
 assert.deepEqual(readCanvasLayout(writeCanvasLayout(layout)),layout);
 assert.equal(readCanvasLayout(writeCanvasLayout(layout)).pins.has('a'),false);
});
test('legacy pin arrays migrate without losing their positions or explicit pin status',()=>{
 const legacy=JSON.stringify([['old',{x:12,y:34}]]);
 const parsed=readCanvasLayout(legacy);
 assert.deepEqual([...parsed.positions],[['old',{x:12,y:34}]]);
 assert.deepEqual([...parsed.pins],[['old',{x:12,y:34}]]);
});
test('canvas cache ignores malformed, oversized or unsupported coordinates and bounds stored entries',()=>{
 for(const raw of [null,'bad json','null','{}','{"version":2,"positions":[["a",{"x":1,"y":2}]]}'])assert.equal(readCanvasLayout(raw).positions.size,0);
 const parsed=readCanvasLayout(JSON.stringify({version:1,positions:[['bad',{x:'3',y:4}],['far',{x:100001,y:0}],['valid',{x:12,y:34,private:'ignored'}]],pins:[]}));
 assert.deepEqual([...parsed.positions],[['valid',{x:12,y:34}]]);
 const many=new Map(Array.from({length:10020},(_,i)=>['node-'+i,{x:i,y:-i}]));
 assert.equal(readCanvasLayout(writeCanvasLayout({positions:many,pins:new Map()})).positions.size,10000);
});
