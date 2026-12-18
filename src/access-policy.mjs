import {createHash,timingSafeEqual} from 'node:crypto';
// Gateway owner and explicitly assigned tenant devices. No implicit cross-tenant access.
const fullName=/^[a-z][a-z0-9-]{0,23}__[A-Za-z0-9_-]{1,38}$/;
const deviceId=/^[a-z][a-z0-9-]{0,23}$/;
const tenantId=/^[a-z][a-z0-9-]{0,47}$/;
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
export function createAccessPolicy(raw,ownerSubject,rawTenants,rawServices){
  const viewers=new Map(),members=new Map(),assigned=new Map(),tenants=new Set(),services=new Map(),serviceHashes=new Set();
  const validSubject=s=>typeof s==='string'&&s.length>0&&s.length<=200&&!s.startsWith('service:')&&![ownerSubject,'local-owner','owner-admin'].includes(s);
  if(rawTenants){
    const data=JSON.parse(rawTenants);
    if(!Array.isArray(data)||data.length>64)throw Error('Invalid tenant policy');
    for(const entry of data){
      if(!object(entry)||Object.keys(entry).some(k=>!['id','devices','members'].includes(k))||typeof entry.id!=='string'||!tenantId.test(entry.id)||tenants.has(entry.id)||!Array.isArray(entry.devices)||entry.devices.length>128||!Array.isArray(entry.members)||entry.members.length<1||entry.members.length>64)throw Error('Invalid tenant');
      tenants.add(entry.id);
      const devices=new Set();
      for(const id of entry.devices){
        if(typeof id!=='string'||!deviceId.test(id)||assigned.has(id))throw Error('Device assigned more than once or invalid');
        devices.add(id);assigned.set(id,entry.id);
      }
      for(const m of entry.members){
        if(!object(m)||Object.keys(m).some(k=>!['subject','role'].includes(k))||!validSubject(m.subject)||members.has(m.subject)||!['viewer','operator'].includes(m.role))throw Error('Invalid or duplicate tenant member');
        members.set(m.subject,{tenant:entry.id,role:m.role,devices});
      }
    }
  }
  if(raw){
    const data=JSON.parse(raw);
    if(!Array.isArray(data)||data.length>16)throw Error('Invalid viewer policy');
    for(const entry of data){
      if(!object(entry)||Object.keys(entry).some(k=>!['subject','tools'].includes(k))||!validSubject(entry.subject)||members.has(entry.subject)||viewers.has(entry.subject)||!Array.isArray(entry.tools)||entry.tools.length>100||!entry.tools.every(n=>typeof n==='string'&&fullName.test(n)&&!assigned.has(n.split('__')[0])))throw Error('Invalid viewer grant or cross-tenant device');
      viewers.set(entry.subject,new Set(entry.tools));
    }
  }
  if(ownerSubject?.startsWith('service:'))throw Error('Reserved owner subject');
  if(rawServices){
    const data=JSON.parse(rawServices);
    if(!Array.isArray(data)||data.length>32)throw Error('Invalid service grants');
    for(const entry of data){
      if(!object(entry)||Object.keys(entry).some(k=>!['id','sha256','tools','tenant','allowWrites'].includes(k))||typeof entry.id!=='string'||!tenantId.test(entry.id)||services.has('service:'+entry.id)||typeof entry.sha256!=='string'||!/^[a-f0-9]{64}$/.test(entry.sha256)||serviceHashes.has(entry.sha256)||!Array.isArray(entry.tools)||entry.tools.length<1||entry.tools.length>100||!entry.tools.every(n=>typeof n==='string'&&fullName.test(n))||new Set(entry.tools).size!==entry.tools.length||(entry.tenant!==undefined&&!tenants.has(entry.tenant))||(entry.allowWrites!==undefined&&typeof entry.allowWrites!=='boolean'))throw Error('Invalid service grant');
      if(!entry.tools.every(n=>assigned.get(n.split('__')[0])===entry.tenant))throw Error('Service grant crosses tenant boundary');
      serviceHashes.add(entry.sha256);services.set('service:'+entry.id,{hash:Buffer.from(entry.sha256,'hex'),tools:new Set(entry.tools),allowWrites:entry.allowWrites===true});
    }
  }
  function authenticateService(token){
    if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))return null;
    const hash=createHash('sha256').update(token).digest();
    let actor=null;for(const [id,s] of services)if(timingSafeEqual(hash,s.hash))actor=id;
    return actor;
  }
  const isOwner=actor=>typeof actor==='string'&&(actor==='local-owner'||(!!ownerSubject&&actor===ownerSubject));
  const canSeeDevice=(actor,id)=>(isOwner(actor)&&!assigned.has(id))||members.get(actor)?.devices.has(id)===true;
  const readonly=d=>d?.annotations?.readOnlyHint===true&&d?.annotations?.destructiveHint===false;
  return {isOwner,canSeeDevice,sameDeviceTenant:(a,b)=>assigned.get(a)===assigned.get(b),authenticateService,tenantForOperator:actor=>members.get(actor)?.role==='operator'?members.get(actor).tenant:null,canEnroll:(actor,id)=>members.get(actor)?.role==='operator'&&members.get(actor)?.devices.has(id)===true,subjects:[...(ownerSubject?[ownerSubject]:[]),...viewers.keys(),...members.keys()],
    canListDevices:actor=>isOwner(actor)||members.has(actor),
    canCall(actor,full,descriptor){
      if(isOwner(actor))return full==='list_paired_devices'||full==='ping_device'||(typeof full==='string'&&fullName.test(full)&&!assigned.has(full.split('__')[0]));
      const service=services.get(actor);
      if(service)return service.tools.has(full)&&!!descriptor&&(service.allowWrites||readonly(descriptor));
      const member=members.get(actor);
      if(member){
        if(full==='list_paired_devices'||full==='ping_device')return true;
        return typeof full==='string'&&fullName.test(full)&&member.devices.has(full.split('__')[0])&&!!descriptor&&(member.role==='operator'||readonly(descriptor));
      }
      return viewers.get(actor)?.has(full)===true&&readonly(descriptor);
    }};
}
