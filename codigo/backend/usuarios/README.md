# Serviço de Usuários — demo funcional local

API REST em Node.js 24/Fastify com PostgreSQL no Supabase. Atende as telas de **Login** (`LoginForm.jsx`), **Cadastro de Discente** (`CadastroForm.jsx`) e **Busca de Participantes** (`Participantes.jsx`), além de fornecer verificação de identidade (`GET /auth/me`) e validação de discentes (`POST /discentes/validacao`) para os demais serviços do backend.

## Comandos para iniciar e testar

```bash
cd codigo/backend/usuarios
nvm use
npm install
npm test
```

Porta padrão: `http://127.0.0.1:3003`.

## Documentação

- `../../../documentos/contrato-usuarios.md`: rotas, payloads JSON, códigos de erro e integração com os demais serviços.


## Execução conjunta dos serviços

Pré-requisitos, comandos e estado verificado nesta máquina: [evidências da integração](../../../documentos/evidencias-integracao-2026-11-19.md). Use a credencial restrita própria em `.env.app`; não redefina uma role ativa para configurar outra máquina.

## Credencial independente de desenvolvimento

Quando usuarios_app já estiver em uso e sua senha não estiver disponível, use `npm run db:setup -- --local` com o .env administrativo previamente configurado. Cria usuarios_app_local, com senha nova, herdando os privilégios restritos de usuarios_app; não redefine a senha da role original. O arquivo .env.app é criado com modo 0600 e abertura exclusiva: arquivo ou role local existentes não são sobrescritos. A API aceita somente usuarios_app ou usuarios_app_local, mantendo a recusa à conexão administrativa.

Esta máquina já foi configurada. Para iniciar: `nvm use` e `npm start`. Não executar novamente o setup nem copiar segredos para o frontend. A credencial local possui as mesmas permissões de dados do serviço, não um banco separado: alterações reais são visíveis aos colegas. A herança segue as permissões futuras da role base.
