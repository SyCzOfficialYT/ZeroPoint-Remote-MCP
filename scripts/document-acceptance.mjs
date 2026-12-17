import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, symlink, writeFile } from 'node:fs/promises';
import { createDocumentBackend } from '../src/document-engine.mjs';
test('document agent: PDF DOCX XLSX round trips and rejection paths',{timeout:120000},async()=>{
  const b=createDocumentBackend({writable:true});
  async function call(n,a){const r=await b.execute(n,a);assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text);}
  async function deny(n,a){assert.equal((await b.execute(n,a)).isError,true,n+' '+JSON.stringify(a));}
  assert.equal((await call('document_info',{})).maxFileBytes,4194304);
  const marker='ZeroPoint P059 – Prüfung';
  await call('create_pdf',{filename:'fixture.pdf',text:marker});
  assert.equal((await readFile('/documents/fixture.pdf')).subarray(0,5).toString(),'%PDF-');
  assert.match((await call('read_pdf',{filename:'fixture.pdf',first_page:1,last_page:1})).text,/ZeroPoint P059/);
  await call('create_docx',{filename:'fixture.docx',text:marker+'\nSecond paragraph'});
  assert.equal((await call('read_docx',{filename:'fixture.docx'})).paragraphs,marker+'\nSecond paragraph');
  await call('create_xlsx',{filename:'fixture.xlsx',rows:[['Item','Value'],['ZeroPoint',42],['=1+1',true]]});
  const sheet=await call('read_xlsx',{filename:'fixture.xlsx',limit:3});
  assert.deepEqual(sheet.rows,[['Item','Value'],['ZeroPoint',42],['=1+1',true]]);
  assert.equal((await call('list_documents',{})).documents.length,3);
  await deny('create_pdf',{filename:'fixture.pdf',text:'overwrite'});
  await deny('read_pdf',{filename:'../fixture.pdf'});
  await deny('read_pdf',{filename:'fixture.pdf',first_page:1,last_page:11});
  await deny('create_docx',{filename:'wrong.pdf',text:'x'});
  await symlink('/etc/passwd','/documents/linked.pdf');
  await deny('read_pdf',{filename:'linked.pdf'});
  await writeFile('/documents/bad.docx','not a zip');
  await deny('read_docx',{filename:'bad.docx'});
  const ro=createDocumentBackend();
  assert.deepEqual(ro.tools.map(t=>t.name).sort(),[
    'document_info','list_documents','read_pdf','read_docx','read_xlsx','document_revision'
  ].sort());
  assert.ok(ro.tools.every(t=>t.annotations.readOnlyHint));
  assert.match((await (async()=>{
    const r=await ro.execute('document_revision',{filename:'fixture.pdf'});
    assert.notEqual(r.isError,true,JSON.stringify(r));
    return r.content[0].text;
  })()),/[a-f0-9]{64}/);
  for(const name of ['create_docx','create_xlsx','edit_docx_text','edit_xlsx_cell','select_pdf_pages'])
    assert.equal((await ro.execute(name,{})).isError,true,name);
  assert.equal((await ro.execute('create_pdf',{filename:'denied.pdf',text:'x'})).isError,true);
});
