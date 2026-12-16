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

import {createNativeSessions,createProcessBackend} from '../src/process-engine.mjs';
import {createAdminBackend} from '../src/admin-engine.mjs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const get=r=>{assert.notEqual(r.isError,true,r.content?.[0]?.text);return JSON.parse(r.content[0].text)};
async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await delay(20);}throw Error('Timed out');}
test('visual application jobs hold overlay independently of calls, including overlap and cancellation',async t=>{
 const root=await mkdtemp(join(tmpdir(),'zp-visual-jobs-'));
 let held=0,acquired=0;
 const b=createNativeSessions(root,{visualAcquire:async()=>{held++;acquired++;return ()=>{held--}},applicationAdapters:{custom:{executable:process.execPath,args:['{script}'],extension:'.mjs'}}});
 t.after(async()=>{b.close();await rm(root,{recursive:true,force:true})});
 await writeFile(join(root,'fixture.mjs'),'setTimeout(()=>{},600)');
 const a=get(await b.execute('application_script_start',{adapter:'custom',script:'fixture.mjs',timeout_ms:5000}));
 assert.equal(a.visual,true);assert.equal(held,1);
 const n=get(await b.execute('native_job_start',{executable:process.execPath,args:['-e','setTimeout(()=>{},60000)'],visual:true,timeout_ms:5000}));
 assert.equal(n.visual,true);assert.equal(held,2);
 await delay(50);assert.equal(held,2);
 await until(()=>held===1);
 assert.equal(get(await b.execute('native_job_status',{id:a.id})).code,0);
 get(await b.execute('native_job_stop',{id:n.id}));await until(()=>held===0);
 const background=get(await b.execute('application_script_start',{adapter:'custom',script:'fixture.mjs',visual:false}));
 assert.equal(background.visual,true);assert.equal(acquired,3);
 get(await b.execute('native_job_stop',{id:background.id}));
});
test('visual job startup failure prevents launch, spawn failure and timeout release references',async t=>{
 let held=0;const b=createNativeSessions(process.cwd(),{visualAcquire:async()=>{held++;return ()=>held--}});t.after(()=>b.close());
 const bad=get(await b.execute('native_job_start',{executable:join(tmpdir(),'zp-no-such-exe-1234567'),args:[],visual:true,timeout_ms:2000}));
 await until(()=>held===0);
 assert.equal(get(await b.execute('native_job_status',{id:bad.id})).state,'failed');
 const timed=get(await b.execute('native_job_start',{executable:process.execPath,args:['-e','setTimeout(()=>{},60000)'],visual:true,timeout_ms:1000}));
 assert.equal(held,1);await until(()=>held===0);
 assert.equal(get(await b.execute('native_job_status',{id:timed.id})).reason,'timeout');
 const denied=createNativeSessions(process.cwd(),{visualAcquire:async()=>{throw Error('No indicator')}});t.after(()=>denied.close());
 assert.equal((await denied.execute('native_job_start',{executable:process.execPath,args:['-e','throw Error("must not start")'],visual:true})).isError,true);
 assert.equal(get(await denied.execute('native_job_list',{})).length,0);
});
test('workflow leases share overlay with desktop calls and are released separately',async t=>{
 if(!['linux','win32'].includes(process.platform)){t.skip('desktop platform');return;}
 const root=await mkdtemp(join(tmpdir(),'zp-visual-lease-'));
 const b=await createAdminBackend(root,{role:'operator',desktop:true},{runner:async()=>({code:0,stdout:'',stderr:''})});
 t.after(async()=>{await b.close();await rm(root,{recursive:true,force:true})});
 const a=get(await b.execute('visual_session_begin',{duration_ms:5000}));
 const c=get(await b.execute('visual_session_begin',{duration_ms:5000}));
 assert.equal(get(await b.execute('desktop_status',{})).visualSession.operations,2);
 assert.equal((await b.execute('visual_session_end',{id:'0'.repeat(32)})).isError,true);
 get(await b.execute('visual_session_end',{id:a.id}));
 assert.equal(get(await b.execute('desktop_status',{})).visualSession.operations,1);
 get(await b.execute('visual_session_end',{id:c.id}));
 assert.equal(get(await b.execute('desktop_status',{})).visualSession.operations,0);
});

test('passive status and telemetry stay idle while live file access starts the indicator',async t=>{
 if(!['linux','win32'].includes(process.platform)){t.skip('desktop platform');return;}
 const root=await mkdtemp(join(tmpdir(),'zp-all-access-'));
 const b=await createAdminBackend(root,{role:'operator',desktop:true},{runner:async()=>({code:0,stdout:'',stderr:''})});
 t.after(async()=>{await b.close();await rm(root,{recursive:true,force:true})});
 for(const name of ['telemetry','monitor_history','admin_info','desktop_status']){
  get(await b.execute(name,{}));
  const idle=get(await b.execute('desktop_status',{})).visualSession;
  assert.equal(idle.indicatorVisible,false,name);
  assert.equal(idle.operations,0,name);
 }
 await writeFile(join(root,'fixture.txt'),'fixture');
 get(await b.execute('binary_info',{filename:'fixture.txt'}));
 const s=get(await b.execute('desktop_status',{})).visualSession;
 assert.equal(s.indicatorVisible,true);assert.equal(s.mandatory,true);
 assert.equal(s.operations,0);assert.equal(s.mode,'binary_info');
});

test('fixed diagnostic jobs retain the indicator until process termination',async t=>{
 let held=0;const b=createProcessBackend({visualAcquire:async()=>{held++;return ()=>held--}});
 t.after(()=>b.close());
 const j=get(await b.execute('start_process',{profile:'wait'}));
 assert.equal(held,1);
 get(b.execute('terminate_process',{session_id:j.session_id}));
 await until(()=>held===0);
});

import {readFile} from 'node:fs/promises';
import {execFileSync,spawnSync} from 'node:child_process';
const overlaySource=async name=>(await readFile(new URL('../src/admin-engine.mjs',import.meta.url),'utf8'))
 .split('const overlay'+name+'=String.raw'+String.fromCharCode(96))[1].split(String.fromCharCode(96)+';')[0];

test('Qt frame is continuous across four rounded corners, transparent inside and outside',async t=>{
 if(process.platform!=='linux'||spawnSync('pkg-config',['--exists','Qt6Widgets']).status!==0){t.skip('needs Linux Qt6 development files');return;}
 const dir=await mkdtemp(join(tmpdir(),'zp-render-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'render.cpp'),bin=join(dir,'render');
 const source=(await overlaySource('Linux')).split('class Edge:')[0];
 await writeFile(file,source+String.raw`
#include <cmath>
int main(){
 for(auto size:{QSize(800,600),QSize(1920,1080),QSize(1080,1920),QSize(5120,1440),QSize(3840,2160)}){
  int w=size.width(),h=size.height();
  QImage img(size,QImage::Format_ARGB32_Premultiplied);
  img.fill(Qt::transparent);
  QPainter p(&img);paintFrame(p,w,h);p.end();
  double side=qMin(w,h),r=qBound(22.,side*.035,56.),in=.37*qBound(10.,side*.012,24.);
  auto check=[&](double x,double y){
   int a=qAlpha(img.pixel(int(x),int(y)));
   if(a<160){std::cerr<<w<<"x"<<h<<" gap at "<<x<<","<<y<<" alpha="<<a<<std::endl;exit(1);}
  };
  if(qAlpha(img.pixel(w/2,h/2)))return 2;
  for(int dx:{-1,1})for(int dy:{-1,1}){
   if(qAlpha(img.pixel(dx>0?w-1:0,dy>0?h-1:0))>60)return 3;
   for(int i=0;i<=180;i++){
    double a=i*3.141592653589793/360;
    double x=in+r*(1-cos(a)),y=in+r*(1-sin(a));
    check(dx>0?w-x:x,dy>0?h-y:y);
   }
  }
  for(int x=ceil(in+r);x<w-in-r;x++){check(x,in);check(x,h-in);}
  for(int y=ceil(in+r);y<h-in-r;y++){check(in,y);check(w-in,y);}
  if(img.pixelColor(int(in+r),int(in)).red()>=img.pixelColor(int(w-in-r),int(h-in)).red())return 4;
 }
}`);
 const flags=execFileSync('pkg-config',['--cflags','--libs','Qt6Widgets'],{encoding:'utf8'}).trim().split(/\s+/);
 execFileSync('g++',['-std=c++17','-fPIC',file,'-o',bin,...flags],{timeout:60000});
 execFileSync(bin,[],{timeout:30000});
});

test('Windows native overlay compiles and renders ARGB without opening a window',{skip:process.platform!=='win32'},async()=>{
 const code=(await overlaySource('Windows')).split('[ZPEdge]::UsePhysicalPixels()')[0]+String.raw`
$b=[ZPEdge]::RenderFrame(1920,1080)
try {
 if ($b.GetPixel(960,540).A -ne 0 -or $b.GetPixel(0,0).A -gt 60) {throw 'Transparency failed'}
 foreach ($p in @(@(960,4),@(960,1075),@(4,540),@(1915,540),@(15,15),@(1904,15),@(15,1064),@(1904,1064))) {
  if ($b.GetPixel($p[0],$p[1]).A -lt 150) {throw 'Frame gap'}
 }
} finally {$b.Dispose()}
`;
 execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{timeout:30000});
});
