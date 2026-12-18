import {secureUrl} from './security.mjs';
export function createIdentityProvisioner({origin,realm,clientId,clientSecret,fetcher=fetch}){
 const url=secureUrl(origin,'https:');
 if(url.pathname!=='/'||url.search||url.hash||!realm||!clientId||!clientSecret)throw Error('Invalid identity configuration');
 const segment=encodeURIComponent(realm);
 async function request(path,options){
  return fetcher(new URL(path,url.origin),{...options,redirect:'error',signal:AbortSignal.timeout(15000)});
 }
 async function authenticate(){
  const auth=await request('/realms/'+segment+'/protocol/openid-connect/token',{method:'POST',body:new URLSearchParams({grant_type:'client_credentials',client_id:clientId,client_secret:clientSecret})});
  if(!auth.ok)throw Error('Identity authentication failed');
  const {access_token:token}=await auth.json();
  if(typeof token!=='string'||!token)throw Error('Missing identity token');
  return token;
 }
 return {async create(username){
  if(typeof username!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,63}$/.test(username))throw Error('Invalid username');
  const token=await authenticate();
  const path='/admin/realms/'+segment+'/users';
  const response=await request(path,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({username,enabled:false})});
  if(response.status!==201)throw Error('Identity creation failed: '+response.status);
  const location=response.headers.get('location');
  if(!location)throw Error('Identity created but subject unavailable');
  const target=new URL(location,url.origin);
  const subject=target.pathname.slice(path.length+1);
  if(target.origin!==url.origin||!target.pathname.startsWith(path+'/')||!/^[a-zA-Z0-9_-]{1,128}$/.test(subject))throw Error('Identity created but subject invalid');
  return {username,subject,enabled:false};
 },async activate(subject,password){
  if(typeof subject!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(subject)||typeof password!=='string'||password.length<16||password.length>128)throw Error('Invalid activation input');
  const token=await authenticate();
  const path='/admin/realms/'+segment+'/users/'+encodeURIComponent(subject);
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  const current=await request(path,{headers});
  if(!current.ok||(await current.json()).enabled!==false)throw Error('Expected disabled identity');
  const reset=await request(path+'/reset-password',{method:'PUT',headers,body:JSON.stringify({type:'password',value:password,temporary:true})});
  if(reset.status!==204)throw Error('Initial password rejected');
  const enabled=await request(path,{method:'PUT',headers,body:JSON.stringify({enabled:true})});
  if(enabled.status!==204)throw Error('Activation failed or uncertain');
  return {subject,enabled:true};
 }};
}
