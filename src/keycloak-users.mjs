export class KeycloakUsers {
  constructor({issuer,clientId,clientSecret,fetcher=fetch}){
    const url=new URL(issuer);
    if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname)))throw Error('Invalid Keycloak issuer');
    const match=url.pathname.match(/^(.*)\/realms\/([^/]+)\/?$/);
    if(!match||!clientId||!clientSecret)throw Error('Invalid provisioning configuration');
    this.tokenUrl=issuer.replace(/\/$/,'')+'/protocol/openid-connect/token';
    this.usersUrl=url.origin+match[1]+'/admin/realms/'+match[2]+'/users';
    this.clientId=clientId;this.clientSecret=clientSecret;this.fetcher=fetcher;
  }
  async request(url,options){
    return this.fetcher(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)});
  }
  async token(){
    const token=await this.request(this.tokenUrl,{method:'POST',body:new URLSearchParams({grant_type:'client_credentials',client_id:this.clientId,client_secret:this.clientSecret})});
    if(!token.ok)throw Error('Provisioning authentication failed');
    const {access_token}=await token.json();
    if(typeof access_token!=='string'||!access_token)throw Error('Invalid provisioning token');
    return access_token;
  }
  async create(username){
    if(typeof username!=='string'||!/^[a-z][a-z0-9-]{0,47}$/.test(username))throw Error('Invalid username');
    const access_token=await this.token();
    const response=await this.request(this.usersUrl,{method:'POST',headers:{Authorization:'Bearer '+access_token,'Content-Type':'application/json'},body:JSON.stringify({username,enabled:false,requiredActions:['UPDATE_PASSWORD']})});
    if(response.status!==201)throw Error('User creation failed');
    const location=response.headers.get('location');
    const subject=location?.split('/').pop();
    if(!subject||!/^[a-zA-Z0-9-]{1,200}$/.test(subject))throw Error('Invalid created user ID');
    return {subject,username,enabled:false};
  }
  async activate(subject,password){
    if(typeof subject!=='string'||!/^[a-zA-Z0-9-]{1,200}$/.test(subject)||typeof password!=='string'||password.length<16||password.length>128)throw Error('Invalid activation parameters');
    const token=await this.token(),url=this.usersUrl+'/'+encodeURIComponent(subject);
    const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
    const reset=await this.request(url+'/reset-password',{method:'PUT',headers,body:JSON.stringify({type:'password',value:password,temporary:true})});
    if(!reset.ok)throw Error('Password initialization failed');
    const enable=await this.request(url,{method:'PUT',headers,body:JSON.stringify({enabled:true,requiredActions:['UPDATE_PASSWORD']})});
    if(!enable.ok)throw Error('User activation failed');
  }
  async remove(subject){
    if(typeof subject!=='string'||!/^[a-zA-Z0-9-]{1,200}$/.test(subject))throw Error('Invalid subject');
    const token=await this.token();
    const response=await this.request(this.usersUrl+'/'+encodeURIComponent(subject),{method:'DELETE',headers:{Authorization:'Bearer '+token}});
    if(!response.ok&&response.status!==404)throw Error('User rollback failed');
  }
}
