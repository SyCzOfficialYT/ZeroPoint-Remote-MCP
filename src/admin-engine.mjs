// P062–P072: locally configured administration backend. No shell evaluation.
import {spawn} from 'node:child_process';
import {cpus,totalmem,freemem,loadavg,uptime,platform,arch,tmpdir} from 'node:os';
import {lstat,realpath,open,link,unlink,statfs,readdir,readFile,rename,mkdtemp,rm,access} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,resolve,isAbsolute,dirname,relative,sep} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {createPortableBackend} from './portable-agent.mjs';

const MAX_BINARY=4*1024*1024, CHUNK=48*1024, MAX_OUT=128*1024;
const STREAM_MAX=128*1024*1024, STREAM_CHUNK=192*1024, STREAM_TTL=120000;
const check=(x,m)=>{if(!x)throw Error(m)};
const digest=b=>createHash('sha256').update(b).digest('hex');
const ok=x=>({content:[{type:'text',text:JSON.stringify(x)}]});
const fail=text=>({isError:true,content:[{type:'text',text}]});
const str=(max=128,pattern)=>({type:'string',minLength:1,maxLength:max,...(pattern?{pattern}:{})});
const integer=(min,max)=>({type:'integer',minimum:min,maximum:max});
const name=str(128,'^[A-Za-z0-9][A-Za-z0-9_.-]*$');
const sha=str(64,'^[a-f0-9]{64}$');
const choice=(...values)=>({type:'string',enum:values});
const descriptor=(name,description,properties={},required=[],readOnlyHint=true)=>({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint,destructiveHint:!readOnlyHint,openWorldHint:false}});
function validate(schema,a){
  check(a&&typeof a==='object'&&!Array.isArray(a),'Invalid arguments');
  check(Object.keys(a).every(k=>Object.hasOwn(schema.properties,k))&&schema.required.every(k=>Object.hasOwn(a,k)),'Unexpected or missing arguments');
  for(const [k,v] of Object.entries(a)){
    const p=schema.properties[k];
    if(p.type==='string')check(typeof v==='string'&&v.length>=(p.minLength??0)&&v.length<=(p.maxLength??65536)&&(!p.pattern||new RegExp(p.pattern).test(v))&&(!p.enum||p.enum.includes(v)),'Invalid '+k);
    else if(p.type==='integer')check(Number.isInteger(v)&&v>=p.minimum&&v<=p.maximum,'Invalid '+k);
    else if(p.type==='boolean')check(typeof v==='boolean','Invalid '+k);
    else if(p.type==='array')check(Array.isArray(v)&&v.length<=p.maxItems&&v.every(s=>typeof s==='string'&&s.length<=p.items.maxLength&&!s.includes('\0')),'Invalid '+k);
    else check(false,'Unsupported schema');
  }
}
function names(values,pattern){
  check(Array.isArray(values)&&values.length<=32&&values.every(x=>typeof x==='string'&&pattern.test(x))&&new Set(values).size===values.length,'Invalid local target allowlist');
  return new Set(values);
}
export function normalizePolicy(p={}){
  check(p&&typeof p==='object'&&!Array.isArray(p),'Invalid local policy');
  check(Object.keys(p).every(k=>['role','diagnostics','profiles','containers','units','desktop','gpu','profileJobs','terminal','sudoProfiles','jobHistory','unrestrictedTerminal'].includes(k)),'Unknown local policy key');
  const role=p.role??'viewer';
  check(['viewer','operator'].includes(role),'Invalid local role');
  check(p.diagnostics===undefined||typeof p.diagnostics==='boolean','Invalid diagnostics flag');
  check(p.desktop===undefined||typeof p.desktop==='boolean','Invalid desktop flag');
  check(p.gpu===undefined||typeof p.gpu==='boolean','Invalid GPU flag');
  check(p.profileJobs===undefined||typeof p.profileJobs==='boolean','Invalid profile jobs flag');
  check(p.terminal===undefined||typeof p.terminal==='boolean','Invalid terminal flag');
  check(p.sudoProfiles===undefined||typeof p.sudoProfiles==='boolean','Invalid sudo flag');
  check(p.sudoProfiles!==true||p.terminal===true,'Sudo requires explicit terminal opt-in');
  check(p.unrestrictedTerminal===undefined||typeof p.unrestrictedTerminal==='boolean','Invalid unrestricted terminal flag');
  check(p.unrestrictedTerminal!==true||(role==='operator'&&p.terminal===true),'Unrestricted terminal requires local operator and terminal opt-in');
  check(p.jobHistory===undefined||typeof p.jobHistory==='boolean','Invalid job history flag');
  const profiles=new Map();
  check(Array.isArray(p.profiles??[])&&(p.profiles??[]).length<=16,'Invalid profiles');
  for(const x of p.profiles??[]){
    check(x&&Object.keys(x).every(k=>['id','executable','args','timeoutMs','sudo','interactive','maxOutputBytes','cwd','toolchainEnv'].includes(k))&&typeof x.id==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(x.id)&&!profiles.has(x.id),'Invalid profile ID');
    check(typeof x.executable==='string'&&isAbsolute(x.executable)&&!x.executable.includes('\0'),'Absolute executable required');
    check(Array.isArray(x.args)&&x.args.length<=32&&x.args.every(v=>typeof v==='string'&&v.length<=1024&&!v.includes('\0')),'Invalid profile arguments');
    check(x.timeoutMs===undefined||Number.isInteger(x.timeoutMs)&&x.timeoutMs>=1000&&x.timeoutMs<=900000,'Invalid local profile timeout');
    check(x.sudo===undefined||typeof x.sudo==='boolean','Invalid profile sudo flag');
    check(x.sudo!==true||p.sudoProfiles===true,'Elevated profile not enabled');
    check(x.interactive===undefined||typeof x.interactive==='boolean','Invalid interactive flag');
    check(x.interactive!==true||x.sudo!==true,'Elevated interactive profiles are not supported');
    check(x.maxOutputBytes===undefined||Number.isInteger(x.maxOutputBytes)&&x.maxOutputBytes>=MAX_OUT&&x.maxOutputBytes<=2*1024*1024,'Invalid local output limit');
    const cwd=x.cwd??'.';
    check(typeof cwd==='string'&&cwd.length<=512&&(cwd==='.'||cwd.split('/').length<=24&&cwd.split('/').every(v=>/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.endsWith('.'))),'Invalid local profile workspace directory');
    check(x.toolchainEnv===undefined||typeof x.toolchainEnv==='boolean','Invalid toolchain environment flag');
    check(x.sudo!==true||cwd==='.'&&x.toolchainEnv!==true,'Elevated profile must not use a workspace directory or toolchain environment');
    profiles.set(x.id,{executable:x.executable,args:[...x.args],timeoutMs:x.timeoutMs??60000,sudo:x.sudo===true,interactive:x.interactive===true,maxOutputBytes:x.maxOutputBytes??MAX_OUT,cwd,toolchainEnv:x.toolchainEnv===true});
  }
  return {role,diagnostics:p.diagnostics===true,desktop:p.desktop===true,gpu:p.gpu===true,profileJobs:p.profileJobs===true,terminal:p.terminal===true,sudoProfiles:p.sudoProfiles===true,unrestrictedTerminal:p.unrestrictedTerminal===true,jobHistory:p.jobHistory===true,profiles,
    containers:names(p.containers??[],/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
    units:names(p.units??[],/^[A-Za-z0-9][A-Za-z0-9_.@-]{0,119}\.service$/)};
}
export function runFixed(executable,args,{cwd=process.cwd(),desktop=false,timeout=15000,binary=false,signal:abortSignal,onOutput,interactive=false,onChild,outputLimit=MAX_OUT,toolchainEnv=false}={}){
  return new Promise((resolve,reject)=>{
    if(abortSignal?.aborted){reject(Error('Command cancelled'));return;}
    const env={PATH:process.env.PATH??'/usr/bin:/bin',LANG:'C.UTF-8'};
    if(process.platform==='win32')env.SystemRoot=process.env.SystemRoot??'C:\\Windows';
    // No pairing tokens, agent config, Docker host override or inherited SSH agent.
    if(desktop)for(const k of ['DISPLAY','XAUTHORITY','HOME','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','YDOTOOL_SOCKET','DBUS_SESSION_BUS_ADDRESS','XDG_CURRENT_DESKTOP','TEMP','TMP','USERPROFILE'])if(process.env[k])env[k]=process.env[k];
    if(toolchainEnv)for(const k of ['HOME','CARGO_HOME','RUSTUP_HOME'])if(process.env[k])env[k]=process.env[k];
    const child=spawn(executable,args,{shell:false,windowsHide:true,cwd,env,stdio:[interactive?'pipe':'ignore','pipe','pipe'],detached:process.platform!=='win32'});
    child.stdin?.on('error',()=>{});
    onChild?.(child);
    let reason=null,bytes=0;const out=[],err=[];
    const stop=m=>{reason??=m;if(child.pid){try{if(process.platform!=='win32')process.kill(-child.pid,'SIGKILL');else child.kill('SIGKILL');}catch{}}};
    const timer=setTimeout(()=>stop('Command timeout; inspect state before retrying'),timeout);
    const abort=()=>stop('Command cancelled');
    abortSignal?.addEventListener('abort',abort,{once:true});
    if(abortSignal?.aborted)abort();
    const clean=()=>{clearTimeout(timer);abortSignal?.removeEventListener('abort',abort)};
    const collect=(dest,b,stream)=>{bytes+=b.length;if(bytes>(binary?MAX_BINARY:outputLimit))stop('Command output exceeded limit');else {dest.push(b);onOutput?.(b,stream)}};
    child.stdout.on('data',b=>collect(out,b,'stdout'));child.stderr.on('data',b=>collect(err,b,'stderr'));
    child.once('error',()=>{clean();reject(Error('Local executable unavailable'))});
    child.once('close',(code,signal)=>{clean();if(reason){reject(Error(reason));return;}
      resolve({code,signal,stdout:binary?Buffer.concat(out):Buffer.concat(out).toString('utf8'),stderr:Buffer.concat(err).toString('utf8')})});
  });
}
// Platform-independent OCR geometry. TSV is untrusted local parser output.
export function locateDesktopText(tsv,label,width,height,minConfidence=70){
  check(typeof tsv==='string'&&Buffer.byteLength(tsv)<=256*1024&&typeof label==='string'&&label.trim()&&label.length<=100,'Invalid OCR input');
  check(Number.isInteger(width)&&Number.isInteger(height)&&width>0&&height>0&&width<=16384&&height<=16384,'Invalid frame dimensions');
  const words=label.trim().toLowerCase().split(/\s+/u),lines=new Map();
  for(const line of tsv.split(/\r?\n/)){
    const c=line.split('\t');if(c[0]!=='5'||c.length!==12||!c[11].trim())continue;
    const [x,y,w,h,conf]=c.slice(6,11).map(Number);
    check([x,y,w,h].every(Number.isInteger)&&x>=0&&y>=0&&w>0&&h>0&&x+w<=width&&y+h<=height&&Number.isFinite(conf),'Invalid OCR geometry');
    const key=c.slice(1,5).join(':');
    if(!lines.has(key))lines.set(key,[]);
    lines.get(key).push({text:c[11].trim().toLowerCase(),x,y,w,h,conf});
  }
  const matches=[];
  for(const line of lines.values())for(let i=0;i+words.length<=line.length;i++){
    const a=line.slice(i,i+words.length);
    if(!a.every((x,j)=>x.text===words[j]))continue;
    const x=Math.min(...a.map(v=>v.x)),y=Math.min(...a.map(v=>v.y));
    const right=Math.max(...a.map(v=>v.x+v.w)),bottom=Math.max(...a.map(v=>v.y+v.h));
    matches.push({x,y,width:right-x,height:bottom-y,confidence:Math.min(...a.map(v=>v.conf))});
  }
  if(matches.length!==1)return {state:matches.length?'ambiguous':'not_found',matches:matches.length};
  if(matches[0].confidence<minConfidence)return {state:'low_confidence',matches:1};
  return {state:'unique',matches:1,box:matches[0]};
}
// Shared key vocabulary. Linux uses evdev codes; Windows uses virtual-key codes.
const linuxDesktopKeys={Escape:1,Return:28,Tab:15,Up:103,Down:108,Left:105,Right:106,Home:102,End:107,Page_Up:104,Page_Down:109,BackSpace:14,Delete:111,Insert:110,space:57,Control_L:29,Alt_L:56,Shift_L:42,Super_L:125};
const winDesktopKeys={Escape:27,Return:13,Tab:9,Up:38,Down:40,Left:37,Right:39,Home:36,End:35,Page_Up:33,Page_Down:34,BackSpace:8,Delete:46,Insert:45,space:32,Control_L:162,Alt_L:164,Shift_L:160,Super_L:91};
for(const [letters,start] of [['qwertyuiop',16],['asdfghjkl',30],['zxcvbnm',44]])for(let i=0;i<letters.length;i++)linuxDesktopKeys[letters[i]]=start+i;
for(let i=0;i<26;i++)winDesktopKeys[String.fromCharCode(97+i)]=65+i;
for(let i=0;i<10;i++){linuxDesktopKeys[String(i)]=i===0?11:i+1;winDesktopKeys[String(i)]=48+i;}
for(let i=1;i<=12;i++){linuxDesktopKeys['F'+i]=i<=10?58+i:76+i;winDesktopKeys['F'+i]=111+i;}
export function desktopChordCodes(keys,backend){
  const map=backend==='win32'?winDesktopKeys:backend==='linux'?linuxDesktopKeys:null;
  check(map&&Array.isArray(keys)&&keys.length>=1&&keys.length<=4&&new Set(keys).size===keys.length&&keys.every(k=>typeof k==='string'&&Object.hasOwn(map,k)),'Unsupported key chord');
  return keys.map(k=>map[k]);
}
export function validateDesktopLiteral(text){
  check(typeof text==='string'&&text.length>=1&&text.length<=1024&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text)&&!/[\uD800-\uDFFF]/u.test(text),'Invalid literal text');
  return text.replace(/\r\n?/g,'\n');
}
// SendInput preserves literal Unicode without SendKeys metacharacter interpretation.
const windowsInputType = String.raw`using System;
using System.Runtime.InteropServices;
public static class ZPKeyboard {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx,dy; public uint mouseData,dwFlags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk,scan; public uint flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct HARDWAREINPUT { public uint msg; public ushort low,high; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mouse; [FieldOffset(0)] public KEYBDINPUT key; [FieldOffset(0)] public HARDWAREINPUT hardware; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION data; }
  [DllImport("user32.dll",SetLastError=true)] static extern uint SendInput(uint count,INPUT[] input,int size);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  static INPUT Key(ushort vk,ushort scan,uint flags) { return new INPUT {type=1,data=new UNION {key=new KEYBDINPUT {vk=vk,scan=scan,flags=flags}}}; }
  static uint Extended(ushort vk) { return (vk>=33 && vk<=40)||vk==45||vk==46||vk==91?1u:0u; }
  static void Send(INPUT[] events) {
    uint sent=SendInput((uint)events.Length,events,Marshal.SizeOf(typeof(INPUT)));
    if(sent==(uint)events.Length)return;
    // Release only keys pressed by the partially accepted batch.
    var pending=new System.Collections.Generic.List<INPUT>();
    for(int i=0;i<sent;i++){
      var v=events[i];var k=v.data.key;
      if((k.flags&2)==0)pending.Add(v);
      else for(int j=pending.Count-1;j>=0;j--)if(pending[j].data.key.vk==k.vk&&pending[j].data.key.scan==k.scan){pending.RemoveAt(j);break;}
    }
    for(int i=pending.Count-1;i>=0;i--){var v=pending[i];v.data.key.flags|=2;SendInput(1,new INPUT[]{v},Marshal.SizeOf(typeof(INPUT)));}
    throw new InvalidOperationException("Keyboard input not fully accepted");
  }
  public static void Chord(int[] keys) {
    foreach(int k in new int[]{16,17,18,91,92})if((GetAsyncKeyState(k)&0x8000)!=0)throw new InvalidOperationException("Modifier already held");
    foreach(int k in keys)if((GetAsyncKeyState(k)&0x8000)!=0)throw new InvalidOperationException("Key already held");
    var events=new INPUT[keys.Length*2];
    for(int i=0;i<keys.Length;i++){ushort k=(ushort)keys[i];events[i]=Key(k,0,Extended(k));events[events.Length-i-1]=Key(k,0,Extended(k)|2);}
    Send(events);
  }
  public static void Text(string text) {
    foreach(int k in new int[]{16,17,18,91,92})if((GetAsyncKeyState(k)&0x8000)!=0)throw new InvalidOperationException("Modifier already held");
    var events=new INPUT[text.Length*2];
    for(int i=0;i<text.Length;i++){
      char c=text[i];ushort vk=c==10?(ushort)13:c==9?(ushort)9:(ushort)0;
      ushort scan=vk==0?(ushort)c:(ushort)0;uint flags=vk==0?4u:0u;
      events[i*2]=Key(vk,scan,flags);events[i*2+1]=Key(vk,scan,flags|2);
    }
    Send(events);
  }
}`;
export function windowsKeyboardCommand(action,args){
  if(action==='type')return {data:{text:validateDesktopLiteral(args.text)},script:"Add-Type -TypeDefinition '"+windowsInputType+"';[ZPKeyboard]::Text([string]$a.text);[Console]::Write('ok')"};
  check(action==='key'||action==='chord','Unsupported keyboard action');
  const keys=desktopChordCodes(action==='key'?[args.key]:args.keys,'win32');
  return {data:{keys},script:"Add-Type -TypeDefinition '"+windowsInputType+"';[ZPKeyboard]::Chord([int[]]$a.keys);[Console]::Write('ok')"};
}
// Window IDs are scoped to one live desktop session, not permanent application IDs.
export function windowIdentity(window){
  return digest(Buffer.from(JSON.stringify([window.id,window.pid,window.title,window.identity??''])));
}
export function parseX11ClientIds(text){
  check(typeof text==='string'&&Buffer.byteLength(text)<=256*1024,'Invalid X11 client listing');
  const m=/_NET_CLIENT_LIST(?:\(WINDOW\))?: window id #(.*)/i.exec(text);
  check(m,'EWMH client list unavailable');
  const values=m[1].trim()?m[1].trim().split(/\s*,\s*/):[];
  check(values.every(v=>/^0x[0-9a-f]{1,8}$/i.test(v)),'Invalid X11 window ID');
  const ids=values.map(v=>'0x'+BigInt(v).toString(16));
  check(new Set(ids).size===ids.length&&!ids.includes('0x0'),'Invalid duplicate or null window');
  return {ids:ids.slice(0,128),truncated:ids.length>128};
}
const windowsWindowType=String.raw`using System;
using System.Text;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ZPWindows {
 public class Window { public string id {get;set;} public int pid {get;set;} public string title {get;set;} public string identity {get;set;} public bool active {get;set;} }
 delegate bool EnumProc(IntPtr h,IntPtr data);
 [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f,IntPtr data);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h,int cmd);
 static Window Describe(IntPtr h) {
  if(h==IntPtr.Zero||!IsWindowVisible(h))return null;
  var title=new StringBuilder(513);if(GetWindowText(h,title,title.Capacity)==0)return null;
  uint pid;GetWindowThreadProcessId(h,out pid);if(pid==0)return null;
  string start=null;try{using(var p=Process.GetProcessById((int)pid)){start=p.StartTime.ToUniversalTime().Ticks.ToString();}}catch{}
  var cls=new StringBuilder(257);GetClassName(h,cls,cls.Capacity);
  return new Window{id="0x"+h.ToInt64().ToString("x"),pid=(int)pid,title=title.ToString(),identity=start==null?"":start+":"+cls.ToString(),active=GetForegroundWindow()==h};
 }
 public static Window[] List(){
  var list=new List<Window>();
  EnumWindows(delegate(IntPtr h,IntPtr d){var w=Describe(h);if(w!=null)list.Add(w);return list.Count<129;},IntPtr.Zero);
  return list.ToArray();
 }
 public static bool Activate(string id,int pid,string title,string identity){
  if(String.IsNullOrEmpty(identity))return false;
  IntPtr h=new IntPtr(Convert.ToInt64(id.Substring(2),16));
  var w=Describe(h);
  if(w==null||w.pid!=pid||w.title!=title||w.identity!=identity)return false;
  if(IsIconic(h))ShowWindowAsync(h,9);
  if(GetForegroundWindow()!=h)SetForegroundWindow(h);
  for(int i=0;i<20;i++){if(GetForegroundWindow()==h)return true;System.Threading.Thread.Sleep(50);}
  return false;
 }
}`;
export function windowsWindowCommand(action,args={}){
  check(action==='list'||action==='activate','Unsupported window action');
  const data=Buffer.from(JSON.stringify(args),'utf8').toString('base64');
  return ["$ErrorActionPreference='Stop'","[Console]::OutputEncoding=[Text.Encoding]::UTF8","if(-not [Environment]::UserInteractive){throw 'Interactive session required'}","$a=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+data+"'))|ConvertFrom-Json","Add-Type -TypeDefinition '"+windowsWindowType+"'",action==='list'?"$v=@([ZPWindows]::List());[Console]::Write((ConvertTo-Json -InputObject $v -Compress -Depth 4))":"$ok=[ZPWindows]::Activate([string]$a.id,[int]$a.pid,[string]$a.title,[string]$a.identity);[Console]::Write((ConvertTo-Json -InputObject @{active=$ok} -Compress))"].join(';');
}
// KWin-specific, fixed local adapter. No caller-supplied script source.
const kwinWindowHelper=String.raw`import json,sys,tempfile,secrets,os
from gi.repository import Gio,GLib
request=json.loads(sys.argv[1])
action=request.get("action")
if action not in ("list","activate","geometry"):raise ValueError("Invalid KWin operation")
bus=Gio.bus_get_sync(Gio.BusType.SESSION,None)
def call(dest,path,iface,method,sig=None,values=()):
 return bus.call_sync(dest,path,iface,method,GLib.Variant(sig,values) if sig else None,None,Gio.DBusCallFlags.NONE,2500,None).unpack()
owner=call("org.freedesktop.DBus","/org/freedesktop/DBus","org.freedesktop.DBus","GetNameOwner","(s)",("org.kde.KWin",))[0]
def unlocked():
 return call("org.freedesktop.ScreenSaver","/ScreenSaver","org.freedesktop.ScreenSaver","GetActive")==(False,)
if not unlocked():raise RuntimeError("Interactive desktop is locked")
name=bus.get_unique_name();loop=GLib.MainLoop();result=[]
xml='<node><interface name="org.zeropoint.Result"><method name="Deliver"><arg type="s" direction="in"/></method></interface></node>'
info=Gio.DBusNodeInfo.new_for_xml(xml)
def deliver(conn,sender,path,iface,method,params,invocation):
 value=params.unpack()[0]
 if sender==owner and len(value.encode("utf-8"))<=262144 and not result:
  result.append(json.loads(value));invocation.return_value(None);loop.quit()
 else:invocation.return_dbus_error("org.zeropoint.Denied","Invalid result")
reg=bus.register_object("/org/zeropoint/Result",info.interfaces[0],deliver,None,None)
# Fixed local script. User-controlled title and ID are encoded as JSON data, never code.
script=r"""
(function(){
const req=REQUEST;
function describe(w) {
 if(!w||w.deleted||!w.managed||w.specialWindow||!(w.normalWindow||w.dialog||w.utility))return null;
 const id=String(w.internalId).toLowerCase().replace(/[{}]/g,"");
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))return null;
 return {id:"kwin:"+id,pid:Number(w.pid),title:String(w.caption).slice(0,512),identity:String(w.resourceClass).slice(0,256),active:!!w.active};
}
const windows=workspace.windowList();
let rows=[],target=null;
for(let i=0;i<windows.length;i++){
 const w=windows[i],d=describe(w);
 if(!d)continue;
 if(req.action==="activate"&&d.id===req.id&&d.pid===req.pid&&d.title===req.title&&d.identity===req.identity&&d.pid>0)target=w;
 if(rows.length<129)rows.push(d);
}
let value;
if(req.action==="geometry"){
 const p=workspace.cursorPos;
 value={outputs:workspace.screens.map(o=>({name:String(o.name),geometry:{x:o.geometry.x,y:o.geometry.y,width:o.geometry.width,height:o.geometry.height}})),cursor:{x:p.x,y:p.y}};
}else if(req.action==="list")value={windows:rows.slice(0,128),truncated:rows.length>128};
else {
 if(target)workspace.activeWindow=target;
 const a=describe(workspace.activeWindow);
 value={active:!!(target&&a&&a.id===req.id&&a.pid===req.pid&&a.title===req.title&&a.identity===req.identity)};
}
callDBus(DESTINATION,"/org/zeropoint/Result","org.zeropoint.Result","Deliver",JSON.stringify(value));
})();
"""
script=script.replace("DESTINATION",json.dumps(name),1).replace("REQUEST",json.dumps(request,ensure_ascii=True),1)
plugin="zp-"+secrets.token_hex(12)
with tempfile.TemporaryDirectory(prefix="zp-kwin-") as d:
 p=os.path.join(d,"operation.js")
 with open(p,"x",encoding="utf-8") as f:f.write(script)
 os.chmod(p,0o600)
 loaded=False
 try:
  idx=call(owner,"/Scripting","org.kde.kwin.Scripting","loadScript","(ss)",(p,plugin))[0]
  if idx<0:raise RuntimeError("KWin script load failed")
  loaded=True
  if not unlocked():raise RuntimeError("Interactive desktop is locked")
  call(owner,"/Scripting/Script"+str(idx),"org.kde.kwin.Script","run")
  GLib.timeout_add(3500,lambda:(loop.quit(),False)[1]);loop.run()
  if not result:raise RuntimeError("KWin did not return a result")
 finally:
  if loaded:
   if call(owner,"/Scripting","org.kde.kwin.Scripting","unloadScript","(s)",(plugin,))!=(True,):raise RuntimeError("KWin script cleanup not confirmed")
  bus.unregister_object(reg)
print(json.dumps(result[0],ensure_ascii=True,separators=(",",":")))
`;
export function parseKwinWindows(raw){
  check(raw&&Array.isArray(raw.windows)&&raw.windows.length<=128&&typeof raw.truncated==='boolean','Invalid KWin inventory');
  const windows=raw.windows.map(w=>{
    check(w&&typeof w.id==='string'&&/^kwin:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(w.id)&&Number.isSafeInteger(w.pid)&&w.pid>=0&&typeof w.title==='string'&&w.title.length<=512&&typeof w.identity==='string'&&w.identity.length<=256&&typeof w.active==='boolean','Invalid KWin window record');
    return {...w,identityHash:windowIdentity(w)};
  });
  check(new Set(windows.map(w=>w.id)).size===windows.length,'Duplicate KWin IDs');
  return {backend:'kde-wayland',windows,truncated:raw.truncated};
}
// Single-output geometry is deliberately conservative until mixed-scale monitor mapping exists.
export function kwinCaptureMapping(raw,width,height){
  check(raw&&Array.isArray(raw.outputs)&&raw.outputs.length===1,'Guarded KDE input requires exactly one output');
  const o=raw.outputs[0],g=o.geometry,p=raw.cursor;
  check(typeof o.name==='string'&&o.name.length>0&&o.name.length<=128&&g&&g.x===0&&g.y===0&&Number.isInteger(g.width)&&Number.isInteger(g.height)&&g.width>0&&g.height>0&&g.width<=16384&&g.height<=16384,'Unsupported KDE output geometry');
  check(Number.isInteger(width)&&Number.isInteger(height)&&width>0&&height>0&&width<=16384&&height<=16384,'Invalid capture geometry');
  const sx=width/g.width,sy=height/g.height;
  check(sx>=0.5&&sx<=4&&sy>=0.5&&sy<=4&&Math.abs(width-g.width*sy)<=Math.max(3,sy*2),'Capture and logical output aspect do not match');
  check(p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<g.width&&p.y>=0&&p.y<g.height,'Invalid compositor cursor');
  return {name:o.name,width,height,logicalWidth:g.width,logicalHeight:g.height,sx,sy,cursor:{x:p.x,y:p.y}};
}
export function kwinLogicalTarget(mapping,box){
  const {x,y,width,height}=box;
  check([x,y,width,height].every(Number.isInteger)&&x>=0&&y>=0&&width>=8&&height>=8&&x+width<=mapping.width&&y+height<=mapping.height,'Invalid or too small OCR target');
  return {x:Math.floor((x+width/2)/mapping.sx),y:Math.floor((y+height/2)/mapping.sy)};
}
export function kwinRelativeCorrection(cursor,target,gain={x:1,y:1}){
  const correction=(axis)=>{
    const d=target[axis]-cursor[axis];
    if(Math.abs(d)<=1)return 0;
    const g=Math.max(.25,Math.min(4,gain[axis]));
    return Math.sign(d)*Math.max(1,Math.min(240,Math.round(Math.abs(d)*.7/g)));
  };
  return {x:correction('x'),y:correction('y')};
}
export function kwinCursorInside(mapping,box,target){
  const {cursor,sx,sy}=mapping;
  const x=cursor.x*sx,y=cursor.y*sy;
  return Math.abs(cursor.x-target.x)<=1&&Math.abs(cursor.y-target.y)<=1&&x>=box.x+2&&x<box.x+box.width-2&&y>=box.y+2&&y<box.y+box.height-2;
}
// A stable, non-activating visual indicator. No screenshot contents are retained.
const overlayLinux=String.raw`#include <QApplication>
#include <QWindow>
#include <QBackingStore>
#include <QPainter>
#include <QPainterPath>
#include <QScreen>
#include <QSocketNotifier>
#include <QTimer>
#ifdef ZP_LAYER_SHELL
#include <LayerShellQt/Window>
#endif
#include <iostream>
#include <memory>
#include <vector>
// One closed curve shares both the falloff and the colour ramp at every join.
static void paintFrame(QPainter &p,int w,int h){
 const qreal side=qMin(w,h);
 const qreal spread=qMin(side/8.,qBound(10.,side*.012,24.));
 const qreal inset=spread*.37;
 const qreal radius=qMin(side/3.,qBound(22.,side*.035,56.));
 QPainterPath frame;
 frame.addRoundedRect(QRectF(inset,inset,w-2*inset,h-2*inset),radius,radius);
 p.setCompositionMode(QPainter::CompositionMode_SourceOver);
 p.setRenderHint(QPainter::Antialiasing);
 QLinearGradient ramp(0,0,1,1);
 ramp.setCoordinateMode(QGradient::ObjectBoundingMode);
 ramp.setColorAt(0,QColor(55,215,255));
 ramp.setColorAt(.5,QColor(71,142,255));
 ramp.setColorAt(1,QColor(165,81,255));
 const auto stroke=[&](qreal width,qreal opacity){
  p.setOpacity(opacity);
  p.strokePath(frame,QPen(QBrush(ramp),width,Qt::SolidLine,Qt::RoundCap,Qt::RoundJoin));
 };
 for(int i=12;i>=1;--i)stroke(spread*i/4.,.012+.012*(12-i));
 stroke(qMax(2.,spread*.22),.95);
 p.setOpacity(1);
}
class Edge: public QWindow {
 QBackingStore store{this};
 void draw(){
  if(!isExposed())return;
  store.resize(size());QRegion region(QRect(QPoint(),size()));store.beginPaint(region);
  QPainter p(store.paintDevice());p.setCompositionMode(QPainter::CompositionMode_Source);p.fillRect(QRect(QPoint(),size()),Qt::transparent);
  paintFrame(p,width(),height());
  p.end();store.endPaint();store.flush(region);
 }
 public:
 Edge(QScreen *screen,bool wayland){
  setTitle("ZeroPoint Visual Session");setScreen(screen);
  QSurfaceFormat f;f.setAlphaBufferSize(8);setFormat(f);
  setFlags(Qt::FramelessWindowHint|Qt::WindowStaysOnTopHint|Qt::Tool|Qt::WindowTransparentForInput|Qt::WindowDoesNotAcceptFocus);
  if(wayland){
#ifdef ZP_LAYER_SHELL
   auto l=LayerShellQt::Window::get(this);
   l->setScreen(screen);l->setScope("zeropoint-visual-session");
   l->setLayer(LayerShellQt::Window::LayerOverlay);
   l->setKeyboardInteractivity(LayerShellQt::Window::KeyboardInteractivityNone);
   l->setActivateOnShow(false);l->setExclusiveZone(-1);
   l->setAnchors(LayerShellQt::Window::Anchors(LayerShellQt::Window::AnchorTop)|LayerShellQt::Window::AnchorBottom|LayerShellQt::Window::AnchorLeft|LayerShellQt::Window::AnchorRight);
   l->setDesiredSize(QSize(0,0));
#else
   qFatal("Wayland requires layer shell");
#endif
  }
  if(!wayland)connect(screen,&QScreen::geometryChanged,this,[this](const QRect &r){setGeometry(r);});
  setGeometry(screen->geometry());show();
 }
 void exposeEvent(QExposeEvent*) override{draw();}
 void resizeEvent(QResizeEvent*) override{draw();}
};
int main(int argc,char**argv){
 QApplication app(argc,argv);app.setQuitOnLastWindowClosed(false);
 bool wayland=QGuiApplication::platformName().contains("wayland");
 std::vector<std::unique_ptr<Edge>> windows;
 for(auto s:app.screens())windows.push_back(std::make_unique<Edge>(s,wayland));
 if(windows.empty())return 1;
 QSocketNotifier pipe(0,QSocketNotifier::Read);
 QObject::connect(&pipe,&QSocketNotifier::activated,&app,&QCoreApplication::quit);
 QTimer::singleShot(600,&app,[&](){for(auto &w:windows)if(!w->isExposed()){app.exit(2);return;}std::cout<<"READY"<<std::endl;});
 return app.exec();
}
`;
const overlayWindows=String.raw`$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;
public class ZPEdge:Form {
 public static volatile bool Done=false;
 public static void WatchOwner(){var t=new System.Threading.Thread(()=>{try{Console.In.ReadLine();}finally{Done=true;}});t.IsBackground=true;t.Start();}
 public ZPEdge(Rectangle bounds) {
  FormBorderStyle=FormBorderStyle.None; ShowInTaskbar=false; TopMost=true;
  StartPosition=FormStartPosition.Manual; Bounds=bounds;
  AutoScaleMode=AutoScaleMode.None;
 }
 protected override bool ShowWithoutActivation {get{return true;}}
 protected override CreateParams CreateParams {get{var p=base.CreateParams;p.ExStyle|=0x08000000|0x80|0x20|0x80000;return p;}}
 [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 public static void UsePhysicalPixels(){try{SetThreadDpiAwarenessContext(new IntPtr(-4));}catch(EntryPointNotFoundException){}}
 [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
 [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
 [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
 [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
 [System.Runtime.InteropServices.DllImport("user32.dll",SetLastError=true)]
 static extern bool UpdateLayeredWindow(IntPtr wnd,IntPtr dest,ref Point pos,ref Size size,IntPtr dc,ref Point origin,int key,ref uint blend,int flags);
 public static Bitmap RenderFrame(int w,int h){
  float side=Math.Min(w,h),spread=Math.Min(side/8f,Math.Max(10f,Math.Min(24f,side*.012f)));
  float inset=spread*.37f,diameter=2*Math.Min(side/3f,Math.Max(22f,Math.Min(56f,side*.035f)));
  float right=w-inset-diameter,bottom=h-inset-diameter;
  var image=new Bitmap(w,h,System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
  using(var g=Graphics.FromImage(image))
  using(var path=new GraphicsPath())
  using(var ramp=new LinearGradientBrush(new Rectangle(0,0,w,h),Color.Cyan,Color.Blue,45f,true)){
   g.SmoothingMode=SmoothingMode.AntiAlias;
   path.AddArc(inset,inset,diameter,diameter,180,90);
   path.AddArc(right,inset,diameter,diameter,270,90);
   path.AddArc(right,bottom,diameter,diameter,0,90);
   path.AddArc(inset,bottom,diameter,diameter,90,90);
   path.CloseFigure();
   for(int i=12;i>=0;i--){
    int a=i==0?242:(int)(255*(.012+.012*(12-i)));
    ramp.InterpolationColors=new ColorBlend(3){
     Colors=new[]{Color.FromArgb(a,55,215,255),Color.FromArgb(a,71,142,255),Color.FromArgb(a,165,81,255)},
     Positions=new[]{0f,.5f,1f}};
    using(var pen=new Pen(ramp,i==0?Math.Max(2f,spread*.22f):spread*i/4f)){
     pen.LineJoin=LineJoin.Round;g.DrawPath(pen,path);
    }
   }
  }
  return image;
 }
 public void Present(Rectangle bounds){
  Point pos=bounds.Location,origin=Point.Empty;Size size=bounds.Size;
  uint blend=0x01ff0000; // AC_SRC_OVER, constant alpha 255, AC_SRC_ALPHA
  using(var frame=RenderFrame(size.Width,size.Height)){
   IntPtr dc=CreateCompatibleDC(IntPtr.Zero),bitmap=IntPtr.Zero,old=IntPtr.Zero;
   try{
    bitmap=frame.GetHbitmap(Color.FromArgb(0));
    old=SelectObject(dc,bitmap);
    if(!UpdateLayeredWindow(Handle,IntPtr.Zero,ref pos,ref size,dc,ref origin,0,ref blend,2))
     throw new System.ComponentModel.Win32Exception(System.Runtime.InteropServices.Marshal.GetLastWin32Error());
   }finally{
    if(old!=IntPtr.Zero)SelectObject(dc,old);
    if(bitmap!=IntPtr.Zero)DeleteObject(bitmap);
    DeleteDC(dc);
   }
  }
 }
}
'@
[ZPEdge]::UsePhysicalPixels()
$forms=@()
foreach($screen in [Windows.Forms.Screen]::AllScreens){$f=New-Object ZPEdge($screen.Bounds);$f.Present($screen.Bounds);$f.Show();$forms+= $f}
if($forms.Count -eq 0){throw 'No interactive monitors'}
[ZPEdge]::WatchOwner()
$t=New-Object Windows.Forms.Timer
$t.Interval=200
$t.Add_Tick({if([ZPEdge]::Done){[Windows.Forms.Application]::Exit()}})
$t.Start()
[Console]::WriteLine('READY')
[Windows.Forms.Application]::Run()
`;
export class VisualSession {
  constructor({start,grace=5000}={}){this.start=start;this.grace=grace;this.child=null;this.starting=null;this.timer=null;this.active=0;this.closed=false;this.lastError=null;}
  status(){const visible=!!this.child?.alive();return {active:this.active>0||visible,operations:this.active,indicatorVisible:visible,mode:visible||this.active?this.mode??null:null,lastError:this.lastError,mandatory:true};}
  async acquire(mode){
    if(this.closed)throw Error('Visual session closed');
    clearTimeout(this.timer);this.active++;this.mode=mode;
    let released=false;
    const release=()=>{if(released)return;released=true;this.active--;if(!this.active&&!this.closed){clearTimeout(this.timer);this.timer=setTimeout(()=>this.stop(),this.grace);this.timer.unref();}};
    try{
      if(!this.child?.alive()){
        if(!this.starting)this.starting=(async()=>{const child=await this.start();if(this.closed){child.stop();throw Error('Visual session closed');}this.child=child;this.lastError=null;})().finally(()=>{this.starting=null;});
        await this.starting;
      }
      if(!this.child?.alive())throw Error('Indicator stopped');
      return release;
    }catch(e){this.lastError=String(e.message);release();throw Error('Visual indicator unavailable: '+this.lastError);}
  }
  async withSession(mode,fn){const release=await this.acquire(mode);try{return await fn();}finally{release();}}
  stop(){clearTimeout(this.timer);const c=this.child;this.child=null;if(c)c.stop();}
  close(){this.closed=true;this.stop();}
}
async function startVisualIndicator(){
  let helperDir=null,helper=null;
  if(process.platform!=='win32'){
    helperDir=await mkdtemp(join(tmpdir(),'zp-overlay-'));
    helper=join(helperDir,'overlay');
    try{
      const source=join(helperDir,'overlay.cpp');const f=await open(source,'wx',0o600);try{await f.writeFile(overlayLinux)}finally{await f.close()}
      const flags=await runFixed('pkg-config',['--cflags','--libs','Qt6Widgets']);
      check(flags.code===0,'Qt6 development dependencies unavailable');
      const r=await runFixed('g++',['-std=c++17','-O2','-fPIC',source,'-o',helper,...flags.stdout.trim().split(/\s+/),...(process.env.WAYLAND_DISPLAY?['-DZP_LAYER_SHELL','-lLayerShellQtInterface']:[])],{timeout:60000});
      check(r.code===0,'Layer-shell overlay build failed: '+r.stderr.slice(0,1000));
    }catch(e){await rm(helperDir,{recursive:true,force:true});throw e;}
  }

  return new Promise((resolve,reject)=>{
    const win=process.platform==='win32';
    const exe=win?join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe'):helper;
    const args=win?['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(overlayWindows,'utf16le').toString('base64')]:[];
    const env={PATH:process.env.PATH??'/usr/bin:/bin'};
    for(const k of ['HOME','DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS','XDG_CURRENT_DESKTOP','SystemRoot','TEMP','TMP','USERPROFILE'])if(process.env[k])env[k]=process.env[k];
    if(!win&&env.WAYLAND_DISPLAY)env.QT_QPA_PLATFORM='wayland';
    const c=spawn(exe,args,{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
    c.stdin.on('error',()=>{});
    let ready=false,buf='';
    const stop=()=>{c.stdin.end();const t=setTimeout(()=>{if(c.exitCode===null)c.kill();},1500);t.unref();};
    const timer=setTimeout(()=>{stop();reject(Error('Indicator startup timeout'));},8000);
    let stderr='';
    c.stderr.on('data',b=>{stderr=(stderr+b.toString()).slice(-2048);});
    c.once('error',e=>{if(helperDir)rm(helperDir,{recursive:true,force:true}).catch(()=>{});clearTimeout(timer);reject(e);});
    c.once('exit',()=>{if(helperDir)rm(helperDir,{recursive:true,force:true}).catch(()=>{});clearTimeout(timer);if(!ready)reject(Error('Indicator exited before readiness'+(stderr.trim()?': '+stderr.trim():'')));});
    c.stdout.on('data',b=>{if(ready)return;buf+=b.toString();if(buf.length>4096){stop();reject(Error('Unexpected indicator output'));return;}if(buf.split(/\r?\n/).includes('READY')){ready=true;clearTimeout(timer);resolve({stop,alive:()=>c.exitCode===null&&c.signalCode===null});}});
  });
}
function cpuSnapshot(){let total=0,idle=0;for(const c of cpus()){for(const v of Object.values(c.times))total+=v;idle+=c.times.idle}return {total,idle}}
// Polling must neither start nor extend a live session. Unknown actions stay covered.
const passiveVisualCalls=new Set([
  'desktop_status','admin_info','runtime_info','workspace_info','native_capabilities',
  'telemetry','monitor_history','gpu_info','command_profiles','process_profiles','terminal_commands',
  'native_job_status','native_job_list','list_profile_jobs','list_sessions','list_searches','shared_terminal_list',
  // These handlers own the reference, so do not wrap the lease in a second one.
  'visual_session_begin','visual_session_end'
]);
export async function createAdminBackend(root,rawPolicy={},options={}){
  const policy=normalizePolicy(rawPolicy),operator=policy.role==='operator';
  const visualRequired=operator&&policy.desktop&&['linux','win32'].includes(platform());
  const visual=new VisualSession({start:options.runner?async()=>({stop(){},alive:()=>true}):startVisualIndicator});
  const base=await createPortableBackend(root,{mode:operator?'write':'readonly',diagnostics:operator&&policy.diagnostics,nativeSessions:operator&&policy.terminal&&policy.unrestrictedTerminal,applicationAdapters:options.applicationAdapters??{},historyFile:operator&&policy.jobHistory&&options.historyPath?join(dirname(options.historyPath),'native-job-history.json'):null,visualAcquire:visualRequired?mode=>visual.acquire(mode):null});
  const canonical=await realpath(root);
  const exec=options.runner??runFixed;
  const catalog=new Map(),handlers=new Map(),visualLeases=new Map();
  const add=(d,fn)=>{catalog.set(d.name,d);handlers.set(d.name,fn)};
  const run=(exe,args,opts={})=>exec(exe,args,{cwd:canonical,...opts});
  async function runProfile(p,opts={}){
    let cwd=canonical;
    if(p.sudo)return run('/usr/bin/sudo',['-n','-k','--',p.executable,...p.args],{...opts,cwd:'/'});
    if(p.cwd!=='.')for(const part of p.cwd.split('/')){
      cwd=join(cwd,part);const info=await lstat(cwd);
      check(info.isDirectory()&&!info.isSymbolicLink()&&await realpath(cwd)===cwd,'Invalid profile workspace directory');
    }
    return run(p.executable,p.args,{...opts,cwd,toolchainEnv:p.toolchainEnv});
  }
  const safeName=n=>{check(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(n)&&!/[. ]$/.test(n)&&! /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(n),'Unsafe filename');return join(canonical,n)};
  async function binaryRead(n){
    const p=safeName(n),s=await lstat(p);
    check(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=MAX_BINARY,'Unsupported binary file');
    const f=await open(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{const x=await f.stat();check(x.isFile()&&x.nlink===1&&x.dev===s.dev&&x.ino===s.ino,'File changed');
      const b=Buffer.alloc(MAX_BINARY+1);let i=0;
      while(i<b.length){const r=await f.read(b,i,b.length-i,null);if(!r.bytesRead)break;i+=r.bytesRead}
      check(i<=MAX_BINARY,'File too large');return b.subarray(0,i);
    }finally{await f.close()}
  }
  async function publish(n,b){
    check(b.length<=MAX_BINARY,'File too large');const p=safeName(n);
    const temp=join(canonical,'.zp-'+randomBytes(16).toString('hex')+'.tmp');
    const f=await open(temp,'wx',0o600);
    try{try{await f.writeFile(b);await f.sync()}finally{await f.close()}await link(temp,p)}
    finally{await unlink(temp).catch(()=>{})}
    return {filename:n,bytes:b.length,sha256:digest(b)};
  }
  let previous=cpuSnapshot(),history=[],sampling=false;
  async function sample(){
    if(sampling)return history.at(-1);
    sampling=true;
    try{const now=cpuSnapshot(),delta=now.total-previous.total;
      const cpuPercent=delta>0?Math.max(0,Math.min(100,100*(1-(now.idle-previous.idle)/delta))):null;
      previous=now;let disk=null;
      try{const s=await statfs(canonical);disk={totalBytes:s.blocks*s.bsize,availableBytes:s.bavail*s.bsize}}catch{}
      const item={time:new Date().toISOString(),cpuPercent,cores:cpus().length,memoryTotal:totalmem(),memoryFree:freemem(),load:loadavg(),uptimeSeconds:uptime(),disk};
      history.push(item);if(history.length>120)history.shift();return item;
    }finally{sampling=false}
  }
  await sample();const interval=setInterval(()=>void sample().catch(()=>{}),5000);interval.unref();
  add(descriptor('admin_info','List enabled local administration capabilities and release.',{},[]),()=>({engine:'0.6-rc.3',platform:platform(),arch:arch(),role:policy.role,desktop:policy.desktop,containers:[...policy.containers],units:[...policy.units],profiles:[...policy.profiles.keys()],profileJobs:operator&&policy.profileJobs&&platform()==='linux',terminal:operator&&policy.terminal&&platform()==='linux',sudoProfiles:operator&&policy.terminal&&policy.sudoProfiles&&platform()==='linux',unrestrictedTerminal:operator&&policy.terminal&&policy.unrestrictedTerminal&&platform()==='linux',jobHistory:operator&&policy.profileJobs&&policy.jobHistory&&platform()==='linux',scope:policy.unrestrictedTerminal?'local account and OS-authorized sudo; unrestricted terminal is not a sandbox':'local account, dedicated workspace; no OS privilege granted'}));
  add(descriptor('telemetry','CPU, memory, uptime, load and workspace filesystem metrics.'),()=>history.at(-1));
  add(descriptor('monitor_history','Recent local telemetry samples, nominal five-second interval.',{limit:integer(1,120)}),a=>({samples:history.slice(-(a.limit??30)),intervalMs:5000}));
  if(policy.gpu)add(descriptor('gpu_info','Read AMD Linux DRM GPU telemetry and optional NVIDIA telemetry.'),async()=>{
    const amd=[];let nvidia=null;
    if(platform()==='linux'){
      const cards=await readdir('/sys/class/drm').catch(()=>[]);
      for(const card of cards.filter(x=>/^card[0-9]+$/.test(x)).slice(0,16)){
        const dev='/sys/class/drm/'+card+'/device';
        async function value(file){try{const v=(await readFile(join(dev,file),'utf8')).trim();return /^\d+$/.test(v)?Number(v):null}catch{return null}}
        try{if((await readFile(join(dev,'vendor'),'utf8')).trim()!=='0x1002')continue}catch{continue}
        amd.push({card,utilizationPercent:await value('gpu_busy_percent'),vramUsedBytes:await value('mem_info_vram_used'),vramTotalBytes:await value('mem_info_vram_total')});
      }
    }
    try{const r=await run('nvidia-smi',['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu','--format=csv,noheader,nounits']);if(r.code===0)nvidia=r.stdout}catch{}
    return {amd,nvidia,available:amd.length>0||nvidia!==null};
  });
  const ordinaryProfiles=[...policy.profiles].filter(([,p])=>!p.sudo);
  if(operator){
    add(descriptor('command_profiles','List operator-configured fixed command profile IDs.'),()=>({profiles:ordinaryProfiles.map(([id])=>id)}));
    add(descriptor('run_profile','Execute a locally defined fixed executable and argument list. No remote command text.',{profile:name},['profile'],false),a=>{
      const p=policy.profiles.get(a.profile);check(p&&!p.sudo,'Profile not approved');return runProfile(p);
    });
  }
  // Exact profiles are the default. The owner may locally opt into unrestricted argv; OS sudo policy still applies.
  if(operator&&policy.terminal&&platform()==='linux'){
    const approved=[...policy.profiles.values()].filter(p=>!p.sudo||policy.sudoProfiles);
    add(descriptor('terminal_commands','List locally approved exact terminal commands. Never place secrets in profiles.'),()=>({commands:approved.map(p=>({executable:p.executable,args:p.args,sudo:p.sudo})),sudoEnabled:policy.sudoProfiles,unrestrictedTerminal:policy.unrestrictedTerminal}));
    add(descriptor('terminal_execute',policy.unrestrictedTerminal?'Execute any absolute executable with explicit arguments as the local account or via OS-authorized noninteractive sudo. Full host access in this opt-in mode.':'Execute an exact locally approved command with no shell evaluation. Elevated commands require explicit local sudo policy.',{executable:str(1024),args:{type:'array',maxItems:32,items:{type:'string',maxLength:10000}},sudo:{type:'boolean'}},['executable','args','sudo'],false),async a=>{
      const matches=approved.filter(p=>p.executable===a.executable&&p.sudo===a.sudo&&p.args.length===a.args.length&&p.args.every((v,i)=>v===a.args[i]));
      let p;
      if(policy.unrestrictedTerminal){
        check(isAbsolute(a.executable)&&!a.executable.includes('\0'),'Absolute executable required');
        check(!a.sudo||policy.sudoProfiles,'Sudo is not enabled locally');
        p={executable:a.executable,args:[...a.args],sudo:a.sudo,cwd:'.',timeoutMs:15000,toolchainEnv:false};
      }else{check(matches.length===1,'Terminal command not approved or ambiguous');p=matches[0];}
      // -k with a command ignores cached authentication; -n never prompts.
      // No password is accepted or stored. Local sudoers must explicitly authorize the exact operation.
      const opts={timeout:Math.min(p.timeoutMs,15000)};
      const r=await runProfile(p,opts);
      return {...r,sudo:p.sudo};
    });
  }
  // P073: optional bounded, non-blocking Linux jobs using only locally approved profiles.
  const jobs=new Map();let closed=false;
  const jobView=j=>({id:j.id,profile:j.profile,state:j.state,startedAt:j.startedAt,finishedAt:j.finishedAt,exitCode:j.exitCode,signal:j.signal,error:j.error,bytes:j.bytes,interactive:j.interactive??false,stdinClosed:j.stdinClosed??true,maxOutputBytes:j.maxOutputBytes??MAX_OUT,recovered:j.recovered??false,previousBytes:j.previousBytes??null,outputPersisted:false});
  let historyQueue=Promise.resolve(),historyError=false,historyPath=null;
  const jobRecord=j=>({id:j.id,profile:j.profile,state:j.state,startedAt:j.startedAt,finishedAt:j.finishedAt,exitCode:j.exitCode,signal:j.signal,bytes:j.bytes});
  if(operator&&policy.profileJobs&&policy.jobHistory&&platform()==='linux'){
    check(typeof options.historyPath==='string'&&isAbsolute(options.historyPath),'Private local job history path required');
    const candidate=resolve(options.historyPath),parent=dirname(candidate),parentInfo=await lstat(parent);
    check(parentInfo.isDirectory()&&!parentInfo.isSymbolicLink()&&(parentInfo.mode&0o077)===0&&await realpath(parent)===parent,'Private history directory required');
    const rel=relative(canonical,candidate);check(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel),'Job history must be outside workspace');
    historyPath=candidate;
    try{
      const meta=await lstat(historyPath);
      check(meta.isFile()&&!meta.isSymbolicLink()&&meta.nlink===1&&(meta.mode&0o077)===0&&meta.size<=65536,'Invalid private job history');
      const saved=JSON.parse(await readFile(historyPath,'utf8'));
      check(saved.version===1&&Array.isArray(saved.jobs)&&saved.jobs.length<=8,'Invalid job history format');
      const states=['running','cancelling','succeeded','failed','timed_out','cancelled','interrupted'];
      for(const row of saved.jobs){
        check(row&&/^[a-f0-9]{32}$/.test(row.id)&&!jobs.has(row.id)&&typeof row.profile==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(row.profile)&&states.includes(row.state)&&typeof row.startedAt==='string'&&row.startedAt.length<=64&&Number.isInteger(row.bytes)&&row.bytes>=0&&row.bytes<=2*1024*1024,'Invalid persisted job record');
        const interrupted=row.state==='running'||row.state==='cancelling';
        jobs.set(row.id,{...jobRecord(row),state:interrupted?'interrupted':row.state,finishedAt:interrupted?new Date().toISOString():row.finishedAt,error:null,bytes:0,previousBytes:row.bytes,chunks:[],interactive:false,stdinClosed:true,maxOutputBytes:MAX_OUT,recovered:true});
      }
    }catch(e){if(e.code!=='ENOENT')throw e}
  }
  function persistHistory(){
    if(!historyPath)return Promise.resolve();
    const records=[...jobs.values()].map(j=>({...jobRecord(j),bytes:j.previousBytes??j.bytes}));
    const data=JSON.stringify({version:1,jobs:records})+'\n';
    const target=historyPath;
    const work=historyQueue.then(async()=>{
      const temp=target+'.'+randomBytes(8).toString('hex')+'.tmp';
      const f=await open(temp,'wx',0o600);
      try{try{await f.writeFile(data);await f.sync()}finally{await f.close()}await rename(temp,target)}
      finally{await unlink(temp).catch(()=>{})}
      historyError=false;
    });
    historyQueue=work.catch(()=>{historyError=true;console.error('ZeroPoint job history write failed')});
    return work;
  }
  if(historyPath)await persistHistory();
  if(operator&&policy.profileJobs&&platform()==='linux'){
    const jobId=str(32,'^[a-f0-9]{32}$');
    const getJob=id=>{const j=jobs.get(id);check(j,'Unknown profile job');return j};
    const active=j=>j.state==='running'||j.state==='cancelling';
    add(descriptor('start_profile_job','Start a locally configured fixed profile without blocking other tool calls. No remote command or arguments.',{profile:name},['profile'],false),async a=>{
      check(!closed,'Backend closing');
      const p=policy.profiles.get(a.profile);check(p&&!p.sudo,'Profile not approved');
      check([...jobs.values()].filter(active).length<2,'Profile job capacity reached');
      if(jobs.size>=8){const ended=[...jobs.values()].find(j=>!active(j));check(ended,'Job history full');jobs.delete(ended.id)}
      const j={id:randomBytes(16).toString('hex'),profile:a.profile,state:'running',startedAt:new Date().toISOString(),finishedAt:null,exitCode:null,signal:null,error:null,bytes:0,chunks:[],interactive:p.interactive,stdinClosed:!p.interactive,inputBytes:0,maxOutputBytes:p.maxOutputBytes,child:null,controller:new AbortController()};
      const release=visualRequired?await visual.acquire('profile:'+a.profile):()=>{};
      jobs.set(j.id,j);
      try{await persistHistory()}catch(e){jobs.delete(j.id);release();throw e}
      const onOutput=b=>{if(j.bytes+b.length<=j.maxOutputBytes){j.chunks.push(Buffer.from(b));j.bytes+=b.length}};
      void Promise.resolve().then(()=>runProfile(p,{timeout:p.timeoutMs,signal:j.controller.signal,onOutput,interactive:p.interactive,outputLimit:p.maxOutputBytes,onChild:child=>{j.child=child}})).then(r=>{
        j.exitCode=r.code;j.signal=r.signal;j.state=r.code===0?'succeeded':'failed';
      }).catch(e=>{j.error=String(e.message).slice(0,512);j.state=j.controller.signal.aborted?'cancelled':j.error.startsWith('Command timeout')?'timed_out':'failed'}).finally(()=>{j.stdinClosed=true;j.child=null;j.finishedAt=new Date().toISOString();release();void persistHistory().catch(()=>{})});
      return jobView(j);
    });
    add(descriptor('list_profile_jobs','List bounded local job history and actual process states.'),()=>({jobs:[...jobs.values()].map(jobView),maxRunning:2,maxHistory:8,maxOutputBytes:2*1024*1024,historyEnabled:!!historyPath,historyError}));
    add(descriptor('read_profile_job','Read a bounded byte page of merged job output, with exact base64 and UTF-8 preview.',{id:jobId,offset:integer(0,2*1024*1024)},['id']),a=>{
      const j=getJob(a.id),offset=a.offset??0;check(offset<=j.bytes,'Offset exceeds available output');
      const b=Buffer.concat(j.chunks,j.bytes).subarray(offset,offset+8192);
      return {...jobView(j),nextOffset:offset+b.length,output:b.toString('utf8'),base64:b.toString('base64'),complete:!active(j)&&offset+b.length===j.bytes};
    });
    {
      add(descriptor('write_profile_job','Send bounded literal stdin to an explicitly interactive, non-elevated local profile. No passwords or shell escalation.',{id:jobId,text:{type:'string',maxLength:4096},close_stdin:{type:'boolean'}},['id','text'],false),a=>{
        const j=getJob(a.id);check(j.state==='running'&&j.interactive&&!j.stdinClosed&&j.child?.stdin&&!j.child.stdin.destroyed&&!j.child.stdin.writableEnded,'Job does not accept input');
        const size=Buffer.byteLength(a.text);
        check(size<=4096&&j.inputBytes+size<=65536,'Input limit reached');
        j.inputBytes+=size;
        if(a.close_stdin){j.stdinClosed=true;j.child.stdin.end(a.text)}else j.child.stdin.write(a.text);
        return {acceptedBytes:size,stdinClosed:j.stdinClosed};
      });
    }
    add(descriptor('cancel_profile_job','Request cancellation of a job started by this agent.',{id:jobId},['id'],false),a=>{
      const j=getJob(a.id);if(j.state==='running'){j.state='cancelling';j.controller.abort();void persistHistory().catch(()=>{})}return jobView(j);
    });
  }
  add(descriptor('binary_info','Return size and SHA-256 of a bounded file in the dedicated workspace.',{filename:name},['filename']),async a=>{const b=await binaryRead(a.filename);return {filename:a.filename,bytes:b.length,sha256:digest(b)}});
  add(descriptor('download_chunk','Read a verified binary file chunk as base64.',{filename:name,offset:integer(0,MAX_BINARY),expected_sha256:sha},['filename','offset','expected_sha256']),async a=>{
    const b=await binaryRead(a.filename);check(digest(b)===a.expected_sha256,'Revision mismatch');check(a.offset<=b.length,'Offset exceeds file');
    const chunk=b.subarray(a.offset,a.offset+CHUNK);return {base64:chunk.toString('base64'),nextOffset:a.offset+chunk.length,eof:a.offset+chunk.length===b.length};
  });
  // P075: bounded disk-backed transfers; never load the whole artifact into RAM.
  const streams=new Map();
  const streamId=str(32,'^[a-f0-9]{32}$');
  const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs&&a.nlink===b.nlink;
  const streamView=s=>({id:s.id,filename:s.filename,bytes:s.size,nextOffset:s.offset,chunkBytes:STREAM_CHUNK,sha256:s.sha});
  async function dropStream(s){
    streams.delete(s.id);
    await s.file.close().catch(()=>{});
    if(s.temp)await unlink(s.temp).catch(()=>{});
  }
  async function expireStreams(){
    for(const s of streams.values())if(Date.now()-s.touched>STREAM_TTL)await dropStream(s);
  }
  async function getStream(id,kind){
    await expireStreams();const s=streams.get(id);check(s&&s.kind===kind,'Transfer unavailable');
    s.touched=Date.now();return s;
  }
  async function hashHandle(f,size){
    const h=createHash('sha256'),buf=Buffer.alloc(1024*1024);let offset=0;
    while(offset<size){
      const {bytesRead}=await f.read(buf,0,Math.min(buf.length,size-offset),offset);
      check(bytesRead>0,'Unexpected end of file');h.update(buf.subarray(0,bytesRead));offset+=bytesRead;
    }
    return h.digest('hex');
  }
  add(descriptor('stream_download_begin','Open a bounded verified artifact download; fixed workspace filename, no external paths.',{filename:name},['filename']),async a=>{
    check(!closed,'Backend closing');await expireStreams();check(streams.size<2,'Transfer capacity reached');
    const p=safeName(a.filename),before=await lstat(p);
    check(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size<=STREAM_MAX,'Unsupported artifact');
    const f=await open(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{
      const meta=await f.stat();check(meta.isFile()&&sameFile(before,meta),'Artifact changed');
      const sha=await hashHandle(f,meta.size);check(sameFile(meta,await f.stat()),'Artifact changed');
      const s={id:randomBytes(16).toString('hex'),kind:'download',filename:a.filename,size:meta.size,offset:0,sha,file:f,meta,p,touched:Date.now()};
      streams.set(s.id,s);return streamView(s);
    }catch(e){await f.close().catch(()=>{});throw e}
  });
  add(descriptor('stream_download_chunk','Read the next verified artifact chunk; verify final SHA-256 on the receiving client.',{id:streamId,offset:integer(0,STREAM_MAX)},['id','offset']),async a=>{
    const s=await getStream(a.id,'download');
    check(a.offset===s.offset,'Unexpected offset');
    try{
      check(sameFile(s.meta,await s.file.stat())&&sameFile(s.meta,await lstat(s.p)),'Artifact changed');
      const length=Math.min(STREAM_CHUNK,s.size-s.offset),b=Buffer.alloc(length);let got=0;
      while(got<length){const r=await s.file.read(b,got,length-got,s.offset+got);check(r.bytesRead>0,'Unexpected end of file');got+=r.bytesRead}
      check(sameFile(s.meta,await s.file.stat())&&sameFile(s.meta,await lstat(s.p)),'Artifact changed');
      s.offset+=got;const eof=s.offset===s.size;
      const result={base64:b.toString('base64'),nextOffset:s.offset,eof,sha256:s.sha};
      if(eof)await dropStream(s);return result;
    }catch(e){await dropStream(s);throw e}
  });
  add(descriptor('stream_download_close','Close an unfinished read-only download session.',{id:streamId},['id']),async a=>{
    const s=await getStream(a.id,'download');await dropStream(s);return {closed:true};
  });
  if(operator){
    add(descriptor('stream_upload_begin','Start a disk-backed create-only artifact upload with expected size and SHA-256.',{filename:name,bytes:integer(0,STREAM_MAX),sha256:sha},['filename','bytes','sha256'],false),async a=>{
      check(!closed,'Backend closing');await expireStreams();check(streams.size<2,'Transfer capacity reached');
      const p=safeName(a.filename);
      try{await lstat(p);throw Error('Destination already exists')}catch(e){if(e.code!=='ENOENT')throw e}
      const id=randomBytes(16).toString('hex'),temp=join(canonical,'.zp-stream-'+id+'.tmp');
      const f=await open(temp,'wx+',0o600);
      const s={id,kind:'upload',filename:a.filename,size:a.bytes,offset:0,sha:a.sha256,file:f,temp,p,touched:Date.now()};
      streams.set(id,s);return streamView(s);
    });
    add(descriptor('stream_upload_chunk','Write the next ordered base64 artifact chunk to private staging.',{id:streamId,offset:integer(0,STREAM_MAX),base64:str(262144,'^[A-Za-z0-9+/]+={0,2}$')},['id','offset','base64'],false),async a=>{
      const s=await getStream(a.id,'upload');check(a.offset===s.offset,'Unexpected offset');
      const b=Buffer.from(a.base64,'base64');
      check(b.length>0&&b.length<=STREAM_CHUNK&&b.toString('base64')===a.base64&&s.offset+b.length<=s.size,'Invalid chunk');
      let written=0;
      try{
        while(written<b.length){const r=await s.file.write(b,written,b.length-written,s.offset+written);check(r.bytesWritten>0,'Short write');written+=r.bytesWritten}
        s.offset+=written;return {nextOffset:s.offset};
      }catch(e){await dropStream(s);throw e}
    });
    add(descriptor('stream_upload_finish','Verify staged artifact size and SHA-256 before atomic create-only publication.',{id:streamId},['id'],false),async a=>{
      const s=await getStream(a.id,'upload');check(s.offset===s.size,'Incomplete transfer');
      try{
        await s.file.sync();const meta=await s.file.stat();
        check(meta.isFile()&&meta.nlink===1&&meta.size===s.size&&sameFile(meta,await lstat(s.temp)),'Staged artifact changed');
        check(await hashHandle(s.file,s.size)===s.sha,'Checksum mismatch');
        check(sameFile(meta,await s.file.stat())&&sameFile(meta,await lstat(s.temp)),'Staged artifact changed');
        await link(s.temp,s.p);
        return {filename:s.filename,bytes:s.size,sha256:s.sha,verified:true};
      }finally{await dropStream(s)}
    });
    add(descriptor('stream_upload_cancel','Discard an unfinished staged upload.',{id:streamId},['id'],false),async a=>{
      const s=await getStream(a.id,'upload');await dropStream(s);return {cancelled:true};
    });
  }
  // A bounded in-memory transfer, with explicit SHA-256 and atomic create-only publication.
  const uploads=new Map();let buffered=0;
  function expire(){for(const [id,u] of uploads)if(Date.now()-u.touched>120000){buffered-=u.size;uploads.delete(id)}}
  if(operator){
    add(descriptor('copy_file','Copy a verified bounded workspace file to a new name.',{filename:name,destination:name,expected_sha256:sha},['filename','destination','expected_sha256'],false),async a=>{
      const b=await binaryRead(a.filename);check(digest(b)===a.expected_sha256,'Revision mismatch');return publish(a.destination,b);
    });
    add(descriptor('edit_text','Replace exactly one literal text occurrence using a verified file revision.',{path:str(512),find:str(65536),replacement:{type:'string',maxLength:65536},expected_sha256:sha},['path','find','replacement','expected_sha256'],false),async a=>{
      const r=await base.execute('read_multiple_files',{paths:[a.path]});check(!r.isError,'Read failed');
      const [x]=JSON.parse(r.content[0].text);check(x.sha256===a.expected_sha256,'Revision mismatch');
      const pos=x.content.indexOf(a.find);check(pos>=0&&x.content.indexOf(a.find,pos+1)===-1,'Expected exactly one occurrence');
      const out=await base.execute('replace_file',{path:a.path,content:x.content.slice(0,pos)+a.replacement+x.content.slice(pos+a.find.length),expected_sha256:a.expected_sha256});
      check(!out.isError,out.content?.[0]?.text??'Replace failed');return JSON.parse(out.content[0].text);
    });
    add(descriptor('upload_begin','Begin a create-only binary transfer to the dedicated workspace.',{filename:name,bytes:integer(0,MAX_BINARY),sha256:sha},['filename','bytes','sha256'],false),a=>{
      expire();safeName(a.filename);check(uploads.size<2&&buffered+a.bytes<=MAX_BINARY*2,'Transfer capacity reached');
      const id=randomBytes(16).toString('hex');uploads.set(id,{filename:a.filename,size:a.bytes,sha:a.sha256,buffer:Buffer.alloc(a.bytes),offset:0,touched:Date.now()});buffered+=a.bytes;return {id,chunkBytes:CHUNK};
    });
    const idProp=str(32,'^[a-f0-9]{32}$');
    add(descriptor('upload_chunk','Append one ordered base64 chunk to a transfer.',{id:idProp,offset:integer(0,MAX_BINARY),base64:str(65536,'^[A-Za-z0-9+/]+={0,2}$')},['id','offset','base64'],false),a=>{
      expire();const u=uploads.get(a.id);check(u,'Transfer unavailable');check(a.offset===u.offset,'Unexpected offset');
      const b=Buffer.from(a.base64,'base64');check(b.toString('base64')===a.base64&&b.length<=CHUNK&&u.offset+b.length<=u.size,'Invalid chunk');
      b.copy(u.buffer,u.offset);u.offset+=b.length;u.touched=Date.now();return {nextOffset:u.offset};
    });
    add(descriptor('upload_finish','Verify complete binary content and create file without overwrite.',{id:idProp},['id'],false),async a=>{
      expire();const u=uploads.get(a.id);check(u,'Transfer unavailable');check(u.offset===u.size&&digest(u.buffer)===u.sha,'Incomplete transfer or checksum mismatch');
      uploads.delete(a.id);buffered-=u.size;return publish(u.filename,u.buffer);
    });
    add(descriptor('upload_cancel','Discard an unfinished in-memory transfer.',{id:idProp},['id'],false),a=>{const u=uploads.get(a.id);check(u,'Transfer unavailable');uploads.delete(a.id);buffered-=u.size;return {cancelled:true}});
  }
  if(policy.containers.size){
    add(descriptor('docker_status','Inspect state of one locally approved container.',{container:name},['container']),a=>{check(policy.containers.has(a.container),'Container not approved');return run('docker',['inspect','--format','{{json .State}}',a.container])});
    add(descriptor('docker_logs','Read recent logs of an approved container; logs may contain sensitive data.',{container:name,lines:integer(1,200)},['container']),a=>{check(policy.containers.has(a.container),'Container not approved');return run('docker',['logs','--tail',String(a.lines??50),a.container])});
    if(operator)add(descriptor('docker_action','Start, stop or restart an approved container.',{container:name,action:choice('start','stop','restart')},['container','action'],false),a=>{check(policy.containers.has(a.container),'Container not approved');return run('docker',[a.action,a.container])});
  }
  if(policy.units.size){
    add(descriptor('service_status','Read selected properties of an approved systemd service.',{unit:name},['unit']),a=>{check(policy.units.has(a.unit),'Service not approved');return run('systemctl',['show','--no-pager','--property=Id,ActiveState,SubState,MainPID',a.unit])});
    if(operator)add(descriptor('service_action','Start, stop or restart one approved systemd service.',{unit:name,action:choice('start','stop','restart')},['unit','action'],false),a=>{check(policy.units.has(a.unit),'Service not approved');return run('systemctl',['--no-ask-password',a.action,a.unit])});
  }
  if(operator&&['linux','win32'].includes(platform())){
    // Visible interactive desktop only; no permission escalation.
    const win=platform()==='win32',wayland=!!process.env.WAYLAND_DISPLAY&&!options.runner;
    const kde=wayland&&/kde|plasma/i.test(process.env.XDG_CURRENT_DESKTOP??'');
    const success=r=>{check(r.code===0,'Desktop operation failed');return r;};
    async function mouseMove(x,y){return success(await run(wayland?'ydotool':'xdotool',wayland?['mousemove','--absolute','-x',String(x),'-y',String(y)]:['mousemove',String(x),String(y)],{desktop:true}));}
    async function linuxKeyChord(keys){
      const codes=desktopChordCodes(keys,'linux');
      if(wayland)return success(await run('ydotool',['key',...codes.map(k=>k+':1'),...codes.slice().reverse().map(k=>k+':0')],{desktop:true}));
      return success(await run('xdotool',['key',keys.join('+')],{desktop:true}));
    }
    async function windowsDesktop(action,a={}){
      const keyboard=['type','key','chord'].includes(action)?windowsKeyboardCommand(action,a):null;
      const encoded=Buffer.from(JSON.stringify(keyboard?keyboard.data:a),'utf8').toString('base64');
      const script=[
        "$ErrorActionPreference='Stop'",
        "Add-Type -AssemblyName System.Windows.Forms,System.Drawing",
        "$a=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+encoded+"'))|ConvertFrom-Json",
        "if(-not [Environment]::UserInteractive){throw 'Interactive desktop required'}",
        "Add-Type -Name Mouse -Namespace ZP -MemberDefinition '[System.Runtime.InteropServices.DllImport(\"user32.dll\")] public static extern void mouse_event(uint f,uint x,uint y,uint data,System.UIntPtr extra); [System.Runtime.InteropServices.DllImport(\"user32.dll\")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value);'",
        "if([ZP.Mouse]::SetThreadDpiAwarenessContext([IntPtr](-4)) -eq [IntPtr]::Zero){throw 'Physical desktop coordinates unavailable'}",
        "$screen=[Windows.Forms.SystemInformation]::VirtualScreen",
        "function Set-ZPPoint([int]$x,[int]$y){if($x -lt 0 -or $y -lt 0 -or $x -ge $screen.Width -or $y -ge $screen.Height){throw 'Point outside capture'};$p=[Drawing.Point]::new(($screen.X+$x),($screen.Y+$y));if(-not ([Windows.Forms.Screen]::AllScreens | Where-Object {$_.Bounds.Contains($p)})){throw 'Point outside monitors'};[Windows.Forms.Cursor]::Position=$p;if([Windows.Forms.Cursor]::Position -ne $p){throw 'Pointer position not confirmed'}}",
        action==='clipboard_get'?"[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Console]::Write([Windows.Forms.Clipboard]::GetText())":
        action==='clipboard_set'?"[Windows.Forms.Clipboard]::SetText([string]$a.text);[Console]::Write('ok')":
        action==='scroll'?"[ZP.Mouse]::mouse_event(2048,0,0,([uint32]([int64]($a.steps*120) -band 4294967295)),[UIntPtr]::Zero);[Console]::Write('ok')":
        action==='drag'?"Set-ZPPoint $a.x $a.y;[ZP.Mouse]::mouse_event(2,0,0,0,[UIntPtr]::Zero);try{Start-Sleep -Milliseconds 100;Set-ZPPoint $a.to_x $a.to_y;Start-Sleep -Milliseconds 100}finally{[ZP.Mouse]::mouse_event(4,0,0,0,[UIntPtr]::Zero)};[Console]::Write('ok')":
        action==='snapshot'?"$b=$screen;$img=New-Object Drawing.Bitmap($b.Width,$b.Height);$g=[Drawing.Graphics]::FromImage($img);try{$g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size);$m=New-Object IO.MemoryStream;try{$img.Save($m,[Drawing.Imaging.ImageFormat]::Png);[Console]::Write([Convert]::ToBase64String($m.ToArray()))}finally{$m.Dispose()}}finally{$g.Dispose();$img.Dispose()}":
        action==='move'||action==='click'?"Set-ZPPoint $a.x $a.y;"+(action==='click'?"$down=@(2,32,8)[([int]$a.button)-1];[ZP.Mouse]::mouse_event($down,0,0,0,[UIntPtr]::Zero);[ZP.Mouse]::mouse_event(($down*2),0,0,0,[UIntPtr]::Zero);":"")+"[Console]::Write('ok')":
        keyboard?keyboard.script:(()=>{throw Error('Unsupported Windows desktop action')})()
      ].join(';');
      const exe=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      const r=await run(exe,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{desktop:true,timeout:30000,outputLimit:8*1024*1024});
      check(r.code===0,'Windows desktop operation failed');return r;
    }
    async function windowsWindowCall(action,args={}){
      const exe=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      const script=windowsWindowCommand(action,args);
      const r=success(await run(exe,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{desktop:true,timeout:30000,outputLimit:256*1024}));
      return JSON.parse(r.stdout);
    }
    async function x11Active(){
      const r=success(await run('xprop',['-root','_NET_ACTIVE_WINDOW'],{desktop:true}));
      const m=/window id # (0x[0-9a-f]+)/i.exec(r.stdout);
      return m?'0x'+BigInt(m[1]).toString(16):null;
    }
    async function kwinWindowCall(action,args={}){
      check(kde,'KWin backend not enabled');
      const r=success(await run('python3',['-I','-c',kwinWindowHelper,JSON.stringify({action,...args})],{desktop:true,timeout:18000,outputLimit:256*1024}));
      return JSON.parse(r.stdout);
    }
    async function listDesktopWindows(){
      if(kde)return parseKwinWindows(await kwinWindowCall('list'));
      check(!wayland,'Native Wayland window enumeration is compositor-specific and not enabled');
      if(win){
        const raw=await windowsWindowCall('list');
        check(Array.isArray(raw)&&raw.length<=129,'Invalid Windows window inventory');
        const windows=raw.slice(0,128).map(w=>{
          check(w&&typeof w.id==='string'&&/^0x[0-9a-f]{1,16}$/.test(w.id)&&Number.isSafeInteger(w.pid)&&w.pid>0&&typeof w.title==='string'&&w.title.length<=512&&typeof w.identity==='string'&&w.identity.length<=300&&typeof w.active==='boolean','Invalid Windows window record');
          return {...w,identityHash:windowIdentity(w)};
        });
        return {backend:'windows-interactive',windows,truncated:raw.length>128};
      }
      check(process.env.DISPLAY||options.runner,'No X11 display');
      const manager=success(await run('xprop',['-root','_NET_SUPPORTING_WM_CHECK'],{desktop:true}));
      check(/window id # 0x[1-9a-f][0-9a-f]*/i.test(manager.stdout),'EWMH window manager unavailable');
      const raw=success(await run('xprop',['-root','_NET_CLIENT_LIST'],{desktop:true,outputLimit:256*1024}));
      const {ids,truncated}=parseX11ClientIds(raw.stdout);
      const active=await x11Active(),windows=[];
      // A disappearing window is skipped, never substituted by a different handle.
      for(let i=0;i<ids.length;i+=8){
        const group=await Promise.all(ids.slice(i,i+8).map(async id=>{
          try{
            const r=await run('xdotool',['getwindowname',id],{desktop:true,timeout:2000});
            if(r.code!==0)return null;
            const p=await run('xdotool',['getwindowpid',id],{desktop:true,timeout:2000});
            const pid=p.code===0&&/^\d+$/.test(p.stdout.trim())?Number(p.stdout.trim()):0;
            check(Number.isSafeInteger(pid)&&pid>=0,'Invalid X11 PID');
            const title=r.stdout.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,512);
            const w={id,pid,title,active:id===active};
            return {...w,identityHash:windowIdentity(w)};
          }catch{return null;}
        }));
        windows.push(...group.filter(Boolean));
      }
      return {backend:'x11-ewmh',windows,truncated:truncated||windows.length!==ids.length};
    }
    add(descriptor('desktop_windows','List managed application windows with session-scoped IDs and identity hashes on Windows, X11 EWMH or KDE Wayland. Other compositors may be unsupported.'),async()=>listDesktopWindows());
    add(descriptor('desktop_window_activate','Activate one previously observed window by ID and exact identity hash; confirm foreground state. Does not close or modify the window.',{id:str(41,'^(?:0x[0-9a-f]{1,16}|kwin:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$'),expected_identity_sha256:sha},['id','expected_identity_sha256'],false),async a=>{
      const list=await listDesktopWindows();
      const w=list.windows.find(w=>w.id===a.id&&w.identityHash===a.expected_identity_sha256);
      check(w&&w.pid>0,'Window identity changed or unavailable');
      if(kde){
        const result=await kwinWindowCall('activate',{id:w.id,pid:w.pid,title:w.title,identity:w.identity});
        check(result?.active===true,'KWin did not confirm foreground activation');
        const current=await listDesktopWindows();
        check(current.windows.some(x=>x.id===w.id&&x.identityHash===w.identityHash&&x.active),'KWin foreground not confirmed');
      }else if(win){
        const result=await windowsWindowCall('activate',{id:w.id,pid:w.pid,title:w.title,identity:w.identity});
        check(result?.active===true,'Windows did not grant foreground activation');
      }else{
        success(await run('xdotool',['windowactivate',w.id],{desktop:true,timeout:5000}));
        let active=false;
        for(let i=0;i<10;i++){if(await x11Active()===w.id){active=true;break;}await new Promise(r=>setTimeout(r,100));}
        check(active,'Window manager did not confirm foreground activation');
      }
      return {id:w.id,active:true,identityHash:w.identityHash};
    });
    add(descriptor('visual_session_begin','Keep the visible desktop access indicator active across a multi-step visual workflow. Lease expires automatically; no new desktop permissions.',{duration_ms:integer(5000,3600000)},['duration_ms'],false),async a=>{
      check(visualLeases.size<4,'Visual lease limit reached');
      const release=await visual.acquire('visual-workflow');
      const id=randomBytes(16).toString('hex');
      const expiresAt=new Date(Date.now()+a.duration_ms).toISOString();
      const timer=setTimeout(()=>{visualLeases.delete(id);release();},a.duration_ms);timer.unref();
      visualLeases.set(id,{release,timer});
      return {id,expiresAt,active:true};
    });
    add(descriptor('visual_session_end','Release a previously acquired visual workflow lease. Active desktop operations and visual jobs keep their own indicator references.',{id:str(32,'^[a-f0-9]{32}$')},['id'],false),async a=>{
      const lease=visualLeases.get(a.id);check(lease,'Unknown or expired visual lease');
      clearTimeout(lease.timer);visualLeases.delete(a.id);lease.release();
      return {released:true,...visual.status()};
    });
    add(descriptor('desktop_status','Report configured desktop backend and local availability without capturing the screen.'),async()=>{
      const socket=process.env.YDOTOOL_SOCKET??join(process.env.XDG_RUNTIME_DIR??'/nonexistent','.ydotool_socket');
      const present=async p=>{try{await access(p);return true}catch{return false}};
      return {visualSession:visual.status(),platform:platform(),backend:win?'windows-interactive':kde?'kde-wayland':wayland?'wayland':'x11',displayConfigured:win||wayland||!!process.env.DISPLAY,captureRequiresLocalSession:true,inputSocketAvailable:wayland?await present(socket):null,clipboardBackend:win?'Windows Forms':wayland?'wl-clipboard':'xclip',ocr:{languages:['eng','deu','eng+deu'],requiresLocalTesseract:true,guardedClick:!wayland||kde,requiresSingleOutput:kde,requiresPointerVerification:kde},windowManagement:{list:!wayland||kde,activate:!wayland||kde,requiresEwmhTools:!win&&!wayland,requiresKwinScripting:kde,requiresPythonGio:kde},coordinateSpace:win?'virtual-screen-relative':wayland?'capture-pixels-uncalibrated':'x11-native-pixels',coordinateWarning:wayland?'ydotool absolute accuracy depends on compositor and pointer acceleration':'Use native screenshot pixel coordinates'};
    });
    async function screenshot(){
      if(win){const r=await windowsDesktop('snapshot');const b=Buffer.from(r.stdout,'base64');check(b.length<=MAX_BINARY&&b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')),'Capture failed or exceeds size limit');return b;}
      check(wayland||process.env.DISPLAY||options.runner,'No local desktop display');
      if(kde){
        const temp=await mkdtemp(join(tmpdir(),'zp-desktop-')),file=join(temp,'screen.png');
        try{const r=await run('spectacle',['--background','--fullscreen','--output',file],{desktop:true});check(r.code===0,'KDE capture failed');const st=await lstat(file);check(st.isFile()&&st.size<=MAX_BINARY,'Capture exceeds size limit');const b=await readFile(file);check(b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')),'Capture failed');return b;}finally{await rm(temp,{recursive:true,force:true});}
      }
      const r=wayland?await run('grim',['-t','png','-'],{desktop:true,binary:true}):await run('import',['-window','root','png:-'],{desktop:true,binary:true});
      check(r.code===0&&Buffer.isBuffer(r.stdout)&&r.stdout.length<=MAX_BINARY&&r.stdout.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')),'Capture failed');return r.stdout;
    }
    add(descriptor('desktop_snapshot','View the locally enabled interactive desktop as an MCP PNG image.'),async()=>({content:[{type:'image',mimeType:'image/png',data:(await screenshot()).toString('base64')}]}));
    add(descriptor('desktop_capture','Capture the locally enabled desktop to a new PNG in the workspace.',{filename:name},['filename'],false),async a=>{
      check(a.filename.endsWith('.png'),'Use PNG filename');return publish(a.filename,await screenshot());
    });
    add(descriptor('desktop_click','Click coordinates on the explicitly enabled local desktop.',{x:integer(0,16383),y:integer(0,16383),button:integer(1,3)},['x','y'],false),async a=>{
      if(win)return windowsDesktop('click',{...a,button:a.button??1});
      if(wayland){const moved=await run('ydotool',['mousemove','--absolute','-x',String(a.x),'-y',String(a.y)],{desktop:true});if(moved.code!==0)return moved;return run('ydotool',['click',['0xC0','0xC2','0xC1'][(a.button??1)-1]],{desktop:true});}
      check(process.env.DISPLAY||options.runner,'No local X11 DISPLAY');return success(await run('xdotool',['mousemove',String(a.x),String(a.y),'click',String(a.button??1)],{desktop:true}));
    });
    add(descriptor('desktop_move','Move pointer in the explicitly enabled desktop.',{x:integer(0,16383),y:integer(0,16383)},['x','y'],false),async a=>{
      if(win)return windowsDesktop('move',a);
      check(wayland||process.env.DISPLAY||options.runner,'No local desktop display');return mouseMove(a.x,a.y);
    });
    add(descriptor('desktop_type','Type bounded literal text in the explicitly enabled desktop.',{text:str(1024)},['text'],false),async a=>{
      if(win)return windowsDesktop('type',a);
      check(wayland||process.env.DISPLAY||options.runner,'No local desktop display');return success(await (wayland?run('ydotool',['type','--escape=0','--',a.text],{desktop:true,timeout:60000}):run('xdotool',['type','--clearmodifiers','--',a.text],{desktop:true})));
    });
    add(descriptor('desktop_key','Send one supported navigation key to the locally enabled X11 session.',{key:choice('Escape','Return','Tab','Up','Down','Left','Right','Home','End','Page_Up','Page_Down')},['key'],false),a=>{
      if(win)return windowsDesktop('key',a);
      check(wayland||process.env.DISPLAY||options.runner,'No local desktop display');return linuxKeyChord([a.key]);
    });
    add(descriptor('desktop_frame_info','Capture a desktop snapshot and return its native dimensions and fingerprint, not image content.'),async()=>{const b=await screenshot();check(b.length>=24,'Invalid PNG');return {width:b.readUInt32BE(16),height:b.readUInt32BE(20),bytes:b.length,sha256:digest(b),capturedAt:new Date().toISOString()};});
    // OCR is optional and local: install Tesseract with English/German data on the agent.
    async function readDesktopOCR(frame,label,language){
      check(frame.length>=24,'Invalid PNG');
      const width=frame.readUInt32BE(16),height=frame.readUInt32BE(20);
      check(width>0&&height>0&&width<=16384&&height<=16384&&width*height<=40*1024*1024,'Frame exceeds OCR dimensions');
      const temp=await mkdtemp(join(tmpdir(),'zp-ocr-')),file=join(temp,'frame.png');
      try{
        const f=await open(file,'wx',0o600);try{await f.writeFile(frame)}finally{await f.close()}
        const exe=process.env.ZP_DESKTOP_OCR_EXECUTABLE??'tesseract';
        check(exe==='tesseract'||isAbsolute(exe),'Configure an absolute local OCR executable');
        const r=await run(exe,[file,'stdout','-l',language,'--psm','11','tsv'],{timeout:30000,outputLimit:256*1024});
        check(r.code===0,'Local OCR unavailable or language missing');
        return {...locateDesktopText(r.stdout,label,width,height),frameSha256:digest(frame),width,height};
      }finally{await rm(temp,{recursive:true,force:true})}
    }
    const ocrArgs={label:str(100),language:choice('eng','deu','eng+deu')};
    add(descriptor('desktop_ocr_find','Find a unique complete visible text label using optional local Tesseract. Returns native capture coordinates and frame SHA-256, not raw screen text.',ocrArgs,['label']),async a=>readDesktopOCR(await screenshot(),a.label,a.language??'eng'));
    add(descriptor('desktop_ocr_click','Click a unique visible text label only when the exact expected frame still matches. Requires configured local OCR and pixel-aligned desktop; verify the result separately.',{...ocrArgs,expected_frame_sha256:sha},['label','expected_frame_sha256'],false),async a=>{
      check(!wayland||kde,'Wayland coordinate calibration required; use read-only OCR');
      const frame=await screenshot();
      check(digest(frame)===a.expected_frame_sha256,'Desktop frame changed; inspect again');
      const hit=await readDesktopOCR(frame,a.label,a.language??'eng');
      check(hit.state==='unique','OCR target missing, ambiguous or low confidence');
      check(digest(await screenshot())===hit.frameSha256,'Desktop changed before input; no click');
      const x=hit.box.x+Math.floor(hit.box.width/2),y=hit.box.y+Math.floor(hit.box.height/2);
      if(kde){
        const initial=kwinCaptureMapping(await kwinWindowCall('geometry'),hit.width,hit.height);
        const target=kwinLogicalTarget(initial,hit.box);
        const same=m=>m.name===initial.name&&m.logicalWidth===initial.logicalWidth&&m.logicalHeight===initial.logicalHeight;
        let measured=initial,gain={x:1,y:1};
        // Relative feedback avoids assuming evdev absolute units equal compositor coordinates.
        // No buttons are pressed during calibration. Abort if progress or geometry is invalid.
        for(let i=0;i<16&&!kwinCursorInside(measured,hit.box,target);i++){
          const delta=kwinRelativeCorrection(measured.cursor,target,gain);
          if(!delta.x&&!delta.y)break;
          success(await run('ydotool',['mousemove','-x',String(delta.x),'-y',String(delta.y)],{desktop:true,timeout:3000}));
          await new Promise(r=>setTimeout(r,120));
          const next=kwinCaptureMapping(await kwinWindowCall('geometry'),hit.width,hit.height);
          check(same(next),'Output geometry changed; no click');
          for(const axis of ['x','y']){
            const observed=(next.cursor[axis]-measured.cursor[axis])/delta[axis];
            if(delta[axis]&&Number.isFinite(observed)&&observed>0)gain[axis]=Math.max(.25,Math.min(4,observed));
          }
          measured=next;
        }
        check(same(measured)&&kwinCursorInside(measured,hit.box,target),'Pointer position not confirmed; no click');
        check(digest(await screenshot())===hit.frameSha256,'Desktop changed after pointer move; no click');
        const final=kwinCaptureMapping(await kwinWindowCall('geometry'),hit.width,hit.height);
        check(same(final)&&kwinCursorInside(final,hit.box,target),'Pointer or output changed; no click');
        success(await run('ydotool',['click','--next-delay=80','0xC0'],{desktop:true}));
        return {code:0,x,y,logicalX:final.cursor.x,logicalY:final.cursor.y,pointerVerified:true,frameSha256:hit.frameSha256,postconditionVerified:false};
      }
      const r=win?await windowsDesktop('click',{x,y,button:1}):success(await run('xdotool',['mousemove',String(x),String(y),'click','1'],{desktop:true}));
      check(r.code===0,'Desktop click failed');
      return {code:0,x,y,frameSha256:hit.frameSha256,postconditionVerified:false};
    });
    add(descriptor('desktop_scroll','Scroll the active desktop vertically.',{steps:integer(-20,20)},['steps'],false),async a=>{
      if(win)return windowsDesktop('scroll',a);
      check(wayland||process.env.DISPLAY||options.runner,'No local desktop display');
      if(!a.steps)return {code:0};
      return success(await run(wayland?'ydotool':'xdotool',wayland?['mousemove','--wheel','-y',String(a.steps)]:['click','--repeat',String(Math.abs(a.steps)),a.steps>0?'4':'5'],{desktop:true}));
    });
    add(descriptor('desktop_drag','Drag the left pointer button between two native pixel coordinates.',{x:integer(0,16383),y:integer(0,16383),to_x:integer(0,16383),to_y:integer(0,16383)},['x','y','to_x','to_y'],false),async a=>{
      if(win)return windowsDesktop('drag',a);
      check(wayland||process.env.DISPLAY||options.runner,'No local desktop display');
      await mouseMove(a.x,a.y);
      const button=(down)=>run(wayland?'ydotool':'xdotool',wayland?['click',down?'0x40':'0x80']:[down?'mousedown':'mouseup','1'],{desktop:true});
      try{success(await button(true));await new Promise(r=>setTimeout(r,100));await mouseMove(a.to_x,a.to_y);await new Promise(r=>setTimeout(r,100));}
      finally{success(await button(false));}
      return {code:0};
    });
    add(descriptor('desktop_clipboard_get','Read text from the explicitly enabled local desktop clipboard.',{},[],false),async()=>{
      if(win)return {text:(await windowsDesktop('clipboard_get')).stdout};
      const r=success(await run(wayland?'wl-paste':'xclip',wayland?['--no-newline','--type','text']:['-selection','clipboard','-o'],{desktop:true}));
      return {text:r.stdout};
    });
    add(descriptor('desktop_clipboard_set','Replace text in the local desktop clipboard. May replace existing clipboard content.',{text:str(8192)},['text'],false),async a=>{
      if(win)return windowsDesktop('clipboard_set',a);
      check(wayland,'X11 clipboard write adapter unavailable; use a locally authorized application');
      return success(await run('wl-copy',['--type','text/plain','--',a.text],{desktop:true}));
    });
    add(descriptor('desktop_key_chord','Send a bounded key chord on the locally enabled Windows or Linux desktop.',{keys:{type:'array',maxItems:4,items:{type:'string',maxLength:24}}},['keys'],false),async a=>{
      if(win)return windowsDesktop('chord',a);return linuxKeyChord(a.keys);
    });
  }
  const baseTools=base.tools.filter(t=>t.name!=='portable_info');
  const baseNames=new Set(baseTools.map(t=>t.name));
  let queue=Promise.resolve();
  const expiryTimer=setInterval(()=>{if(!closed){queue=queue.then(expireStreams).catch(()=>{})}},30000);expiryTimer.unref();
  return {tools:[...baseTools,...catalog.values()],execute(n,a){
    // Serialize extended mutations; never replay a lost response.
    const task=queue.then(async()=>{try{check(!closed,'Backend closing');const isBase=baseNames.has(n);if(!isBase){const d=catalog.get(n);check(d,'Tool unavailable');validate(d.inputSchema,a);}const handler=async()=>{if((n.startsWith('desktop_')||n.startsWith('visual_session_'))&&n!=='desktop_status')check(policy.desktop,'Desktop access disabled by local policy');if(isBase)return await base.execute(n,a);const result=await handlers.get(n)(a);return n==='desktop_snapshot'?result:ok(result);};return visualRequired&&!passiveVisualCalls.has(n)?await visual.withSession(n,handler):await handler()}catch(e){return fail(e.code?'Local operation failed: '+e.code:String(e.message))}});
    queue=task.catch(()=>{});return task;
  },close(){closed=true;for(const lease of visualLeases.values()){clearTimeout(lease.timer);lease.release();}visualLeases.clear();visual.close();clearInterval(interval);clearInterval(expiryTimer);uploads.clear();queue=queue.then(async()=>{for(const s of streams.values())await dropStream(s)}).catch(()=>{});for(const j of jobs.values())if(j.state==='running'||j.state==='cancelling')j.controller.abort();base.close();return queue}};
}
