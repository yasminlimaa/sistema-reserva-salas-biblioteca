import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';

// Porta efÃªmera somente em loopback, capacidade efÃªmera e destinos fixos pelo supervisor.
export function createSupervisorGate({ fixture, assertLive, fetchImpl = fetch, now = () => performance.now() }) {
  const capability = randomBytes(32).toString('hex');
  let revoked = false;
  let deadline = 0, remaining = 0, armed = false;
  const allowedRooms = new Set(fixture.rooms.map(room => room.id));
  const server = createServer(async (request, response) => {
    try {
      assertLive();
      const supplied = Buffer.from(request.headers['x-carga-capability'] || '');
      const expected = Buffer.from(capability);
      if (revoked || !armed || now() >= deadline || remaining <= 0 || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error('NAO_AUTORIZADO');
      const url = new URL(request.url, 'http://127.0.0.1');
      if (request.method !== 'GET' || url.pathname !== '/disponibilidade' || [...url.searchParams.keys()].sort().join(',') !== 'fim,inicio,sala_id'
          || !allowedRooms.has(url.searchParams.get('sala_id')) || url.searchParams.get('inicio') !== fixture.inicio || url.searchParams.get('fim') !== fixture.fim) throw new Error('REQUISICAO_INVALIDA');
      remaining--;
      const upstream = await fetchImpl(`http://127.0.0.1:3001${url.pathname}${url.search}`, { headers: { authorization: `Bearer ${fixture.token}` }, redirect: 'error', signal: AbortSignal.timeout(80000) });
      assertLive();
      if (revoked || now() >= deadline) throw new Error('REVOGADO');
      response.writeHead(upstream.status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(await upstream.text());
    } catch { if (!response.headersSent) response.writeHead(403); response.end(); }
  });
  return {
    capability,
    async listen() { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); }); return server.address().port; },
    arm({ durationMs, maxRequests }) {
      if (revoked || armed || !server.listening || !((durationMs === 180000 && [303, 308, 603, 608, 1203, 1208, 1803, 1808].includes(maxRequests)) || (durationMs === 450000 && maxRequests === 9008))) throw new Error('AUTORIZACAO_INVALIDA');
      assertLive(); armed = true; remaining = maxRequests; deadline = now() + durationMs;
    },
    async revoke() { revoked = true; if (server.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); },
  };
}
