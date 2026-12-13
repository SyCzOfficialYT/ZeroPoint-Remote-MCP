import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execute, tools } from '../src/fixture-agent.mjs';

test('isolated probe only exposes fixed read-only operations',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'zp-probe-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'hello.txt'),'ZeroPoint acceptance fixture');
  assert.equal(tools.length,2);
  assert.ok(tools.every(tool=>tool.annotations.readOnlyHint && !tool.annotations.destructiveHint));
  assert.equal((await execute('probe_status',{},dir)).isError,undefined);
  assert.equal((await execute('read_fixture',{},dir)).content[0].text,'ZeroPoint acceptance fixture');
  assert.equal((await execute('read_fixture',{path:'../../etc/passwd'},dir)).isError,true);
  assert.equal((await execute('start_process',{},dir)).isError,true);
  await writeFile(join(dir,'hello.txt'),'x'.repeat(16385));
  assert.equal((await execute('read_fixture',{},dir)).isError,true);
  await rm(join(dir,'hello.txt'));
  assert.equal((await execute('read_fixture',{},dir)).isError,true);
  if(process.platform!=='win32'){
    await writeFile(join(dir,'other.txt'),'not the fixture');
    await symlink(join(dir,'other.txt'),join(dir,'hello.txt'));
    assert.equal((await execute('read_fixture',{},dir)).isError,true);
  }
});
