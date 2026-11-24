import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { migrationHashes } from './migration-hash.mjs';

test('aceita hashes históricos LF/CRLF, mas recusa alterações no SQL', () => {
  const sql = 'SELECT 1;\nSELECT 2;\n';
  const hash = text => createHash('sha256').update(text).digest('hex');
  assert.deepEqual(migrationHashes(sql), migrationHashes(sql.replaceAll('\n', '\r\n')));
  assert.ok(migrationHashes(sql).includes(hash(sql)));
  assert.ok(migrationHashes(sql).includes(hash(sql.replaceAll('\n', '\r\n'))));
  for (const changed of [sql.replace('2', '3'), sql + ' ', sql.replace('SELECT', ' SELECT')]) {
    assert.equal(migrationHashes(changed).some(h => migrationHashes(sql).includes(h)), false);
  }
});
