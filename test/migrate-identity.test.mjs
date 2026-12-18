import test from 'node:test';
import assert from 'node:assert/strict';
import {migrateIdentity} from '../scripts/migrate-identity.mjs';
function fixture(){
 const clients=[];let writes=0;
 const fetcher=async(url,opts)=>{if(opts.method==='POST'){clients.push(JSON.parse(opts.body));writes++;return new Response(null,{status:201});}return Response.json(clients.filter(c=>c.clientId===new URL(url).searchParams.get('clientId')));};
 return {clients,get writes(){return writes},options:{issuer:'https://auth.example.com/realms/zeropoint',resource:'https://mcp.example.com/mcp',token:'fixture',fetcher}};
}
test('migration plans without writes, applies once and is idempotent',async()=>{
 const f=fixture();assert.deepEqual((await migrateIdentity(f.options)).map(x=>x.status),['planned','planned']);assert.equal(f.writes,0);
 assert.deepEqual((await migrateIdentity({...f.options,apply:true})).map(x=>x.status),['created','created']);assert.equal(f.writes,2);
 assert.deepEqual((await migrateIdentity({...f.options,apply:true})).map(x=>x.status),['existing','existing']);assert.equal(f.writes,2);
});
test('migration rejects conflicting client and insecure issuer',async()=>{
 const f=fixture();await migrateIdentity({...f.options,apply:true});f.clients[0].publicClient=false;
 await assert.rejects(migrateIdentity({...f.options,apply:true}),/differs/);assert.equal(f.writes,2);
 await assert.rejects(migrateIdentity({...f.options,issuer:'http://auth.example.com/realms/zeropoint'}),/Invalid issuer/);
});