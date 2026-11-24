import assert from 'node:assert/strict';
import test from 'node:test';
import amqp from 'amqplib';
import { startConsumer, notificationQueue, errorQueue } from '../consumer.js';
const url=process.env.AMQP_TEST_URL;
if(!url || !new URL(url).pathname.includes('codex-ensaio-'))throw new Error('Use AMQP_TEST_URL de um vhost exclusivo codex-ensaio-*');
test('broker real confirma quarentena, limita retry e recupera original após perda de confirm', {timeout:45000},async()=>{
 const connection=await amqp.connect(url);const channel=await connection.createConfirmChannel();
 let consumer;
 const outcomes=[];
 async function waitFor(condition){const end=Date.now()+20000;while(Date.now()<end){if(await condition())return;await new Promise(r=>setTimeout(r,50));}throw new Error('Prazo excedido no ensaio do broker');}
 const publish=(body,id)=>new Promise((resolve,reject)=>channel.sendToQueue(notificationQueue,Buffer.from(body),{persistent:true,messageId:id},e=>e?reject(e):resolve()));
 try{
  for(const queue of [notificationQueue,errorQueue]){
   const state=await channel.assertQueue(queue,{durable:true});
   assert.equal(state.consumerCount,0,'O vhost de ensaio não pode ter outro consumidor');
   await channel.purgeQueue(queue);
  }
  consumer=await startConsumer({amqpUrl:url,repository:{async recordEvent(){throw new Error('BANCO_INDISPONIVEL_SIMULADO');}},onEvent:o=>outcomes.push(o)});
  await publish('{}','retry');
  await waitFor(()=>outcomes.some(o=>o.motivo==='TENTATIVAS_ESGOTADAS'));
  const failed=await channel.get(errorQueue,{noAck:true});assert.equal(failed.properties.headers.attempts,5);
  assert.equal(outcomes.filter(o=>o.status==='retry_agendado').length,4);
  await consumer.close();
  consumer=await startConsumer({amqpUrl:url,repository:{},onEvent:o=>outcomes.push(o)});
  const original=consumer.channel.sendToQueue.bind(consumer.channel);
  let sent=false;
  // Broker recebe a cópia, mas o callback de confirm não chega à lógica do consumidor.
  consumer.channel.sendToQueue=(q,body,options,_confirm)=>{sent=true;return original(q,body,options,()=>{});};
  await publish('{','confirm-perdido');await waitFor(()=>sent);
  await consumer.close();
  await waitFor(async()=> (await channel.checkQueue(notificationQueue)).messageCount===1);
  consumer=await startConsumer({amqpUrl:url,repository:{},onEvent:o=>outcomes.push(o)});
  await waitFor(()=>outcomes.some(o=>o.motivo==='JSON_INVALIDO'));
  const queue=await channel.checkQueue(errorQueue);assert.ok(queue.messageCount>=1);
  await waitFor(async()=> (await channel.checkQueue(notificationQueue)).messageCount===0);
  console.log('Broker real: quatro retries, quinta falha em quarentena, original recuperada após conexão interrompida.');
 }finally{await consumer?.close();await connection.close();}
});
