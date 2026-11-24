# Frontend — Sala BU (login e cadastro)

Telas de login e cadastro de discente em React + Vite (JavaScript). Só o front: as regras e os dados ficam no backend ou no Supabase, ligados por um único ponto de entrada.

## Rodar

```bash
npm install
cp .env.example .env.local
npm run dev
```npm run 

Com `VITE_AUTH_PROVIDER=mock` (padrão) o sistema roda sem backend e sem banco, só para ver as telas e o fluxo.

## Ligar ao backend ou ao Supabase

Toda chamada de autenticação passa por `src/services/auth/`. O provedor é escolhido em `.env.local`:

| `VITE_AUTH_PROVIDER` | Usa |
|---|---|
| `mock` | Nada (demonstração) |
| `api` | Backend REST em `VITE_API_URL` |
| `supabase` | Supabase Auth com `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` |

Para trocar de backend, basta mudar a variável. Os formulários não precisam mudar.

### Preparação da integração de salas e reservas

`src/services/api/` contém uma camada ainda **não conectada às telas**. Ela recebe o token Bearer em cada chamada (não o armazena), trata o formato de erro dos serviços e normaliza os nomes de campos para o formato atual do frontend.

No desenvolvimento, as URLs relativas abaixo evitam CORS pelo proxy do Vite. Para outro ambiente, defina cada `VITE_*_API_URL` com a URL pública do respectivo serviço. Os destinos do proxy são configuráveis por `*_API_PROXY_TARGET` e só são usados pelo Vite.

| Serviço | URL pública padrão | Destino local do proxy |
|---|---|---|
| Usuários | `VITE_USUARIOS_API_URL=/api/usuarios` | `USUARIOS_API_PROXY_TARGET=http://127.0.0.1:3003` |
| Salas | `VITE_SALAS_API_URL=/api/salas` | `SALAS_API_PROXY_TARGET=http://127.0.0.1:3002` |
| Reservas | `VITE_RESERVAS_API_URL=/api/reservas` | `RESERVAS_API_PROXY_TARGET=http://127.0.0.1:3001` |

Datas que chegam do backend em ISO/UTC são convertidas para `America/Fortaleza`, sem usar o fuso configurado no computador. Para criar reservas, a camada converte a data e hora civil escolhidas na tela em ISO/UTC com o offset de Fortaleza.

### Contrato do backend (`src/services/auth/api.js`)

Assumido até o backend ser definido. Ajustar o arquivo quando o contrato for fechado:

- `POST /auth/login` — envia `{ perfil, email, senha }`, espera `{ usuario }`
- `POST /auth/cadastro` — envia `{ perfil, nome, matricula, unidade, email, telefone, senha }` (`perfil` é `discente` ou `funcionario`; `unidade` é o curso ou o setor), espera `{ usuario?, precisaConfirmarEmail? }`
- `GET /matriculas/:numero` — espera `{ ativa, curso }` (ou `null` se não houver verificação)
- `POST /auth/logout`
- Erros: resposta não-2xx com `{ "mensagem": "..." }`

### Supabase (`src/services/auth/supabase.js`)

- Crie um projeto no Supabase e copie a URL e a chave **anon** para `.env.local`. Nunca use a `service_role` no frontend.
- Em Authentication → Providers → Email, decida se a confirmação de e-mail fica ligada. A tela de cadastro já trata os dois casos.
- Os dados do cadastro vão em `user_metadata`. Para uma tabela de perfis, crie um trigger em `auth.users`.
- A consulta de matrícula no SIGAA ainda não existe no Supabase; `buscarMatricula` retorna `null` e o preenchimento fica manual.

## Regras de formulário

Ficam em `src/lib/perfis.js` (por tipo de usuário) e `src/lib/validators.js`:

- Discente: e-mail `@discente.ufma.br`, matrícula de 8 a 15 dígitos, campo Curso.
- Funcionário: e-mail `@ufma.br`, matrícula SIAPE de 7 dígitos, campo Setor. Sem consulta automática de matrícula.
- Senha mínima de 8 caracteres e aceite das regras de uso, para os dois.

## Integração dos três serviços

Para o fluxo real, configure `.env.local` com `VITE_AUTH_PROVIDER=api` e `VITE_DISPONIBILIDADE_PROVIDER=api`; reinicie o Vite. As URLs padrão são `/api/usuarios`, `/api/salas` e `/api/reservas`. Preparação e pendências: [evidências da integração](../../documentos/evidencias-integracao-2026-11-19.md).

## Avisos persistidos

O modo API usa `VITE_NOTIFICACOES_API_URL=/api/notificacoes` (padrão), com proxy local em `NOTIFICACOES_API_PROXY_TARGET=http://127.0.0.1:3005`. Execute a API de Notificações (`npm start`) e o consumidor (`npm run worker`) em terminais distintos dentro de codigo/backend/notificacoes, com Node 24 e seus arquivos de ambiente preparados; execute também o worker de Reservas para publicar a outbox. Reinicie Vite após mudar a configuração do proxy.

O início exibe os três avisos mais recentes do usuário autenticado e o menu mostra o total não lido. Clique em **Atualizar avisos** depois de o consumidor processar um evento. Marcar um aviso como lido atualiza lista e contador; a lista também é consultada ao mudar de página. Não há polling nem envio de email nesta etapa.

## Tela de Chaves

No modo API, utiliza VITE_CHAVES_API_URL=/api/chaves, encaminhada em desenvolvimento a CHAVES_API_PROXY_TARGET=http://127.0.0.1:3004. Execute `npm start` em codigo/backend/chaves com Node 24 e ambiente preparado; o serviço consulta Reservas, Salas e Usuários. A tela usa a sessão do funcionário para listar, registrar retirada/devolução e abrir histórico real. Atualiza ao selecionar data, após movimentação e a cada minuto. Recusas e falhas são exibidas; nenhuma permissão vem do localStorage. Falta ensaio conjunto com login real (T2). Regra de bloqueio do cancelamento com chave retirada foi aprovada, mas ainda depende da T10b.
