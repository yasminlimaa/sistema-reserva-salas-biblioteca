import { setTimeout as sleep } from 'node:timers/promises';
import { openBridge } from './bridge.mjs';
let stopping=false,bridge;
process.on('SIGINT',()=>{stopping=true;});process.on('SIGTERM',()=>{stopping=true;});
try {
  bridge=await openBridge({amqpUrl:process.env.INTEGRATION_AMQP_URL,roomMap:JSON.parse(process.env.ISC_ROOM_MAP||'{}')});
  console.log(JSON.stringify({tipo:'integrador_pronto',fila:bridge.queue}));
  while(!stopping){const result=await bridge.next();if(result)console.log(JSON.stringify(result));else await sleep(250);}
} catch {console.error('INTEGRADOR_FALHOU: verificar ambiente local, mapa e disponibilidade do InterSCity');process.exitCode=1;}
finally {try{await bridge?.close();}catch{process.exitCode=1;}}
