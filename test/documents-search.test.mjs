import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'zp-docs-'));
  const require=createRequire(import.meta.url);
  const entry=join(dirname(require.resolve('@wonderwhy-er/desktop-commander/package.json')),'dist','index.js');
  const client=new Client({name:'zp-document-ci',version:'1'});
  t.after(async()=>{await client.close();await rm(dir,{recursive:true,force:true});});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[entry,'--no-onboarding'],env:{...process.env,DESKTOP_COMMANDER_DISABLE_TELEMETRY:'1'},stderr:'pipe'}));
  async function call(name,args={}){
    let r;
    for(let i=0;i<30;i++){
      r=await client.callTool({name,arguments:args});
      // Retry only the explicit upstream pre-execution loading response on disposable fixtures.
      if(!r.isError||!r.content.some(c=>c.type==='text'&&/still loading its .*Try again in a few seconds\./i.test(c.text)))break;
      await sleep(500);
    }
    assert.notEqual(r.isError,true,name+': '+JSON.stringify(r.content));
    return r;
  }
  return {dir,call};
}
const text=r=>r.content.map(c=>c.text||'').join('\n');
function pdfFixture(){
  const stream='BT /F1 14 Tf 50 700 Td (ZeroPoint PDF fixture) Tj ET\n';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'endstream'];
  let out='%PDF-1.4\n';const offsets=[0];
  for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(out));out+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n';}
  const xref=Buffer.byteLength(out);
  out+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  return Buffer.from(out,'ascii');
}
test('XLSX create read and edit, DOCX create read and edit, PDF text extraction',{timeout:90000},async t=>{
  const {dir,call}=await setup(t);
  const xlsx=join(dir,'fixture.xlsx');
  await call('write_file',{path:xlsx,content:JSON.stringify({Sheet1:[['Item','Value'],['ZeroPoint',42]]}),mode:'rewrite'});
  assert.match(text(await call('read_file',{path:xlsx,sheet:'Sheet1'})),/ZeroPoint/);
  await call('edit_block',{file_path:xlsx,range:'Sheet1!B2',content:[[73]]});
  assert.match(text(await call('read_file',{path:xlsx,sheet:'Sheet1',range:'B2'})),/73/);
  assert.equal((await readFile(xlsx)).subarray(0,2).toString(),'PK');
  const docx=join(dir,'fixture.docx');
  await call('write_file',{path:docx,content:'ZeroPoint DOCX before',mode:'rewrite'});
  assert.match(text(await call('read_file',{path:docx})),/ZeroPoint DOCX before/);
  await call('edit_block',{file_path:docx,old_string:'<w:t xml:space="preserve">ZeroPoint DOCX before</w:t>',new_string:'<w:t xml:space="preserve">ZeroPoint DOCX after</w:t>',expected_replacements:1});
  assert.match(text(await call('read_file',{path:docx})),/ZeroPoint DOCX after/);
  const pdf=join(dir,'fixture.pdf');await writeFile(pdf,pdfFixture());
  assert.match(text(await call('read_file',{path:pdf})),/ZeroPoint PDF fixture/);
});
test('filename and content searches discover isolated fixtures with pagination',{timeout:60000},async t=>{
  const {dir,call}=await setup(t);
  await writeFile(join(dir,'zp-first.txt'),'unique-fixture-marker\n','utf8');
  await writeFile(join(dir,'zp-second.txt'),'unique-fixture-marker\n','utf8');
  for(const [searchType,pattern] of [['files','zp-'],['content','unique-fixture-marker']]){
    const start=await call('start_search',{path:dir,pattern,searchType,literalSearch:true,contextLines:0,earlyTermination:false});
    const id=start.structuredContent?.sessionId??text(start).match(/session:\s*([^\s]+)/i)?.[1];
    assert.ok(id,'Search must return a session id');
    try{
      let first,second,found=false;
      for(let i=0;i<25;i++){
        first=text(await call('get_more_search_results',{sessionId:id,offset:0,length:1}));
        second=text(await call('get_more_search_results',{sessionId:id,offset:1,length:1}));
        const joined=first+'\n'+second;
        if(joined.includes('zp-first.txt')&&joined.includes('zp-second.txt')){found=true;break;}
        await sleep(200);
      }
      assert.ok(found,'Both fixture names must occur in distinct result pages: '+first+' '+second);
      await call('list_searches');
    }finally{await call('stop_search',{sessionId:id});}
  }
});
