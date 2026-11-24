import http from 'k6/http';
import {check,sleep} from 'k6';
import {Counter} from 'k6/metrics';
const input=JSON.parse(open('/dados/entrada.json'));
const first=new Counter('instancia_3001'),second=new Counter('instancia_3006');
export const options={vus:5,duration:'20s',thresholds:{checks:['rate==1'],http_req_failed:['rate==0']},summaryTrendStats:['avg','med','max','p(95)','p(99)']};
export default function(){
 const q=`sala_id=${input.body.sala_id}&inicio=${encodeURIComponent(input.body.inicio)}&fim=${encodeURIComponent(input.body.fim)}`;
 const r=http.get(`http://host.docker.internal:3010/disponibilidade?${q}`,{headers:{Authorization:`Bearer ${input.token}`},timeout:'20s'});
 first.add(r.headers['X-Reservas-Instancia']==='3001'?1:0);second.add(r.headers['X-Reservas-Instancia']==='3006'?1:0);
 check(r,{'disponibilidade válida':r=>r.status===200 && typeof r.json().disponivel==='boolean'});sleep(0.2);
}
