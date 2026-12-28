# MVP 5.9 — Abertura de DWG (versão completa)

O editor e a migração da biblioteca de blocos abrem arquivos **DWG** direto, no próprio navegador, sem ODA File Converter e sem enviar o desenho a servidor algum. A gravação continua sendo em DXF, SVG, PDF e no JSON nativo.

## Como funciona

```
DWG ──(cad-dwg: acadrust em WebAssembly)──▶ DXF em memória ──(cad-io: importador)──▶ documento
```

O leitor é o [`acadrust`](https://github.com/hakanaktt/acadrust) 0.7.0 (MPL-2.0, usado sem modificações, versão travada). Foi escolhido depois de comparar três opções com os 21 desenhos de `docs/modelos-cad`:

| Opção | Resultado |
| --- | --- |
| cadkit (WASM pronto) | abriu 1 de 21 (exige R14 ou mais novo) |
| LibreDWG 0.15 | abriu 21, mas perde a cor própria dos objetos em R12; licença GPL |
| acadrust 0.7.0 | abriu 21, com cores; mesma quantidade de objetos do LibreDWG |

## Pacote `packages/cad-dwg`

- `src/index.ts`: `convertDwgToDxf(bytes)` (DXF, versão do AutoCAD e avisos), `readDwgVersion`, `isDwg`, `initDwg`. Uma falha fatal num arquivo danificado vira `DwgConversionError` e a instância do WebAssembly é recriada, para não afetar o arquivo seguinte.
- `src/node.ts`: `loadDwgFromDisk()` para testes e linha de comando.
- `rust/`: a ponte em Rust (`Cargo.lock` versionado). Em DWG R12 ou anterior, as variáveis de cota do cabeçalho são copiadas para os estilos, porque a biblioteca só lê os nomes deles.
- `wasm/`: **binário versionado** (4,5 MB; 1,5 MB comprimido). Instalar, testar e publicar o app não exige Rust.
- `npm run build:wasm --workspace @cad-web/cad-dwg` recompila (rustup com o alvo `wasm32-unknown-unknown` e `wasm-bindgen-cli` na versão do `Cargo.toml`). O script remove os caminhos da máquina que compila, falha se algum sobrar e gera os avisos de licença.
- O kernel (`cad-geometry`, `cad-core`, `cad-io`, `cad-renderer`, `cad-tools`, `cad-library`) não importa o `cad-dwg`; quem junta os dois é o app e a ferramenta de linha de comando (checado no CI).

## Importador DXF (`cad-io`)

Três ajustes que valem também para DXF:

- **Fator de escala das cotas** (`DIMLFAC`): novo campo `linearFactor` no estilo de cota, aplicado na tela, no SVG, nos DXF exportados e nos painéis (*Scale Factor*, no estilo e na cota).
- **Cotas definidas só no cabeçalho** (R12): sem tabela `DIMSTYLE`, o estilo Standard é montado com `$DIMTXT`, `$DIMTSZ`, `$DIMASZ`, `$DIMEXO`, `$DIMEXE`, `$DIMSCALE`, `$DIMLFAC` e `$LUPREC`.
- **Unidade**: `parseDxfDocumentWithReport(fonte, { unitlessUnit, forcedUnit })`, `report.unitDeclared` e `report.declaredUnit`. `forcedUnit` vale mesmo que o arquivo declare outra.
- **Texto de várias linhas**: as propriedades de parágrafo (`\p...;`) deixam de vazar no texto.

## Fidelidade: paredes, hachuras e cotas

Ajustes feitos depois da primeira comparação com o Autodesk Viewer (planta de uma casa com objetos do AutoCAD Architecture):

- **Objetos proxy** (`ACAD_PROXY_ENTITY`: paredes, portas, janelas e aberturas do AutoCAD Architecture e de outros programas): entram pelo desenho pronto que o arquivo traz (`cad-io/src/dxfProxy.ts`), como linhas, arcos, círculos, textos e preenchimentos comuns, na camada e cor de cada traço. Antes eram ignorados e a planta abria sem paredes.
- **Contornos de hachura** com retas que passam dos cantos ou com brechas pequenas (até 2% da diagonal): `hatchOuterLoops` (`cad-geometry`) corta nos cruzamentos, descarta as sobras e usa o contorno externo.
- **Camada e estilo de cota correntes** (`$CLAYER`, `$DIMSTYLE`): uma cota nova nasce no estilo do desenho. Antes nascia no Standard, pequeno demais para ser visto.
- **Visibilidade na tela:** cores quase iguais ao fundo (o cinza 250) são clareadas só no canvas do Modelo (`cad-renderer/src/contrast.ts`); o desenho, o PDF, o SVG e o DXF não mudam.

## Texto em caixa e multilinhas

Ajustes feitos depois de abrir dois projetos residenciais públicos (cinco DWG 2004):

- **Notação de circunflexo** do DXF: `^J` quebra a linha, `^I` vira espaços, `^M` some e `^ ` é o próprio circunflexo (inclusive no empilhado de tolerância). A exportação R12/R2000/R2018 grava o circunflexo literal como `^ `.
- **Largura da caixa do MTEXT** (grupo 41): o texto é quebrado em linhas na importação, medindo com as larguras da Helvetica (`cad-io/src/textWrap.ts`) no tamanho com que o AutoCAD mede (altura ÷ 0,716). No aviso das duas pranchas, as quebras coincidem com as do PDF original.
- **MLINE** (`cad-io/src/dxfMline.ts`): cada elemento vira linha ou polilinha, como no `EXPLODE` do AutoCAD, usando os parâmetros de cada vértice (justificação, escala, esquadrias e vãos) e o `MLINESTYLE` (cores, tipos de linha, terminações retas, redondas e arcos internos, juntas e preenchimento).

## Tamanho do texto

No DXF e no DWG a altura do texto é a das letras maiúsculas; no CAD-WEB é o corpo da fonte (as maiúsculas da Arial medem 0,716 dele).

- **Importação:** TEXT, MTEXT, ATTDEF, ATTRIB e textos de objetos proxy têm a altura dividida por 0,716, como as cotas já tinham. Antes saíam com 72% do tamanho.
- **Espaçamento entre linhas:** o MTEXT de várias linhas leva o do AutoCAD (5/3 da altura das maiúsculas × fator 44) no campo novo `lineSpacing` do texto, respeitado na tela, no SVG, no PDF e no DXF, e editável no painel (*Line Spacing*).
- **Exportação DXF R2000/R2018:** textos, atributos e `DIMTXT` passam a gravar a altura das maiúsculas. Antes o AutoCAD os mostrava 40% maiores, e o texto do estilo de cota crescia a cada ida e volta. O R12 já gravava certo.
- No zoom afastado, os traços que substituem o texto usam a largura média da Arial, para não passarem das caixas.
- Comparado com o PDF que acompanha um dos projetos: "PLANTA BAIXA" mede 1,99 m (1,98 m no PDF) e "Quarto", 0,51 m nos dois.

## App (`apps/web`)

- **Importar DWG/DXF** (menu Importar e ribbon): o formato é reconhecido pelo conteúdo; a conversão roda em um Web Worker e o WebAssembly só é baixado na primeira vez que um DWG é aberto.
- **Unidade do desenho**: arquivo sem unidade (todo R12) abre uma janela que mostra o tamanho do desenho e pergunta a unidade; a última escolha fica lembrada.
- **Corrigir unidade**: o resumo de toda importação DWG/DXF tem o botão **Corrigir unidade…**, para arquivo que declara a unidade errada. A janela mostra a unidade declarada e o tamanho resultante em metros, e lê o arquivo de novo; se o desenho mudou depois da importação, avisa antes que as alterações serão descartadas.
- **Biblioteca de blocos**: "Importar DWG/DXF" aceita os dois formatos; com `x.dwg` e `x.dxf` juntos, vale o DXF. Na linha de comando (`npm run migrate:library`) o ODA passou a ser opcional.
- **Licenças**: menu Importar → "Licenças do leitor de DWG" (`/app/third-party-notices.txt`).
- `nginx.conf` comprime o WebAssembly.

## Testes

- `cad-dwg`: os 21 desenhos de exemplo abrem e passam pelo importador (no do hospital, ficam de fora só 5 imagens e 992 objetos invisíveis); variáveis de cota do R12; arquivo que não é DWG; arquivo corrompido seguido de um bom.
- `cad-io`: `DIMLFAC`, cotas do cabeçalho, unidade indicada, `\p...;`.
- `cad-library` e `scripts/migrate-library`: DWG convertido, DXF ao lado do DWG, falha por arquivo.
- No navegador (desenvolvimento e build de produção): DES-04, DES-11 e o desenho do hospital no editor; DES-16 na janela da biblioteca.
- `.github/workflows/dwg-wasm.yml` recompila o leitor a partir do código quando o pacote muda.

## Limites conhecidos

- **Não conferido no AutoCAD.** A comparação foi com o LibreDWG e por inspeção na tela; o responsável técnico deve conferir os desenhos que importam.
- Testado com arquivos **R11/R12** e **2007**. As demais versões que o `acadrust` declara ler não foram testadas com arquivos reais; anteriores ao R11 provavelmente não abrem.
- Só leitura: o app não grava DWG (exporte em DXF).
- Imagens raster, sólidos 3D (`3DFACE`) e outros objetos que o importador DXF não lê continuam de fora; o relatório da importação lista o que foi ignorado.
- O documento não tem multilinha nem texto em caixa: a MLINE deixa de ser editável como um objeto só, e o texto quebrado não se reajusta ao ser editado.
- A quebra usa uma medida aproximada: com fontes SHX ou diferentes de Arial, uma linha pode quebrar em lugar um pouco diferente do AutoCAD.
- O tamanho do texto é calculado pelas proporções da Arial: com fontes SHX a altura das maiúsculas confere, mas a largura das palavras pode diferir.
- Um DXF R2000/R2018 exportado pelo CAD-WEB antes desta correção volta com o texto 40% maior (o mesmo tamanho que o AutoCAD mostrava para ele).
- Desenhos importados antes desta correção continuam com o texto menor: é preciso importar o arquivo de novo.
- A MLINE foi conferida com desenhos de exemplo (traço simples) e com casos montados em teste, não no AutoCAD.
- Objetos proxy viram geometria solta: não dá para editar a parede ou a porta como um objeto só, e um proxy salvo sem os gráficos não aparece.
- Contornos de hachura degenerados (sem área) ou com brechas grandes continuam descartados.
- Na planta comparada, o piso dos banheiros aparece azul no Autodesk e verde no editor (a cor da camada); a origem da diferença não foi apurada.
- Arquivo que declara uma unidade errada (a planta comparada diz polegadas e foi desenhada em milímetros) é aberto pela unidade declarada até o usuário usar **Corrigir unidade…**; o editor não detecta o engano sozinho. Depois de fechar o resumo, é preciso importar o arquivo de novo para o botão voltar.
- Padrões de hachura desconhecidos entram só como contorno; polilinhas com ajuste de curva entram pelos vértices; texto com formatação mista fica com a predominante.
- A biblioteca ainda é nova (versão 0.x): atualizar a versão exige recompilar e rodar os testes sobre os desenhos.
