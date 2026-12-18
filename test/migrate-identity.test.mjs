import test from 'node:test';
import assert from 'node:assert/strict';
import {migrateIdentity} from '../scripts/migrate-identity.mjs';
function fixture(){
 const clients=[{id:'rm',clientId:'realm-management'}], mappings=new Map();let writes=0;
 const fetcher=async(url,opts)=>{const u=new URL(url),p=u.pathname.split('/admin/realms/zeropoint')[1];
 if(opts.method==='POST'){const body=JSON.parse(opts.body);writes++;if(p==='/clients')clients.push({...body,id:body.clientId});else mappings.set(p,body);return new Response(null,{status:201});}
 if(p==='/clients')return Response.json(clients.filter(c=>c.clientId===u.searchParams.get('clientId')));
 if(p.endsWith('/service-account-user'))return Response.json({id:'service-user'});
 if(p.endsWith('/roles/manage-users'))return Response.json({id:'role-1',name:'manage-users'});
 return Response.json(mappings.get(p)??[]);};
 return {clients,mappings,get writes(){return writes},options:{issuer:'https://auth.example.com/realms/zeropoint',resource:'https://mcp.example.com/mcp',token:'fixture',fetcher}};
}
test('migration plans without writes, applies clients and roles once and is idempotent',async()=>{
 const f=fixture();assert.deepEqual((await migrateIdentity(f.options)).map(x=>x.status),['planned','planned','planned']);assert.equal(f.writes,0);
 assert.deepEqual((await migrateIdentity({...f.options,apply:true})).map(x=>x.status),['created','created','created','created']);assert.equal(f.writes,4);
 assert.deepEqual((await migrateIdentity({...f.options,apply:true})).map(x=>x.status),['existing','existing','existing','existing']);assert.equal(f.writes,4);
 assert.equal(f.mappings.size,2);for(const roles of f.mappings.values())assert.deepEqual(roles.map(r=>r.name),['manage-users']);
});
test('migration rejects conflicting client and insecure issuer',async()=>{
 const f=fixture();await migrateIdentity({...f.options,apply:true});f.clients.find(c=>c.clientId==='zeropoint-dashboard').publicClient=false;
 await assert.rejects(migrateIdentity({...f.options,apply:true}),/differs/);assert.equal(f.writes,4);
 await assert.rejects(migrateIdentity({...f.options,issuer:'http://auth.example.com/realms/zeropoint'}),/Invalid issuer/);
});