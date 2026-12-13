// Gateway authorization: owner unchanged; optional exact-subject, read-only viewer grants.
const fullName=/^[a-z][a-z0-9-]{0,23}__[A-Za-z0-9_-]{1,38}$/;
export function createAccessPolicy(raw,ownerSubject){
  const viewers=new Map();
  if(raw){
    const data=JSON.parse(raw);
    if(!Array.isArray(data)||data.length>16)throw Error('Invalid viewer policy');
    for(const entry of data){
      if(!entry||Object.keys(entry).some(k=>!['subject','tools'].includes(k))||typeof entry.subject!=='string'||!entry.subject||entry.subject.length>200||[ownerSubject,'local-owner','owner-admin'].includes(entry.subject)||viewers.has(entry.subject)||!Array.isArray(entry.tools)||entry.tools.length>100||!entry.tools.every(n=>typeof n==='string'&&fullName.test(n)))throw Error('Invalid viewer grant');
      viewers.set(entry.subject,new Set(entry.tools));
    }
  }
  const isOwner=actor=>typeof actor==='string'&&(actor==='local-owner'||(!!ownerSubject&&actor===ownerSubject));
  return {isOwner,subjects:[...(ownerSubject?[ownerSubject]:[]),...viewers.keys()],
    canCall(actor,full,descriptor){
      if(isOwner(actor))return true;
      return viewers.get(actor)?.has(full)===true&&descriptor?.annotations?.readOnlyHint===true&&descriptor?.annotations?.destructiveHint===false;
    }};
}
