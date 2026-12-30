// P058: isolated process lifecycle, fixed diagnostic profiles; no arbitrary shell.
import { spawn, execFile } from 'node:child_process';
import { isAbsolute, join, delimiter, relative, sep } from 'node:path';
import { access, lstat, realpath, readdir } from 'node:fs/promises';
import { constants, lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { platform, arch, uptime, totalmem, freemem } from 'node:os';
const MAX_SESSIONS=8, MAX_RUNNING=2, MAX_OUTPUT=65536, TIMEOUT=30000;
const profiles=Object.freeze({
  diagnostic:"console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch}));",
  interactive:"process.stdin.setEncoding('utf8');process.stdin.on('data',s=>process.stdout.write(s));",
  wait:"setTimeout(()=>console.log('completed'),20000);"
});
const session={type:'string',pattern:'^[a-f0-9-]{36}$'};
const tool=(name,description,properties,required,readOnlyHint)=>({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint,destructiveHint:!readOnlyHint,openWorldHint:false}});
export const tools=[
  tool('process_profiles','List the fixed executable diagnostic profiles. No arbitrary commands or shell.',{},[],true),
  tool('start_process','Start a fixed diagnostic profile inside the isolated container.',{profile:{type:'string',enum:Object.keys(profiles)}},['profile'],false),
  tool('list_sessions','List sessions owned by this process agent.',{},[],true),
  tool('read_process_output','Read bounded output with byte offset; returns nextOffset and completion state.',{session_id:session,offset:{type:'integer',minimum:0,maximum:MAX_OUTPUT}},['session_id'],true),
  tool('interact_with_process','Send text to the fixed interactive echo process; optionally close stdin.',{session_id:session,text:{type:'string',maxLength:4096},close_stdin:{type:'boolean'}},['session_id','text'],false),
  tool('terminate_process','Terminate only a process created by this agent.',{session_id:session},['session_id'],false),
  tool('runtime_info','Show isolated runtime platform, uptime and OS-reported memory (not necessarily container limits).',{},[],true)
];
const ok=x=>({content:[{type:'text',text:JSON.stringify(x)}]});
const fail=x=>({isError:true,content:[{type:'text',text:x}]});
const check=(x,m)=>{if(!x)throw Error(m);};
export function createProcessBackend({visualAcquire=null}={}){
  const sessions=new Map(),catalog=new Map(tools.map(t=>[t.name,t]));
  const view=s=>({session_id:s.id,profile:s.profile,state:s.state,exitCode:s.exitCode,signal:s.signal,bytes:s.output.length,truncated:s.truncated});
  function terminate(s,reason){
    if(s.state!=='running')return;
    s.reason=reason;
    s.child.kill('SIGKILL');
  }
  function start(profile,release=null){
    check(Object.hasOwn(profiles,profile),'Unknown profile');
    check([...sessions.values()].filter(s=>s.state==='running').length<MAX_RUNNING,'Running session limit reached');
    if(sessions.size>=MAX_SESSIONS){
      const ended=[...sessions.values()].find(s=>s.state!=='running');
      check(ended,'Session limit reached');sessions.delete(ended.id);
    }
    const id=randomUUID();
    // Only fixed code; no command arguments from the client, no inherited agent tokens.
    const child=spawn(process.execPath,['-e',profiles[profile]],{shell:false,cwd:process.cwd(),env:{PATH:process.env.PATH||'',...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot||'C:\\Windows'}:{})},stdio:['pipe','pipe','pipe'],windowsHide:true});
    const s={id,profile,child,state:'running',exitCode:null,signal:null,output:Buffer.alloc(0),truncated:false,reason:null,inputBytes:0};
    sessions.set(id,s);
    const timer=setTimeout(()=>terminate(s,'timeout'),TIMEOUT);timer.unref();
    const collect=b=>{
      const remaining=MAX_OUTPUT-s.output.length;
      s.output=Buffer.concat([s.output,b.subarray(0,remaining)]);
      if(b.length>remaining){s.truncated=true;terminate(s,'output_limit');}
    };
    child.stdout.on('data',collect);child.stderr.on('data',collect);
    child.stdin.on('error',()=>{});
    const finishVisual=()=>{const done=release;release=null;done?.();};
    child.on('error',()=>{s.state='failed';clearTimeout(timer);finishVisual();});
    child.on('close',(code,signal)=>{clearTimeout(timer);s.exitCode=code;s.signal=signal;s.state=s.reason|| (code===0?'exited':'failed');finishVisual();});
    return view(s);
  }
  function validate(name,a){
    const t=catalog.get(name);check(t,'Tool unavailable');check(a&&typeof a==='object'&&!Array.isArray(a),'Invalid arguments');
    const schema=t.inputSchema;
    check(Object.keys(a).every(k=>Object.hasOwn(schema.properties,k))&&schema.required.every(k=>Object.hasOwn(a,k)),'Unexpected or missing arguments');
    for(const [k,v] of Object.entries(a)){
      const p=schema.properties[k];
      if(p.type==='string')check(typeof v==='string'&&(!p.maxLength||v.length<=p.maxLength)&&(!p.pattern||new RegExp(p.pattern).test(v))&&(!p.enum||p.enum.includes(v)),'Invalid '+k);
      if(p.type==='integer')check(Number.isInteger(v)&&v>=p.minimum&&v<=p.maximum,'Invalid '+k);
      if(p.type==='boolean')check(typeof v==='boolean','Invalid '+k);
    }
  }
  function execute(name,a){
    try{
      validate(name,a);
      if(name==='process_profiles')return ok({profiles:Object.keys(profiles),timeoutMs:TIMEOUT,maxRunning:MAX_RUNNING,maxOutputBytes:MAX_OUTPUT});
      if(name==='runtime_info')return ok({platform:platform(),arch:arch(),uptimeSeconds:uptime(),osTotalMemory:totalmem(),osFreeMemory:freemem(),scope:'isolated runtime; OS metrics may reflect host'});
      if(name==='start_process'){
        if(!visualAcquire)return ok(start(a.profile));
        return Promise.resolve().then(()=>visualAcquire('diagnostic:'+a.profile)).then(release=>{try{return ok(start(a.profile,release));}catch(e){release();throw e;}}).catch(e=>fail(String(e.message)));
      }
      if(name==='list_sessions')return ok([...sessions.values()].map(view));
      const s=sessions.get(a.session_id);check(s,'Unknown session');
      if(name==='read_process_output'){
        const offset=a.offset??0;check(offset<=s.output.length,'Offset exceeds available output');
        const end=Math.min(offset+8192,s.output.length);
        return ok({...view(s),output:s.output.subarray(offset,end).toString('utf8'),nextOffset:end});
      }
      if(name==='terminate_process'){terminate(s,'terminated');return ok({...view(s),terminationRequested:s.state==='running'});}
      if(name==='interact_with_process'){
        check(s.profile==='interactive'&&s.state==='running'&&!s.child.stdin.destroyed&&!s.child.stdin.writableEnded,'Session does not accept input');
        const size=Buffer.byteLength(a.text);
        check(size<=4096&&s.inputBytes+size<=MAX_OUTPUT,'Input limit reached');
        s.inputBytes+=size;
        if(a.close_stdin)s.child.stdin.end(a.text);else s.child.stdin.write(a.text);
        return ok({acceptedBytes:size,stdinClosed:!!a.close_stdin});
      }
      return fail('Unknown operation');
    }catch(e){return fail(String(e.message));}
  }
  return {tools,execute,close(){for(const s of sessions.values())terminate(s,'shutdown');}};
}


// Native asynchronous jobs and opt-in dedicated shared terminal.
export function createNativeSessions(root,{applicationAdapters={},historyFile=null,visualAcquire=null}={}){
  const jobs=new Map(), cap=1024*1024;
  check(applicationAdapters&&typeof applicationAdapters==='object'&&!Array.isArray(applicationAdapters)&&Object.keys(applicationAdapters).length<=32,'Invalid local application adapter configuration');
  const customAdapters=new Map();
  for(const [name,a] of Object.entries(applicationAdapters)){
    check(/^[a-z][a-z0-9_-]{0,31}$/.test(name)&&!['python','blender','resolve'].includes(name)&&a&&typeof a==='object'&&!Array.isArray(a)&&Object.keys(a).every(k=>['executable','args','extension'].includes(k)),'Invalid custom adapter');
    check(typeof a.executable==='string'&&isAbsolute(a.executable)&&!a.executable.includes('\0')&&Array.isArray(a.args)&&a.args.length<=32&&a.args.every(v=>typeof v==='string'&&v.length<=1024&&!v.includes('\0'))&&a.args.filter(v=>v==='{script}').length===1&&typeof a.extension==='string'&&/^\.[a-zA-Z0-9]{1,12}$/.test(a.extension),'Invalid application executable, script argument or extension');
    customAdapters.set(name,{executable:a.executable,args:[...a.args],extension:a.extension.toLowerCase()});
  }
  const id={type:'string',pattern:'^[a-f0-9-]{36}$'};
  const str=(maxLength=1024)=>({type:'string',maxLength});
  const num=(minimum,maximum)=>({type:'integer',minimum,maximum});
  const name={type:'string',pattern:'^zp-[a-f0-9]{12}$'};
  const catalog=[
    tool('native_job_start','Start a long-running command as the local account, with stdin and up to 24 hours runtime. On a desktop-enabled admin agent, the access indicator remains visible throughout every job.',{executable:str(),args:{type:'array',maxItems:128,items:str(32768)},timeout_ms:num(1000,86400000),cwd:str(),...(visualAcquire?{visual:{type:'boolean'}}:{})},['executable','args'],false),
    tool('native_job_list','List native jobs.',{},[],true),
    tool('native_job_status','Get current state and output offsets of an existing native job.',{id},['id'],true),
    tool('system_process_list','List system processes visible to the local account, including PID and memory where supported. No command arguments or secrets.',{offset:num(0,100000),limit:num(1,200)},[],true),
    tool('system_process_info','Inspect a locally visible process and return a creation identity for safe subsequent termination. No command arguments.',{pid:num(2,2147483647)},['pid'],true),
    tool('system_process_terminate','Terminate one explicitly selected process as the local account. Requires its exact identity from system_process_info; no elevation or automatic process-tree kill.',{pid:num(2,2147483647),identity:str(128),force:{type:'boolean'}},['pid','identity'],false),
    tool('native_capabilities','Detect local application runtimes in PATH and supported standard installation locations.',{},[],true),
    tool('application_script_start','Start an existing workspace script through a detected built-in or locally configured application adapter. Returns a native job ID; requires the application to be installed and its scripting enabled. On a desktop-enabled admin agent, the access indicator remains visible for every application job, including background jobs.',{adapter:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,31}$'},script:str(),timeout_ms:num(1000,86400000),...(visualAcquire?{visual:{type:'boolean'}}:{})},['adapter','script'],false),
    tool('native_job_read','Read output by absolute byte offset; includes base64.',{id,offset:num(0,Number.MAX_SAFE_INTEGER)},['id'],true),
    tool('native_job_write','Write to job stdin or close it.',{id,text:str(262144),eof:{type:'boolean'}},['id','text'],false),
    tool('native_job_stop','Request termination of an agent-owned job.',{id},['id'],false),
    ...(process.platform==='win32'?[]:[
      tool('shared_terminal_open','Open a dedicated tmux session; attach locally with the returned command.',{cwd:str()},[],false),
      tool('shared_terminal_list','List dedicated ZeroPoint tmux sessions.',{},[],true),
      tool('shared_terminal_read','Capture recent terminal output.',{name},['name'],true),
      tool('shared_terminal_send','Send literal text and optionally Enter to a shared terminal.',{name,text:str(4096),enter:{type:'boolean'}},['name','text'],false),
      tool('shared_terminal_close','Close a dedicated shared terminal.',{name},['name'],false)
    ])
  ];
  const byName=new Map(catalog.map(t=>[t.name,t]));
  const env=Object.fromEntries(['PATH','HOME','USER','LOGNAME','SHELL','TERM','TMPDIR','TMP','TEMP','SystemRoot','ComSpec','USERPROFILE','APPDATA','LOCALAPPDATA','PATHEXT','LANG','XDG_RUNTIME_DIR','ProgramFiles','ProgramFiles(x86)','ProgramData','DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','PREFIX'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
  const exec=promisify(execFile);
  async function capabilities(){
    const names=['blender','python','python3','node','ffmpeg','git','rg','tmux','powershell','pwsh','cmd','resolve','fuscript','krita','gimp','magick','adb'];
    const dirs=(env.PATH??'').split(delimiter).filter(isAbsolute);
    const suffix=process.platform==='win32'?['.exe','.cmd','.bat',''] : [''];
    const available={};
    for(const n of names){outer:for(const d of dirs)for(const ext of suffix){
      const p=join(d,n+ext);try{await access(p,constants.X_OK);available[n]=p;break outer;}catch{}
    }}
    const candidates={blender:[],resolve:[],photoshop:[]};
    if(process.platform==='win32'){
      for(const base of [env.ProgramFiles,env['ProgramFiles(x86)']].filter(Boolean)){
        candidates.resolve.push(join(base,'Blackmagic Design','DaVinci Resolve','Resolve.exe'));
        for(const [folder,key,exe] of [['Blender Foundation','blender','blender.exe'],['Adobe','photoshop','Photoshop.exe']]){
          try{for(const d of (await readdir(join(base,folder),{withFileTypes:true})).filter(d=>d.isDirectory()).sort((a,b)=>b.name.localeCompare(a.name,undefined,{numeric:true})))candidates[key].push(join(base,folder,d.name,exe));}catch{}
        }
      }
    }else if(process.platform==='linux'){
      candidates.resolve.push('/opt/resolve/bin/resolve','/opt/resolve/bin/Resolve');
      candidates.blender.push('/usr/bin/blender','/opt/blender/blender');
    }
    for(const [key,paths] of Object.entries(candidates))if(!available[key])for(const p of paths){try{if((await lstat(p)).isFile()){available[key]=p;break;}}catch{}}
    const adapters={python:!!(available.python3||available.python),blender:!!available.blender,resolve:!!available.resolve&&!!(available.python3||available.python)};
    for(const [name,a] of customAdapters){try{await access(a.executable,constants.X_OK);adapters[name]=true;}catch{adapters[name]=false;}}
    return {platform:process.platform,arch:process.arch,executables:available,adapters,discovery:'PATH and selected standard installation locations; absence is not proof of noninstallation',automation:'Application scripts use locally installed runtimes. Resolve requires a running instance and locally enabled scripting.'};
  }
  async function systemProcesses(a){
    let rows=[],source;
    const opts={env,cwd:root,timeout:5000,maxBuffer:4*1024*1024,windowsHide:true};
    if(process.platform==='win32'){
      const ps=join(env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      const code='Get-Process | Select-Object Id,ProcessName,CPU,WorkingSet64 | ConvertTo-Json -Compress';
      const {stdout}=await exec(ps,['-NoProfile','-NonInteractive','-Command',code],opts);
      const data=JSON.parse(stdout||'[]');rows=(Array.isArray(data)?data:[data]).map(p=>({pid:p.Id,name:p.ProcessName,cpuSeconds:p.CPU,memoryBytes:p.WorkingSet64}));source='Get-Process';
    }else{
      let stdout,android=process.platform==='android';
      if(android){({stdout}=await exec('ps',['-A','-o','PID,PPID,RSS,NAME'],opts));}
      else{({stdout}=await exec('ps',['-eo','pid=,ppid=,pcpu=,rss=,comm='],opts));}
      rows=stdout.split(String.fromCharCode(10)).map(line=>line.trim()).map(line=>{
        const x=line.split(/ +/);if(!/^[0-9]+$/.test(x[0]))return null;
        return android?{pid:Number(x[0]),parentPid:Number(x[1]),memoryBytes:Number(x[2])*1024,name:x.slice(3).join(' ')}:{pid:Number(x[0]),parentPid:Number(x[1]),cpuPercent:Number(x[2].replace(',','.')),memoryBytes:Number(x[3])*1024,name:x.slice(4).join(' ')};
      }).filter(Boolean);source=android?'Android ps':'POSIX ps';
    }
    rows.sort((a,b)=>a.pid-b.pid);const offset=a.offset??0,items=rows.slice(offset,offset+(a.limit??100));
    return {source,total:rows.length,offset,nextOffset:offset+items.length<rows.length?offset+items.length:null,processes:items};
  }
  async function processControl(a,terminate=false){
    const opts={env,cwd:root,timeout:5000,maxBuffer:65536,windowsHide:true};
    if(process.platform==='win32'){
      const ps=join(env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      const prefix='$ErrorActionPreference="Stop";$p=Get-Process -Id '+a.pid+';$null=$p.Handle;$id=$p.StartTime.ToUniversalTime().Ticks.ToString();';
      if(terminate){check(a.pid!==process.pid&&a.pid!==process.ppid&&a.force===true&&/^[0-9]+$/.test(a.identity),'Windows termination requires force=true and exact identity; agent and parent are protected');
        const code=prefix+'if($id -ne "'+a.identity+'"){throw "Process identity changed"};$p.Kill();@{pid=$p.Id;identity=$id;terminationRequested=$true}|ConvertTo-Json -Compress';
        return JSON.parse((await exec(ps,['-NoProfile','-NonInteractive','-Command',code],opts)).stdout);}
      return JSON.parse((await exec(ps,['-NoProfile','-NonInteractive','-Command',prefix+'@{pid=$p.Id;name=$p.ProcessName;identity=$id;memoryBytes=$p.WorkingSet64}|ConvertTo-Json -Compress'],opts)).stdout);
    }
    check(['linux','android'].includes(process.platform),'Process identity backend unavailable');
    const proc=pid=>{const raw=readFileSync('/proc/'+pid+'/stat','utf8'),end=raw.lastIndexOf(')'),fields=raw.slice(end+2).trim().split(/ +/);return {pid,name:raw.slice(raw.indexOf('(')+1,end),state:fields[0],parentPid:Number(fields[1]),identity:fields[19]};};
    const info=proc(a.pid);
    if(!terminate)return info;
    check(info.identity===a.identity&&/^[0-9]+$/.test(a.identity),'Process identity changed');
    const protectedPids=new Set([1,process.pid]);let parent=process.ppid;
    while(parent>1&&!protectedPids.has(parent)){protectedPids.add(parent);try{parent=proc(parent).parentPid;}catch{break;}}
    check(!protectedPids.has(a.pid),'Agent and ancestor processes are protected');
    const c=await capabilities(),python=c.executables.python3||c.executables.python;
    check(python,'Python with pidfd support is required for race-safe termination');
    const script=[
      'import os,sys,signal,json',
      'p=int(sys.argv[1]); expected=sys.argv[2]',
      'fd=os.pidfd_open(p)',
      'try:',
      '    with open("/proc/"+str(p)+"/stat") as f: raw=f.read()',
      '    actual=raw[raw.rfind(")")+2:].split()[19]',
      '    if actual != expected: raise RuntimeError("Process identity changed")',
      '    signal.pidfd_send_signal(fd,signal.SIGKILL if sys.argv[3]=="1" else signal.SIGTERM)',
      '    print(json.dumps({"pid":p,"identity":actual,"terminationRequested":True}))',
      'finally: os.close(fd)'
    ].join(String.fromCharCode(10));
    const result=await exec(python,['-I','-c',script,String(a.pid),a.identity,a.force?'1':'0'],opts);
    return JSON.parse(result.stdout);
  }
  const tmux=async args=>(await exec('tmux',['-L','zeropoint','-f','/dev/null',...args],{env,cwd:root,timeout:5000,maxBuffer:256*1024})).stdout;
  let historyError=false,historyWritable=true,saveTimer=null;
  const view=j=>({id:j.id,state:j.state,code:j.code,signal:j.signal,reason:j.reason,firstOffset:j.first,totalBytes:j.total,startedAt:j.startedAt,recovered:j.recovered===true,visual:j.visual===true,historyEnabled:!!historyFile,historyError});
  function persist(){
    if(!historyFile||!historyWritable)return;
    if(saveTimer){clearTimeout(saveTimer);saveTimer=null;}
    const tmp=historyFile+'.'+randomUUID()+'.tmp';
    try{
      const data=JSON.stringify({version:1,jobs:[...jobs.values()].map(j=>({...view(j),output:j.buffer.toString('base64')}))});
      writeFileSync(tmp,data,{flag:'wx',mode:0o600});renameSync(tmp,historyFile);historyError=false;
    }catch{historyError=true;try{unlinkSync(tmp)}catch{}}
  }
  function schedulePersist(){
    if(!historyFile||saveTimer)return;
    saveTimer=setTimeout(persist,250);saveTimer.unref();
  }
  if(historyFile){
    check(typeof historyFile==='string'&&isAbsolute(historyFile),'Absolute private history path required');
    try{
      const st=lstatSync(historyFile);
      check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=16*1024*1024&&(process.platform==='win32'||(st.mode&0o077)===0),'Invalid private native history');
      const data=JSON.parse(readFileSync(historyFile,'utf8'));
      check(data.version===1&&Array.isArray(data.jobs)&&data.jobs.length<=8,'Invalid native history version');
      for(const j of data.jobs){
        check(j&&/^[a-f0-9-]{36}$/.test(j.id)&&!jobs.has(j.id)&&['running','stopping','exited','failed'].includes(j.state)&&Number.isSafeInteger(j.totalBytes)&&Number.isSafeInteger(j.firstOffset)&&j.firstOffset>=0&&j.totalBytes>=j.firstOffset&&typeof j.output==='string'&&j.output.length<=1400000,'Invalid native history record');
        const buffer=Buffer.from(j.output,'base64');check(buffer.length<=cap&&j.totalBytes-j.firstOffset===buffer.length,'Invalid history output size');
        const interrupted=['running','stopping'].includes(j.state);
        jobs.set(j.id,{id:j.id,state:interrupted?'failed':j.state,code:interrupted?null:j.code,signal:interrupted?null:j.signal,reason:interrupted?'agent_restarted':j.reason,first:j.firstOffset,total:j.totalBytes,startedAt:j.startedAt,buffer,recovered:true,input:0});
      }
    }catch(e){if(e.code!=='ENOENT'){jobs.clear();historyError=true;historyWritable=false;}}
  }
  const active=j=>j.state==='running'||j.state==='stopping';
  function stop(j,reason){
    if(j.state!=='running')return;
    j.reason=reason;j.state='stopping';persist();
    try{if(process.platform!=='win32'&&j.child.pid)process.kill(-j.child.pid,'SIGKILL');else j.child.kill('SIGKILL')}catch{}
  }
  function validate(n,a){
    const s=byName.get(n)?.inputSchema;
    check(s&&a&&typeof a==='object'&&!Array.isArray(a),'Invalid arguments');
    check(Object.keys(a).every(k=>Object.hasOwn(s.properties,k))&&s.required.every(k=>Object.hasOwn(a,k)),'Unexpected or missing arguments');
    for(const [k,v] of Object.entries(a)){
      const p=s.properties[k];
      if(p.type==='string')check(typeof v==='string'&&!v.includes('\0')&&v.length<=(p.maxLength??1024)&&(!p.pattern||new RegExp(p.pattern).test(v)),'Invalid '+k);
      if(p.type==='integer')check(Number.isSafeInteger(v)&&v>=p.minimum&&v<=p.maximum,'Invalid '+k);
      if(p.type==='boolean')check(typeof v==='boolean','Invalid '+k);
      if(p.type==='array')check(Array.isArray(v)&&v.length<=p.maxItems&&v.every(x=>typeof x==='string'&&x.length<=p.items.maxLength&&!x.includes('\0')),'Invalid '+k);
    }
    if(a.cwd!==undefined)check(isAbsolute(a.cwd),'Absolute cwd required');
  }
  async function start(a,extraEnv={},visualMode=null){
    check(isAbsolute(a.executable),'Absolute executable required');
    check([...jobs.values()].filter(active).length<4,'Active job limit reached');
    let release=null,child;
    try{
      if(visualMode){check(visualAcquire,'Visual sessions unavailable');release=await visualAcquire(visualMode);}
      check(!closed,'Backend closed');
      check([...jobs.values()].filter(active).length<4,'Active job limit reached');
      if(jobs.size>=8){const old=[...jobs.values()].find(j=>!active(j));check(old,'Job capacity reached');jobs.delete(old.id);}
      child=spawn(a.executable,a.args,{cwd:a.cwd??root,env:{...env,...extraEnv},shell:false,windowsHide:true,detached:process.platform!=='win32',stdio:['pipe','pipe','pipe']});
    }catch(e){release?.();throw e;}
    const isVisual=!!release;
    const finishVisual=()=>{const done=release;release=null;done?.();};
    const j={id:randomUUID(),child,visual:isVisual,state:'running',code:null,signal:null,reason:null,first:0,total:0,buffer:Buffer.alloc(0),startedAt:new Date().toISOString(),input:0};
    jobs.set(j.id,j);persist();
    const timer=setTimeout(()=>stop(j,'timeout'),a.timeout_ms??3600000);timer.unref();
    const append=b=>{j.total+=b.length;const next=Buffer.concat([j.buffer,b]);j.buffer=Buffer.from(next.subarray(Math.max(0,next.length-cap)));j.first=j.total-j.buffer.length;schedulePersist();};
    child.stdout.on('data',append);child.stderr.on('data',append);child.stdin.on('error',()=>{});
    child.once('error',()=>{clearTimeout(timer);j.state='failed';j.reason='spawn_failed';finishVisual();persist()});
    child.once('close',(code,signal)=>{clearTimeout(timer);j.code=code;j.signal=signal;j.state=j.reason?'failed':code===0?'exited':'failed';finishVisual();persist();});
    return view(j);
  }
  async function applicationScript(a){
    const base=await realpath(root),script=await realpath(join(base,a.script)),r=relative(base,script);
    const custom=customAdapters.get(a.adapter),extension=custom?.extension??'.py';
    check(r&&r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r)&&script.toLowerCase().endsWith(extension)&&(await lstat(script)).isFile(),'Use an existing script with the configured extension inside the explicit workspace');
    const c=await capabilities(),e=c.executables;
    check(c.adapters[a.adapter],'Application adapter unavailable');
    const common={cwd:base,timeout_ms:a.timeout_ms??3600000};
    const visualMode=visualAcquire?'application:'+a.adapter:null;
    if(custom)return start({...common,executable:custom.executable,args:custom.args.map(v=>v==='{script}'?script:v)},{},visualMode);
    if(a.adapter==='blender')return start({...common,executable:e.blender,args:['--background','--python',script]},{},visualMode);
    const python=e.python3||e.python;
    if(a.adapter==='python')return start({...common,executable:python,args:[script]},{},visualMode);
    const api=process.platform==='win32'?join(env.ProgramData??'C:/ProgramData','Blackmagic Design','DaVinci Resolve','Support','Developer','Scripting'):'/opt/resolve/Developer/Scripting';
    const lib=process.platform==='win32'?join(e.resolve,'..','fusionscript.dll'):'/opt/resolve/libs/Fusion/fusionscript.so';
    await access(join(api,'Modules','DaVinciResolveScript.py'));await access(lib);
    return start({...common,executable:python,args:[script]},{RESOLVE_SCRIPT_API:api,RESOLVE_SCRIPT_LIB:lib,PYTHONPATH:join(api,'Modules')},visualMode);
  }
  let closed=false;
  return {tools:catalog,async execute(n,a){
    try{
      check(!closed,'Backend closed');validate(n,a);
      if(n==='native_job_start')return ok(await start(a,{},visualAcquire?'native-job':null));
      if(n==='native_job_list')return ok([...jobs.values()].map(view));
      if(n==='native_job_status'){const j=jobs.get(a.id);check(j,'Unknown job');return ok(view(j));}
      if(n==='native_capabilities')return ok(await capabilities());
      if(n==='application_script_start')return ok(await applicationScript(a));
      if(n==='system_process_list')return ok(await systemProcesses(a));
      if(n==='system_process_info')return ok(await processControl(a));
      if(n==='system_process_terminate')return ok(await processControl(a,true));
      if(n==='shared_terminal_open'){
        const name='zp-'+randomUUID().replaceAll('-','').slice(0,12);
        await tmux(['new-session','-d','-s',name,'-c',a.cwd??root,'-x','120','-y','32']);
        return ok({name,attach:'tmux -L zeropoint attach -t '+name});
      }
      if(n==='shared_terminal_list'){
        try{return ok({sessions:(await tmux(['list-sessions','-F','#{session_name}'])).trim().split('\n').filter(n=>/^zp-[a-f0-9]{12}$/.test(n))})}
        catch(e){if(/no server running|failed to connect to server|error connecting/i.test(e.stderr??''))return ok({sessions:[]});throw e;}
      }
      if(n==='shared_terminal_read')return ok({name:a.name,output:await tmux(['capture-pane','-p','-S','-200','-t','='+a.name+':0.0'])});
      if(n==='shared_terminal_send'){
        if(a.text)await tmux(['send-keys','-t','='+a.name+':0.0','-l','--',a.text]);
        if(a.enter)await tmux(['send-keys','-t','='+a.name+':0.0','Enter']);
        return ok({sent:true});
      }
      if(n==='shared_terminal_close'){await tmux(['kill-session','-t','='+a.name]);return ok({closed:true});}
      const j=jobs.get(a.id);check(j,'Unknown job');
      if(n==='native_job_stop'){stop(j,'cancelled');return ok(view(j));}
      if(n==='native_job_read'){
        const requested=a.offset??j.first;check(requested<=j.total,'Offset beyond output');
        const start=Math.max(requested,j.first),b=j.buffer.subarray(start-j.first,start-j.first+8192);
        return ok({...view(j),offset:start,nextOffset:start+b.length,lostBytes:start-requested,output:b.toString('utf8'),base64:b.toString('base64')});
      }
      if(n==='native_job_write'){
        check(j.state==='running'&&!j.child.stdin.destroyed&&!j.child.stdin.writableEnded,'Job stdin unavailable');
        const bytes=Buffer.byteLength(a.text);check(bytes<=262144&&j.input+bytes<=cap,'Input limit reached');j.input+=bytes;
        if(a.eof)j.child.stdin.end(a.text);else j.child.stdin.write(a.text);
        return ok({acceptedBytes:bytes,eof:!!a.eof});
      }
      return fail('Unknown operation');
    }catch(e){return fail(String(e.message).slice(0,512))}
  },close(){closed=true;for(const j of jobs.values())stop(j,'shutdown');persist();}};
}
