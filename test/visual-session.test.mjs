import test from 'node:test';
import assert from 'node:assert/strict';
import {VisualSession} from '../src/admin-engine.mjs';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
test('visual session shares one overlay and releases after grace',async()=>{
 let starts=0,stops=0,alive=false;
 const s=new VisualSession({grace:30,start:async()=>{starts++;await delay(5);alive=true;return {alive:()=>alive,stop(){alive=false;stops++}}}});
 const [a,b]=await Promise.all([s.acquire('ocr'),s.acquire('click')]);
 assert.equal(starts,1);assert.equal(s.status().operations,2);
 a();a();assert.equal(s.status().operations,1);b();
 await delay(10);assert.equal(s.status().indicatorVisible,true);
 await s.withSession('next',async()=>assert.equal(starts,1));
 await delay(50);assert.equal(stops,1);assert.equal(s.status().active,false);
 s.close();
});
test('failed indicator prevents visual operation and close releases',async()=>{
 let called=false;
 const s=new VisualSession({start:async()=>{throw Error('fixture')}});
 await assert.rejects(s.withSession('ocr',()=>{called=true}),/Visual indicator unavailable/);
 assert.equal(called,false);assert.equal(s.status().operations,0);s.close();
});
test('closing during startup disposes the new indicator',async()=>{
 let stopped=false;const s=new VisualSession({start:async()=>{await delay(10);return {alive:()=>true,stop(){stopped=true}}}});
 const p=s.acquire('click');s.close();await assert.rejects(p);assert.equal(stopped,true);
});
