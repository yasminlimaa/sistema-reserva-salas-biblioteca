import { readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool } from './backend/usuarios/db.js';
import { hashPassword, verifyPassword } from './backend/usuarios/domain.js';
const root = dirname(fileURLToPath(import.meta.url));
const target = resolve(root, '.env.apresentacao');
let cfg;
try { cfg = parseEnv(await readFile(target, 'utf8')); }
catch (e) {
  if (e.code !== 'ENOENT') throw e;
  const tag = randomUUID().slice(0,8);
  cfg = { SENHA: randomBytes(16).toString('hex'), SALA_ID: randomUUID(), TAG: tag };
  for (const perfil of ['A','B','C','FUNCIONARIO']) {
    cfg[`ID_${perfil}`] = randomUUID();
    cfg[`EMAIL_${perfil}`] = `apresentacao.${tag}.${perfil.toLowerCase()}@${perfil === 'FUNCIONARIO' ? '' : 'discente.'}ufma.br`;
    cfg[`MATRICULA_${perfil}`] = perfil === 'FUNCIONARIO' ? String(Math.floor(1000000+Math.random()*8999999)) : String(Date.now() + ['A','B','C'].indexOf(perfil));
  }
  await writeFile(target, Object.entries(cfg).map(([k,v])=>`${k}=${v}`).join('\n')+'\n', {flag:'wx',mode:0o600});
}
const env = parseEnv(await readFile(resolve(root,'backend/usuarios/.env'),'utf8'));
const pool = createPool(env);
const client = await pool.connect();
try {
  await client.query('BEGIN');
  for (const perfil of ['A','B','C','FUNCIONARIO']) {
    const employee = perfil === 'FUNCIONARIO';
    await client.query(`INSERT INTO usuarios.usuarios (usuario_id,nome,email,matricula,unidade,perfil,senha_hash,ativo)
      VALUES ($1,$2,$3,$4,'Apresentação acadêmica',$5,$6,true) ON CONFLICT (usuario_id) DO NOTHING`,
      [cfg[`ID_${perfil}`], employee ? 'Funcionário Apresentação' : `Discente Apresentação ${perfil}`,cfg[`EMAIL_${perfil}`],cfg[`MATRICULA_${perfil}`],employee?'funcionario':'discente',hashPassword(cfg.SENHA)]);
    const {rows:[u]} = await client.query('SELECT email,perfil,senha_hash FROM usuarios.usuarios WHERE usuario_id=$1',[cfg[`ID_${perfil}`]]);
    if (u.email !== cfg[`EMAIL_${perfil}`] || u.perfil !== (employee?'funcionario':'discente') || !verifyPassword(cfg.SENHA,u.senha_hash)) throw new Error('Fixture alterada; nenhuma conta será sobrescrita');
  }
  await client.query(`INSERT INTO salas.salas (sala_id,nome,capacidade,ativa) VALUES ($1,$2,6,true) ON CONFLICT (sala_id) DO NOTHING`,[cfg.SALA_ID,`Sala Apresentação ${cfg.TAG}`]);
  await client.query('COMMIT');
  console.log('Contas e sala sintéticas preparadas. Credenciais somente em codigo/.env.apresentacao (não versionado).');
} catch(e) {await client.query('ROLLBACK');throw e;} finally {client.release();await pool.end();}
