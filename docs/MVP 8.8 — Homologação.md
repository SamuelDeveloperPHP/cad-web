# MVP 8.8 — Homologação

Roadmap 8.8: ambiente de homologação em Docker e Nginx e roteiro de aceite por disciplina. O que se entrega é o
ambiente, as ferramentas de conferência e o [roteiro](Homologa%C3%A7%C3%A3o%20%E2%80%94%20roteiro%20de%20aceite.md);
**o aceite com desenhos reais é da equipe da empresa** e ainda não foi feito.

## Ambiente

`deploy/homolog/compose.yml`, sobre o `docker-compose.yml`, num projeto separado (`cadweb-homolog`, com os próprios
dados):

- **HTTPS** pelo Nginx (o HTTP só redireciona), com certificado autoassinado criado na primeira subida, só de
  servidor (não serve para assinar outros). Para usar o da empresa, coloque `cert.pem` e `key.pem` em
  `deploy/homolog/certs/`.
- Segredos obrigatórios, gerados em `deploy/homolog/.env`; banco e Redis sem porta publicada; API só em
  `127.0.0.1` (para `/metrics` e `/ops`); CORS restrito ao endereço do ambiente.
- Serviços reiniciam sozinhos, com verificação de saúde; backup e observabilidade do 8.7.1 ligados.

No servidor (precisa de Docker e Git; para criar o `.env`, Node, ou o comando com contêiner abaixo):

```powershell
node deploy/homolog/criar-env.mjs 192.168.0.10
```

Sem Node no servidor:

```powershell
docker run --rm -v "${PWD}/deploy/homolog:/h" node:22-bookworm-slim node /h/criar-env.mjs 192.168.0.10
```

Subir (e também **atualizar**, depois de um `git pull`):

```powershell
docker compose -f docker-compose.yml -f deploy/homolog/compose.yml --env-file deploy/homolog/.env up -d --build --wait
```

Parar sem perder os dados (nunca acrescentar `-v`, que apaga o banco):

```powershell
docker compose -f docker-compose.yml -f deploy/homolog/compose.yml --env-file deploy/homolog/.env down
```

Nos computadores da equipe o navegador avisa sobre o certificado autoassinado. Para tirar o aviso, um
administrador importa o `cert.pem` como confiável (ou use o certificado da empresa):

```powershell
Import-Certificate -FilePath .\cert.pem -CertStoreLocation Cert:\LocalMachine\Root
```

Convites e redefinição de senha precisam do SMTP no `.env`. Liberar as portas 80 e 443 no firewall do servidor.

## Numa VPS que já atende outros sites

Quando o servidor já tem Nginx e certbot nas portas 80 e 443, o CAD entra atrás deles: `deploy/vps/` publica só em
`127.0.0.1`, o Nginx do servidor ganha o site `cad-web` e o certbot faz o HTTPS. Crie o registro `A` do subdomínio
e, no servidor:

```bash
sudo bash publicar.sh cad.suaempresa.com.br
```

O mesmo comando **atualiza** depois. Ele só cria o que é do CAD (`/opt/cad-web`, `/var/backups/cad-web`, o projeto
`cadweb` do Docker e o site do Nginx), instala o Docker pelos pacotes do Ubuntu se faltar e para sem alterar nada
se o domínio não apontar para o servidor ou já for de outro site. Segredos e SMTP ficam em
`/opt/cad-web/deploy/vps/.env`. O cadastro de empresa é aberto a quem conhecer o endereço.

O endereço usado no site (canônico, sitemap, redes sociais) vem de `PUBLIC_URL`, não do código.

## Conferência automática

A mesma suíte ponta a ponta roda contra o ambiente no ar, mais os testes do que o Nginx e o HTTPS acrescentam
(`e2e/ambiente.spec.ts`). Ela **cria empresas de teste no banco** — rode antes de a equipe começar.

```powershell
$env:E2E_BASE_URL="https://192.168.0.10"; npx playwright test
```

Desenhos reais, em lote (abre cada DXF/DWG como o editor, salva e reabre, exporta DXF e reimporta, gera um PDF por
arquivo e escreve `relatorio.md` e `relatorio.csv`). Roda na máquina de quem confere; nada é enviado. Precisa de
`npm ci` e `npx tsc -b` antes:

```powershell
npm run homologacao:desenhos -- C:\desenhos --saida C:\conferencia
```

`--unidade m` informa a unidade dos arquivos que não declaram a sua. Conferido com os 21 DWGs de
`docs/modelos-cad`: todos abriram, sem diferença nas idas e voltas; 20 são R12 sem unidade declarada e o do hospital
perde padrão de hachura, imagens e caracteres não latinos no PDF. **Reconferido depois dos MVPs 6.6 a 8.9** (21 arquivos, nenhuma falha, as mesmas atenções; o do hospital, com 28 649 objetos, em ~9 s).

## Defeitos corrigidos ao montar o ambiente

- Aberto por `http://ip-do-servidor`, **o editor não criava nenhum objeto** (`crypto.randomUUID` só existe em HTTPS
  ou `localhost`): `apps/web/src/polyfills/randomUuid.ts`.
- A imagem do site **não compilava** numa máquina que já tivesse feito build (`.dockerignore` deixava entrar os
  `tsbuildinfo` dos pacotes).
- "Entrar" no site levava a um endereço sem a porta (`:8085`), que não abria: `absolute_redirect off`.
- Recriar o contêiner da API deixava o Nginx respondendo 502: o endereço é relido do DNS do Docker.
- Sair logo depois de entrar mostrava erro 401 na aba da equipe.

## Testes

- `e2e/ambiente.spec.ts` e a suíte inteira contra o ambiente; job "Ambiente de homologação" no CI, que constrói as
  imagens, sobe tudo com HTTPS e testa.
- Desenho sem `crypto.randomUUID` em `e2e/drawing.spec.ts`.
- `scripts/homologacao/conferir-desenhos.test.mjs` (`npm run test:scripts`).

## Limites conhecidos

- **Não conferido** em um servidor da empresa, de outra máquina da rede, com SMTP real nem com certificado próprio.
- Certificado autoassinado vale 825 dias; para renovar, remova os dois arquivos de `deploy/homolog/certs/` e suba
  de novo.
- A conferência em lote não compara imagem: a comparação com o AutoCAD é visual.
- O ambiente é de homologação: uma instância de cada serviço, sem alta disponibilidade. A API aceita várias instâncias com Redis (MVP 8.9), mas isso **não foi conferido** com o Nginx e o Docker do ambiente (só com processos reais da API sobre Postgres e Redis).
