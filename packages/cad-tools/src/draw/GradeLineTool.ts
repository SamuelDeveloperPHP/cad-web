import { SaveAlignmentCommand, alignmentDrawnGroups, alignmentEndStation, formatStation, planAlignmentDrawing, profileViewMapping, type CadAlignment } from "@cad-web/cad-core";
import { validateGradeLine, type GradePoint, type Point2D } from "@cad-web/cad-geometry";
import type { CadTool, ToolMenuItem } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import type { ToolResult } from "../contracts/ToolResult";
import { TOOL_RESULT_NONE } from "../contracts/ToolResult";

// Distância (mm de papel) em que o clique gruda no início ou no fim do eixo.
const END_SNAP_PAPER_MM = 5;

/**
 * Desenha o greide clicando os PIVs sobre o perfil longitudinal (ou digitando "estaca,cota" em metros).
 * Enter conclui: o greide substitui o anterior e o perfil e as seções já desenhados são refeitos num só
 * desfazer. Estacas e cotas são arredondadas para o centímetro; PIVs na mesma estaca de antes mantêm a curva.
 */
export class GradeLineTool implements CadTool {
  readonly id = "grade";
  readonly name = "Greide";
  readonly aliases: ReadonlyArray<string> = [];

  private alignmentId: string | null = null;
  private points: Array<Readonly<{ station: number; elevation: number }>> = [];

  presetAlignment(alignmentId: string): void {
    this.alignmentId = alignmentId;
  }

  activate(context: ToolContext): void {
    this.points = [];
    context.clearPreview();

    if (this.mapped(context) === null) {
      context.showMessage("[Greide] Desenhe o perfil do alinhamento antes (Topografia → Alinhamento).");
      return;
    }

    context.showMessage("[Greide] Clique os PIVs sobre o perfil (ou digite estaca,cota). Enter conclui; U desfaz o último.");
  }

  deactivate(context: ToolContext): void {
    this.points = [];
    context.clearPreview();
  }

  // Letras e números digitados são opções desta ferramenta enquanto há PIVs.
  claimsCommandInput(input: string): boolean {
    return input.trim().toLowerCase() === "u";
  }

  private mapped(context: ToolContext) {
    const alignment = (context.document.alignments ?? []).find((item) => item.id === this.alignmentId);

    if (alignment === undefined) return null;

    const mapping = profileViewMapping(context.document, alignment);

    return mapping === null ? null : { alignment, mapping };
  }

  private pick(point: Point2D, context: ToolContext, alignment: CadAlignment, fromView: (p: Point2D) => { station: number; elevation: number }): { station: number; elevation: number } {
    const raw = fromView(point);
    const start = alignment.startStation;
    const end = alignmentEndStation(context.document, alignment);
    const snap = (END_SNAP_PAPER_MM * alignment.drawing.profileScale) / 1000;
    let station = Math.round(raw.station * 100) / 100;

    if (Math.abs(raw.station - start) <= snap) station = start;
    if (Math.abs(raw.station - end) <= snap) station = end;

    return { station: Math.min(end, Math.max(start, station)), elevation: Math.round(raw.elevation * 100) / 100 };
  }

  private add(point: Readonly<{ station: number; elevation: number }>, context: ToolContext, alignment: CadAlignment): ToolResult {
    if (this.points.some((existing) => Math.abs(existing.station - point.station) < 0.01)) {
      return { type: "error", message: "[Greide] Já existe um PIV nessa estaca." };
    }

    this.points = [...this.points, point].sort((a, b) => a.station - b.station);

    return {
      type: "message",
      message: `[Greide] PIV ${formatStation(point.station, alignment.stationFormat, alignment.stationInterval)} cota ${point.elevation.toFixed(2)} (${this.points.length}). Enter conclui.`
    };
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const target = this.mapped(context);

    if (target === null) return { type: "error", message: "[Greide] O perfil deste alinhamento não está desenhado." };

    return this.add(this.pick(event.worldPoint, context, target.alignment, target.mapping.fromView), context, target.alignment);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const target = this.mapped(context);

    if (target === null) return TOOL_RESULT_NONE;

    const candidate = this.pick(event.worldPoint, context, target.alignment, target.mapping.fromView);
    const preview = [...this.points, candidate].sort((a, b) => a.station - b.station).map((p) => target.mapping.toView(p.station, p.elevation));

    if (preview.length < 2) return TOOL_RESULT_NONE;

    context.setPreview({ type: "ghostEntities", entities: [{ id: "grade-preview", type: "polyline", layerId: context.document.activeLayerId, points: preview, closed: false }] });

    return TOOL_RESULT_NONE;
  }

  onPointerUp(): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onKeyDown(event: ToolKeyboardEvent, context: ToolContext): ToolResult {
    if (event.key === "Escape") {
      this.activate(context);
      return { type: "cancel" };
    }

    if (event.key === "Enter") return this.finish(context);

    return TOOL_RESULT_NONE;
  }

  getContextMenu(): ReadonlyArray<ToolMenuItem> | null {
    if (this.points.length === 0) return null;

    return [
      { label: "Concluir greide", command: "", disabled: this.points.length < 2 },
      { label: "Desfazer último PIV", command: "u" }
    ];
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    const text = input.trim().toLowerCase();

    if (text === "") return this.finish(context);

    if (text === "u") {
      this.points = this.points.slice(0, -1);
      context.clearPreview();
      return { type: "message", message: `[Greide] ${this.points.length} PIV(s).` };
    }

    const target = this.mapped(context);
    const match = /^(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)$/.exec(text);

    if (target === null || match === null) {
      return { type: "error", message: "[Greide] Digite estaca,cota em metros (ex.: 120,103.5)." };
    }

    return this.add({ station: Number(match[1]), elevation: Number(match[2]) }, context, target.alignment);
  }

  private finish(context: ToolContext): ToolResult {
    const target = this.mapped(context);

    if (target === null || this.points.length === 0) return { type: "complete" };

    const previous = target.alignment.grade;
    const grade: GradePoint[] = this.points.map((point, index) => ({
      ...point,
      curveLength: index === 0 || index === this.points.length - 1 ? 0 : previous.find((piv) => Math.abs(piv.station - point.station) < 0.01)?.curveLength ?? 0
    }));
    const error = validateGradeLine(grade);

    if (error !== null) return { type: "error", message: `[Greide] ${error}` };

    const alignment = { ...target.alignment, grade };
    const groups = alignmentDrawnGroups(context.document, alignment.id).filter((group) => group !== "plan");
    context.executeCommand(new SaveAlignmentCommand(alignment, planAlignmentDrawing(context.document, alignment, groups)));
    this.points = [];
    context.clearPreview();
    context.showMessage(`[Greide] Greide de "${alignment.name}" atualizado.`);

    return { type: "complete" };
  }
}
