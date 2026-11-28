import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPool} from '../backend/reservas/db.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const input=JSON.parse(await readFile(resolve(root,'.carga-local/entrada.json'),'utf8'));
const env=parseEnv(await readFile(resolve(root,'backend/reservas/.env.app'),'utf8'));
if(env.PG_CA_CERT_PATH)env.PG_CA_CERT_PATH=resolve(root,'backend/reservas',env.PG_CA_CERT_PATH);
const pool=createPool(env);
try{
 const {rows}=await pool.query('SELECT reserva_id FROM reservas.reservas WHERE sala_id=$1 AND inicio=$2 AND fim=$3',[input.body.sala_id,input.body.inicio,input.body.fim]);
 assert.equal(rows.length,1,'Deve haver exatamente uma reserva para esse intervalo isolado');
 const id=rows[0].reserva_id;
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM reservas.outbox WHERE reservation_id=$1 AND event_type='reserva.confirmada'",[id])).rows[0].n,1);
 const response=await fetch(`http://127.0.0.1:3001/reservas/${id}/cancelamento`,{method:'POST',headers:{authorization:`Bearer ${input.token}`}});
 assert.equal(response.status,200);
 const result={tentativas:input.count,reserva_id:id,reservas_no_banco:1,eventos_confirmacao:1,status_final:'cancelada'};
 await writeFile(resolve(root,`.carga-local/verificacao-${input.count}.json`),JSON.stringify(result,null,2));
 await fetch('http://127.0.0.1:3003/auth/logout',{method:'POST',headers:{authorization:`Bearer ${input.token}`}});
 console.log(JSON.stringify(result));
}finally{await pool.end()}
