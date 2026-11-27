import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { validatePlan, writeCase, readKey, writeKey, WRITES, TOTAL } from './carga-mista-plano.mjs';
function exactKeys(obj, expected) { return obj && typeof obj === 'object' && Object.keys(obj).sort().join(',') === expected; }
export function createMixedGate({plan, fixtures, assertLive, fetchImpl=fetch, now=()=>performance.now()}) {
  validatePlan(plan);
  const tokens = new Map(fixtures.map(f=>[f.userId,f.token]));
  const roomTokens = new Map(plan.groups.flatMap(g=>g.rooms.map(id=>[id,tokens.get(g.participante_ids[0])])));
  if ([...roomTokens.values()].some(v=>!v)) throw Error('TOKEN_FIXTURE_AUSENTE');
  const reads = new Set(plan.reads.map(readKey));
  const writes = new Set(Array.from({length:WRITES},(_,i)=>writeKey(writeCase(plan,i))));
  const used = new Set();
  const capability = randomBytes(32).toString('hex');
  let armed=false, closed=false, deadline=0, remaining=TOTAL+8;
  const counts = {leituras:0, escritas:0, respostas_200:0, respostas_201:0, recusadas_gate:0, falhas_upstream:0};
  const live=()=>{assertLive();if(!armed||closed||now()>=deadline||remaining<=0)throw Error('GATE_INATIVO');};
  const server=createServer(async(req,res)=>{
    let forwarded=false;
    try {
      live();
      const a=Buffer.from(req.headers['x-carga-capability']||''), b=Buffer.from(capability);
      if(a.length!==b.length||!timingSafeEqual(a,b))throw Error('CAPACIDADE_INVALIDA');
      const u=new URL(req.url,'http://127.0.0.1');
      let input, key, token, method, body;
      if(req.method==='GET'&&u.pathname==='/disponibilidade') {
        if([...u.searchParams.keys()].sort().join(',')!=='fim,inicio,sala_id')throw Error('QUERY_INVALIDA');
        input=Object.fromEntries(u.searchParams);key=readKey(input);
        if(!reads.has(key))throw Error('LEITURA_FORA_DA_FIXTURE');
        method='GET';token=roomTokens.get(input.sala_id);
      } else if(req.method==='POST'&&u.pathname==='/reservas'&&!u.search) {
        if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw Error('CONTENT_TYPE_INVALIDO');
        let chunks=[],size=0;for await(const chunk of req){size+=chunk.length;if(size>4096)throw Error('CORPO_EXCESSIVO');chunks.push(chunk);}
        input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(!exactKeys(input,'fim,inicio,participante_ids,sala_id'))throw Error('CORPO_INVALIDO');
        key=writeKey(input);if(!writes.has(key)||used.has(key))throw Error('ESCRITA_FORA_DA_FIXTURE_OU_REPETIDA');
        method='POST';body=JSON.stringify(input);token=tokens.get(input.participante_ids[0]);
      } else throw Error('ROTA_INVALIDA');
      live(); if(!token)throw Error('TOKEN_AUSENTE');
      remaining--;if(method==='POST'){used.add(key);counts.escritas++;}else counts.leituras++;
      forwarded=true;
      const upstream=await fetchImpl(`http://127.0.0.1:3001${u.pathname}${u.search}`,{method,headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{})},...(body?{body}:{}),redirect:'error',signal:AbortSignal.timeout(80000)});
      const data=await upstream.text();
      if(method==='GET'&&upstream.status===200)counts.respostas_200++;
      if(method==='POST'&&upstream.status===201)counts.respostas_201++;
      res.writeHead(upstream.status,{'content-type':'application/json','cache-control':'no-store'});res.end(data);
    } catch {
      if(forwarded)counts.falhas_upstream++;else counts.recusadas_gate++;
      if(!res.headersSent)res.writeHead(forwarded?502:403,{'content-type':'application/json'});
      res.end(JSON.stringify({codigo:forwarded?'FALHA_UPSTREAM_GATE':'RECUSA_GATE'}));
    }
  });
  server.requestTimeout=10000; server.headersTimeout=5000;
  return {capability,counts,
    async listen(){await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});return server.address().port;},
    arm(){assertLive();if(armed||closed||!server.listening)throw Error('ARMAMENTO_INVALIDO');armed=true;deadline=now()+450000;},
    async close(){closed=true;if(server.listening)await new Promise((resolve,reject)=>{server.close(e=>e?reject(e):resolve());server.closeIdleConnections?.();});}
  };
}
