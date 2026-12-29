import {
  CreateEntityCommand,
  SetBlockClipCommand,
  blockPointToWorld,
  clipRectangle,
  findBlockDefinition,
  isUsableClip,
  worldOutlineToBlockClip,
  worldToBlockPoint,
  type BlockDefinition,
  type BlockReferenceEntity,
  type CadEntity
} from "@cad-web/cad-core";
import { isSimplePolygon, type Point2D } from "@cad-web/cad-geometry";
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
const NEW_WORDS = ["n", "new", "novo"];
const DELETE_WORDS = ["e", "d", "delete", "excluir", "apagar"];
const CLOSE_WORDS = ["c", "close", "fechar"];
const ON_WORDS = ["on", "ligar", "ligado"];
const OFF_WORDS = ["off", "desligar", "desligado"];
const POLYLINE_WORDS = ["g", "gerar", "polilinha", "polyline", "generate"];

/**
 * Recorta uma inserção de bloco ou referência externa, como o XCLIP do AutoCAD: escolhe-se a inserção (a selecionada ou
 * um clique nela) e o contorno — retangular (dois cantos), poligonal (`P`, `C` fecha) ou por objeto (`O`, uma polilinha
 * fechada ou retângulo) —, ou então `ON`/`OFF` (liga e desliga o recorte), `E` (exclui) e `G` (gera uma polilinha com o
 * contorno). O contorno vale só para aquela inserção e acompanha a posição, o giro e a escala dela. Um comando, um desfazer.
 */
export class BlockClipTool implements CadTool {
  readonly id = "xclip";
  readonly name = "Clip block";
  readonly aliases = ["xclip", "xc", "recortarbloco", "recortarreferencia"];

  private stage: Stage = "pick";
  private referenceId: string | null = null;
  private corner: Point2D | null = null;
  private polygon: Point2D[] = [];

  claimsCommandInput(input: string): boolean {
    const word = input.trim().toLowerCase();

    if (this.stage === "pick") {
      return false;
    }

    if (this.stage === "polygon") {
      return CLOSE_WORDS.includes(word) || RECTANGLE_WORDS.includes(word) || DELETE_WORDS.includes(word) || ON_WORDS.includes(word) || OFF_WORDS.includes(word) || POLYLINE_WORDS.includes(word);
    }

    return [...POLYGON_WORDS, ...OBJECT_WORDS, ...RECTANGLE_WORDS, ...NEW_WORDS, ...DELETE_WORDS, ...ON_WORDS, ...OFF_WORDS, ...POLYLINE_WORDS].includes(word);
  }

  getSnapReferencePoint(): Point2D | null {
    return this.stage === "opposite" ? this.corner : this.stage === "polygon" ? this.polygon[this.polygon.length - 1] ?? null : null;
  }

  activate(context: ToolContext): void {
    this.reset(context);
    const selected = this.selectedReferences(context);

    if (selected.length === 1) {
      this.choose(selected[0]!, context);
      return;
    }

    context.showMessage("[XCLIP] Selecione a inserção de bloco ou a referência externa (clique nela).");
  }

  deactivate(context: ToolContext): void {
    this.reset(context);
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (event.button !== "primary") {
      return TOOL_RESULT_NONE;
    }

    if (this.stage === "pick") {
      return this.pickReference(event, context);
    }

    if (this.stage === "object") {
      return this.pickOutlineObject(event, context);
    }

    return this.point(resolveSnappedPoint(event, context, undefined, this.getSnapReferencePoint() ?? undefined), context);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const target = this.target(context);

    if (target === null || (this.stage !== "opposite" && this.stage !== "polygon")) {
      return TOOL_RESULT_NONE;
    }

    const point = resolveSnappedPoint(event, context, undefined, this.getSnapReferencePoint() ?? undefined);
    const outline = this.stage === "opposite" ? this.rectangle(target, this.corner!, point) : [...this.polygon, point];

    if (outline === null) {
      return TOOL_RESULT_NONE;
    }

    const preview: CadPreview = {
      type: "ghostEntities",
      entities: [{ id: "block_clip_preview", layerId: target.reference.layerId, type: "polyline", closed: this.stage === "opposite", points: outline }]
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
    context.showMessage("[XCLIP] Comando encerrado.");

    return { type: "cancel" };
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    const word = input.trim().toLowerCase();

    if (this.stage === "pick") {
      return word.length === 0 ? TOOL_RESULT_NONE : this.fail(context, "[XCLIP] Selecione a inserção de bloco ou a referência externa (clique nela).");
    }

    if (DELETE_WORDS.includes(word)) {
      return this.change({ clip: null }, "[XCLIP] Recorte excluído.", context, "Esta inserção não tem recorte.");
    }

    if (ON_WORDS.includes(word)) {
      return this.change({ off: false }, "[XCLIP] Recorte ligado.", context, "Esta inserção não tem recorte.");
    }

    if (OFF_WORDS.includes(word)) {
      return this.change({ off: true }, "[XCLIP] Recorte desligado: a inserção aparece inteira (o contorno fica guardado).", context, "Esta inserção não tem recorte.");
    }

    if (POLYLINE_WORDS.includes(word)) {
      return this.generatePolyline(context);
    }

    if (CLOSE_WORDS.includes(word) && this.stage === "polygon") {
      return this.closePolygon(context);
    }

    if (POLYGON_WORDS.includes(word)) {
      this.corner = null;
      this.polygon = [];
      this.stage = "polygon";
      context.clearPreview();
      context.showMessage("[XCLIP] Clique os vértices do contorno; C ou Enter fecha, Esc descarta.");

      return TOOL_RESULT_NONE;
    }

    if (OBJECT_WORDS.includes(word)) {
      this.corner = null;
      this.polygon = [];
      this.stage = "object";
      context.clearPreview();
      context.showMessage("[XCLIP] Clique uma polilinha fechada ou um retângulo para usar como contorno.");

      return TOOL_RESULT_NONE;
    }

    if (RECTANGLE_WORDS.includes(word) || NEW_WORDS.includes(word)) {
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
      : this.fail(context, "[XCLIP] Clique o ponto, digite x,y ou uma opção: P (poligonal), O (objeto), R (retangular), ON, OFF, E (excluir), G (gerar polilinha).");
  }

  private point(point: Point2D, context: ToolContext): ToolResult {
    const target = this.target(context);

    if (target === null) {
      return TOOL_RESULT_NONE;
    }

    if (this.stage === "corner") {
      this.corner = point;
      this.stage = "opposite";
      context.showMessage("[XCLIP] Clique o canto oposto do recorte retangular.");

      return TOOL_RESULT_NONE;
    }

    if (this.stage === "opposite") {
      const first = worldToBlockPoint(target.reference, target.definition, this.corner!);
      const second = worldToBlockPoint(target.reference, target.definition, point);

      if (first === null || second === null) {
        return this.fail(context, "[XCLIP] A inserção está sem área (escala zero).");
      }

      const clip = clipRectangle(first, second);

      return isUsableClip(clip) ? this.apply(target, clip, context) : this.fail(context, "[XCLIP] Os dois cantos precisam formar uma área.");
    }

    if (this.stage === "polygon") {
      this.polygon = [...this.polygon, point];
      context.showMessage(`[XCLIP] ${this.polygon.length} vértice(s). Clique o próximo ou digite C (ou Enter) para fechar.`);

      return TOOL_RESULT_NONE;
    }

    return TOOL_RESULT_NONE;
  }

  private pickReference(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const id = findNearestEntityId(context.document, { worldPoint: event.worldPoint, toleranceWorld: PICK_TOLERANCE_PIXELS / context.viewport.scale });
    const entity = id === null ? undefined : context.document.entities.find((item) => item.id === id);

    if (entity === undefined || entity.type !== "block") {
      return id === null ? TOOL_RESULT_NONE : this.fail(context, "[XCLIP] Esse objeto não é uma inserção de bloco nem uma referência externa.");
    }

    this.choose(entity, context);

    return TOOL_RESULT_NONE;
  }

  private pickOutlineObject(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const target = this.target(context);
    const id = findNearestEntityId(context.document, { worldPoint: event.worldPoint, toleranceWorld: PICK_TOLERANCE_PIXELS / context.viewport.scale });
    const entity = id === null ? undefined : context.document.entities.find((item) => item.id === id);

    if (target === null || entity === undefined) {
      return TOOL_RESULT_NONE;
    }

    const outline = closedOutline(entity);

    if (outline === null) {
      return this.fail(context, "[XCLIP] Use uma polilinha fechada ou um retângulo.");
    }

    return this.applyWorldOutline(target, outline, context);
  }

  private closePolygon(context: ToolContext): ToolResult {
    const target = this.target(context);

    if (target === null) {
      return TOOL_RESULT_NONE;
    }

    if (this.polygon.length < 3) {
      return this.fail(context, "[XCLIP] O contorno precisa de ao menos 3 vértices.");
    }

    return this.applyWorldOutline(target, this.polygon, context);
  }

  private applyWorldOutline(target: Target, outline: ReadonlyArray<Point2D>, context: ToolContext): ToolResult {
    const clip = worldOutlineToBlockClip(target.reference, target.definition, outline);

    if (clip === null) {
      return this.fail(context, "[XCLIP] A inserção está sem área (escala zero).");
    }

    return this.apply(target, clip, context);
  }

  private apply(target: Target, clip: ReadonlyArray<Point2D>, context: ToolContext): ToolResult {
    if (!isUsableClip(clip)) {
      return this.fail(context, "[XCLIP] O contorno precisa de 3 ou mais vértices e de área.");
    }

    if (!isSimplePolygon([...clip])) {
      return this.fail(context, "[XCLIP] O contorno não pode se cruzar.");
    }

    return this.commit(target.reference, new SetBlockClipCommand(target.reference.id, { clip, off: false }), "[XCLIP] Inserção recortada.", context);
  }

  private change(change: { clip?: null; off?: boolean }, message: string, context: ToolContext, noClip: string): ToolResult {
    const target = this.target(context);

    if (target === null) {
      return TOOL_RESULT_NONE;
    }

    if (target.reference.clip === undefined) {
      return this.fail(context, `[XCLIP] ${noClip}`);
    }

    return this.commit(target.reference, new SetBlockClipCommand(target.reference.id, change), message, context);
  }

  // Gera uma polilinha fechada com o contorno do recorte (no desenho), na camada ativa; o recorte continua.
  private generatePolyline(context: ToolContext): ToolResult {
    const target = this.target(context);

    if (target === null) {
      return TOOL_RESULT_NONE;
    }

    const clip = target.reference.clip;

    if (clip === undefined) {
      return this.fail(context, "[XCLIP] Esta inserção não tem recorte.");
    }

    const points = clip.map((point) => blockPointToWorld(target.reference, target.definition, point));
    const command = new CreateEntityCommand({
      id: `clip_outline_${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`}`,
      type: "polyline",
      layerId: context.document.activeLayerId,
      points,
      closed: true
    });

    return this.commit(target.reference, command, "[XCLIP] Polilinha gerada com o contorno do recorte.", context);
  }

  private commit(reference: BlockReferenceEntity, command: SetBlockClipCommand | CreateEntityCommand, message: string, context: ToolContext): ToolResult {
    context.executeCommand(command);
    context.clearPreview();
    context.selectEntities([reference.id]);
    context.showMessage(message);
    this.reset(context);

    return { type: "complete" };
  }

  private choose(reference: BlockReferenceEntity, context: ToolContext): void {
    if (findBlockDefinition(context.document.blocks, reference.blockName) === undefined) {
      this.fail(context, `[XCLIP] "${reference.blockName}" não está carregada: não há o que recortar.`);
      return;
    }

    this.referenceId = reference.id;
    this.stage = "corner";
    context.selectEntities([reference.id]);
    context.showMessage(this.cornerPrompt());
  }

  private cornerPrompt(): string {
    return "[XCLIP] Clique o primeiro canto do recorte retangular, ou digite P (poligonal), O (objeto), ON, OFF, E (excluir) ou G (gerar polilinha).";
  }

  // O retângulo vale nos eixos da definição (como no AutoCAD): os dois cantos viram coordenadas da definição.
  // Para o fantasma, volta ao desenho.
  private rectangle(target: Target, a: Point2D, b: Point2D): Point2D[] | null {
    const first = worldToBlockPoint(target.reference, target.definition, a);
    const second = worldToBlockPoint(target.reference, target.definition, b);

    if (first === null || second === null || Math.abs(first.x - second.x) < 1e-9 || Math.abs(first.y - second.y) < 1e-9) {
      return null;
    }

    return clipRectangle(first, second).map((point) => blockPointToWorld(target.reference, target.definition, point));
  }

  private target(context: ToolContext): Target | null {
    const entity = this.referenceId === null ? undefined : context.document.entities.find((item) => item.id === this.referenceId);

    if (entity === undefined || entity.type !== "block") {
      return null;
    }

    const definition = findBlockDefinition(context.document.blocks, entity.blockName);

    return definition === undefined ? null : { reference: entity, definition };
  }

  private selectedReferences(context: ToolContext): BlockReferenceEntity[] {
    const ids = new Set(context.selection.entityIds);

    return context.document.entities.filter((entity): entity is BlockReferenceEntity => entity.type === "block" && ids.has(entity.id));
  }

  private fail(context: ToolContext, message: string): ToolResult {
    context.showMessage(message);

    return { type: "error", message };
  }

  private reset(context: ToolContext): void {
    this.stage = "pick";
    this.referenceId = null;
    this.corner = null;
    this.polygon = [];
    context.clearPreview();
  }
}

type Target = Readonly<{ reference: BlockReferenceEntity; definition: BlockDefinition }>;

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
