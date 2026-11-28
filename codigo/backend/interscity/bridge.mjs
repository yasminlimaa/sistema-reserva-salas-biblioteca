import { createRequire } from 'node:module';
import { validateUrl } from '../notificacoes/integration/isolation.js';
const require = createRequire(new URL('../notificacoes/package.json', import.meta.url));
export const BASE = 'http://127.0.0.1:18000';
export const CAPABILITY = 'biblioteca_reserva';
export const QUEUE = 'interscity.reservas';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const STATUS = new Map([['reserva.confirmada','confirmada'],['reserva.cancelada','cancelada']]);
export function validateMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('MAPA_INVALIDO');
  const entries = Object.entries(value);
  if (!entries.length || entries.some(([k,v]) => !UUID.test(k) || typeof v !== 'string' || !UUID.test(v)) || new Set(entries.map(([,v])=>v)).size !== entries.length) throw Error('MAPA_INVALIDO');
  return new Map(entries);
}
export function projectEvent(event, messageId, roomMap) {
  if (!event || event.schema_version !== 1 || !STATUS.has(event.event_type) || ![event.event_id,event.reservation_id,event.room_id].every(v=>typeof v==='string'&&UUID.test(v)) || messageId!==event.event_id || ![event.inicio,event.fim,event.occurred_at].every(v=>typeof v==='string'&&Number.isFinite(Date.parse(v))) || Date.parse(event.fim)<=Date.parse(event.inicio)) throw Error('EVENTO_INVALIDO');
  const uuid=roomMap.get(event.room_id);
  if (!uuid) return null;
  return {uuid, data:{event_id:event.event_id,reserva_id:event.reservation_id,sala_id:event.room_id,status_reserva:STATUS.get(event.event_type),inicio:event.inicio,fim:event.fim,ocorrido_em:event.occurred_at}};
}
export async function sendProjection(projection, fetchImpl=fetch) {
  const r=await fetchImpl(`${BASE}/adaptor/resources/${projection.uuid}/data/${CAPABILITY}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({data:[{...projection.data,timestamp:new Date().toISOString()}]}),redirect:'error',signal:AbortSignal.timeout(8000)});
  if (!r.ok) throw Error('INTERSCITY_HTTP_'+r.status);
  await r.arrayBuffer();
}
export async function processDelivery(channel,msg,roomMap,send=sendProjection) {
  let projection;
  try {projection=projectEvent(JSON.parse(msg.content.toString('utf8')),msg.properties?.messageId,roomMap);}
  catch {channel.reject(msg,false);return {status:'evento_invalido'};}
  if (!projection) {channel.ack(msg);return {status:'sala_nao_mapeada'};}
  try {await send(projection);} catch {channel.nack(msg,false,true);throw Error('ENVIO_INTERSCITY_FALHOU');}
  channel.ack(msg);
  return {status:'enviado',...projection.data,uuid:projection.uuid};
}
export async function openBridge({amqpUrl,roomMap,ephemeral=false}) {
  const mapping=validateMap(roomMap);
  const url=validateUrl(amqpUrl,'AMQP');
  const amqp=require('amqplib');
  const connection=await amqp.connect(url,{timeout:10000});
  let failed=false;connection.on('error',()=>{failed=true;});connection.on('close',()=>{failed=true;});
  try {
    const channel=await connection.createChannel();channel.on('error',()=>{failed=true;});channel.on('close',()=>{failed=true;});
    await channel.assertExchange('reservas.eventos','topic',{durable:true});
    if (!ephemeral) await channel.assertQueue(`${QUEUE}.erros`,{durable:true});
    const {queue}=await channel.assertQueue(ephemeral?'':QUEUE,ephemeral?{exclusive:true,autoDelete:true,durable:false}:{durable:true,arguments:{'x-dead-letter-exchange':'','x-dead-letter-routing-key':`${QUEUE}.erros`}});
    for (const key of STATUS.keys()) await channel.bindQueue(queue,'reservas.eventos',key);
    return {queue,async next(){if(failed)throw Error('CANAL_AMQP_INATIVO');const msg=await channel.get(queue,{noAck:false});return msg?processDelivery(channel,msg,mapping):null;},async close(){await connection.close();}};
  } catch(e){try{await connection.close();}catch{}throw e;}
}
