import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { processDelivery, errorQueue, notificationQueue } from '../consumer.js';
test('duplicata reconhecida pelo repositório recebe ACK sem novo efeito', async () => {
  const { channel, message } = fixture('{}');
  const result = await processDelivery(channel, message, {
    async recordEvent() { return { duplicado: true, aviso: { event_id: 'e', aviso_id: 'a' } }; },
  });
  assert.equal(result.status, 'duplicado_ignorado');
  assert.deepEqual(channel.acked, [message]);
  assert.equal(channel.sent.length, 0);
});
function fixture(content = '{') {
  const channel = new EventEmitter();
  channel.sent = []; channel.acked = [];
  channel.ack = m => channel.acked.push(m);
  channel.sendToQueue = (queue, body, options, confirm) => { channel.sent.push({ queue, body, options, confirm }); return true; };
  return { channel, message: { content: Buffer.from(content), properties: { messageId: 'e' } } };
}
test('original só recebe ACK após confirm; nack e return preservam original', async () => {
  for (const mode of ['ok', 'nack', 'return']) {
    const {channel, message} = fixture();
    const pending = processDelivery(channel, message, {});
    assert.equal(channel.acked.length, 0);
    const sent = channel.sent[0];
    assert.equal(sent.queue, errorQueue);
    assert.equal(sent.options.persistent, true);
    assert.equal(sent.options.messageId, 'e');
    if (mode === 'return') channel.emit('return', message);
    sent.confirm(mode === 'nack' ? new Error('nack') : null);
    if(mode === 'ok') { await pending; assert.equal(channel.acked.length, 1); }
    else { await assert.rejects(pending); assert.equal(channel.acked.length, 0); }
  }
});
test('confirm travado expira sem ACK', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const {channel,message} = fixture();
  const pending = assert.rejects(processDelivery(channel,message,{}), /TIMEOUT/);
  t.mock.timers.tick(10000); await pending;
  assert.equal(channel.acked.length, 0);
  assert.equal(channel.listenerCount('return'), 0);
});
test('retry aguarda 2s e persiste contagem até quinta falha', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  let message = fixture('{}').message;
  for(let attempt=1;attempt<=5;attempt++) {
    const {channel} = fixture(); let calls=0;
    channel.sendToQueue=(queue,body,options,confirm)=>{channel.sent.push({queue,body,options});confirm();return true;};
    const pending=processDelivery(channel,message,{async recordEvent(){calls++;throw new Error('DB_OFFLINE');}});
    if(attempt>1){assert.equal(calls,0);t.mock.timers.tick(1999);assert.equal(calls,0);t.mock.timers.tick(1);}
    const result=await pending;
    assert.equal(calls,1);
    const sent=channel.sent[0];
    assert.equal(sent.options.headers.attempts,attempt);
    assert.equal(sent.queue,attempt===5?errorQueue:notificationQueue);
    assert.equal(result.status,attempt===5?'quarentena':'retry_agendado');
    assert.equal(channel.acked.length,1);
    message={content:sent.body,properties:sent.options};
  }
});
test('commit e drain são aguardados antes do ACK', async () => {
  const {channel,message}=fixture('{}');let commit;
  const pending=processDelivery(channel,message,{recordEvent:()=>new Promise(resolve=>{commit=resolve;})});
  assert.equal(channel.acked.length,0);
  commit({aviso:{event_id:'e',aviso_id:'a'},duplicado:false});await pending;
  assert.equal(channel.acked.length,1);
  const f=fixture();let confirm;
  f.channel.sendToQueue=(_q,_b,_o,cb)=>{confirm=cb;return false;};
  const forwarding=processDelivery(f.channel,f.message,{});confirm();await Promise.resolve();
  assert.equal(f.channel.acked.length,0);f.channel.emit('drain');await forwarding;
  assert.equal(f.channel.acked.length,1);
});
