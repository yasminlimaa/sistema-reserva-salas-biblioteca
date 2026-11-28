# Ensaio HTTP misto local — 30 req/s, 300 s

Modo separado: não substitui os scripts de leitura nem de mensageria existentes.
Requer as três APIs supervisionadas, as credenciais locais de integração (incluindo Notificações e AMQP), k6 e Docker. Não executar em paralelo com outro ensaio. O banco e o vhost devem ser exclusivos para integração. Nenhum `.env` é carregado pelo runner.

- 8.550 consultas de disponibilidade e 450 criações esperadas, 19 GET para cada POST; tolerância de até cinco GET extras de fronteira, sem POST extra.
- Nove usuários sintéticos, divididos em três grupos; três salas por grupo (as demais salas das fixtures reutilizadas não são usadas na carga). Intervalos distintos de uma hora no calendário sintético. As consultas usam outro intervalo para manter uma referência estável de leitura. Não é uma simulação de disputa pelo mesmo horário nem um teste de cancelamento.
- Usa as APIs reais e a sessão persistente do usuário responsável. Gate temporário limita o método, a rota, os corpos, o destino, o orçamento e a validade. Não entrega tokens de sessão ao k6.
- Inicia um publicador e um consumidor reais após verificar o banco e as filas locais. Exige um evento de confirmação e um aviso persistido por reserva, sem retries ou quarentena. Os percentis da mensageria são derivados de timestamps do banco e não são tempos de ACK.
- Após a carga, fecha o gate, encerra as APIs, espera a drenagem, encerra os workers, verifica as filas e só então tenta a limpeza por identificadores sintéticos. Se a segurança da limpeza não puder ser confirmada, preserva registros e manifestos para diagnóstico; não purga filas.
- Management HTTP é opcional; ausência de verificação direta de unacked consta nos snapshots de fila. Não se deve executar dois ensaios no mesmo ambiente simultaneamente.

## Executar

A partir da raiz do projeto, após configurar as variáveis INTEGRATION_* locais:

```powershell
$testes = Get-ChildItem .\codigo\carga -Filter '*.test.mjs' | ForEach-Object { $_.FullName }
node --test $testes
# Somente se todos os testes passarem:
node codigo/carga/iniciar-carga-mista.mjs
```

Relatórios em `documentos/evidencias-middleware/http-mista-30-300s-*-{resumo,metricas,integracao}.*`. Manifestos locais em `codigo/.carga-local/`, nunca versionar.

Validação realizada fora do repositório: sintaxe dos cinco arquivos JS/MJS e quatro testes unitários do plano/gate, usando upstream simulado. A compatibilidade com os módulos locais e a execução ponta a ponta precisam ser confirmadas na máquina do projeto. Não afirmar aprovação do cenário até o relatório integrado final.
