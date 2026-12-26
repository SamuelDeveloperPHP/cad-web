# MVP 5.7 — Moldura e selo de folha (versão completa)

Folha de desenho com moldura, margens, marcas de centro, legenda (selo) e tabela de revisões, inserida na escala de plotagem do desenho. A folha também entra nos templates por disciplina (MVP 5.6): criar um desenho a partir de um template já traz a folha com a legenda preenchida.

## Kernel (`cad-core/src/sheet.ts`)

- A folha é um **bloco** com atributos (MVP 5.1): `createSheetDefinition(opções)` desenha tudo em **mm de papel**, com o canto inferior esquerdo como ponto base. Os campos da legenda são atributos (`EMPRESA`, `DISCIPLINA`, `PROJETO`, `CLIENTE`, `TITULO`, `DESENHO`, `REVISAO`, `FOLHA`, `ESCALA`, `DATA`, `DESENHISTA`, `PROJETISTA`, `RESPONSAVEL`; `REV_n`, `DATA_n`, `DESC_n`, `POR_n` na tabela de revisões), então editam-se como os de qualquer bloco (duplo clique, `EATTEDIT`) e saem em `ATTEXT`.
- Formatos A0 a A4 em paisagem ou retrato (`SHEET_FORMATS`): margem esquerda de 25 mm, demais de 10 mm (A0/A1) ou 7 mm, moldura de 1,4 · 1,0 · 0,7 · 0,7 · 0,5 mm; legenda de 178 mm de largura (175 mm no A4) no canto inferior direito; tabela de 0 a 10 linhas de revisão acima da legenda; marcas de centro nos quatro lados. O nome da definição identifica a folha (`FOLHA_A1_H_R3`); `parseSheetBlockName` e `findSheetReference` a reconhecem num desenho.
- `addSheetToDocument` acrescenta definição, camadas `MOLDURA` e `TEXTOS` (ou usa as de mesmo nome que já existam, sem diferenciar caixa) e uma inserção na **escala de plotagem × unidade do desenho** (A1 em 1:50 mede 42 050 × 29 700 unidades se o desenho for em mm). `InsertSheetCommand` faz tudo num único desfazer (volta camadas, blocos e entidades).

## Templates

`DocumentTemplate.sheet?` (`formato`, `orientação`, `revisionRows`, `fields` fixos). Criar um desenho (`createDocumentFromTemplate`) insere a folha, com `DISCIPLINA` e `ESCALA` preenchidos e `sheetFields` por cima; aplicar a um desenho só insere se pedido (`insertSheet`); `ApplyDocumentTemplateCommand` passou a desfazer também entidades e blocos. `extractTemplateFromDocument({ includeSheet })` leva formato, orientação, revisões e só os campos fixos (empresa, disciplina) — título, projeto e data são de cada desenho. O catálogo ABNT traz folha: A1 paisagem com 3 revisões (civil, elétrica, hidráulica), A3 paisagem (geral; mecânica com 3 revisões). Arquivo `.cadtemplate.json` valida o bloco `sheet` (formato, orientação, até 10 revisões, campos conhecidos). O backend continua tratando o arquivo como JSON opaco: sem migration nova.

## App

- Botão **Inserir folha** (ícone de moldura, barra de acesso rápido): formato, orientação, escala (sugerida pelo texto da cota ativa), linhas de revisão, campos da legenda (data de hoje e "1/1" já preenchidos), opção de colocar ao lado do desenho; enquadra o desenho depois de inserir.
- Janela de Templates: opção "Inserir a folha do template" com os campos da legenda ao criar e ao aplicar; "Levar a folha do desenho" ao salvar; a pré-visualização informa a folha. Um desenho novo com conteúdo abre enquadrado.

## Testes

- cad-core `sheet.test.ts` (11): medidas e margens, legenda de 178/175 mm, todos os formatos dentro da folha, atributos, revisões, escala e unidade, reaproveitamento, camada de outro id, comando com desfazer/refazer; `documentTemplate.test.ts` (+5): folha no catálogo, desenho novo, sem folha, aplicar com desfazer, extrair.
- cad-io `templateFile.test.ts` (+2): validação do bloco `sheet` e DXF R2018 do desenho com folha (blocos, atributos e valores de volta).
- E2E no Chromium: inserir A3 1:50 com campos, desfazer e refazer; novo desenho Civil com folha (abre enquadrado), sem erros de console; conferido por imagem.

## Limites conhecidos

- As medidas seguem a NBR 10068 (formatos e margens) e a NBR 10582 (legenda no canto inferior direito, 178 mm); a divisão interna dos campos, as marcas de centro e a tabela de revisões seguem a prática de escritório, não uma norma. **Marcas de dobra (NBR 13142) não são geradas.** Conferir com o padrão da empresa antes de usar em entrega oficial.
- A legenda é um bloco: o logotipo da empresa entra editando a definição pelo editor de blocos (`BEDIT`) — o desenho fica nesta definição, por tamanho de folha.
- Folhas de formatos fora de A0–A4 (A0 alongado, tamanhos próprios) e várias folhas por desenho com numeração automática ("folha 2/5") não existem; cada folha é inserida e editada à parte.
