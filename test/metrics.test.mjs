import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Metrics } from '../src/metrics.mjs';
test('optional aggregate counters persist across gateway restart',t=>{
  const dir=mkdtempSync(join(tmpdir(),'zp-metrics-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'metrics.json');const m=new Metrics(file);
  m.update('call');m.update('success');m.update('call');m.update('error');
  assert.deepEqual(new Metrics(file).data,{calls:2,results:2,errors:1});
  writeFileSync(file,'{"calls":1,"results":2,"errors":0}');
  assert.throws(()=>new Metrics(file),/Invalid metrics/);
});
test('failed persistence never interrupts a tool call',()=>{
  let failed=0;const m=new Metrics(join(tmpdir(),'zp-missing-'+process.pid,'metrics.json'),()=>failed++);
  m.update('call');assert.equal(failed,1);assert.equal(m.data.calls,1);
});
