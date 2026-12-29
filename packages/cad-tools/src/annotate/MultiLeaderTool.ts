import {
  CreateEntityCommand,
  createMultiLeader,
  entityBoundingBox,
  reattachMultiLeader,
  DEFAULT_MULTILEADER,
  type BlockExtent,
  type MultiLeaderDefaults,
  type MultiLeaderEntity
} from "@cad-web/cad-core";
import type { DimensionArrowType, MultiLeaderFrame, MultiLeaderLineType, Point2D } from "@cad-web/cad-geometry";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import { TOOL_RESULT_NONE, type ToolResult } from "../contracts/ToolResult";
import { parseDirectInput, userPointToWorld } from "../draw/directInput";
import { resolveSnappedPoint } from "../snaps/ObjectSnapService";
import { activeLayerLocked, annotationTextHeight } from "./shared";

/** O que a janela da chamada define antes de posicionar: aparência e, opcionalmente, um bloco no lugar do texto. */
export type MultiLeaderPreset = Readonly<{
  leaderType?: MultiLeaderLineType;
  arrowType?: DimensionArrowType;
  frame?: MultiLeaderFrame;
  // Altura do texto em unidades do desenho.
  textHeight?: number;
  // Conteúdo em bloco (em vez de texto): o nome da definição, a escala e os valores dos atributos.
  block?: Readonly<{ name: string; scale?: number; attributes?: Readonly<Record<string, string>> }>;
}>;

type Stage = "tip" | "joint" | "text";

const PREVIEW_TEXT = "Texto";

/** Quebras de linha digitáveis na linha de comando (como o `\P` do MTEXT) viram linhas do texto. */
export function multiLeaderTextFromInput(input: string): string {
  return input.replace(/\\P|\\n|\|/gi, "\n").replace(/\n+$/g, "");
}

/** A caixa de um bloco do desenho (para o ponto de ligação do conteúdo em bloco). */
export function blockExtentOf(context: Pick<ToolContext, "document">): BlockExtent {
  return (reference) => {
    const box = entityBoundingBox(reference, context.document.blocks, context.document);

    return box === null ? null : { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY };
  };
}

/**
 * Chamada múltipla (MLEADER): clica a ponta da seta, depois a junção (onde o apoio começa) e digita o texto. Com um
 * bloco escolhido na janela, o clique da junção já cria a chamada com o bloco no conteúdo. Mais linhas de chamada,
 * vértices e a forma do texto se editam depois (grips, painel de propriedades e o comando MLEADEREDIT).
 */
export class MultiLeaderTool implements CadTool {
  readonly id = "mleader";
  readonly name = "Chamada múltipla";
  readonly aliases: ReadonlyArray<string> = ["mleader", "chamada", "mld"];

  private preset: MultiLeaderPreset | null = null;
  private options: MultiLeaderPreset = {};
  private stage: Stage = "tip";
  private tip: Point2D | null = null;
  private joint: Point2D | null = null;

  /** Aparência da próxima chamada (a janela da chamada chama antes de ativar a ferramenta). */
  presetLeader(preset: MultiLeaderPreset): void {
    this.preset = preset;
  }

  // O texto digitado pode ser qualquer palavra (inclusive nomes de comando): a linha de comando não resolve aliases.
  acceptsFreeText(): boolean {
    return this.stage === "text";
  }

  activate(context: ToolContext): void {
    if (this.preset !== null) {
      this.options = this.preset;
      this.preset = null;
    }

    this.reset();
    context.clearPreview();
    context.showMessage(this.options.block === undefined
      ? "[Chamada] Clique a ponta da seta (primeira linha de chamada)."
      : `[Chamada] Clique a ponta da seta; o conteúdo será o bloco ${this.options.block.name}.`);
  }

  deactivate(context: ToolContext): void {
    this.reset();
    context.clearPreview();
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (event.button !== "primary") return TOOL_RESULT_NONE;

    return this.accept(resolveSnappedPoint(event, context, undefined, this.tip ?? undefined), context);
  }

  onPointerMove(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (this.tip === null || this.stage === "text") return TOOL_RESULT_NONE;

    const point = resolveSnappedPoint(event, context, undefined, this.tip);

    return this.showPreview(context, this.tip, point);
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
    if (this.stage === "text") return this.finish(multiLeaderTextFromInput(input), context);

    const parsed = parseDirectInput(input.trim());

    if (parsed.kind === "absolute") return this.accept(userPointToWorld(parsed.point, context.unitScale), context);

    return parsed.kind === "empty" ? TOOL_RESULT_NONE : { type: "error", message: "[Chamada] Clique o ponto ou digite x,y." };
  }

  private reset(): void {
    this.stage = "tip";
    this.tip = null;
    this.joint = null;
  }

  private accept(point: Point2D, context: ToolContext): ToolResult {
    if (this.stage === "tip") {
      this.tip = point;
      this.stage = "joint";
      context.showMessage("[Chamada] Clique a junção das linhas (onde o apoio e o conteúdo começam).");
      return TOOL_RESULT_NONE;
    }

    if (this.stage === "joint" && this.tip !== null) {
      if (Math.hypot(point.x - this.tip.x, point.y - this.tip.y) < 1e-9) {
        return { type: "error", message: "[Chamada] A junção precisa estar em outro ponto que a ponta." };
      }

      this.joint = point;

      if (this.options.block !== undefined) return this.finish("", context);

      this.stage = "text";
      context.setPreview(null);
      context.showMessage("[Chamada] Digite o texto (use \\P para mudar de linha; Enter vazio cria a chamada sem texto).");
      return this.showPreview(context, this.tip, point);
    }

    return TOOL_RESULT_NONE;
  }

  private defaults(): MultiLeaderDefaults {
    return {
      ...DEFAULT_MULTILEADER,
      ...(this.options.leaderType !== undefined ? { leaderType: this.options.leaderType } : {}),
      ...(this.options.arrowType !== undefined ? { arrowType: this.options.arrowType } : {}),
      ...(this.options.frame !== undefined ? { frame: this.options.frame } : {})
    };
  }

  private build(context: ToolContext, id: string, tip: Point2D, joint: Point2D, text: string): MultiLeaderEntity {
    const created = createMultiLeader({
      id,
      layerId: context.document.activeLayerId || "layer_0",
      lines: [[tip]],
      joint,
      text,
      textHeight: annotationTextHeight(context, this.options.textHeight ?? null),
      defaults: this.defaults()
    });
    const block = this.options.block;

    if (block === undefined) return created;

    // O conteúdo em bloco fica ao lado da junção, preso pelo meio da lateral.
    return reattachMultiLeader({
      ...created,
      content: {
        kind: "block",
        name: block.name,
        position: joint,
        scale: block.scale ?? 1,
        ...(block.attributes !== undefined ? { attributes: { ...block.attributes } } : {})
      }
    }, blockExtentOf(context));
  }

  private showPreview(context: ToolContext, tip: Point2D, joint: Point2D): ToolResult {
    const entity = this.build(context, "preview_mleader", tip, joint, this.options.block === undefined ? PREVIEW_TEXT : "");
    const preview = { type: "ghostEntities" as const, entities: [entity] };

    context.setPreview(preview);
    return { type: "preview", preview };
  }

  private finish(text: string, context: ToolContext): ToolResult {
    if (this.tip === null || this.joint === null) return TOOL_RESULT_NONE;

    if (activeLayerLocked(context)) return { type: "error", message: "[Chamada] A camada ativa está travada." };

    const withText = this.options.block === undefined && text.trim() !== "";
    let entity = this.build(context, `mleader_${crypto.randomUUID()}`, this.tip, this.joint, withText ? text : "");

    if (this.options.block === undefined && !withText) {
      // Sem texto: só as linhas de chamada com o apoio (conteúdo "nenhum").
      entity = { ...entity, content: { kind: "none" } };
    }

    context.executeCommand(new CreateEntityCommand(entity));
    context.clearPreview();
    this.reset();
    context.cancelCurrentTool();
    return { type: "complete" };
  }
}
