import {readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createAccessPolicy} from './access-policy.mjs';

// Single-writer store. Validate every candidate before replacing the active policy.
export class TenantStore {
  #entries;
  #policy;
  constructor(file,{ownerSubject,viewers,services,initial='[]'}={}){
    this.file=file;
    this.options={ownerSubject,viewers,services};
    let raw=initial;
    try{raw=readFileSync(file,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;}
    this.#entries=JSON.parse(raw);
    this.#policy=this.#validate(this.#entries);
  }
  #validate(entries){
    const {ownerSubject,viewers,services}=this.options;
    return createAccessPolicy(viewers,ownerSubject,JSON.stringify(entries),services);
  }
  get policy(){return this.#policy;}
  list(){return structuredClone(this.#entries);}
  replace(entries){
    const candidate=structuredClone(entries);
    const policy=this.#validate(candidate);
    const temp=this.file+'.'+randomUUID()+'.tmp';
    try{
      writeFileSync(temp,JSON.stringify(candidate,null,2)+'\n',{mode:0o600,flag:'wx'});
      renameSync(temp,this.file);
    }catch(e){try{unlinkSync(temp);}catch{}throw e;}
    this.#entries=candidate;
    this.#policy=policy;
    return this.list();
  }
}
