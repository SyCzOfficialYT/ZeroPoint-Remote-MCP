// Native, scoped workspace engine. No shell or document-parser dependencies.
import { lstat, realpath, readdir, open, mkdir, link, rename, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep, dirname, basename } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { TextDecoder } from 'node:util';

const MAX_FILE=256*1024, MAX_ENTRIES=200, MAX_VISITS=2000;
const hash=b=>createHash('sha256').update(b).digest('hex');
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const str={type:'string',minLength:1,maxLength:512};
const pathProp={...str,description:'Relative path inside the explicitly mounted workspace; use . for its root.'};
const integer={type:'integer',minimum:0,maximum:100000};
const tool=(name,description,properties,required,readOnlyHint)=>({
  name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
  annotations:{readOnlyHint,destructiveHint:!readOnlyHint,openWorldHint:false}
});
const readTools=[
  tool('workspace_info','Describe the scope and limits of this isolated workspace.',{},[],true),
  tool('list_directory','List one workspace directory, paginated and sorted by name.',{path:pathProp,offset:integer},['path'],true),
  tool('get_file_info','Get workspace file or directory metadata.',{path:pathProp},['path'],true),
  tool('read_file','Read a bounded UTF-8 workspace file and return its SHA-256 revision.',{path:pathProp},['path'],true),
  tool('read_text_range','Read up to 200 lines of a bounded UTF-8 file with its full-file revision.',{path:pathProp,start_line:{type:'integer',minimum:1,maximum:262145},line_count:{type:'integer',minimum:1,maximum:200}},['path','start_line'],true),
  tool('read_multiple_files','Read up to eight bounded UTF-8 workspace files.',{paths:{type:'array',items:pathProp,minItems:1,maxItems:8}},['paths'],true),
  tool('search_files','Search relative filenames and paths literally within the workspace; bounded traversal.',{query:str},['query'],true),
  tool('search_text','Search UTF-8 file contents literally; bounded traversal and result count.',{query:str},['query'],true)
];
const writeTools=[
  tool('create_directory','Create one new directory inside the workspace.',{path:pathProp},['path'],false),
  tool('write_file','Create a new UTF-8 file only; never overwrite existing files.',{path:pathProp,content:{type:'string',maxLength:MAX_FILE}},['path','content'],false),
  tool('replace_file','Replace a UTF-8 file only when its current SHA-256 matches the expected revision.',{path:pathProp,content:{type:'string',maxLength:MAX_FILE},expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}
];
const fail=m=>({isError:true,content:[{type:'text',text:m}]});
const ok=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const check=(condition,message)=>{if(!condition)throw Error(message);};
function segments(raw){
  check(typeof raw==='string'&&raw.length>0&&raw.length<=512,'Invalid path');
  if(raw==='.')return [];
  const parts=raw.split('/');
  check(parts.length<=24&&parts.every(p=>p.length>0&&p.length<=128&&p!=='.'&&p!=='..'&&!/[\\:\x00-\x1f\x7f]/.test(p)&&!/[. ]$/.test(p)&&! /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)),'Only safe relative paths are accepted');
  return parts;
}
function validate(schema,a){
  check(a&&typeof a==='object'&&!Array.isArray(a),'Invalid arguments');
  check(Object.keys(a).every(k=>Object.hasOwn(schema.properties,k))&&schema.required.every(k=>Object.hasOwn(a,k)),'Unexpected or missing arguments');
  for(const [k,v] of Object.entries(a)){
    const p=schema.properties[k];
    if(p.type==='string')check(typeof v==='string'&&v.length>=(p.minLength??0)&&v.length<=(p.maxLength??MAX_FILE)&&(!p.pattern||new RegExp(p.pattern).test(v)),'Invalid '+k);
    if(p.type==='integer')check(Number.isInteger(v)&&v>=p.minimum&&v<=p.maximum,'Invalid '+k);
    if(p.type==='array'){
      check(Array.isArray(v)&&v.length>=p.minItems&&v.length<=p.maxItems,'Invalid '+k);
      if(p.items.type==='object'){
        for(const item of v)validate(p.items,item);
      }else check(v.every(s=>typeof s==='string'&&s.length>0&&s.length<=512),'Invalid '+k);
    }
  }
}
export async function createWorkspace(root,{writable=false}={}){
  const rootPath=resolve(root);
  const initial=await lstat(rootPath);
  check(initial.isDirectory()&&!initial.isSymbolicLink(),'Workspace must be a real directory');
  const canonical=await realpath(rootPath);
  const catalog=[...readTools,...(writable?writeTools:[])];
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
  async function read(raw){
    const {p,info}=await locate(raw);
    check(info.isFile()&&info.nlink===1&&info.size<=MAX_FILE,'Only bounded regular files with one link are supported');
    const f=await open(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{
      const s=await f.stat();
      check(s.isFile()&&s.nlink===1&&s.size<=MAX_FILE&&s.ino===info.ino&&s.dev===info.dev,'File changed or unsupported');
      const buf=Buffer.alloc(MAX_FILE+1);let used=0;
      while(used<buf.length){const {bytesRead}=await f.read(buf,used,buf.length-used,null);if(!bytesRead)break;used+=bytesRead;}
      check(used<=MAX_FILE,'File exceeds limit');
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
    const f=await open(temp,'wx',0o600);
    try{try{await f.writeFile(b);await f.sync();}finally{await f.close();}
      if(expected===undefined)await link(temp,p);
      else{check((await read(raw)).sha256===expected,'Revision mismatch');await rename(temp,p);}
    }finally{await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
    return {path:raw,bytes:b.length,sha256:hash(b)};
  }
  async function search(query,contents){
    const pending=['.'],matches=[];let visited=0,bytes=0,truncated=false;
    while(pending.length&&visited<MAX_VISITS&&matches.length<MAX_ENTRIES&&bytes<8*1024*1024){
      const dir=pending.pop();let entries;
      try{const x=await locate(dir);entries=await readdir(x.p,{withFileTypes:true});}catch{continue;}
      for(const entry of entries){
        if(++visited>MAX_VISITS||matches.length>=MAX_ENTRIES||bytes>=8*1024*1024){truncated=true;break;}
        const name=dir==='.'?entry.name:dir+'/'+entry.name;
        try{segments(name);}catch{continue;}
        if(entry.isSymbolicLink())continue;
        if(entry.isDirectory())pending.push(name);
        if(!contents&&name.includes(query))matches.push({path:name});
        if(contents&&entry.isFile()){
          try{const item=await read(name);bytes+=item.bytes;const pos=item.content.indexOf(query);if(pos!==-1)matches.push({path:name,line:item.content.slice(0,pos).split('\n').length});}catch{}
        }
      }
    }
    return {matches,visited,truncated:truncated||pending.length>0||matches.length>=MAX_ENTRIES||bytes>=8*1024*1024};
  }
  let queue=Promise.resolve();
  async function dispatch(name,a){
    const t=byName.get(name);check(t,'Tool unavailable');validate(t.inputSchema,a);
    switch(name){
      case 'workspace_info':return {writable,scope:'explicit workspace only',maxFileBytes:MAX_FILE,maxResults:MAX_ENTRIES};
      case 'read_file':return read(a.path);
      case 'read_text_range':{
        const item=await read(a.path),lines=item.content.split('\n'),start=a.start_line;
        check(start<=lines.length,'Start line exceeds file');
        let end=Math.min(lines.length,start-1+(a.line_count??100));
        // Bound each response; fail explicitly if even one line exceeds the page.
        while(end>=start&&Buffer.byteLength(lines.slice(start-1,end).join('\n'))>65536)end--;
        check(end>=start,'Line exceeds page limit; use read_file');
        return {path:a.path,sha256:item.sha256,bytes:item.bytes,startLine:start,endLine:end,totalLines:lines.length,nextLine:end<lines.length?end+1:null,content:lines.slice(start-1,end).join('\n')};
      }
      case 'read_multiple_files':return Promise.all(a.paths.map(read));
      case 'list_directory':{
        const {p,info}=await locate(a.path);check(info.isDirectory(),'Not a directory');
        const entries=(await readdir(p,{withFileTypes:true})).filter(e=>!e.isSymbolicLink()).sort((a,b)=>a.name.localeCompare(b.name));
        const offset=a.offset??0;
        return {entries:entries.slice(offset,offset+MAX_ENTRIES).map(e=>({name:e.name,type:e.isDirectory()?'directory':e.isFile()?'file':'other'})),total:entries.length,nextOffset:offset+MAX_ENTRIES<entries.length?offset+MAX_ENTRIES:null};
      }
      case 'get_file_info':{const {info}=await locate(a.path);check(info.isDirectory()||(info.isFile()&&info.nlink===1),'Unsupported file type');return {path:a.path,type:info.isDirectory()?'directory':'file',bytes:info.size,modified:info.mtime.toISOString()};}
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
  }};
}
}},['path','content','expected_sha256'],false),
  tool('copy_text_file','Create a new workspace file from a verified UTF-8 source; supports nested paths and never overwrites.',{path:pathProp,destination:pathProp,expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}
];
const fail=m=>({isError:true,content:[{type:'text',text:m}]});
const ok=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const check=(condition,message)=>{if(!condition)throw Error(message);};
function segments(raw){
  check(typeof raw==='string'&&raw.length>0&&raw.length<=512,'Invalid path');
  if(raw==='.')return [];
  const parts=raw.split('/');
  check(parts.length<=24&&parts.every(p=>p.length>0&&p.length<=128&&p!=='.'&&p!=='..'&&!/[\\:\x00-\x1f\x7f]/.test(p)&&!/[. ]$/.test(p)&&! /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)),'Only safe relative paths are accepted');
  return parts;
}
function validate(schema,a){
  check(a&&typeof a==='object'&&!Array.isArray(a),'Invalid arguments');
  check(Object.keys(a).every(k=>Object.hasOwn(schema.properties,k))&&schema.required.every(k=>Object.hasOwn(a,k)),'Unexpected or missing arguments');
  for(const [k,v] of Object.entries(a)){
    const p=schema.properties[k];
    if(p.type==='string')check(typeof v==='string'&&v.length>=(p.minLength??0)&&v.length<=(p.maxLength??MAX_FILE)&&(!p.pattern||new RegExp(p.pattern).test(v)),'Invalid '+k);
    if(p.type==='integer')check(Number.isInteger(v)&&v>=p.minimum&&v<=p.maximum,'Invalid '+k);
    if(p.type==='array')check(Array.isArray(v)&&v.length>=p.minItems&&v.length<=p.maxItems&&v.every(s=>typeof s==='string'&&s.length>0&&s.length<=512),'Invalid '+k);
  }
}
export async function createWorkspace(root,{writable=false}={}){
  const rootPath=resolve(root);
  const initial=await lstat(rootPath);
  check(initial.isDirectory()&&!initial.isSymbolicLink(),'Workspace must be a real directory');
  const canonical=await realpath(rootPath);
  const catalog=[...readTools,...(writable?writeTools:[])];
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
  async function read(raw){
    const {p,info}=await locate(raw);
    check(info.isFile()&&info.nlink===1&&info.size<=MAX_FILE,'Only bounded regular files with one link are supported');
    const f=await open(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{
      const s=await f.stat();
      check(s.isFile()&&s.nlink===1&&s.size<=MAX_FILE&&s.ino===info.ino&&s.dev===info.dev,'File changed or unsupported');
      const buf=Buffer.alloc(MAX_FILE+1);let used=0;
      while(used<buf.length){const {bytesRead}=await f.read(buf,used,buf.length-used,null);if(!bytesRead)break;used+=bytesRead;}
      check(used<=MAX_FILE,'File exceeds limit');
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
    const f=await open(temp,'wx',0o600);
    try{try{await f.writeFile(b);await f.sync();}finally{await f.close();}
      if(expected===undefined)await link(temp,p);
      else{check((await read(raw)).sha256===expected,'Revision mismatch');await rename(temp,p);}
    }finally{await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
    return {path:raw,bytes:b.length,sha256:hash(b)};
  }
  async function search(query,contents){
    const pending=['.'],matches=[];let visited=0,bytes=0,truncated=false;
    while(pending.length&&visited<MAX_VISITS&&matches.length<MAX_ENTRIES&&bytes<8*1024*1024){
      const dir=pending.pop();let entries;
      try{const x=await locate(dir);entries=await readdir(x.p,{withFileTypes:true});}catch{continue;}
      for(const entry of entries){
        if(++visited>MAX_VISITS||matches.length>=MAX_ENTRIES||bytes>=8*1024*1024){truncated=true;break;}
        const name=dir==='.'?entry.name:dir+'/'+entry.name;
        try{segments(name);}catch{continue;}
        if(entry.isSymbolicLink())continue;
        if(entry.isDirectory())pending.push(name);
        if(!contents&&name.includes(query))matches.push({path:name});
        if(contents&&entry.isFile()){
          try{const item=await read(name);bytes+=item.bytes;const pos=item.content.indexOf(query);if(pos!==-1)matches.push({path:name,line:item.content.slice(0,pos).split('\n').length});}catch{}
        }
      }
    }
    return {matches,visited,truncated:truncated||pending.length>0||matches.length>=MAX_ENTRIES||bytes>=8*1024*1024};
  }
  let queue=Promise.resolve();
  async function dispatch(name,a){
    const t=byName.get(name);check(t,'Tool unavailable');validate(t.inputSchema,a);
    switch(name){
      case 'workspace_info':return {writable,scope:'explicit workspace only',maxFileBytes:MAX_FILE,maxResults:MAX_ENTRIES};
      case 'read_file':return read(a.path);
      case 'read_multiple_files':return Promise.all(a.paths.map(read));
      case 'list_directory':{
        const {p,info}=await locate(a.path);check(info.isDirectory(),'Not a directory');
        const entries=(await readdir(p,{withFileTypes:true})).filter(e=>!e.isSymbolicLink()).sort((a,b)=>a.name.localeCompare(b.name));
        const offset=a.offset??0;
        return {entries:entries.slice(offset,offset+MAX_ENTRIES).map(e=>({name:e.name,type:e.isDirectory()?'directory':e.isFile()?'file':'other'})),total:entries.length,nextOffset:offset+MAX_ENTRIES<entries.length?offset+MAX_ENTRIES:null};
      }
      case 'get_file_info':{const {info}=await locate(a.path);check(info.isDirectory()||(info.isFile()&&info.nlink===1),'Unsupported file type');return {path:a.path,type:info.isDirectory()?'directory':'file',bytes:info.size,modified:info.mtime.toISOString()};}
      case 'search_files':return search(a.query,false);
      case 'search_text':return search(a.query,true);
      case 'create_directory':{check(a.path!=='.','Root already exists');const {p,info}=await locate(a.path,true);check(!info,'Path already exists');await mkdir(p,{mode:0o700});return {path:a.path,created:true};}
      case 'write_file':return save(a.path,a.content);
      case 'replace_file':return save(a.path,a.content,a.expected_sha256);
    }
  }
  return {tools:catalog,execute(name,a){
    const task=queue.then(async()=>{try{const value=await dispatch(name,a);return name==='read_file'?{content:[{type:'text',text:'Path: '+value.path+'\nSHA-256: '+value.sha256+'\nBytes: '+value.bytes+'\n\n'+value.content}]}:ok(value);}catch(e){return fail(e.code?'Workspace operation failed: '+e.code:String(e.message));}});
    queue=task.catch(()=>{});return task;
  }};
}
}},['path','destination','expected_sha256'],false),
  tool('apply_text_edits','Apply up to 16 ordered literal edits atomically to one revision-checked UTF-8 file. Each search must match exactly once.',{path:pathProp,expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}
];
const fail=m=>({isError:true,content:[{type:'text',text:m}]});
const ok=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const check=(condition,message)=>{if(!condition)throw Error(message);};
function segments(raw){
  check(typeof raw==='string'&&raw.length>0&&raw.length<=512,'Invalid path');
  if(raw==='.')return [];
  const parts=raw.split('/');
  check(parts.length<=24&&parts.every(p=>p.length>0&&p.length<=128&&p!=='.'&&p!=='..'&&!/[\\:\x00-\x1f\x7f]/.test(p)&&!/[. ]$/.test(p)&&! /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)),'Only safe relative paths are accepted');
  return parts;
}
function validate(schema,a){
  check(a&&typeof a==='object'&&!Array.isArray(a),'Invalid arguments');
  check(Object.keys(a).every(k=>Object.hasOwn(schema.properties,k))&&schema.required.every(k=>Object.hasOwn(a,k)),'Unexpected or missing arguments');
  for(const [k,v] of Object.entries(a)){
    const p=schema.properties[k];
    if(p.type==='string')check(typeof v==='string'&&v.length>=(p.minLength??0)&&v.length<=(p.maxLength??MAX_FILE)&&(!p.pattern||new RegExp(p.pattern).test(v)),'Invalid '+k);
    if(p.type==='integer')check(Number.isInteger(v)&&v>=p.minimum&&v<=p.maximum,'Invalid '+k);
    if(p.type==='array')check(Array.isArray(v)&&v.length>=p.minItems&&v.length<=p.maxItems&&v.every(s=>typeof s==='string'&&s.length>0&&s.length<=512),'Invalid '+k);
  }
}
export async function createWorkspace(root,{writable=false}={}){
  const rootPath=resolve(root);
  const initial=await lstat(rootPath);
  check(initial.isDirectory()&&!initial.isSymbolicLink(),'Workspace must be a real directory');
  const canonical=await realpath(rootPath);
  const catalog=[...readTools,...(writable?writeTools:[])];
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
  async function read(raw){
    const {p,info}=await locate(raw);
    check(info.isFile()&&info.nlink===1&&info.size<=MAX_FILE,'Only bounded regular files with one link are supported');
    const f=await open(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{
      const s=await f.stat();
      check(s.isFile()&&s.nlink===1&&s.size<=MAX_FILE&&s.ino===info.ino&&s.dev===info.dev,'File changed or unsupported');
      const buf=Buffer.alloc(MAX_FILE+1);let used=0;
      while(used<buf.length){const {bytesRead}=await f.read(buf,used,buf.length-used,null);if(!bytesRead)break;used+=bytesRead;}
      check(used<=MAX_FILE,'File exceeds limit');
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
    const f=await open(temp,'wx',0o600);
    try{try{await f.writeFile(b);await f.sync();}finally{await f.close();}
      if(expected===undefined)await link(temp,p);
      else{check((await read(raw)).sha256===expected,'Revision mismatch');await rename(temp,p);}
    }finally{await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
    return {path:raw,bytes:b.length,sha256:hash(b)};
  }
  async function search(query,contents){
    const pending=['.'],matches=[];let visited=0,bytes=0,truncated=false;
    while(pending.length&&visited<MAX_VISITS&&matches.length<MAX_ENTRIES&&bytes<8*1024*1024){
      const dir=pending.pop();let entries;
      try{const x=await locate(dir);entries=await readdir(x.p,{withFileTypes:true});}catch{continue;}
      for(const entry of entries){
        if(++visited>MAX_VISITS||matches.length>=MAX_ENTRIES||bytes>=8*1024*1024){truncated=true;break;}
        const name=dir==='.'?entry.name:dir+'/'+entry.name;
        try{segments(name);}catch{continue;}
        if(entry.isSymbolicLink())continue;
        if(entry.isDirectory())pending.push(name);
        if(!contents&&name.includes(query))matches.push({path:name});
        if(contents&&entry.isFile()){
          try{const item=await read(name);bytes+=item.bytes;const pos=item.content.indexOf(query);if(pos!==-1)matches.push({path:name,line:item.content.slice(0,pos).split('\n').length});}catch{}
        }
      }
    }
    return {matches,visited,truncated:truncated||pending.length>0||matches.length>=MAX_ENTRIES||bytes>=8*1024*1024};
  }
  let queue=Promise.resolve();
  async function dispatch(name,a){
    const t=byName.get(name);check(t,'Tool unavailable');validate(t.inputSchema,a);
    switch(name){
      case 'workspace_info':return {writable,scope:'explicit workspace only',maxFileBytes:MAX_FILE,maxResults:MAX_ENTRIES};
      case 'read_file':return read(a.path);
      case 'read_multiple_files':return Promise.all(a.paths.map(read));
      case 'list_directory':{
        const {p,info}=await locate(a.path);check(info.isDirectory(),'Not a directory');
        const entries=(await readdir(p,{withFileTypes:true})).filter(e=>!e.isSymbolicLink()).sort((a,b)=>a.name.localeCompare(b.name));
        const offset=a.offset??0;
        return {entries:entries.slice(offset,offset+MAX_ENTRIES).map(e=>({name:e.name,type:e.isDirectory()?'directory':e.isFile()?'file':'other'})),total:entries.length,nextOffset:offset+MAX_ENTRIES<entries.length?offset+MAX_ENTRIES:null};
      }
      case 'get_file_info':{const {info}=await locate(a.path);check(info.isDirectory()||(info.isFile()&&info.nlink===1),'Unsupported file type');return {path:a.path,type:info.isDirectory()?'directory':'file',bytes:info.size,modified:info.mtime.toISOString()};}
      case 'search_files':return search(a.query,false);
      case 'search_text':return search(a.query,true);
      case 'create_directory':{check(a.path!=='.','Root already exists');const {p,info}=await locate(a.path,true);check(!info,'Path already exists');await mkdir(p,{mode:0o700});return {path:a.path,created:true};}
      case 'write_file':return save(a.path,a.content);
      case 'replace_file':return save(a.path,a.content,a.expected_sha256);
    }
  }
  return {tools:catalog,execute(name,a){
    const task=queue.then(async()=>{try{const value=await dispatch(name,a);return name==='read_file'?{content:[{type:'text',text:'Path: '+value.path+'\nSHA-256: '+value.sha256+'\nBytes: '+value.bytes+'\n\n'+value.content}]}:ok(value);}catch(e){return fail(e.code?'Workspace operation failed: '+e.code:String(e.message));}});
    queue=task.catch(()=>{});return task;
  }};
}
},edits:{type:'array',minItems:1,maxItems:16,items:{type:'object',properties:{find:{type:'string',minLength:1,maxLength:65536},replacement:{type:'string',maxLength:65536}},required:['find','replacement'],additionalProperties:false}}},['path','expected_sha256','edits'],false)
];
const fail=m=>({isError:true,content:[{type:'text',text:m}]});
const ok=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const check=(condition,message)=>{if(!condition)throw Error(message);};
function segments(raw){
  check(typeof raw==='string'&&raw.length>0&&raw.length<=512,'Invalid path');
  if(raw==='.')return [];
  const parts=raw.split('/');
  check(parts.length<=24&&parts.every(p=>p.length>0&&p.length<=128&&p!=='.'&&p!=='..'&&!/[\\:\x00-\x1f\x7f]/.test(p)&&!/[. ]$/.test(p)&&! /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)),'Only safe relative paths are accepted');
  return parts;
}
function validate(schema,a){
  check(a&&typeof a==='object'&&!Array.isArray(a),'Invalid arguments');
  check(Object.keys(a).every(k=>Object.hasOwn(schema.properties,k))&&schema.required.every(k=>Object.hasOwn(a,k)),'Unexpected or missing arguments');
  for(const [k,v] of Object.entries(a)){
    const p=schema.properties[k];
    if(p.type==='string')check(typeof v==='string'&&v.length>=(p.minLength??0)&&v.length<=(p.maxLength??MAX_FILE)&&(!p.pattern||new RegExp(p.pattern).test(v)),'Invalid '+k);
    if(p.type==='integer')check(Number.isInteger(v)&&v>=p.minimum&&v<=p.maximum,'Invalid '+k);
    if(p.type==='array')check(Array.isArray(v)&&v.length>=p.minItems&&v.length<=p.maxItems&&v.every(s=>typeof s==='string'&&s.length>0&&s.length<=512),'Invalid '+k);
  }
}
export async function createWorkspace(root,{writable=false}={}){
  const rootPath=resolve(root);
  const initial=await lstat(rootPath);
  check(initial.isDirectory()&&!initial.isSymbolicLink(),'Workspace must be a real directory');
  const canonical=await realpath(rootPath);
  const catalog=[...readTools,...(writable?writeTools:[])];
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
  async function read(raw){
    const {p,info}=await locate(raw);
    check(info.isFile()&&info.nlink===1&&info.size<=MAX_FILE,'Only bounded regular files with one link are supported');
    const f=await open(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{
      const s=await f.stat();
      check(s.isFile()&&s.nlink===1&&s.size<=MAX_FILE&&s.ino===info.ino&&s.dev===info.dev,'File changed or unsupported');
      const buf=Buffer.alloc(MAX_FILE+1);let used=0;
      while(used<buf.length){const {bytesRead}=await f.read(buf,used,buf.length-used,null);if(!bytesRead)break;used+=bytesRead;}
      check(used<=MAX_FILE,'File exceeds limit');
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
    const f=await open(temp,'wx',0o600);
    try{try{await f.writeFile(b);await f.sync();}finally{await f.close();}
      if(expected===undefined)await link(temp,p);
      else{check((await read(raw)).sha256===expected,'Revision mismatch');await rename(temp,p);}
    }finally{await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
    return {path:raw,bytes:b.length,sha256:hash(b)};
  }
  async function search(query,contents){
    const pending=['.'],matches=[];let visited=0,bytes=0,truncated=false;
    while(pending.length&&visited<MAX_VISITS&&matches.length<MAX_ENTRIES&&bytes<8*1024*1024){
      const dir=pending.pop();let entries;
      try{const x=await locate(dir);entries=await readdir(x.p,{withFileTypes:true});}catch{continue;}
      for(const entry of entries){
        if(++visited>MAX_VISITS||matches.length>=MAX_ENTRIES||bytes>=8*1024*1024){truncated=true;break;}
        const name=dir==='.'?entry.name:dir+'/'+entry.name;
        try{segments(name);}catch{continue;}
        if(entry.isSymbolicLink())continue;
        if(entry.isDirectory())pending.push(name);
        if(!contents&&name.includes(query))matches.push({path:name});
        if(contents&&entry.isFile()){
          try{const item=await read(name);bytes+=item.bytes;const pos=item.content.indexOf(query);if(pos!==-1)matches.push({path:name,line:item.content.slice(0,pos).split('\n').length});}catch{}
        }
      }
    }
    return {matches,visited,truncated:truncated||pending.length>0||matches.length>=MAX_ENTRIES||bytes>=8*1024*1024};
  }
  let queue=Promise.resolve();
  async function dispatch(name,a){
    const t=byName.get(name);check(t,'Tool unavailable');validate(t.inputSchema,a);
    switch(name){
      case 'workspace_info':return {writable,scope:'explicit workspace only',maxFileBytes:MAX_FILE,maxResults:MAX_ENTRIES};
      case 'read_file':return read(a.path);
      case 'read_multiple_files':return Promise.all(a.paths.map(read));
      case 'list_directory':{
        const {p,info}=await locate(a.path);check(info.isDirectory(),'Not a directory');
        const entries=(await readdir(p,{withFileTypes:true})).filter(e=>!e.isSymbolicLink()).sort((a,b)=>a.name.localeCompare(b.name));
        const offset=a.offset??0;
        return {entries:entries.slice(offset,offset+MAX_ENTRIES).map(e=>({name:e.name,type:e.isDirectory()?'directory':e.isFile()?'file':'other'})),total:entries.length,nextOffset:offset+MAX_ENTRIES<entries.length?offset+MAX_ENTRIES:null};
      }
      case 'get_file_info':{const {info}=await locate(a.path);check(info.isDirectory()||(info.isFile()&&info.nlink===1),'Unsupported file type');return {path:a.path,type:info.isDirectory()?'directory':'file',bytes:info.size,modified:info.mtime.toISOString()};}
      case 'search_files':return search(a.query,false);
      case 'search_text':return search(a.query,true);
      case 'create_directory':{check(a.path!=='.','Root already exists');const {p,info}=await locate(a.path,true);check(!info,'Path already exists');await mkdir(p,{mode:0o700});return {path:a.path,created:true};}
      case 'write_file':return save(a.path,a.content);
      case 'replace_file':return save(a.path,a.content,a.expected_sha256);
    }
  }
  return {tools:catalog,execute(name,a){
    const task=queue.then(async()=>{try{const value=await dispatch(name,a);return name==='read_file'?{content:[{type:'text',text:'Path: '+value.path+'\nSHA-256: '+value.sha256+'\nBytes: '+value.bytes+'\n\n'+value.content}]}:ok(value);}catch(e){return fail(e.code?'Workspace operation failed: '+e.code:String(e.message));}});
    queue=task.catch(()=>{});return task;
  }};
}
