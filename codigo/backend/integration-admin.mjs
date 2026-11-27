import { fileURLToPath } from 'node:url';
import { integrationAdminConfig } from './integration-admin-config.mjs';

const targets = {
  'reservas:migrate': './reservas/aplicar-migracoes.js',
  'reservas:setup': './reservas/configurar-acesso.js',
  'notificacoes:migrate': './notificacoes/aplicar-migracoes.js',
  'notificacoes:setup': './notificacoes/configurar-acesso.js',
};

try {
  const target = targets[process.argv[2]];
  if (!target || process.argv.length !== 3) throw new Error('Comando de integração inválido.');
  const cfg = integrationAdminConfig(process.env);
  // Impede que opções herdadas do driver alterem a conexão validada.
  for (const key of Object.keys(process.env)) if (/^PG/i.test(key)) delete process.env[key];
  process.env.DATABASE_URL = cfg.databaseUrl;
  process.env.PG_CA_CERT_PATH = cfg.caPath;
  const script = new URL(target, import.meta.url);
  process.chdir(fileURLToPath(new URL('.', script)));
  await import(script.href);
} catch {
  console.error('Operação administrativa local recusada: confira comando, destino e certificado CA.');
  process.exitCode = 1;
}
