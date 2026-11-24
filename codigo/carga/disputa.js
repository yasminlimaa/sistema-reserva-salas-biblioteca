import http from 'k6/http';
import { Counter } from 'k6/metrics';
import { check } from 'k6';
const input=JSON.parse(open('/dados/entrada.json'));
const wins=new Counter('reservas_criadas'),conflicts=new Counter('conflitos'),unexpected=new Counter('inesperados');
const first=new Counter('instancia_3001'),second=new Counter('instancia_3006');
export const options={scenarios:{disputa:{executor:'shared-iterations',vus:Number(__ENV.CONCORRENCIA||input.count),iterations:input.count,maxDuration:'5m'}},thresholds:{checks:['rate==1'],reservas_criadas:['count==1'],conflitos:[`count==${input.count-1}`],inesperados:['count==0']},summaryTrendStats:['avg','min','med','max','p(95)','p(99)']};
http.setResponseCallback(http.expectedStatuses(201,409));
export default function(){
 const r=http.post(`${__ENV.BASE_URL||'http://host.docker.internal:3001'}/reservas`,JSON.stringify(input.body),{headers:{Authorization:`Bearer ${input.token}`,'Content-Type':'application/json'},timeout:'80s'});
 let conflict=false;
 if(r.status===409){
  try{conflict=r.json('codigo')==='CONFLITO_HORARIO';}catch{/* Resposta fora do contrato conta como inesperada. */}
 }
 const expected=r.status===201||conflict;
 first.add(r.headers['X-Reservas-Instancia']==='3001'?1:0);second.add(r.headers['X-Reservas-Instancia']==='3006'?1:0);
 wins.add(r.status===201?1:0);conflicts.add(conflict?1:0);unexpected.add(expected?0:1);
 check(expected,{'criação ou conflito esperado':value=>value});
}
