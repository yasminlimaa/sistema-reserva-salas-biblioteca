import http from 'node:http';
// shortcut: proxy local sem health checks; substituir por proxy operacional antes de implantar.
const ports=(process.env.BACKENDS||'3001,3006').split(',').map(Number);
if(!ports.length||ports.some(p=>!Number.isInteger(p)||p<1024||p>65535))throw new Error('BACKENDS deve conter portas locais válidas');
let index=0;
const server=http.createServer((req,res)=>{
 const port=ports[index++%ports.length];
 const upstream=http.request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers},response=>{
  res.writeHead(response.statusCode,{...response.headers,'x-reservas-instancia':String(port)});response.pipe(res);
 });
 upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502,{'content-type':'application/json'});res.end('{"mensagem":"Instancia indisponivel"}');});
 req.on('aborted',()=>upstream.destroy());req.pipe(upstream);
});
server.listen(3010,'127.0.0.1',()=>console.log(`Proxy local 3010 → ${ports.join(', ')}. Sem retry automático de escritas.`));
process.on('SIGINT',()=>server.close());process.on('SIGTERM',()=>server.close());
