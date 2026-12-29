import {
  ExplodeEntitiesCommand,
  annotationPrimitives, explodeBlockReference, multiLeaderBlockReference,
  findXrefByName,
  hatchPatternFill,
  type CadDocument,
  type CadEntity,
  type EntityId,
  type HatchEntity,
  type ExplodeEntityPair,
  type LineEntity,
  type PolylineEntity,
  type RectangleEntity,
  getEntityById
} from "@cad-web/cad-core";
import { explodePolylineToLines, explodeRectangleToLines, flattenHatchLoop, type SegmentGeometry } from "@cad-web/cad-geometry";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import { TOOL_RESULT_NONE, type ToolResult } from "../contracts/ToolResult";

// O modulo descreve a ferramenta interativa Explode, que converte entidades compostas (rectangle e polyline)
// em LineEntity primitivas, preservando layer e estilo. O fluxo segue o padrao das demais ferramentas:
// maquina de estados simples, geracao de comando apenas na confirmacao.

type ExplodePhase = "selecting_objects" | "execute_explode";

export class ExplodeTool implements CadTool {
  readonly id: string;
  readonly name: string;
  readonly aliases: string[];

  private phase: ExplodePhase = "selecting_objects";
  private readonly label: string;

  // mode "burst": só blocos, com os atributos virando texto com o valor (o BURST do AutoCAD).
  constructor(private readonly mode: "explode" | "burst" = "explode") {
    this.id = mode;
    this.name = mode === "burst" ? "Burst" : "Explode";
    this.aliases = mode === "burst" ? ["burst", "explodiratributos"] : ["x", "explode", "explodir"];
    this.label = `[${this.name}]`;
  }

  activate(context: ToolContext): void {
    // O metodo executa imediatamente se houver selecao valida, senao pede selecao.
    this.phase = "selecting_objects";
    context.clearPreview();

    if (context.selection.entityIds.length > 0) {
      this.runExplode(context);
      return;
    }

    context.showMessage(`${this.label} Select objects`);
  }

  deactivate(context: ToolContext): void {
    this.phase = "selecting_objects";
    context.clearPreview();
  }

  onPointerDown(_event: ToolPointerEvent, _context: ToolContext): ToolResult {
    // O Explode nao reage a cliques diretos: ele depende da selecao corrente do documento.
    return TOOL_RESULT_NONE;
  }

  onPointerMove(_event: ToolPointerEvent, _context: ToolContext): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onPointerUp(_event: ToolPointerEvent, _context: ToolContext): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onKeyDown(event: ToolKeyboardEvent, context: ToolContext): ToolResult {
    if (event.key === "Escape") {
      context.clearPreview();
      context.showMessage(`${this.label} Cancelled`);
      return { type: "cancel" };
    }

    if (event.key === "Enter") {
      return this.runExplode(context);
    }

    return TOOL_RESULT_NONE;
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    // O Explode aceita Enter (input vazio) para confirmar a operacao com a selecao atual.
    if (input.trim().length === 0) {
      return this.runExplode(context);
    }

    return TOOL_RESULT_NONE;
  }

  private runExplode(context: ToolContext): ToolResult {
    if (context.selection.entityIds.length === 0) {
      context.showMessage(`${this.label} Select objects`);
      return TOOL_RESULT_NONE;
    }

    const layerMap = new Map(context.document.layers.map((layer) => [layer.id, layer]));
    const selected = collectSelectedEntities(context.document, context.selection.entityIds);
    const explosions: ExplodeEntityPair[] = [];
    let lockedCount = 0;
    let unsupportedCount = 0;
    let xrefCount = 0;

    for (const entity of selected) {
      const layer = layerMap.get(entity.layerId || "layer_0");

      if (layer?.locked === true) {
        // O agente conta entidades bloqueadas para informar o usuario sem abortar o restante da operacao.
        lockedCount += 1;
        continue;
      }

      if (layer?.visible === false) {
        // O agente ignora entidades em layers invisiveis para nao quebrar a UX padrao.
        continue;
      }

      // A referência externa não tem definição no desenho (o conteúdo vem da origem): só se explode depois de incorporá-la.
      if (entity.type === "block" && findXrefByName(context.document, entity.blockName) !== undefined) {
        xrefCount += 1;
        continue;
      }

      const pair = this.mode === "burst" && entity.type !== "block" ? null : explodeEntityToPair(entity, context.document, this.mode === "burst");

      if (pair === null) {
        unsupportedCount += 1;
        continue;
      }

      explosions.push(pair);
    }

    if (explosions.length === 0) {
      // O fluxo da prioridade a layer locked porque normalmente sinaliza acao corretiva imediata.
      if (lockedCount > 0) {
        context.showMessage(`${this.label} Layer is locked`);
        return { type: "error", message: `${this.label} Layer is locked` };
      }

      if (xrefCount > 0) {
        const message = `${this.label} External references cannot be exploded: bind the reference first (XREF → Incorporar)`;
        context.showMessage(message);
        return { type: "error", message };
      }

      // Como no AutoCAD, elipses, círculos, arcos, linhas e textos já são primitivas e não se decompõem.
      const message = this.mode === "burst"
        ? "[Burst] Nothing to burst: select block inserts"
        : unsupportedCount > 0
          ? "[Explode] Nothing to explode: only blocks, hatches, rectangles and polylines can be exploded (splines, ellipses, circles, arcs, lines and texts are already primitives)"
          : "[Explode] Nothing to explode";
      context.showMessage(message);
      return { type: "error", message };
    }

    if (unsupportedCount > 0 || lockedCount > 0 || xrefCount > 0) {
      // O aviso discreto e exibido quando parte da selecao foi ignorada, sem bloquear o sucesso parcial.
      context.showMessage(`${this.label} Some entities are not supported`);
    }

    const command = new ExplodeEntitiesCommand(explosions);
    context.executeCommand(command);

    // O fluxo seleciona as linhas resultantes para que o usuario possa encadear edicoes.
    const resultIds = explosions.flatMap((pair) => pair.resultEntities.map((entity) => entity.id));
    context.selectEntities(resultIds);
    context.clearPreview();
    this.phase = "selecting_objects";

    return { type: "command", command };
  }
}

function collectSelectedEntities(document: CadDocument, ids: ReadonlyArray<EntityId>): ReadonlyArray<CadEntity> {
  const seen = new Set<EntityId>();
  const result: CadEntity[] = [];

  for (const id of ids) {
    if (seen.has(id)) {
      continue;
    }

    const entity = getEntityById(document, id);

    if (entity === undefined) {
      continue;
    }

    seen.add(id);
    result.push(entity);
  }

  return result;
}

function explodeEntityToPair(entity: CadEntity, document: CadDocument, burst = false): ExplodeEntityPair | null {
  // O metodo decide se o tipo da entidade e suportado e gera o par original/resultado para o command.
  if (entity.type === "block") {
    // Um nível, como no AutoCAD: blocos aninhados continuam sendo referências.
    const results = explodeBlockReference(document.blocks, entity, (source, index) => createExplodeId(source.type, entity.id, index), document, burst ? "value" : "definition");
    return results.length === 0 ? null : { originalEntity: entity, resultEntities: results };
  }

  if (entity.type === "rectangle") {
    return explodeRectangle(entity);
  }

  if (entity.type === "polyline") {
    return explodePolyline(entity);
  }

  if (entity.type === "hatch") {
    return explodeHatch(entity);
  }

  if (entity.type === "annotation") {
    // Chamada com bloco no conteúdo: o bloco segue como referência (um nível, como no AutoCAD).
    const blockContent = entity.kind === "multileader" ? multiLeaderBlockReference(entity) : undefined;
    // Cota, declividade e tabela viram o seu desenho em linhas e textos.
    const parts = blockContent === undefined ? annotationPrimitives(entity) : [...annotationPrimitives(entity), blockContent];
    const results = parts.map((part, index) => ({ ...part, id: createExplodeId(part.type, entity.id, index) }) as CadEntity);
    return { originalEntity: entity, resultEntities: results };
  }

  return null;
}

function explodeRectangle(entity: RectangleEntity): ExplodeEntityPair | null {
  const segments = explodeRectangleToLines({
    x: entity.x,
    y: entity.y,
    width: entity.width,
    height: entity.height,
    ...(entity.rotation !== undefined ? { rotation: entity.rotation } : {})
  });

  if (segments.length === 0) {
    return null;
  }

  return {
    originalEntity: entity,
    resultEntities: segments.map((segment, index) => buildLineEntity(entity, segment, index))
  };
}

function explodePolyline(entity: PolylineEntity): ExplodeEntityPair | null {
  const segments = explodePolylineToLines({ points: entity.points, closed: entity.closed });

  if (segments.length === 0) {
    return null;
  }

  return {
    originalEntity: entity,
    resultEntities: segments.map((segment, index) => buildLineEntity(entity, segment, index))
  };
}

// O padrão vira as linhas que a tela desenha; a hachura sólida, os contornos como polylines fechadas.
function explodeHatch(entity: HatchEntity): ExplodeEntityPair | null {
  const appearance = {
    ...(entity.color !== undefined ? { color: entity.color } : {}),
    ...(entity.lineThickness !== undefined ? { lineThickness: entity.lineThickness } : {})
  };

  if (entity.fill === "pattern") {
    const { segments } = hatchPatternFill(entity);
    const lines = segments.map((segment, index): LineEntity => ({
      id: createExplodeLineId(entity.id, index),
      layerId: entity.layerId || "layer_0",
      type: "line",
      start: segment.start,
      end: segment.end,
      ...appearance
    }));

    return lines.length === 0 ? null : { originalEntity: entity, resultEntities: lines };
  }

  const outlines = entity.loops.map((loop, index): PolylineEntity => ({
    id: createExplodeId("polyline", entity.id, index),
    layerId: entity.layerId || "layer_0",
    type: "polyline",
    points: flattenHatchLoop(loop),
    closed: true,
    ...appearance
  }));

  return outlines.length === 0 ? null : { originalEntity: entity, resultEntities: outlines };
}

function buildLineEntity(
  source: RectangleEntity | PolylineEntity,
  segment: SegmentGeometry,
  index: number
): LineEntity {
  // O metodo monta a LineEntity preservando layer e propriedades visuais seguras da origem.
  const baseEntity: LineEntity = {
    id: createExplodeLineId(source.id, index),
    layerId: source.layerId || "layer_0",
    type: "line",
    start: segment.start,
    end: segment.end
  };

  return {
    ...baseEntity,
    ...(source.color !== undefined ? { color: source.color } : {}),
    ...(source.lineThickness !== undefined ? { lineThickness: source.lineThickness } : {}),
    ...(source.lineType !== undefined ? { lineType: source.lineType } : {})
  };
}

function createExplodeId(prefix: string, sourceId: EntityId, index: number): EntityId {
  return createExplodeLineId(sourceId, index).replace("line_explode_", `${prefix}_explode_`);
}

function createExplodeLineId(sourceId: EntityId, index: number): EntityId {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `line_explode_${sourceId}_${index}_${crypto.randomUUID()}`;
  }

  return `line_explode_${sourceId}_${index}_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
}
