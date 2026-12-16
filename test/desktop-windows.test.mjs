import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createAdminBackend,parseX11ClientIds,parseKwinWindows,windowIdentity,windowsWindowCommand} from '../src/admin-engine.mjs';
const a={id:'0x12',pid:42,title:'Test Window',active:true};
const b={id:'0x24',pid:52,title:'Other Window',active:false};
test('EWMH parsing and identity do not depend on window position or focus',()=>{
 const r=parseX11ClientIds('_NET_CLIENT_LIST(WINDOW): window id # 0x00000012, 0x00000024');
 assert.deepEqual(r.ids,['0x12','0x24']);
 assert.equal(windowIdentity(a),windowIdentity({...a,active:false,bounds:{x:999}}));
 assert.notEqual(windowIdentity(a),windowIdentity({...a,title:'different'}));
 assert.throws(()=>parseX11ClientIds('_NET_CLIENT_LIST(WINDOW): window id # 0x12, 0x12'));
 assert.throws(()=>parseX11ClientIds('unexpected'));
});
test('native window activation rejects stale identity and requires foreground confirmation',async t=>{
 if(process.platform!=='linux'){t.skip('X11 mock');return}
 const root=await mkdtemp(join(tmpdir(),'zp-window-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 let active='0x12',actions=0,confirm=true;
 const engine=await createAdminBackend(root,{role:'operator',desktop:true},{runner:async(exe,args)=>{
  let stdout='';
  if(exe==='xprop')stdout=args[1]==='_NET_SUPPORTING_WM_CHECK'?'_NET_SUPPORTING_WM_CHECK(WINDOW): window id # 0x11':args[1]==='_NET_CLIENT_LIST'?'_NET_CLIENT_LIST(WINDOW): window id # 0x12, 0x24':'_NET_ACTIVE_WINDOW(WINDOW): window id # '+active;
  else if(exe==='xdotool'&&args[0]==='getwindowname')stdout=(args[1]===a.id?a:b).title;
  else if(exe==='xdotool'&&args[0]==='getwindowpid')stdout=String((args[1]===a.id?a:b).pid);
  else if(exe==='xdotool'&&args[0]==='windowactivate'){actions++;if(confirm)active=args[1];}
  return {code:0,stdout,stderr:''};
 }});t.after(()=>engine.close());
 const call=async(n,args={})=>{const r=await engine.execute(n,args);assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text)};
 const list=await call('desktop_windows');assert.equal(list.windows.length,2);
 const w=list.windows[1];const input={id:w.id,expected_identity_sha256:w.identityHash};
 assert.equal((await engine.execute('desktop_window_activate',{...input,expected_identity_sha256:'0'.repeat(64)})).isError,true);
 assert.equal(actions,0);
 assert.equal((await call('desktop_window_activate',input)).active,true);
 assert.equal(active,'0x24');
 confirm=false;active='0x12';
 assert.equal((await engine.execute('desktop_window_activate',input)).isError,true);
});
test('Windows helper separates arguments from PowerShell source',()=>{
 const target={id:'0x123',pid:42,title:"test';throw 'bad",identity:'123:class'};
 const script=windowsWindowCommand('activate',target);
 assert.ok(!script.includes(target.title));
 assert.match(script,/SetForegroundWindow/);
 assert.match(script,/GetForegroundWindow/);
 assert.throws(()=>windowsWindowCommand('close'));
});
test('Windows window helper compiles without enumerating or activating windows',{skip:process.platform!=='win32'},()=>{
 const script=windowsWindowCommand('list');
 const code=script.slice(script.indexOf("Add-Type -TypeDefinition '"),script.lastIndexOf(';$v='));
 const exe=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const command="$ErrorActionPreference='Stop';"+code+";[Console]::Write('compiled')";
 const r=spawnSync(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{encoding:'utf8',timeout:30000});
 assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/compiled/);
});

test('KWin native UUID inventory and stable identity validation',()=>{
 const w={id:'kwin:12345678-1234-1234-1234-123456789abc',pid:42,title:'Native Wayland Window',identity:'fixture.app',active:true};
 const list=parseKwinWindows({windows:[w],truncated:false});
 assert.equal(list.backend,'kde-wayland');
 assert.equal(list.windows[0].identityHash,windowIdentity(w));
 assert.equal(parseKwinWindows({windows:[{...w,active:false}],truncated:false}).windows[0].identityHash,windowIdentity(w));
 for(const windows of [[w,w],[{...w,id:'0x12'}],[{...w,pid:-1}],[{...w,active:1}],[{...w,title:'a'.repeat(513)}]])assert.throws(()=>parseKwinWindows({windows,truncated:false}));
});
