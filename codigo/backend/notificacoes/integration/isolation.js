import { randomUUID } from 'node:crypto';

export function validateUrl(value, kind) {
  const message = `Configuração ${kind} inválida ou fora do ambiente local autorizado`;
  try {
    if (typeof value !== 'string') throw new Error();
    const pg = kind !== 'AMQP';
    const port = pg ? '55432' : '5672';
    // Impede aliases normalizados pelo parser e opções capazes de substituir o destino.
    if (!new RegExp(`^[a-z]+:\\/\\/[^/@?#]+@127\\.0\\.0\\.1:${port}\\/[^?#]+$`, 'i').test(value)) throw new Error();
    const url = new URL(value);
    if (!(pg ? ['postgres:', 'postgresql:'] : ['amqp:']).includes(url.protocol)
      || url.hostname !== '127.0.0.1' || url.port !== port || !url.username || !url.password
      || url.search || url.hash || url.pathname !== (pg ? '/postgres' : '/biblioteca-integracao-local')) throw new Error();
    const expected = { RESERVAS: 'reservas_app', NOTIFICACOES: 'notificacoes_app', ADMIN: 'postgres' }[kind];
    if (pg ? (!expected || decodeURIComponent(url.username) !== expected) : decodeURIComponent(url.username) !== 'biblioteca_integracao') throw new Error();
    return value;
  } catch { throw new Error(message); }
}

export function config(env) {
  return {
    reservas: validateUrl(env.INTEGRATION_RESERVAS_DATABASE_URL, 'RESERVAS'),
    notificacoes: validateUrl(env.INTEGRATION_NOTIFICACOES_DATABASE_URL, 'NOTIFICACOES'),
    admin: validateUrl(env.INTEGRATION_ADMIN_DATABASE_URL, 'ADMIN'),
    amqp: validateUrl(env.INTEGRATION_AMQP_URL, 'AMQP'),
    ca: env.INTEGRATION_PG_CA_CERT_PATH || '',
  };
}

// Redireciona somente a topologia fixa dos serviços para nomes exclusivos do teste.
export function isolatedConnect(connect, runId = randomUUID(), onStage = () => {}) {
  if (!/^[0-9a-f-]{36}$/i.test(runId)) throw new Error('Identificador de ensaio inválido');
  const names = new Map(['reservas.eventos', 'notificacoes.reservas', 'notificacoes.reservas.erros']
    .map(name => [name, `ensaio.${runId}.${name}`]));
  const mapped = value => names.get(value) || value;
  return async (...args) => {
    onStage('Conexão com RabbitMQ');
    const connection = await connect(...args);
    const wrapChannel = channel => new Proxy(channel, {
      get(target, prop) {
        if (prop === 'assertExchange') return (name, type, options) => { onStage('Preparação da topologia isolada'); return target.assertExchange(mapped(name), type, { ...options, autoDelete: true }); };
        if (prop === 'assertQueue') return (name, options) => { onStage('Preparação da topologia isolada'); return target.assertQueue(mapped(name), { ...options, autoDelete: false, arguments: { ...options?.arguments, 'x-expires': 60000 } }); };
        if (prop === 'bindQueue') return (queue, exchange, ...rest) => { onStage('Preparação da topologia isolada'); return target.bindQueue(mapped(queue), mapped(exchange), ...rest); };
        if (prop === 'publish') return (exchange, ...rest) => { onStage('Publicação AMQP'); return target.publish(mapped(exchange), ...rest); };
        if (['consume', 'sendToQueue', 'checkQueue', 'get'].includes(prop)) {
          const method = target[prop].bind(target);
          return (queue, ...rest) => method(mapped(queue), ...rest);
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return new Proxy(connection, { get(target, prop) {
      if (prop === 'createChannel' || prop === 'createConfirmChannel') return async (...args) => wrapChannel(await target[prop](...args));
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  };
}
