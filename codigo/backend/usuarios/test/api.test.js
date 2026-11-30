import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../app.js';
import { createDemoAdapter, students, employee } from '../demo.js';
import { hashPassword } from '../domain.js';

const env = {
  DEMO_MODE: 'true',
  NODE_ENV: 'test',
  DEMO_TOKEN_DISCENTE_A: 'a'.repeat(64),
  DEMO_TOKEN_DISCENTE_D: 'd'.repeat(64),
  DEMO_TOKEN_FUNCIONARIO: 'f'.repeat(64),
};

test('cadastro público recusa funcionário e UUID escolhido sem acessar o banco', async (t) => {
  let acessos = 0;
  const pool = { async connect() { acessos++; throw new Error('Acesso inesperado'); } };
  const app = buildApp({ pool, directory: createDemoAdapter(env) });
  t.after(() => app.close());
  const payload = {
    perfil: 'funcionario', nome: 'Servidor Teste', matricula: '1234567',
    unidade: 'Biblioteca', email: 'servidor@ufma.br', senha: 'senhaSegura123',
  };
  const funcionario = await app.inject({ method: 'POST', url: '/auth/cadastro', payload });
  assert.equal(funcionario.statusCode, 403);
  assert.equal(funcionario.json().codigo, 'CADASTRO_RESTRITO');
  assert.equal(funcionario.json().token, undefined);
  const forjado = await app.inject({ method: 'POST', url: '/auth/cadastro', payload: {
    ...payload, perfil: 'discente', email: 'aluno@discente.ufma.br', matricula: '2024009999',
    usuario_id: students[0].id,
  } });
  assert.equal(forjado.statusCode, 400);
  assert.equal(forjado.json().token, undefined);
  assert.equal(acessos, 0);
});

// Simula o banco PostgreSQL de Usuários em memória para testes rápidos de API.
function createMemoryPool(seed = []) {
  const users = new Map(seed.map((user) => [user.usuario_id, {
    ...user,
    senha_hash: user.senha_hash || hashPassword('senha12345'),
    criado_em: new Date().toISOString(),
  }]));
  const sessions = new Map();

  async function execute(sql, values = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized === 'SELECT 1' || normalized.startsWith('BEGIN')
        || normalized.startsWith('SET LOCAL') || normalized === 'COMMIT'
        || normalized === 'ROLLBACK' || normalized.startsWith('SELECT pg_advisory_xact_lock')) {
      return { rows: [{ '?column?': 1 }] };
    }
    if (normalized.startsWith('INSERT INTO usuarios.usuarios')) {
      const [usuario_id, nome, email, matricula, unidade, telefone, perfil, senha_hash] = values;
      const duplicate = [...users.values()].some(
        (u) => u.usuario_id === usuario_id || u.email === email || u.matricula === matricula,
      );
      if (duplicate) {
        const error = new Error('duplicate key');
        error.code = '23505';
        throw error;
      }
      const created = {
        usuario_id,
        nome,
        email,
        matricula,
        unidade,
        telefone,
        perfil,
        senha_hash,
        ativo: true,
        criado_em: new Date().toISOString(),
      };
      users.set(usuario_id, created);
      return { rows: [created] };
    }
    if (normalized.startsWith('INSERT INTO usuarios.sessoes')) {
      const [sessao_id, usuario_id, token_sha256, expira_em] = values;
      sessions.set(token_sha256, { sessao_id, usuario_id, token_sha256, expira_em, revogada_em: null });
      return { rows: [] };
    }
    if (normalized.includes('FROM usuarios.usuarios WHERE email = $1')) {
      const found = [...users.values()].find((u) => u.email === values[0]);
      return { rows: found ? [found] : [] };
    }
    if (normalized.includes('FROM usuarios.sessoes s JOIN usuarios.usuarios u')) {
      const session = sessions.get(values[0]);
      if (!session || session.revogada_em || Date.parse(session.expira_em) <= Date.now()) {
        return { rows: [] };
      }
      const user = users.get(session.usuario_id);
      return { rows: user && user.ativo ? [user] : [] };
    }
    if (normalized.startsWith('UPDATE usuarios.usuarios SET nome =')) {
      const [id, hasNome, nome, hasTelefone, telefone] = values;
      const user = users.get(id);
      if (!user || !user.ativo) return { rows: [] };
      if (hasNome) user.nome = nome;
      if (hasTelefone) user.telefone = telefone;
      return { rows: [user] };
    }
    if (normalized.startsWith('SELECT senha_hash, ativo FROM usuarios.usuarios')) {
      const user = users.get(values[0]);
      return { rows: user ? [user] : [] };
    }
    if (normalized.startsWith('SELECT sessao_id FROM usuarios.sessoes')) {
      const session = sessions.get(values[1]);
      return { rows: session && session.usuario_id === values[0] && !session.revogada_em && Date.parse(session.expira_em) > Date.now() ? [session] : [] };
    }
    if (normalized.startsWith('UPDATE usuarios.usuarios SET senha_hash')) {
      users.get(values[0]).senha_hash = values[1]; return { rows: [] };
    }
    if (normalized.startsWith('UPDATE usuarios.sessoes SET revogada_em = now() WHERE usuario_id')) {
      for (const [hash, session] of sessions) if (session.usuario_id === values[0] && hash !== values[1] && !session.revogada_em) session.revogada_em = new Date().toISOString();
      return { rows: [] };
    }
    if (normalized.startsWith('UPDATE usuarios.sessoes SET revogada_em = now()')) {
      const session = sessions.get(values[0]);
      if (session) session.revogada_em = new Date().toISOString();
      return { rows: [] };
    }
    if (normalized.includes('FROM usuarios.usuarios WHERE usuario_id = $1')) {
      const found = users.get(values[0]);
      return { rows: found ? [found] : [] };
    }
    if (normalized.includes('WHERE perfil = \'discente\' AND ativo = true AND ($1::text = \'\'')) {
      const [termo, limit, offset] = values;
      const lower = termo.toLowerCase();
      const filtered = [...users.values()]
        .filter((u) => u.perfil === 'discente' && u.ativo
          && (!lower || u.nome.toLowerCase().includes(lower) || u.matricula.includes(lower)))
        .sort((a, b) => a.nome.localeCompare(b.nome) || a.usuario_id.localeCompare(b.usuario_id))
        .slice(offset, offset + limit);
      return { rows: filtered };
    }
    if (normalized.includes('WHERE usuario_id = ANY($1::uuid[]) AND perfil = \'discente\' AND ativo = true')) {
      const [ids] = values;
      const filtered = [...users.values()].filter(
        (u) => ids.includes(u.usuario_id) && u.perfil === 'discente' && u.ativo,
      );
      return { rows: filtered };
    }
    throw new Error(`SQL não suportado no mock de Usuários: ${normalized}`);
  }

  return {
    query: execute,
    async connect() {
      return { query: execute, release() {} };
    },
  };
}

test('deploy exige habilitação e cadastro atribui apenas discente', async (t) => {
  const pool = createMemoryPool();
  const directory = createDemoAdapter(env);
  const closed = buildApp({ pool, directory, deployMode: true });
  const open = buildApp({ pool, directory, deployMode: true, publicRegistration: true });
  t.after(async () => { await closed.close(); await open.close(); });
  const payload = { nome: 'Pessoa Ficticia', matricula: '1234567890', unidade: 'Curso', email: 'ficticio@discente.ufma.br', senha: 'senhaFicticia123' };
  assert.equal((await closed.inject({ method: 'POST', url: '/auth/cadastro', payload })).statusCode, 403);
  for (const perfil of ['funcionario', 'administrador']) {
    const res = await open.inject({ method: 'POST', url: '/auth/cadastro', payload: { ...payload, perfil } });
    assert.ok([400, 403].includes(res.statusCode));
    assert.equal(res.json().token, undefined);
  }
  const created = await open.inject({ method: 'POST', url: '/auth/cadastro', payload });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().usuario.perfil, 'discente');
  assert.ok(created.json().token);
  assert.equal((await open.inject({ method: 'POST', url: '/auth/cadastro', payload })).statusCode, 409);
  assert.equal((await open.inject({ method: 'POST', url: '/auth/cadastro', payload: { ...payload, matricula: '9876543210' } })).statusCode, 409);
  assert.equal((await open.inject({ method: 'POST', url: '/auth/cadastro', payload: { ...payload, email: 'outro@discente.ufma.br' } })).statusCode, 409);
  const login = await open.inject({ method: 'POST', url: '/auth/login', payload: { email: payload.email, senha: payload.senha } });
  assert.equal(login.statusCode, 200);
  assert.equal(login.json().usuario.perfil, 'discente');
});

test('limita tentativas de cadastro inclusive entradas inválidas', async (t) => {
  const app = buildApp({ pool: createMemoryPool(), directory: createDemoAdapter(env), deployMode: true, publicRegistration: true });
  t.after(() => app.close());
  for (let i = 0; i < 121; i++) {
    const res = await app.inject({ method: 'POST', url: '/auth/cadastro', payload: {} });
    assert.equal(res.statusCode, i === 120 ? 429 : 400);
  }
});

test('limita tentativas de login', async (t) => {
  const app = buildApp({ pool: createMemoryPool(), directory: createDemoAdapter(env) });
  t.after(() => app.close());
  for (let i = 0; i < 121; i++) {
    const res = await app.inject({ method: 'POST', url: '/auth/login', payload: { email: 'teste@discente.ufma.br', senha: 'incorreta' } });
    if (i === 120) assert.equal(res.statusCode, 429);
    else assert.equal(res.statusCode, 401);
  }
});

test('API de Usuários valida regras de cadastro institucional e autenticação', async (t) => {
  const pool = createMemoryPool([...students, employee]);
  const directory = createDemoAdapter(env);
  const app = buildApp({ pool, directory });
  t.after(() => app.close());

  // 1. Consulta de matrícula no SIGAA (CadastroForm.jsx)
  const matAtiva = await app.inject({ method: 'GET', url: '/matriculas/2024001301' });
  assert.equal(matAtiva.statusCode, 200);
  assert.equal(matAtiva.json().ativa, true);
  assert.equal(matAtiva.json().curso, 'Engenharia da Computação');

  const matInativa = await app.inject({ method: 'GET', url: '/matriculas/0000123456' });
  assert.equal(matInativa.statusCode, 200);
  assert.equal(matInativa.json().ativa, false);

  // 2. Rejeita cadastro de discente com e-mail fora de @discente.ufma.br
  const emailInvalido = await app.inject({
    method: 'POST',
    url: '/auth/cadastro',
    payload: {
      perfil: 'discente',
      nome: 'Pedro Henrique',
      matricula: '2024099999',
      unidade: 'Ciência da Computação',
      email: 'pedro@gmail.com',
      senha: 'senhaSegura123',
    },
  });
  assert.equal(emailInvalido.statusCode, 400);
  assert.equal(emailInvalido.json().codigo, 'EMAIL_INVALIDO');

  // 3. Cadastro público não concede perfil de funcionário.
  const siapeInvalido = await app.inject({
    method: 'POST',
    url: '/auth/cadastro',
    payload: {
      perfil: 'funcionario',
      nome: 'Servidor Teste',
      matricula: '12345',
      unidade: 'Biblioteca Central',
      email: 'servidor@ufma.br',
      senha: 'senhaSegura123',
    },
  });
  assert.equal(siapeInvalido.statusCode, 403);
  assert.equal(siapeInvalido.json().codigo, 'CADASTRO_RESTRITO');

  // 4. Cadastro válido cria usuário com senha criptografada (sem expor senha_hash) e retorna sessão
  const cadastroOk = await app.inject({
    method: 'POST',
    url: '/auth/cadastro',
    payload: {
      perfil: 'discente',
      nome: 'Pedro Henrique Silva',
      matricula: '2024099999',
      unidade: 'Ciência da Computação',
      email: 'pedro.silva@discente.ufma.br',
      telefone: '(98) 98888-7777',
      senha: 'senhaSegura123',
    },
  });
  assert.equal(cadastroOk.statusCode, 201);
  const body = cadastroOk.json();
  assert.equal(body.usuario.email, 'pedro.silva@discente.ufma.br');
  assert.equal(body.usuario.senha_hash, undefined);
  assert.ok(body.token);
  assert.match(body.usuario.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

  // 5. E-mail ou matrícula duplicados retornam 409
  const duplicado = await app.inject({
    method: 'POST',
    url: '/auth/cadastro',
    payload: {
      perfil: 'discente',
      nome: 'Outro Nome',
      matricula: '2024099999',
      unidade: 'Ciência da Computação',
      email: 'pedro.silva@discente.ufma.br',
      senha: 'senhaSegura123',
    },
  });
  assert.equal(duplicado.statusCode, 409);

  // 6. Login com credenciais válidas e inválidas (LoginForm.jsx)
  const loginFalho = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { perfil: 'discente', email: 'pedro.silva@discente.ufma.br', senha: 'senhaErrada' },
  });
  assert.equal(loginFalho.statusCode, 401);

  const loginOk = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { perfil: 'discente', email: 'pedro.silva@discente.ufma.br', senha: 'senhaSegura123' },
  });
  assert.equal(loginOk.statusCode, 200);
  const { token } = loginOk.json();

  // 7. Consulta de sessão (GET /auth/me), busca de discentes (Participantes.jsx) e validação de grupo
  const me = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().matricula, '2024099999');

  const busca = await app.inject({
    method: 'GET',
    url: '/discentes?termo=Yasmin',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(busca.statusCode, 200);
  assert.equal(busca.json().discentes.length, 1);
  assert.equal(busca.json().discentes[0].matricula, '2025007136');

  // Validação de discentes rejeita ID de funcionário no meio do grupo
  const validacaoInvalida = await app.inject({
    method: 'POST',
    url: '/discentes/validacao',
    headers: { authorization: `Bearer ${token}` },
    payload: { discente_ids: [students[0].id, students[1].id, employee.id] },
  });
  assert.equal(validacaoInvalida.statusCode, 422);

  const validacaoValida = await app.inject({
    method: 'POST',
    url: '/discentes/validacao',
    headers: { authorization: `Bearer ${token}` },
    payload: { discente_ids: [students[0].id, students[1].id, students[2].id] },
  });
  assert.equal(validacaoValida.statusCode, 200);
  assert.equal(validacaoValida.json().validos, true);

  // 8. Logout invalida o token de sessão
  const logout = await app.inject({
    method: 'POST',
    url: '/auth/logout',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(logout.statusCode, 204);

  const meAfterLogout = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(meAfterLogout.statusCode, 401);
});

test('perfil e senha preservam autorização e revogam somente outras sessões', async (t) => {
  const pool = createMemoryPool([...students, employee]);
  const app = buildApp({ pool, directory: createDemoAdapter(env) });
  t.after(() => app.close());
  for (const user of [students[0], employee]) {
    const login = () => app.inject({ method: 'POST', url: '/auth/login', payload: { email: user.email, senha: 'senha12345', perfil: user.perfil } });
    const a = (await login()).json().token;
    const b = (await login()).json().token;
    const header = { authorization: `Bearer ${a}` };
    const patch = payload => app.inject({ method: 'PATCH', url: '/auth/me', headers: header, payload });
    assert.equal((await app.inject({ method: 'PATCH', url: '/auth/me', payload: { nome: 'Nome válido' } })).statusCode, 401);
    for (const payload of [{ perfil: 'funcionario' }, { usuario_id: employee.id }, { matricula: '1234567' }, { telefone: 'abc' }, { telefone: '123' }]) assert.equal((await patch(payload)).statusCode, 400);
    const updated = await patch({ nome: 'Pessoa Atualizada', telefone: '(98) 98888-7777' });
    assert.equal(updated.statusCode, 200); assert.equal(updated.json().telefone, '98988887777');
    assert.equal(updated.json().perfil, user.perfil); assert.equal(updated.json().senha_hash, undefined);
    assert.equal((await app.inject({ url: '/auth/me', headers: header })).json().nome, 'Pessoa Atualizada');
    const change = payload => app.inject({ method: 'POST', url: '/auth/me/senha', headers: header, payload });
    assert.equal((await change({ senha_atual: 'incorreta', nova_senha: 'novaSenha123' })).statusCode, 403);
    assert.equal((await change({ senha_atual: 'senha12345', nova_senha: 'novaSenha123', perfil: 'funcionario' })).statusCode, 400);
    assert.equal((await change({ senha_atual: 'senha12345', nova_senha: 'novaSenha123' })).statusCode, 200);
    assert.equal((await app.inject({ url: '/auth/me', headers: header })).statusCode, 200);
    assert.equal((await app.inject({ url: '/auth/me', headers: { authorization: `Bearer ${b}` } })).statusCode, 401);
    assert.equal((await login()).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/auth/login', payload: { email: user.email, senha: 'novaSenha123', perfil: user.perfil } })).statusCode, 200);
  }
  assert.equal((await app.inject({ method: 'PATCH', url: '/auth/me', headers: { authorization: `Bearer ${env.DEMO_TOKEN_FUNCIONARIO}` }, payload: { nome: 'Teste' } })).statusCode, 403);
});

