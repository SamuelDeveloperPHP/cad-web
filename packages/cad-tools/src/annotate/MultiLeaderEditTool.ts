import {
  UpdateEntityCommand,
  addMultiLeaderLine,
  nearestMultiLeaderLine,
  removeMultiLeaderLine,
  type CadEntity,
  type MultiLeaderEntity
} from "@cad-web/cad-core";
import type { Point2D } from "@cad-web/cad-geometry";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import { TOOL_RESULT_NONE, type ToolResult } from "../contracts/ToolResult";
import { parseDirectInput, userPointToWorld } from "../draw/directInput";
import { findNearestEntityId } from "../selection/hitTesting";
import { resolveSnappedPoint } from "../snaps/ObjectSnapService";
import { activeLayerLocked } from "./shared";
import { blockExtentOf } from "./MultiLeaderTool";

// Raio (pixels) em que um clique apanha a chamada ou uma das suas linhas.
const PICK_PIXELS = 8;

export type MultiLeaderEditMode = "add" | "remove";

function multiLeaderById(context: ToolContext, id: string): MultiLeaderEntity | null {
  const entity = context.document.entities.find((item) => item.id === id);

  return entity?.type === "annotation" && entity.kind === "multileader" ? entity : null;
}

/**
 * Adiciona ou remove linhas de chamada de uma chamada múltipla. Com uma chamada selecionada ela é a escolhida; senão o
 * primeiro clique escolhe a chamada. Adicionar: cada clique é a ponta de uma nova linha (Enter ou Esc termina).
 * Remover: cada clique perto de uma linha a remove (a última linha não sai).
 */
export class MultiLeaderEditTool implements CadTool {
  readonly id: string;
  readonly name: string;
  readonly aliases: ReadonlyArray<string>;

  private targetId: string | null = null;

  constructor(private readonly mode: MultiLeaderEditMode) {
    this.id = mode === "add" ? "mleaderadd" : "mleaderremove";
    this.name = mode === "add" ? "Adicionar linha de chamada" : "Remover linha de chamada";
    this.aliases = mode === "add" ? ["mleaderadd", "chamadamais"] : ["mleaderremove", "chamadamenos"];
  }

  activate(context: ToolContext): void {
    context.clearPreview();
    this.targetId = null;

    const selected = context.selection.entityIds.length === 1 ? multiLeaderById(context, context.selection.entityIds[0]!) : null;

    if (selected !== null) {
      this.targetId = selected.id;
      context.showMessage(this.prompt());
      return;
    }

    context.showMessage("[Chamada] Clique a chamada que será editada.");
  }

  deactivate(context: ToolContext): void {
    this.targetId = null;
    context.clearPreview();
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (event.button !== "primary") return TOOL_RESULT_NONE;

    if (this.targetId === null) return this.pick(event, context);

    if (this.mode === "add") return this.add(resolveSnappedPoint(event, context), context);

    return this.remove(event.worldPoint, context);
  }

  onPointerMove(): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onPointerUp(): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onKeyDown(event: ToolKeyboardEvent, context: ToolContext): ToolResult {
    if (event.key !== "Escape" && event.key !== "Enter") return TOOL_RESULT_NONE;

    context.clearPreview();
    context.cancelCurrentTool();
    return { type: "cancel" };
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    if (input.trim() === "") return this.onKeyDown({ key: "Enter" } as ToolKeyboardEvent, context);

    const parsed = parseDirectInput(input.trim());

    if (parsed.kind === "absolute" && this.targetId !== null && this.mode === "add") {
      return this.add(userPointToWorld(parsed.point, context.unitScale), context);
    }

    return { type: "error", message: "[Chamada] Clique no desenho." };
  }

  private prompt(): string {
    return this.mode === "add"
      ? "[Chamada] Clique a ponta da nova linha (Enter termina)."
      : "[Chamada] Clique a linha que será removida (Enter termina).";
  }

  private pick(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const id = findNearestEntityId(context.document, { worldPoint: event.worldPoint, toleranceWorld: PICK_PIXELS / context.viewport.scale });
    const entity = id === null ? null : multiLeaderById(context, id);

    if (entity === null) return { type: "error", message: "[Chamada] Nenhuma chamada múltipla nesse ponto." };

    this.targetId = entity.id;
    context.selectEntities([entity.id]);
    context.showMessage(this.prompt());
    return TOOL_RESULT_NONE;
  }

  private apply(context: ToolContext, before: MultiLeaderEntity, after: MultiLeaderEntity): ToolResult {
    context.executeCommand(new UpdateEntityCommand(before.id, { roots: after.roots, content: after.content } as Partial<CadEntity>));
    return { type: "complete" };
  }

  private add(point: Point2D, context: ToolContext): ToolResult {
    const entity = this.targetId === null ? null : multiLeaderById(context, this.targetId);

    if (entity === null) return { type: "error", message: "[Chamada] A chamada não existe mais." };

    if (activeLayerLocked(context)) return { type: "error", message: "[Chamada] A camada ativa está travada." };

    return this.apply(context, entity, addMultiLeaderLine(entity, point, blockExtentOf(context)));
  }

  private remove(point: Point2D, context: ToolContext): ToolResult {
    const entity = this.targetId === null ? null : multiLeaderById(context, this.targetId);

    if (entity === null) return { type: "error", message: "[Chamada] A chamada não existe mais." };

    const near = nearestMultiLeaderLine(entity, point);

    if (near === null || near.distance > (PICK_PIXELS * 2) / context.viewport.scale) {
      return { type: "error", message: "[Chamada] Clique mais perto de uma linha de chamada." };
    }

    const reduced = removeMultiLeaderLine(entity, near.rootIndex, near.lineIndex);

    if (reduced === null) return { type: "error", message: "[Chamada] A chamada precisa ficar com ao menos uma linha." };

    return this.apply(context, entity, reduced);
  }
}
