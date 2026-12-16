import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {desktopChordCodes,validateDesktopLiteral,windowsKeyboardCommand} from '../src/admin-engine.mjs';
test('common Windows and Linux keyboard vocabulary',()=>{
 assert.deepEqual(desktopChordCodes(['Control_L','Shift_L','s'],'win32'),[162,160,83]);
 assert.deepEqual(desktopChordCodes(['Control_L','Shift_L','s'],'linux'),[29,42,31]);
 assert.deepEqual(desktopChordCodes(['F11','F12'],'linux'),[87,88]);
 assert.deepEqual(desktopChordCodes(['F11','F12'],'win32'),[122,123]);
 assert.deepEqual(desktopChordCodes(['Super_L','r'],'win32'),[91,82]);
 for(const keys of [[],['bad'],['a','a'],['a','b','c','d','e'],['__proto__']])assert.throws(()=>desktopChordCodes(keys,'win32'));
});
test('literal Unicode and PowerShell data separation',()=>{
 const text='Grüße 日本語 +^%~(){} [] 😀';
 const a=windowsKeyboardCommand('type',{text});
 assert.equal(a.data.text,text);assert.ok(!a.script.includes(text));
 assert.match(a.script,/SendInput/);assert.doesNotMatch(a.script,/SendKeys/);
 assert.equal(validateDesktopLiteral('a\r\nb'),'a\nb');
 assert.throws(()=>validateDesktopLiteral('a\0b'));
 assert.throws(()=>validateDesktopLiteral('\ud800'));
 const b=windowsKeyboardCommand('chord',{keys:['Control_L','v']});
 assert.deepEqual(b.data.keys,[162,86]);assert.match(b.script,/::Chord/);
});
test('Windows native keyboard helper compiles without injecting any input',{skip:process.platform!=='win32'},()=>{
 const setup=windowsKeyboardCommand('type',{text:'fixture'}).script.split(';[ZPKeyboard]::Text')[0];
 const exe=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const command="$ErrorActionPreference='Stop';"+setup+";[Console]::Write('compiled')";
 const r=spawnSync(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{encoding:'utf8',timeout:30000});
 assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/compiled/);
});
