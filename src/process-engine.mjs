// P058: isolated process lifecycle, fixed diagnostic profiles; no arbitrary shell.
import { spawn } from 'node:child_process';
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
export function createProcessBackend(){
  const sessions=new Map(),catalog=new Map(tools.map(t=>[t.name,t]));
  const view=s=>({session_id:s.id,profile:s.profile,state:s.state,exitCode:s.exitCode,signal:s.signal,bytes:s.output.length,truncated:s.truncated});
  function terminate(s,reason){
    if(s.state!=='running')return;
    s.reason=reason;
    s.child.kill('SIGKILL');
  }
  function start(profile){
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
    child.on('error',()=>{s.state='failed';clearTimeout(timer);});
    child.on('close',(code,signal)=>{clearTimeout(timer);s.exitCode=code;s.signal=signal;s.state=s.reason|| (code===0?'exited':'failed');});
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
      if(name==='start_process')return ok(start(a.profile));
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
