import {
  CreateEntityCommand,
  createGridTable,
  gridTableOwner,
  setGridTableCell,
  type CadEntity,
  type GridTableEntity
} from "@cad-web/cad-core";
import type { Point2D } from "@cad-web/cad-geometry";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import { TOOL_RESULT_NONE, type ToolResult } from "../contracts/ToolResult";
import { parseDirectInput, userPointToWorld } from "../draw/directInput";
import { resolveSnappedPoint } from "../snaps/ObjectSnapService";
import { activeLayerLocked, annotationTextHeight } from "./shared";

/** A tabela pronta para ser posicionada, como a janela do app a monta (medidas em unidades do desenho). */
export type GridTableSpec = Readonly<{
  rows: number;
  columns: number;
  // Altura do texto; ausente = a sugerida para o desenho.
  textHeight?: number;
  columnWidth?: number;
  rowHeight?: number;
  titleRow?: boolean;
  headerRow?: boolean;
  // Textos iniciais (linhas × colunas); células ausentes ficam vazias.
  values?: ReadonlyArray<ReadonlyArray<string>>;
  // Chamado com a tabela criada (o app abre o editor de células).
  onCreated?: (table: GridTableEntity) => void;
}>;

/** Tabela em grade: clica o canto superior esquerdo (ou digita x,y). Tamanho e textos vêm da janela do app. */
export class GridTableTool implements CadTool {
  readonly id = "gridTable";
  readonly name = "Tabela";
  readonly aliases: ReadonlyArray<string> = ["gridtable", "tablegrid", "tbl"];

  private preset: GridTableSpec | null = null;
  private spec: GridTableSpec = { rows: 4, columns: 3, titleRow: true, headerRow: true };

  presetTable(spec: GridTableSpec): void {
    this.preset = spec;
  }

  activate(context: ToolContext): void {
    if (this.preset !== null) {
      this.spec = this.preset;
      this.preset = null;
    }

    context.clearPreview();
    context.showMessage(`[Tabela] Clique o canto superior esquerdo (${this.spec.rows} linhas × ${this.spec.columns} colunas).`);
  }

  deactivate(context: ToolContext): void {
    context.clearPreview();
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (event.button !== "primary") return TOOL_RESULT_NONE;

    return this.place(resolveSnappedPoint(event, context), context);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const preview = { type: "ghostEntities" as const, entities: [this.entity(context, "preview_table", resolveSnappedPoint(event, context))] as ReadonlyArray<CadEntity> };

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

  private entity(context: ToolContext, id: string, position: Point2D): GridTableEntity {
    const textHeight = annotationTextHeight(context, this.spec.textHeight ?? null);
    let table = createGridTable({
      id,
      layerId: context.document.activeLayerId || "layer_0",
      position,
      rows: this.spec.rows,
      columns: this.spec.columns,
      textHeight,
      titleRow: this.spec.titleRow === true,
      headerRow: this.spec.headerRow === true,
      ...(this.spec.columnWidth !== undefined ? { columnWidth: this.spec.columnWidth } : {}),
      ...(this.spec.rowHeight !== undefined ? { rowHeight: this.spec.rowHeight } : {})
    });

    this.spec.values?.forEach((line, row) => line.forEach((text, column) => {
      if (text === "" || row >= table.rowHeights.length || column >= table.columnWidths.length) return;

      // A linha de título é uma célula só: o texto de uma célula coberta não sobrescreve o da célula dona.
      const owner = gridTableOwner(table, row, column);

      if (owner.row === row && owner.col === column) table = setGridTableCell(table, row, column, { text });
    }));

    return table;
  }

  private place(position: Point2D, context: ToolContext): ToolResult {
    if (activeLayerLocked(context)) return { type: "error", message: "[Tabela] A camada ativa está travada." };

    const table = this.entity(context, `grid_${crypto.randomUUID()}`, position);

    context.executeCommand(new CreateEntityCommand(table));
    context.clearPreview();
    context.cancelCurrentTool();
    this.spec.onCreated?.(table);
    return { type: "complete" };
  }
}
