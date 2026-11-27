import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { createSecureContext } from 'node:tls';
import { resolve } from 'node:path';

export function integrationAdminConfig(env, readFile = readFileSync) {
  const url = env.INTEGRATION_ADMIN_DATABASE_URL;
  const caPath = env.INTEGRATION_PG_CA_CERT_PATH;
  try {
    if (typeof url !== 'string' || typeof caPath !== 'string' || !caPath.trim()) throw new Error();
    if (!/^postgres(?:ql)?:\/\/postgres:[^/@?#]+@127\.0\.0\.1:55432\/postgres$/.test(url)) throw new Error();
    const parsed = new URL(url);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || parsed.hostname !== '127.0.0.1'
      || parsed.port !== '55432' || parsed.pathname !== '/postgres' || parsed.username !== 'postgres'
      || !parsed.password || parsed.search || parsed.hash) throw new Error();
    const ca = readFile(caPath, 'utf8');
    if (!new X509Certificate(ca).ca) throw new Error();
    createSecureContext({ ca });
    return { databaseUrl: url, caPath: resolve(caPath) };
  } catch {
    throw new Error('Configuração administrativa de integração inválida: confira destino local e certificado CA.');
  }
}
