import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const scriptDir = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = {
    baseUrl: 'http://127.0.0.1:8088',
    envFile: resolve(scriptDir, '.env'),
    presentationFile: resolve(scriptDir, '.env.apresentacao'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!value) continue;
    if (flag === '--base-url') { args.baseUrl = value.replace(/\/+$/, ''); i += 1; }
    else if (flag === '--env-file') { args.envFile = resolve(value); i += 1; }
    else if (flag === '--presentation-file') { args.presentationFile = resolve(value); i += 1; }
  }
  return args;
}

function dateInFortaleza(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

async function req(baseUrl, path, { method = 'GET', token, cookie, origin, body, redirect = 'manual' } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  if (origin) headers.origin = origin;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: response.status, headers: response.headers, text, json };
}

async function waitFor(fn, { timeoutMs = 15_000, intervalMs = 500, label = 'condição' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw lastError || new Error(`Timeout aguardando: ${label}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const deployEnv = parseEnv(await readFile(args.envFile, 'utf8'));
  const pres = parseEnv(await readFile(args.presentationFile, 'utf8'));
  const { baseUrl } = args;
  const portaTerminalToken = deployEnv.PORTA_TERMINAL_TOKEN;
  assert.ok(portaTerminalToken && portaTerminalToken.length >= 32, 'PORTA_TERMINAL_TOKEN ausente no .env');
  const codigoPareamento = process.env.PORTA_VALIDACAO_CODIGO;
  assert.ok(/^https:\/\//i.test(baseUrl), 'Validação da porta exige HTTPS.');
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(codigoPareamento || ''), 'Provisione o leitor 1 e informe PORTA_VALIDACAO_CODIGO de forma protegida antes da validação.');
  let cookieDispositivo;

  const checks = [];
  async function step(name, fn) {
    await fn();
    checks.push(name);
    console.log(`✔ ${name}`);
  }

  // 1. Frontends e assets pelo proxy reverso + cabeçalhos de segurança
  await step('Frontends principal (/) e porta (/porta/) servem HTML e assets com headers seguros', async () => {
    const mainHtml = await req(baseUrl, '/');
    assert.equal(mainHtml.status, 200);
    assert.match(mainHtml.headers.get('content-type') || '', /text\/html/i);
    assert.equal(mainHtml.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(mainHtml.headers.get('x-frame-options'), 'DENY');
    assert.equal(mainHtml.headers.get('referrer-policy'), 'same-origin');
    assert.equal(mainHtml.headers.get('server'), null);

    const mainJs = mainHtml.text.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    assert.ok(mainJs, 'Asset JS do frontend principal não encontrado no HTML');
    const mainJsRes = await req(baseUrl, mainJs);
    assert.equal(mainJsRes.status, 200);
    assert.match(mainJsRes.headers.get('content-type') || '', /javascript/i);

    const portaRedir = await req(baseUrl, '/porta');
    assert.equal(portaRedir.status, 308);
    assert.equal(portaRedir.headers.get('location'), '/porta/');

    const portaHtml = await req(baseUrl, '/porta/');
    assert.equal(portaHtml.status, 200);
    assert.match(portaHtml.headers.get('content-type') || '', /text\/html/i);

    const portaJs = portaHtml.text.match(/src="(\/porta\/assets\/[^"]+\.js)"/)?.[1];
    assert.ok(portaJs, 'Asset JS de /porta/ com prefixo /porta/assets/ não encontrado');
    const portaJsRes = await req(baseUrl, portaJs);
    assert.equal(portaJsRes.status, 200);
    assert.match(portaJsRes.headers.get('content-type') || '', /javascript/i);

    const portaCss = portaHtml.text.match(/href="(\/porta\/assets\/[^"]+\.css)"/)?.[1];
    if (portaCss) {
      const portaCssRes = await req(baseUrl, portaCss);
      assert.equal(portaCssRes.status, 200);
      assert.match(portaCssRes.headers.get('content-type') || '', /text\/css/i);
    }
  });

  // 2. Bloqueio de rotas internas, demo, ready e cadastro público no proxy
  await step('Proxy bloqueia rotas internas, demo, ready e cadastro público', async () => {
    const blocked404 = [
      ['POST', '/api/chaves/interno/reservas/00000000-0000-4000-8000-000000000001/bloqueio-cancelamento'],
      ['GET', '/api/reservas/interno/porta/reservas/00000000-0000-4000-8000-000000000001'],
      ['GET', '/api/salas/interno/porta/salas/20000000-0000-4000-8000-000000000001'],
      ['GET', '/api/reservas/demo/catalogo'],
      ['GET', '/api/usuarios/ready'],
      ['GET', '/api/salas/ready'],
      ['GET', '/api/reservas/ready'],
      ['GET', '/api/chaves/ready'],
      ['GET', '/api/notificacoes/ready'],
      ['GET', '/api/porta/ready'],
      ['POST', '/api/usuarios/discentes/validacao'],
      ['GET', `/api/usuarios/usuarios/${pres.ID_DISCENTE_01}`],
    ];
    for (const [method, path] of blocked404) {
      const res = await req(baseUrl, path, { method });
      assert.equal(res.status, 404, `Esperava 404 em ${method} ${path}, recebeu ${res.status}`);
    }

    const mat = await req(baseUrl, `/api/usuarios/matriculas/${pres.MATRICULA_DISCENTE_01}`);
    assert.equal(mat.status, 403);
    assert.equal(mat.json?.codigo, 'CADASTRO_RESTRITO');

    const cad = await req(baseUrl, '/api/usuarios/auth/cadastro', {
      method: 'POST',
      body: {
        perfil: 'discente',
        nome: 'Tentativa Publica',
        matricula: '2026999999',
        unidade: 'Computação',
        email: 'tentativa@discente.ufma.br',
        senha: 'SenhaPublica123!',
      },
    });
    assert.equal(cad.status, 403);
    assert.equal(cad.json?.codigo, 'CADASTRO_RESTRITO');
  });

  // 3. Login real de discentes e funcionário + recusa de credenciais inválidas
  let tokenDiscente1;
  let tokenDiscente4;
  let tokenFuncionario;
  await step('Login real de discentes e funcionário e recusa de credenciais inválidas', async () => {
    const badPass = await req(baseUrl, '/api/usuarios/auth/login', {
      method: 'POST',
      body: { perfil: 'discente', email: pres.EMAIL_DISCENTE_01, senha: 'senha-incorreta-aqui' },
    });
    assert.equal(badPass.status, 401);

    const wrongProfile = await req(baseUrl, '/api/usuarios/auth/login', {
      method: 'POST',
      body: { perfil: 'funcionario', email: pres.EMAIL_DISCENTE_01, senha: pres.SENHA_DISCENTES },
    });
    assert.equal(wrongProfile.status, 403);

    const d1 = await req(baseUrl, '/api/usuarios/auth/login', {
      method: 'POST',
      body: { perfil: 'discente', email: pres.EMAIL_DISCENTE_01, senha: pres.SENHA_DISCENTES },
    });
    assert.equal(d1.status, 200);
    tokenDiscente1 = d1.json.token;

    const d4 = await req(baseUrl, '/api/usuarios/auth/login', {
      method: 'POST',
      body: { perfil: 'discente', email: pres.EMAIL_DISCENTE_04, senha: pres.SENHA_DISCENTES },
    });
    assert.equal(d4.status, 200);
    tokenDiscente4 = d4.json.token;

    const emp = await req(baseUrl, '/api/usuarios/auth/login', {
      method: 'POST',
      body: { perfil: 'funcionario', email: pres.EMAIL_FUNCIONARIO, senha: pres.SENHA_FUNCIONARIO },
    });
    assert.equal(emp.status, 200);
    tokenFuncionario = emp.json.token;
  });

  // 4. Consulta de disponibilidade e busca de participantes (sem PII sensível)
  const startDate = new Date(Date.now() + 5 * 60_000);
  const endDate = new Date(startDate.getTime() + 60 * 60_000);
  const inicioIso = startDate.toISOString();
  const fimIso = endDate.toISOString();
  const dataHoje = dateInFortaleza(startDate);
  const salaId = pres.SALA_01_ID;

  await step('Consulta de salas, disponibilidade e participantes sem expor e-mail/telefone', async () => {
    const salas = await req(baseUrl, '/api/salas/salas?ativa=true', { token: tokenDiscente1 });
    assert.equal(salas.status, 200);
    assert.ok(salas.json.salas.some((s) => s.sala_id === salaId));
    assert.ok(!salas.json.salas.some((s) => s.sala_id === pres.SALA_04_ID));

    const disp = await req(
      baseUrl,
      `/api/salas/salas/${salaId}/disponibilidade?inicio=${encodeURIComponent(inicioIso)}&fim=${encodeURIComponent(fimIso)}`,
      { token: tokenDiscente1 },
    );
    assert.equal(disp.status, 200);
    assert.equal(disp.json.disponivel, true);

    const ocupacao = await req(baseUrl, `/api/reservas/ocupacao?data=${dataHoje}`, { token: tokenDiscente1 });
    assert.equal(ocupacao.status, 200);
    assert.ok(Array.isArray(ocupacao.json.ocupacoes));

    const part = await req(baseUrl, '/api/usuarios/discentes?termo=Discente', { token: tokenDiscente1 });
    assert.equal(part.status, 200);
    assert.ok(part.json.discentes.length >= 4);
    for (const item of part.json.discentes) {
      assert.equal(item.email, undefined);
      assert.equal(item.telefone, undefined);
    }
  });

  // 5. Criação de reserva e validação de conflito/autorização
  let reservaId;
  await step('Criação de reserva real (e recusa para funcionário e sala inativa)', async () => {
    const empCreate = await req(baseUrl, '/api/reservas/reservas', {
      method: 'POST',
      token: tokenFuncionario,
      body: {
        sala_id: salaId,
        inicio: inicioIso,
        fim: fimIso,
        participante_ids: [pres.ID_DISCENTE_01, pres.ID_DISCENTE_02, pres.ID_DISCENTE_03],
      },
    });
    assert.equal(empCreate.status, 403);

    const inactiveCreate = await req(baseUrl, '/api/reservas/reservas', {
      method: 'POST',
      token: tokenDiscente1,
      body: {
        sala_id: pres.SALA_04_ID,
        inicio: inicioIso,
        fim: fimIso,
        participante_ids: [pres.ID_DISCENTE_01, pres.ID_DISCENTE_02, pres.ID_DISCENTE_03],
      },
    });
    assert.equal(inactiveCreate.status, 422);

    const created = await req(baseUrl, '/api/reservas/reservas', {
      method: 'POST',
      token: tokenDiscente1,
      body: {
        sala_id: salaId,
        inicio: inicioIso,
        fim: fimIso,
        participante_ids: [pres.ID_DISCENTE_01, pres.ID_DISCENTE_02, pres.ID_DISCENTE_03],
      },
    });
    assert.equal(created.status, 201);
    reservaId = created.json.reserva_id;
    assert.ok(reservaId);

    const dispDepois = await req(
      baseUrl,
      `/api/salas/salas/${salaId}/disponibilidade?inicio=${encodeURIComponent(inicioIso)}&fim=${encodeURIComponent(fimIso)}`,
      { token: tokenDiscente1 },
    );
    assert.equal(dispDepois.status, 200);
    assert.equal(dispDepois.json.disponivel, false);
  });

  // 6. Processamento pelo RabbitMQ e recebimento de notificações
  await step('Outbox -> RabbitMQ -> Worker de Notificações entrega aviso e permite marcar leitura', async () => {
    const aviso = await waitFor(async () => {
      const list = await req(baseUrl, '/api/notificacoes/avisos?limite=20', { token: tokenDiscente1 });
      if (list.status !== 200) return null;
      return list.json.avisos.find((a) => a.reservation_id === reservaId && a.event_type === 'reserva.confirmada');
    }, { label: 'notificação reserva.confirmada via RabbitMQ' });

    assert.equal(aviso.lido, false);
    const countBefore = await req(baseUrl, '/api/notificacoes/avisos/nao-lidos/contagem', { token: tokenDiscente1 });
    assert.equal(countBefore.status, 200);
    assert.ok(countBefore.json.nao_lidos >= 1);

    // Outro discente não pode marcar aviso alheio como lido
    const readForbidden = await req(baseUrl, `/api/notificacoes/avisos/${aviso.id}/leitura`, {
      method: 'POST',
      token: tokenDiscente4,
    });
    assert.equal(readForbidden.status, 403);

    const readOk = await req(baseUrl, `/api/notificacoes/avisos/${aviso.id}/leitura`, {
      method: 'POST',
      token: tokenDiscente1,
    });
    assert.equal(readOk.status, 200);
    assert.equal(readOk.json.lido, true);
  });

  // 7. Emissão e validação de QR Code + autorização da porta + registro da abertura simulada
  await step('QR Code autenticado, autorização da porta, validação e abertura simulada', async () => {
    // Discente não participante não emite QR
    const qrForb = await req(baseUrl, `/api/porta/porta/reservas/${reservaId}/qrcode`, {
      method: 'POST',
      token: tokenDiscente4,
    });
    assert.equal(qrForb.status, 403);

    // Participante emite QR assinado
    const qrOk = await req(baseUrl, `/api/porta/porta/reservas/${reservaId}/qrcode`, {
      method: 'POST',
      token: tokenDiscente1,
    });
    assert.equal(qrOk.status, 200);
    const { qrConteudo } = qrOk.json;
    assert.ok(qrConteudo && qrConteudo.includes('.'));

    // Acesso à agenda e validação de QR exigem autorização adequada
    assert.equal((await req(baseUrl, `/api/porta/porta/${salaId}/dia?data=${dataHoje}`)).status, 401);
    assert.equal((await req(baseUrl, `/api/porta/porta/${salaId}/dia?data=${dataHoje}`, { token: tokenDiscente1 })).status, 403);
    assert.equal((await req(baseUrl, '/api/porta/porta/validar-qr', {
      method: 'POST', body: { qrConteudo, salaId, reservaIdEsperada: reservaId },
    })).status, 401);
    assert.equal((await req(baseUrl, '/api/porta/porta/validar-qr', {
      method: 'POST', token: tokenDiscente1, body: { qrConteudo, salaId, reservaIdEsperada: reservaId },
    })).status, 403);

    // A credencial antiga, a sessão isolada e o dispositivo isolado não autorizam a operação da porta.
    const baseOrigin = new URL(baseUrl).origin;
    assert.equal((await req(baseUrl, '/api/porta/porta/leituras-qr', { token: portaTerminalToken })).status, 401);
    assert.equal((await req(baseUrl, `/api/porta/porta/${salaId}/dia?data=${dataHoje}`, { token: portaTerminalToken })).status, 401);
    assert.equal((await req(baseUrl, `/api/porta/porta/dia?data=${dataHoje}`, { token: portaTerminalToken })).status, 401);
    assert.equal((await req(baseUrl, '/api/porta/porta/validar-qr', {
      method: 'POST', token: portaTerminalToken, origin: baseOrigin, body: { qrConteudo, salaId, reservaIdEsperada: reservaId },
    })).status, 401);
    assert.equal((await req(baseUrl, '/api/porta/porta/dia', { token: tokenFuncionario })).status, 403);
    assert.equal((await req(baseUrl, '/api/porta/porta/validar-qr', {
      method: 'POST', token: tokenFuncionario, origin: baseOrigin, body: { qrConteudo, salaId, reservaIdEsperada: reservaId },
    })).status, 403);
    const pareado = await req(baseUrl, '/api/porta/porta/parear', { method: 'POST', origin: baseOrigin, body: { codigo: codigoPareamento } });
    assert.equal(pareado.status, 200);
    const setCookie = pareado.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('HttpOnly') && setCookie.includes('Secure') && setCookie.includes('SameSite=Strict'));
    cookieDispositivo = setCookie.split(';')[0];
    assert.ok(cookieDispositivo.startsWith('__Host-porta_dispositivo='));
    assert.equal((await req(baseUrl, '/api/porta/porta/dia', { cookie: cookieDispositivo })).status, 401);
    assert.equal((await req(baseUrl, '/api/porta/porta/validar-qr', {
      method: 'POST', cookie: cookieDispositivo, origin: baseOrigin, body: { qrConteudo, salaId, reservaIdEsperada: reservaId },
    })).status, 401);
    assert.equal((await req(baseUrl, '/api/porta/porta/validar-qr', {
      method: 'POST', token: portaTerminalToken, cookie: cookieDispositivo, origin: baseOrigin, body: { qrConteudo, salaId, reservaIdEsperada: reservaId },
    })).status, 401);

    // Sala determinada pelo backend: tentar alterar a sala na URL ou query é ignorado.
    const agenda = await req(baseUrl, `/api/porta/porta/${pres.SALA_02_ID}/dia?data=${dataHoje}&salaId=${pres.SALA_03_ID}`, { token: tokenFuncionario, cookie: cookieDispositivo });
    assert.equal(agenda.status, 200);
    assert.equal(agenda.json.sala.sala_id, salaId);
    const itemAgenda = agenda.json.reservas.find((r) => r.reserva_id === reservaId);
    assert.ok(itemAgenda);
    assert.equal(itemAgenda.participante_ids, undefined);
    assert.equal(itemAgenda.responsavel_id, undefined);

    // Origem externa é recusada mesmo com sessão e dispositivo válidos.
    assert.equal((await req(baseUrl, '/api/porta/porta/validar-qr', {
      method: 'POST', token: tokenFuncionario, cookie: cookieDispositivo, origin: 'https://origem-invalida.exemplo', body: { qrConteudo, salaId: pres.SALA_02_ID, reservaIdEsperada: reservaId },
    })).status, 403);

    // Mesmo enviando salaId de outra sala no corpo, o backend usa exclusivamente a sala do dispositivo.
    const validado = await req(baseUrl, '/api/porta/porta/validar-qr', {
      method: 'POST',
      token: tokenFuncionario,
      cookie: cookieDispositivo,
      origin: baseOrigin,
      body: { qrConteudo, salaId: pres.SALA_02_ID, reservaIdEsperada: reservaId },
    });
    assert.equal(validado.status, 200);
    assert.equal(validado.json.liberado, true);
    assert.equal(validado.json.abertura.acionado, true);
    assert.equal(validado.json.abertura.modo, 'simulado');
    assert.equal(validado.json.reserva.sala_id, salaId);
    assert.equal(validado.json.reserva.participante_ids, undefined);

    // Reuso imediato bloqueado (409)
    const reuso = await req(baseUrl, '/api/porta/porta/validar-qr', {
      method: 'POST',
      token: tokenFuncionario,
      cookie: cookieDispositivo,
      origin: baseOrigin,
      body: { qrConteudo, salaId, reservaIdEsperada: reservaId },
    });
    assert.equal(reuso.status, 409);

    // Funcionário vê abertura registrada em leituras-qr
    const leituras = await req(baseUrl, `/api/porta/porta/leituras-qr?data=${dataHoje}`, { token: tokenFuncionario });
    assert.equal(leituras.status, 200);
    assert.ok(leituras.json.leituras.some((l) => l.reservaId === reservaId && l.statusChave === 'Aberto via QR Code'));
  });

  // 8. Serviço de Chaves: autorização, retirada, bloqueio de cancelamento e devolução
  await step('Serviço de Chaves: retirada, bloqueio de cancelamento e devolução', async () => {
    assert.equal((await req(baseUrl, `/api/chaves/chaves/dia?data=${dataHoje}`, { token: tokenDiscente1 })).status, 403);
    assert.equal((await req(baseUrl, `/api/chaves/chaves/reservas/${reservaId}/historico`, { token: tokenDiscente1 })).status, 403);
    assert.equal((await req(baseUrl, `/api/chaves/chaves/reservas/${reservaId}/retirada`, { method: 'POST', token: tokenDiscente1 })).status, 403);

    const painel = await req(baseUrl, `/api/chaves/chaves/dia?data=${dataHoje}`, { token: tokenFuncionario });
    assert.equal(painel.status, 200);
    const linha = painel.json.chaves.find((c) => c.reservaId === reservaId);
    assert.ok(linha);
    assert.equal(linha.responsavel, 'Discente Demonstração 01');
    assert.equal(linha.matricula, pres.MATRICULA_DISCENTE_01);

    const retirada = await req(baseUrl, `/api/chaves/chaves/reservas/${reservaId}/retirada`, {
      method: 'POST',
      token: tokenFuncionario,
      body: { operador: 'Validação Deploy' },
    });
    assert.equal(retirada.status, 201);
    assert.equal(retirada.json.status, 'retirada');

    // Cancelamento deve ser recusado com 409 enquanto chave não for devolvida
    const cancelBloqueado = await req(baseUrl, `/api/reservas/reservas/${reservaId}/cancelamento`, {
      method: 'POST',
      token: tokenDiscente1,
    });
    assert.equal(cancelBloqueado.status, 409);
    assert.equal(cancelBloqueado.json.codigo, 'CHAVE_NAO_DEVOLVIDA');

    const devolucao = await req(baseUrl, `/api/chaves/chaves/reservas/${reservaId}/devolucao`, {
      method: 'POST',
      token: tokenFuncionario,
      body: { operador: 'Validação Deploy' },
    });
    assert.equal(devolucao.status, 200);
    assert.equal(devolucao.json.status, 'devolvida');

    const hist = await req(baseUrl, `/api/chaves/chaves/reservas/${reservaId}/historico`, { token: tokenFuncionario });
    assert.equal(hist.status, 200);
    assert.equal(hist.json.historico.length, 3);
  });

  // 9. Cancelamento de reserva + notificação de cancelamento via RabbitMQ
  await step('Cancelamento após devolução da chave e notificação de cancelamento via RabbitMQ', async () => {
    const cancelForb = await req(baseUrl, `/api/reservas/reservas/${reservaId}/cancelamento`, {
      method: 'POST',
      token: tokenDiscente4,
    });
    assert.equal(cancelForb.status, 403);

    const cancelOk = await req(baseUrl, `/api/reservas/reservas/${reservaId}/cancelamento`, {
      method: 'POST',
      token: tokenDiscente1,
    });
    assert.equal(cancelOk.status, 200);
    assert.equal(cancelOk.json.status, 'cancelada');

    const avisoCancel = await waitFor(async () => {
      const list = await req(baseUrl, '/api/notificacoes/avisos?limite=20', { token: tokenDiscente1 });
      if (list.status !== 200) return null;
      return list.json.avisos.find((a) => a.reservation_id === reservaId && a.event_type === 'reserva.cancelada');
    }, { label: 'notificação reserva.cancelada via RabbitMQ' });
    assert.ok(avisoCancel);
  });

  // 10. Atualização de perfil, alteração de senha e revogação de outras sessões (com restauração)
  await step('Atualização de perfil, troca de senha e revogação das demais sessões', async () => {
    const sessaoB = await req(baseUrl, '/api/usuarios/auth/login', {
      method: 'POST',
      body: { perfil: 'discente', email: pres.EMAIL_DISCENTE_04, senha: pres.SENHA_DISCENTES },
    });
    assert.equal(sessaoB.status, 200);
    const tokenB = sessaoB.json.token;

    const patch = await req(baseUrl, '/api/usuarios/auth/me', {
      method: 'PATCH',
      token: tokenDiscente4,
      body: { nome: 'Discente Demonstração 04 Editado', telefone: '(98) 98111-2222' },
    });
    assert.equal(patch.status, 200);
    assert.equal(patch.json.telefone, '98981112222');

    const tempPass = `${pres.SENHA_DISCENTES}Tmp1`;
    const changed = await req(baseUrl, '/api/usuarios/auth/me/senha', {
      method: 'POST',
      token: tokenDiscente4,
      body: { senha_atual: pres.SENHA_DISCENTES, nova_senha: tempPass },
    });
    assert.equal(changed.status, 200);

    // Sessão atual continua válida; sessão B foi revogada; senha antiga falha
    assert.equal((await req(baseUrl, '/api/usuarios/auth/me', { token: tokenDiscente4 })).status, 200);
    assert.equal((await req(baseUrl, '/api/usuarios/auth/me', { token: tokenB })).status, 401);
    assert.equal((await req(baseUrl, '/api/usuarios/auth/login', {
      method: 'POST', body: { perfil: 'discente', email: pres.EMAIL_DISCENTE_04, senha: pres.SENHA_DISCENTES },
    })).status, 401);

    // Restaura nome, telefone e senha originais da conta sintética
    const restoredPass = await req(baseUrl, '/api/usuarios/auth/me/senha', {
      method: 'POST',
      token: tokenDiscente4,
      body: { senha_atual: tempPass, nova_senha: pres.SENHA_DISCENTES },
    });
    assert.equal(restoredPass.status, 200);
    const restoredProfile = await req(baseUrl, '/api/usuarios/auth/me', {
      method: 'PATCH',
      token: tokenDiscente4,
      body: { nome: 'Discente Demonstração 04', telefone: null },
    });
    assert.equal(restoredProfile.status, 200);
  });

  // 11. Recusa de operações não autorizadas e logout
  await step('Recusa de operações não autorizadas e revogação no logout', async () => {
    assert.equal((await req(baseUrl, '/api/salas/salas', { method: 'POST', token: tokenDiscente1, body: { nome: 'Sala Indevida', capacidade: 5 } })).status, 403);
    assert.equal((await req(baseUrl, '/api/salas/salas')).status, 401);
    assert.equal((await req(baseUrl, '/api/reservas/reservas')).status, 401);
    assert.equal((await req(baseUrl, '/api/notificacoes/avisos')).status, 401);

    const out = await req(baseUrl, '/api/usuarios/auth/logout', { method: 'POST', token: tokenDiscente1 });
    assert.equal(out.status, 204);
    assert.equal((await req(baseUrl, '/api/usuarios/auth/me', { token: tokenDiscente1 })).status, 401);
    assert.equal((await req(baseUrl, '/api/salas/salas', { token: tokenDiscente1 })).status, 401);
    assert.equal((await req(baseUrl, '/api/reservas/reservas', { token: tokenDiscente1 })).status, 401);
  });

  console.log(`\nValidação ponta a ponta concluída com sucesso (${checks.length}/${checks.length} verificações aprovadas).`);
}

main().catch((error) => {
  console.error('Falha na validação ponta a ponta:', error.message);
  process.exitCode = 1;
});
