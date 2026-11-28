import http from 'k6/http';
import execution from 'k6/execution';
import { Counter, Trend } from 'k6/metrics';
import { RATE, DURATION, validatePlan, operation } from './carga-mista-plano.mjs';
const base=__ENV.GATE_URL;
if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(base||'')||!/^[0-9a-f]{64}$/.test(__ENV.GATE_CAPABILITY||''))throw Error('GATE_INVALIDO');
const plan=validatePlan(JSON.parse(__ENV.MIXED_PLAN));
const reads=new Counter('leituras');const writes=new Counter('escritas');const created=new Counter('criadas');const unexpected=new Counter('respostas_inesperadas');
const readLatency=new Trend('latencia_leitura_ms',true);const writeLatency=new Trend('latencia_escrita_ms',true);
export const options={scenarios:{mista:{executor:'constant-arrival-rate',rate:RATE,timeUnit:'1s',duration:`${DURATION}s`,preAllocatedVUs:30,maxVUs:150,gracefulStop:'90s'}},thresholds:{dropped_iterations:['count==0'],respostas_inesperadas:['count==0'],http_req_failed:['rate==0']},summaryTrendStats:['avg','med','p(95)','p(99)','max']};
export default function(){
 const {type,body}=operation(plan,execution.scenario.iterationInTest);
 const params={headers:{'x-carga-capability':__ENV.GATE_CAPABILITY},timeout:'80s',redirects:0,tags:{operacao:type,name:type==='write'?'POST /reservas':'GET /disponibilidade'}};
 let r,valid=false;
 if(type==='write'){
   writes.add(1);params.headers['content-type']='application/json';r=http.post(`${base}/reservas`,JSON.stringify(body),params);writeLatency.add(r.timings.duration);
   try{const data=r.json();valid=r.status===201&&typeof data.reserva_id==='string'&&data.status==='confirmada'&&data.sala_id===body.sala_id&&data.responsavel_id===body.participante_ids[0];}catch{}
   created.add(valid?1:0);
 }else{
   reads.add(1);const query=`sala_id=${encodeURIComponent(body.sala_id)}&inicio=${encodeURIComponent(body.inicio)}&fim=${encodeURIComponent(body.fim)}`;
   r=http.get(`${base}/disponibilidade?${query}`,params);readLatency.add(r.timings.duration);
   try{const data=r.json();valid=r.status===200&&data.sala_id===body.sala_id&&data.disponivel===true;}catch{}
 }
 unexpected.add(valid?0:1);
}
