import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createAdminBackend,locateDesktopText} from '../src/admin-engine.mjs';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5sAAAAASUVORK5CYII=','base64');
const row=(text,x=0,y=0,conf=95)=>['5','1','1','1','1','1',x,y,1,1,conf,text].join('\t');
const sha=b=>createHash('sha256').update(b).digest('hex');
test('portable OCR geometry rejects ambiguous, partial and low-confidence targets',()=>{
 assert.equal(locateDesktopText(row('START'),'START',100,100).state,'unique');
 assert.equal(locateDesktopText(row('RESTART'),'START',100,100).state,'not_found');
 assert.equal(locateDesktopText(row('START',0,0,20),'START',100,100).state,'low_confidence');
 assert.equal(locateDesktopText(row('START')+'\n'+row('START',5),'START',100,100).state,'ambiguous');
 assert.throws(()=>locateDesktopText(row('START',100),'START',100,100));
 assert.deepEqual(locateDesktopText(row('Save')+'\n'+row('as',3),'Save as',100,100).box,{x:0,y:0,width:4,height:1,confidence:95});
});
test('native OCR tools: snapshot binding, denied stale and ambiguous input, no implied outcome',async t=>{
 if(process.platform!=='linux'){t.skip('mock Linux capture');return}
 const root=await mkdtemp(join(tmpdir(),'zp-ocr-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 let text=row('START'),frame=png,clicks=0;
 const b=await createAdminBackend(root,{role:'operator',desktop:true},{runner:async(exe,args)=>({code:0,stderr:'',stdout:exe==='import'?frame:exe==='tesseract'?text:(clicks++,'')})});t.after(()=>b.close());
 const call=async(n,a)=>{const r=await b.execute(n,a);assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text)};
 const result=await call('desktop_ocr_find',{label:'START'});
 assert.equal(result.frameSha256,sha(png));assert.equal(result.state,'unique');
 assert.equal((await b.execute('desktop_ocr_click',{label:'START',expected_frame_sha256:'0'.repeat(64)})).isError,true);
 text=row('START',0,0,30);
 assert.equal((await b.execute('desktop_ocr_click',{label:'START',expected_frame_sha256:sha(png)})).isError,true);
 assert.equal(clicks,0);
 text=row('START');
 const r=await call('desktop_ocr_click',{label:'START',expected_frame_sha256:sha(png)});
 assert.equal(r.code,0);assert.equal(r.postconditionVerified,false);assert.equal(clicks,1);
});
