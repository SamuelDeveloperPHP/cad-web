# MVP 8.7.1 — Observabilidade e backup

Roadmap 8.7. Versão completa. Nenhum dado sai do servidor: não há serviço externo de métricas nem de erros.

## Decisão sobre o backup

O site e os termos dizem que a plataforma **não faz backup** e que o usuário é responsável pelos próprios dados. O dono
decidiu (28/12/2026) manter esse texto e fazer a cópia do banco **apenas como proteção de quem hospeda**, sem
prometer nada ao usuário.

## Modelo

Migration `0010_observability`:

- `error_events` — erros agrupados por impressão digital (origem, nome, mensagem sem ids nem números e os três
  primeiros quadros da pilha), com contagem, primeira e última ocorrência, contexto e "resolvido em". Um erro
  resolvido que volta é reaberto e avisa de novo. Guarda até 1000 erros distintos, por 90 dias.
- `backup_runs` — resultado de cada cópia: situação, arquivo, tamanho, duração, se foi conferida e a mensagem.

As duas tabelas são da operação: não pertencem a uma empresa e nenhum usuário as lê.

## Backend

`apps/api/src/modules/observability/`:

- **Identificador da requisição** (`X-Request-Id`): aceito se vier bem formado, criado se não; aparece no log, no
  erro registrado e na resposta 500 (`requestId`).
- **Log estruturado** (pino): sem `Authorization` e `Cookie`; consultas de `/health` e `/metrics` fora do log.
- **Métricas** (`GET /metrics`, formato Prometheus): requisições e tempo de resposta por rota (ids viram `:id`),
  erros por origem, conexões e desenhos do tempo real, banco no ar, último backup (hora, tamanho e sucesso) e as
  métricas do processo Node.
- **Erros**: os 500, as falhas anotadas no log com exceção (auditoria, e-mail, tempo real), as falhas que
  derrubariam o processo e os erros do navegador (`POST /api/v1/client-errors`, público, 16 KB, 30 por minuto por
  endereço). Antes de gravar saem e-mails, tokens, query de URL e parâmetros de consulta SQL.
- **Operação** (só com `OPS_TOKEN`, mínimo 16 caracteres; sem ele as rotas não existem): `GET /metrics`,
  `GET /ops/errors[?all=1&limit=]`, `POST /ops/errors/:id/resolve`, `GET /ops/backups`. Ficam fora de `/api`, que é o
  único caminho que o Nginx publica.
- **Avisos** (`OPS_EMAIL`, pelo SMTP já configurado): erro novo (no máximo um e-mail a cada 10 minutos) e backup
  com falha ou sem cópia há mais de 36 horas (um por dia).
- Correções de passagem: atrás do Nginx o limite de tentativas de login valia para **todos os usuários juntos**
  (agora por cliente, com `TRUST_PROXY=1`); corpo JSON inválido respondia 500 (agora 400); origem recusada pelo CORS
  respondia 500 (agora 403).

## App

- `services/errorReporter.ts`: erros não tratados e promessas rejeitadas vão para a própria API — nome, mensagem,
  pilha e o caminho da página, sem token e sem query; no máximo 20 por página, sem repetir; ruído do navegador e de
  extensões é ignorado.
- `components/AppErrorBoundary.tsx`: erro ao desenhar a tela mostra "Algo deu errado" com **Recarregar**, em vez de
  página em branco.

## Backup

Serviço `backup` do `docker-compose.yml`, com os scripts de `deploy/backup/`:

- Uma cópia (`pg_dump -Fc`) a cada 24 horas, com SHA-256, em `./backups` (`BACKUP_DIR`), retida por 14 dias
  (`BACKUP_RETENTION_DAYS`); a mais nova nunca é apagada.
- Cada cópia é **restaurada num banco temporário** antes de valer (`BACKUP_VERIFY=0` desliga).
- Todo o armazenamento do sistema está no PostgreSQL (desenhos, bibliotecas, templates, commits); a API não grava
  arquivos, então não há outra pasta a copiar.

Fazer uma cópia agora:

```powershell
docker compose run --rm --entrypoint sh backup /scripts/backup.sh once
```

Restaurar (a API parada; o banco anterior **não é apagado**, fica como `cad_web_antes_<data>`):

```powershell
docker compose stop api
```

```powershell
docker compose run --rm -e CONFIRMA=sim --entrypoint sh backup /scripts/restore.sh /backups/NOME-DO-ARQUIVO.dump
```

```powershell
docker compose start api
```

## Configuração

| Variável | Para quê |
| --- | --- |
| `OPS_TOKEN` | Liga `/metrics` e `/ops` |
| `OPS_EMAIL` | Recebe os avisos |
| `TRUST_PROXY` | Proxies na frente da API (compose: 1) |
| `BACKUP_MONITOR` | Confere o backup de hora em hora (compose: 1) |
| `APP_RELEASE` / `VITE_APP_RELEASE` | Versão anotada nos erros |
| `BACKUP_DIR`, `BACKUP_INTERVAL_HOURS`, `BACKUP_RETENTION_DAYS`, `BACKUP_VERIFY` | Serviço de backup |

A porta 3333 da API passa a atender só a própria máquina (`127.0.0.1`); de fora, o acesso é pelo Nginx.

```powershell
curl.exe -H "Authorization: Bearer $env:OPS_TOKEN" http://127.0.0.1:3333/ops/errors
```

## Testes

- `observability.test.ts` (API): sanitização, agrupamento, reabertura, identificador, chave de operação, rótulos das
  métricas, limites do registro, captura pelo log e avisos.
- `errorReporter.test.ts` (web).
- `deploy/backup/test.sh`: no Docker, com PostgreSQL de verdade — cópia conferida, falha registrada, restauração
  (recusada sem confirmação) com o dado apagado de volta e serviço saudável. Job próprio no CI.

## Limites conhecidos

- As cópias ficam **no mesmo servidor** e **sem criptografia**: levar `./backups` para outro disco ou outra máquina é
  tarefa de quem hospeda, e a pasta contém os dados de todos os clientes.
- A conferência restaura o banco inteiro, então pede espaço livre igual ao tamanho dele.
- A cópia é diária: o que mudar depois da última se perde numa restauração (não há recuperação por instante).
- Métricas são só o ponto de coleta: não há Prometheus nem painéis no compose.
- Pilhas de erro do navegador vêm do código compactado (sem mapas de origem).
- A mensagem de um erro pode citar nomes do desenho (camada, bloco); ela fica no próprio banco.
- Com a API ou o banco fora do ar, os erros do navegador desse período se perdem, e o próprio aviso por e-mail
  depende da API no ar: a vigilância externa de `/health/ready` é de quem hospeda.
