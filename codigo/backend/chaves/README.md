# Serviço de Chaves — demo funcional local

API REST em Node.js 24/Fastify com PostgreSQL no Supabase. Atende as telas de **Serviço de Chaves / Claviculário** (`ServicoChaves.jsx`), **Modal de Histórico de Chaves** (`HistoricoChavesModal.jsx`) e a coluna de situação da chave na **Gestão de Reservas** (`GestaoReservas.jsx`).

## Comandos para iniciar e testar

```bash
cd codigo/backend/chaves
nvm use
npm install
npm test
```

Porta padrão: `http://127.0.0.1:3004`.

## Documentação

- `../../../documentos/contrato-chaves.md`: rotas, payloads JSON, cálculo de atrasos e histórico de movimentações.


## Sessões emitidas por Usuários

Configure `USUARIOS_API_URL=http://127.0.0.1:3003` no `.env.demo` local e reinicie o serviço. Tokens que não correspondem à demo são verificados em `GET /auth/me`, a cada requisição, sem cache de permissões. Sessão recusada mantém 401/403; identidade inativa/inconsistente e indisponibilidade de Usuários retornam 503. O perfil vem da identidade respondida pelo serviço, não do navegador.

Os tokens estáticos da demo permanecem válidos apenas no modo demonstrativo existente. Se a URL não estiver configurada, somente esses tokens são aceitos. Esta alteração não remove a restrição atual de execução em modo demo.

## Leitura transacional de retirada

O retorno da retirada consulta entrega e movimentações na mesma conexão da gravação, antes do commit. O teste `npm run test:integration` limita o pool a uma conexão para detectar pedidos indevidos de conexão adicional. Exige .env administrativo, .env.app restrito e .env.demo locais; remove apenas seu próprio registro. A chamada ao serviço de Reservas é simulada nesse teste, enquanto o PostgreSQL é real.

## Bloqueio de cancelamento com chave retirada

Aplique a migration 004 em Chaves (`npm run db:migrate` nessa pasta), pare versões antigas de ambos os serviços e reinicie com a configuração nova. Configure o mesmo segredo de backend `CHAVES_SERVICE_TOKEN` (aleatório, pelo menos 32 caracteres) nos .env.demo locais de Reservas e Chaves; não usar token de usuário nem variável VITE_*. Em Reservas, configure também `CHAVES_API_URL=http://127.0.0.1:3004`. Nesta máquina isso já foi preparado sem imprimir ou redefinir credenciais existentes.

Chaves precisa estar rodando para cancelar reservas confirmadas. Falha de comunicação ou configuração retorna 503. Depois de bloqueio aceito, uma falha pode deixar reserva confirmada com retirada bloqueada: repita o cancelamento após recuperar o serviço. Chave ainda retirada retorna 409; devolver permite cancelar. Não há expiração automática desse bloqueio.

Teste do protocolo: `npm run test:cancelamento` na pasta Chaves. Usa PostgreSQL real, credenciais próprias dos dois serviços e chamadas às APIs via Fastify.inject; dispensa Usuários e servidor HTTP externo, e limpa apenas seus próprios IDs. Não equivale a ensaio pelo navegador ou login real.
