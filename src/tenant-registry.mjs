import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createAccessPolicy } from './access-policy.mjs';

export class TenantRegistry {
  constructor(file, {ownerSubject, viewers, services, initial='[]'}={}) {
    this.file=file;
    this.options={ownerSubject,viewers,services};
    this.entries=JSON.parse(existsSync(file)?readFileSync(file,'utf8'):initial);
    this.validate(this.entries);
  }
  validate(entries) {
    const {ownerSubject,viewers,services}=this.options;
    return createAccessPolicy(viewers,ownerSubject,JSON.stringify(entries),services);
  }
  list(){return structuredClone(this.entries);}
  policy(){return this.validate(this.entries);}
  replace(entries){
    const next=structuredClone(entries);
    const policy=this.validate(next);
    const tmp=this.file+'.'+randomBytes(8).toString('hex')+'.tmp';
    try{
      writeFileSync(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600,flag:'wx'});
      renameSync(tmp,this.file);
    }finally{if(existsSync(tmp))unlinkSync(tmp);}
    this.entries=next;
    return policy;
  }
  add(entry){return this.replace([...this.entries,entry]);}
  assign(tenant,id){
    const next=this.list();
    const entry=next.find(t=>t.id===tenant);
    if(!entry)throw Error('Unknown tenant');
    entry.devices.push(id);
    return this.replace(next);
  }
}
