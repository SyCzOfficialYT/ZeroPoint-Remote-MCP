import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink, link, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWorkspace } from '../src/workspace.mjs';

test('workspace tool lifecycle, explicit permissions, bounds and traversal',async t=>{
  const base=await mkdtemp(join(tmpdir(),'zp-workspace-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const root=join(base,'work');
  await mkdir(root);
  await writeFile(join(base,'outside.txt'),'outside');
  await writeFile(join(root,'hello.txt'),'hello world');
  const ro=await createWorkspace(root);
  assert.deepEqual(ro.tools.map(t=>t.name).sort(),['workspace_info','list_directory','get_file_info','read_file','read_text_range','read_multiple_files','search_files','search_text','start_search','get_more_search_results','list_searches','stop_search','list_directory_tree'].sort());
  assert.equal((await ro.execute('write_file',{path:'new.txt',content:'x'})).isError,true);
  const rw=await createWorkspace(root,{writable:true});
  assert.deepEqual(rw.tools.map(t=>t.name).sort(),[...ro.tools.map(t=>t.name),'create_directory','write_file','replace_file','copy_text_file','apply_text_edits','append_text_file','move_text_file'].sort());
  async function call(n,a){const r=await rw.execute(n,a);assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text);}
  async function deny(n,a){assert.equal((await rw.execute(n,a)).isError,true,n+' '+JSON.stringify(a));}
  const single=await rw.execute('read_file',{path:'hello.txt'});
  assert.notEqual(single.isError,true);
  assert.match(single.content[0].text,/^Path: hello\.txt\nSHA-256: [a-f0-9]{64}\nBytes: 11\n\nhello world$/);
  assert.equal((await call('list_directory',{path:'.'})).total,1);
  assert.equal((await call('get_file_info',{path:'hello.txt'})).bytes,11);
  await call('create_directory',{path:'sub'});
  const first=await call('write_file',{path:'sub/new.txt',content:'second'});
  await deny('write_file',{path:'sub/new.txt',content:'overwrite'});
  await deny('replace_file',{path:'sub/new.txt',content:'bad',expected_sha256:'0'.repeat(64)});
  const changed=await call('replace_file',{path:'sub/new.txt',content:'updated',expected_sha256:first.sha256});
  assert.notEqual(changed.sha256,first.sha256);
  assert.equal(await readFile(join(root,'sub','new.txt'),'utf8'),'updated');
  assert.equal((await call('read_multiple_files',{paths:['hello.txt','sub/new.txt']})).length,2);
  assert.equal((await call('search_text',{query:'updated'})).matches[0].path,'sub/new.txt');
  assert.equal((await call('search_files',{query:'new.txt'})).matches[0].path,'sub/new.txt');
  for(const path of ['../outside.txt','/etc/passwd','C:/Windows/system.ini','sub/../../outside.txt','sub\\..\\outside.txt'])await deny('read_file',{path});
  await deny('read_file',{path:'hello.txt',extra:true});
  await deny('write_file',{path:'big.txt',content:'é'.repeat(200000)});
  await writeFile(join(root,'binary'),Buffer.from([255,254]));
  await deny('read_file',{path:'binary'});
  if(process.platform!=='win32'){
    await symlink(join(base,'outside.txt'),join(root,'symlink'));
    await deny('read_file',{path:'symlink'});
    await symlink(base,join(root,'escape'));
    await deny('write_file',{path:'escape/pwn.txt',content:'x'});
    await link(join(base,'outside.txt'),join(root,'hardlink'));
    await deny('read_file',{path:'hardlink'});
  }
  assert.equal(await readFile(join(base,'outside.txt'),'utf8'),'outside');
});

test('portable background search and append',async t=>{
 const root=await mkdtemp(join(tmpdir(),'zp-search-'));
 const w=await createWorkspace(root,{writable:true});
 t.after(async()=>{w.close();await rm(root,{recursive:true,force:true});});
 const call=async(n,a)=>{const r=await w.execute(n,a);assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text);};
 const file=await call('write_file',{path:'example.txt',content:'before\nHello 123\nafter'});
 await call('append_text_file',{path:'example.txt',content:'\nhello 456',expected_sha256:file.sha256});
 const job=await call('start_search',{path:'.',pattern:'hello [0-9]+',search_type:'content',regex:1,ignore_case:1,context_lines:1});
 let page;
 for(let i=0;i<100;i++){page=await call('get_more_search_results',{id:job.id,length:1});if(page.state!=='running')break;await new Promise(r=>setTimeout(r,20));}
 assert.equal(page.state,'completed',JSON.stringify(page));assert.equal(page.count,2);assert.equal(page.results[0].line,2);
 assert.equal((await call('get_more_search_results',{id:job.id,offset:1})).results[0].line,4);
 assert.equal((await call('list_directory_tree',{path:'.',depth:2})).entries[0].path,'example.txt');
 const src=await call('get_file_info',{path:'example.txt'});assert.ok(src.bytes>0);
 const result=await w.execute('read_file',{path:'example.txt'});
 const hash=result.content[0].text.match(/SHA-256: ([a-f0-9]{64})/)[1];
 await call('move_text_file',{path:'example.txt',destination:'moved.txt',expected_sha256:hash});
 assert.equal((await w.execute('read_file',{path:'example.txt'})).isError,true);
 assert.equal((await call('list_directory_tree',{path:'.'})).entries[0].path,'moved.txt');
});

 test('atomic replacement preserves POSIX permissions', {skip:process.platform==='win32'}, async t=>{
 const {chmod,stat}=await import('node:fs/promises');
 const {createHash}=await import('node:crypto');
 const root=await mkdtemp(join(tmpdir(),'zp-mode-'));
 const w=await createWorkspace(root,{writable:true});
 t.after(async()=>{w.close();await rm(root,{recursive:true,force:true});});
 const p=join(root,'script.sh');await writeFile(p,'old');await chmod(p,0o751);
 const result=await w.execute('replace_file',{path:'script.sh',content:'new',expected_sha256:createHash('sha256').update('old').digest('hex')});
 assert.notEqual(result.isError,true,JSON.stringify(result));
 assert.equal((await stat(p)).mode & 0o777,0o751);
 assert.equal(await readFile(p,'utf8'),'new');
 });
