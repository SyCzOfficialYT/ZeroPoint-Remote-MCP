import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { run } from '../src/fixture-agent.mjs';

class Socket extends EventEmitter {
  readyState=WebSocket.CONNECTING;
  frames=[];
  open(){this.readyState=WebSocket.OPEN;this.emit('open');}
  send(frame){this.frames.push(JSON.parse(frame));}
  terminate(){if(this.readyState===WebSocket.CLOSED)return;this.readyState=WebSocket.CLOSED;this.emit('close');}
  close(){this.terminate();}
}

test('native relay watchdog and no replay after connection loss',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const sockets=[];
  let calls=0,finish;
  const backend={tools:[],execute(){calls++;return new Promise(resolve=>{finish=resolve;});}};
  const agent=run({ZP_DEVICE_ID:'recovery-test',ZP_DEVICE_TOKEN:'a'.repeat(64),ZP_GATEWAY:'wss://ci.example.com/device'},backend,
    {random:()=>0.5,socketFactory:()=>{const s=new Socket();sockets.push(s);return s;}});
  t.after(()=>agent.stop());
  const a=sockets[0];
  a.open();
  assert.equal(a.frames[0].type,'hello');
  a.emit('message',Buffer.from(JSON.stringify({type:'call',id:'fixture-call',name:'test',args:{}})));
  assert.equal(calls,1);
  t.mock.timers.tick(40000);
  a.emit('ping');
  t.mock.timers.tick(40000);
  assert.equal(a.readyState,WebSocket.OPEN);
  t.mock.timers.tick(15000);
  assert.equal(a.readyState,WebSocket.CLOSED);
  t.mock.timers.tick(1000);
  assert.equal(sockets.length,2);
  const b=sockets[1];b.open();
  finish({content:[{type:'text',text:'late result'}]});
  await Promise.resolve();
  assert.equal(b.frames.length,1);
  assert.equal(calls,1);
  b.terminate();
  t.mock.timers.tick(1999);
  assert.equal(sockets.length,2);
  t.mock.timers.tick(1);
  assert.equal(sockets.length,3);
  agent.stop();
  t.mock.timers.tick(60000);
  assert.equal(sockets.length,3);
});
