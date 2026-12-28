# MVP 5.5 — Migração da biblioteca DXF/DWG da empresa (versão completa)

Converte a biblioteca de símbolos que a empresa já tem em arquivos DXF/DWG em bibliotecas JSON do CAD-WEB (`cad-web.block-library`), prontas para o painel Library, com categorias, busca e publicação na nuvem.

## DWG

O DWG é um formato binário proprietário e não é lido pelo CAD-WEB. Como no roadmap, ele entra por conversão prévia para DXF: o script chama o **ODA File Converter** (`--oda <caminho>` ou `ODA_FILE_CONVERTER`; no Linux sem tela usa `xvfb-run` se existir) e migra o resultado. Sem conversor, cada DWG aparece no relatório como "converter" e o resto segue. No app, DWG também é só listado como pendente. A chamada do ODA foi validada com um conversor de mentira; **não testei com o ODA real** (licença/instalação do operador).

## Núcleo (`packages/cad-library/src/migration.ts`, puro)

- `migrateDxfFiles(inputs, options)` → `{ libraries, report }`; nunca lança por causa de um arquivo: ele vira "erro" no relatório e os demais seguem. `extractLibraryBlocks` lê um DXF.
- **Duas formas de biblioteca**: prancha com BLOCK/ENDBLK (cada bloco é um símbolo, com os aninhados como dependências) e um arquivo por símbolo (o desenho inteiro vira um bloco com o nome do arquivo; `$INSBASE` vira o ponto base). Modo `auto` | `blocks` | `file`; no auto, arquivo com blocos e objetos soltos avisa.
- **Camadas**: a biblioteca não leva camadas; cada objeto passa a herdar a camada da inserção e leva a cor que a camada dava (branco/preto ficam "da camada/tema"). Objetos em camada oculta ou congelada não migram (avisado). Cotas viram linhas e texto. Atributos (ATTDEF) são mantidos e o bloco ganha a etiqueta `atributos`.
- **Unidade**: o DXF com unidade declarada é convertido para mm pelo importador; arquivo sem unidade pode ser assumido em cm/m/pol (`assumeUnit`), escalando geometria e ponto base. Quando a declaração do arquivo está errada, `forceUnit` impõe a unidade a todos (`--force-unit` na linha de comando; no app, "Usar essa unidade também nos arquivos que declaram outra").
- **Organização**: uma biblioteca por pasta de primeiro nível (ou uma só, `grouping: "single"`); subpastas viram a categoria (prancha com vários símbolos acrescenta o nome do arquivo); disciplina deduzida das palavras das pastas (elétrica/hidráulica/mecânica/civil/geral) ou forçada; etiquetas das pastas, do arquivo e do título; descrição "Migrado de <caminho>".
- **Qualidade**: mesmo símbolo repetido em outro arquivo é descartado, nome igual com conteúdo diferente é renomeado (`NOME_2`); ids de entidade renumerados (o mesmo símbolo gera o mesmo JSON, independente de handles e da ordem de entrada); biblioteca acima de 5 000 blocos é dividida em partes; bloco inválido é isolado em vez de derrubar o lote. Ids das bibliotecas `migrada.<nome>`: migrar de novo a mesma pasta substitui em vez de duplicar.
- `formatMigrationReport` gera o texto do relatório.

## Script (`scripts/migrate-library/`)

```
npm run build   # ou npx tsc -b (os pacotes precisam estar compilados)
npm run migrate:library -- <pasta> --out <saida> [--mode auto|blocks|file] [--group folder|single] [--name N]
    [--discipline eletrica|hidraulica|mecanica|civil|geral] [--unit mm|cm|m|in] [--force-unit mm|cm|m|in] [--version 1.0.0]
    [--oda <ODAFileConverter>] [--publish <url> [--visibility tenant|private] [--update]] [--dry-run]
```

Grava `<biblioteca>.cadlib.json` por biblioteca e `relatorio-migracao.{txt,json}`. `--publish` usa `CADWEB_TOKEN` ou `CADWEB_EMAIL` + `CADWEB_PASSWORD` (nunca na linha de comando), cria as bibliotecas da empresa na API, pula as que já existem com o mesmo nome e, com `--update`, atualiza pela revisão lida (revisão antiga = falha daquela biblioteca, não do lote). Código de saída: 0 ok, 1 nada migrado, 2 uso incorreto, 3 houve erro em algum arquivo ou na publicação. Roda com `vite-node` (os pacotes compilados usam importações sem extensão).

## App (painel Library)

Botão **Importar DXF**: escolher arquivos ou uma pasta inteira (o nome da pasta escolhida some do caminho, para as subpastas virarem bibliotecas), opções (modo, agrupamento, nome, disciplina, unidade), **Analisar** (Web Worker, `workers/libraryMigrate.worker.ts`) com resumo e lista de problemas por arquivo, e só então **Adicionar às minhas bibliotecas** (um desfazer não se aplica: são bibliotecas pessoais, removíveis no painel), com opção de substituir a migração anterior e de **publicar na nuvem** (empresa ou privada). Mudar uma opção invalida a análise.

## Testes

- `cad-library/src/migration.test.ts` (22): nomes/disciplinas, prancha, arquivo único, modos, camadas e cores, camada oculta, cotas, ids estáveis, unidade, `$INSBASE`, R12 × R2018, agrupamento, categorias, duplicados/renomeados, DWG/erro/vazio, ida e volta do JSON, atributos, determinismo, divisão em 5 000.
- `scripts/migrate-library/migrate-library.test.mjs` (11, `npm run test:scripts`, também no CI): argumentos, pastas, `--dry-run`, DWG pendente e convertido (conversor falso), erro do conversor, publicação (login, criar, pular, atualizar, 409, credenciais).
- E2E no Chromium: escolher pasta, analisar, aviso de DWG, opção invalida análise, adicionar, substituir ao migrar de novo (sem duplicar), miniatura com a cor da camada, publicar na nuvem como privada; sem erros de console.

## Limites conhecidos

- Não testado com o ODA File Converter real nem com uma biblioteca real da empresa (só DXF gerados pelo próprio exportador); DXF de outros CADs podem trazer entidades não suportadas (vão para o relatório).
- Objetos soltos no espaço modelo de um arquivo que também define blocos não migram no modo `auto` (use `--mode file`).
- Estilos de cota, tipos de linha por camada e camadas não viajam com o bloco da biblioteca.
