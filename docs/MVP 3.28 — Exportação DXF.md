# MVP 3.28 — Exportação DXF

## Objetivo

Fechar o ciclo com o AutoCAD: o desenho feito no CAD-WEB sai em **DXF ASCII** que abre sem reparo no AutoCAD e nos demais programas, com camadas, blocos, textos, cotas editáveis e unidades corretas. É o par exato da importação do MVP 3.26 (`cad-io/src/dxf.ts`) e foi feito para desenhos grandes: o arquivo é gerado em pedaços, sem tarefa longa na interface.

## O que é gravado

| CAD-WEB | DXF |
| --- | --- |
| Linha, círculo | `LINE`, `CIRCLE` |
| Arco | `ARC` (anti-horário visual); 360° vira `CIRCLE` |
| Elipse e arco de elipse | `ELLIPSE` (eixo maior em 11/21, razão, parâmetros); eixo local Y maior gira o eixo 90° e desloca o parâmetro |
| Polyline, retângulo (inclusive girado) | `LWPOLYLINE` (fechada quando for o caso) |
| Spline | `SPLINE` cúbica: a cadeia de Béziers vira B-spline com nós internos de multiplicidade 3 (curva idêntica); pontos de ajuste e fechamento preservados |
| Texto de uma linha | `TEXT` com alinhamento (72/73), rotação e estilo; `%` literal escapado |
| Texto de várias linhas | `MTEXT` com `\P`, âncora 1–9, direção, espaçamento e pedaços de 250 caracteres |
| Fonte, negrito, itálico | tabela `STYLE` com dados estendidos do AutoCAD (família + bits) |
| Bloco e referência | `BLOCK`/`BLOCK_RECORD`/`INSERT` com posição, rotação e escalas X/Y (negativa espelha); blocos aninhados; referências inexistentes ou recursivas são descartadas e contadas |
| Cota | `DIMENSION` nativa (linear, alinhada, raio, diâmetro, angular de 3 pontos) com bloco anônimo `*Dn` (linhas, arco, terminadores — tick, seta cheia/aberta, ponto — e texto) e `DIMSTYLE` por estilo do documento; modo alternativo "explodida" (geometria solta) |
| Atributos de bloco | `ATTDEF` na definição (identificador, pergunta, valor padrão, flags invisível/constante/verificar/predefinido), `ATTRIB` por inserção não constante (na posição, altura, rotação e camada da tela) e `SEQEND`; `$ATTMODE` do `ATTDISP`; o bloco com atributos variáveis leva o flag 2 |
| Camadas | `LAYER`: nome válido e único, cor ACI + cor verdadeira (420), desligada (cor negativa), bloqueada; `layer_0` vira a camada `0` |
| Cor e tipo de linha da entidade | 62 (ACI exato ou mais próximo) + 420; `DASHED`/`DOT`/`Continuous` na tabela `LTYPE` |

Estrutura completa do R2000+: `HEADER` ($ACADVER, $INSUNITS, $EXTMIN/$EXTMAX, $HANDSEED, estilo de cota ativo…), `CLASSES`, `TABLES` (VPORT enquadrada na extensão, LTYPE, LAYER, STYLE, VIEW, UCS, APPID, DIMSTYLE, BLOCK_RECORD), `BLOCKS`, `ENTITIES` e `OBJECTS` (dicionários e layouts), com handles únicos, proprietários (330) e marcadores de subclasse (100).

## Convenções

- Y do documento (para baixo) vira Y do DXF (para cima); ângulos em graus anti-horários (`worldRadiansToVisualDegrees`).
- A unidade de saída é a **unidade de trabalho** (`displayUnit`) por padrão ($INSUNITS e coordenadas divididas pela unidade); pode ser fixada em µm, mm, cm, m, km ou polegadas. A importação do mesmo arquivo devolve os mesmos mm.
- Dois exportadores convivem: o **clássico R12** (`dxfExport.ts`, `serializeCadDocumentToDxf`: POLYLINE, sem handles, sempre em mm, elipse e spline achatadas) e o **moderno** deste MVP (`dxfExportModern.ts`). O diálogo escolhe entre R12, R2000 e R2018; unidade e modo das cotas só valem para R2000/R2018.
- Versões: **R2018** (padrão, UTF-8) e **R2000** (máxima compatibilidade; só ASCII — textos usam `\U+XXXX` e nomes de camada/bloco perdem o acento). A importação passou a decodificar `\U+XXXX` também em nomes.
- Fora do arquivo, por não existirem no DXF ou serem propriedade de tela: opacidade de camada. A espessura de linha (`lineThickness`) passou a sair no grupo 370 (ver o MVP 3.29).

## Arquivos

- `packages/cad-io/src/dxfExportModern.ts` — `createDxfExport(document, options)` devolve `{ chunks, report() }`; `serializeCadDocumentToDxfModern` e `createDxfExportChunks` para uso direto. Uma passada de preparação define nomes, handles reservados, extensão e o limite do `$HANDSEED`; a gravação sai em pedaços de ~64 KB.
- `packages/cad-io/src/dxfDimension.ts` — geometria da cota em primitivas neutras (mesmas regras do renderer) e pontos de definição por tipo.
- `packages/cad-io/src/dxfExportModern.test.ts` — 35 testes: atributos (ATTDEF/ATTRIB/SEQEND, flags, ida e volta), estrutura (seções, handles, proprietários), ida e volta de cada entidade, camadas, R2000 ASCII, blocos (inclusive espelhados e recursivos), cotas nativas e explodidas, entidades inválidas, 60 mil entidades.
- `apps/web/src/services/dxfExportService.ts` — gera cedendo o controle a cada 8 ms, monta o `Blob`, baixa e lembra as últimas opções.
- `apps/web/src/components/cad/CadDxfExportDialog.tsx` — diálogo de opções (versão, unidade, cotas); entradas "Exportar DXF…" no menu do topo e "Exp DXF" no ribbon; o resumo aparece no mesmo painel da importação.

## Validação

- `ezdxf` (leitor independente) abre os arquivos R2000 e R2018 e `audit()` não encontra erro nem correção; as medidas das cotas lidas de volta (100, 111,8, 20, 40, 90°) conferem.
- Ida e volta com um DXF gerado pelo `ezdxf` (blocos, polylines com bulge, elipse, spline, texto, MTEXT, cotas): 17 objetos entram, 17 saem, 17 voltam.
- 66 668 objetos (perfil `cluster`): 1,3 s no app, 53 MB, maior pedaço de geração 4 ms, 7 tarefas longas somando 0,6 s (maior 207 ms: montagem do `Blob`); `ezdxf` lê e audita sem erro.
- Não foi possível abrir o arquivo no próprio AutoCAD neste ambiente; recomenda-se a conferência pelos engenheiros (item abaixo).

## Como testar

```bash
npx vitest run --root packages/cad-io
npm run dev   # Exportar DXF… no menu do topo (ícone de download) ou "Exp DXF" no ribbon
```

## Próximos passos

1. Abrir os arquivos de amostra no AutoCAD/BricsCAD e comparar cotas, textos e blocos.
2. ~~Hachuras (HATCH) e espessura de linha (lineweight 370)~~ — entregues no MVP 3.29.
3. Biblioteca de blocos por disciplina.
