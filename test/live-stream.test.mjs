import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import {startLiveView} from '../scripts/live-view.mjs';
test('local stream authenticates and captures only for active subscribers',async t=>{
 const sock=net.createServer();sock.listen(0,'127.0.0.1');await once(sock,'listening');const port=sock.address().port;await new Promise(r=>sock.close(r));
 let captures=0;const png='iVBORw0KGgo=';
 const client={listTools:async()=>({tools:['telemetry','desktop_snapshot'].map(n=>({name:'fixture__'+n,annotations:{readOnlyHint:true,destructiveHint:false}}))}),callTool:async({name})=>{if(name.endsWith('desktop_snapshot')){captures++;return {content:[{type:'image',mimeType:'image/png',data:png}]}}return {content:[{type:'text',text:'{"cpu":1}'}]}}};
 const password='local-fixture-password-123',view=await startLiveView({client,device:'fixture',desktop:true,password,port});t.after(()=>view.close());
 const url='http://127.0.0.1:'+port,headers={Authorization:'Basic '+Buffer.from('viewer:'+password).toString('base64')};
 assert.equal((await fetch(url+'/stream')).status,401);assert.equal(captures,0);
 const ac=new AbortController();t.after(()=>ac.abort());const res=await fetch(url+'/stream',{headers,signal:ac.signal});assert.equal(res.status,200);
 const reader=res.body.getReader();let b='';for(let i=0;i<6;i++){const r=await reader.read();b+=Buffer.from(r.value??[]).toString();if(b.includes(png))break;}
 assert.match(b,/data: /);assert.ok(b.includes(png));assert.ok(captures>0);await reader.cancel();ac.abort();
});
