// Generate a local policy fragment; never installs or executes a tool.
import {isAbsolute,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const check=(x,m)=>{if(!x)throw Error(m)};
export function developmentProfiles({cargo,git,project='.'}){
  const validExe=x=>typeof x==='string'&&isAbsolute(x)&&x.length<=1024&&!x.includes('\0');
  check(validExe(cargo),'Use the locally verified absolute Cargo executable');
  check(git===undefined||validExe(git),'Use the locally verified absolute Git executable');
  check(typeof project==='string'&&project.length<=512&&(project==='.'||project.split('/').length<=24&&project.split('/').every(v=>/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.endsWith('.'))),'Invalid workspace-relative project');
  const profile=(id,executable,args,toolchainEnv=false)=>({id,executable,args,cwd:project,timeoutMs:900000,maxOutputBytes:2*1024*1024,toolchainEnv});
  const profiles=[
    profile('rust-check',cargo,['check','--locked','--offline'],true),
    profile('rust-test',cargo,['test','--locked','--offline'],true),
    profile('rust-build',cargo,['build','--release','--locked','--offline'],true),
    profile('rust-fmt',cargo,['fmt','--all','--','--check'],true),
    profile('rust-clippy',cargo,['clippy','--locked','--offline','--all-targets','--','-D','warnings'],true)
  ];
  if(git)profiles.push(
    profile('git-status',git,['--no-pager','-c','core.fsmonitor=false','status','--porcelain=v1']),
    profile('git-diff-stat',git,['--no-pager','diff','--no-ext-diff','--stat']),
    profile('git-log',git,['--no-pager','log','-10','--oneline'])
  );
  return {profileJobs:true,profiles};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [cargo,project='.',git]=process.argv.slice(2);
  if(!cargo)throw Error('Usage: dev-profiles.mjs ABSOLUTE_CARGO [WORKSPACE_PROJECT] [ABSOLUTE_GIT]');
  console.log(JSON.stringify(developmentProfiles({cargo,git,project}),null,2));
}
