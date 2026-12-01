import { gerarSegredo, hashSegredo } from './dispositivos.js';

const salas = Object.freeze({ 1: '20000000-0000-4000-8000-000000000001', 2: '20000000-0000-4000-8000-000000000002', 3: '20000000-0000-4000-8000-000000000003' });

export async function administrarLeitor(pool, acao, leitorId) {
  if (!['parear', 'revogar'].includes(acao) || !['1', '2', '3'].includes(String(leitorId))) throw new Error('Operação ou leitor inválido.');
  const id = Number(leitorId);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO acesso_porta.leitores (leitor_id,sala_id) VALUES ($1,$2) ON CONFLICT (leitor_id) DO NOTHING', [id, salas[id]]);
    const { rows } = await client.query('SELECT sala_id FROM acesso_porta.leitores WHERE leitor_id=$1 FOR UPDATE', [id]);
    if (rows[0]?.sala_id !== salas[id]) throw new Error('Associação de sala incompatível.');
    await client.query('UPDATE acesso_porta.leitores SET credencial_hash=NULL, revogado_em=now(), atualizado_em=now() WHERE leitor_id=$1', [id]);
    await client.query('UPDATE acesso_porta.pareamentos SET consumido_em=now() WHERE leitor_id=$1 AND consumido_em IS NULL', [id]);
    let codigo;
    if (acao === 'parear') {
      codigo = gerarSegredo();
      await client.query("INSERT INTO acesso_porta.pareamentos (codigo_hash,leitor_id,expira_em) VALUES ($1,$2,now()+interval '5 minutes')", [hashSegredo(codigo), id]);
    }
    await client.query('COMMIT');
    return { leitorId: id, salaId: salas[id], codigo };
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
