import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { secureUrl } from '../src/security.mjs';

export function realmConfig(rawResource,clientId,rawRedirect,publicClient=false) {
  const resource=secureUrl(rawResource,'https:');
  if(resource.pathname!=='/mcp')throw Error('Resource must be the exact HTTPS /mcp endpoint');
  if(typeof clientId!=='string'||!/^[a-zA-Z0-9._-]{3,80}$/.test(clientId))throw Error('Invalid client ID');
  const redirect=secureUrl(rawRedirect,'https:');
  if(rawRedirect.includes('*'))throw Error('Wildcard redirects are forbidden');
  return {
    realm:'zeropoint',enabled:true,sslRequired:'all',registrationAllowed:false,
    resetPasswordAllowed:false,rememberMe:false,loginWithEmailAllowed:false,
    bruteForceProtected:true,accessTokenLifespan:900,ssoSessionIdleTimeout:604800,ssoSessionMaxLifespan:2592000,
    revokeRefreshToken:true,refreshTokenMaxReuse:0,
    clientScopes:[{name:'zeropoint:access',protocol:'openid-connect',
      attributes:{'include.in.token.scope':'true','display.on.consent.screen':'true','consent.screen.text':'Access your enrolled ZeroPoint devices'},
      protocolMappers:[{name:'ZeroPoint resource audience',protocol:'openid-connect',protocolMapper:'oidc-audience-mapper',config:{'included.custom.audience':resource.href,'id.token.claim':'false','access.token.claim':'true'}}]}],
    clients:[{clientId,name:'ZeroPoint MCP client',enabled:true,protocol:'openid-connect',
      publicClient,clientAuthenticatorType:'client-secret',standardFlowEnabled:true,
      implicitFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:false,
      consentRequired:true,redirectUris:[redirect.href],webOrigins:[],
      attributes:{'pkce.code.challenge.method':'S256','oauth2.device.authorization.grant.enabled':'false'},
      protocolMappers:[{name:'ZeroPoint owner subject',protocol:'openid-connect',protocolMapper:'oidc-sub-mapper',config:{'access.token.claim':'true','introspection.token.claim':'true'}}],
      defaultClientScopes:['basic','zeropoint:access'],optionalClientScopes:[]}]
  };
}
export function dashboardClient(rawResource,clientId='zeropoint-dashboard'){
  const resource=secureUrl(rawResource,'https:');
  if(resource.pathname!=='/mcp'||!/^[a-zA-Z0-9._-]{3,80}$/.test(clientId))throw Error('Invalid dashboard configuration');
  return {clientId,name:'ZeroPoint Dashboard',enabled:true,protocol:'openid-connect',publicClient:true,standardFlowEnabled:true,implicitFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:false,consentRequired:true,redirectUris:[resource.origin+'/'],webOrigins:[resource.origin],attributes:{'pkce.code.challenge.method':'S256'},defaultClientScopes:['basic','zeropoint:access'],optionalClientScopes:[]};
}
export function provisioningClient(clientId='zeropoint-provisioning'){
  if(!/^[a-zA-Z0-9._-]{3,80}$/.test(clientId))throw Error('Invalid provisioning client ID');
  return {clientId,name:'ZeroPoint User Provisioning',enabled:true,protocol:'openid-connect',publicClient:false,clientAuthenticatorType:'client-secret',standardFlowEnabled:false,implicitFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:true,fullScopeAllowed:false,redirectUris:[],webOrigins:[],defaultClientScopes:['basic','roles'],optionalClientScopes:[]};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [resource,id,redirect,mode='confidential']=process.argv.slice(2);
  if(!['public','confidential'].includes(mode))throw Error('Choose public or confidential');
  const result=realmConfig(resource,id,redirect,mode==='public');
  mkdirSync('identity/local',{recursive:true,mode:0o755});
  writeFileSync('identity/local/zeropoint-realm.json',JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o644});
  console.log('Realm import created. No users or secrets included. Create the owner locally through Keycloak and configure MFA.');
}
