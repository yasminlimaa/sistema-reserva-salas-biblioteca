export function createDiagnostics({ env = {}, write = line => console.log(line) } = {}) {
  const secrets = [];
  for (const [key, value] of Object.entries(env)) {
    if (!/(?:URL|PASSWORD|SENHA|TOKEN|SECRET|AUTH)/i.test(key) || typeof value !== 'string' || !value) continue;
    secrets.push(value);
    try {
      const url = new URL(value);
      if (url.password) secrets.push(url.password, decodeURIComponent(url.password));
      if (url.username) secrets.push(`${url.username}:${url.password}`);
    } catch { /* Não é uma URL. */ }
  }
  const sanitize = input => {
    let text = String(input ?? '');
    for (const secret of secrets.sort((a, b) => b.length - a.length)) if (secret) text = text.split(secret).join('[REDACTED]');
    return text.replace(/\b(?:postgres(?:ql)?|amqps?|https?):\/\/[^\s"'<>]+/gi, '[URL REDACTED]')
      .replace(/(authorization\s*[:=]\s*)(?:bearer|basic)\s+[^\s,;]+/gi, '$1[REDACTED]')
      .replace(/\b(password|passwd|senha|token|secret)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]');
  };
  let stage = 'inicialização';
  const identifiers = {};
  function log(record) { write(JSON.stringify(record)); }
  return {
    stage(value) { stage = value; log({ tipo: 'etapa', etapa: value }); },
    currentStage() { return stage; },
    identifiers(values) { Object.assign(identifiers, values); log({ tipo: 'identificadores_sinteticos', ...identifiers }); },
    error(kind, error) {
      const name = sanitize(error?.name || 'Error');
      const message = sanitize(error?.message || String(error));
      const stack = sanitize(error?.stack || `${name}: ${message}`);
      const code = error?.code == null ? undefined : sanitize(error.code);
      const cause = error?.cause ? { nome: sanitize(error.cause.name || 'Error'), codigo: error.cause.code == null ? undefined : sanitize(error.cause.code), mensagem: sanitize(error.cause.message || ''), stack: sanitize(error.cause.stack || '') } : undefined;
      log({ tipo: kind, etapa: stage, etapa_publicacao: error?.stage, identificadores: { ...identifiers }, nome: name, codigo: code, mensagem: message, stack, causa: cause });
      const safe = new Error(message);
      safe.name = name;
      if (code !== undefined) safe.code = code;
      safe.stack = stack;
      return safe;
    },
    log,
  };
}

// Erros de finalização são reportados separadamente e nunca substituem o erro principal.
export async function runInstrumented(diagnostics, main, cleanup) {
  let primary;
  try { await main(); } catch (error) { primary = diagnostics.error('falha_principal', error); }
  let cleanupError;
  try { await cleanup(); } catch (error) { cleanupError = diagnostics.error('falha_limpeza', error); }
  if (primary) throw primary;
  if (cleanupError) throw cleanupError;
}
