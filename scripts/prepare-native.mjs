// Create a separate native bundle; use the minimal locked native dependencies.
import {mkdir,copyFile,writeFile,readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const files=['fixture-agent.mjs','security.mjs','workspace.mjs','process-engine.mjs','portable-agent.mjs'];
const root=fileURLToPath(new URL('../',import.meta.url));
if(process.argv.length!==3)throw Error('Usage: node scripts/prepare-native.mjs NEW_DIRECTORY');
const target=resolve(process.argv[2]);
await mkdir(target,{mode:0o700}); // Refuse existing directory, never overwrite.
await mkdir(join(target,'src'),{mode:0o700});
await mkdir(join(target,'workspace'),{mode:0o700});
const paths=[];
for(const name of files){
  await copyFile(join(root,'src',name),join(target,'src',name));
  paths.push('src/'+name);
}
for(const name of ['package.json','package-lock.json']){
  await copyFile(join(root,'gateway',name),join(target,name));
  paths.push(name);
}
const checksums=[];
for(const path of paths){
  const sha=createHash('sha256').update(await readFile(join(target,path))).digest('hex');
  checksums.push(sha+'  '+path);
}
await writeFile(join(target,'SHA256SUMS'),checksums.join('\n')+'\n',{flag:'wx',mode:0o600});
await writeFile(join(target,'workspace','hello.txt'),'ZeroPoint P061 portable fixture\n',{flag:'wx',mode:0o600});
await writeFile(join(target,'.gitignore'),'.env\n.env.*\nnode_modules/\nworkspace/\n',{flag:'wx'});
console.log('Native bundle created. Install its locked dependencies with npm ci --omit=dev --ignore-scripts --no-audit --no-fund.');
console.log('Use a private agent config and run node --env-file=.env src/portable-agent.mjs.');
