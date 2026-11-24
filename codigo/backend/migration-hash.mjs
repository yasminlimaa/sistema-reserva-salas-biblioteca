import { createHash } from 'node:crypto';

// Git pode converter quebras de linha entre Windows e macOS; preserve o histórico existente.
export function migrationHashes(sql) {
  const lf = sql.replace(/\r\n/g, '\n');
  return [lf, lf.replace(/\n/g, '\r\n')].map(text => createHash('sha256').update(text).digest('hex'));
}
