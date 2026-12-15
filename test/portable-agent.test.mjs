import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPortableBackend} from '../src/portable-agent.mjs';
test('portable agent defaults to scoped read-only without process tools',async t=>{
  const root=await mkdtemp(join(tmpdir(),'zp-portable-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'hello.txt'),'portable fixture');
  const b=await createPortableBackend(root);
  assert.deepEqual(b.tools.map(t=>t.name).sort(),['portable_info','workspace_info','list_directory','get_file_info','read_file','read_text_range','read_multiple_files','search_files','search_text','start_search','get_more_search_results','list_searches','stop_search','list_directory_tree'].sort());
  assert.ok(b.tools.every(x=>x.annotations.readOnlyHint));
  const info=JSON.parse((await b.execute('portable_info',{})).content[0].text);
  assert.equal(info.mode,'readonly');
  assert.equal(info.diagnostics,false);
  assert.equal(info.platform,process.platform);
  assert.match((await b.execute('read_file',{path:'hello.txt'})).content[0].text,/portable fixture/);
  assert.equal((await b.execute('read_file',{path:'../hello.txt'})).isError,true);
  assert.equal((await b.execute('write_file',{path:'x',content:'test'})).isError,true);
  assert.equal((await b.execute('start_process',{profile:'diagnostic'})).isError,true);
  const c=await createPortableBackend(root,{mode:'write',diagnostics:true});
  t.after(()=>c.close());
  assert.deepEqual(c.tools.map(t=>t.name).sort(),[...b.tools.map(t=>t.name),'create_directory','write_file','replace_file','copy_text_file','apply_text_edits','append_text_file','move_text_file','process_profiles','start_process','list_sessions','read_process_output','interact_with_process','terminate_process','runtime_info'].sort());
  assert.equal((await c.execute('write_file',{path:'fixture.txt',content:'test'})).isError,undefined);
  assert.equal((await c.execute('start_process',{profile:'shell'})).isError,true);
  assert.equal((await c.execute('portable_info',{unexpected:true})).isError,true);
  await assert.rejects(createPortableBackend(root,{mode:'all'}));
});

test('native bundle staging excludes secrets and legacy dependencies',async t=>{
  const {execFileSync}=await import('node:child_process');
  const {readFile,readdir}=await import('node:fs/promises');
  const {fileURLToPath}=await import('node:url');
  const parent=await mkdtemp(join(tmpdir(),'zp-bundle-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const target=join(parent,'bundle');
  const script=fileURLToPath(new URL('../scripts/prepare-native.mjs',import.meta.url));
  execFileSync(process.execPath,[script,target]);
  const pkg=JSON.parse(await readFile(join(target,'package.json'),'utf8'));
  assert.ok(pkg.dependencies.ws);
  assert.equal(pkg.dependencies['@wonderwhy-er/desktop-commander'],undefined);
  assert.deepEqual((await readdir(target)).sort(),['.gitignore','SHA256SUMS','package-lock.json','package.json','src','workspace'].sort());
  assert.match(await readFile(join(target,'workspace','hello.txt'),'utf8'),/P061/);
  assert.throws(()=>execFileSync(process.execPath,[script,target],{stdio:'pipe'}));
});

test('universal installer prepares a new native admin bundle',async t=>{
 const {execFileSync}=await import('node:child_process'),{readFile}=await import('node:fs/promises'),{fileURLToPath}=await import('node:url');
 const parent=await mkdtemp(join(tmpdir(),'zp-universal-'));t.after(()=>rm(parent,{recursive:true,force:true}));
 const target=join(parent,'bundle'),script=fileURLToPath(new URL('../scripts/install-universal.mjs',import.meta.url));
 execFileSync(process.execPath,[script,target,'admin','--prepare-only']);
 assert.match(await readFile(join(target,'SHA256SUMS'),'utf8'),/src\/admin-engine.mjs/);
 assert.throws(()=>execFileSync(process.execPath,[script,target,'admin','--prepare-only'],{stdio:'pipe'}));
});
