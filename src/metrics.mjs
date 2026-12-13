import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
const keys=['calls','results','errors'];
export class Metrics {
  constructor(file=null,onError=()=>{}) {
    this.file=file;this.onError=onError;this.data={calls:0,results:0,errors:0};
    if(file&&existsSync(file)){
      const saved=JSON.parse(readFileSync(file,'utf8'));
      if(!saved||!keys.every(k=>Number.isSafeInteger(saved[k])&&saved[k]>=0)||saved.results>saved.calls||saved.errors>saved.results)throw Error('Invalid metrics file');
      this.data=Object.fromEntries(keys.map(k=>[k,saved[k]]));
    }
  }
  update(outcome) {
    if(outcome==='call')this.data.calls++;
    else if(outcome==='success')this.data.results++;
    else if(outcome==='error'){this.data.results++;this.data.errors++;}
    else throw Error('Invalid metric outcome');
    if(!this.file)return;
    const tmp=this.file+'.'+randomBytes(8).toString('hex')+'.tmp';
    try{writeFileSync(tmp,JSON.stringify(this.data)+'\n',{mode:0o600,flag:'wx'});renameSync(tmp,this.file);}
    catch{try{unlinkSync(tmp);}catch{}this.onError();}
  }
}
