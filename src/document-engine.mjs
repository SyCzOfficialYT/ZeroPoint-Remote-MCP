// Document tool surface: strict argument validation and bounded fixed worker subprocess.
import { spawn } from 'node:child_process';
const MAX_INPUT=512*1024,MAX_OUTPUT=512*1024;
const file={type:'string',minLength:1,maxLength:120,pattern:'^[A-Za-z0-9][A-Za-z0-9_.-]*$'};
const text={type:'string',maxLength:65536};
const int=(min,max)=>({type:'integer',minimum:min,maximum:max});
const tool=(name,description,properties,required,readOnlyHint)=>({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint,destructiveHint:!readOnlyHint,openWorldHint:false}});
export const tools=[
  tool('document_info','Show supported formats and limits for the isolated document workspace.',{},[],true),
  tool('list_documents','List bounded metadata of documents in the isolated document workspace.',{},[],true),
  tool('create_pdf','Create a new plain-text PDF with wrapped text. Never overwrite.',{filename:file,text},['filename','text'],false),
  tool('read_pdf','Extract text from up to ten PDF pages; no OCR or embedded attachments.',{filename:file,first_page:int(1,10000),last_page:int(1,10000)},['filename'],true),
  tool('create_docx','Create a new Word document containing plain paragraphs. Never overwrite.',{filename:file,text},['filename','text'],false),
  tool('read_docx','Extract paragraphs and tables from a supported Word document.',{filename:file},['filename'],true),
  tool('create_xlsx','Create a new single-sheet Excel workbook with literal cell values. Never overwrite.',{filename:file,rows:{type:'array',minItems:1,maxItems:200,items:{type:'array',minItems:1,maxItems:32,items:{type:['string','number','boolean','null']}}}},['filename','rows'],false),
  tool('read_xlsx','Read a bounded range of rows and up to 32 columns of an Excel sheet; formulas are not evaluated.',{filename:file,sheet:{type:'string',minLength:1,maxLength:31},offset:int(0,9999),limit:int(1,100)},['filename'],true)
];
const catalog=new Map(tools.map(t=>[t.name,t]));
const fail=text=>({isError:true,content:[{type:'text',text}]});
const ok=text=>({content:[{type:'text',text}]});
function validate(p,v){
  if(p.type==='string')return typeof v==='string'&&v.length>=(p.minLength??0)&&v.length<=(p.maxLength??65536)&&(!p.pattern||new RegExp(p.pattern).test(v));
  if(p.type==='integer')return Number.isInteger(v)&&v>=p.minimum&&v<=p.maximum;
  if(p.type==='array')return Array.isArray(v)&&v.length>=p.minItems&&v.length<=p.maxItems&&v.every(x=>validate(p.items,x));
  if(Array.isArray(p.type))return v===null||typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v))||(typeof v==='string'&&Buffer.byteLength(v)<=1024);
  return false;
}
function worker(name,input){
  return new Promise((resolve,reject)=>{
    const child=spawn('/usr/bin/python3',['-I','/app/src/document-worker.py',name],{shell:false,detached:true,cwd:'/app',env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',HOME:'/tmp'},stdio:['pipe','pipe','pipe']});
    const chunks=[];let size=0,reason=null;
    const stop=message=>{reason??=message;if(child.pid){try{process.kill(-child.pid,'SIGKILL');}catch{child.kill('SIGKILL');}}};
    const timer=setTimeout(()=>stop('Document operation timed out; verify actual file state before retrying'),20000);
    child.stdout.on('data',b=>{size+=b.length;if(size>MAX_OUTPUT)stop('Document output exceeds limit');else chunks.push(b);});
    child.stderr.resume();
    child.stdin.on('error',()=>{});
    child.once('error',()=>{clearTimeout(timer);reject(Error('Document worker failed to start'));});
    child.once('close',code=>{
      clearTimeout(timer);
      if(reason||code!==0){reject(Error(reason||'Document worker failed'));return;}
      try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{reject(Error('Invalid worker result'));}
    });
    child.stdin.end(input);
  });
}
export function createDocumentBackend({writable=false}={}){
  const exposed=tools.filter(t=>writable||t.annotations.readOnlyHint);
  const allowed=new Set(exposed.map(t=>t.name));
  let active=false;
  return {tools:exposed,async execute(name,a){
    if(!allowed.has(name))return fail('Document tool unavailable');
    const schema=catalog.get(name).inputSchema;
    if(!a||typeof a!=='object'||Array.isArray(a)||!Object.keys(a).every(k=>Object.hasOwn(schema.properties,k)&&validate(schema.properties[k],a[k]))||!schema.required.every(k=>Object.hasOwn(a,k)))return fail('Invalid document arguments');
    if(active)return fail('Document worker busy');
    const input=JSON.stringify(a);
    if(Buffer.byteLength(input)>MAX_INPUT)return fail('Document request exceeds limit');
    active=true;
    try{
      const result=await worker(name,input);
      if(result.ok!==true)return fail(result.error||'Document operation failed');
      return ok(JSON.stringify(result.result));
    }catch(e){return fail(e.message);}finally{active=false;}
  }};
}
