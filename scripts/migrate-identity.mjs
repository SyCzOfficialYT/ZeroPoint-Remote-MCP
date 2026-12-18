import {dashboardClient,provisioningClient} from './identity-config.mjs';
import {pathToFileURL} from 'node:url';
export async function migrateIdentity({issuer,resource,token,apply=false,fetcher=fetch}){
 const url=new URL(issuer);
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||!/^\/realms\/[a-zA-Z0-9_-]+$/.test(url.pathname))throw Error('Invalid issuer');
 if(!token)throw Error('Admin access token required');
 const root=url.origin+'/admin'+url.pathname;
 async function request(path,method='GET',body){
  const r=await fetcher(root+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw Error('Keycloak request failed: '+r.status);
  return method==='GET'?r.json():null;
 }
 const result=[];
 for(const desired of [dashboardClient(resource),provisioningClient()]){
  const found=await request('/clients?clientId='+encodeURIComponent(desired.clientId));
  const matches=found.filter(c=>c.clientId===desired.clientId);
  if(matches.length>1)throw Error('Duplicate client');
  if(matches.length){
   const current=matches[0];
   const fields=['publicClient','standardFlowEnabled','directAccessGrantsEnabled','implicitFlowEnabled','serviceAccountsEnabled'];
   const mismatch=fields.some(k=>current[k]!==desired[k])||JSON.stringify(current.redirectUris??[])!==JSON.stringify(desired.redirectUris)||JSON.stringify(current.webOrigins??[])!==JSON.stringify(desired.webOrigins)||Object.entries(desired.attributes??{}).some(([k,v])=>current.attributes?.[k]!==v);
   if(mismatch)throw Error('Existing client configuration differs: '+desired.clientId);
   result.push({clientId:desired.clientId,status:'existing'});
  }else{
   if(apply)await request('/clients','POST',desired);
   result.push({clientId:desired.clientId,status:apply?'created':'planned'});
  }
 }
 const provisioning=await request('/clients?clientId=zeropoint-provisioning');
 const client=provisioning.find(c=>c.clientId==='zeropoint-provisioning');
 if(client){
  const management=(await request('/clients?clientId=realm-management')).find(c=>c.clientId==='realm-management');
  if(!management?.id||!client.id)throw Error('Missing client identifiers');
  const scopeRoot='/clients/'+encodeURIComponent(client.id)+'/default-client-scopes';
  const available=await request('/client-scopes');
  const currentScopes=await request(scopeRoot);
  for(const name of ['basic','roles']){
   const required=available.find(s=>s.name===name);
   if(!required?.id)throw Error('Missing realm client scope: '+name);
   if(!currentScopes.some(s=>s.id===required.id)){if(apply)await request(scopeRoot+'/'+encodeURIComponent(required.id),'PUT');result.push({kind:'default-scope:'+name,status:apply?'created':'planned'});}
   else result.push({kind:'default-scope:'+name,status:'existing'});
  }
  const account=await request('/clients/'+encodeURIComponent(client.id)+'/service-account-user');
  const role=await request('/clients/'+encodeURIComponent(management.id)+'/roles/manage-users');
  if(!account.id||!role.id||role.name!=='manage-users')throw Error('Missing provisioning role');
  const mapping='/users/'+encodeURIComponent(account.id)+'/role-mappings/clients/'+encodeURIComponent(management.id);
  const scope='/clients/'+encodeURIComponent(client.id)+'/scope-mappings/clients/'+encodeURIComponent(management.id);
  for(const [kind,target] of [['service-role',mapping],['client-scope',scope]]){
   const existing=await request(target);
   if(!existing.some(r=>r.id===role.id)){if(apply)await request(target,'POST',[role]);result.push({kind,status:apply?'created':'planned'});}
   else result.push({kind,status:'existing'});
  }
 }else if(!apply)result.push({kind:'provisioning-role-and-scope',status:'planned'});
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [issuer,resource,mode='plan']=process.argv.slice(2);
 if(!['plan','apply'].includes(mode))throw Error('Choose plan or apply');
 console.log(JSON.stringify(await migrateIdentity({issuer,resource,token:process.env.ZP_ID_ADMIN_ACCESS_TOKEN,apply:mode==='apply'}),null,2));
}
