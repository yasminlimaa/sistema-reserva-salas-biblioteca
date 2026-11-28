import assert from 'node:assert/strict';
import {readFile,appendFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {hojeBibliotecaISO,proximoDiaUtilApos} from './frontend/src/lib/datas.js';
const root=dirname(fileURLToPath(import.meta.url));
const cfg=parseEnv(await readFile(resolve(root,'.env.apresentacao'),'utf8'));
async function request(port,path,token,method='GET',body,expected=200){
 const r=await fetch(`http://127.0.0.1:${port}${path}`,{method,headers:{...(token?{authorization:`Bearer ${token}`} : {}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});
 const data=r.status===204?null:await r.json();
 assert.equal(r.status,expected,`${port}${path}: ${r.status} ${data?.codigo||''}`);return data;
}
const sessions=[];
async function login(kind){const s=await request(3003,'/auth/login',null,'POST',{perfil:kind==='FUNCIONARIO'?'funcionario':'discente',email:cfg[`EMAIL_${kind}`],senha:cfg.SENHA});sessions.push(s.token);return s.token;}
const a=await login('A'),b=await login('B'),f=await login('FUNCIONARIO');
let id;
try{
 for(const port of [3003,3002,3001,3004,3005])await request(port,'/ready');
 await request(3002,'/salas',a);
 const data=proximoDiaUtilApos(hojeBibliotecaISO());
 const body={sala_id:cfg.SALA_ID,inicio:`${data}T15:00:00-03:00`,fim:`${data}T16:00:00-03:00`,participante_ids:['A','B','C'].map(k=>cfg[`ID_${k}`])};
 const r=await request(3001,'/reservas',a,'POST',body,201);id=r.reserva_id;
 await appendFile(resolve(root,'.env.apresentacao'),`\nRESERVA_ENSAIO_ID=${id}\n`);
 await request(3001,'/reservas',a,'POST',body,409);
 assert.ok((await request(3001,'/reservas',f)).reservas.some(r=>r.reserva_id===id));
 assert.ok((await request(3004,`/chaves/dia?data=${data}`,f)).chaves.some(r=>r.reservaId===id));
 await request(3004,`/chaves/reservas/${id}/retirada`,a,'POST',undefined,403);
 await request(3004,`/chaves/reservas/${id}/retirada`,f,'POST',undefined,201);
 await request(3001,`/reservas/${id}/cancelamento`,a,'POST',undefined,409);
 assert.equal((await request(3001,`/reservas/${id}`,a)).status,'confirmada');
 await request(3004,`/chaves/reservas/${id}/devolucao`,f,'POST');
 assert.equal((await request(3004,`/chaves/reservas/${id}/historico`,f)).historico.length,3);
 await request(3001,`/reservas/${id}/cancelamento`,a,'POST');
 assert.equal((await request(3001,`/reservas/${id}`,a)).status,'cancelada');
 assert.equal((await request(3001,`/disponibilidade?sala_id=${cfg.SALA_ID}&inicio=${encodeURIComponent(body.inicio)}&fim=${encodeURIComponent(body.fim)}`,a)).disponivel,true);
 let notices=[];
 for(let attempt=0;attempt<30;attempt++){
  notices=(await request(3005,'/avisos?limite=100',a)).avisos.filter(n=>n.reservation_id===id);
  if(notices.length===2)break;await new Promise(r=>setTimeout(r,1000));
 }
 assert.equal(notices.length,2,'Worker não entregou os dois avisos no prazo');
 assert.equal((await request(3005,'/avisos?limite=100',b)).avisos.some(n=>n.reservation_id===id),false);
 await request(3005,`/avisos/${notices[0].id}/leitura`,b,'POST',undefined,403);
 await request(3005,`/avisos/${notices[0].id}/leitura`,a,'POST');
 console.log(JSON.stringify({reserva_id:id,event_ids:notices.map(n=>n.event_id),status:'cancelada',historico:3,avisos:2,fluxo:'login real → reserva → chave → devolucao → cancelamento → avisos'}));
}finally{
 if(id){try{await request(3004,`/chaves/reservas/${id}/devolucao`,f,'POST')}catch{}try{await request(3001,`/reservas/${id}/cancelamento`,a,'POST')}catch{}}
 for(const token of sessions)await request(3003,'/auth/logout',token,'POST',undefined,204);
}
for(const port of [3001,3002,3004,3005]){
 const path=port===3001?'/reservas':port===3002?'/salas':port===3004?'/chaves/dia':'/avisos';
 await request(port,path,a,'GET',undefined,401);
}
console.log('Sessão revogada recusada nos demais serviços.');
