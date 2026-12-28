import { CreateViewportCommand, fitViewportScale, fitViewportToBounds, VIEWPORT_MIN_SIZE_MM, viewportFromOutline, type CadEntity, type ViewportEntity } from "@cad-web/cad-core";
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
 * Cria uma janela (viewport) no layout, como o MVIEW do AutoCAD: por dois cantos (retângulo), pelo contorno clicado
 * ponto a ponto (`P`, janela poligonal) ou a partir de uma polilinha fechada ou retângulo selecionado (`O`). A janela
 * mostra o modelo inteiro na maior escala padrão em que ele cabe (ou 1:100 sem modelo). Só funciona no espaço de papel.
 */
export class ViewportTool implements CadTool {
  readonly id = "viewport";
  readonly name = "Viewport";
  readonly aliases = ["mview", "vport", "vp", "viewport"];

  private startPoint: Point2D | null = null;
  // Contorno em construção no modo poligonal; null fora dele.
  private polygon: Point2D[] | null = null;

  // As opções P (poligonal) e O (objeto) e, no contorno em andamento, C (fechar) são da Janela, não aliases de outras
  // ferramentas (Pan, Polyline, Circle...). Fora dessas, o texto segue para o comando normal.
  claimsCommandInput(input: string): boolean {
    const word = input.trim().toLowerCase();

    if (this.polygon !== null) {
      return ["c", "close", "fechar"].includes(word);
    }

    return this.startPoint === null && ["p", "poly", "polygon", "poligonal", "o", "object", "objeto"].includes(word);
  }

  getSnapReferencePoint(): Point2D | null {
    return this.polygon !== null ? this.polygon[this.polygon.length - 1] ?? null : this.startPoint;
  }

  activate(context: ToolContext): void {
    this.startPoint = null;
    this.polygon = null;

    if (context.layout === null || context.layout === undefined) {
      context.showMessage("Viewports exist only in layouts. Open a layout tab first.");
      return;
    }

    context.showMessage("Specify first corner of the VIEWPORT, or type P (polygonal) / O (convert the selected closed polyline).");
  }

  deactivate(context: ToolContext): void {
    this.reset(context);
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (context.layout === null || context.layout === undefined) {
      return { type: "error", message: "Viewports exist only in layouts. Open a layout tab first." };
    }

    const point = resolveSnappedPoint(event, context);

    if (this.polygon !== null) {
      this.polygon.push(point);
      context.showMessage(`Point ${this.polygon.length} added. Click the next point or press Enter/C to close the viewport outline.`);
      return TOOL_RESULT_NONE;
    }

    if (this.startPoint === null) {
      this.startPoint = point;
      context.showMessage("Specify opposite corner or enter dimensions (e.g. 200,120).");
      return TOOL_RESULT_NONE;
    }

    return this.confirm(point, context);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (this.polygon !== null) {
      if (this.polygon.length === 0) {
        return TOOL_RESULT_NONE;
      }

      const next = resolveSnappedPoint(event, context);
      const preview = { type: "ghostEntities" as const, entities: [{ id: "preview_viewport", layerId: context.document.activeLayerId, type: "polyline" as const, points: [...this.polygon, next], closed: false }] };
      context.setPreview(preview);
      return { type: "preview", preview };
    }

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

    if (event.key === "Enter" && this.polygon !== null) {
      return this.closePolygon(context);
    }

    return TOOL_RESULT_NONE;
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    const word = input.trim().toLowerCase();

    if (this.polygon !== null) {
      if (word === "c" || word === "close" || word === "fechar" || word === "") {
        return word === "" && this.polygon.length < 3 ? TOOL_RESULT_NONE : this.closePolygon(context);
      }

      const typed = parseDirectInput(input);

      if (typed.kind === "absolute") {
        this.polygon.push(userPointToWorld(typed.point, context.unitScale));
        context.showMessage(`Point ${this.polygon.length} added. Enter or C closes the outline.`);
        return TOOL_RESULT_NONE;
      }

      return { type: "error", message: "Specify the next point as x,y, or type C to close the outline." };
    }

    if (this.startPoint === null && (word === "p" || word === "poly" || word === "polygon" || word === "poligonal")) {
      this.polygon = [];
      context.showMessage("Specify the first point of the polygonal viewport outline.");
      return TOOL_RESULT_NONE;
    }

    if (this.startPoint === null && (word === "o" || word === "object" || word === "objeto")) {
      return this.fromSelection(context);
    }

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

  // Fecha o contorno poligonal e cria a janela (o contorno precisa ser um polígono simples).
  private closePolygon(context: ToolContext): ToolResult {
    const points = this.polygon ?? [];

    if (points.length < 3) {
      return { type: "error", message: "A polygonal viewport needs at least 3 points." };
    }

    const result = this.createFromOutline(points, context);

    if (result === null) {
      return { type: "error", message: "The outline must be a simple polygon (no crossing edges) at least 1 mm wide." };
    }

    return result;
  }

  // Converte a polilinha fechada, o retângulo ou o círculo selecionado em janela; o objeto original é mantido.
  private fromSelection(context: ToolContext): ToolResult {
    const selected = context.selection.entityIds.map((id) => context.document.entities.find((entity) => entity.id === id)).filter((entity): entity is CadEntity => entity !== undefined);
    const source = selected.find((entity) => (entity.type === "polyline" && entity.closed && entity.points.length >= 3) || entity.type === "rectangle");

    if (source === undefined) {
      return { type: "error", message: "Select a closed polyline or rectangle first, then type O." };
    }

    const outline: Point2D[] =
      source.type === "polyline"
        ? source.points.map((point) => ({ ...point }))
        : source.type === "rectangle"
          ? rectangleOutline(source)
          : [];
    const result = this.createFromOutline(outline, context);
    return result ?? { type: "error", message: "The selected outline is not a simple polygon." };
  }

  private createFromOutline(outline: ReadonlyArray<Point2D>, context: ToolContext): ToolResult | null {
    const layout = context.layout;

    if (layout === null || layout === undefined) {
      return TOOL_RESULT_NONE;
    }

    const blank: ViewportEntity = { id: `vp_${crypto.randomUUID()}`, type: "viewport", layerId: context.document.activeLayerId, x: 0, y: 0, width: 1, height: 1, center: { x: 0, y: 0 }, scale: DEFAULT_RATIO };
    const shaped = viewportFromOutline(blank, outline);

    if (shaped === null) {
      return null;
    }

    const bounds = layout.modelBounds;
    // O modelo inteiro cabe dentro do contorno (no polígono, não só na caixa dele) na maior escala padrão que serve.
    const fit = bounds === null ? { scale: DEFAULT_RATIO, center: { x: 0, y: 0 } } : fitViewportToBounds(shaped, bounds, layout.modelUnits);
    const command = new CreateViewportCommand({ ...shaped, ...fit });

    context.executeCommand(command);
    this.reset(context);
    return { type: "command", command };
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
    this.polygon = null;
    context.clearPreview();
  }
}

// Cantos de um retângulo (com rotação) em ordem de contorno.
function rectangleOutline(rectangle: Extract<CadEntity, { type: "rectangle" }>): Point2D[] {
  const rotation = rectangle.rotation ?? 0;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return [
    { x: 0, y: 0 },
    { x: rectangle.width, y: 0 },
    { x: rectangle.width, y: rectangle.height },
    { x: 0, y: rectangle.height }
  ].map((corner) => ({ x: rectangle.x + corner.x * cos - corner.y * sin, y: rectangle.y + corner.x * sin + corner.y * cos }));
}
