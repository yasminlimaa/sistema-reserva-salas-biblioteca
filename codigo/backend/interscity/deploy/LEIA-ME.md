# InterSCity - laboratório local (adaptação inicial)
Fonte: revisão 3162c3cdc3be6cc95932ee6bcffd450c635a5661 e template oficial Swarm da versão 0.2.1.
Imagens fixadas pelos digests observados no terminal, não é confirmação de que cada imagem corresponde à revisão.
Projeto Compose exclusivo: interscity-lab-local. Não usar docker compose down -v, docker system prune ou comandos globais.
Primeira etapa: somente postgres, rabbitmq, mongodb e redis. Não iniciar Kong e aplicações antes de verificar o cadastro das APIs/targets.
Dependências e imagens antigas: uso acadêmico local, dados sintéticos, sem publicação na internet.
Foram omitidos helloworld, kong-docs e o serviço de documentação estática. O gateway Kong e os cinco microsserviços reais estão declarados.
Threads Rails reduzidas de 200 para 10 para execução local, sem objetivo de benchmark.
Portas futuras: 127.0.0.1:18000 (proxy) e 127.0.0.1:18001 (admin Kong). Nenhuma porta de banco, Redis, broker ou Rails é publicada.
O PostgreSQL usa novo volume e inicializa roles e banco Kong. Credenciais exclusivamente locais geradas na máquina do usuário.
Configuração não executada em Docker neste ambiente.
