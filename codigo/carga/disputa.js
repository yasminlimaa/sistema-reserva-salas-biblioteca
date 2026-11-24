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
 first.add(r.headers['X-Reservas-Instancia']==='3001'?1:0);second.add(r.headers['X-Reservas-Instancia']==='3006'?1:0);
 wins.add(r.status===201?1:0);conflicts.add(r.status===409?1:0);unexpected.add([201,409].includes(r.status)?0:1);
 check(r,{'criação ou conflito esperado':r=>[201,409].includes(r.status)});
}
