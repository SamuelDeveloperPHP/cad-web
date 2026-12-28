import { CreateEntityCommand, profileViewAt, type LevelMarkEntity, type LevelValue } from "@cad-web/cad-core";
import { convertUnit, defaultLevelTextPoint, elevationFromReference, formatLevel, type LevelReference, type LevelSymbol, type Point2D } from "@cad-web/cad-geometry";
import type { CadTool, ToolMenuItem } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import { TOOL_RESULT_NONE, type ToolResult } from "../contracts/ToolResult";
import { parseDirectInput, userPointToWorld } from "../draw/directInput";
import { resolveSnappedPoint } from "../snaps/ObjectSnapService";
import { activeLayerLocked, annotationTextHeight, CONTOUR_PICK_PIXELS, parseTypedNumber, terrainLayersOf, terrainSampler } from "./shared";

export type LevelMarkMode = "terrain" | "manual" | "reference";

type Stage = "point" | "elevation" | "text" | "referencePoint" | "referenceElevation" | "height" | "label" | "prefix";

const OPTIONS: Readonly<Record<string, string>> = {
  planta: "plan", pl: "plan",
  corte: "section", co: "section", vista: "section",
  terreno: "terrain", te: "terrain",
  manual: "manual", ma: "manual",
  referencia: "reference", "referência": "reference", ref: "reference",
  altura: "height", h: "height",
  descricao: "label", "descrição": "label", d: "label",
  prefixo: "prefix", pre: "prefix"
};

/**
 * Cota de nível: clica o ponto cotado e depois onde fica o texto (Enter usa a posição padrão). A cota vem do
 * terreno (ponto, curva de nível ou TIN), é digitada, ou — em cortes e vistas — é medida a partir de uma
 * referência vertical (nos perfis de um alinhamento a referência é reconhecida sozinha).
 */
export class LevelMarkTool implements CadTool {
  readonly id = "levelMark";
  readonly name = "Cota de nível";
  readonly aliases = ["levelmark", "cotanivel", "cotadenivel", "nivel", "nível", "cn"];

  // Preferências que valem de uma inserção para outra.
  private symbol: LevelSymbol = "plan";
  private mode: LevelMarkMode = "terrain";
  private decimals = 2;
  private textHeight: number | null = null;
  private label = "";
  private prefix = "";
  private lastElevation = 0;
  private reference: LevelReference | null = null;

  private stage: Stage = "point";
  private position: Point2D | null = null;
  private value: LevelValue | null = null;

  getSettings(): Readonly<{ symbol: LevelSymbol; mode: LevelMarkMode; decimals: number; textHeight: number | null; label: string; prefix: string }> {
    return { symbol: this.symbol, mode: this.mode, decimals: this.decimals, textHeight: this.textHeight, label: this.label, prefix: this.prefix };
  }

  activate(context: ToolContext): void {
    this.restart(context);
  }

  deactivate(context: ToolContext): void {
    this.position = null;
    this.value = null;
    this.stage = "point";
    context.clearPreview();
  }

  acceptsFreeText(): boolean {
    return this.stage === "label" || this.stage === "prefix";
  }

  claimsCommandInput(input: string): boolean {
    const text = input.trim().toLowerCase();

    // Valores digitados são sempre da ferramenta; as opções só ao escolher o ponto.
    if (this.stage === "elevation" || this.stage === "referenceElevation" || this.stage === "height") return parseTypedNumber(text) !== null;

    return (this.stage === "point" || this.stage === "referencePoint") && (text in OPTIONS || /^casas\s*\d$/.test(text));
  }

  getContextMenu(): ReadonlyArray<ToolMenuItem> {
    return [
      { label: "Símbolo de planta", command: "planta", checked: this.symbol === "plan" },
      { label: "Símbolo de corte/vista", command: "corte", checked: this.symbol === "section" },
      { label: "Cota do terreno", command: "terreno", checked: this.mode === "terrain", separatorBefore: true },
      { label: "Cota digitada", command: "manual", checked: this.mode === "manual" },
      { label: "Cota por referência vertical", command: "referencia", checked: this.mode === "reference" },
      { label: "Altura do texto…", command: "altura", separatorBefore: true },
      { label: "Descrição…", command: "descricao" },
      { label: "Prefixo…", command: "prefixo" },
      { label: "2 casas decimais", command: "casas 2", checked: this.decimals === 2, separatorBefore: true },
      { label: "3 casas decimais", command: "casas 3", checked: this.decimals === 3 }
    ];
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (event.button !== "primary") return TOOL_RESULT_NONE;

    return this.acceptPoint(resolveSnappedPoint(event, context), context);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const point = resolveSnappedPoint(event, context);

    if (this.stage === "point") {
      const mark = this.valueAt(point, context);

      return mark === null ? this.clear(context) : this.preview(context, this.entity(context, "preview", mark.position, mark.value));
    }

    if (this.stage === "text" && this.position !== null && this.value !== null) {
      return this.preview(context, this.entity(context, "preview", this.position, this.value, point));
    }

    return TOOL_RESULT_NONE;
  }

  onPointerUp(): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onKeyDown(event: ToolKeyboardEvent, context: ToolContext): ToolResult {
    if (event.key === "Escape") {
      this.restart(context);
      return { type: "cancel" };
    }

    if (event.key === "Enter") {
      return this.onCommandInput("", context);
    }

    return TOOL_RESULT_NONE;
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    const text = input.trim();
    const lower = text.toLowerCase();

    if (this.stage === "label" || this.stage === "prefix") {
      if (this.stage === "label") this.label = text;
      else this.prefix = input;
      return this.restart(context);
    }

    if (this.stage === "height") {
      const value = parseTypedNumber(text);
      if (text !== "" && (value === null || value <= 0)) return { type: "error", message: "[Cota] A altura deve ser um número maior que zero." };
      if (value !== null) this.textHeight = value * context.unitScale;
      return this.restart(context);
    }

    if (this.stage === "elevation" || this.stage === "referenceElevation") {
      const typed = text === "" ? this.lastElevation : parseTypedNumber(text);

      if (typed === null) return { type: "error", message: "[Cota] Digite a cota em metros (ex.: 12,35)." };

      if (this.stage === "referenceElevation" && this.position !== null) {
        this.reference = { y: this.position.y, elevation: typed, metersPerUnit: convertUnit(1, context.units, "m") };
        this.lastElevation = typed;
        return this.restart(context);
      }

      this.lastElevation = typed;
      this.value = { source: "manual", elevation: typed };
      return this.askText(context);
    }

    if (this.stage === "text") {
      // Enter vazio: texto na posição padrão.
      if (text === "") return this.create(context);

      const parsed = parseDirectInput(text);
      return parsed.kind === "absolute"
        ? this.create(context, userPointToWorld(parsed.point, context.unitScale))
        : { type: "error", message: "[Cota] Clique a posição do texto, digite x,y ou pressione Enter." };
    }

    const decimals = /^casas\s*(\d)$/.exec(lower);

    if (decimals !== null) {
      this.decimals = Number(decimals[1]);
      return this.restart(context);
    }

    const option = OPTIONS[lower];

    if (option === "plan" || option === "section") {
      this.symbol = option;
      return this.restart(context);
    }

    if (option === "terrain" || option === "manual" || option === "reference") {
      this.mode = option;
      // Escolher "referência" de novo permite redefini-la.
      if (option === "reference") this.reference = null;
      return this.restart(context);
    }

    if (option === "height") {
      this.stage = "height";
      context.clearPreview();
      context.showMessage("[Cota] Altura do texto (na unidade de trabalho):");
      return TOOL_RESULT_NONE;
    }

    if (option === "label" || option === "prefix") {
      this.stage = option;
      context.clearPreview();
      context.showMessage(option === "label" ? "[Cota] Descrição sob a cota (Enter vazio remove):" : "[Cota] Prefixo antes do valor, ex.: \"N.A. \" (Enter vazio remove):");
      return TOOL_RESULT_NONE;
    }

    const parsed = parseDirectInput(text);

    if (parsed.kind === "absolute") {
      return this.acceptPoint(userPointToWorld(parsed.point, context.unitScale), context);
    }

    return parsed.kind === "empty" ? TOOL_RESULT_NONE : { type: "error", message: "[Cota] Clique o ponto ou digite x,y." };
  }

  private restart(context: ToolContext): ToolResult {
    this.position = null;
    this.value = null;
    context.clearPreview();

    if (this.mode === "reference" && this.reference === null) {
      this.stage = "referencePoint";
      context.showMessage("[Cota] Referência: clique um ponto de cota conhecida (nos perfis, clique direto o ponto a cotar).");
      return TOOL_RESULT_NONE;
    }

    this.stage = "point";
    const source = this.mode === "terrain" ? "terreno" : this.mode === "manual" ? "digitada" : "referência";
    context.showMessage(`[Cota] Ponto a cotar (${this.symbol === "plan" ? "planta" : "corte"}, cota ${source}) — opções: planta, corte, terreno, manual, referencia, altura, descricao, casas 3`);
    return TOOL_RESULT_NONE;
  }

  // A cota que o ponto teria agora; null quando ela ainda precisa ser digitada. Perto de uma curva de nível, o
  // ponto cotado encosta na curva.
  private valueAt(point: Point2D, context: ToolContext): Readonly<{ position: Point2D; value: LevelValue }> | null {
    if (this.mode === "manual") return { position: point, value: { source: "manual", elevation: this.lastElevation } };

    if (this.mode === "reference") {
      const view = profileViewAt(context.document, point);
      const reference = view?.reference ?? this.reference;
      return reference === null
        ? null
        : { position: point, value: { source: "reference", reference, ...(view !== null ? { alignmentId: view.alignmentId } : {}) } };
    }

    const layerIds = terrainLayersOf(context);
    const reading = terrainSampler(context.document, layerIds).elevationAt(point, CONTOUR_PICK_PIXELS / context.viewport.scale);
    return reading === null ? null : { position: reading.point, value: { source: "terrain", elevation: reading.elevation, ...(layerIds !== undefined ? { layerIds } : {}) } };
  }

  private acceptPoint(point: Point2D, context: ToolContext): ToolResult {
    if (this.stage === "referencePoint") {
      // Sobre um perfil desenhado não há o que perguntar.
      if (profileViewAt(context.document, point) === null) {
        this.position = point;
        this.stage = "referenceElevation";
        context.showMessage(`[Cota] Cota deste ponto, em metros <${formatLevel(this.lastElevation, this.decimals)}>:`);
        return TOOL_RESULT_NONE;
      }

      this.stage = "point";
    }

    if (this.stage === "text") return this.create(context, point);

    if (this.stage !== "point") return TOOL_RESULT_NONE;

    const mark = this.mode === "manual" ? null : this.valueAt(point, context);
    this.position = mark?.position ?? point;

    if (mark === null) {
      this.stage = "elevation";
      const why = this.mode === "terrain" ? "Sem terreno neste ponto. " : "";
      context.showMessage(`[Cota] ${why}Digite a cota em metros <${formatLevel(this.lastElevation, this.decimals)}>:`);
      return TOOL_RESULT_NONE;
    }

    this.value = mark.value;
    return this.askText(context);
  }

  private askText(context: ToolContext): ToolResult {
    this.stage = "text";
    const value = this.value!;
    const elevation = value.source === "reference" ? elevationFromReference(value.reference, this.position!) : value.elevation;
    context.showMessage(`[Cota] ${formatLevel(elevation, this.decimals)} — clique a posição do texto (Enter = padrão)`);
    return this.preview(context, this.entity(context, "preview", this.position!, value));
  }

  private entity(context: ToolContext, id: string, position: Point2D, value: LevelValue, textPoint?: Point2D): LevelMarkEntity {
    const textHeight = annotationTextHeight(context, this.textHeight);

    return {
      id,
      type: "annotation",
      kind: "level",
      layerId: context.document.activeLayerId || "layer_0",
      position,
      textPoint: textPoint ?? defaultLevelTextPoint(this.symbol, position, textHeight),
      textHeight,
      symbol: this.symbol,
      value,
      decimals: this.decimals,
      ...(this.label !== "" ? { label: this.label } : {}),
      ...(this.prefix !== "" ? { prefix: this.prefix } : {})
    };
  }

  private create(context: ToolContext, textPoint?: Point2D): ToolResult {
    if (this.position === null || this.value === null) return TOOL_RESULT_NONE;

    if (activeLayerLocked(context)) {
      this.restart(context);
      return { type: "error", message: "[Cota] A camada ativa está travada." };
    }

    context.executeCommand(new CreateEntityCommand(this.entity(context, `level_${crypto.randomUUID()}`, this.position, this.value, textPoint)));
    this.restart(context);
    return TOOL_RESULT_NONE;
  }

  private preview(context: ToolContext, entity: LevelMarkEntity): ToolResult {
    const preview = { type: "ghostEntities" as const, entities: [entity] };
    context.setPreview(preview);
    return { type: "preview", preview };
  }

  private clear(context: ToolContext): ToolResult {
    context.clearPreview();
    return TOOL_RESULT_NONE;
  }
}
