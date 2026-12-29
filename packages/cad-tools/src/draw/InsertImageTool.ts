import { InsertImageCommand, createImageEntity, imageDefinitionOf, type CadImageDefinition, type ImageEntity } from "@cad-web/cad-core";
import { visualDegreesToWorldRadians, type Point2D } from "@cad-web/cad-geometry";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import type { CadPreview, ToolResult } from "../contracts/ToolResult";
import { TOOL_RESULT_NONE } from "../contracts/ToolResult";
import { parseDirectInput, userPointToWorld } from "./directInput";
import { resolveSnappedPoint } from "../snaps/ObjectSnapService";

type Stage = "point" | "size";

// Opção do estágio de tamanho: "r=45" (graus no sentido anti-horário do AutoCAD) para a largura digitada.
const ROTATION_PATTERN = /^(?:r|rot|rotate)\s*=?\s*([-+]?\d*\.?\d+(?:e[-+]?\d+)?)$/i;

// Um pixel mede 25,4/96 mm (96 pontos por polegada, a referência das telas) quando o arquivo não traz resolução.
const MM_PER_PIXEL = 25.4 / 96;

// Abaixo desta distância o segundo clique não define largura: vale o tamanho natural.
const MIN_CLICK_WIDTH = 1e-6;

/**
 * Insere uma imagem, como o IMAGEATTACH do AutoCAD: o app escolhe o arquivo e a definição entra no desenho antes
 * (`presetImage`); a ferramenta pede o ponto de inserção (canto inferior esquerdo) e depois a largura. O segundo
 * ponto define largura e giro de uma vez (a imagem acompanha o cursor); digitar um número dá a largura na unidade de
 * trabalho (com `r=ângulo` para o giro) e Enter vazio usa o tamanho natural (96 pixels por polegada). A altura segue
 * a proporção do arquivo. A imagem entra na camada ativa e fica selecionada.
 */
export class InsertImageTool implements CadTool {
  readonly id = "insertImage";
  readonly name = "Insert image";
  // O registro compara em minúsculas, então o id em camelCase também entra como apelido (como nas demais ferramentas).
  readonly aliases = ["insertimage", "imageattach", "iattach", "imagem", "inseririmagem", "image"];

  private imageId: string | null = null;
  private presetImageId: string | null = null;
  private onFinish: ((placed: number) => void) | null = null;
  private stage: Stage = "point";
  private insertion: Point2D | null = null;
  private rotationDegrees = 0;
  private cursor: Point2D | null = null;

  // O app escolhe o arquivo antes de ativar a ferramenta. `onFinish` é chamado uma vez, ao terminar ou sair, com 1 se a
  // imagem foi inserida e 0 se não (o app desfaz a definição trazida só para essa inserção).
  presetImage(imageId: string | null, onFinish?: (placed: number) => void): void {
    this.presetImageId = imageId;
    this.onFinish = onFinish ?? null;
  }

  claimsCommandInput(input: string): boolean {
    return this.stage === "size" && ROTATION_PATTERN.test(input.trim());
  }

  getSnapReferencePoint(): Point2D | null {
    return this.stage === "size" ? this.insertion : null;
  }

  activate(context: ToolContext): void {
    this.stage = "point";
    this.insertion = null;
    this.cursor = null;
    this.rotationDegrees = 0;
    this.imageId = this.presetImageId;
    this.presetImageId = null;
    context.clearPreview();

    if (this.imageId === null || this.definition(context) === null) {
      this.imageId = null;
      context.showMessage("[Imagem] Escolha o arquivo pelo botão Imagem (aba Inserir).");
      return;
    }

    context.showMessage(this.pointPrompt());
  }

  deactivate(context: ToolContext): void {
    this.stage = "point";
    this.insertion = null;
    this.cursor = null;
    this.imageId = null;
    context.clearPreview();
    this.finish(0);
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (event.button !== "primary" || this.imageId === null) {
      return TOOL_RESULT_NONE;
    }

    if (this.stage === "point") {
      return this.chooseInsertion(resolveSnappedPoint(event, context), context);
    }

    return this.placeByPoint(resolveSnappedPoint(event, context, undefined, this.insertion ?? undefined), context);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (this.imageId === null) {
      return TOOL_RESULT_NONE;
    }

    if (this.stage === "point") {
      this.cursor = resolveSnappedPoint(event, context);

      return this.preview(this.cursor, this.naturalWidth(context), 0, context);
    }

    const point = resolveSnappedPoint(event, context, undefined, this.insertion ?? undefined);
    this.cursor = point;
    const insertion = this.insertion!;
    const width = Math.hypot(point.x - insertion.x, point.y - insertion.y);

    return width < MIN_CLICK_WIDTH ? this.preview(insertion, this.naturalWidth(context), 0, context) : this.preview(insertion, width, Math.atan2(point.y - insertion.y, point.x - insertion.x), context);
  }

  onPointerUp(_event: ToolPointerEvent, _context: ToolContext): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onKeyDown(event: ToolKeyboardEvent, context: ToolContext): ToolResult {
    if (event.key !== "Escape") {
      return TOOL_RESULT_NONE;
    }

    // Com o ponto já dado, o primeiro Esc volta a pedi-lo; sem ele, encerra o comando.
    if (this.stage === "size") {
      this.stage = "point";
      this.insertion = null;
      context.clearPreview();
      context.showMessage(this.pointPrompt());

      return TOOL_RESULT_NONE;
    }

    this.deactivate(context);
    context.showMessage("[Imagem] Comando encerrado.");

    return { type: "cancel" };
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    if (this.imageId === null) {
      return this.fail(context, "[Imagem] Escolha o arquivo pelo botão Imagem (aba Inserir).");
    }

    const text = input.trim();
    const rotation = ROTATION_PATTERN.exec(text);

    if (rotation !== null) {
      this.rotationDegrees = Number(rotation[1]);
      context.showMessage(this.sizePrompt(context));

      return this.insertion !== null ? this.preview(this.insertion, this.naturalWidth(context), visualDegreesToWorldRadians(this.rotationDegrees), context) : TOOL_RESULT_NONE;
    }

    const parsed = parseDirectInput(text);

    if (this.stage === "point") {
      if (parsed.kind === "absolute") {
        return this.chooseInsertion(userPointToWorld(parsed.point, context.unitScale), context);
      }

      return parsed.kind === "empty" ? TOOL_RESULT_NONE : this.fail(context, "[Imagem] Clique o ponto de inserção ou digite x,y.");
    }

    if (parsed.kind === "empty") {
      return this.place(this.naturalWidth(context), visualDegreesToWorldRadians(this.rotationDegrees), context);
    }

    if (parsed.kind === "distance") {
      return this.place(parsed.value * context.unitScale, visualDegreesToWorldRadians(this.rotationDegrees), context);
    }

    if (parsed.kind === "absolute") {
      return this.placeByPoint(userPointToWorld(parsed.point, context.unitScale), context);
    }

    return this.fail(context, "[Imagem] Digite a largura, r=ângulo, ou clique o segundo ponto. Enter usa o tamanho natural.");
  }

  private chooseInsertion(point: Point2D, context: ToolContext): ToolResult {
    this.insertion = point;
    this.stage = "size";
    context.showMessage(this.sizePrompt(context));

    return this.preview(point, this.naturalWidth(context), 0, context);
  }

  private placeByPoint(point: Point2D, context: ToolContext): ToolResult {
    const insertion = this.insertion;

    if (insertion === null) {
      return TOOL_RESULT_NONE;
    }

    const width = Math.hypot(point.x - insertion.x, point.y - insertion.y);

    // Segundo ponto em cima do primeiro: sem direção nem largura, vale o tamanho natural.
    return width < MIN_CLICK_WIDTH
      ? this.place(this.naturalWidth(context), visualDegreesToWorldRadians(this.rotationDegrees), context)
      : this.place(width, Math.atan2(point.y - insertion.y, point.x - insertion.x), context);
  }

  private place(width: number, rotation: number, context: ToolContext): ToolResult {
    const insertion = this.insertion;
    const definition = this.definition(context);

    if (insertion === null || definition === null || !(width > 0)) {
      return this.fail(context, "[Imagem] A largura precisa ser maior que zero.");
    }

    const entity = this.entity(definition, insertion, width, rotation, `image_${uniqueSuffix()}`, context);
    const command = new InsertImageCommand(entity);

    context.executeCommand(command);
    context.clearPreview();
    context.selectEntities([entity.id]);
    context.showMessage("[Imagem] Imagem inserida.");
    this.stage = "point";
    this.insertion = null;
    this.imageId = null;
    this.finish(1);

    return { type: "complete" };
  }

  private entity(definition: CadImageDefinition, insertion: Point2D, width: number, rotation: number, id: string, context: ToolContext): ImageEntity {
    return createImageEntity({
      id,
      layerId: context.document.activeLayerId,
      imageId: definition.id,
      widthPixels: definition.width!,
      heightPixels: definition.height!,
      insertion,
      width,
      ...(rotation !== 0 ? { rotation } : {})
    });
  }

  private preview(insertion: Point2D, width: number, rotation: number, context: ToolContext): ToolResult {
    const definition = this.definition(context);

    if (definition === null || !(width > 0)) {
      return TOOL_RESULT_NONE;
    }

    const preview: CadPreview = { type: "ghostEntities", entities: [this.entity(definition, insertion, width, rotation, "image_preview", context)] };
    context.setPreview(preview);

    return { type: "preview", preview };
  }

  // A definição precisa estar no desenho e ter o tamanho do arquivo em pixels (o app mede ao trazer o arquivo).
  private definition(context: ToolContext): CadImageDefinition | null {
    if (this.imageId === null) {
      return null;
    }

    const definition = imageDefinitionOf(context.document, this.imageId);

    return definition !== undefined && definition.width !== undefined && definition.height !== undefined && definition.width > 0 && definition.height > 0 ? definition : null;
  }

  private naturalWidth(context: ToolContext): number {
    return (this.definition(context)?.width ?? 1) * MM_PER_PIXEL;
  }

  private pointPrompt(): string {
    return "[Imagem] Clique o ponto de inserção (canto inferior esquerdo) ou digite x,y.";
  }

  private sizePrompt(context: ToolContext): string {
    const natural = this.naturalWidth(context) / context.unitScale;

    return `[Imagem] Clique o segundo ponto (largura e giro), digite a largura, r=ângulo (agora ${this.rotationDegrees}°) ou Enter para o tamanho natural (${format(natural)}).`;
  }

  private fail(context: ToolContext, message: string): ToolResult {
    context.showMessage(message);

    return { type: "error", message };
  }

  private finish(placed: number): void {
    const callback = this.onFinish;
    this.onFinish = null;
    callback?.(placed);
  }
}

function format(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

function uniqueSuffix(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
}
