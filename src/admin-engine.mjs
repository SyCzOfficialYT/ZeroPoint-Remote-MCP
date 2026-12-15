// P062–P072: locally configured administration backend. No shell evaluation.
import {spawn} from 'node:child_process';
import {cpus,totalmem,freemem,loadavg,uptime,platform,arch} from 'node:os';
import {lstat,realpath,open,link,unlink,statfs,readdir,readFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,resolve,isAbsolute} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {createPortableBackend} from './portable-agent.mjs';

const MAX_BINARY=4*1024*1024, CHUNK=48*1024, MAX_OUT=128*1024;
const check=(x,m)=>{if(!x)throw Error(m)};
const digest=b=>createHash('sha256').update(b).digest('hex');
const ok=x=>({content:[{type:'text',text:JSON.stringify(x)}]});
const fail=text=>({isError:true,content:[{type:'text',text}]});
const str=(max=128,pattern)=>({type:'string',minLength:1,maxLength:max,...(pattern?{pattern}:{})});
const integer=(min,max)=>({type:'integer',minimum:min,maximum:max});
const name=str(128,'^[A-Za-z0-9][A-Za-z0-9_.-]*$');
const sha=str(64,'^[a-f0-9]{64}$');
const choice=(...values)=>({type:'string',enum:values});
const descriptor=(name,description,properties={},required=[],readOnlyHint=true)=>({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint,destructiveHint:!readOnlyHint,openWorldHint:false}});
function validate(schema,a){
  check(a&&typeof a==='object'&&!Array.isArray(a),'Invalid arguments');
  check(Object.keys(a).every(k=>Object.hasOwn(schema.properties,k))&&schema.required.every(k=>Object.hasOwn(a,k)),'Unexpected or missing arguments');
  for(const [k,v] of Object.entries(a)){
    const p=schema.properties[k];
    if(p.type==='string')check(typeof v==='string'&&v.length>=(p.minLength??0)&&v.length<=(p.maxLength??65536)&&(!p.pattern||new RegExp(p.pattern).test(v))&&(!p.enum||p.enum.includes(v)),'Invalid '+k);
    else if(p.type==='integer')check(Number.isInteger(v)&&v>=p.minimum&&v<=p.maximum,'Invalid '+k);
    else check(false,'Unsupported schema');
  }
}
function names(values,pattern){
  check(Array.isArray(values)&&values.length<=32&&values.every(x=>typeof x==='string'&&pattern.test(x))&&new Set(values).size===values.length,'Invalid local target allowlist');
  return new Set(values);
}
export function normalizePolicy(p={}){
  check(p&&typeof p==='object'&&!Array.isArray(p),'Invalid local policy');
  check(Object.keys(p).every(k=>['role','diagnostics','profiles','containers','units','desktop','gpu','profileJobs'].includes(k)),'Unknown local policy key');
  const role=p.role??'viewer';
  check(['viewer','operator'].includes(role),'Invalid local role');
  check(p.diagnostics===undefined||typeof p.diagnostics==='boolean','Invalid diagnostics flag');
  check(p.desktop===undefined||typeof p.desktop==='boolean','Invalid desktop flag');
  check(p.gpu===undefined||typeof p.gpu==='boolean','Invalid GPU flag');
  check(p.profileJobs===undefined||typeof p.profileJobs==='boolean','Invalid profile jobs flag');
  const profiles=new Map();
  check(Array.isArray(p.profiles??[])&&(p.profiles??[]).length<=16,'Invalid profiles');
  for(const x of p.profiles??[]){
    check(x&&Object.keys(x).every(k=>['id','executable','args','timeoutMs'].includes(k))&&typeof x.id==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(x.id)&&!profiles.has(x.id),'Invalid profile ID');
    check(typeof x.executable==='string'&&isAbsolute(x.executable)&&!x.executable.includes('\0'),'Absolute executable required');
    check(Array.isArray(x.args)&&x.args.length<=32&&x.args.every(v=>typeof v==='string'&&v.length<=1024&&!v.includes('\0')),'Invalid profile arguments');
    check(x.timeoutMs===undefined||Number.isInteger(x.timeoutMs)&&x.timeoutMs>=1000&&x.timeoutMs<=900000,'Invalid local profile timeout');
    profiles.set(x.id,{executable:x.executable,args:[...x.args],timeoutMs:x.timeoutMs??60000});
  }
  return {role,diagnostics:p.diagnostics===true,desktop:p.desktop===true,gpu:p.gpu===true,profileJobs:p.profileJobs===true,profiles,
    containers:names(p.containers??[],/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
    units:names(p.units??[],/^[A-Za-z0-9][A-Za-z0-9_.@-]{0,119}\.service$/)};
}
export function runFixed(executable,args,{cwd=process.cwd(),desktop=false,timeout=15000,binary=false,signal:abortSignal,onOutput}={}){
  return new Promise((resolve,reject)=>{
    if(abortSignal?.aborted){reject(Error('Command cancelled'));return;}
    const env={PATH:process.env.PATH??'/usr/bin:/bin',LANG:'C.UTF-8'};
    if(process.platform==='win32')env.SystemRoot=process.env.SystemRoot??'C:\\Windows';
    // No pairing tokens, agent config, Docker host override or inherited SSH agent.
    if(desktop)for(const k of ['DISPLAY','XAUTHORITY','HOME'])if(process.env[k])env[k]=process.env[k];
    const child=spawn(executable,args,{shell:false,windowsHide:true,cwd,env,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});
    let reason=null,bytes=0;const out=[],err=[];
    const stop=m=>{reason??=m;if(child.pid){try{if(process.platform!=='win32')process.kill(-child.pid,'SIGKILL');else child.kill('SIGKILL');}catch{}}};
    const timer=setTimeout(()=>stop('Command timeout; inspect state before retrying'),timeout);
    const abort=()=>stop('Command cancelled');
    abortSignal?.addEventListener('abort',abort,{once:true});
    if(abortSignal?.aborted)abort();
    const clean=()=>{clearTimeout(timer);abortSignal?.removeEventListener('abort',abort)};
    const collect=(dest,b,stream)=>{bytes+=b.length;if(bytes>(binary?MAX_BINARY:MAX_OUT))stop('Command output exceeded limit');else {dest.push(b);onOutput?.(b,stream)}};
    child.stdout.on('data',b=>collect(out,b,'stdout'));child.stderr.on('data',b=>collect(err,b,'stderr'));
    child.once('error',()=>{clean();reject(Error('Local executable unavailable'))});
    child.once('close',(code,signal)=>{clean();if(reason){reject(Error(reason));return;}
      resolve({code,signal,stdout:binary?Buffer.concat(out):Buffer.concat(out).toString('utf8'),stderr:Buffer.concat(err).toString('utf8')})});
  });
}
function cpuSnapshot(){let total=0,idle=0;for(const c of cpus()){for(const v of Object.values(c.times))total+=v;idle+=c.times.idle}return {total,idle}}
export async function createAdminBackend(root,rawPolicy={},options={}){
  const policy=normalizePolicy(rawPolicy),operator=policy.role==='operator';
  const base=await createPortableBackend(root,{mode:operator?'write':'readonly',diagnostics:operator&&policy.diagnostics});
  const canonical=await realpath(root);
  const exec=options.runner??runFixed;
  const catalog=new Map(),handlers=new Map();
  const add=(d,fn)=>{catalog.set(d.name,d);handlers.set(d.name,fn)};
  const run=(exe,args,opts={})=>exec(exe,args,{cwd:canonical,...opts});
  const safeName=n=>{check(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(n)&&!/[. ]$/.test(n)&&! /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(n),'Unsafe filename');return join(canonical,n)};
  async function binaryRead(n){
    const p=safeName(n),s=await lstat(p);
    check(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=MAX_BINARY,'Unsupported binary file');
    const f=await open(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{const x=await f.stat();check(x.isFile()&&x.nlink===1&&x.dev===s.dev&&x.ino===s.ino,'File changed');
      const b=Buffer.alloc(MAX_BINARY+1);let i=0;
      while(i<b.length){const r=await f.read(b,i,b.length-i,null);if(!r.bytesRead)break;i+=r.bytesRead}
      check(i<=MAX_BINARY,'File too large');return b.subarray(0,i);
    }finally{await f.close()}
  }
  async function publish(n,b){
    check(b.length<=MAX_BINARY,'File too large');const p=safeName(n);
    const temp=join(canonical,'.zp-'+randomBytes(16).toString('hex')+'.tmp');
    const f=await open(temp,'wx',0o600);
    try{try{await f.writeFile(b);await f.sync()}finally{await f.close()}await link(temp,p)}
    finally{await unlink(temp).catch(()=>{})}
    return {filename:n,bytes:b.length,sha256:digest(b)};
  }
  let previous=cpuSnapshot(),history=[],sampling=false;
  async function sample(){
    if(sampling)return history.at(-1);
    sampling=true;
    try{const now=cpuSnapshot(),delta=now.total-previous.total;
      const cpuPercent=delta>0?Math.max(0,Math.min(100,100*(1-(now.idle-previous.idle)/delta))):null;
      previous=now;let disk=null;
      try{const s=await statfs(canonical);disk={totalBytes:s.blocks*s.bsize,availableBytes:s.bavail*s.bsize}}catch{}
      const item={time:new Date().toISOString(),cpuPercent,cores:cpus().length,memoryTotal:totalmem(),memoryFree:freemem(),load:loadavg(),uptimeSeconds:uptime(),disk};
      history.push(item);if(history.length>120)history.shift();return item;
    }finally{sampling=false}
  }
  await sample();const interval=setInterval(()=>void sample().catch(()=>{}),5000);interval.unref();
  add(descriptor('admin_info','List enabled local administration capabilities and release.',{},[]),()=>({engine:'0.6-rc.1',platform:platform(),arch:arch(),role:policy.role,desktop:policy.desktop,containers:[...policy.containers],units:[...policy.units],profiles:[...policy.profiles.keys()],profileJobs:operator&&policy.profileJobs&&platform()==='linux',scope:'local account, dedicated workspace; no OS privilege granted'}));
  add(descriptor('telemetry','CPU, memory, uptime, load and workspace filesystem metrics.'),()=>history.at(-1));
  add(descriptor('monitor_history','Recent local telemetry samples, nominal five-second interval.',{limit:integer(1,120)}),a=>({samples:history.slice(-(a.limit??30)),intervalMs:5000}));
  if(policy.gpu)add(descriptor('gpu_info','Read AMD Linux DRM GPU telemetry and optional NVIDIA telemetry.'),async()=>{
    const amd=[];let nvidia=null;
    if(platform()==='linux'){
      const cards=await readdir('/sys/class/drm').catch(()=>[]);
      for(const card of cards.filter(x=>/^card[0-9]+$/.test(x)).slice(0,16)){
        const dev='/sys/class/drm/'+card+'/device';
        async function value(file){try{const v=(await readFile(join(dev,file),'utf8')).trim();return /^\d+$/.test(v)?Number(v):null}catch{return null}}
        try{if((await readFile(join(dev,'vendor'),'utf8')).trim()!=='0x1002')continue}catch{continue}
        amd.push({card,utilizationPercent:await value('gpu_busy_percent'),vramUsedBytes:await value('mem_info_vram_used'),vramTotalBytes:await value('mem_info_vram_total')});
      }
    }
    try{const r=await run('nvidia-smi',['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu','--format=csv,noheader,nounits']);if(r.code===0)nvidia=r.stdout}catch{}
    return {amd,nvidia,available:amd.length>0||nvidia!==null};
  });
  if(operator&&policy.profiles.size){
    add(descriptor('command_profiles','List operator-configured fixed command profile IDs.'),()=>({profiles:[...policy.profiles.keys()]}));
    add(descriptor('run_profile','Execute a locally defined fixed executable and argument list. No remote command text.',{profile:name},['profile'],false),a=>{
      const p=policy.profiles.get(a.profile);check(p,'Profile not approved');return run(p.executable,p.args);
    });
  }
  // P073: optional bounded, non-blocking Linux jobs using only locally approved profiles.
  const jobs=new Map();let closed=false;
  const jobView=j=>({id:j.id,profile:j.profile,state:j.state,startedAt:j.startedAt,finishedAt:j.finishedAt,exitCode:j.exitCode,signal:j.signal,error:j.error,bytes:j.bytes});
  if(operator&&policy.profileJobs&&policy.profiles.size&&platform()==='linux'){
    const jobId=str(32,'^[a-f0-9]{32},'Return size and SHA-256 of a bounded file in the dedicated workspace.',{filename:name},['filename']),async a=>{const b=await binaryRead(a.filename);return {filename:a.filename,bytes:b.length,sha256:digest(b)}});
  add(descriptor('download_chunk','Read a verified binary file chunk as base64.',{filename:name,offset:integer(0,MAX_BINARY),expected_sha256:sha},['filename','offset','expected_sha256']),async a=>{
    const b=await binaryRead(a.filename);check(digest(b)===a.expected_sha256,'Revision mismatch');check(a.offset<=b.length,'Offset exceeds file');
    const chunk=b.subarray(a.offset,a.offset+CHUNK);return {base64:chunk.toString('base64'),nextOffset:a.offset+chunk.length,eof:a.offset+chunk.length===b.length};
  });
  // A bounded in-memory transfer, with explicit SHA-256 and atomic create-only publication.
  const uploads=new Map();let buffered=0;
  function expire(){for(const [id,u] of uploads)if(Date.now()-u.touched>120000){buffered-=u.size;uploads.delete(id)}}
  if(operator){
    add(descriptor('copy_file','Copy a verified bounded workspace file to a new name.',{filename:name,destination:name,expected_sha256:sha},['filename','destination','expected_sha256'],false),async a=>{
      const b=await binaryRead(a.filename);check(digest(b)===a.expected_sha256,'Revision mismatch');return publish(a.destination,b);
    });
    add(descriptor('edit_text','Replace exactly one literal text occurrence using a verified file revision.',{path:str(512),find:str(65536),replacement:{type:'string',maxLength:65536},expected_sha256:sha},['path','find','replacement','expected_sha256'],false),async a=>{
      const r=await base.execute('read_multiple_files',{paths:[a.path]});check(!r.isError,'Read failed');
      const [x]=JSON.parse(r.content[0].text);check(x.sha256===a.expected_sha256,'Revision mismatch');
      const pos=x.content.indexOf(a.find);check(pos>=0&&x.content.indexOf(a.find,pos+1)===-1,'Expected exactly one occurrence');
      const out=await base.execute('replace_file',{path:a.path,content:x.content.slice(0,pos)+a.replacement+x.content.slice(pos+a.find.length),expected_sha256:a.expected_sha256});
      check(!out.isError,out.content?.[0]?.text??'Replace failed');return JSON.parse(out.content[0].text);
    });
    add(descriptor('upload_begin','Begin a create-only binary transfer to the dedicated workspace.',{filename:name,bytes:integer(0,MAX_BINARY),sha256:sha},['filename','bytes','sha256'],false),a=>{
      expire();safeName(a.filename);check(uploads.size<2&&buffered+a.bytes<=MAX_BINARY*2,'Transfer capacity reached');
      const id=randomBytes(16).toString('hex');uploads.set(id,{filename:a.filename,size:a.bytes,sha:a.sha256,buffer:Buffer.alloc(a.bytes),offset:0,touched:Date.now()});buffered+=a.bytes;return {id,chunkBytes:CHUNK};
    });
    const idProp=str(32,'^[a-f0-9]{32}$');
    add(descriptor('upload_chunk','Append one ordered base64 chunk to a transfer.',{id:idProp,offset:integer(0,MAX_BINARY),base64:str(65536,'^[A-Za-z0-9+/]+={0,2}$')},['id','offset','base64'],false),a=>{
      expire();const u=uploads.get(a.id);check(u,'Transfer unavailable');check(a.offset===u.offset,'Unexpected offset');
      const b=Buffer.from(a.base64,'base64');check(b.toString('base64')===a.base64&&b.length<=CHUNK&&u.offset+b.length<=u.size,'Invalid chunk');
      b.copy(u.buffer,u.offset);u.offset+=b.length;u.touched=Date.now();return {nextOffset:u.offset};
    });
    add(descriptor('upload_finish','Verify complete binary content and create file without overwrite.',{id:idProp},['id'],false),async a=>{
      expire();const u=uploads.get(a.id);check(u,'Transfer unavailable');check(u.offset===u.size&&digest(u.buffer)===u.sha,'Incomplete transfer or checksum mismatch');
      uploads.delete(a.id);buffered-=u.size;return publish(u.filename,u.buffer);
    });
    add(descriptor('upload_cancel','Discard an unfinished in-memory transfer.',{id:idProp},['id'],false),a=>{const u=uploads.get(a.id);check(u,'Transfer unavailable');uploads.delete(a.id);buffered-=u.size;return {cancelled:true}});
  }
  if(policy.containers.size){
    add(descriptor('docker_status','Inspect state of one locally approved container.',{container:name},['container']),a=>{check(policy.containers.has(a.container),'Container not approved');return run('docker',['inspect','--format','{{json .State}}',a.container])});
    add(descriptor('docker_logs','Read recent logs of an approved container; logs may contain sensitive data.',{container:name,lines:integer(1,200)},['container']),a=>{check(policy.containers.has(a.container),'Container not approved');return run('docker',['logs','--tail',String(a.lines??50),a.container])});
    if(operator)add(descriptor('docker_action','Start, stop or restart an approved container.',{container:name,action:choice('start','stop','restart')},['container','action'],false),a=>{check(policy.containers.has(a.container),'Container not approved');return run('docker',[a.action,a.container])});
  }
  if(policy.units.size){
    add(descriptor('service_status','Read selected properties of an approved systemd service.',{unit:name},['unit']),a=>{check(policy.units.has(a.unit),'Service not approved');return run('systemctl',['show','--no-pager','--property=Id,ActiveState,SubState,MainPID',a.unit])});
    if(operator)add(descriptor('service_action','Start, stop or restart one approved systemd service.',{unit:name,action:choice('start','stop','restart')},['unit','action'],false),a=>{check(policy.units.has(a.unit),'Service not approved');return run('systemctl',['--no-ask-password',a.action,a.unit])});
  }
  if(policy.desktop&&operator&&platform()==='linux'){
    // Visible local X11 session only; no display discovery or permission escalation.
    async function screenshot(){
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');
      const r=await run('import',['-window','root','-resize','1920x1080>','png:-'],{desktop:true,binary:true});
      check(r.code===0&&Buffer.isBuffer(r.stdout)&&r.stdout.length<=MAX_BINARY&&r.stdout.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')),'Capture failed');return r.stdout;
    }
    add(descriptor('desktop_snapshot','View the locally enabled X11 session as an MCP PNG image.'),async()=>({content:[{type:'image',mimeType:'image/png',data:(await screenshot()).toString('base64')}]}));
    add(descriptor('desktop_capture','Capture the locally enabled X11 desktop to a new PNG in the workspace.',{filename:name},['filename'],false),async a=>{
      check(a.filename.endsWith('.png'),'Use PNG filename');return publish(a.filename,await screenshot());
    });
    add(descriptor('desktop_click','Click coordinates on the explicitly enabled local X11 session.',{x:integer(0,16383),y:integer(0,16383),button:integer(1,3)},['x','y'],false),a=>{
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');return run('xdotool',['mousemove',String(a.x),String(a.y),'click',String(a.button??1)],{desktop:true});
    });
    add(descriptor('desktop_move','Move pointer in the explicitly enabled X11 session.',{x:integer(0,16383),y:integer(0,16383)},['x','y'],false),a=>{
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');return run('xdotool',['mousemove',String(a.x),String(a.y)],{desktop:true});
    });
    add(descriptor('desktop_type','Type bounded literal text in the explicitly enabled X11 session.',{text:str(1024)},['text'],false),a=>{
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');return run('xdotool',['type','--clearmodifiers','--',a.text],{desktop:true});
    });
    add(descriptor('desktop_key','Send one supported navigation key to the locally enabled X11 session.',{key:choice('Escape','Return','Tab','Up','Down','Left','Right','Home','End','Page_Up','Page_Down')},['key'],false),a=>{
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');return run('xdotool',['key',a.key],{desktop:true});
    });
  }
  const baseTools=base.tools.filter(t=>t.name!=='portable_info');
  const baseNames=new Set(baseTools.map(t=>t.name));
  let queue=Promise.resolve();
  return {tools:[...baseTools,...catalog.values()],execute(n,a){
    // Serialize extended mutations; never replay a lost response.
    const task=queue.then(async()=>{try{if(baseNames.has(n))return await base.execute(n,a);const d=catalog.get(n);check(d,'Tool unavailable');validate(d.inputSchema,a);const result=await handlers.get(n)(a);return n==='desktop_snapshot'?result:ok(result)}catch(e){return fail(e.code?'Local operation failed: '+e.code:String(e.message))}});
    queue=task.catch(()=>{});return task;
  },close(){closed=true;clearInterval(interval);uploads.clear();for(const j of jobs.values())if(j.state==='running'||j.state==='cancelling')j.controller.abort();base.close()}};
}
);
    const getJob=id=>{const j=jobs.get(id);check(j,'Unknown profile job');return j};
    const active=j=>j.state==='running'||j.state==='cancelling';
    add(descriptor('start_profile_job','Start a locally configured fixed profile without blocking other tool calls. No remote command or arguments.',{profile:name},['profile'],false),a=>{
      check(!closed,'Backend closing');
      const p=policy.profiles.get(a.profile);check(p,'Profile not approved');
      check([...jobs.values()].filter(active).length<2,'Profile job capacity reached');
      if(jobs.size>=8){const ended=[...jobs.values()].find(j=>!active(j));check(ended,'Job history full');jobs.delete(ended.id)}
      const j={id:randomBytes(16).toString('hex'),profile:a.profile,state:'running',startedAt:new Date().toISOString(),finishedAt:null,exitCode:null,signal:null,error:null,bytes:0,chunks:[],controller:new AbortController()};
      jobs.set(j.id,j);
      const onOutput=b=>{if(j.bytes+b.length<=MAX_OUT){j.chunks.push(Buffer.from(b));j.bytes+=b.length}};
      void Promise.resolve().then(()=>run(p.executable,p.args,{timeout:p.timeoutMs,signal:j.controller.signal,onOutput})).then(r=>{
        j.exitCode=r.code;j.signal=r.signal;j.state=r.code===0?'succeeded':'failed';
      }).catch(e=>{j.error=String(e.message).slice(0,512);j.state=j.controller.signal.aborted?'cancelled':j.error.startsWith('Command timeout')?'timed_out':'failed'}).finally(()=>{j.finishedAt=new Date().toISOString()});
      return jobView(j);
    });
    add(descriptor('list_profile_jobs','List bounded local job history and actual process states.'),()=>({jobs:[...jobs.values()].map(jobView),maxRunning:2,maxHistory:8,maxOutputBytes:MAX_OUT}));
    add(descriptor('read_profile_job','Read a bounded byte page of merged job output, with exact base64 and UTF-8 preview.',{id:jobId,offset:integer(0,MAX_OUT)},['id']),a=>{
      const j=getJob(a.id),offset=a.offset??0;check(offset<=j.bytes,'Offset exceeds available output');
      const b=Buffer.concat(j.chunks,j.bytes).subarray(offset,offset+8192);
      return {...jobView(j),nextOffset:offset+b.length,output:b.toString('utf8'),base64:b.toString('base64'),complete:!active(j)&&offset+b.length===j.bytes};
    });
    add(descriptor('cancel_profile_job','Request cancellation of a job started by this agent.',{id:jobId},['id'],false),a=>{
      const j=getJob(a.id);if(j.state==='running'){j.state='cancelling';j.controller.abort()}return jobView(j);
    });
  }
  add(descriptor('binary_info','Return size and SHA-256 of a bounded file in the dedicated workspace.',{filename:name},['filename']),async a=>{const b=await binaryRead(a.filename);return {filename:a.filename,bytes:b.length,sha256:digest(b)}});
  add(descriptor('download_chunk','Read a verified binary file chunk as base64.',{filename:name,offset:integer(0,MAX_BINARY),expected_sha256:sha},['filename','offset','expected_sha256']),async a=>{
    const b=await binaryRead(a.filename);check(digest(b)===a.expected_sha256,'Revision mismatch');check(a.offset<=b.length,'Offset exceeds file');
    const chunk=b.subarray(a.offset,a.offset+CHUNK);return {base64:chunk.toString('base64'),nextOffset:a.offset+chunk.length,eof:a.offset+chunk.length===b.length};
  });
  // A bounded in-memory transfer, with explicit SHA-256 and atomic create-only publication.
  const uploads=new Map();let buffered=0;
  function expire(){for(const [id,u] of uploads)if(Date.now()-u.touched>120000){buffered-=u.size;uploads.delete(id)}}
  if(operator){
    add(descriptor('copy_file','Copy a verified bounded workspace file to a new name.',{filename:name,destination:name,expected_sha256:sha},['filename','destination','expected_sha256'],false),async a=>{
      const b=await binaryRead(a.filename);check(digest(b)===a.expected_sha256,'Revision mismatch');return publish(a.destination,b);
    });
    add(descriptor('edit_text','Replace exactly one literal text occurrence using a verified file revision.',{path:str(512),find:str(65536),replacement:{type:'string',maxLength:65536},expected_sha256:sha},['path','find','replacement','expected_sha256'],false),async a=>{
      const r=await base.execute('read_multiple_files',{paths:[a.path]});check(!r.isError,'Read failed');
      const [x]=JSON.parse(r.content[0].text);check(x.sha256===a.expected_sha256,'Revision mismatch');
      const pos=x.content.indexOf(a.find);check(pos>=0&&x.content.indexOf(a.find,pos+1)===-1,'Expected exactly one occurrence');
      const out=await base.execute('replace_file',{path:a.path,content:x.content.slice(0,pos)+a.replacement+x.content.slice(pos+a.find.length),expected_sha256:a.expected_sha256});
      check(!out.isError,out.content?.[0]?.text??'Replace failed');return JSON.parse(out.content[0].text);
    });
    add(descriptor('upload_begin','Begin a create-only binary transfer to the dedicated workspace.',{filename:name,bytes:integer(0,MAX_BINARY),sha256:sha},['filename','bytes','sha256'],false),a=>{
      expire();safeName(a.filename);check(uploads.size<2&&buffered+a.bytes<=MAX_BINARY*2,'Transfer capacity reached');
      const id=randomBytes(16).toString('hex');uploads.set(id,{filename:a.filename,size:a.bytes,sha:a.sha256,buffer:Buffer.alloc(a.bytes),offset:0,touched:Date.now()});buffered+=a.bytes;return {id,chunkBytes:CHUNK};
    });
    const idProp=str(32,'^[a-f0-9]{32}$');
    add(descriptor('upload_chunk','Append one ordered base64 chunk to a transfer.',{id:idProp,offset:integer(0,MAX_BINARY),base64:str(65536,'^[A-Za-z0-9+/]+={0,2}$')},['id','offset','base64'],false),a=>{
      expire();const u=uploads.get(a.id);check(u,'Transfer unavailable');check(a.offset===u.offset,'Unexpected offset');
      const b=Buffer.from(a.base64,'base64');check(b.toString('base64')===a.base64&&b.length<=CHUNK&&u.offset+b.length<=u.size,'Invalid chunk');
      b.copy(u.buffer,u.offset);u.offset+=b.length;u.touched=Date.now();return {nextOffset:u.offset};
    });
    add(descriptor('upload_finish','Verify complete binary content and create file without overwrite.',{id:idProp},['id'],false),async a=>{
      expire();const u=uploads.get(a.id);check(u,'Transfer unavailable');check(u.offset===u.size&&digest(u.buffer)===u.sha,'Incomplete transfer or checksum mismatch');
      uploads.delete(a.id);buffered-=u.size;return publish(u.filename,u.buffer);
    });
    add(descriptor('upload_cancel','Discard an unfinished in-memory transfer.',{id:idProp},['id'],false),a=>{const u=uploads.get(a.id);check(u,'Transfer unavailable');uploads.delete(a.id);buffered-=u.size;return {cancelled:true}});
  }
  if(policy.containers.size){
    add(descriptor('docker_status','Inspect state of one locally approved container.',{container:name},['container']),a=>{check(policy.containers.has(a.container),'Container not approved');return run('docker',['inspect','--format','{{json .State}}',a.container])});
    add(descriptor('docker_logs','Read recent logs of an approved container; logs may contain sensitive data.',{container:name,lines:integer(1,200)},['container']),a=>{check(policy.containers.has(a.container),'Container not approved');return run('docker',['logs','--tail',String(a.lines??50),a.container])});
    if(operator)add(descriptor('docker_action','Start, stop or restart an approved container.',{container:name,action:choice('start','stop','restart')},['container','action'],false),a=>{check(policy.containers.has(a.container),'Container not approved');return run('docker',[a.action,a.container])});
  }
  if(policy.units.size){
    add(descriptor('service_status','Read selected properties of an approved systemd service.',{unit:name},['unit']),a=>{check(policy.units.has(a.unit),'Service not approved');return run('systemctl',['show','--no-pager','--property=Id,ActiveState,SubState,MainPID',a.unit])});
    if(operator)add(descriptor('service_action','Start, stop or restart one approved systemd service.',{unit:name,action:choice('start','stop','restart')},['unit','action'],false),a=>{check(policy.units.has(a.unit),'Service not approved');return run('systemctl',['--no-ask-password',a.action,a.unit])});
  }
  if(policy.desktop&&operator&&platform()==='linux'){
    // Visible local X11 session only; no display discovery or permission escalation.
    async function screenshot(){
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');
      const r=await run('import',['-window','root','-resize','1920x1080>','png:-'],{desktop:true,binary:true});
      check(r.code===0&&Buffer.isBuffer(r.stdout)&&r.stdout.length<=MAX_BINARY&&r.stdout.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')),'Capture failed');return r.stdout;
    }
    add(descriptor('desktop_snapshot','View the locally enabled X11 session as an MCP PNG image.'),async()=>({content:[{type:'image',mimeType:'image/png',data:(await screenshot()).toString('base64')}]}));
    add(descriptor('desktop_capture','Capture the locally enabled X11 desktop to a new PNG in the workspace.',{filename:name},['filename'],false),async a=>{
      check(a.filename.endsWith('.png'),'Use PNG filename');return publish(a.filename,await screenshot());
    });
    add(descriptor('desktop_click','Click coordinates on the explicitly enabled local X11 session.',{x:integer(0,16383),y:integer(0,16383),button:integer(1,3)},['x','y'],false),a=>{
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');return run('xdotool',['mousemove',String(a.x),String(a.y),'click',String(a.button??1)],{desktop:true});
    });
    add(descriptor('desktop_move','Move pointer in the explicitly enabled X11 session.',{x:integer(0,16383),y:integer(0,16383)},['x','y'],false),a=>{
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');return run('xdotool',['mousemove',String(a.x),String(a.y)],{desktop:true});
    });
    add(descriptor('desktop_type','Type bounded literal text in the explicitly enabled X11 session.',{text:str(1024)},['text'],false),a=>{
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');return run('xdotool',['type','--clearmodifiers','--',a.text],{desktop:true});
    });
    add(descriptor('desktop_key','Send one supported navigation key to the locally enabled X11 session.',{key:choice('Escape','Return','Tab','Up','Down','Left','Right','Home','End','Page_Up','Page_Down')},['key'],false),a=>{
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');return run('xdotool',['key',a.key],{desktop:true});
    });
  }
  const baseTools=base.tools.filter(t=>t.name!=='portable_info');
  const baseNames=new Set(baseTools.map(t=>t.name));
  let queue=Promise.resolve();
  return {tools:[...baseTools,...catalog.values()],execute(n,a){
    // Serialize extended mutations; never replay a lost response.
    const task=queue.then(async()=>{try{if(baseNames.has(n))return await base.execute(n,a);const d=catalog.get(n);check(d,'Tool unavailable');validate(d.inputSchema,a);const result=await handlers.get(n)(a);return n==='desktop_snapshot'?result:ok(result)}catch(e){return fail(e.code?'Local operation failed: '+e.code:String(e.message))}});
    queue=task.catch(()=>{});return task;
  },close(){clearInterval(interval);uploads.clear();base.close()}};
}
