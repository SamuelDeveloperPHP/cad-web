import { addVector, boundingBoxContainsPoint, type GeodeticDatum, fitPointsToBezierChain, reflectAngleAcrossAxis, reflectionMatrix, rotationMatrix, scaleMatrix, transformPoint, type BoundingBox, type DimensionArrowType, type HatchFamily, type HatchIslandStyle, type HatchLoop, type Point2D, type TextHorizontalAlign, type TextVerticalAlign } from "@cad-web/cad-geometry";
import type { LineType } from "./lineTypes";
import { createDimensionStyleFromPreset, getDimensionStylePresetById } from "./dimensionStylePresets";
import { mirrorBlockReference } from "./blocks";
import { CommandRejectedError, type CommandRejection } from "./entityLocks";
import {
  applyDocumentDelta,
  diffDocumentDelta,
  footprintOfDelta,
  mergeFootprints,
  restrictDeltaToFootprint,
  type DeltaFootprint,
  type DocumentDelta
} from "./documentDelta";
import { mirrorHatch, moveHatch, rotateHatch, scaleHatch, stretchHatch } from "./hatchEntity";
import { mirrorViewport, moveViewport, rotateViewport, scaleViewport, stretchViewport } from "./viewport";
import { moveAnnotation, transformAnnotation } from "./annotations";
import { stretchMultiLeader } from "./multileaders";
import { moveImage, stretchImage, transformImage, type CadImageDefinition, type ImageEntity } from "./images";

export type EntityId = string;

export type BaseEntity = Readonly<{
  id: EntityId;
  layerId: string;
  color?: string; // A entidade sobrescreve a cor da camada quando este valor existe.
  // Sem valor próprio, a entidade herda a espessura e o tipo de linha da camada ("por camada").
  lineThickness?: number;
  lineType?: LineType;
}>;

export type LineEntity = BaseEntity & Readonly<{
  type: "line";
  start: Point2D;
  end: Point2D;
}>;

export type RectangleEntity = BaseEntity & Readonly<{
  type: "rectangle";
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
}>;

export type CircleEntity = BaseEntity & Readonly<{
  type: "circle";
  center: Point2D;
  radius: number;
}>;

export type ArcEntity = BaseEntity & Readonly<{
  type: "arc";
  center: Point2D;
  radius: number;
  startAngle: number;
  endAngle: number;
  clockwise: boolean;
}>;

export type EllipseEntity = BaseEntity & Readonly<{
  type: "ellipse";
  center: Point2D;
  // radiusX é o semi-eixo ao longo do eixo local X (antes da rotação); radiusY ao longo do local Y.
  radiusX: number;
  radiusY: number;
  // rotation é o ângulo do eixo maior em radianos em relação ao eixo X do mundo.
  rotation: number;
  // startAngle e endAngle (ângulos paramétricos) recortam um arco de elipse; ausentes = elipse fechada.
  startAngle?: number;
  endAngle?: number;
}>;

export type PolylineEntity = BaseEntity & Readonly<{
  type: "polyline";
  // O campo points contem todos os vertices da polyline em ordem; closed determina se fecha do ultimo ao primeiro.
  points: ReadonlyArray<Point2D>;
  closed: boolean;
  // Polígono preenchido (setas e pontos de cota que passam por dentro de um bloco).
  filled?: boolean;
  // Cota (m) quando a polilinha é uma curva de nível ou outra linha com elevação (grupo 38 do DXF).
  elevation?: number;
}>;

export type SplineEntity = BaseEntity & Readonly<{
  type: "spline";
  // Geometria exata: cadeia de Béziers cúbicas [P0, C1, C2, P1, ...] (3n + 1 pontos). Na spline fechada o
  // último ponto coincide com o primeiro.
  controlPoints: ReadonlyArray<Point2D>;
  closed: boolean;
  // Pontos de ajuste (spline criada por pontos): a curva passa por eles; ausentes em splines importadas
  // ou aparadas, que ficam só com os pontos de controle, como no AutoCAD.
  fitPoints?: ReadonlyArray<Point2D>;
  // Cota (m) quando a spline é uma curva de nível.
  elevation?: number;
}>;

// Ponto topográfico: posição no desenho, cota Z em metros, número/nome e descrição (código) do levantamento.
export type PointMarker = "cross" | "plus" | "dot" | "circle";
export type PointLabelMode = "none" | "name" | "elevation" | "both";

export type PointEntity = BaseEntity & Readonly<{
  type: "point";
  position: Point2D;
  // Cota em metros (independe da unidade do desenho); ausente = ponto sem elevação.
  elevation?: number;
  name?: string;
  code?: string;
  marker?: PointMarker;
  // Rótulo desenhado ao lado do marcador; ausente = "none".
  label?: PointLabelMode;
  // Altura do texto do rótulo em unidades do desenho; ausente = padrão do kernel (`pointLabelHeight`).
  labelHeight?: number;
}>;

export type TextEntity = BaseEntity & Readonly<{
  type: "text";
  // Ponto de inserção: a âncora definida pelos alinhamentos horizontal e vertical.
  position: Point2D;
  // Conteúdo do texto; quebras de linha (\n) geram um bloco de várias linhas.
  content: string;
  // Tamanho da fonte em unidades de desenho (mesmo critério do texto de cota).
  height: number;
  // Ângulo da linha de base em radianos no sistema do mundo (Y para baixo); ausente = 0.
  rotation?: number;
  horizontalAlign?: TextHorizontalAlign;
  verticalAlign?: TextVerticalAlign;
  fontFamily?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  // Fator de largura dos caracteres (1 = normal) e inclinação em graus (positivo = para a direita, como no AutoCAD).
  widthFactor?: number;
  oblique?: number;
  // Distância entre as linhas de um texto de várias linhas, em múltiplos da altura; ausente = 1,4.
  lineSpacing?: number;
  // Presente quando o texto é uma definição de atributo (ATTDEF); content é sempre igual ao identificador.
  attribute?: AttributeDefinition;
}>;

// Definição de atributo de bloco, como o ATTDEF do AutoCAD: o texto mostra o identificador e cada inserção
// do bloco guarda o próprio valor.
export type AttributeDefinition = Readonly<{
  tag: string;
  prompt?: string;
  defaultValue: string;
  invisible?: boolean;
  // Valor fixo, igual em todas as inserções; não é perguntado nem editado.
  constant?: boolean;
  // A inserção pede a confirmação do valor.
  verify?: boolean;
  // A inserção assume o valor padrão sem perguntar.
  preset?: boolean;
  multiline?: boolean;
}>;

// Valor de um atributo em uma inserção e os ajustes dela, em coordenadas da definição (acompanham a inserção).
export type AttributeValue = Readonly<{
  value?: string;
  position?: Point2D;
  height?: number;
  rotation?: number;
  horizontalAlign?: TextHorizontalAlign;
  color?: string;
  layerId?: string;
  invisible?: boolean;
}>;

// ATTDISP: "normal" respeita a visibilidade de cada atributo, "on" mostra todos e "off" oculta todos.
export type AttributeDisplayMode = "normal" | "on" | "off";

export interface DimensionStyle {
  id: string;
  name: string;
  textHeight: number;
  arrowSize: number;
  extensionOffset: number;
  extensionOvershoot: number;
  precision: number;
  unitSuffix: string;
  arrowType: DimensionArrowType;
  // Multiplica o valor exibido das cotas lineares, de raio e de diâmetro (DIMLFAC do AutoCAD); ausente = 1.
  linearFactor?: number;
  color?: string;
  textColor?: string;
  lineColor?: string;
  scale?: number;
  presetId?: string;
  isDefault?: boolean;
  // Só no desenho efetivo: id da referência externa de onde o estilo vem; nunca é gravado.
  xref?: string;
}

export type LinearDimensionDef = Readonly<{
  firstPoint: Point2D;
  secondPoint: Point2D;
  dimensionLinePoint: Point2D;
  orientation: "horizontal" | "vertical" | "auto";
}>;

export type AlignedDimensionDef = Readonly<{
  firstPoint: Point2D;
  secondPoint: Point2D;
  dimensionLinePoint: Point2D;
}>;

export type RadiusDimensionDef = Readonly<{
  targetEntityId?: string;
  center: Point2D;
  radius: number;
  leaderEndPoint: Point2D;
}>;

export type DiameterDimensionDef = Readonly<{
  targetEntityId?: string;
  center: Point2D;
  radius: number;
  leaderEndPoint: Point2D;
}>;

export type AngularDimensionDef = Readonly<{
  firstLineId?: string;
  secondLineId?: string;
  vertex: Point2D;
  firstPoint: Point2D;
  secondPoint: Point2D;
  arcPoint: Point2D;
}>;

export type DimensionEntity = BaseEntity & Readonly<{
  type: "dimension";
  dimensionType: "linear" | "aligned" | "radius" | "diameter" | "angular";
  dimensionStyleId?: string;
  styleOverride?: Partial<DimensionStyle>;
  style?: Partial<DimensionStyle>; // O campo legado mantém compatibilidade com documentos anteriores.
  definition: LinearDimensionDef | AlignedDimensionDef | RadiusDimensionDef | DiameterDimensionDef | AngularDimensionDef;
  textOverride?: string;
}>;

// Referência a uma definição de bloco (document.blocks): o ponto base do bloco vai para position, com a rotação
// (radianos do mundo) e as escalas X/Y aplicadas (negativo espelha). Ver blocks.ts.
export type BlockReferenceEntity = BaseEntity & Readonly<{
  type: "block";
  blockName: string;
  position: Point2D;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  // Valores e ajustes dos atributos desta inserção, pelo identificador.
  attributes?: Readonly<Record<string, AttributeValue>>;
  // Recorte da inserção (XCLIP): polígono de 3 ou mais vértices nas coordenadas da definição, que acompanha a inserção;
  // só o que cai dentro dele aparece (ver blockClip.ts).
  clip?: ReadonlyArray<Point2D>;
  // Recorte desligado (XCLIP OFF): o polígono continua guardado, mas a inserção aparece inteira.
  clipOff?: boolean;
}>;

// Definição reutilizável: geometria nas coordenadas originais e o ponto base (origem da inserção).
export type BlockDefinition = Readonly<{
  name: string;
  basePoint: Point2D;
  entities: ReadonlyArray<CadEntity>;
  // Só no desenho efetivo (ver xrefs.ts): id da referência externa de onde a definição virtual vem; nunca é gravado.
  xref?: string;
}>;

// Preenchimento de uma região fechada: cor sólida ou padrão de linhas (ANSI31, BRICK...). Os contornos são laços
// fechados com arcos por bulge (ver cad-geometry/hatch.ts); o padrão é escalado e girado em torno da origem do desenho.
export type HatchPattern = Readonly<{
  // Nome do padrão da biblioteca ou de um padrão importado; families (ângulos visuais, como no .pat) o define quando
  // o nome não está na biblioteca ou foi editado.
  name: string;
  scale: number;
  // Graus, anti-horário na tela.
  angle: number;
  families?: ReadonlyArray<HatchFamily>;
}>;

export type HatchEntity = BaseEntity & Readonly<{
  type: "hatch";
  loops: ReadonlyArray<HatchLoop>;
  fill: "solid" | "pattern";
  // Presente quando fill === "pattern".
  pattern?: HatchPattern;
  islands?: HatchIslandStyle;
}>;

// Janela de um layout (espaço de papel) para o modelo: um retângulo no papel (mm, Y para baixo) que mostra o
// modelo numa escala fixa. Só existe dentro de `CadLayout.entities`, nunca no modelo.
export type ViewportEntity = BaseEntity & Readonly<{
  type: "viewport";
  // Canto superior esquerdo e tamanho do retângulo, em mm de papel.
  x: number;
  y: number;
  width: number;
  height: number;
  // Ponto do modelo (unidade do documento) que fica no centro do retângulo.
  center: Point2D;
  // Escala papel:modelo, adimensional (1:100 = 0,01; 2:1 = 2); independe da unidade do documento.
  scale: number;
  // Escala e enquadramento travados (nem a edição por esta janela nem a ferramenta de vista os alteram).
  locked?: boolean;
  // Camadas congeladas só nesta janela (o resto do desenho não muda).
  frozenLayerIds?: ReadonlyArray<string>;
  // Moldura desenhada no papel; ausente = visível.
  showFrame?: boolean;
  // Janela poligonal: contorno em mm de papel (3 ou mais vértices, sem cruzamentos). Com ele, x/y/width/height guardam
  // sempre a caixa do contorno; sem ele, a janela é o retângulo x/y/width/height.
  clip?: ReadonlyArray<Point2D>;
  // Giro da vista (radianos, mesma convenção da rotação das entidades): o modelo aparece girado dentro da janela.
  twist?: number;
  // Ponto do papel em que `center` (modelo) aparece; ausente = centro do retângulo. Editar o contorno não o move.
  anchor?: Point2D;
}>;

export type CadEntity = LineEntity | RectangleEntity | CircleEntity | ArcEntity | EllipseEntity | PolylineEntity | DimensionEntity | TextEntity | SplineEntity | BlockReferenceEntity | HatchEntity | ViewportEntity | PointEntity | ImageEntity | import("./annotations").AnnotationEntity;

// Tamanho do papel de um layout em mm; `format`/`orientation` só informam (o tamanho manda).
export type LayoutPaper = Readonly<{
  widthMm: number;
  heightMm: number;
  format?: "A0" | "A1" | "A2" | "A3" | "A4" | "custom";
  orientation?: "landscape" | "portrait";
}>;

// Espaço de papel: as entidades estão em mm de papel (Y para baixo, origem no canto superior esquerdo da folha) e
// as janelas (`viewport`) mostram o modelo. Camadas, blocos e estilos são os do desenho.
export type CadLayout = Readonly<{
  id: string;
  name: string;
  paper: LayoutPaper;
  entities: ReadonlyArray<CadEntity>;
}>;

export type CadLayer = Readonly<{
  id: string;
  name: string;
  color: string;
  visible: boolean;
  locked: boolean;
  opacity?: number;
  order: number;
  // Tipo e espessura de linha da camada (`lineThickness`: 1 = 0,25 mm); as entidades sem valor próprio herdam.
  lineType?: LineType;
  lineThickness?: number;
  // Só no desenho efetivo: camada de uma referência externa (id da referência e id da camada na origem); nunca é gravada.
  xref?: Readonly<{ id: string; layerId: string }>;
}>;

export type CadDisplayUnit = "um" | "mm" | "cm" | "m" | "km";

export type CadDocument = Readonly<{
  schemaVersion: string;
  id: string;
  units: "mm" | "cm" | "m" | "in";
  displayUnit?: CadDisplayUnit;
  entities: ReadonlyArray<CadEntity>;
  layers: ReadonlyArray<CadLayer>;
  activeLayerId: string;
  dimensionStyles: ReadonlyArray<DimensionStyle>;
  activeDimensionStyleId: string;
  // Definições de bloco; ausente em documentos anteriores (nenhuma definição).
  blocks?: ReadonlyArray<BlockDefinition>;
  // Exibição dos atributos nas inserções; ausente = "normal".
  attributeDisplay?: AttributeDisplayMode;
  // Layouts (espaço de papel); ausente em documentos anteriores (nenhum layout).
  layouts?: ReadonlyArray<CadLayout>;
  // Georreferência: que coordenadas UTM o ponto (0,0) do desenho representa; ausente = desenho local.
  georeference?: GeoReference;
  // Alinhamentos (eixos de projeto) com greide e seção-tipo; ausente em documentos sem nenhum.
  alignments?: ReadonlyArray<import("./roadway").CadAlignment>;
  // Plataformas de terraplanagem (contorno, cota, taludes); ausente em documentos sem nenhuma.
  platforms?: ReadonlyArray<import("./platforms").CadPlatform>;
  // Poligonais topográficas (levantamento de campo, ajuste e memorial); ausente em documentos sem nenhuma.
  traverses?: ReadonlyArray<import("./traverses").CadTraverse>;
  // Arquivos de imagem usados pelas entidades `image` (os pixels ficam no repositório de arquivos, por hash); ausente em documentos sem imagens.
  images?: ReadonlyArray<CadImageDefinition>;
  // Referências externas (XREF): só a ligação com o desenho de origem; a geometria vem da origem a cada abertura.
  xrefs?: ReadonlyArray<import("./xrefs").CadXrefDefinition>;
}>;

// O ponto (0,0) do desenho está em (originEasting, originNorthing) do fuso `zone`, em metros, no datum indicado.
// Com `rotation` e `scale` ausentes, Easting = originEasting + x; Northing = originNorthing − y (o mundo tem Y para baixo).
export type GeoReference = Readonly<{
  datum: GeodeticDatum;
  zone: number;
  hemisphere: "N" | "S";
  originEasting: number;
  originNorthing: number;
  // Giro (rad, anti-horário na tela) do eixo X do desenho até o Leste da quadrícula UTM; ausente = 0 (desenho alinhado à
  // quadrícula). Guarda a diferença de convergência ao trocar de fuso e o "norte do projeto" dos desenhos girados.
  rotation?: number;
  // Fator entre a distância da quadrícula UTM e a do desenho (a troca de fuso muda a escala da projeção); ausente = 1.
  scale?: number;
}>;

export * from "./lineTypes";
export * from "./annotations";
export * from "./multileaders";
export * from "./gridTables";
export * from "./progress";
export * from "./survey";
export * from "./georeferenceConversion";
export * from "./surfaceVolumes";
export * from "./roadway";
export * from "./roadwayDrawing";
export * from "./roadwayCurves";
export * from "./platforms";
export * from "./traverses";
export * from "./images";
export * from "./xrefs";
export * from "./blockClip";
export * from "./documentTemplate";
export * from "./templateCatalog";
export * from "./sheet";
export { diffDocuments, type DocumentDiff } from "./diff";
export {
  mergeDocuments,
  type MergeResult,
  type MergeConflict,
  type MergeConflictKind,
} from "./merge";

export interface CadCommand {
  readonly id: string;
  readonly type: string;
  readonly description: string;

  execute(document: CadDocument): CadDocument;
  undo(document: CadDocument): CadDocument;
}

export function createEmptyDocument(id: string): CadDocument {
  const standardStyle: DimensionStyle = {
    id: "dimstyle_standard",
    name: "Standard",
    textHeight: 12,
    arrowSize: 6,
    extensionOffset: 2,
    extensionOvershoot: 3,
    precision: 2,
    unitSuffix: " mm",
    arrowType: "tick",
    isDefault: true
  };

  return {
    schemaVersion: "1.0.0",
    id,
    units: "mm",
    entities: [],
    layers: [
      {
        id: "layer_0",
        name: "Layer 0",
        color: "#ffffff",
        visible: true,
        locked: false,
        order: 0
      }
    ],
    activeLayerId: "layer_0",
    dimensionStyles: [standardStyle],
    activeDimensionStyleId: "dimstyle_standard"
  };
}

// Guarda opcional do histórico: recebe o documento antes e depois do comando e devolve a rejeição
// (ou null para permitir). Usado para impedir alterações em entidades bloqueadas por outras pessoas.
export type CommandGuard = (before: CadDocument, after: CadDocument, command: CadCommand) => CommandRejection | null;

export type HistoryChangeKind = "execute" | "undo" | "redo" | "replace";

// Mudança do documento feita pelo próprio histórico (comando, desfazer, refazer ou substituição). Alterações
// vindas de outras pessoas entram por `applyExternal` e não geram evento.
export interface HistoryChange {
  readonly kind: HistoryChangeKind;
  readonly before: CadDocument;
  readonly after: CadDocument;
  readonly command?: CadCommand;
  // Diferença before → after (sem os campos de sessão); calculada sob demanda, uma única vez.
  readonly delta: DocumentDelta;
}

export type HistoryListener = (change: HistoryChange) => void;

export interface HistoryTrackingOptions {
  // Campos simples do documento que são preferência de cada pessoa (não entram no delta nem no escopo).
  readonly excludeFields?: ReadonlyArray<string>;
}

export class CommandHistory {
  private document: CadDocument;
  private readonly undoStack: CadCommand[] = [];
  private readonly redoStack: CadCommand[] = [];
  private guard: CommandGuard | null = null;
  private readonly listeners = new Set<HistoryListener>();
  // Quando ligado (edição colaborativa), cada comando guarda o que tocou e o desfazer/refazer só mexe nisso.
  private tracking: HistoryTrackingOptions | null = null;
  private footprints = new WeakMap<CadCommand, DeltaFootprint>();
  private epochs = new WeakMap<CadCommand, number>();
  // Conta as alterações externas: um comando executado em época anterior pode ter sido atropelado.
  private epoch = 0;

  constructor(initialDocument: CadDocument) {
    this.document = initialDocument;
  }

  get currentDocument(): CadDocument {
    return this.document;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  // Último comando que o undo desfaria (ou undefined), para quem precisa saber se uma operação ainda é a mais recente.
  get lastCommand(): CadCommand | undefined {
    return this.undoStack[this.undoStack.length - 1];
  }

  // Instala (ou remove, com null) o guarda que valida cada execute/undo/redo antes de aceitar o resultado.
  setGuard(guard: CommandGuard | null): void {
    this.guard = guard;
  }

  // Avisa a cada mudança feita pelo histórico; devolve a função que cancela a inscrição.
  subscribe(listener: HistoryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // Liga (ou desliga, com null) o rastreio da pegada dos comandos. Só vale para comandos executados depois.
  trackExternalChanges(options: HistoryTrackingOptions | null): void {
    this.tracking = options;

    if (options === null) {
      this.footprints = new WeakMap();
      this.epochs = new WeakMap();
    }
  }

  // Tira um comando das pilhas de desfazer/refazer sem mexer no documento: usado quando o servidor recusou a
  // alteração que ele fez (desfazê-lo depois aplicaria a inversa de algo que nunca valeu).
  forget(command: CadCommand): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      const index = stack.lastIndexOf(command);

      if (index >= 0) {
        stack.splice(index, 1);
      }
    }

    this.footprints.delete(command);
    this.epochs.delete(command);
  }

  // Troca o documento por um estado que veio de fora (alteração de outra pessoa) sem mexer nas pilhas.
  applyExternal(document: CadDocument): void {
    this.document = document;
    this.epoch += 1;
  }

  // Aplica o guarda; lança CommandRejectedError e deixa o documento intacto quando rejeita.
  private accept(before: CadDocument, after: CadDocument, command: CadCommand): CadDocument {
    const rejection = this.guard?.(before, after, command) ?? null;

    if (rejection !== null) {
      throw new CommandRejectedError(rejection.message, rejection.ids);
    }

    return after;
  }

  // Desfazer/refazer de um comando antigo, depois de alterações externas, só altera o que o comando tocou:
  // comandos que restauram retratos inteiros não podem apagar o trabalho dos outros.
  private scoped(command: CadCommand, current: CadDocument, raw: CadDocument): CadDocument {
    if (this.tracking === null || this.epochs.get(command) === this.epoch) {
      return raw;
    }

    const footprint = this.footprints.get(command);

    if (footprint === undefined) {
      return raw;
    }

    const own: DeltaFootprint = {
      ...footprint,
      fields: new Set([...footprint.fields, ...(this.tracking.excludeFields ?? [])])
    };

    return applyDocumentDelta(current, restrictDeltaToFootprint(diffDocumentDelta(current, raw), own));
  }

  private noteChange(kind: HistoryChangeKind, before: CadDocument, after: CadDocument, command: CadCommand | undefined): void {
    if (this.listeners.size === 0 && this.tracking === null) {
      return;
    }

    const options = this.tracking ?? {};
    let cached: DocumentDelta | undefined;
    const change: HistoryChange = {
      kind,
      before,
      after,
      ...(command !== undefined ? { command } : {}),
      get delta(): DocumentDelta {
        return (cached ??= diffDocumentDelta(before, after, options));
      }
    };

    if (this.tracking !== null && command !== undefined) {
      const touched = footprintOfDelta(change.delta);
      const known = this.footprints.get(command);
      this.footprints.set(command, known === undefined ? touched : mergeFootprints(known, touched));

      // A época só é registrada na execução: um comando que já passou por alteração externa continua com
      // escopo mesmo depois de desfeito (o refazer de um retrato inteiro também atropelaria os outros).
      if (kind === "execute") {
        this.epochs.set(command, this.epoch);
      }
    }

    for (const listener of [...this.listeners]) {
      listener(change);
    }
  }

  execute(command: CadCommand): CadDocument {
    const before = this.document;
    this.document = this.accept(before, command.execute(before), command);
    this.undoStack.push(command);
    this.redoStack.length = 0;
    this.noteChange("execute", before, this.document, command);

    return this.document;
  }

  undo(): CadDocument {
    const command = this.undoStack.pop();

    if (command === undefined) {
      return this.document;
    }

    const before = this.document;

    try {
      this.document = this.accept(before, this.scoped(command, before, command.undo(before)), command);
    } catch (error) {
      this.undoStack.push(command);
      throw error;
    }

    this.redoStack.push(command);
    this.noteChange("undo", before, this.document, command);

    return this.document;
  }

  redo(): CadDocument {
    const command = this.redoStack.pop();

    if (command === undefined) {
      return this.document;
    }

    const before = this.document;

    try {
      this.document = this.accept(before, this.scoped(command, before, command.execute(before)), command);
    } catch (error) {
      this.redoStack.push(command);
      throw error;
    }

    this.undoStack.push(command);
    this.noteChange("redo", before, this.document, command);

    return this.document;
  }

  replaceDocument(document: CadDocument): void {
    const before = this.document;
    this.document = document;
    this.clear();
    this.noteChange("replace", before, document, undefined);
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}

export class CreateEntityCommand implements CadCommand {
  readonly type = "CreateEntityCommand";
  readonly description = "Creates CAD entity.";

  constructor(readonly entity: CadEntity) {}

  get id(): string {
    return `cmd_create_${this.entity.id}`;
  }

  execute(document: CadDocument): CadDocument {
    return {
      ...document,
      entities: [...document.entities, this.entity]
    };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      entities: document.entities.filter((entity) => entity.id !== this.entity.id)
    };
  }
}

export class DeleteEntitiesCommand implements CadCommand {
  readonly type = "DeleteEntitiesCommand";
  readonly description = "Deletes selected CAD entities.";
  private deletedEntities: ReadonlyArray<CadEntity> = [];

  constructor(readonly entityIds: ReadonlyArray<EntityId>) {}

  get id(): string {
    return `cmd_delete_${this.entityIds.join("_")}`;
  }

  execute(document: CadDocument): CadDocument {
    const selectedIds = new Set(this.entityIds);
    this.deletedEntities = document.entities.filter((entity) => selectedIds.has(entity.id));

    return {
      ...document,
      entities: document.entities.filter((entity) => !selectedIds.has(entity.id))
    };
  }

  undo(document: CadDocument): CadDocument {
    const existingIds = new Set(document.entities.map((entity) => entity.id));
    const restoredEntities = this.deletedEntities.filter((entity) => !existingIds.has(entity.id));

    return {
      ...document,
      entities: [...document.entities, ...restoredEntities]
    };
  }
}

export class MoveEntitiesCommand implements CadCommand {
  readonly type = "MoveEntitiesCommand";
  readonly description = "Moves selected CAD entities.";

  constructor(
    readonly entityIds: ReadonlyArray<EntityId>,
    readonly displacement: Point2D
  ) {}

  get id(): string {
    return `cmd_move_${this.entityIds.join("_")}`;
  }

  execute(document: CadDocument): CadDocument {
    return moveEntities(document, this.entityIds, this.displacement);
  }

  undo(document: CadDocument): CadDocument {
    return moveEntities(document, this.entityIds, {
      x: -this.displacement.x,
      y: -this.displacement.y
    });
  }
}

export class RotateEntitiesCommand implements CadCommand {
  readonly type = "RotateEntitiesCommand";
  readonly description = "Rotates selected CAD entities.";

  constructor(
    readonly entityIds: ReadonlyArray<EntityId>,
    readonly pivot: Point2D,
    readonly angleRadians: number
  ) {}

  get id(): string {
    return `cmd_rotate_${this.entityIds.join("_")}`;
  }

  execute(document: CadDocument): CadDocument {
    return rotateEntities(document, this.entityIds, this.pivot, this.angleRadians);
  }

  undo(document: CadDocument): CadDocument {
    return rotateEntities(document, this.entityIds, this.pivot, -this.angleRadians);
  }
}

export class ScaleEntitiesCommand implements CadCommand {
  readonly type = "ScaleEntitiesCommand";
  readonly description = "Scales selected CAD entities.";

  constructor(
    readonly entityIds: ReadonlyArray<EntityId>,
    readonly pivot: Point2D,
    readonly factor: number
  ) {
    assertPositiveScaleFactor(factor);
  }

  get id(): string {
    return `cmd_scale_${this.entityIds.join("_")}`;
  }

  execute(document: CadDocument): CadDocument {
    return scaleEntities(document, this.entityIds, this.pivot, this.factor);
  }

  undo(document: CadDocument): CadDocument {
    return scaleEntities(document, this.entityIds, this.pivot, 1 / this.factor);
  }
}

export class ClearDocumentCommand implements CadCommand {
  readonly id = "cmd_clear_document";
  readonly type = "ClearDocumentCommand";
  readonly description = "Clears CAD document.";
  private previousEntities: ReadonlyArray<CadEntity> = [];

  execute(document: CadDocument): CadDocument {
    this.previousEntities = document.entities;

    return {
      ...document,
      entities: []
    };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      entities: this.previousEntities
    };
  }
}

export class CreateLayerCommand implements CadCommand {
  readonly type = "CreateLayerCommand";
  readonly description = "Creates a new layer.";

  constructor(readonly layer: CadLayer) {}

  get id(): string {
    return `cmd_create_layer_${this.layer.id}`;
  }

  execute(document: CadDocument): CadDocument {
    return {
      ...document,
      layers: [...document.layers, this.layer]
    };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      layers: document.layers.filter((l) => l.id !== this.layer.id)
    };
  }
}

/**
 * Muda o tipo e/ou a espessura de linha de uma camada. `null` remove o valor da camada (volta ao padrão: contínua e
 * espessura normal); `undefined` deixa o campo como está. O undo restaura o valor anterior exato.
 */
export class ChangeLayerLineStyleCommand implements CadCommand {
  readonly type = "ChangeLayerLineStyleCommand";
  readonly description = "Changes a layer's line type and weight.";
  private previous: Readonly<{ lineType?: LineType; lineThickness?: number }> = {};

  constructor(
    readonly layerId: string,
    readonly change: Readonly<{ lineType?: LineType | null; lineThickness?: number | null }>
  ) {}

  get id(): string {
    return `cmd_change_line_style_layer_${this.layerId}`;
  }

  execute(document: CadDocument): CadDocument {
    const layer = document.layers.find((candidate) => candidate.id === this.layerId);

    if (layer === undefined) {
      return document;
    }

    this.previous = {
      ...(layer.lineType !== undefined ? { lineType: layer.lineType } : {}),
      ...(layer.lineThickness !== undefined ? { lineThickness: layer.lineThickness } : {})
    };

    const { lineType: _oldType, lineThickness: _oldThickness, ...rest } = layer;
    const lineType = this.change.lineType === undefined ? layer.lineType : this.change.lineType === null ? undefined : this.change.lineType;
    const lineThickness = this.change.lineThickness === undefined ? layer.lineThickness : this.change.lineThickness === null ? undefined : this.change.lineThickness;
    const updated: CadLayer = { ...rest, ...(lineType !== undefined ? { lineType } : {}), ...(lineThickness !== undefined ? { lineThickness } : {}) };

    return { ...document, layers: document.layers.map((candidate) => (candidate.id === this.layerId ? updated : candidate)) };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      layers: document.layers.map((candidate) => {
        if (candidate.id !== this.layerId) {
          return candidate;
        }

        const { lineType: _type, lineThickness: _thickness, ...rest } = candidate;
        return { ...rest, ...this.previous };
      })
    };
  }
}

export class RenameLayerCommand implements CadCommand {
  readonly type = "RenameLayerCommand";
  readonly description = "Renames a layer.";
  private oldName: string = "";

  constructor(
    readonly layerId: string,
    readonly newName: string
  ) {}

  get id(): string {
    return `cmd_rename_layer_${this.layerId}`;
  }

  execute(document: CadDocument): CadDocument {
    const layer = document.layers.find((l) => l.id === this.layerId);
    if (layer) {
      this.oldName = layer.name;
    }

    return {
      ...document,
      layers: document.layers.map((l) =>
        l.id === this.layerId ? { ...l, name: this.newName } : l
      )
    };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      layers: document.layers.map((l) =>
        l.id === this.layerId ? { ...l, name: this.oldName } : l
      )
    };
  }
}

export class DeleteLayerCommand implements CadCommand {
  readonly type = "DeleteLayerCommand";
  readonly description = "Deletes a layer.";
  private deletedLayer: CadLayer | undefined;
  private previousActiveLayerId: string = "layer_0";
  private entitiesMovedToLayer0: ReadonlyArray<string> = [];
  // Inserções cujos atributos estavam ajustados para a camada excluída (o undo devolve o ajuste).
  private attributeOwners = new Map<string, CadEntity>();

  constructor(readonly layerId: string) {}

  get id(): string {
    return `cmd_delete_layer_${this.layerId}`;
  }

  execute(document: CadDocument): CadDocument {
    if (this.layerId === "layer_0") {
      return document; // O comando preserva a camada base layer_0.
    }

    this.deletedLayer = document.layers.find((l) => l.id === this.layerId);
    if (!this.deletedLayer) return document;

    this.previousActiveLayerId = document.activeLayerId;
    const newActiveLayerId = document.activeLayerId === this.layerId ? "layer_0" : document.activeLayerId;

    const entitiesToMove = document.entities.filter((e) => e.layerId === this.layerId);
    this.entitiesMovedToLayer0 = entitiesToMove.map((e) => e.id);
    const movedIds = new Set(this.entitiesMovedToLayer0);
    this.attributeOwners = new Map();

    return {
      ...document,
      activeLayerId: newActiveLayerId,
      layers: document.layers.filter((l) => l.id !== this.layerId),
      entities: document.entities.map((e) => {
        const moved = movedIds.has(e.id) ? { ...e, layerId: "layer_0" } : e;
        const cleaned = e.type === "block" ? withoutAttributeLayer(moved as BlockReferenceEntity, this.layerId) : moved;
        if (cleaned !== moved) this.attributeOwners.set(e.id, e);
        return cleaned;
      })
    };
  }

  undo(document: CadDocument): CadDocument {
    if (!this.deletedLayer) return document;

    const movedIds = new Set(this.entitiesMovedToLayer0);

    return {
      ...document,
      activeLayerId: this.previousActiveLayerId,
      layers: [...document.layers, this.deletedLayer].sort((a, b) => a.order - b.order),
      entities: document.entities.map((e) =>
        this.attributeOwners.get(e.id) ?? (movedIds.has(e.id) ? { ...e, layerId: this.layerId } : e)
      )
    };
  }
}

// Remove dos atributos da inserção o ajuste de camada igual a layerId (devolve a mesma referência quando não há).
function withoutAttributeLayer(reference: BlockReferenceEntity, layerId: string): BlockReferenceEntity {
  const attributes = Object.entries(reference.attributes ?? {});

  if (!attributes.some(([, value]) => value.layerId === layerId)) {
    return reference;
  }

  return {
    ...reference,
    attributes: Object.fromEntries(attributes.map(([tag, value]) => {
      if (value.layerId !== layerId) return [tag, value];
      const { layerId: _layerId, ...rest } = value;
      return [tag, rest];
    }))
  };
}

export class ChangeLayerColorCommand implements CadCommand {
  readonly type = "ChangeLayerColorCommand";
  readonly description = "Changes a layer's color.";
  private oldColor: string = "";

  constructor(
    readonly layerId: string,
    readonly newColor: string
  ) {}

  get id(): string {
    return `cmd_change_color_layer_${this.layerId}`;
  }

  execute(document: CadDocument): CadDocument {
    const layer = document.layers.find((l) => l.id === this.layerId);
    if (layer) {
      this.oldColor = layer.color;
    }

    return {
      ...document,
      layers: document.layers.map((l) =>
        l.id === this.layerId ? { ...l, color: this.newColor } : l
      )
    };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      layers: document.layers.map((l) =>
        l.id === this.layerId ? { ...l, color: this.oldColor } : l
      )
    };
  }
}

export class ToggleLayerVisibilityCommand implements CadCommand {
  readonly type = "ToggleLayerVisibilityCommand";
  readonly description = "Toggles layer visibility.";

  constructor(
    readonly layerId: string,
    readonly visible: boolean
  ) {}

  get id(): string {
    return `cmd_toggle_vis_layer_${this.layerId}`;
  }

  execute(document: CadDocument): CadDocument {
    return {
      ...document,
      layers: document.layers.map((l) =>
        l.id === this.layerId ? { ...l, visible: this.visible } : l
      )
    };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      layers: document.layers.map((l) =>
        l.id === this.layerId ? { ...l, visible: !this.visible } : l
      )
    };
  }
}

export class ToggleLayerLockCommand implements CadCommand {
  readonly type = "ToggleLayerLockCommand";
  readonly description = "Toggles layer lock state.";

  constructor(
    readonly layerId: string,
    readonly locked: boolean
  ) {}

  get id(): string {
    return `cmd_toggle_lock_layer_${this.layerId}`;
  }

  execute(document: CadDocument): CadDocument {
    return {
      ...document,
      layers: document.layers.map((l) =>
        l.id === this.layerId ? { ...l, locked: this.locked } : l
      )
    };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      layers: document.layers.map((l) =>
        l.id === this.layerId ? { ...l, locked: !this.locked } : l
      )
    };
  }
}

export class SetActiveLayerCommand implements CadCommand {
  readonly type = "SetActiveLayerCommand";
  readonly description = "Sets the active layer.";
  private previousActiveLayerId: string = "layer_0";

  constructor(readonly layerId: string) {}

  get id(): string {
    return `cmd_set_active_layer_${this.layerId}`;
  }

  execute(document: CadDocument): CadDocument {
    if (!document.layers.find((l) => l.id === this.layerId)) return document;
    
    this.previousActiveLayerId = document.activeLayerId;
    return {
      ...document,
      activeLayerId: this.layerId
    };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      activeLayerId: this.previousActiveLayerId
    };
  }
}

export class AddMultipleEntitiesCommand implements CadCommand {
  readonly id: string;
  readonly type = "AddMultipleEntitiesCommand";
  readonly description = "Adds multiple CAD entities in batch.";
  private addedEntityIds: ReadonlyArray<string>;

  constructor(readonly entities: ReadonlyArray<CadEntity>) {
    this.id = `cmd_add_multiple_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    this.addedEntityIds = entities.map((e) => e.id);
  }

  execute(document: CadDocument): CadDocument {
    // TODO: O modelo pode migrar esta clonagem para estrutura persistente se exigir imutabilidade profunda.
    // A evolução futura pode usar B-Tree ou mutabilidade interna controlada por flag.
    return {
      ...document,
      entities: document.entities.concat(this.entities)
    };
  }

  undo(document: CadDocument): CadDocument {
    const idsToRemove = new Set(this.addedEntityIds);
    return {
      ...document,
      entities: document.entities.filter((entity) => !idsToRemove.has(entity.id))
    };
  }
}

/**
 * Represents a command that updates the properties of a single entity.
 * It manages the original state to allow for undo operations.
 */
export class UpdateEntityCommand implements CadCommand {
  readonly type = "UpdateEntityCommand";
  readonly description = "Updates properties of an entity.";
  private oldEntity: CadEntity | undefined;

  constructor(
    readonly entityId: string,
    readonly patch: Partial<CadEntity>
  ) {}

  get id(): string {
    return `cmd_update_entity_${this.entityId}_${Date.now()}`;
  }

  /**
   * Executes the command, returning a new document state with the updated entity.
   */
  execute(document: CadDocument): CadDocument {
    const entityIndex = document.entities.findIndex((e) => e.id === this.entityId);
    if (entityIndex === -1) return document;

    this.oldEntity = document.entities[entityIndex];
    const newEntity = { ...this.oldEntity, ...this.patch } as CadEntity;

    const newEntities = [...document.entities];
    newEntities[entityIndex] = newEntity;

    return {
      ...document,
      entities: newEntities
    };
  }

  /**
   * Reverts the command, restoring the entity's previous properties.
   */
  undo(document: CadDocument): CadDocument {
    if (!this.oldEntity) return document;

    const entityIndex = document.entities.findIndex((e) => e.id === this.entityId);
    if (entityIndex === -1) return document;

    const newEntities = [...document.entities];
    newEntities[entityIndex] = this.oldEntity;

    return {
      ...document,
      entities: newEntities
    };
  }
}

export class UpdateEntitiesBatchCommand implements CadCommand {
  readonly type = "UpdateEntitiesBatchCommand";
  readonly description = "Updates properties of multiple entities in batch.";
  private oldEntities = new Map<string, CadEntity>();

  constructor(
    readonly entityIds: ReadonlyArray<string>,
    readonly patch: Partial<CadEntity>
  ) {}

  get id(): string {
    return `cmd_update_batch_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    const idsToUpdate = new Set(this.entityIds);
    let changed = false;

    const newEntities = document.entities.map((entity) => {
      if (idsToUpdate.has(entity.id)) {
        this.oldEntities.set(entity.id, entity);
        changed = true;
        return { ...entity, ...this.patch } as CadEntity;
      }
      return entity;
    });

    if (!changed) return document;

    return {
      ...document,
      entities: newEntities
    };
  }

  undo(document: CadDocument): CadDocument {
    if (this.oldEntities.size === 0) return document;

    const newEntities = document.entities.map((entity) => {
      const oldEntity = this.oldEntities.get(entity.id);
      return oldEntity ? oldEntity : entity;
    });

    return {
      ...document,
      entities: newEntities
    };
  }
}

export class TrimLineCommand implements CadCommand {
  readonly type = "TrimLineCommand";
  readonly description = "Trims a line by replacing it with remaining segments.";
  private originalIndex = -1;

  constructor(
    readonly originalEntity: LineEntity,
    readonly resultEntities: ReadonlyArray<LineEntity>
  ) {}

  get id(): string {
    return `cmd_trim_line_${this.originalEntity.id}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    // O comando substitui a linha original pelos segmentos restantes em uma única troca imutável.
    const entityIndex = document.entities.findIndex((entity) => entity.id === this.originalEntity.id);

    if (entityIndex === -1) {
      return document;
    }

    this.originalIndex = entityIndex;

    return {
      ...document,
      entities: [
        ...document.entities.slice(0, entityIndex),
        ...this.resultEntities,
        ...document.entities.slice(entityIndex + 1)
      ]
    };
  }

  undo(document: CadDocument): CadDocument {
    // O undo remove os segmentos criados e reinsere a entidade original na posição anterior.
    const resultIds = new Set(this.resultEntities.map((entity) => entity.id));
    const entitiesWithoutTrimResult = document.entities.filter((entity) => !resultIds.has(entity.id));
    const insertionIndex = clampEntityIndex(this.originalIndex, entitiesWithoutTrimResult.length);

    return {
      ...document,
      entities: [
        ...entitiesWithoutTrimResult.slice(0, insertionIndex),
        this.originalEntity,
        ...entitiesWithoutTrimResult.slice(insertionIndex)
      ]
    };
  }
}

export class ExtendLineCommand implements CadCommand {
  readonly type = "ExtendLineCommand";
  readonly description = "Extends a line to a boundary.";

  constructor(
    readonly originalEntity: LineEntity,
    readonly updatedEntity: LineEntity,
    readonly endpoint: "start" | "end",
    readonly boundaryEntityId?: string
  ) {}

  get id(): string {
    return `cmd_extend_line_${this.originalEntity.id}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    // O comando mantém o mesmo ID para preservar seleção, snap, propriedades e serialização.
    return replaceLineEntity(document, this.originalEntity.id, this.updatedEntity);
  }

  undo(document: CadDocument): CadDocument {
    // O undo restaura exatamente a geometria original antes da extensão.
    return replaceLineEntity(document, this.originalEntity.id, this.originalEntity);
  }
}

/**
 * Substitui uma entidade por zero ou mais entidades na mesma posição da lista (Trim/Extend de curvas,
 * que transformam um círculo em arco, dividem um arco em dois, etc.). O undo restaura o original.
 */
export class ReplaceEntityCommand implements CadCommand {
  readonly type = "ReplaceEntityCommand";
  private originalIndex = -1;

  constructor(
    readonly originalEntity: CadEntity,
    readonly resultEntities: ReadonlyArray<CadEntity>,
    readonly description = "Replaces an entity with edited entities."
  ) {}

  get id(): string {
    return `cmd_replace_${this.originalEntity.id}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    const entityIndex = document.entities.findIndex((entity) => entity.id === this.originalEntity.id);

    if (entityIndex === -1) {
      return document;
    }

    this.originalIndex = entityIndex;

    return {
      ...document,
      entities: [
        ...document.entities.slice(0, entityIndex),
        ...this.resultEntities,
        ...document.entities.slice(entityIndex + 1)
      ]
    };
  }

  undo(document: CadDocument): CadDocument {
    const resultIds = new Set(this.resultEntities.map((entity) => entity.id));
    const remaining = document.entities.filter((entity) => !resultIds.has(entity.id));
    const insertionIndex = clampEntityIndex(this.originalIndex, remaining.length);

    return {
      ...document,
      entities: [...remaining.slice(0, insertionIndex), this.originalEntity, ...remaining.slice(insertionIndex)]
    };
  }
}

/**
 * Substitui várias entidades pelas versões editadas, com os mesmos ids e na mesma posição da lista
 * (edições por grip em Move/Rotate/Scale/Mirror). Uma única passada O(n) no execute e no undo, que
 * restaura exatamente as entidades originais (sem aplicar a transformação inversa).
 */
export class ReplaceEntitiesCommand implements CadCommand {
  readonly type = "ReplaceEntitiesCommand";
  private readonly updatedById: ReadonlyMap<EntityId, CadEntity>;
  private readonly originalById: ReadonlyMap<EntityId, CadEntity>;

  constructor(
    readonly originalEntities: ReadonlyArray<CadEntity>,
    readonly updatedEntities: ReadonlyArray<CadEntity>,
    readonly description = "Replaces entities with edited versions."
  ) {
    this.updatedById = new Map(updatedEntities.map((entity) => [entity.id, entity]));
    this.originalById = new Map(originalEntities.map((entity) => [entity.id, entity]));
  }

  get id(): string {
    return `cmd_replace_entities_${this.updatedEntities.length}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    return { ...document, entities: document.entities.map((entity) => this.updatedById.get(entity.id) ?? entity) };
  }

  undo(document: CadDocument): CadDocument {
    return { ...document, entities: document.entities.map((entity) => this.originalById.get(entity.id) ?? entity) };
  }
}

/**
 * Executa vários comandos como uma única operação de histórico: execute em ordem, undo na ordem inversa.
 */
export class CompositeCommand implements CadCommand {
  readonly type = "CompositeCommand";

  constructor(
    readonly commands: ReadonlyArray<CadCommand>,
    readonly description = "Applies several edits as one operation."
  ) {}

  get id(): string {
    return `cmd_composite_${this.commands.map((command) => command.type).join("_")}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    return this.commands.reduce((current, command) => command.execute(current), document);
  }

  undo(document: CadDocument): CadDocument {
    return [...this.commands].reverse().reduce((current, command) => command.undo(current), document);
  }
}

export class FilletLineLineCommand implements CadCommand {
  readonly type = "FilletLineLineCommand";
  readonly description = "Creates a tangent arc between two lines.";

  constructor(
    readonly originalLine1: LineEntity,
    readonly originalLine2: LineEntity,
    readonly updatedLine1: LineEntity,
    readonly updatedLine2: LineEntity,
    readonly arcEntity: ArcEntity
  ) {}

  get id(): string {
    return `cmd_fillet_line_line_${this.originalLine1.id}_${this.originalLine2.id}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    // O comando atualiza as duas linhas e insere o arco real em uma unica transacao.
    const hasArc = document.entities.some((entity) => entity.id === this.arcEntity.id);

    return {
      ...document,
      entities: [
        ...document.entities.map((entity) => {
          if (entity.id === this.originalLine1.id) {
            return this.updatedLine1;
          }

          if (entity.id === this.originalLine2.id) {
            return this.updatedLine2;
          }

          return entity;
        }),
        ...(hasArc ? [] : [this.arcEntity])
      ]
    };
  }

  undo(document: CadDocument): CadDocument {
    // O undo restaura exatamente as linhas originais e remove o arco criado.
    return {
      ...document,
      entities: document.entities
        .filter((entity) => entity.id !== this.arcEntity.id)
        .map((entity) => {
          if (entity.id === this.originalLine1.id) {
            return this.originalLine1;
          }

          if (entity.id === this.originalLine2.id) {
            return this.originalLine2;
          }

          return entity;
        })
    };
  }
}

// O ExplodeEntitiesCommand quebra entidades compostas (rectangle, polyline) em entidades primitivas
// preservando layer/style. As entidades originais sao removidas no execute e restauradas no undo.
export type ExplodeEntityPair = Readonly<{
  originalEntity: CadEntity;
  resultEntities: ReadonlyArray<CadEntity>;
}>;

export class ExplodeEntitiesCommand implements CadCommand {
  readonly type = "ExplodeEntitiesCommand";
  readonly description = "Explodes composite entities into primitive segments.";
  private readonly originalIds: ReadonlySet<string>;
  private readonly resultIds: ReadonlySet<string>;

  constructor(readonly explosions: ReadonlyArray<ExplodeEntityPair>) {
    // O agente cacheia os ids para tornar execute/undo O(n) em vez de O(n*m).
    this.originalIds = new Set(explosions.map((pair) => pair.originalEntity.id));
    const collectedResultIds = new Set<string>();
    for (const pair of explosions) {
      for (const entity of pair.resultEntities) {
        collectedResultIds.add(entity.id);
      }
    }
    this.resultIds = collectedResultIds;
  }

  get id(): string {
    return `cmd_explode_entities_${this.explosions.length}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    // O execute remove as entidades originais e adiciona as resultantes em uma unica troca imutavel.
    if (this.explosions.length === 0) {
      return document;
    }

    const filtered = document.entities.filter((entity) => !this.originalIds.has(entity.id));
    const existingResultIds = new Set(filtered.map((entity) => entity.id));
    const resultsToInsert: CadEntity[] = [];

    for (const pair of this.explosions) {
      for (const entity of pair.resultEntities) {
        if (!existingResultIds.has(entity.id)) {
          resultsToInsert.push(entity);
          existingResultIds.add(entity.id);
        }
      }
    }

    return {
      ...document,
      entities: filtered.concat(resultsToInsert)
    };
  }

  undo(document: CadDocument): CadDocument {
    // O undo remove as resultantes e reinsere as originais preservadas pelo construtor.
    if (this.explosions.length === 0) {
      return document;
    }

    const withoutResults = document.entities.filter((entity) => !this.resultIds.has(entity.id));
    const existingIds = new Set(withoutResults.map((entity) => entity.id));
    const originalsToRestore: CadEntity[] = [];

    for (const pair of this.explosions) {
      if (!existingIds.has(pair.originalEntity.id)) {
        originalsToRestore.push(pair.originalEntity);
        existingIds.add(pair.originalEntity.id);
      }
    }

    return {
      ...document,
      entities: withoutResults.concat(originalsToRestore)
    };
  }
}

// O ArrayEntitiesCommand registra a criacao em lote de copias produzidas pela ferramenta Array Retangular.
// O comando insere as entidades pre-calculadas no execute e as remove no undo, sem alterar as entidades originais.
export class ArrayEntitiesCommand implements CadCommand {
  readonly type = "ArrayEntitiesCommand";
  readonly description = "Creates entities in a rectangular array.";
  private readonly createdEntityIds: ReadonlySet<string>;

  constructor(
    readonly sourceEntityIds: ReadonlyArray<EntityId>,
    readonly createdEntities: ReadonlyArray<CadEntity>
  ) {
    // O conjunto de ids facilita o filtro O(n) durante o undo, evitando varreduras lineares para cada entidade.
    this.createdEntityIds = new Set(createdEntities.map((entity) => entity.id));
  }

  get id(): string {
    // O identificador combina a quantidade de entidades originais com timestamp para diferenciar execucoes em sequencia.
    return `cmd_array_entities_${this.sourceEntityIds.length}_${this.createdEntities.length}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    // O execute insere todas as entidades clonadas em uma unica troca imutavel, evitando varios commands.
    if (this.createdEntities.length === 0) {
      return document;
    }

    const existingIds = new Set(document.entities.map((entity) => entity.id));
    const entitiesToInsert = this.createdEntities.filter((entity) => !existingIds.has(entity.id));

    if (entitiesToInsert.length === 0) {
      return document;
    }

    return {
      ...document,
      entities: document.entities.concat(entitiesToInsert)
    };
  }

  undo(document: CadDocument): CadDocument {
    // O undo remove apenas as entidades criadas pelo array preservando o restante do documento.
    if (this.createdEntityIds.size === 0) {
      return document;
    }

    return {
      ...document,
      entities: document.entities.filter((entity) => !this.createdEntityIds.has(entity.id))
    };
  }
}

// O ChamferLineLineCommand registra a operacao de chanfro entre duas linhas e oferece Undo/Redo coerente.
// O comando guarda o estado original e o estado atualizado das duas linhas, alem da linha de chanfro criada.
export class ChamferLineLineCommand implements CadCommand {
  readonly type = "ChamferLineLineCommand";
  readonly description = "Creates a chamfer line between two lines.";

  constructor(
    readonly originalLine1: LineEntity,
    readonly originalLine2: LineEntity,
    readonly updatedLine1: LineEntity,
    readonly updatedLine2: LineEntity,
    readonly chamferLine: LineEntity
  ) {}

  get id(): string {
    // O identificador combina os ids das linhas e o timestamp para diferenciar execucoes em sequencia.
    return `cmd_chamfer_line_line_${this.originalLine1.id}_${this.originalLine2.id}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    // O comando ajusta as duas linhas selecionadas e insere a linha de chanfro em uma unica transacao.
    // O Redo reaplica esta mesma logica e a checagem de duplicidade evita inserir o chanfro duas vezes.
    const hasChamfer = document.entities.some((entity) => entity.id === this.chamferLine.id);

    return {
      ...document,
      entities: [
        ...document.entities.map((entity) => {
          if (entity.id === this.originalLine1.id) {
            return this.updatedLine1;
          }

          if (entity.id === this.originalLine2.id) {
            return this.updatedLine2;
          }

          return entity;
        }),
        ...(hasChamfer ? [] : [this.chamferLine])
      ]
    };
  }

  undo(document: CadDocument): CadDocument {
    // O undo restaura exatamente as linhas originais e remove a linha de chanfro criada.
    return {
      ...document,
      entities: document.entities
        .filter((entity) => entity.id !== this.chamferLine.id)
        .map((entity) => {
          if (entity.id === this.originalLine1.id) {
            return this.originalLine1;
          }

          if (entity.id === this.originalLine2.id) {
            return this.originalLine2;
          }

          return entity;
        })
    };
  }
}

export class FilletCornerCommand implements CadCommand {
  readonly type = "FilletCornerCommand";
  readonly description = "Fillets a corner of a rectangle or polyline.";
  private readonly createdIds: ReadonlySet<string>;

  constructor(
    readonly originalEntity: CadEntity,
    readonly createdEntities: ReadonlyArray<CadEntity>
  ) {
    this.createdIds = new Set(createdEntities.map((e) => e.id));
  }

  get id(): string {
    return `cmd_fillet_corner_${this.originalEntity.id}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    const filtered = document.entities.filter((e) => e.id !== this.originalEntity.id);
    const existingIds = new Set(filtered.map((e) => e.id));
    const toInsert = this.createdEntities.filter((e) => !existingIds.has(e.id));

    return { ...document, entities: filtered.concat(toInsert) };
  }

  undo(document: CadDocument): CadDocument {
    const filtered = document.entities.filter((e) => !this.createdIds.has(e.id));

    return { ...document, entities: filtered.concat([this.originalEntity]) };
  }
}

export class ChamferCornerCommand implements CadCommand {
  readonly type = "ChamferCornerCommand";
  readonly description = "Chamfers a corner of a rectangle or polyline.";
  private readonly createdIds: ReadonlySet<string>;

  constructor(
    readonly originalEntity: CadEntity,
    readonly createdEntities: ReadonlyArray<CadEntity>
  ) {
    this.createdIds = new Set(createdEntities.map((e) => e.id));
  }

  get id(): string {
    return `cmd_chamfer_corner_${this.originalEntity.id}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    const filtered = document.entities.filter((e) => e.id !== this.originalEntity.id);
    const existingIds = new Set(filtered.map((e) => e.id));
    const toInsert = this.createdEntities.filter((e) => !existingIds.has(e.id));

    return { ...document, entities: filtered.concat(toInsert) };
  }

  undo(document: CadDocument): CadDocument {
    const filtered = document.entities.filter((e) => !this.createdIds.has(e.id));

    return { ...document, entities: filtered.concat([this.originalEntity]) };
  }
}

function moveEntities(
  document: CadDocument,
  entityIds: ReadonlyArray<EntityId>,
  displacement: Point2D
): CadDocument {
  const selectedIds = new Set(entityIds);

  return {
    ...document,
    entities: document.entities.map((entity) =>
      selectedIds.has(entity.id) ? moveEntity(entity, displacement) : entity
    )
  };
}

export function moveEntity(entity: CadEntity, displacement: Point2D): CadEntity {
  if (entity.type === "block") {
    return { ...entity, position: addVector(entity.position, displacement) };
  }

  if (entity.type === "line") {
    return {
      ...entity,
      start: addVector(entity.start, displacement),
      end: addVector(entity.end, displacement)
    };
  }

  if (entity.type === "rectangle") {
    return {
      ...entity,
      x: entity.x + displacement.x,
      y: entity.y + displacement.y
    };
  }

  if (entity.type === "circle") {
    return {
      ...entity,
      center: addVector(entity.center, displacement)
    };
  }

  if (entity.type === "arc") {
    return {
      ...entity,
      center: addVector(entity.center, displacement)
    };
  }

  if (entity.type === "ellipse") {
    // O move desloca o centro da elipse; os semi-eixos e a rotação não mudam.
    return {
      ...entity,
      center: addVector(entity.center, displacement)
    };
  }

  if (entity.type === "polyline") {
    // O move desloca todos os vertices preservando closed e demais atributos da polyline.
    return {
      ...entity,
      points: entity.points.map((point) => addVector(point, displacement))
    };
  }

  if (entity.type === "dimension") {
    // O move desloca a cota inteira: todos os pontos da definição andam pelo mesmo vetor.
    return moveDimensionEntity(entity, displacement);
  }

  if (entity.type === "spline") {
    return transformSpline(entity, (point) => addVector(point, displacement));
  }

  if (entity.type === "point") {
    return { ...entity, position: addVector(entity.position, displacement) };
  }

  if (entity.type === "text") {
    // O move desloca o ponto de inserção; altura, rotação e alinhamentos não mudam.
    return { ...entity, position: addVector(entity.position, displacement) };
  }

  if (entity.type === "hatch") {
    return moveHatch(entity, displacement);
  }

  if (entity.type === "viewport") {
    return moveViewport(entity, displacement);
  }

  if (entity.type === "image") {
    return moveImage(entity, displacement);
  }

  if (entity.type === "annotation") {
    return moveAnnotation(entity, displacement);
  }

  return entity;
}

/**
 * Translada uma cota como um todo, somando o deslocamento a cada ponto da definição.
 * O valor medido e o estilo permanecem, pois a distância entre os pontos não muda.
 */
function moveDimensionEntity(entity: DimensionEntity, displacement: Point2D): DimensionEntity {
  const definition = entity.definition;

  if (entity.dimensionType === "linear" || entity.dimensionType === "aligned") {
    const def = definition as LinearDimensionDef | AlignedDimensionDef;
    return {
      ...entity,
      definition: {
        ...def,
        firstPoint: addVector(def.firstPoint, displacement),
        secondPoint: addVector(def.secondPoint, displacement),
        dimensionLinePoint: addVector(def.dimensionLinePoint, displacement)
      }
    };
  }

  if (entity.dimensionType === "radius" || entity.dimensionType === "diameter") {
    const def = definition as RadiusDimensionDef | DiameterDimensionDef;
    return {
      ...entity,
      definition: {
        ...def,
        center: addVector(def.center, displacement),
        leaderEndPoint: addVector(def.leaderEndPoint, displacement)
      }
    };
  }

  // Cota angular: vértice, os dois pontos das linhas e o ponto do arco acompanham o deslocamento.
  const def = definition as AngularDimensionDef;
  return {
    ...entity,
    definition: {
      ...def,
      vertex: addVector(def.vertex, displacement),
      firstPoint: addVector(def.firstPoint, displacement),
      secondPoint: addVector(def.secondPoint, displacement),
      arcPoint: addVector(def.arcPoint, displacement)
    }
  };
}

function rotateEntities(
  document: CadDocument,
  entityIds: ReadonlyArray<EntityId>,
  pivot: Point2D,
  angleRadians: number
): CadDocument {
  const selectedIds = new Set(entityIds);

  return {
    ...document,
    entities: document.entities.map((entity) =>
      selectedIds.has(entity.id) ? rotateEntity(entity, pivot, angleRadians) : entity
    )
  };
}

export function rotateEntity(entity: CadEntity, pivot: Point2D, angleRadians: number): CadEntity {
  if (entity.type === "block") {
    // O ponto base acompanha a rotação em torno do pivô e a referência gira junto.
    return {
      ...entity,
      position: transformPoint(entity.position, rotationMatrix(angleRadians, pivot)),
      rotation: (entity.rotation ?? 0) + angleRadians
    };
  }

  if (entity.type === "line") {
    const matrix = rotationMatrix(angleRadians, pivot);
    return {
      ...entity,
      start: transformPoint(entity.start, matrix),
      end: transformPoint(entity.end, matrix)
    };
  }

  if (entity.type === "rectangle") {
    // A rotação de retângulo aplica o pivô ao ponto base e soma o ângulo interno.
    const matrix = rotationMatrix(angleRadians, pivot);
    const origin = transformPoint({ x: entity.x, y: entity.y }, matrix);
    return {
      ...entity,
      x: origin.x,
      y: origin.y,
      rotation: (entity.rotation || 0) + angleRadians
    };
  }

  if (entity.type === "circle") {
    const matrix = rotationMatrix(angleRadians, pivot);
    return {
      ...entity,
      center: transformPoint(entity.center, matrix)
    };
  }

  if (entity.type === "arc") {
    const matrix = rotationMatrix(angleRadians, pivot);
    return {
      ...entity,
      center: transformPoint(entity.center, matrix),
      startAngle: entity.startAngle + angleRadians,
      endAngle: entity.endAngle + angleRadians
    };
  }

  if (entity.type === "ellipse") {
    // O rotate move o centro pelo pivô e soma o ângulo à rotação dos eixos.
    const matrix = rotationMatrix(angleRadians, pivot);
    return {
      ...entity,
      center: transformPoint(entity.center, matrix),
      rotation: entity.rotation + angleRadians
    };
  }

  if (entity.type === "polyline") {
    // O rotate aplica a matriz a cada vertice, preservando o atributo closed.
    const matrix = rotationMatrix(angleRadians, pivot);
    return {
      ...entity,
      points: entity.points.map((point) => transformPoint(point, matrix))
    };
  }

  if (entity.type === "spline") {
    const matrix = rotationMatrix(angleRadians, pivot);
    return transformSpline(entity, (point) => transformPoint(point, matrix));
  }

  if (entity.type === "hatch") {
    return rotateHatch(entity, rotationMatrix(angleRadians, pivot), angleRadians);
  }

  if (entity.type === "viewport") {
    return rotateViewport(entity, pivot, angleRadians);
  }

  if (entity.type === "image") {
    const rotation = rotationMatrix(angleRadians, pivot);
    return transformImage(entity, (point) => transformPoint(point, rotation));
  }

  if (entity.type === "annotation") {
    const matrix = rotationMatrix(angleRadians, pivot);
    return transformAnnotation(entity, (point) => transformPoint(point, matrix), { keepTextOffset: true });
  }

  if (entity.type === "point") {
    return { ...entity, position: transformPoint(entity.position, rotationMatrix(angleRadians, pivot)) };
  }

  if (entity.type === "text") {
    // O rotate gira o ponto de inserção pelo pivô e soma o ângulo à linha de base.
    const matrix = rotationMatrix(angleRadians, pivot);
    return {
      ...entity,
      position: transformPoint(entity.position, matrix),
      rotation: (entity.rotation ?? 0) + angleRadians
    };
  }

  return entity;
}

function scaleEntities(
  document: CadDocument,
  entityIds: ReadonlyArray<EntityId>,
  pivot: Point2D,
  factor: number
): CadDocument {
  const selectedIds = new Set(entityIds);

  return {
    ...document,
    entities: document.entities.map((entity) =>
      selectedIds.has(entity.id) ? scaleEntity(entity, pivot, factor) : entity
    )
  };
}

export function scaleEntity(entity: CadEntity, pivot: Point2D, factor: number): CadEntity {
  assertPositiveScaleFactor(factor);

  const matrix = scaleMatrix(factor, factor, pivot);

  if (entity.type === "block") {
    return {
      ...entity,
      position: transformPoint(entity.position, matrix),
      scaleX: (entity.scaleX ?? 1) * factor,
      scaleY: (entity.scaleY ?? 1) * factor
    };
  }

  if (entity.type === "line") {
    return {
      ...entity,
      start: transformPoint(entity.start, matrix),
      end: transformPoint(entity.end, matrix)
    };
  }

  if (entity.type === "rectangle") {
    const origin = transformPoint({ x: entity.x, y: entity.y }, matrix);

    return {
      ...entity,
      x: origin.x,
      y: origin.y,
      width: entity.width * factor,
      height: entity.height * factor
    };
  }

  if (entity.type === "circle") {
    return {
      ...entity,
      center: transformPoint(entity.center, matrix),
      radius: entity.radius * factor
    };
  }

  if (entity.type === "arc") {
    return {
      ...entity,
      center: transformPoint(entity.center, matrix),
      radius: entity.radius * factor
    };
  }

  if (entity.type === "ellipse") {
    // O scale uniforme move o centro e multiplica os dois semi-eixos pelo fator.
    return {
      ...entity,
      center: transformPoint(entity.center, matrix),
      radiusX: entity.radiusX * factor,
      radiusY: entity.radiusY * factor
    };
  }

  if (entity.type === "polyline") {
    // O scale aplica a matriz uniforme a cada vertice mantendo o atributo closed.
    return {
      ...entity,
      points: entity.points.map((point) => transformPoint(point, matrix))
    };
  }

  if (entity.type === "spline") {
    return transformSpline(entity, (point) => transformPoint(point, matrix));
  }

  if (entity.type === "hatch") {
    return scaleHatch(entity, matrix, factor);
  }

  if (entity.type === "viewport") {
    return scaleViewport(entity, pivot, factor);
  }

  if (entity.type === "image") {
    return transformImage(entity, (point) => transformPoint(point, matrix));
  }

  if (entity.type === "annotation") {
    return transformAnnotation(entity, (point) => transformPoint(point, matrix), { scale: factor });
  }

  if (entity.type === "point") {
    // O ponto só muda de lugar; o rótulo acompanha a escala (altura própria, quando definida).
    return {
      ...entity,
      position: transformPoint(entity.position, matrix),
      ...(entity.labelHeight !== undefined ? { labelHeight: entity.labelHeight * Math.abs(factor) } : {})
    };
  }

  if (entity.type === "text") {
    // O scale move o ponto de inserção e multiplica a altura; a rotação se mantém.
    return {
      ...entity,
      position: transformPoint(entity.position, matrix),
      height: entity.height * factor
    };
  }

  return entity;
}

function assertPositiveScaleFactor(factor: number): void {
  if (factor <= 0 || !Number.isFinite(factor)) {
    throw new Error("Scale factor must be greater than zero.");
  }
}

/**
 * A função espelha uma entidade em torno da reta que passa por axisStart e axisEnd.
 * A reflexão inverte a orientação, por isso o arco troca o sentido e o retângulo é
 * reconstruído a partir de um canto refletido para permanecer um retângulo válido.
 * Cotas ainda não são espelhadas nesta fase e a função devolve null para elas.
 */
export function mirrorEntity(entity: CadEntity, axisStart: Point2D, axisEnd: Point2D): CadEntity | null {
  const matrix = reflectionMatrix(axisStart, axisEnd);
  const axisAngle = Math.atan2(axisEnd.y - axisStart.y, axisEnd.x - axisStart.x);

  if (entity.type === "block") {
    // Reflexão × (rotação · escalas) é sempre decomponível: o espelho vira rotação e sinal na escala Y.
    return mirrorBlockReference(entity, matrix);
  }

  if (entity.type === "line") {
    return {
      ...entity,
      start: transformPoint(entity.start, matrix),
      end: transformPoint(entity.end, matrix)
    };
  }

  if (entity.type === "circle") {
    return {
      ...entity,
      center: transformPoint(entity.center, matrix)
    };
  }

  if (entity.type === "arc") {
    // O espelhamento reflete o centro, reflete os ângulos das extremidades e inverte o sentido do arco.
    return {
      ...entity,
      center: transformPoint(entity.center, matrix),
      startAngle: reflectAngleAcrossAxis(entity.startAngle, axisAngle),
      endAngle: reflectAngleAcrossAxis(entity.endAngle, axisAngle),
      clockwise: !entity.clockwise
    };
  }

  if (entity.type === "ellipse") {
    // O espelhamento reflete o centro e o ângulo do eixo maior; os semi-eixos não mudam.
    // Para um arco, a reflexão inverte a orientação paramétrica: os ângulos são negados e trocados,
    // preservando a mesma porção varrida.
    const mirrored: EllipseEntity = {
      ...entity,
      center: transformPoint(entity.center, matrix),
      rotation: reflectAngleAcrossAxis(entity.rotation, axisAngle)
    };

    if (entity.startAngle !== undefined && entity.endAngle !== undefined) {
      return { ...mirrored, startAngle: -entity.endAngle, endAngle: -entity.startAngle };
    }

    return mirrored;
  }

  if (entity.type === "polyline") {
    return {
      ...entity,
      points: entity.points.map((point) => transformPoint(point, matrix))
    };
  }

  if (entity.type === "point") {
    return { ...entity, position: transformPoint(entity.position, matrix) };
  }

  if (entity.type === "text") {
    return mirrorTextEntity(entity, transformPoint(entity.position, matrix), axisAngle);
  }

  if (entity.type === "hatch") {
    return mirrorHatch(entity, matrix);
  }

  if (entity.type === "viewport") {
    return mirrorViewport(entity, matrix);
  }

  if (entity.type === "image") {
    // Espelhar uma imagem a espelha de verdade (o determinante dos vetores muda de sinal).
    return transformImage(entity, (point) => transformPoint(point, matrix));
  }

  if (entity.type === "annotation") {
    return transformAnnotation(entity, (point) => transformPoint(point, matrix));
  }

  if (entity.type === "spline") {
    // Béziers são fechadas sob transformações afins: basta refletir os pontos de controle e de ajuste.
    return transformSpline(entity, (point) => transformPoint(point, matrix));
  }

  if (entity.type === "rectangle") {
    // A reflexão inverte a orientação, então o retângulo é reconstruído usando o canto oposto
    // (base + largura) como nova base, o que mantém largura e altura positivas e a forma refletida correta.
    const rotation = entity.rotation ?? 0;
    const widthCorner = {
      x: entity.x + Math.cos(rotation) * entity.width,
      y: entity.y + Math.sin(rotation) * entity.width
    };
    const reflectedBase = transformPoint(widthCorner, matrix);
    const reflectedOrigin = transformPoint({ x: entity.x, y: entity.y }, matrix);
    const nextRotation = Math.atan2(
      reflectedOrigin.y - reflectedBase.y,
      reflectedOrigin.x - reflectedBase.x
    );

    return {
      ...entity,
      x: reflectedBase.x,
      y: reflectedBase.y,
      rotation: nextRotation
    };
  }

  return null;
}

// Aplica uma transformação de pontos à spline (pontos de controle e, se houver, de ajuste).
function transformSpline(entity: SplineEntity, map: (point: Point2D) => Point2D): SplineEntity {
  return {
    ...entity,
    controlPoints: entity.controlPoints.map(map),
    ...(entity.fitPoints !== undefined ? { fitPoints: entity.fitPoints.map(map) } : {})
  };
}

/**
 * Espelha o texto mantendo-o legível (como MIRRTEXT = 0 do AutoCAD): o ponto de inserção é refletido
 * e a linha de base segue a direção refletida; como a reflexão inverteria as letras, escolhe-se entre a
 * direção refletida e a oposta aquela que continua sendo lida da esquerda para a direita.
 */
function mirrorTextEntity(entity: TextEntity, position: Point2D, axisAngle: number): TextEntity {
  const reflected = reflectAngleAcrossAxis(entity.rotation ?? 0, axisAngle);
  const readable = Math.cos(reflected) < -1e-9 ? reflected + Math.PI : reflected;
  const normalized = Math.atan2(Math.sin(readable), Math.cos(readable));

  return {
    ...entity,
    position,
    rotation: Math.abs(normalized) < 1e-12 ? 0 : normalized
  };
}

/**
 * A função estica uma entidade movendo por um deslocamento apenas os pontos que estão dentro
 * da janela de seleção. Linhas e polylines esticam por vértice; círculo e arco movem-se por
 * inteiro quando o centro está na janela; o retângulo move-se por inteiro apenas quando os
 * quatro cantos estão na janela, pois não é possível representar um retângulo cisalhado.
 * Cotas não são esticadas nesta fase e retornam inalteradas.
 */
export function stretchEntity(entity: CadEntity, window: BoundingBox, displacement: Point2D): CadEntity {
  const move = (point: Point2D): Point2D =>
    boundingBoxContainsPoint(window, point)
      ? { x: point.x + displacement.x, y: point.y + displacement.y }
      : point;

  if (entity.type === "block") {
    // Como o AutoCAD: a referência inteira se move quando o ponto de inserção está na janela.
    return boundingBoxContainsPoint(window, entity.position)
      ? { ...entity, position: move(entity.position) }
      : entity;
  }

  if (entity.type === "line") {
    const startInside = boundingBoxContainsPoint(window, entity.start);
    const endInside = boundingBoxContainsPoint(window, entity.end);

    // Quando nenhum extremo está na janela a linha permanece a mesma referência, o que ajuda a filtrar entidades inalteradas.
    return startInside || endInside
      ? { ...entity, start: move(entity.start), end: move(entity.end) }
      : entity;
  }

  if (entity.type === "polyline") {
    return entity.points.some((point) => boundingBoxContainsPoint(window, point))
      ? { ...entity, points: entity.points.map(move) }
      : entity;
  }

  if (entity.type === "circle") {
    return boundingBoxContainsPoint(window, entity.center)
      ? { ...entity, center: move(entity.center) }
      : entity;
  }

  if (entity.type === "arc") {
    return boundingBoxContainsPoint(window, entity.center)
      ? { ...entity, center: move(entity.center) }
      : entity;
  }

  if (entity.type === "ellipse") {
    // A elipse move-se por inteiro quando o centro está na janela, como círculo e arco.
    return boundingBoxContainsPoint(window, entity.center)
      ? { ...entity, center: move(entity.center) }
      : entity;
  }

  if (entity.type === "rectangle") {
    const rotation = entity.rotation ?? 0;
    const origin = { x: entity.x, y: entity.y };
    const matrix = rotationMatrix(rotation, origin);
    const corners = [
      origin,
      { x: entity.x + entity.width, y: entity.y },
      { x: entity.x + entity.width, y: entity.y + entity.height },
      { x: entity.x, y: entity.y + entity.height }
    ].map((corner) => transformPoint(corner, matrix));

    // O retângulo só se move quando está totalmente dentro da janela; um canto isolado não é representável.
    return corners.every((corner) => boundingBoxContainsPoint(window, corner))
      ? { ...entity, x: entity.x + displacement.x, y: entity.y + displacement.y }
      : entity;
  }

  if (entity.type === "spline") {
    // Spline por pontos de ajuste: movem-se os pontos de ajuste na janela e a curva é recalculada;
    // spline só com pontos de controle: movem-se os pontos de controle na janela.
    if (entity.fitPoints !== undefined && entity.fitPoints.length >= 2) {
      if (!entity.fitPoints.some((point) => boundingBoxContainsPoint(window, point))) return entity;
      const fitPoints = entity.fitPoints.map(move);
      return { ...entity, fitPoints, controlPoints: fitPointsToBezierChain(fitPoints, entity.closed) };
    }

    return entity.controlPoints.some((point) => boundingBoxContainsPoint(window, point))
      ? { ...entity, controlPoints: entity.controlPoints.map(move) }
      : entity;
  }

  if (entity.type === "point") {
    return boundingBoxContainsPoint(window, entity.position)
      ? { ...entity, position: move(entity.position) }
      : entity;
  }

  if (entity.type === "text") {
    // O texto move-se por inteiro quando o ponto de inserção está na janela.
    return boundingBoxContainsPoint(window, entity.position)
      ? { ...entity, position: move(entity.position) }
      : entity;
  }

  if (entity.type === "hatch") {
    // Os vértices dentro da janela andam; os arcos (bulges) acompanham o vértice de partida.
    return stretchHatch(entity, window, move);
  }

  if (entity.type === "viewport") {
    return stretchViewport(entity, window, displacement);
  }

  if (entity.type === "image") {
    return stretchImage(entity, window, displacement);
  }

  if (entity.type === "annotation") {
    if (entity.kind === "table" || entity.kind === "gridTable") {
      return boundingBoxContainsPoint(window, entity.position) ? { ...entity, position: move(entity.position) } : entity;
    }

    if (entity.kind === "multileader") {
      return stretchMultiLeader(entity, (point) => boundingBoxContainsPoint(window, point), displacement);
    }

    if (entity.kind === "level") {
      // Com o ponto cotado na janela a cota vai inteira; só o texto na janela move só o texto.
      if (boundingBoxContainsPoint(window, entity.position)) return moveAnnotation(entity, displacement);

      return boundingBoxContainsPoint(window, entity.textPoint) ? { ...entity, textPoint: move(entity.textPoint) } : entity;
    }

    const inside = [entity.start, entity.end, entity.labelPoint].some((point) => point !== undefined && boundingBoxContainsPoint(window, point));

    return inside
      ? { ...entity, start: move(entity.start), end: move(entity.end), ...(entity.labelPoint !== undefined ? { labelPoint: move(entity.labelPoint) } : {}) }
      : entity;
  }

  if (entity.type === "dimension") {
    // A cota acompanha a geometria: cada ponto da definição que estiver dentro da janela se move.
    // O valor exibido recalcula sozinho, pois é derivado dos pontos da definição.
    return stretchDimensionEntity(entity, window, displacement, move);
  }

  return entity;
}

function stretchDimensionEntity(
  entity: DimensionEntity,
  window: BoundingBox,
  displacement: Point2D,
  move: (point: Point2D) => Point2D
): DimensionEntity {
  const definition = entity.definition;
  const anyInside = (points: ReadonlyArray<Point2D>): boolean =>
    points.some((point) => boundingBoxContainsPoint(window, point));

  if (entity.dimensionType === "linear" || entity.dimensionType === "aligned") {
    const def = definition as LinearDimensionDef | AlignedDimensionDef;

    if (!anyInside([def.firstPoint, def.secondPoint, def.dimensionLinePoint])) {
      return entity;
    }

    return {
      ...entity,
      definition: {
        ...def,
        firstPoint: move(def.firstPoint),
        secondPoint: move(def.secondPoint),
        dimensionLinePoint: move(def.dimensionLinePoint)
      }
    };
  }

  if (entity.dimensionType === "radius" || entity.dimensionType === "diameter") {
    const def = definition as RadiusDimensionDef | DiameterDimensionDef;

    if (!anyInside([def.center, def.leaderEndPoint])) {
      return entity;
    }

    return {
      ...entity,
      definition: {
        ...def,
        center: move(def.center),
        leaderEndPoint: move(def.leaderEndPoint)
      }
    };
  }

  if (entity.dimensionType === "angular") {
    const def = definition as AngularDimensionDef;

    if (!anyInside([def.vertex, def.firstPoint, def.secondPoint, def.arcPoint])) {
      return entity;
    }

    return {
      ...entity,
      definition: {
        ...def,
        vertex: move(def.vertex),
        firstPoint: move(def.firstPoint),
        secondPoint: move(def.secondPoint),
        arcPoint: move(def.arcPoint)
      }
    };
  }

  return entity;
}

/**
 * O comando substitui entidades por versões esticadas, guardando o estado anterior para o undo.
 * O chamador passa apenas as entidades que mudaram; a captura dos originais acontece no execute,
 * o que mantém o redo coerente.
 */
export class StretchEntitiesCommand implements CadCommand {
  readonly type = "StretchEntitiesCommand";
  readonly description = "Stretches entities by moving vertices inside a window.";
  private readonly updatedById: Map<string, CadEntity>;
  private oldEntities = new Map<string, CadEntity>();

  constructor(readonly updatedEntities: ReadonlyArray<CadEntity>) {
    this.updatedById = new Map(updatedEntities.map((entity) => [entity.id, entity]));
  }

  get id(): string {
    return `cmd_stretch_entities_${this.updatedEntities.length}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    if (this.updatedById.size === 0) {
      return document;
    }

    this.oldEntities = new Map();
    let changed = false;

    const entities = document.entities.map((entity) => {
      const updated = this.updatedById.get(entity.id);

      if (updated !== undefined) {
        this.oldEntities.set(entity.id, entity);
        changed = true;
        return updated;
      }

      return entity;
    });

    return changed ? { ...document, entities } : document;
  }

  undo(document: CadDocument): CadDocument {
    if (this.oldEntities.size === 0) {
      return document;
    }

    const entities = document.entities.map((entity) => this.oldEntities.get(entity.id) ?? entity);

    return { ...document, entities };
  }
}

/**
 * O comando espelha entidades em torno de um eixo. As cópias refletidas já vêm prontas
 * (com ids novos) do chamador, no mesmo padrão do ArrayEntitiesCommand. Quando keepOriginal
 * é falso, as entidades originais são removidas no execute e restauradas no undo.
 */
export class MirrorEntitiesCommand implements CadCommand {
  readonly type = "MirrorEntitiesCommand";
  readonly description = "Mirrors entities across an axis.";
  private readonly createdEntityIds: ReadonlySet<string>;
  private removedEntities: ReadonlyArray<CadEntity> = [];

  constructor(
    readonly sourceEntityIds: ReadonlyArray<EntityId>,
    readonly mirroredEntities: ReadonlyArray<CadEntity>,
    readonly keepOriginal: boolean
  ) {
    this.createdEntityIds = new Set(mirroredEntities.map((entity) => entity.id));
  }

  get id(): string {
    return `cmd_mirror_entities_${this.sourceEntityIds.length}_${this.mirroredEntities.length}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    if (this.mirroredEntities.length === 0) {
      return document;
    }

    const existingIds = new Set(document.entities.map((entity) => entity.id));
    const entitiesToInsert = this.mirroredEntities.filter((entity) => !existingIds.has(entity.id));
    let entities = document.entities;

    if (!this.keepOriginal) {
      const sourceIds = new Set(this.sourceEntityIds);
      this.removedEntities = document.entities.filter((entity) => sourceIds.has(entity.id));
      entities = entities.filter((entity) => !sourceIds.has(entity.id));
    }

    return {
      ...document,
      entities: entities.concat(entitiesToInsert)
    };
  }

  undo(document: CadDocument): CadDocument {
    let entities = document.entities.filter((entity) => !this.createdEntityIds.has(entity.id));

    if (!this.keepOriginal && this.removedEntities.length > 0) {
      const presentIds = new Set(entities.map((entity) => entity.id));
      entities = entities.concat(this.removedEntities.filter((entity) => !presentIds.has(entity.id)));
    }

    return {
      ...document,
      entities
    };
  }
}

function clampEntityIndex(index: number, maxIndex: number): number {
  if (index < 0) {
    return maxIndex;
  }

  return Math.min(index, maxIndex);
}

function replaceLineEntity(document: CadDocument, entityId: string, line: LineEntity): CadDocument {
  const entityIndex = document.entities.findIndex((entity) => entity.id === entityId);

  if (entityIndex === -1) {
    return document;
  }

  const nextEntities = [...document.entities];
  nextEntities[entityIndex] = line;

  return {
    ...document,
    entities: nextEntities
  };
}

export function resolveDimensionStyle(document: CadDocument, entity: DimensionEntity): DimensionStyle {
  const defaultStyle: DimensionStyle = {
    id: "dimstyle_standard",
    name: "Standard",
    textHeight: 12,
    arrowSize: 6,
    extensionOffset: 2,
    extensionOvershoot: 3,
    precision: 2,
    unitSuffix: " mm",
    arrowType: "tick",
    isDefault: true
  };

  const styleId = entity.dimensionStyleId || "dimstyle_standard";
  let globalStyle = document.dimensionStyles?.find(s => s.id === styleId);

  if (!globalStyle) {
    globalStyle = document.dimensionStyles?.find(s => s.id === "dimstyle_standard") || defaultStyle;
  }

  // O resolvedor aplica a ordem global -> legado -> sobrescrita local.
  return {
    ...globalStyle,
    ...(entity.style || {}),
    ...(entity.styleOverride || {})
  };
}

export class CreateDimensionStyleCommand implements CadCommand {
  readonly type = "CreateDimensionStyleCommand";
  readonly description = "Creates a dimension style.";

  constructor(readonly style: DimensionStyle) {}

  get id(): string {
    return `cmd_create_dimstyle_${this.style.id}`;
  }

  execute(document: CadDocument): CadDocument {
    return {
      ...document,
      dimensionStyles: [...(document.dimensionStyles || []), this.style]
    };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      dimensionStyles: (document.dimensionStyles || []).filter(s => s.id !== this.style.id)
    };
  }
}

export type CreateDimensionStyleFromPresetCommandOptions = Readonly<{
  name?: string;
  setActive?: boolean;
}>;

export class CreateDimensionStyleFromPresetCommand implements CadCommand {
  readonly type = "CreateDimensionStyleFromPresetCommand";
  readonly description = "Creates a dimension style from a preset.";
  private createdStyle: DimensionStyle | undefined;
  private previousActiveStyleId: string | undefined;

  constructor(
    readonly presetId: string,
    readonly options: CreateDimensionStyleFromPresetCommandOptions = {}
  ) {}

  get id(): string {
    return `cmd_create_dimstyle_from_preset_${this.presetId}`;
  }

  execute(document: CadDocument): CadDocument {
    if (this.createdStyle === undefined) {
      this.createdStyle = createDimensionStyleFromPreset(this.presetId, {
        ...(this.options.name !== undefined ? { name: this.options.name } : {}),
        existingStyles: document.dimensionStyles || []
      });
    }

    if (this.createdStyle === undefined || document.dimensionStyles.some((style) => style.id === this.createdStyle?.id)) {
      return document;
    }

    this.previousActiveStyleId = document.activeDimensionStyleId;

    return {
      ...document,
      dimensionStyles: [...(document.dimensionStyles || []), this.createdStyle],
      activeDimensionStyleId: this.options.setActive === true ? this.createdStyle.id : document.activeDimensionStyleId
    };
  }

  undo(document: CadDocument): CadDocument {
    if (this.createdStyle === undefined) {
      return document;
    }

    return {
      ...document,
      dimensionStyles: (document.dimensionStyles || []).filter((style) => style.id !== this.createdStyle?.id),
      activeDimensionStyleId: this.previousActiveStyleId || document.activeDimensionStyleId
    };
  }
}

export type ApplyPresetToDimensionStyleCommandOptions = Readonly<{
  name?: string;
}>;

export class ApplyPresetToDimensionStyleCommand implements CadCommand {
  readonly type = "ApplyPresetToDimensionStyleCommand";
  readonly description = "Applies a preset to an existing dimension style.";
  private oldStyle: DimensionStyle | undefined;

  constructor(
    readonly styleId: string,
    readonly presetId: string,
    readonly options: ApplyPresetToDimensionStyleCommandOptions = {}
  ) {}

  get id(): string {
    return `cmd_apply_dimstyle_preset_${this.styleId}_${this.presetId}`;
  }

  execute(document: CadDocument): CadDocument {
    const preset = getDimensionStylePresetById(this.presetId);
    const styleIndex = (document.dimensionStyles || []).findIndex((style) => style.id === this.styleId);

    if (preset === undefined || styleIndex === -1) {
      return document;
    }

    const oldStyle = document.dimensionStyles[styleIndex];

    if (oldStyle === undefined) {
      return document;
    }

    this.oldStyle = oldStyle;

    const updatedStyle = createDimensionStyleFromPreset(preset.id, {
      id: oldStyle.id,
      name: this.options.name ?? oldStyle.name
    });

    if (updatedStyle === undefined) {
      return document;
    }

    const nextStyles = [...document.dimensionStyles];
    nextStyles[styleIndex] = {
      ...updatedStyle,
      ...(oldStyle.isDefault !== undefined ? { isDefault: oldStyle.isDefault } : {})
    };

    return {
      ...document,
      dimensionStyles: nextStyles
    };
  }

  undo(document: CadDocument): CadDocument {
    if (this.oldStyle === undefined) {
      return document;
    }

    const styleIndex = (document.dimensionStyles || []).findIndex((style) => style.id === this.styleId);

    if (styleIndex === -1) {
      return document;
    }

    const nextStyles = [...document.dimensionStyles];
    nextStyles[styleIndex] = this.oldStyle;

    return {
      ...document,
      dimensionStyles: nextStyles
    };
  }
}

export class UpdateDimensionStyleCommand implements CadCommand {
  readonly type = "UpdateDimensionStyleCommand";
  readonly description = "Updates a dimension style.";
  private oldStyle: DimensionStyle | undefined;

  constructor(
    readonly styleId: string,
    readonly patch: Partial<DimensionStyle>
  ) {}

  get id(): string {
    return `cmd_update_dimstyle_${this.styleId}_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    const styleIndex = (document.dimensionStyles || []).findIndex(s => s.id === this.styleId);
    if (styleIndex === -1) return document;

    this.oldStyle = document.dimensionStyles[styleIndex];
    const newStyle = { ...this.oldStyle, ...this.patch } as DimensionStyle;

    const newStyles = [...document.dimensionStyles];
    newStyles[styleIndex] = newStyle;

    return {
      ...document,
      dimensionStyles: newStyles
    };
  }

  undo(document: CadDocument): CadDocument {
    if (!this.oldStyle) return document;

    const styleIndex = (document.dimensionStyles || []).findIndex(s => s.id === this.styleId);
    if (styleIndex === -1) return document;

    const newStyles = [...document.dimensionStyles];
    newStyles[styleIndex] = this.oldStyle;

    return {
      ...document,
      dimensionStyles: newStyles
    };
  }
}

export class DeleteDimensionStyleCommand implements CadCommand {
  readonly type = "DeleteDimensionStyleCommand";
  readonly description = "Deletes a dimension style.";
  private deletedStyle: DimensionStyle | undefined;
  private previousActiveStyleId: string = "dimstyle_standard";
  private entitiesMovedToStandard: ReadonlyArray<string> = [];

  constructor(readonly styleId: string) {}

  get id(): string {
    return `cmd_delete_dimstyle_${this.styleId}`;
  }

  execute(document: CadDocument): CadDocument {
    this.deletedStyle = (document.dimensionStyles || []).find(s => s.id === this.styleId);
    if (!this.deletedStyle || this.deletedStyle.isDefault) {
      return document; // O comando preserva o estilo padrão.
    }

    this.previousActiveStyleId = document.activeDimensionStyleId || "dimstyle_standard";
    const newActiveStyleId = document.activeDimensionStyleId === this.styleId ? "dimstyle_standard" : (document.activeDimensionStyleId || "dimstyle_standard");

    const entitiesToMove = document.entities.filter(e => e.type === "dimension" && (e as DimensionEntity).dimensionStyleId === this.styleId);
    this.entitiesMovedToStandard = entitiesToMove.map(e => e.id);
    const movedIds = new Set(this.entitiesMovedToStandard);

    return {
      ...document,
      activeDimensionStyleId: newActiveStyleId,
      dimensionStyles: document.dimensionStyles.filter(s => s.id !== this.styleId),
      entities: document.entities.map(e => {
        if (movedIds.has(e.id)) {
          return { ...e, dimensionStyleId: "dimstyle_standard" };
        }
        return e;
      })
    };
  }

  undo(document: CadDocument): CadDocument {
    if (!this.deletedStyle) return document;

    const movedIds = new Set(this.entitiesMovedToStandard);

    return {
      ...document,
      activeDimensionStyleId: this.previousActiveStyleId,
      dimensionStyles: [...(document.dimensionStyles || []), this.deletedStyle],
      entities: document.entities.map(e => {
        if (movedIds.has(e.id)) {
          return { ...e, dimensionStyleId: this.styleId };
        }
        return e;
      })
    };
  }
}

export class SetActiveDimensionStyleCommand implements CadCommand {
  readonly type = "SetActiveDimensionStyleCommand";
  readonly description = "Sets the active dimension style.";
  private previousActiveStyleId: string = "dimstyle_standard";

  constructor(readonly styleId: string) {}

  get id(): string {
    return `cmd_set_active_dimstyle_${this.styleId}`;
  }

  execute(document: CadDocument): CadDocument {
    if (!(document.dimensionStyles || []).find(s => s.id === this.styleId)) return document;
    
    this.previousActiveStyleId = document.activeDimensionStyleId || "dimstyle_standard";
    return {
      ...document,
      activeDimensionStyleId: this.styleId
    };
  }

  undo(document: CadDocument): CadDocument {
    return {
      ...document,
      activeDimensionStyleId: this.previousActiveStyleId
    };
  }
}

export class AssignDimensionStyleCommand implements CadCommand {
  readonly type = "AssignDimensionStyleCommand";
  readonly description = "Assigns a dimension style to selected entities.";
  private oldStyles = new Map<string, string | undefined>();

  constructor(
    readonly entityIds: ReadonlyArray<string>,
    readonly styleId: string
  ) {}

  get id(): string {
    return `cmd_assign_dimstyle_${Date.now()}`;
  }

  execute(document: CadDocument): CadDocument {
    const idsToUpdate = new Set(this.entityIds);
    let changed = false;

    const newEntities = document.entities.map(entity => {
      if (idsToUpdate.has(entity.id) && entity.type === "dimension") {
        const dimEntity = entity as DimensionEntity;
        this.oldStyles.set(entity.id, dimEntity.dimensionStyleId);
        changed = true;
        return { ...entity, dimensionStyleId: this.styleId } as CadEntity;
      }
      return entity;
    });

    if (!changed) return document;

    return {
      ...document,
      entities: newEntities
    };
  }

  undo(document: CadDocument): CadDocument {
    if (this.oldStyles.size === 0) return document;

    const newEntities = document.entities.map(entity => {
      if (this.oldStyles.has(entity.id)) {
        const oldStyleId = this.oldStyles.get(entity.id);
        return { ...entity, dimensionStyleId: oldStyleId } as CadEntity;
      }
      return entity;
    });

    return {
      ...document,
      entities: newEntities
    };
  }
}

export * from "./dimensionStylePresets";
export * from "./spatial";
export * from "./array";
export * from "./blocks";
export { detectHatchBoundary, hatchBoundaryPaths, selectedHatchBoundary } from "./hatchBoundary";
export { hatchArea, hatchBoundingBox, hatchFamilies, hatchFillLoopIndexes, hatchPatternFill, hatchSeedPoint, transformHatchByMatrix } from "./hatchEntity";
export * from "./viewport";
export * from "./layouts";
export * from "./entityLocks";
export * from "./documentDelta";
export * from "./disciplines";
