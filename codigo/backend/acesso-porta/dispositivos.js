import { createHash, randomBytes } from 'node:crypto';

export const hashSegredo = (valor) => createHash('sha256').update(valor).digest('hex');
export const gerarSegredo = () => randomBytes(32).toString('base64url');
const FORMATO_SEGREDO = /^[A-Za-z0-9_-]{43}$/;

export function criarRepositorioDispositivos(pool) {
  return {
    async identificar(credencial) {
      if (typeof credencial !== 'string' || !FORMATO_SEGREDO.test(credencial)) return null;
      const { rows } = await pool.query('SELECT leitor_id, sala_id FROM acesso_porta.leitores WHERE credencial_hash=$1 AND revogado_em IS NULL', [hashSegredo(credencial)]);
      return rows[0] ?? null;
    },
    async executarAutorizado(credencial, operacao) {
      if (typeof credencial !== 'string' || !FORMATO_SEGREDO.test(credencial)) return { autorizado: false };
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Lock FOR SHARE serializa o ponto de autorização contra revogação/substituição (FOR UPDATE).
        const { rows } = await client.query(
          'SELECT leitor_id, sala_id FROM acesso_porta.leitores WHERE credencial_hash=$1 AND revogado_em IS NULL FOR SHARE',
          [hashSegredo(credencial)],
        );
        if (!rows.length) {
          await client.query('ROLLBACK');
          return { autorizado: false };
        }
        const resultado = await operacao(rows[0]);
        await client.query('COMMIT');
        return { autorizado: true, leitor: rows[0], resultado };
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* conexão encerrada */ }
        throw error;
      } finally {
        client.release();
      }
    },
    async parear(codigo) {
      if (typeof codigo !== 'string' || !FORMATO_SEGREDO.test(codigo)) return null;
      const codigoHash = hashSegredo(codigo);
      const credencial = gerarSegredo();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const candidato = await client.query(
          'SELECT leitor_id FROM acesso_porta.pareamentos WHERE codigo_hash=$1 AND consumido_em IS NULL AND expira_em>clock_timestamp()',
          [codigoHash],
        );
        if (!candidato.rows.length) { await client.query('ROLLBACK'); return null; }
        // Mesma ordem de bloqueio da administração (leitores -> pareamentos) para eliminar deadlocks.
        await client.query('SELECT credencial_hash FROM acesso_porta.leitores WHERE leitor_id=$1 FOR UPDATE', [candidato.rows[0].leitor_id]);
        const { rows } = await client.query(
          'UPDATE acesso_porta.pareamentos SET consumido_em=clock_timestamp() WHERE codigo_hash=$1 AND leitor_id=$2 AND consumido_em IS NULL AND expira_em>clock_timestamp() RETURNING leitor_id',
          [codigoHash, candidato.rows[0].leitor_id],
        );
        if (!rows.length) { await client.query('ROLLBACK'); return null; }
        const resultado = await client.query('UPDATE acesso_porta.leitores SET credencial_hash=$1, revogado_em=NULL, atualizado_em=now() WHERE leitor_id=$2 RETURNING leitor_id, sala_id', [hashSegredo(credencial), rows[0].leitor_id]);
        await client.query('COMMIT');
        return { ...resultado.rows[0], credencial };
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* conexão encerrada */ }
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
