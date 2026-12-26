# MVP 5.8 — Marcas de dobra e numeração automática de folhas (versão completa)

Continuação do MVP 5.7 (moldura e selo). Duas funções da folha de desenho: marcas para dobrar a cópia até o A4 e numeração das folhas do desenho (campo Folha, "Desenho nº", lista de folhas).

## Marcas de dobra (`cad-core/src/sheet.ts`)

- `SheetFold { vertical, horizontal, corner }` (mm inteiros): dobras **verticais de 185 mm a partir do lado direito** (o da legenda), **horizontais de 297 mm a partir de baixo** e, em A0, A1 e A2, o **canto superior esquerdo dobrado para trás** (perfuração para arquivo; cateto de 25 mm, tracejado). `defaultSheetFold(formato)`, `normalizeSheetFold` (arredonda, limita a 50–400 mm e canto de 0–100 mm; o A4 não se dobra e devolve `undefined`) e `sheetFoldMarks(opções)` (posições, para a tela e os testes).
- A folha desenha traços de 5 mm nas bordas (em cima e embaixo para as dobras verticais, à esquerda e à direita para as horizontais) e a diagonal do canto. O nome da definição carrega as medidas (`FOLHA_A1_H_R3_D185X297C25`) e `parseSheetBlockName` as lê de volta; uma folha com marcas e outra sem são definições diferentes, então coexistem no desenho.
- Templates: `TemplateSheet.fold`; arquivo `.cadtemplate.json` valida (inteiros nos limites, A4 descarta); o catálogo ABNT não marca dobra por padrão (a janela de Templates tem "Com marcas de dobra" ao criar/aplicar).

## Numeração (`cad-core/src/sheet.ts`)

- `listSheets` (inserções de folha, por **posição** — linhas de cima para baixo, da esquerda para a direita — ou pela ordem de inserção), `sheetIndex` (número, campo Folha atual × esperado, Desenho nº, título, formato, escala, revisão, caixa, "desatualizada") e `numberSheets`/`NumberSheetsCommand` (um desfazer): grava "n/N" (ou só "n") no campo FOLHA e, com prefixo, "Desenho nº" = prefixo + número de dois dígitos (ARQ-01). Número inicial configurável (continuar um conjunto: 5/7, 6/7…). Só toca nesses dois campos.
- `addSheetToDocument`/`InsertSheetCommand`/criar desenho de template e aplicar template **renumeram todas as folhas** ao inserir (`numbering: false` mantém o campo informado). Sem folhas, nada muda.
- cad-io: `serializeSheetIndexToCsv` (lista de desenhos: Nº; Folha; Desenho nº; Título; Formato; Orientação; Escala; Revisão; X; Y, mesmo estilo da lista de atributos).

## App

- **Inserir folha:** "Numerar as folhas" (padrão ligado; o campo Folha some do formulário) e "Marcas de dobra" com as três medidas editáveis, as posições resultantes e o aviso de conferir a regra com o escritório.
- Botão **Folhas do desenho** (lista numerada): ordem, primeira folha, formato do campo e prefixo do Desenho nº (lembrados neste navegador, `sheetNumberingStore.ts`), tabela com o número novo ao lado do atual (setas), **Numerar folhas**, **Ir para** a folha (zoom) e **Lista (CSV)**; avisa quando há folhas desatualizadas.
- Templates: folha com campo Folha escondido (numeração automática) e opção de marcas de dobra.

## Testes

- cad-core `sheet.test.ts` (26): A4 sem marcas, posições 185/297, padrões por formato, limites, nome ↔ parse, traços e diagonal dentro da folha, ordem de leitura, n/N, início, formato, prefixo, idempotência, desatualizada ao apagar, inserção que renumera, comando com desfazer/refazer; `documentTemplate.test.ts` (+2).
- cad-io `templateFile.test.ts` (+1, medidas de dobra), `sheetIndex.test.ts` (3: CSV, escape de fórmula, DXF R2018 com marcas e numeração).
- E2E no Chromium: três folhas A2 1:50 (duas com dobra), painel Folhas, prefixo, numerar, CSV, "Ir para", desfazer, novo desenho civil com dobra; sem erros de console; conferido por imagem.

## Limites conhecidos

- **As medidas de dobra não foram conferidas com as figuras da NBR 13142** (não consegui ler o PDF da norma nesta sessão; a norma consta como cancelada em 2017 sem substituta). Vêm da regra geral (A4 final, 185 mm a partir da direita, 297 mm na horizontal, canto de A0/A1/A2) e ficam editáveis na janela de inserção e no template. Fonte de estudo consultada traz casos particulares (última parte de 14 mm no A2; dobramento simplificado de 192 mm) que **não** foram modelados: use as medidas editáveis. Marcas só nas bordas, sem desenhar a ordem das dobras.
- A numeração é automática ao inserir folhas, criar desenho de template e no botão **Numerar folhas**; apagar ou mover uma folha **não renumera sozinho** (a lista mostra "desatualizada" e um clique corrige). Renumerar a cada comando poluiria o histórico de desfazer.
- A lista de folhas sai em CSV; não há tabela "lista de desenhos" desenhada no próprio desenho.
