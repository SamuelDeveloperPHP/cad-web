# MVP 5.10 — Referências externas (XREF) e recorte (XCLIP) (versão completa)

Um desenho passa a usar outro como **referência externa**: a geometria, as camadas, os blocos e os estilos do desenho de origem aparecem no desenho atual **sem serem copiados**. O desenho guarda só o vínculo e a inserção; quando a origem muda, a pessoa é avisada e recarrega. A origem pode ser **um desenho da nuvem** (sempre a versão mais recente ou **um commit fixo**) ou **um arquivo** (DXF, DWG ou JSON do NexoCAD). Junto vem o **recorte de inserções** (XCLIP) para blocos comuns e para referências, e a leitura e a gravação de `XREF`/`SPATIAL_FILTER` em DXF e DWG.

## Modelo (`cad-core/src/xrefs.ts`, `cad-core/src/blockClip.ts`)

- `document.xrefs?: CadXrefDefinition[]`: `{ id, name, source, overlay?, unloaded?, layerOverrides? }`. A origem é `cloud { drawingId, name, commitId? }` (com `commitId` a versão é fixa) ou `file { fileName, path?, hash? }` (o hash aponta para o arquivo guardado). Opcional e sem mudar o esquema: documentos antigos seguem iguais.
- A **inserção** é uma entidade `block` comum com `blockName` igual ao nome da referência; por isso mover, girar, escalar, espelhar, copiar, apagar, selecionar, snaps e grips funcionam sem código novo. O nome não pode conter `|` (`xrefNameError`, `suggestXrefName`).
- **Desenho efetivo** (`applyXrefs(documento, conteúdos)`): o documento real mais definições **virtuais** vindas da origem — blocos marcados com `xref` (os aninhados da origem entram como `NOME|bloco`), camadas `xref:<id>:<camada>` com nome `NOME|camada` (`CadLayer.xref`), estilos de cota e imagens. Referências **aninhadas** (até 8 níveis, com detecção de ciclo), **sobreposição** (a referência que não leva consigo as referências dela), razão de unidades entre desenhos e, dentro de blocos da origem, a camada 0 herdando a camada da inserção (como em qualquer bloco). O que é virtual **nunca** entra no JSON, no commit, na nuvem nem no delta ao vivo: tudo isso vê só o documento real (`ownLayers`, `ownBlocks`).
- **Sobrescritas por camada** (`layerOverrides`, por camada da origem): cor, tipo de linha, espessura e visibilidade (só **ocultar**: uma camada oculta na origem não pode ser mostrada aqui). A origem não muda.
- Comandos com um desfazer: `AttachXrefCommand` (com a primeira inserção, se houver), `UpdateXrefCommand` (trocar a origem, carregar/descarregar, anexo ↔ sobreposição), `SetXrefLayerOverrideCommand`, `RenameXrefCommand` (renomeia as inserções), `DetachXrefCommand` (apaga o vínculo e as inserções), `BindXrefCommand` (incorporar) e `bindAllXrefs` (todas de uma vez, para gravar o DXF).
- **Incorporar** (`planXrefBind`): `bind` traz camadas e blocos com o prefixo `NOME$0$` (como o BIND do AutoCAD, a geometria idêntica à do desenho efetivo); `insert` junta pelo nome com o que o desenho já tem (o do desenho vence). Imagens, estilos de cota e definições aninhadas vêm junto; desfazer devolve a referência.
- `xrefPlacementByGeoreference(host, origem)`: ponto de inserção e giro que põem a origem nas suas coordenadas UTM, quando os dois desenhos são georreferenciados.
- Entra em `documentDelta`, `diff` (por id) e `merge` (`mergeXrefDefinitions`) e na pegada do desfazer por pessoa.

### Recorte (XCLIP)

- `BlockReferenceEntity.clip?` (polígono nas coordenadas da **definição** do bloco) e `clipOff?` (desliga sem perder o contorno). O recorte é aplicado **geometricamente** na expansão: linhas, polilinhas, retângulos, arcos e círculos viram os pedaços de dentro (arcos continuam arcos exatos); elipse e spline ficam como estão quando inteiras dentro e, do contrário, viram polilinhas dos pedaços de dentro; hachura recorta cada laço e preserva a região preenchida; imagem cruza o seu recorte com o polígono (uma imagem por pedaço); ponto fica se estiver dentro; texto fica inteiro se o centro da sua caixa estiver dentro. `cad-geometry/src/clipToPolygon.ts`: recorte de segmento, polilinha, arco e polígono contra polígono qualquer (decomposição em convexos). `cad-core/src/blockClip.ts`: `clipEntitiesToPolygon`, `clipRectangle`, `isUsableClip`, `worldToBlockPoint`, `blockPointToWorld`, `worldOutlineToBlockClip` (o contorno clicado no desenho vira polígono da definição, com giro, escala e espelhamento da inserção). `SetBlockClipCommand` (um desfazer).
- Funciona igual em bloco comum e em referência externa; caixa, seleção, snaps, SVG, PDF e DXF usam a geometria já recortada.

## cad-io

- **JSON, canal ao vivo, SVG**: `xrefs` e `clip`/`clipOff` com validação (nome, origem, hash, polígono) e ida e volta; `checkLiveDelta` descarta itens inválidos. O SVG do desenho efetivo **desenha** as referências e leva só o vínculo no payload; geometria de bloco em camada oculta não é desenhada (a tela e o PDF já faziam assim).
- **DXF/DWG — leitura**: `BLOCK` com flags 4/8 (XREF/sobreposição) e caminho vira referência de arquivo (`dxfXref.ts`); as camadas dependentes `NOME|camada` não são copiadas (a camada vem da origem); `SPATIAL_FILTER` (dicionário `ACAD_FILTER` da inserção) vira `clip`; o relatório traz `xrefs` e `clippedInserts` (o resumo da importação mostra os dois em português e orienta a escolher os arquivos). DWG passa pelo mesmo caminho (conversão para DXF).
- **DXF R2000/R2018 — gravação**: a referência sai como `BLOCK` XREF com o caminho (`xrefPath`; sem ele, o caminho original do arquivo ou o nome do desenho) e `INSERT` com o recorte em `SPATIAL_FILTER`. Conferido com `ezdxf` (leitura e `audit()` sem erro). O R12 não grava vínculo: sempre incorpora.
- `xrefFile.ts`: formato do arquivo guardado para uma referência de arquivo (`encodeXrefFile`/`decodeXrefFile`, limite `XREF_FILE_MAX_BYTES`): o desenho **já convertido** (unidades em mm), não o DXF/DWG original.

## Backend (`apps/api`, sem importar o kernel)

- `GET /api/v1/drawings/:id/revision`: nome e `updatedAt` do desenho, sem o documento (mesma permissão de leitura; grava antes se há edição ao vivo). Serve ao aviso de mudança.
- Arquivos de referência de arquivo vão para a nuvem como ativos do desenho (`assets`, formato `'xref'`, por SHA-256, mesmas cotas das imagens), então outra pessoa que abre o desenho recebe a referência sozinha. O delta ao vivo genérico já carrega `xrefs`. Sem migration.

## App (`apps/web`)

- **Leitura das origens** (`services/xrefs.ts`, `XrefManager`): cache por `cloud:<id>[@commit]` / `file:<hash>`; estados Lendo, Carregada, Descarregada, Arquivo faltando, Desenho não encontrado, Sem permissão, Ciclo e Erro; `checkForUpdates()` (a cada 30 s e ao voltar o foco) compara a revisão da nuvem; `reload`, `retryFailed` e recarga automática opcional (lembrada no navegador). Arquivos guardados no IndexedDB (`cad-web-xrefs`) e na nuvem (`xrefFiles.ts`, `imageSync.ts`). O desenho que a ferramenta vê, o canvas, o SVG, o PDF e a impressão usam o **desenho efetivo**; salvar, JSON, commit e nuvem usam o real.
- **Gerenciador de referências** (`CadXrefDialog.tsx`, botões Anexar e Gerenciar na aba Inserir, comandos `XREF`/`XATTACH`): anexar da nuvem (projeto → desenho → versão fixa opcional por branch/commit) ou de arquivo (DXF/DWG/JSON, com a unidade quando o arquivo não declara), anexo ou sobreposição, inserir logo depois; lista com estado e ações — Inserir, Georreferenciada, Escolher arquivo/pasta (referência faltando), Carregar/Descarregar, Recarregar, Renomear, Trocar origem, Anexo ↔ Sobreposição, Incorporar (com prefixo ou juntando) e Desanexar (com confirmação); faixa de aviso quando a nuvem mudou.
- **Camadas** (`CadXrefLayers.tsx`, no painel Camadas): grupos por referência com cor, visibilidade, tipo de linha e espessura sobrescritos e "Restaurar". As listas de camadas, blocos, colaboração e propriedades mostram só o que é do desenho.
- **Ferramenta XCLIP** (`BlockClipTool`; aba Inserir, comandos `XCLIP`, `XC`): escolhe a inserção; retângulo por dois cantos, polígono (`P`), contorno por objeto (`O`), `ON`/`OFF`, excluir (`E`) e gerar polilinha com o contorno (`G`); recusa polígono que se cruza e referência não carregada. Propriedades da inserção mostram origem, estado e liga/desliga o recorte.
- **Guardas**: Explode e BEDIT recusam referência externa com a explicação (incorporar primeiro); o bloco virtual não pode ser redefinido; o Insert não oferece as definições internas `NOME|bloco`.
- **Exportações**: SVG e PDF/impressão desenham as referências; o DXF pergunta "Incorporar ao arquivo" (padrão, abre sem os outros arquivos) ou "Manter como XREF" (o arquivo de origem precisa ficar ao lado); JSON e nuvem guardam só o vínculo.

## Testes

- `cad-geometry`: `clipToPolygon.test.ts` (recorte de segmento, polilinha, arco e polígono, inclusive côncavos).
- `cad-core`: `xrefs.test.ts` (28: desenho efetivo, aninhamento, ciclo, sobreposição, unidades, nomes, comandos e desfazer, incorporar, diff/merge/delta, georreferência) e `blockClip.test.ts` (26).
- `cad-tools`: `blockClipTool.test.ts` (8), Explode com referência.
- `cad-io`: `dxfXref.test.ts` (13), `xrefs.test.ts` (JSON, ao vivo e SVG), `xrefFile.test.ts`.
- `apps/api`: revisão do desenho e formato de ativo `xref`; `apps/web`: `xrefs.test.ts`, `xrefAttach.test.ts`, `importReport.test.ts`.
- **E2E** (`e2e/referencias-externas.spec.ts`, Chromium): anexar arquivo, camadas virtuais e ocultar, XCLIP, SVG, DXF incorporado e mantido, incorporar com desfazer, desanexar, recusa de explodir e de editar, e desenho da nuvem que mudou (aviso, recarregar).

## Limites conhecidos

- **Não editar a referência no lugar** (sem REFEDIT): para mudar a geometria, abrir o desenho de origem (ou incorporar a referência).
- **XCLIP**: sem recorte invertido e sem profundidade (3D); o texto fica ou sai **inteiro** (centro da caixa dentro ou fora); o retângulo é alinhado aos eixos da definição do bloco.
- **`SPATIAL_FILTER` no DXF**: lido e gravado conforme a especificação e validado na estrutura com o `ezdxf`, mas **não conferido no AutoCAD**.
- Visibilidade de camada dependente do DXF: só "desligada/congelada" vira sobrescrita; trancar camada da referência não é sobrescrevível; a camada oculta na origem não pode ser mostrada.
- Referência de **arquivo** guarda o desenho **convertido**, não o DXF/DWG original; uma versão nova do arquivo exige anexar de novo (Trocar origem). Referências aninhadas dentro de um DXF/DWG importado ficam como "faltando" até os arquivos serem escolhidos.
- O DXF gravado com "Manter como XREF" usa o caminho do arquivo anexado (ou o nome do desenho da nuvem + `.dxf`): quem abre precisa ter os arquivos ao lado.
- Nada medido com centenas de referências; só Chromium; não conferido no AutoCAD nem com os desenhos reais da empresa.
