import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const scriptDir = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = {
    project: '',
    envFile: resolve(scriptDir, '.env'),
    composeFile: resolve(scriptDir, 'docker-compose.yml'),
    outFile: resolve(scriptDir, '.env.apresentacao'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!value) continue;
    if (flag === '--project') { args.project = value; i += 1; }
    else if (flag === '--env-file') { args.envFile = resolve(value); i += 1; }
    else if (flag === '--compose-file') { args.composeFile = resolve(value); i += 1; }
    else if (flag === '--out') { args.outFile = resolve(value); i += 1; }
  }
  return args;
}

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

const DEFAULT_ROOMS = [
  {
    sala_id: '20000000-0000-4000-8000-000000000001',
    nome: 'Sala 01',
    capacidade: 6,
    bloco: 'Bloco A',
    equipamentos: ['Quadro branco'],
    ativa: true,
  },
  {
    sala_id: '20000000-0000-4000-8000-000000000002',
    nome: 'Sala 02',
    capacidade: 8,
    bloco: 'Bloco A',
    equipamentos: ['Quadro branco', 'TV'],
    ativa: true,
  },
  {
    sala_id: '20000000-0000-4000-8000-000000000003',
    nome: 'Sala 03',
    capacidade: 10,
    bloco: 'Bloco B',
    equipamentos: ['Projetor', 'Quadro branco'],
    ativa: true,
  },
  {
    sala_id: '20000000-0000-4000-8000-000000000004',
    nome: 'Sala 04',
    capacidade: 6,
    bloco: 'Bloco B',
    equipamentos: ['Quadro branco'],
    ativa: false,
  },
];

async function loadOrCreatePresentationEnv(outFile) {
  try {
    return parseEnv(await readFile(outFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const cfg = {
      SENHA_DISCENTES: randomBytes(12).toString('base64url'),
      SENHA_FUNCIONARIO: randomBytes(12).toString('base64url'),
      ID_DISCENTE_01: randomUUID(),
      EMAIL_DISCENTE_01: 'demo.discente01@discente.ufma.br',
      MATRICULA_DISCENTE_01: '2026000001',
      ID_DISCENTE_02: randomUUID(),
      EMAIL_DISCENTE_02: 'demo.discente02@discente.ufma.br',
      MATRICULA_DISCENTE_02: '2026000002',
      ID_DISCENTE_03: randomUUID(),
      EMAIL_DISCENTE_03: 'demo.discente03@discente.ufma.br',
      MATRICULA_DISCENTE_03: '2026000003',
      ID_DISCENTE_04: randomUUID(),
      EMAIL_DISCENTE_04: 'demo.discente04@discente.ufma.br',
      MATRICULA_DISCENTE_04: '2026000004',
      ID_FUNCIONARIO: randomUUID(),
      EMAIL_FUNCIONARIO: 'demo.funcionario@ufma.br',
      MATRICULA_FUNCIONARIO: '9000001',
      SALA_01_ID: DEFAULT_ROOMS[0].sala_id,
      SALA_02_ID: DEFAULT_ROOMS[1].sala_id,
      SALA_03_ID: DEFAULT_ROOMS[2].sala_id,
      SALA_04_ID: DEFAULT_ROOMS[3].sala_id,
    };
    const serialized = `${Object.entries(cfg).map(([k, v]) => `${k}=${v}`).join('\n')}\n`;
    await writeFile(outFile, serialized, { flag: 'wx', mode: 0o600 });
    return cfg;
  }
}

function runComposeNode(args, service, script, payload) {
  const composeArgs = ['compose'];
  if (args.project) composeArgs.push('-p', args.project);
  composeArgs.push('--env-file', args.envFile, '-f', args.composeFile, 'exec', '-T', service, 'node', '--input-type=module', '-e', script);
  return execFileSync('docker', composeArgs, {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const deployEnv = parseEnv(await readFile(args.envFile, 'utf8'));
  if (!args.project && deployEnv.COMPOSE_PROJECT_NAME) {
    args.project = deployEnv.COMPOSE_PROJECT_NAME;
  }
  const cfg = await loadOrCreatePresentationEnv(args.outFile);

  const accounts = [
    {
      usuario_id: cfg.ID_DISCENTE_01,
      nome: 'Discente Demonstração 01',
      email: cfg.EMAIL_DISCENTE_01,
      matricula: cfg.MATRICULA_DISCENTE_01,
      unidade: 'Ciência da Computação',
      perfil: 'discente',
      senha_hash: hashPassword(cfg.SENHA_DISCENTES),
    },
    {
      usuario_id: cfg.ID_DISCENTE_02,
      nome: 'Discente Demonstração 02',
      email: cfg.EMAIL_DISCENTE_02,
      matricula: cfg.MATRICULA_DISCENTE_02,
      unidade: 'Engenharia da Computação',
      perfil: 'discente',
      senha_hash: hashPassword(cfg.SENHA_DISCENTES),
    },
    {
      usuario_id: cfg.ID_DISCENTE_03,
      nome: 'Discente Demonstração 03',
      email: cfg.EMAIL_DISCENTE_03,
      matricula: cfg.MATRICULA_DISCENTE_03,
      unidade: 'Sistemas de Informação',
      perfil: 'discente',
      senha_hash: hashPassword(cfg.SENHA_DISCENTES),
    },
    {
      usuario_id: cfg.ID_DISCENTE_04,
      nome: 'Discente Demonstração 04',
      email: cfg.EMAIL_DISCENTE_04,
      matricula: cfg.MATRICULA_DISCENTE_04,
      unidade: 'Biblioteconomia',
      perfil: 'discente',
      senha_hash: hashPassword(cfg.SENHA_DISCENTES),
    },
    {
      usuario_id: cfg.ID_FUNCIONARIO,
      nome: 'Funcionário Demonstração',
      email: cfg.EMAIL_FUNCIONARIO,
      matricula: cfg.MATRICULA_FUNCIONARIO,
      unidade: 'Biblioteca Central',
      perfil: 'funcionario',
      senha_hash: hashPassword(cfg.SENHA_FUNCIONARIO),
    },
  ];

  const usersScript = `
    import { createPool } from './db.js';
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const { accounts } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const pool = createPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const acc of accounts) {
        await client.query(\`
          INSERT INTO usuarios.usuarios
            (usuario_id, nome, email, matricula, unidade, telefone, perfil, senha_hash, ativo)
          VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, true)
          ON CONFLICT (email) DO NOTHING
        \`, [acc.usuario_id, acc.nome, acc.email, acc.matricula, acc.unidade, acc.perfil, acc.senha_hash]);
        const { rows: [existing] } = await client.query(
          'SELECT email, perfil, ativo FROM usuarios.usuarios WHERE email = $1',
          [acc.email],
        );
        if (!existing || existing.perfil !== acc.perfil || !existing.ativo) {
          throw new Error('Falha ao validar conta sintetica provisionada: ' + acc.email);
        }
      }
      await client.query('COMMIT');
      console.log(JSON.stringify({ contas: accounts.length }));
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
      await pool.end();
    }
  `;

  const roomsScript = `
    import { createPool } from './db.js';
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const { rooms } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const pool = createPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const room of rooms) {
        await client.query(\`
          INSERT INTO salas.salas (sala_id, nome, capacidade, bloco, equipamentos, ativa)
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (sala_id) DO NOTHING
        \`, [room.sala_id, room.nome, room.capacidade, room.bloco, room.equipamentos, room.ativa]);
        const { rows: [existing] } = await client.query(
          'SELECT sala_id FROM salas.salas WHERE sala_id = $1',
          [room.sala_id],
        );
        if (!existing) {
          throw new Error('Falha ao validar sala provisionada: ' + room.sala_id);
        }
      }
      await client.query('COMMIT');
      console.log(JSON.stringify({ salas: rooms.length }));
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
      await pool.end();
    }
  `;

  runComposeNode(args, 'usuarios', usersScript, { accounts });
  runComposeNode(args, 'salas', roomsScript, { rooms: DEFAULT_ROOMS });
  console.log(
    `Provisionamento concluído: ${accounts.length} contas sintéticas e ${DEFAULT_ROOMS.length} salas verificadas. ` +
    `Credenciais salvas apenas em ${args.outFile} (não versionado; nenhuma senha exibida).`,
  );
}

main().catch((error) => {
  console.error('Erro no provisionamento de apresentação:', error.message);
  process.exitCode = 1;
});
