// Native, scoped workspace engine. No shell or document-parser dependencies.
import { lstat, realpath, readdir, open, mkdir, link, rename, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep, dirname, basename } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { Worker } from 'node:worker_threads';

const defaults = Object.freeze({
  maxFileBytes: 256*1024, maxPathLength: 512, maxSegments: 24, maxSegmentLength: 128,
  maxResults: 200, maxVisits: 2000, maxSearchBytes: 8*1024*1024,
  maxWorkerResults: 1000, maxWorkerVisits: 20000, maxWorkerBytes: 64*1024*1024,
  maxConcurrentSearches: 2, searchHistory: 8, searchTimeoutMs: 30000,
  maxReadFiles: 8, maxEdits: 16, maxTreeDepth: 8
});

function resolveLimits(input) {
  if (input === undefined) {
    const raw = process.env.ZP_WORKSPACE_LIMITS;
    input = raw === undefined ? {} : JSON.parse(raw);
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)))
    throw new TypeError('Expected workspace limits object');
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(defaults, key) || !Number.isSafeInteger(value) || value < 1 || value > 0x7fffffff)
      throw new RangeError('Invalid workspace limit: ' + key);
  }
  const limits = {...defaults, ...input};
  if (input.searchHistory === undefined)
    limits.searchHistory = Math.max(limits.searchHistory, limits.maxConcurrentSearches);
  if (limits.searchHistory < limits.maxConcurrentSearches)
    throw new RangeError('searchHistory must cover maxConcurrentSearches');
  return Object.freeze(limits);
}
const hash=b=>createHash('sha256').update(b).digest('hex');
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
export async function createWorkspace(root,{writable=false,limits:options}={}){
  const limits = resolveLimits(options);
  const {maxFileBytes:MAX_FILE, maxResults:MAX_ENTRIES, maxVisits:MAX_VISITS} = limits;
  const str={type:'string',minLength:1,maxLength:512};
  const pathProp={...str,maxLength:limits.maxPathLength,description:'Relative path inside the explicitly mounted workspace; use . for its root.'};
  const integer={type:'integer',minimum:0,maximum:Math.max(100000,limits.maxWorkerResults,MAX_ENTRIES)};
  const tool=(name,description,properties,required,readOnlyHint)=>({
    name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
    annotations:{readOnlyHint,destructiveHint:!readOnlyHint,openWorldHint:false}
  });
  const readTools=[
    tool('workspace_info','Describe the scope and limits of this isolated workspace.',{},[],true),
    tool('list_directory','List one workspace directory, paginated and sorted by name.',{path:pathProp,offset:integer},['path'],true),
    tool('get_file_info','Get workspace file or directory metadata.',{path:pathProp},['path'],true),
    tool('read_file','Read a bounded UTF-8 workspace file and return its SHA-256 revision.',{path:pathProp},['path'],true),
    tool('read_text_range','Read up to 200 lines of a bounded UTF-8 file with its full-file revision.',{path:pathProp,start_line:{type:'integer',minimum:1,maximum:MAX_FILE+1},line_count:{type:'integer',minimum:1,maximum:200}},['path','start_line'],true),
    tool('read_multiple_files','Read a batch of bounded UTF-8 workspace files.',{paths:{type:'array',items:pathProp,minItems:1,maxItems:limits.maxReadFiles}},['paths'],true),
    tool('search_files','Search relative filenames and paths literally within the workspace; bounded traversal.',{query:str},['query'],true),
    tool('search_text','Search UTF-8 file contents literally; bounded traversal and result count.',{query:str},['query'],true)
  ];
  const searchId={type:'string',pattern:'^[a-f0-9]{32}$'};
  const flag={type:'integer',minimum:0,maximum:1};
  const searchTools=[
    tool('start_search','Start a background search of the explicit workspace. Regex runs in an isolated worker with a deadline.',{path:pathProp,pattern:str,search_type:{type:'string',enum:['files','content']},regex:flag,ignore_case:flag,extension:{type:'string',maxLength:32},context_lines:{type:'integer',minimum:0,maximum:5}},['path','pattern','search_type'],true),
    tool('get_more_search_results','Read a page from a background search, including current state.',{id:searchId,offset:integer,length:{type:'integer',minimum:1,maximum:50}},['id'],true),
    tool('list_searches','List retained background search jobs.',{},[],true),
    tool('stop_search','Cancel a background search without discarding already collected matches.',{id:searchId},['id'],true),
    tool('list_directory_tree','Recursively list a workspace directory with a depth and entry cap.',{path:pathProp,depth:{type:'integer',minimum:1,maximum:limits.maxTreeDepth}},['path'],true)
  ];
  const writeTools=[
    tool('move_text_file','Move a revision-checked regular workspace file to a new name without overwriting.',{path:pathProp,destination:pathProp,expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['path','destination','expected_sha256'],false),
    tool('append_text_file','Append to a revision-checked UTF-8 file.',{path:pathProp,content:{type:'string',maxLength:MAX_FILE},expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['path','content','expected_sha256'],false),
    tool('create_directory','Create one new directory inside the workspace.',{path:pathProp},['path'],false),
    tool('write_file','Create a new UTF-8 file only; never overwrite existing files.',{path:pathProp,content:{type:'string',maxLength:MAX_FILE}},['path','content'],false),
    tool('replace_file','Replace a UTF-8 file only when its current SHA-256 matches the expected revision.',{path:pathProp,content:{type:'string',maxLength:MAX_FILE},expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['path','content','expected_sha256'],false),
    tool('copy_text_file','Create a new workspace file from a verified UTF-8 source; supports nested paths and never overwrites.',{path:pathProp,destination:pathProp,expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['path','destination','expected_sha256'],false),
    tool('apply_text_edits','Apply ordered literal edits atomically to one revision-checked UTF-8 file. Each search must match exactly once.',{path:pathProp,expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},edits:{type:'array',minItems:1,maxItems:limits.maxEdits,items:{type:'object',properties:{find:{type:'string',minLength:1,maxLength:65536},replacement:{type:'string',maxLength:65536}},required:['find','replacement'],additionalProperties:false}}},['path','expected_sha256','edits'],false)
  ];
  const fail=m=>({isError:true,content:[{type:'text',text:m}]});
  const ok=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
  const check=(condition,message)=>{if(!condition)throw Error(message);};
  function segments(raw){
    check(typeof raw==='string'&&raw.length>0&&raw.length<=limits.maxPathLength,'Invalid path');
    if(raw==='.')return [];
    const parts=raw.split('/');
    check(parts.length<=limits.maxSegments&&parts.every(p=>p.length>0&&p.length<=limits.maxSegmentLength&&p!=='.'&&p!=='..'&&!/[\\:\x00-\x1f\x7f]/.test(p)&&!/[. ]$/.test(p)&&! /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)),'Only safe relative paths are accepted');
    return parts;
  }
  function validate(schema,a){
    check(a&&typeof a==='object'&&!Array.isArray(a),'Invalid arguments');
    check(Object.keys(a).every(k=>Object.hasOwn(schema.properties,k))&&schema.required.every(k=>Object.hasOwn(a,k)),'Unexpected or missing arguments');
    for(const [k,v] of Object.entries(a)){
      const p=schema.properties[k];
      if(p.type==='string')check(typeof v==='string'&&v.length>=(p.minLength??0)&&v.length<=(p.maxLength??MAX_FILE)&&(!p.pattern||new RegExp(p.pattern).test(v))&&(!p.enum||p.enum.includes(v)),'Invalid '+k);
      if(p.type==='integer')check(Number.isInteger(v)&&v>=p.minimum&&v<=p.maximum,'Invalid '+k);
      if(p.type==='array'){
        check(Array.isArray(v)&&v.length>=p.minItems&&v.length<=p.maxItems,'Invalid '+k);
        if(p.items.type==='object'){
          for(const item of v)validate(p.items,item);
        }else check(v.every(s=>typeof s==='string'&&s.length>0&&s.length<=p.items.maxLength),'Invalid '+k);
      }
    }
  }
  const rootPath=resolve(root);
  const initial=await lstat(rootPath);
  check(initial.isDirectory()&&!initial.isSymbolicLink(),'Workspace must be a real directory');
  const canonical=await realpath(rootPath);
  const catalog=[...readTools,...searchTools,...(writable?writeTools:[])];
  const byName=new Map(catalog.map(t=>[t.name,t]));
  function inside(p){const r=relative(canonical,p);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep));}
  async function locate(raw,missing=false){
    const parts=segments(raw);let current=canonical;
    for(let i=0;i<parts.length;i++){
      current=join(current,parts[i]);
      check(inside(current),'Path outside workspace');
      let info;
      try{info=await lstat(current);}catch(e){if(missing&&i===parts.length-1&&e.code==='ENOENT')return {p:current,info:null};throw e;}
      check(!info.isSymbolicLink(),'Symbolic links are not allowed');
      check(inside(await realpath(current)),'Path outside workspace');
      check(i===parts.length-1||info.isDirectory(),'Parent is not a directory');
      if(i===parts.length-1)return {p:current,info};
    }
    return {p:canonical,info:await lstat(canonical)};
  }
  async function read(raw,budget=MAX_FILE){
    const {p,info}=await locate(raw);
    check(info.isFile()&&info.nlink===1&&info.size<=MAX_FILE,'Only bounded regular files with one link are supported');
    const f=await open(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{
      const s=await f.stat();
      check(s.isFile()&&s.nlink===1&&s.size<=MAX_FILE&&s.ino===info.ino&&s.dev===info.dev,'File changed or unsupported');
      if(s.size>budget)throw new RangeError('Search byte budget exhausted');
      const buf=Buffer.alloc(s.size+1);let used=0;
      while(used<buf.length){const {bytesRead}=await f.read(buf,used,buf.length-used,null);if(!bytesRead)break;used+=bytesRead;}
      check(used===s.size,'File size changed');
      const data=buf.subarray(0,used);
      return {path:raw,content:decoder.decode(data),sha256:hash(data),bytes:used};
    }finally{await f.close();}
  }
  async function save(raw,content,expected){
    check(writable,'Workspace is read-only');
    check(raw!=='.','Cannot replace workspace root');
    const b=Buffer.from(content,'utf8');check(b.length<=MAX_FILE,'Content exceeds byte limit');
    const {p,info}=await locate(raw,true);
    if(expected===undefined)check(!info,'File already exists');
    else{check(info?.isFile(),'File does not exist');check((await read(raw)).sha256===expected,'Revision mismatch');}
    const temp=join(dirname(p),'.zp-'+randomBytes(16).toString('hex')+'.tmp');
    const f=await open(temp,'wx',info ? (info.mode & 0o777) : 0o600);
    try{try{await f.writeFile(b);if(info)await f.chmod(info.mode & 0o777);await f.sync();}finally{await f.close();}
      if(expected===undefined)await link(temp,p);
      else{check((await read(raw)).sha256===expected,'Revision mismatch');await rename(temp,p);}
    }finally{await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
    return {path:raw,bytes:b.length,sha256:hash(b)};
  }
  async function search(query,contents){
    const pending=['.'],matches=[];let visited=0,bytes=0,truncated=false;
    while(pending.length&&visited<MAX_VISITS&&matches.length<MAX_ENTRIES&&bytes<limits.maxSearchBytes){
      const dir=pending.pop();let entries;
      try{const x=await locate(dir);entries=await readdir(x.p,{withFileTypes:true});}catch{continue;}
      for(const entry of entries){
        if(visited>=MAX_VISITS||matches.length>=MAX_ENTRIES||bytes>=limits.maxSearchBytes){truncated=true;break;}
        visited++;
        const name=dir==='.'?entry.name:dir+'/'+entry.name;
        try{segments(name);}catch{continue;}
        if(entry.isSymbolicLink())continue;
        if(entry.isDirectory())pending.push(name);
        if(!contents&&name.includes(query))matches.push({path:name});
        if(contents&&entry.isFile()){
          try{const item=await read(name,limits.maxSearchBytes-bytes);bytes+=item.bytes;const pos=item.content.indexOf(query);if(pos!==-1)matches.push({path:name,line:item.content.slice(0,pos).split('\n').length});}catch(error){if(error instanceof RangeError)truncated=true;}
        }
      }
    }
    return {matches,visited,truncated:truncated||pending.length>0||matches.length>=MAX_ENTRIES||bytes>=limits.maxSearchBytes};
  }
  const searches=new Map();
  const searchView=j=>({id:j.id,state:j.state,count:j.results.length,visited:j.visited,truncated:j.truncated,error:j.error});
  function finish(j,state,error=null){if(j.state!=='running')return;j.state=state;j.error=error;clearTimeout(j.timer);void j.worker.terminate();}
  async function startSearch(a){
    const dir=await locate(a.path);check(dir.info.isDirectory(),'Search root must be a directory');
    check([...searches.values()].filter(j=>j.state==='running').length<limits.maxConcurrentSearches,'Search concurrency limit');
    if(searches.size>=limits.searchHistory){const old=[...searches.values()].find(j=>j.state!=='running');check(old,'Search history full');searches.delete(old.id);}
    const id=randomBytes(16).toString('hex');
    const worker=new Worker(SEARCH_WORKER,{eval:true,workerData:{...a,root:dir.p,limits}});
    const j={id,worker,state:'running',results:[],visited:0,truncated:false,error:null};
    searches.set(id,j);
    j.timer=setTimeout(()=>finish(j,'failed','Search deadline reached'),limits.searchTimeoutMs);j.timer.unref();
    worker.on('message',m=>{
      if(j.state!=='running')return;
      if(m.match){j.results.push(m.match);if(j.results.length>=limits.maxWorkerResults){j.truncated=true;finish(j,'completed');}}
      if(m.progress!==undefined)j.visited=m.progress;
      if(m.done){j.truncated=!!m.truncated;finish(j,'completed');}
      if(m.error)finish(j,'failed',m.error);
    });
    worker.on('error',()=>finish(j,'failed','Search worker failed'));
    worker.on('exit',()=>finish(j,'failed','Search worker exited unexpectedly'));
    return searchView(j);
  }
  async function tree(a){
    const entries=[];let truncated=false;
    const pending=[{path:a.path,depth:0}];
    while(pending.length&&entries.length<MAX_ENTRIES){
      const d=pending.shift(),x=await locate(d.path);check(x.info.isDirectory(),'Not a directory');
      for(const e of (await readdir(x.p,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
        if(e.isSymbolicLink())continue;
        const path=d.path==='.'?e.name:d.path+'/'+e.name;
        try{segments(path);}catch{continue;}
        if(entries.length>=MAX_ENTRIES){truncated=true;break;}
        entries.push({path,type:e.isDirectory()?'directory':e.isFile()?'file':'other'});
        if(e.isDirectory()&&d.depth+1<(a.depth??Math.min(2,limits.maxTreeDepth)))pending.push({path,depth:d.depth+1});
      }
    }
    return {entries,truncated:truncated||pending.length>0};
  }
  let queue=Promise.resolve();
  async function dispatch(name,a){
    const t=byName.get(name);check(t,'Tool unavailable');validate(t.inputSchema,a);
    switch(name){
      case 'workspace_info':return {writable,scope:'explicit workspace only',maxFileBytes:MAX_FILE,maxResults:MAX_ENTRIES,limits};
      case 'read_file':return read(a.path);
      case 'read_text_range':{
        const item=await read(a.path),lines=item.content.split('\n'),start=a.start_line;
        check(start<=lines.length,'Start line exceeds file');
        let end=Math.min(lines.length,start-1+(a.line_count??100));
        while(end>=start&&Buffer.byteLength(lines.slice(start-1,end).join('\n'))>65536)end--;
        check(end>=start,'Line exceeds page limit; use read_file');
        return {path:a.path,sha256:item.sha256,bytes:item.bytes,startLine:start,endLine:end,totalLines:lines.length,nextLine:end<lines.length?end+1:null,content:lines.slice(start-1,end).join('\n')};
      }
      case 'read_multiple_files':return Promise.all(a.paths.map(path=>read(path)));
      case 'list_directory':{
        const {p,info}=await locate(a.path);check(info.isDirectory(),'Not a directory');
        const entries=(await readdir(p,{withFileTypes:true})).filter(e=>!e.isSymbolicLink()).sort((a,b)=>a.name.localeCompare(b.name));
        const offset=a.offset??0;
        return {entries:entries.slice(offset,offset+MAX_ENTRIES).map(e=>({name:e.name,type:e.isDirectory()?'directory':e.isFile()?'file':'other'})),total:entries.length,nextOffset:offset+MAX_ENTRIES<entries.length?offset+MAX_ENTRIES:null};
      }
      case 'get_file_info':{const {info}=await locate(a.path);check(info.isDirectory()||(info.isFile()&&info.nlink===1),'Unsupported file type');return {path:a.path,type:info.isDirectory()?'directory':'file',bytes:info.size,modified:info.mtime.toISOString()};}
      case 'start_search':return startSearch(a);
      case 'list_searches':return [...searches.values()].map(searchView);
      case 'get_more_search_results':{
        const j=searches.get(a.id);check(j,'Unknown search');const offset=a.offset??0;
        const results=j.results.slice(offset,offset+(a.length??20));return {...searchView(j),results,nextOffset:offset+results.length};
      }
      case 'stop_search':{const j=searches.get(a.id);check(j,'Unknown search');finish(j,'cancelled');return searchView(j);}
      case 'list_directory_tree':return tree(a);
      case 'move_text_file':{
        const item=await read(a.path);check(item.sha256===a.expected_sha256,'Revision mismatch');
        const src=await locate(a.path),dst=await locate(a.destination,true);check(!dst.info,'Destination already exists');
        // Hard-link publication is exclusive. Roll back if source removal fails.
        await link(src.p,dst.p);
        try{const now=await lstat(src.p),dest=await lstat(dst.p);check(now.ino===src.info.ino&&now.dev===src.info.dev&&dest.ino===now.ino&&dest.dev===now.dev,'File changed');await unlink(src.p);}
        catch(e){await unlink(dst.p).catch(()=>{});throw e;}
        return {path:a.destination,sha256:item.sha256,bytes:item.bytes};
      }
      case 'append_text_file':{const x=await read(a.path);check(x.sha256===a.expected_sha256,'Revision mismatch');return save(a.path,x.content+a.content,a.expected_sha256);}
      case 'search_files':return search(a.query,false);
      case 'search_text':return search(a.query,true);
      case 'create_directory':{check(a.path!=='.','Root already exists');const {p,info}=await locate(a.path,true);check(!info,'Path already exists');await mkdir(p,{mode:0o700});return {path:a.path,created:true};}
      case 'write_file':return save(a.path,a.content);
      case 'replace_file':return save(a.path,a.content,a.expected_sha256);
      case 'copy_text_file':{
        const src=await read(a.path);check(src.sha256===a.expected_sha256,'Revision mismatch');
        return save(a.destination,src.content);
      }
      case 'apply_text_edits':{
        const src=await read(a.path);check(src.sha256===a.expected_sha256,'Revision mismatch');
        let content=src.content;
        for(const [i,e] of a.edits.entries()){
          const pos=content.indexOf(e.find);
          check(pos>=0&&content.indexOf(e.find,pos+1)===-1,'Edit '+(i+1)+' must match exactly once');
          content=content.slice(0,pos)+e.replacement+content.slice(pos+e.find.length);
          check(Buffer.byteLength(content)<=MAX_FILE,'Content exceeds byte limit');
        }
        const result=await save(a.path,content,a.expected_sha256);
        return {...result,editsApplied:a.edits.length};
      }
    }
  }
  return {tools:catalog,execute(name,a){
    const task=queue.then(async()=>{try{const value=await dispatch(name,a);return name==='read_file'?{content:[{type:'text',text:'Path: '+value.path+'\nSHA-256: '+value.sha256+'\nBytes: '+value.bytes+'\n\n'+value.content}]}:ok(value);}catch(e){return fail(e.code?'Workspace operation failed: '+e.code:String(e.message));}});
    queue=task.catch(()=>{});return task;
  },close(){for(const j of searches.values())finish(j,'cancelled');}};
}

// Worker is deliberately separate from the MCP event loop: untrusted regex cannot block it.
const SEARCH_WORKER=String.raw`
const {workerData:a,parentPort:port}=require('node:worker_threads');
const fs=require('node:fs/promises'), {constants}=require('node:fs'), path=require('node:path');
const {TextDecoder}=require('node:util');
const post=x=>port.postMessage(x);
(async()=>{
 const root=await fs.realpath(a.root),todo=[root];let visited=0,bytes=0,found=0,truncated=false;
 const inside=p=>{const r=path.relative(root,p);return r===''||(!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep));};
 const rx=a.regex?new RegExp(a.pattern,a.ignore_case?'i':''):null;
 const needle=a.ignore_case?a.pattern.toLowerCase():a.pattern;
 const matches=x=>rx?rx.test(x):(a.ignore_case?x.toLowerCase():x).includes(needle);
 const dec=new TextDecoder('utf-8',{fatal:true});
 const emit=x=>{post({match:x});found++;};
 while(todo.length&&visited<a.limits.maxWorkerVisits&&bytes<a.limits.maxWorkerBytes&&found<a.limits.maxWorkerResults){
  const dir=todo.pop();let entries;
  try{const st=await fs.lstat(dir);if(!st.isDirectory()||st.isSymbolicLink()||!inside(await fs.realpath(dir)))continue;entries=await fs.readdir(dir,{withFileTypes:true});}catch{continue;}
  for(const e of entries){
   if(visited>=a.limits.maxWorkerVisits||bytes>=a.limits.maxWorkerBytes||found>=a.limits.maxWorkerResults){truncated=true;break;}
   visited++;
   const p=path.join(dir,e.name),rel=(a.path==='.'?'':a.path+'/')+path.relative(root,p).split(path.sep).join('/');
   if(e.isSymbolicLink() || rel.length>a.limits.maxPathLength ||
      rel.split('/').length>a.limits.maxSegments || e.name.length>a.limits.maxSegmentLength)continue;
   if(e.isDirectory()){todo.push(p);if(a.search_type==='files'&&!a.extension&&matches(rel))emit({path:rel});continue;}
   if(!e.isFile()||(a.extension&&!e.name.toLowerCase().endsWith(a.extension.toLowerCase())))continue;
   if(a.search_type==='files'){if(matches(rel))emit({path:rel});continue;}
   let f;try{
    const st=await fs.lstat(p);if(!st.isFile()||st.nlink!==1||st.size>a.limits.maxFileBytes||!inside(await fs.realpath(p)))continue;
    f=await fs.open(p,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
    const now=await f.stat();if(!now.isFile()||now.nlink!==1||now.ino!==st.ino||now.dev!==st.dev||now.size>a.limits.maxFileBytes)continue;
    if(now.size>a.limits.maxWorkerBytes-bytes){truncated=true;continue;}
    const buf=Buffer.alloc(now.size+1);let used=0;
    while(used<buf.length){const r=await f.read(buf,used,buf.length-used,null);if(!r.bytesRead)break;used+=r.bytesRead;}
    if(used!==now.size)continue;bytes+=used;
    const lines=dec.decode(buf.subarray(0,used)).split(/\r?\n/),ctx=a.context_lines??0;
    for(let i=0;i<lines.length&&found<a.limits.maxWorkerResults;i++)if(matches(lines[i]))emit({path:rel,line:i+1,text:lines[i].slice(0,512),context:lines.slice(Math.max(0,i-ctx),i+ctx+1).map(x=>x.slice(0,256))});
   }catch{}finally{if(f)await f.close().catch(()=>{});}
  }
  post({progress:visited});
 }
 post({done:true,truncated:truncated||todo.length>0||found>=a.limits.maxWorkerResults||bytes>=a.limits.maxWorkerBytes});
})().catch(e=>post({error:String(e.message).slice(0,200)}));
`;
