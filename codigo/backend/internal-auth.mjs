import { createHmac, timingSafeEqual } from 'node:crypto';

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export function extractBearerToken(header) {
  const match = /^Bearer (\S+)$/.exec(header || '');
  return match ? match[1] : null;
}

export function assertSecret(value, name) {
  if (typeof value !== 'string' || Buffer.byteLength(value) < 32) {
    throw new Error(`Configure ${name} com um segredo de ao menos 32 bytes.`);
  }
  return value;
}

export function assertDeployEnvironment(env = process.env, requiredVars = []) {
  if (
    env.DEPLOY_MODE !== 'true' ||
    env.NODE_ENV !== 'production' ||
    env.DEMO_MODE === 'true' ||
    Object.keys(env).some((key) => key.startsWith('DEMO_TOKEN_') && env[key])
  ) {
    throw new Error('Configuracao de deploy invalida.');
  }
  for (const name of requiredVars) {
    if (!env[name] || !String(env[name]).trim()) {
      throw new Error(`Variavel obrigatoria ausente no modo deploy: ${name}.`);
    }
  }
}

export function timingSafeTokenMatch(header, expectedSecret) {
  if (typeof expectedSecret !== 'string' || Buffer.byteLength(expectedSecret) < 32) {
    return false;
  }
  const token = extractBearerToken(header);
  if (!token) return false;
  const supplied = Buffer.from(token);
  const expected = Buffer.from(expectedSecret);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function signInternalToken({
  secret,
  issuer,
  audience,
  scope,
  nowMs = Date.now(),
  ttlMs = 60_000,
}) {
  assertSecret(secret, 'INTERNAL_TOKEN_SECRET');
  const payload = Buffer.from(JSON.stringify({
    iss: issuer,
    aud: audience,
    scope,
    exp: Math.floor((nowMs + ttlMs) / 1000),
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifyInternalToken(header, {
  secret,
  issuer,
  audience,
  scope,
  nowMs = Date.now(),
}) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) {
    return { ok: false, motivo: 'Segredo interno nao configurado.' };
  }
  const token = extractBearerToken(header);
  if (!token) {
    return { ok: false, motivo: 'Credencial interna ausente.' };
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !parts.every((part) => BASE64URL_RE.test(part))) {
    return { ok: false, motivo: 'Formato de credencial interna invalido.' };
  }
  const suppliedSig = Buffer.from(parts[1], 'base64url');
  const expectedSig = createHmac('sha256', secret).update(parts[0]).digest();
  if (suppliedSig.length !== expectedSig.length || !timingSafeEqual(suppliedSig, expectedSig)) {
    return { ok: false, motivo: 'Assinatura interna invalida.' };
  }
  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    return { ok: false, motivo: 'Payload interno invalido.' };
  }
  if (!claims || typeof claims !== 'object') {
    return { ok: false, motivo: 'Payload interno invalido.' };
  }
  if (issuer && claims.iss !== issuer) {
    return { ok: false, motivo: 'Emissor interno invalido.' };
  }
  if (audience && claims.aud !== audience) {
    return { ok: false, motivo: 'Audience interna invalida.' };
  }
  const allowedScopes = Array.isArray(scope) ? scope : [scope];
  if (scope && !allowedScopes.includes(claims.scope)) {
    return { ok: false, motivo: 'Escopo interno insuficiente.' };
  }
  if (!Number.isSafeInteger(claims.exp) || nowMs >= claims.exp * 1000) {
    return { ok: false, motivo: 'Credencial interna expirada.' };
  }
  return { ok: true, claims };
}
