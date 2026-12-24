import type { CadDocument, EntityId } from "@cad-web/cad-core";
import type { Point2D, SnapEntity, SnapResult } from "@cad-web/cad-geometry";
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
  // Preenchido no editor de blocos: o bloco em edição e os blocos que não podem ser inseridos nele (ciclo).
  readonly blockEdit?: Readonly<{ name: string; forbiddenBlockNames: ReadonlySet<string> }> | null;

  setPreview(preview: CadPreview | null): void;
  clearPreview(): void;

  selectEntities(ids: ReadonlyArray<EntityId>): void;
  clearSelection(): void;

  executeCommand(command: CadCommand): void;

  showMessage(message: string): void;
  requestNumericInput(options: NumericInputRequest): void;

  cancelCurrentTool(): void;
}
