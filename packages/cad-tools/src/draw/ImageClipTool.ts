import { ReplaceEntitiesCommand, imagePixelToWorld, imageWorldToPixel, isImageEntity, type CadEntity, type ImageEntity } from "@cad-web/cad-core";
import { clipPolygonToRect, isSimplePolygon, type Point2D } from "@cad-web/cad-geometry";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import type { CadPreview, ToolResult } from "../contracts/ToolResult";
import { TOOL_RESULT_NONE } from "../contracts/ToolResult";
import { findNearestEntityId } from "../selection/hitTesting";
import { resolveSnappedPoint } from "../snaps/ObjectSnapService";
import { parseDirectInput, userPointToWorld } from "./directInput";

type Stage = "pick" | "corner" | "opposite" | "polygon" | "object";

const PICK_TOLERANCE_PIXELS = 8;

const POLYGON_WORDS = ["p", "poly", "polygon", "poligonal"];
const OBJECT_WORDS = ["o", "object", "objeto"];
const RECTANGLE_WORDS = ["r", "rect", "rectangle", "retangular"];
const DELETE_WORDS = ["e", "d", "delete", "excluir", "apagar"];
const CLOSE_WORDS = ["c", "close", "fechar"];

/**
 * Recorta a imagem, como o IMAGECLIP do AutoCAD: escolhe-se a imagem (a selecionada ou um clique nela) e o contorno
 * de recorte — retangular (dois cantos, alinhados aos eixos da imagem), poligonal (`P`, `C` fecha), por objeto (`O`,
 * uma polilinha fechada ou retângulo) — ou se apaga o recorte existente (`E`). O contorno é cortado pela moldura da
 * imagem, então só a parte que cai sobre ela fica. Um comando, um desfazer.
 */
export class ImageClipTool implements CadTool {
  readonly id = "imageClip";
  readonly name = "Clip image";
  readonly aliases = ["imageclip", "iclip", "recortarimagem"];

  private stage: Stage = "pick";
  private imageId: string | null = null;
  private corner: Point2D | null = null;
  private polygon: Point2D[] = [];

  claimsCommandInput(input: string): boolean {
    const word = input.trim().toLowerCase();

    if (this.stage === "pick") {
      return false;
    }

    if (this.stage === "polygon") {
      return CLOSE_WORDS.includes(word) || RECTANGLE_WORDS.includes(word) || DELETE_WORDS.includes(word);
    }

    return [...POLYGON_WORDS, ...OBJECT_WORDS, ...RECTANGLE_WORDS, ...DELETE_WORDS].includes(word);
  }

  getSnapReferencePoint(): Point2D | null {
    return this.stage === "opposite" ? this.corner : this.stage === "polygon" ? this.polygon[this.polygon.length - 1] ?? null : null;
  }

  activate(context: ToolContext): void {
    this.reset(context);
    const selected = this.selectedImages(context);

    if (selected.length === 1) {
      this.choose(selected[0]!, context);
      return;
    }

    context.showMessage("[Recortar imagem] Selecione a imagem (clique nela).");
  }

  deactivate(context: ToolContext): void {
    this.reset(context);
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (event.button !== "primary") {
      return TOOL_RESULT_NONE;
    }

    if (this.stage === "pick") {
      return this.pickImage(event, context);
    }

    if (this.stage === "object") {
      return this.pickOutlineObject(event, context);
    }

    return this.point(resolveSnappedPoint(event, context, undefined, this.getSnapReferencePoint() ?? undefined), context);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const image = this.image(context);

    if (image === null || (this.stage !== "opposite" && this.stage !== "polygon")) {
      return TOOL_RESULT_NONE;
    }

    const point = resolveSnappedPoint(event, context, undefined, this.getSnapReferencePoint() ?? undefined);
    const outline = this.stage === "opposite" ? this.rectangle(image, this.corner!, point) : [...this.polygon, point];

    if (outline === null) {
      return TOOL_RESULT_NONE;
    }

    const preview: CadPreview = {
      type: "ghostEntities",
      entities: [{ id: "image_clip_preview", layerId: image.layerId, type: "polyline", closed: this.stage === "opposite", points: outline }]
    };
    context.setPreview(preview);

    return { type: "preview", preview };
  }

  onPointerUp(_event: ToolPointerEvent, _context: ToolContext): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onKeyDown(event: ToolKeyboardEvent, context: ToolContext): ToolResult {
    if (event.key === "Enter" && this.stage === "polygon") {
      return this.closePolygon(context);
    }

    if (event.key !== "Escape") {
      return TOOL_RESULT_NONE;
    }

    // Com um contorno em andamento, o primeiro Esc o descarta; senão o comando termina.
    if (this.stage === "opposite" || this.stage === "polygon" || this.stage === "object") {
      this.corner = null;
      this.polygon = [];
      this.stage = "corner";
      context.clearPreview();
      context.showMessage(this.cornerPrompt());

      return TOOL_RESULT_NONE;
    }

    this.deactivate(context);
    context.showMessage("[Recortar imagem] Comando encerrado.");

    return { type: "cancel" };
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    const word = input.trim().toLowerCase();

    if (this.stage === "pick") {
      return word.length === 0 ? TOOL_RESULT_NONE : this.fail(context, "[Recortar imagem] Selecione a imagem (clique nela).");
    }

    if (DELETE_WORDS.includes(word)) {
      return this.deleteClip(context);
    }

    if (CLOSE_WORDS.includes(word) && this.stage === "polygon") {
      return this.closePolygon(context);
    }

    if (POLYGON_WORDS.includes(word)) {
      this.corner = null;
      this.polygon = [];
      this.stage = "polygon";
      context.clearPreview();
      context.showMessage("[Recortar imagem] Clique os vértices do contorno; C ou Enter fecha, Esc descarta.");

      return TOOL_RESULT_NONE;
    }

    if (OBJECT_WORDS.includes(word)) {
      this.corner = null;
      this.polygon = [];
      this.stage = "object";
      context.clearPreview();
      context.showMessage("[Recortar imagem] Clique uma polilinha fechada ou um retângulo para usar como contorno.");

      return TOOL_RESULT_NONE;
    }

    if (RECTANGLE_WORDS.includes(word)) {
      this.corner = null;
      this.polygon = [];
      this.stage = "corner";
      context.clearPreview();
      context.showMessage(this.cornerPrompt());

      return TOOL_RESULT_NONE;
    }

    const parsed = parseDirectInput(input);

    if (parsed.kind === "absolute") {
      return this.point(userPointToWorld(parsed.point, context.unitScale), context);
    }

    return parsed.kind === "empty"
      ? this.stage === "polygon"
        ? this.closePolygon(context)
        : TOOL_RESULT_NONE
      : this.fail(context, "[Recortar imagem] Clique o ponto, digite x,y ou uma opção: P (poligonal), O (objeto), R (retangular), E (excluir recorte).");
  }

  private point(point: Point2D, context: ToolContext): ToolResult {
    const image = this.image(context);

    if (image === null) {
      return TOOL_RESULT_NONE;
    }

    if (this.stage === "corner") {
      this.corner = point;
      this.stage = "opposite";
      context.showMessage("[Recortar imagem] Clique o canto oposto do recorte retangular.");

      return TOOL_RESULT_NONE;
    }

    if (this.stage === "opposite") {
      const outline = this.rectangle(image, this.corner!, point);

      return outline === null ? this.fail(context, "[Recortar imagem] Os dois cantos precisam formar uma área.") : this.apply(image, outline, context);
    }

    if (this.stage === "polygon") {
      this.polygon = [...this.polygon, point];
      context.showMessage(`[Recortar imagem] ${this.polygon.length} vértice(s). Clique o próximo ou digite C (ou Enter) para fechar.`);

      return TOOL_RESULT_NONE;
    }

    return TOOL_RESULT_NONE;
  }

  private pickImage(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const id = findNearestEntityId(context.document, { worldPoint: event.worldPoint, toleranceWorld: PICK_TOLERANCE_PIXELS / context.viewport.scale });
    const entity = id === null ? undefined : context.document.entities.find((item) => item.id === id);

    if (entity === undefined || !isImageEntity(entity)) {
      return id === null ? TOOL_RESULT_NONE : this.fail(context, "[Recortar imagem] Esse objeto não é uma imagem.");
    }

    this.choose(entity, context);

    return TOOL_RESULT_NONE;
  }

  private pickOutlineObject(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const image = this.image(context);
    const id = findNearestEntityId(context.document, { worldPoint: event.worldPoint, toleranceWorld: PICK_TOLERANCE_PIXELS / context.viewport.scale });
    const entity = id === null ? undefined : context.document.entities.find((item) => item.id === id);

    if (image === null || entity === undefined) {
      return TOOL_RESULT_NONE;
    }

    const outline = closedOutline(entity);

    return outline === null ? this.fail(context, "[Recortar imagem] Use uma polilinha fechada ou um retângulo.") : this.apply(image, outline, context);
  }

  private closePolygon(context: ToolContext): ToolResult {
    const image = this.image(context);

    if (image === null) {
      return TOOL_RESULT_NONE;
    }

    if (this.polygon.length < 3) {
      return this.fail(context, "[Recortar imagem] O contorno precisa de ao menos 3 vértices.");
    }

    return this.apply(image, this.polygon, context);
  }

  // O contorno (no desenho) vira polígono em pixels, cortado pela moldura; sobre ela só fica a parte que cai na imagem.
  private apply(image: ImageEntity, outline: ReadonlyArray<Point2D>, context: ToolContext): ToolResult {
    const pixels: Point2D[] = [];

    for (const point of outline) {
      const pixel = imageWorldToPixel(image, point);

      if (pixel === null) {
        return this.fail(context, "[Recortar imagem] A imagem está sem área (escala zero).");
      }

      pixels.push(pixel);
    }

    if (!isSimplePolygon(pixels)) {
      return this.fail(context, "[Recortar imagem] O contorno não pode se cruzar.");
    }

    const clip = clipPolygonToRect(pixels, { minX: 0, minY: 0, maxX: image.width, maxY: image.height });

    if (clip.length < 3) {
      return this.fail(context, "[Recortar imagem] O contorno não cobre nenhuma parte da imagem.");
    }

    return this.commit(image, { ...image, clip }, "[Recortar imagem] Imagem recortada.", context);
  }

  private deleteClip(context: ToolContext): ToolResult {
    const image = this.image(context);

    if (image === null) {
      return TOOL_RESULT_NONE;
    }

    if (image.clip === undefined) {
      return this.fail(context, "[Recortar imagem] Esta imagem não tem recorte.");
    }

    const { clip: _clip, ...rest } = image;

    return this.commit(image, rest, "[Recortar imagem] Recorte excluído.", context);
  }

  private commit(original: ImageEntity, updated: ImageEntity, message: string, context: ToolContext): ToolResult {
    context.executeCommand(new ReplaceEntitiesCommand([original], [updated], updated.clip === undefined ? "Removes the clip of an image." : "Clips an image."));
    context.clearPreview();
    context.selectEntities([original.id]);
    context.showMessage(message);
    this.reset(context);

    return { type: "complete" };
  }

  private choose(image: ImageEntity, context: ToolContext): void {
    this.imageId = image.id;
    this.stage = "corner";
    context.selectEntities([image.id]);
    context.showMessage(this.cornerPrompt());
  }

  private cornerPrompt(): string {
    return "[Recortar imagem] Clique o primeiro canto do recorte retangular, ou digite P (poligonal), O (objeto) ou E (excluir recorte).";
  }

  // O retângulo é alinhado aos eixos da imagem (como no AutoCAD), mesmo com a imagem girada: os dois cantos viram
  // pixels, o retângulo é feito em pixels e volta ao desenho.
  private rectangle(image: ImageEntity, a: Point2D, b: Point2D): Point2D[] | null {
    const first = imageWorldToPixel(image, a);
    const second = imageWorldToPixel(image, b);

    if (first === null || second === null || Math.abs(first.x - second.x) < 1e-9 || Math.abs(first.y - second.y) < 1e-9) {
      return null;
    }

    const minX = Math.min(first.x, second.x);
    const maxX = Math.max(first.x, second.x);
    const minY = Math.min(first.y, second.y);
    const maxY = Math.max(first.y, second.y);

    return [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }].map((pixel) => imagePixelToWorld(image, pixel));
  }

  private image(context: ToolContext): ImageEntity | null {
    const entity = this.imageId === null ? undefined : context.document.entities.find((item) => item.id === this.imageId);

    return entity !== undefined && isImageEntity(entity) ? entity : null;
  }

  private selectedImages(context: ToolContext): ImageEntity[] {
    const ids = new Set(context.selection.entityIds);

    return context.document.entities.filter((entity): entity is ImageEntity => isImageEntity(entity) && ids.has(entity.id));
  }

  private fail(context: ToolContext, message: string): ToolResult {
    context.showMessage(message);

    return { type: "error", message };
  }

  private reset(context: ToolContext): void {
    this.stage = "pick";
    this.imageId = null;
    this.corner = null;
    this.polygon = [];
    context.clearPreview();
  }
}

// Contorno de uma polilinha fechada ou de um retângulo (com rotação); null para outros objetos.
function closedOutline(entity: CadEntity): Point2D[] | null {
  if (entity.type === "polyline" && entity.closed === true && entity.points.length >= 3) {
    return [...entity.points];
  }

  if (entity.type === "rectangle") {
    const rotation = entity.rotation ?? 0;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);

    return [
      { x: 0, y: 0 },
      { x: entity.width, y: 0 },
      { x: entity.width, y: entity.height },
      { x: 0, y: entity.height }
    ].map((corner) => ({ x: entity.x + corner.x * cos - corner.y * sin, y: entity.y + corner.x * sin + corner.y * cos }));
  }

  return null;
}
