import { CreateViewportCommand, fitViewportScale, VIEWPORT_MIN_SIZE_MM, type ViewportEntity } from "@cad-web/cad-core";
import type { Point2D } from "@cad-web/cad-geometry";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import type { ToolResult } from "../contracts/ToolResult";
import { TOOL_RESULT_NONE } from "../contracts/ToolResult";
import { resolveSnappedPoint } from "../snaps/ObjectSnapService";
import { parseDirectInput, userOffsetToWorld, userPointToWorld } from "./directInput";

const DEFAULT_RATIO = 1 / 100;

/**
 * Cria uma janela (viewport) no layout por dois cantos, como o MVIEW do AutoCAD: a janela mostra o modelo inteiro na
 * maior escala padrão em que ele cabe (ou 1:100 sem modelo). Só funciona no espaço de papel.
 */
export class ViewportTool implements CadTool {
  readonly id = "viewport";
  readonly name = "Viewport";
  readonly aliases = ["mview", "vport", "vp", "viewport"];

  private startPoint: Point2D | null = null;

  getSnapReferencePoint(): Point2D | null {
    return this.startPoint;
  }

  activate(context: ToolContext): void {
    this.startPoint = null;

    if (context.layout === null || context.layout === undefined) {
      context.showMessage("Viewports exist only in layouts. Open a layout tab first.");
      return;
    }

    context.showMessage("Specify first corner of the VIEWPORT.");
  }

  deactivate(context: ToolContext): void {
    this.reset(context);
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (context.layout === null || context.layout === undefined) {
      return { type: "error", message: "Viewports exist only in layouts. Open a layout tab first." };
    }

    const point = resolveSnappedPoint(event, context);

    if (this.startPoint === null) {
      this.startPoint = point;
      context.showMessage("Specify opposite corner or enter dimensions (e.g. 200,120).");
      return TOOL_RESULT_NONE;
    }

    return this.confirm(point, context);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (this.startPoint === null) {
      return TOOL_RESULT_NONE;
    }

    const point = resolveSnappedPoint(event, context);
    const preview = {
      type: "ghostEntities" as const,
      entities: [{ id: "preview_viewport", layerId: context.document.activeLayerId, type: "rectangle" as const, x: Math.min(this.startPoint.x, point.x), y: Math.min(this.startPoint.y, point.y), width: Math.abs(point.x - this.startPoint.x), height: Math.abs(point.y - this.startPoint.y), rotation: 0 }]
    };

    context.setPreview(preview);
    return { type: "preview", preview };
  }

  onPointerUp(): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onKeyDown(event: ToolKeyboardEvent, context: ToolContext): ToolResult {
    if (event.key === "Escape") {
      this.reset(context);
      return { type: "cancel" };
    }

    return TOOL_RESULT_NONE;
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    const parsed = parseDirectInput(input);

    if (this.startPoint === null) {
      if (parsed.kind === "absolute") {
        this.startPoint = userPointToWorld(parsed.point, context.unitScale);
        context.showMessage("Specify opposite corner or enter dimensions (e.g. 200,120).");
        return TOOL_RESULT_NONE;
      }

      return parsed.kind === "empty" ? TOOL_RESULT_NONE : { type: "error", message: "Specify the first corner as x,y or click on the layout." };
    }

    const dimensions = /^([+-]?\d*\.?\d+)\s*[,xX]\s*([+-]?\d*\.?\d+)$/.exec(input.trim());

    if (dimensions?.[1] !== undefined && dimensions[2] !== undefined) {
      const offset = userOffsetToWorld({ x: Number(dimensions[1]), y: Number(dimensions[2]) }, context.unitScale);
      return this.confirm({ x: this.startPoint.x + offset.x, y: this.startPoint.y + offset.y }, context);
    }

    return input.trim() === "" ? TOOL_RESULT_NONE : { type: "error", message: "Invalid dimensions. Use '200,120' or '200x120'." };
  }

  private confirm(end: Point2D, context: ToolContext): ToolResult {
    const start = this.startPoint;
    const layout = context.layout;

    if (start === null || layout === null || layout === undefined) {
      return TOOL_RESULT_NONE;
    }

    const width = Math.abs(end.x - start.x);
    const height = Math.abs(end.y - start.y);

    if (width < VIEWPORT_MIN_SIZE_MM || height < VIEWPORT_MIN_SIZE_MM) {
      return { type: "error", message: `A viewport needs at least ${VIEWPORT_MIN_SIZE_MM} mm per side.` };
    }

    const bounds = layout.modelBounds;
    const ratio = bounds === null ? DEFAULT_RATIO : fitViewportScale(width, height, bounds, layout.modelUnits);
    const center = bounds === null ? { x: 0, y: 0 } : { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
    const viewport: ViewportEntity = { id: `vp_${crypto.randomUUID()}`, type: "viewport", layerId: context.document.activeLayerId, x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width, height, center, scale: ratio };
    const command = new CreateViewportCommand(viewport);

    context.executeCommand(command);
    this.reset(context);
    return { type: "command", command };
  }

  private reset(context: ToolContext): void {
    this.startPoint = null;
    context.clearPreview();
  }
}
