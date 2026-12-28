# MVP 7.1 — Carimbo e legenda (versão completa)

Completa o selo da folha (MVP 5.7) com a identificação do responsável técnico e permite preencher o carimbo de todas as folhas de uma vez.

## Legenda (`cad-core/src/sheet.ts`)

Grade de 178 mm (175 mm no A4) por 82 mm:

| Linha | Campos |
| --- | --- |
| 1 | Empresa · Disciplina |
| 2 | Projeto / obra · Cliente |
| 3 | **Local da obra** |
| 4 | Título do desenho |
| 5 | Desenho nº · Revisão · Folha · Escala · **Unidade** · Data |
| 6 | Desenhista · Projetista · **símbolo de projeção** (opcional) |
| 7 | Responsável técnico (com espaço de assinatura) · **CREA / CAU** · **ART / RRT** |

- **Unidade**: preenchida na inserção com a unidade de trabalho do desenho; pode ser digitada.
- **Símbolo de projeção** (NBR 10067): 1º ou 3º diedro, desenhado com o tronco de cone e a vista de lado.
- O nome da definição termina em `_L2` (e `_P1`/`_P3` com projeção). Folhas sem o sufixo são as do carimbo antigo.

## Comandos

- `UpdateSheetFieldsCommand`: grava os campos informados em todas as folhas, do modelo e dos layouts, com um desfazer.
- `UpgradeSheetsCommand`: converte folhas antigas, mantendo os valores e a cor, altura e visibilidade ajustadas. Nos layouts, encurta as janelas que o selo maior cobriria, sem deslocar o desenho no papel.
- `sheetCommonFields` e `sheetSummary`: o que as folhas têm em comum e quantas estão desatualizadas.

## Entrada e saída

Os atributos saem como `ATTDEF`/`ATTRIB` no DXF e como texto no SVG e no PDF. A lista de folhas em CSV ganhou Responsável técnico, CREA/CAU e ART/RRT. O arquivo de template aceita `sheet.projection`.

## App (`apps/web`)

- **Inserir folha** e **Novo layout**: campos novos e escolha do símbolo de projeção.
- Empresa, desenhista, projetista, responsável e CREA/CAU são lembrados neste navegador (`cad-web.title-block`); um campo fixado pelo template tem prioridade sobre o lembrado.
- **Folhas do desenho**: "Carimbo de todas as folhas" (grava só o que for digitado; o que difere entre as folhas aparece como "varia entre as folhas") e **Atualizar carimbo** quando há folha antiga.

## Testes

- `cad-core/sheet.test.ts`: campos, unidade, símbolo nos dois diedros, gravação em todas as folhas, conversão, janelas e desfazer.
- `cad-io/sheetIndex.test.ts`: colunas novas.
- Navegador interno: desenho com folha antiga convertida, campos aplicados a todas, folha A1 nova com 3º diedro, sem erros no console.

## Limites conhecidos

- A disposição dos campos segue a NBR 10582 e a prática de escritório; **não foi conferida** com o responsável técnico nem com a exigência de prefeituras ou concessionárias.
- CREA/CAU e ART são texto livre: o número não é validado.
- A unidade não muda sozinha quando a unidade de trabalho muda depois: editar pelo carimbo de todas as folhas.
- Texto de atributo que tinha sido movido numa folha antiga volta à posição da célula na conversão; acréscimos feitos ao bloco antigo no editor de blocos não passam para o novo.
- Sem logotipo (o CAD ainda não lê imagens).
