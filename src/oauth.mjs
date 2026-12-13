import { jwtVerify } from 'jose';
export async function verifyAccessToken(token,keys,policy) {
  if(typeof token!=='string'||!token||!keys)return null;
  try {
    const {payload}=await jwtVerify(token,keys,{
      issuer:policy.issuer,audience:policy.audience,
      algorithms:['RS256','ES256'],requiredClaims:['exp','sub']
    });
    if(!policy.subjects.includes(payload.sub)||typeof payload.scope!=='string'||!payload.scope.split(' ').includes('zeropoint:access'))return null;
    if(policy.clientId && payload.azp!==policy.clientId)return null;
    if(policy.tokenType && payload.typ!==policy.tokenType)return null;
    return payload.sub;
  }catch{return null;}
}

export async function verifyOwnerToken(token,keys,policy){
  return verifyAccessToken(token,keys,{...policy,subjects:[policy.ownerSubject]});
}
