import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Enrollment } from '../src/enrollment.mjs';
test('pairing is owner-issued, single-use, device-bound, persistent and revocable',t=>{
  const dir=mkdtempSync(join(tmpdir(),'zp-pair-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'registry.json');let now=1000;
  const e=new Enrollment(file,new Map([['reserved','token']]),()=>now);
  assert.throws(()=>e.issue('reserved'));assert.throws(()=>e.issue('../bad'));
  const p=e.issue('h3x');assert.equal(e.redeem('wrong',p.code),null);
  const x=e.redeem('h3x',p.code);assert.ok(x.token);assert.equal(e.redeem('h3x',p.code),null);
  assert.ok(e.accepts('h3x',x.token));assert.ok(!readFileSync(file,'utf8').includes(x.token));
  const next=new Enrollment(file);assert.ok(next.accepts('h3x',x.token));assert.ok(next.revoke('h3x'));assert.ok(!new Enrollment(file).accepts('h3x',x.token));
  const exp=e.issue('other');now+=300001;assert.equal(e.redeem('other',exp.code),null);
});
