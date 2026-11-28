import assert from 'node:assert/strict';
import test from 'node:test';
import { createRepository } from '../repository.js';

test('retirada lê entrega e histórico no mesmo client; erro na leitura provoca rollback', async () => {
  for (const falharLeitura of [false, true]) {
    let commits = 0;
    let rollbacks = 0;
    let releases = 0;
    let conexoes = 0;
    const pool = {
      async query() { throw new Error('Leitura fora da transação'); },
      async connect() {
        conexoes++;
        let entrega;
        let movimentos = [];
        return {
          release() { releases++; },
          async query(sql, valores = []) {
            const q = sql.replace(/\s+/g, ' ').trim();
            if (q === 'COMMIT') commits++;
            if (q === 'ROLLBACK') { rollbacks++; entrega = null; movimentos = []; }
            if (q.startsWith('INSERT INTO chaves.entregas')) {
              entrega = { status: 'retirada', reserva_id: valores[0], sala_id: valores[1], retirada_em: new Date().toISOString() };
            }
            if (q.startsWith('INSERT INTO chaves.movimentacoes')) {
              movimentos.push({ acao: 'Retirada da chave realizada', ocorrida_em: new Date().toISOString(), operador_nome: 'Recepção' });
            }
            if (q.startsWith('SELECT * FROM chaves.entregas')) {
              if (falharLeitura) throw new Error('FALHA_LEITURA');
              assert.ok(entrega);
              return { rows: [entrega] };
            }
            if (q.startsWith('SELECT * FROM chaves.movimentacoes')) return { rows: movimentos };
            return { rows: [] };
          },
        };
      },
    };
    const repository = createRepository(pool);
    const retirar = (id) => repository.withdraw({ reservation: { reserva_id: id, sala_id: `sala-${id}`, responsavel_id: 'discente',
      inicio: '2080-01-01T15:00:00Z', fim: '2080-01-01T16:00:00Z', status: 'confirmada' }, actor: { id: 'funcionario' } });
    if (falharLeitura) {
      await assert.rejects(retirar('r1'), /FALHA_LEITURA/);
      assert.equal(commits, 0);
      assert.equal(rollbacks, 1);
      assert.equal(releases, 1);
    } else {
      const resultados = await Promise.all([retirar('r1'), retirar('r2')]);
      assert.equal(conexoes, 2);
      assert.equal(commits, 2);
      assert.equal(releases, 2);
      for (const r of resultados) {
        assert.equal(r.status, 'retirada');
        assert.equal(r.historico.length, 2);
        assert.equal(r.historico[1].acao, 'Retirada da chave realizada');
      }
    }
  }
});
