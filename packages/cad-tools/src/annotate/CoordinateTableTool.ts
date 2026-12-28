import {
  CompositeCommand,
  coordinateRows,
  CreateEntityCommand,
  vertexLabelTexts,
  type CadCommand,
  type CoordinateTableEntity
} from "@cad-web/cad-core";
import type { Point2D } from "@cad-web/cad-geometry";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import { TOOL_RESULT_NONE, type ToolResult } from "../contracts/ToolResult";
import { parseDirectInput, userPointToWorld } from "../draw/directInput";
import { resolveSnappedPoint } from "../snaps/ObjectSnapService";
import { activeLayerLocked, annotationTextHeight } from "./shared";

/** A tabela pronta para ser posicionada, como a janela do app a monta. */
export type CoordinateTableSpec = Readonly<{
  table: Omit<CoordinateTableEntity, "id" | "type" | "kind" | "layerId" | "position" | "textHeight">;
  textHeight?: number;
  // Rótulos a escrever junto dos vértices (só no espaço do modelo).
  vertexLabels?: Readonly<{ positions: ReadonlyArray<Point2D>; labels: ReadonlyArray<string> }>;
}>;

/**
 * Tabela de coordenadas: clica o canto superior esquerdo. Sem uma tabela preparada pela janela, lista todos
 * os pontos topográficos do desenho.
 */
export class CoordinateTableTool implements CadTool {
  readonly id = "coordTable";
  readonly name = "Tabela de coordenadas";
  readonly aliases: ReadonlyArray<string> = ["coordtable"];

  private preset: CoordinateTableSpec | null = null;
  private spec: CoordinateTableSpec | null = null;

  presetTable(spec: CoordinateTableSpec): void {
    this.preset = spec;
  }

  activate(context: ToolContext): void {
    this.spec = this.preset ?? this.allPoints(context);
    this.preset = null;
    context.clearPreview();

    context.showMessage(this.spec === null
      ? "[Tabela] Não há pontos no desenho. Use Topografia → Tabela para escolher a origem."
      : `[Tabela] Clique o canto superior esquerdo (${this.spec.table.rows.length} linhas).`);
  }

  deactivate(context: ToolContext): void {
    this.spec = null;
    context.clearPreview();
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (event.button !== "primary") return TOOL_RESULT_NONE;

    return this.place(resolveSnappedPoint(event, context), context);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (this.spec === null) return TOOL_RESULT_NONE;

    const preview = { type: "ghostEntities" as const, entities: [this.entity(context, "preview", resolveSnappedPoint(event, context), this.spec)] };
    context.setPreview(preview);
    return { type: "preview", preview };
  }

  onPointerUp(): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onKeyDown(event: ToolKeyboardEvent, context: ToolContext): ToolResult {
    if (event.key !== "Escape") return TOOL_RESULT_NONE;

    context.clearPreview();
    context.cancelCurrentTool();
    return { type: "cancel" };
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    const parsed = parseDirectInput(input.trim());

    if (parsed.kind === "absolute") return this.place(userPointToWorld(parsed.point, context.unitScale), context);

    return parsed.kind === "empty" ? TOOL_RESULT_NONE : { type: "error", message: "[Tabela] Clique a posição ou digite x,y." };
  }

  private allPoints(context: ToolContext): CoordinateTableSpec | null {
    const data = coordinateRows(context.document, { type: "points" });

    if (data === null || data.rows.length === 0) return null;

    return {
      table: {
        title: "TABELA DE COORDENADAS",
        columns: ["point", "easting", "northing", "elevation", "code"],
        rows: data.rows,
        georeferenced: data.georeferenced,
        decimals: 3,
        closed: false,
        source: { type: "points" }
      }
    };
  }

  private entity(context: ToolContext, id: string, position: Point2D, spec: CoordinateTableSpec): CoordinateTableEntity {
    return {
      ...spec.table,
      id,
      type: "annotation",
      kind: "table",
      layerId: context.document.activeLayerId || "layer_0",
      position,
      textHeight: spec.textHeight ?? annotationTextHeight(context, null)
    };
  }

  private place(position: Point2D, context: ToolContext): ToolResult {
    if (this.spec === null) return TOOL_RESULT_NONE;

    if (activeLayerLocked(context)) return { type: "error", message: "[Tabela] A camada ativa está travada." };

    let entity = this.entity(context, `table_${crypto.randomUUID()}`, position, this.spec);
    const labels = this.spec.vertexLabels;
    const texts = labels !== undefined && !context.layout
      ? vertexLabelTexts(labels.positions, labels.labels, entity.textHeight, entity.layerId, () => `text_${crypto.randomUUID()}`)
      : [];

    // A tabela guarda os rótulos que criou, para o "Atualizar" levá-los junto com os vértices.
    if (texts.length > 0 && entity.source?.type === "vertices") {
      entity = { ...entity, source: { ...entity.source, labels: texts.map((text, index) => ({ id: text.id, at: labels!.positions[index]! })) } };
    }

    const commands: CadCommand[] = [new CreateEntityCommand(entity), ...texts.map((text) => new CreateEntityCommand(text))];

    context.executeCommand(commands.length === 1 ? commands[0]! : new CompositeCommand(commands, "Creates a coordinate table."));
    context.clearPreview();
    this.spec = null;
    context.cancelCurrentTool();
    return { type: "complete" };
  }
}
