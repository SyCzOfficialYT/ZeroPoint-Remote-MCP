import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { DEVICE_ID, equalSecret } from './security.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');
const tokenPattern = /^[a-f0-9]{64}$/;
export class Enrollment {
  constructor(file, reserved = new Map(), now = Date.now) {
    this.file=file;this.reserved=reserved;this.now=now;this.pending=new Map();
    const saved=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};
    if(!saved||Array.isArray(saved)||typeof saved!=='object')throw Error('Invalid enrollment registry');
    this.devices=new Map(Object.entries(saved));
    for(const [id,digest] of this.devices)if(!DEVICE_ID.test(id)||!tokenPattern.test(digest)||reserved.has(id))throw Error('Invalid or overlapping enrolled device');
  }
  save(next) {
    const temp=this.file+'.'+randomBytes(8).toString('hex')+'.tmp';
    writeFileSync(temp,JSON.stringify(Object.fromEntries(next))+'\n',{mode:0o600,flag:'wx'});
    renameSync(temp,this.file);
    this.devices=next;
  }
  issue(id) {
    if(typeof id!=='string'||!DEVICE_ID.test(id)||this.reserved.has(id)||this.devices.has(id))throw Error('Invalid or already enrolled device');
    for(const [k,v] of this.pending)if(v.expires<=this.now()||v.id===id)this.pending.delete(k);
    if(this.pending.size>=32||this.devices.size>=100)throw Error('Enrollment capacity reached');
    const code=random();const expires=this.now()+300000;
    this.pending.set(hash(code),{id,expires});
    return {id,code,expiresAt:new Date(expires).toISOString()};
  }
  redeem(id,code) {
    if(typeof code!=='string'||!tokenPattern.test(code)||typeof id!=='string')return null;
    const digest=hash(code),p=this.pending.get(digest);
    if(!p||p.id!==id||p.expires<=this.now()||this.devices.has(id)||this.reserved.has(id))return null;
    const token=random(),next=new Map(this.devices);next.set(id,hash(token));
    this.save(next);this.pending.delete(digest);
    return {id,token};
  }
  accepts(id,token) {
    return typeof token==='string'&&tokenPattern.test(token)&&this.devices.has(id)&&equalSecret(hash(token),this.devices.get(id));
  }
  revoke(id) {
    for(const [k,v] of this.pending)if(v.id===id)this.pending.delete(k);
    if(!this.devices.has(id))return false;
    const next=new Map(this.devices);next.delete(id);this.save(next);return true;
  }
}
