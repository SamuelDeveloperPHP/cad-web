import { CreateEntityCommand, profileViewAt, slopeMarkText, type SlopeMarkEntity, type SlopeValue } from "@cad-web/cad-core";
import { convertUnit, type Point2D, type SlopeFormat } from "@cad-web/cad-geometry";
import type { CadTool, ToolMenuItem } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import { TOOL_RESULT_NONE, type ToolResult } from "../contracts/ToolResult";
import { parseDirectInput, userPointToWorld } from "../draw/directInput";
import { resolveSnappedPoint } from "../snaps/ObjectSnapService";
import { activeLayerLocked, annotationTextHeight, CONTOUR_PICK_PIXELS, parseTypedNumber, terrainLayersOf, terrainSampler } from "./shared";

export type SlopeMode = "terrain" | "view" | "manual";

type Stage = "start" | "end" | "startElevation" | "endElevation" | "rise" | "position" | "exaggeration" | "height";

const OPTIONS: Readonly<Record<string, string>> = {
  terreno: "terrain", te: "terrain",
  vista: "view", perfil: "view", corte: "view", vi: "view",
  manual: "manual", ma: "manual",
  porcentagem: "percent", "%": "percent",
  talude: "ratio", vh: "ratio",
  graus: "degrees", gr: "degrees",
  sinal: "arrow",
  cotas: "elevations",
  exagero: "exaggeration", ex: "exaggeration",
  altura: "height", h: "height"
};

/**
 * Declividade: clica os dois pontos e, se quiser, onde fica a seta (Enter = no meio). As cotas vêm do terreno
 * (ou são digitadas), do próprio desenho em perfis e cortes, ou a declividade é digitada em porcentagem.
 */
export class SlopeMarkTool implements CadTool {
  readonly id = "slopeMark";
  readonly name = "Declividade";
  readonly aliases = ["slopemark", "declividade", "decl", "inclinacao", "inclinação"];

  private mode: SlopeMode = "terrain";
  private format: SlopeFormat = "percent";
  private decimals = 2;
  private forward = false;
  private showElevations = false;
  private exaggeration = 1;
  private textHeight: number | null = null;
  private lastRise = 0.02;

  private stage: Stage = "start";
  private start: Point2D | null = null;
  private end: Point2D | null = null;
  private startElevation = 0;
  private endElevation = 0;
  private value: SlopeValue | null = null;

  getSettings(): Readonly<{ mode: SlopeMode; format: SlopeFormat; forward: boolean; showElevations: boolean; exaggeration: number }> {
    return { mode: this.mode, format: this.format, forward: this.forward, showElevations: this.showElevations, exaggeration: this.exaggeration };
  }

  activate(context: ToolContext): void {
    this.restart(context);
  }

  deactivate(context: ToolContext): void {
    this.start = null;
    this.end = null;
    this.value = null;
    this.stage = "start";
    context.clearPreview();
  }

  getSnapReferencePoint(): Point2D | null {
    return this.stage === "end" ? this.start : null;
  }

  claimsCommandInput(input: string): boolean {
    const text = input.trim().toLowerCase();

    if (this.stage === "start") return text in OPTIONS;

    return this.stage !== "end" && this.stage !== "position" && parseTypedNumber(text) !== null;
  }

  getContextMenu(): ReadonlyArray<ToolMenuItem> {
    return [
      { label: "Cotas do terreno ou digitadas", command: "terreno", checked: this.mode === "terrain" },
      { label: "Medir no perfil/corte", command: "vista", checked: this.mode === "view" },
      { label: "Digitar a declividade", command: "manual", checked: this.mode === "manual" },
      { label: "Porcentagem", command: "porcentagem", checked: this.format === "percent", separatorBefore: true },
      { label: "Talude V:H", command: "talude", checked: this.format === "ratio" },
      { label: "Graus", command: "graus", checked: this.format === "degrees" },
      { label: "Sinal no sentido 1º → 2º ponto", command: "sinal", checked: this.forward, separatorBefore: true },
      { label: "Escrever as cotas", command: "cotas", checked: this.showElevations },
      { label: "Exagero vertical…", command: "exagero", separatorBefore: true },
      { label: "Altura do texto…", command: "altura" }
    ];
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (event.button !== "primary") return TOOL_RESULT_NONE;

    return this.acceptPoint(resolveSnappedPoint(event, context, undefined, this.getSnapReferencePoint() ?? undefined), context);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const point = resolveSnappedPoint(event, context, undefined, this.getSnapReferencePoint() ?? undefined);

    if (this.stage === "end" && this.start !== null) {
      const preview = { type: "rubberBand" as const, from: this.start, to: point };
      context.setPreview(preview);
      return { type: "preview", preview };
    }

    if (this.stage === "position" && this.value !== null) {
      return this.preview(context, this.entity(context, "preview", this.value, point));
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

    return event.key === "Enter" ? this.onCommandInput("", context) : TOOL_RESULT_NONE;
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    const text = input.trim();

    if (this.stage === "height") {
      const value = parseTypedNumber(text);
      if (text !== "" && (value === null || value <= 0)) return { type: "error", message: "[Declividade] A altura deve ser um número maior que zero." };
      if (value !== null) this.textHeight = value * context.unitScale;
      return this.restart(context);
    }

    if (this.stage === "exaggeration") {
      const value = parseTypedNumber(text);
      if (text !== "" && (value === null || value <= 0)) return { type: "error", message: "[Declividade] O exagero deve ser um número maior que zero." };
      if (value !== null) this.exaggeration = value;
      return this.restart(context);
    }

    if (this.stage === "startElevation" || this.stage === "endElevation") {
      // Enter assume a cota lida do terreno naquele ponto (ou a sugerida).
      const fallback = this.stage === "startElevation" ? this.startElevation : this.endElevation;
      const value = text === "" ? fallback : parseTypedNumber(text);
      if (value === null) return { type: "error", message: "[Declividade] Digite a cota em metros (ex.: 12,35)." };

      if (this.stage === "startElevation") {
        this.startElevation = value;
        this.stage = "endElevation";
        context.showMessage(`[Declividade] Cota do 2º ponto, em metros <${this.endElevation}>:`);
        return TOOL_RESULT_NONE;
      }

      this.value = { source: "points", startElevation: this.startElevation, endElevation: value };
      return this.askPosition(context);
    }

    if (this.stage === "rise") {
      const percent = text === "" ? this.lastRise * 100 : parseTypedNumber(text);
      if (percent === null) return { type: "error", message: "[Declividade] Digite a declividade em porcentagem (ex.: 2)." };
      this.lastRise = percent / 100;
      // Sem sinal, a seta vai do 1º para o 2º ponto descendo; com "sinal", vale o sinal digitado (+ sobe).
      this.value = { source: "manual", rise: this.forward ? percent / 100 : -percent / 100 };
      return this.askPosition(context);
    }

    if (this.stage === "position") {
      if (text === "") return this.create(context);

      const parsed = parseDirectInput(text);
      return parsed.kind === "absolute"
        ? this.create(context, userPointToWorld(parsed.point, context.unitScale))
        : { type: "error", message: "[Declividade] Clique a posição da seta, digite x,y ou pressione Enter." };
    }

    if (this.stage === "start") {
      const option = OPTIONS[text.toLowerCase()];

      if (option === "terrain" || option === "view" || option === "manual") {
        this.mode = option;
        return this.restart(context);
      }
      if (option === "percent" || option === "ratio" || option === "degrees") {
        this.format = option;
        return this.restart(context);
      }
      if (option === "arrow") {
        this.forward = !this.forward;
        return this.restart(context);
      }
      if (option === "elevations") {
        this.showElevations = !this.showElevations;
        return this.restart(context);
      }
      if (option === "exaggeration" || option === "height") {
        this.stage = option;
        context.clearPreview();
        context.showMessage(option === "height" ? "[Declividade] Altura do texto (na unidade de trabalho):" : `[Declividade] Exagero vertical do desenho <${this.exaggeration}>:`);
        return TOOL_RESULT_NONE;
      }
    }

    const parsed = parseDirectInput(text);

    if (parsed.kind === "absolute") return this.acceptPoint(userPointToWorld(parsed.point, context.unitScale), context);

    return parsed.kind === "empty" ? TOOL_RESULT_NONE : { type: "error", message: "[Declividade] Clique o ponto ou digite x,y." };
  }

  private restart(context: ToolContext): ToolResult {
    this.start = null;
    this.end = null;
    this.value = null;
    this.stage = "start";
    context.clearPreview();
    const source = this.mode === "terrain" ? "terreno" : this.mode === "view" ? "perfil/corte" : "digitada";
    context.showMessage(`[Declividade] 1º ponto (${source}) — opções: terreno, vista, manual, porcentagem, talude, graus, sinal, cotas, exagero, altura`);
    return TOOL_RESULT_NONE;
  }

  private acceptPoint(point: Point2D, context: ToolContext): ToolResult {
    if (this.stage === "position") return this.create(context, point);

    if (this.stage === "start") {
      this.start = point;
      this.stage = "end";
      context.showMessage("[Declividade] 2º ponto:");
      return TOOL_RESULT_NONE;
    }

    if (this.stage !== "end" || this.start === null) return TOOL_RESULT_NONE;

    if (Math.hypot(point.x - this.start.x, point.y - this.start.y) <= 1e-9) {
      return { type: "error", message: "[Declividade] Os dois pontos precisam ser diferentes." };
    }

    this.end = point;
    context.clearPreview();

    if (this.mode === "manual") {
      this.stage = "rise";
      context.showMessage(`[Declividade] Declividade em % <${this.lastRise * 100}>:`);
      return TOOL_RESULT_NONE;
    }

    if (this.mode === "view") {
      if (Math.abs(point.x - this.start.x) <= 1e-9) return { type: "error", message: "[Declividade] Num perfil os pontos precisam ter X diferentes." };
      const view = profileViewAt(context.document, this.start);
      this.value = view === null
        ? { source: "view", verticalExaggeration: this.exaggeration }
        : { source: "view", verticalExaggeration: view.verticalExaggeration, alignmentId: view.alignmentId };
      return this.askPosition(context);
    }

    const layerIds = terrainLayersOf(context);
    const sampler = terrainSampler(context.document, layerIds);
    const tolerance = CONTOUR_PICK_PIXELS / context.viewport.scale;
    const start = sampler.elevationAt(this.start, tolerance);
    const end = sampler.elevationAt(point, tolerance);

    if (start === null || end === null) {
      this.stage = "startElevation";
      this.startElevation = start?.elevation ?? 0;
      this.endElevation = end?.elevation ?? 0;
      context.showMessage(`[Declividade] Sem terreno ${start === null && end === null ? "nestes pontos" : "em um dos pontos"}. Cota do 1º ponto, em metros <${this.startElevation}>:`);
      return TOOL_RESULT_NONE;
    }

    // Perto de uma curva de nível, os pontos medidos encostam na curva.
    this.start = start.point;
    this.end = end.point;
    this.value = { source: "terrain", startElevation: start.elevation, endElevation: end.elevation, ...(layerIds !== undefined ? { layerIds } : {}) };
    return this.askPosition(context);
  }

  private askPosition(context: ToolContext): ToolResult {
    this.stage = "position";
    const entity = this.entity(context, "preview", this.value!);
    context.showMessage(`[Declividade] ${slopeMarkText(entity)} — clique a posição da seta (Enter = no meio)`);
    return this.preview(context, entity);
  }

  private entity(context: ToolContext, id: string, value: SlopeValue, labelPoint?: Point2D): SlopeMarkEntity {
    return {
      id,
      type: "annotation",
      kind: "slope",
      layerId: context.document.activeLayerId || "layer_0",
      start: this.start!,
      end: this.end!,
      ...(labelPoint !== undefined ? { labelPoint } : {}),
      textHeight: annotationTextHeight(context, this.textHeight),
      metersPerUnit: convertUnit(1, context.units, "m"),
      value,
      format: this.format,
      decimals: this.decimals,
      prefix: this.format === "percent" ? "i = " : "",
      arrow: this.forward ? "forward" : "downhill",
      ...(this.showElevations ? { showElevations: true } : {})
    };
  }

  private create(context: ToolContext, labelPoint?: Point2D): ToolResult {
    if (this.start === null || this.end === null || this.value === null) return TOOL_RESULT_NONE;

    if (activeLayerLocked(context)) {
      this.restart(context);
      return { type: "error", message: "[Declividade] A camada ativa está travada." };
    }

    context.executeCommand(new CreateEntityCommand(this.entity(context, `slope_${crypto.randomUUID()}`, this.value, labelPoint)));
    this.restart(context);
    return TOOL_RESULT_NONE;
  }

  private preview(context: ToolContext, entity: SlopeMarkEntity): ToolResult {
    const preview = { type: "ghostEntities" as const, entities: [entity] };
    context.setPreview(preview);
    return { type: "preview", preview };
  }
}
