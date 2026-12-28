# MVP 6.5 — Cotas de nível e inclinação (versão completa)

Três anotações de topografia: **cota de nível**, **declividade** e **tabela de coordenadas**. Todas têm desfazer, snaps, seleção, grips, painel de propriedades e saem em JSON, SVG, DXF, PDF e (a tabela) CSV.

## Modelo (`cad-core/src/annotations.ts`)

Uma entidade `annotation` com `kind: "level" | "slope" | "table"`. A entidade guarda pontos e valores; o desenho (linhas, círculos, setas, textos) é sempre derivado por `annotationPrimitives`, por isso tela, exportações, seleção e snaps mostram a mesma coisa. A geometria dos símbolos e a formatação ficam em `cad-geometry/src/annotation.ts`.

- **Cota de nível**: ponto cotado, posição do texto, símbolo de planta ou de corte/vista, prefixo, descrição, casas decimais. A cota é:
  - **do terreno**: ponto topográfico no mesmo lugar, curva de nível sob o ponto (a cota encosta na curva) ou a superfície triangulada dos pontos e linhas de quebra;
  - **digitada**;
  - **por referência vertical**, em cortes e vistas (sobe no desenho, sobe a cota). Sobre o perfil de um alinhamento a referência é reconhecida sozinha e fica vinculada a ele.
- **Declividade**: dois pontos e a posição da seta, em porcentagem, talude V:H ou graus, seta para onde desce ou 1º → 2º ponto com sinal, cotas escritas nas pontas. O valor vem do terreno ou de cotas digitadas, é medido no próprio desenho (perfil/corte, descontado o exagero vertical) ou é digitado.
- **Tabela de coordenadas**: linhas de todos os pontos topográficos, dos pontos selecionados ou dos vértices de uma linha, polilinha ou retângulo (com nomes junto aos vértices). Colunas: ponto, E/N (X/Y sem georreferência), cota, descrição, distância e azimute; área e perímetro em polígono fechado; várias colunas lado a lado.

## Releitura

- Mover ou copiar uma cota ou declividade **do terreno** relê o terreno no mesmo desfazer (`withTerrainFollow`).
- Cota e declividade sobre um **perfil** acompanham o perfil redesenhado ou movido.
- **Atualizar cotas** (`RefreshAnnotationsCommand`, um desfazer) relê terreno, perfis e a origem das tabelas. Os nomes dos vértices acompanham a tabela: o do vértice que mudou volta ao lado dele, o de vértice novo é criado, o de vértice removido sai; ajustes feitos à mão em vértices que não mudaram ficam.

## Ferramentas (`cad-tools/src/annotate/`)

| Ferramenta | Comandos | Opções (linha de comando ou botão direito) |
| --- | --- | --- |
| Cota de nível | `NIVEL`, `COTANIVEL`, `CN` | `planta`, `corte`, `terreno`, `manual`, `referencia`, `altura`, `descricao`, `prefixo`, `casas 3` |
| Declividade | `DECLIVIDADE`, `DECL`, `INCLINACAO` | `terreno`, `vista`, `manual`, `porcentagem`, `talude`, `graus`, `sinal`, `cotas`, `exagero`, `altura` |
| Tabela | `TABELA`, `COORDENADAS` | janela: origem, colunas, título, casas, linhas por coluna, altura do texto |
| Atualizar | `ATUALIZARCOTAS` | — |

Explode transforma a anotação em linhas e textos comuns.

## Entrada e saída (`cad-io`)

- **JSON**: validação dos três tipos; ida e volta exata.
- **SVG**: desenho visível mais o payload nativo (volta editável no CAD-WEB).
- **DXF** (R12 e R2000/R2018): cada anotação vira um bloco (`CADWEB_COTA_n`, `CADWEB_DECLIVIDADE_n`, `CADWEB_TABELA_n`) com a inserção correspondente.
- **PDF**: mesmo desenho da tela.
- **CSV** da tabela: `;`, vírgula decimal, BOM, área e perímetro.

## App (`apps/web`)

- Aba **Topografia**, grupo **Anotações**: Nível, Declividade, Tabela e Atualizar.
- Janela da tabela com prévia, **Baixar CSV** e **Inserir no desenho**.
- Painel de propriedades: valor, símbolo, textos, formato, seta, casas, altura do texto; a tabela mostra área, perímetro e baixa o CSV.

## Backend

Sem mudança: o documento continua JSON opaco para a API.

## Testes

- `cad-geometry/annotation.test.ts`: símbolos, formatos, azimute, tabela.
- `cad-core/annotations.test.ts` e `roadway.test.ts`: valores, leitura do terreno, transformações, releitura, rótulos de vértice, vínculo com o perfil, desfazer.
- `cad-tools/annotate/annotationTools.test.ts`: os três fluxos, registro pelo id, snaps, seleção, Explode.
- `cad-renderer/annotations.test.ts` e `cad-io/annotations.test.ts`: desenho na tela, JSON, SVG, DXF, PDF e CSV.
- Navegador interno: seis pontos UTM importados; cota (+101,00) e declividade (4,99%) conferidas à mão; tabela de pontos e de vértices (área, perímetro, azimutes, cotas); grip, Atualizar, desfazer/refazer, painel; JSON, SVG, DXF e PDF gerados pelo app e reabertos ou inspecionados, sem erros no console.

## Limites conhecidos

- **Não conferido** contra Civil 3D, AutoCAD ou dados de campo reais.
- No DXF a anotação sai como bloco: ao reimportar, volta como bloco, não como anotação editável.
- A tabela é um retrato: mudou a origem, usar **Atualizar**. O mesmo vale para cotas quando o **terreno** muda (pontos novos ou editados) sem a cota ser movida.
- Desenho só com curvas de nível (sem pontos): a cota é lida sobre as curvas, não entre elas.
- A superfície lida pela cota usa a triangulação padrão, sem os filtros escolhidos na janela de Curvas.
- Referência vertical fora de um perfil de alinhamento é fixa: mover o corte inteiro junto com as cotas muda os valores.
- No layout (papel), cota e declividade não leem o modelo através da janela: usar os modos digitados.
