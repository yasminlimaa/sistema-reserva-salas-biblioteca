import { spawn } from 'node:child_process';
import { mkdir, open } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=dirname(fileURLToPath(import.meta.url));
if(Number(process.versions.node.split('.')[0])!==24)throw new Error('Use Node 24: nvm use 24');
await mkdir(resolve(root,'.logs-local'),{recursive:true});
const children=[];
let closing=false;
function stop(){if(closing)return;closing=true;for(const child of children)child.kill('SIGTERM');}
process.on('SIGINT',stop);process.on('SIGTERM',stop);
async function run(name,cwd,args,env={}){
 const log=await open(resolve(root,'.logs-local',`${name}.log`),'a',0o600);
 const child=spawn(process.execPath,args,{cwd:resolve(root,cwd),env:{...process.env,...env},stdio:['ignore',log.fd,log.fd]});
 children.push(child);await log.close();
 child.on('error',()=>{console.error(`${name}: falha ao iniciar`);process.exitCode=1;stop();});
 child.on('exit',code=>{if(!closing){console.error(`${name} encerrou (${code}); consulte codigo/.logs-local/${name}.log`);process.exitCode=1;stop();}});
}
const flags=['--env-file=.env.app','--env-file=.env.demo'];
try{
 for(const s of ['usuarios','salas','reservas','chaves','notificacoes'])await run(s,`backend/${s}`,[...flags,'server.js']);
 for(const port of [3003,3002,3001,3004,3005]){
  let ready=false;
  for(let attempt=0;attempt<30&&!closing;attempt++){
   try{ready=(await fetch(`http://127.0.0.1:${port}/ready`,{signal:AbortSignal.timeout(1000)})).ok;}catch{}
   if(ready)break;await new Promise(r=>setTimeout(r,500));
  }
  if(!ready)throw new Error(`Serviço ${port} indisponível`);
 }
 await run('worker-reservas','backend/reservas',[...flags,'worker.js']);
 await run('worker-notificacoes','backend/notificacoes',[...flags,'worker.js']);
 await run('frontend','frontend',['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5173','--strictPort']);
 console.log('APIs prontas; frontend http://127.0.0.1:5173. Logs em codigo/.logs-local. Ctrl+C encerra este conjunto.');
}catch(e){console.error(e.message);process.exitCode=1;stop();}
