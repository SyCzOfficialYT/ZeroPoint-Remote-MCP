import {secureUrl} from './security.mjs';
export function createIdentityProvisioner({origin,realm,clientId,clientSecret,fetcher=fetch}){
 const url=secureUrl(origin,'https:');
 if(url.pathname!=='/'||url.search||url.hash||!realm||!clientId||!clientSecret)throw Error('Invalid identity configuration');
 const segment=encodeURIComponent(realm);
 async function request(path,options){
  return fetcher(new URL(path,url.origin),{...options,redirect:'error',signal:AbortSignal.timeout(15000)});
 }
 return {async create(username){
  if(typeof username!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,63}$/.test(username))throw Error('Invalid username');
  const auth=await request('/realms/'+segment+'/protocol/openid-connect/token',{method:'POST',body:new URLSearchParams({grant_type:'client_credentials',client_id:clientId,client_secret:clientSecret})});
  if(!auth.ok)throw Error('Identity authentication failed');
  const {access_token:token}=await auth.json();
  if(typeof token!=='string'||!token)throw Error('Missing identity token');
  const path='/admin/realms/'+segment+'/users';
  const response=await request(path,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({username,enabled:false})});
  if(response.status!==201)throw Error('Identity creation failed: '+response.status);
  const location=response.headers.get('location');
  if(!location)throw Error('Identity created but subject unavailable');
  const target=new URL(location,url.origin);
  const subject=target.pathname.slice(path.length+1);
  if(target.origin!==url.origin||!target.pathname.startsWith(path+'/')||!/^[a-zA-Z0-9_-]{1,128}$/.test(subject))throw Error('Identity created but subject invalid');
  return {username,subject,enabled:false};
 }};
}
