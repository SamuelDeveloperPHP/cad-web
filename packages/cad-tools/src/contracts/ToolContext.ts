import type { AttributeDefinition, CadDocument, EntityId, TextEntity } from "@cad-web/cad-core";
import type { BoundingBox, HatchIslandStyle, Point2D, SnapEntity, SnapResult } from "@cad-web/cad-geometry";
import type { ToolPointerEvent } from "./ToolEvent";
import type { CadCommand, CadPreview } from "./ToolResult";

export type SelectionState = Readonly<{
  entityIds: ReadonlyArray<EntityId>;
}>;

export type ViewportState = Readonly<{
  origin: Point2D;
  scale: number;
}>;

export interface SnapService {
  // O parâmetro extraEntities permite que a ferramenta ativa ofereça snaps da geometria em andamento (ex.: fechar uma polyline).
  // O referencePoint (ponto anterior do desenho em andamento) habilita os snaps perpendicular e tangente.
  findSnap(
    event: ToolPointerEvent,
    context: ToolContext,
    extraEntities?: ReadonlyArray<SnapEntity>,
    referencePoint?: Point2D
  ): SnapResult | null;
  // Esquece o que o rastreamento (extensão, paralelo, interseção aparente) adquiriu.
  resetTracking?(): void;
}

export interface CommandBus {
  execute(command: CadCommand): void;
}

export type NumericInputRequest = Readonly<{
  prompt: string;
  defaultValue?: number;
  min?: number;
  max?: number;
}>;

// Atributo cujo valor a inserção pergunta.
export type AttributeValueField = Readonly<{
  tag: string;
  prompt: string;
  defaultValue: string;
  verify?: boolean;
  multiline?: boolean;
}>;

export type AttributeValuesRequest = Readonly<{
  blockName: string;
  fields: ReadonlyArray<AttributeValueField>;
  onConfirm(values: Readonly<Record<string, string>>): void;
  onCancel(): void;
}>;

// O que o ATTDEF define antes de posicionar: o atributo e a aparência do texto (já em unidades do desenho).
export type AttributeDefinitionSettings = Readonly<{ attribute: AttributeDefinition }>
  & Readonly<Pick<TextEntity, "height" | "rotation" | "horizontalAlign">>;

export type AttributeDefinitionRequest = Readonly<{
  initial: AttributeDefinitionSettings | null;
  // Identificadores que não podem se repetir (os do bloco aberto no editor).
  usedTags: ReadonlyArray<string>;
  onConfirm(settings: AttributeDefinitionSettings): void;
  onCancel(): void;
}>;

// O que a hachura usa ao ser criada: preenchimento sólido ou padrão (da biblioteca), escala, ângulo e ilhas.
export type HatchSettings = Readonly<{
  fill: "solid" | "pattern";
  pattern: string;
  scale: number;
  // Graus, anti-horário na tela.
  angle: number;
  islands: HatchIslandStyle;
}>;

export type HatchSettingsRequest = Readonly<{
  initial: HatchSettings;
  onConfirm(settings: HatchSettings): void;
  onCancel(): void;
}>;

export interface ToolContext {
  // O contexto fornece apenas capacidades controladas para impedir que ferramentas alterem o documento diretamente.
  readonly document: CadDocument;
  readonly selection: SelectionState;
  readonly viewport: ViewportState;
  readonly snapService: SnapService;
  readonly commandBus: CommandBus;
  readonly orthoMode: boolean;
  readonly units: CadDocument["units"];
  readonly precision: number;
  // Fator de conversão da unidade de trabalho para a unidade base (mm por unidade de trabalho).
  // Valores digitados são multiplicados por ele antes de virar geometria; 1 mantém o comportamento antigo.
  readonly unitScale: number;
  // Camadas do levantamento de onde as ferramentas de anotação leem o terreno; ausente ou vazio = todas.
  readonly terrainLayerIds?: ReadonlyArray<string>;
  // Preenchido no editor de blocos: o bloco em edição e os blocos que não podem ser inseridos nele (ciclo).
  // Preenchido ao editar um layout (espaço de papel): o que a janela nova mostra do modelo (limites e unidade).
  readonly layout?: Readonly<{ id: string; modelBounds: BoundingBox | null; modelUnits: CadDocument["units"] }> | null;
  readonly blockEdit?: Readonly<{ name: string; forbiddenBlockNames: ReadonlySet<string> }> | null;

  setPreview(preview: CadPreview | null): void;
  clearPreview(): void;

  selectEntities(ids: ReadonlyArray<EntityId>): void;
  clearSelection(): void;

  executeCommand(command: CadCommand): void;

  showMessage(message: string): void;
  requestNumericInput(options: NumericInputRequest): void;
  // Janelas de atributos. Sem elas (ex.: testes e automação) a inserção usa os valores padrão.
  requestAttributeValues?(request: AttributeValuesRequest): void;
  requestAttributeDefinition?(request: AttributeDefinitionRequest): void;
  // Janela de configuração da hachura. Sem ela a ferramenta usa as últimas configurações.
  requestHatchSettings?(request: HatchSettingsRequest): void;

  cancelCurrentTool(): void;
}
