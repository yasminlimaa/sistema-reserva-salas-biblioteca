import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { createPool } from './db.js';
import { hashPassword } from './domain.js';

export async function provisionarFuncionario(pool, input) {
  const nome = String(input.nome || '').trim();
  const email = String(input.email || '').trim().toLowerCase();
  const matricula = String(input.matricula || '').trim();
  const unidade = String(input.unidade || '').trim();
  const telefone = String(input.telefone || '').replace(/[ ()+-]/g, '');
  const senha = input.senha;
  if (nome.length < 3 || nome.length > 120 || !/^[^\s@]+@ufma\.br$/.test(email) || !/^\d{7}$/.test(matricula) || unidade.length < 2 || unidade.length > 100 || (telefone && !/^\d{10,11}$/.test(telefone)) || typeof senha !== 'string' || senha.length < 8 || senha.length > 128) {
    throw new Error('DADOS_INVALIDOS');
  }
  const senhaHash = hashPassword(senha);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO usuarios.usuarios (usuario_id,nome,email,matricula,unidade,telefone,perfil,senha_hash,ativo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)', [randomUUID(), nome, email, matricula, unidade, telefone || null, 'funcionario', senhaHash]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') throw new Error('EMAIL_OU_MATRICULA_DUPLICADOS');
    throw error;
  } finally { client.release(); }
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('TERMINAL_INTERATIVO_OBRIGATORIO');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const input = {};
  try {
    input.nome = await rl.question('Nome: ');
    input.email = await rl.question('E-mail institucional: ');
    input.matricula = await rl.question('SIAPE (7 dígitos): ');
    input.unidade = await rl.question('Unidade: ');
    input.telefone = await rl.question('Telefone (opcional): ');
  } finally { rl.close(); }
  process.stdout.write('Senha (mínimo 8 caracteres, sem eco): ');
  const password = await new Promise((resolve, reject) => {
    let value = '';
    process.stdin.setRawMode(true); process.stdin.resume();
    const done = (error) => { process.stdin.off('data', onData); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); error ? reject(error) : resolve(value); };
    const onData = (chunk) => {
      for (const c of chunk.toString('utf8')) {
        if (c === '\u0003') return done(new Error('CANCELADO'));
        if (c === '\r' || c === '\n') return done();
        if (c === '\u007f' || c === '\b') value = value.slice(0, -1);
        else if (c >= ' ' && value.length < 128) value += c;
      }
    };
    process.stdin.on('data', onData);
  });
  input.senha = password;
  const pool = createPool();
  try { await provisionarFuncionario(pool, input); console.log('Funcionário criado.'); }
  finally { await pool.end(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => { console.error(`Não foi possível criar funcionário: ${['DADOS_INVALIDOS', 'EMAIL_OU_MATRICULA_DUPLICADOS', 'TERMINAL_INTERATIVO_OBRIGATORIO', 'CANCELADO'].includes(error.message) ? error.message : 'erro de banco ou configuração'}.`); process.exitCode = 1; });
}
