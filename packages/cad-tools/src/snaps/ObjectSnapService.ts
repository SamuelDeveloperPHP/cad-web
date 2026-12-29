import {
  acquireSnapTracking,
  constrainToOrtho,
  DEFAULT_SNAP_SETTINGS,
  EMPTY_SNAP_TRACKING,
  findBestSnap,
  snapToleranceWorld,
  trackingEdgePoint,
  trackingEdges,
  type Point2D,
  type SnapEntity,
  type SnapResult,
  type SnapSettings,
  type SnapTracking
} from "@cad-web/cad-geometry";
import { entityBoundingBox, annotationAnchors, annotationPrimitives, expandBlockReference, getDocumentSpatialIndex, imageOutline, viewportAsPolyline, type BlockAnnotationContext, type BlockDefinition, type CadEntity } from "@cad-web/cad-core";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolPointerEvent } from "../contracts/ToolEvent";
import type { SnapService } from "../contracts/ToolContext";

// Máximo de entidades avaliadas por consulta de snap. A interseção compara todos os pares (O(k²)): com o zoom aberto
// em desenho denso, a janela de tolerância cobre milhares de entidades e o movimento do mouse travaria a interface.
// As mais próximas do cursor (por distância ao envoltório) são as que importam, como no AutoCAD.
export const MAX_SNAP_CANDIDATES = 48;

export class ObjectSnapService implements SnapService {
  // Memória dos snaps rastreados; vale até um ponto ser escolhido, o comando mudar ou o desenho mudar.
  private tracking: SnapTracking = EMPTY_SNAP_TRACKING;

  constructor(private readonly settings: SnapSettings = DEFAULT_SNAP_SETTINGS) {}

  resetTracking(): void {
    this.tracking = EMPTY_SNAP_TRACKING;
  }

  findSnap(
    event: ToolPointerEvent,
    context: ToolContext,
    extraEntities: ReadonlyArray<SnapEntity> = [],
    referencePoint?: Point2D
  ): SnapResult | null {
    if (!this.settings.enabled || this.settings.tolerancePx <= 0) {
      return findBestSnap(
        event.worldPoint,
        event.screenPoint,
        [],
        this.settings,
        context.viewport,
        referencePoint
      );
    }

    const tolerance = snapToleranceWorld(this.settings, context.viewport);
    const searchBox = {
      minX: event.worldPoint.x - tolerance,
      minY: event.worldPoint.y - tolerance,
      maxX: event.worldPoint.x + tolerance,
      maxY: event.worldPoint.y + tolerance
    };

    const spatialIndex = getDocumentSpatialIndex(context.document);
    let candidates = spatialIndex.query(searchBox);

    const invisibleLayerIds = new Set(
      context.document.layers.filter((l) => !l.visible).map((l) => l.id)
    );

    if (invisibleLayerIds.size > 0) {
      candidates = candidates.filter((e) => !invisibleLayerIds.has(e.layerId || "layer_0"));
    }

    // O corte vale antes da expansão dos blocos (poupa expandir milhares de referências) e depois dela.
    if (candidates.length > MAX_SNAP_CANDIDATES) {
      candidates = nearestCandidates(candidates, event.worldPoint, MAX_SNAP_CANDIDATES, context.document.blocks, context.document);
    }

    // Referências de bloco viram a geometria expandida (só as peças perto do cursor): os snaps pegam as
    // extremidades, centros e interseções do desenho do bloco. Peças em camadas ocultas ficam de fora.
    if (candidates.some((entity) => entity.type === "block")) {
      const hidden = invisibleLayerIds;
      candidates = candidates.flatMap((entity): ReadonlyArray<CadEntity> => {
        if (entity.type !== "block") {
          return [entity];
        }

        return expandBlockReference(context.document.blocks, entity, context.document).filter((child) => {
          const box = entityBoundingBox(child);
          return !hidden.has(child.layerId || "layer_0")
            && box.minX <= searchBox.maxX && box.maxX >= searchBox.minX && box.minY <= searchBox.maxY && box.maxY >= searchBox.minY;
        });
      });
    }

    if (candidates.length > MAX_SNAP_CANDIDATES) {
      candidates = nearestCandidates(candidates, event.worldPoint, MAX_SNAP_CANDIDATES);
    }

    // Cotas de nível e declividades oferecem o snap Node nos pontos anotados; a tabela, os cantos das células.
    if (candidates.some((entity) => entity.type === "annotation")) {
      candidates = candidates.flatMap((entity): ReadonlyArray<CadEntity> => {
        if (entity.type !== "annotation") return [entity];

        if (entity.kind === "table" || entity.kind === "gridTable") {
          return annotationPrimitives(entity).filter((part) => part.type === "polyline" || part.type === "line");
        }

        // A chamada múltipla oferece os snaps das linhas de chamada (pontas, vértices e junção) e do texto.
        if (entity.kind === "multileader") {
          return [
            ...annotationPrimitives(entity, context.document).filter((part) => part.type === "polyline" || part.type === "line"),
            ...annotationAnchors(entity).map((position, index): CadEntity => ({ id: `${entity.id}~${index}`, layerId: entity.layerId, type: "point", position }))
          ];
        }

        return annotationAnchors(entity).map((position, index): CadEntity => ({ id: `${entity.id}~${index}`, layerId: entity.layerId, type: "point", position }));
      });
    }

    // A janela de layout (viewport) oferece os snaps do seu contorno (cantos, meios das arestas, interseções).
    if (candidates.some((entity) => entity.type === "viewport")) {
      candidates = candidates.map((entity): CadEntity => (entity.type === "viewport" ? viewportAsPolyline(entity) : entity));
    }

    // A imagem oferece os snaps do seu quadro (cantos, meios das arestas, interseções), como um polígono fechado.
    if (candidates.some((entity) => entity.type === "image")) {
      candidates = candidates.map((entity): CadEntity => (entity.type === "image" ? { id: entity.id, layerId: entity.layerId, type: "polyline", points: [...imageOutline(entity)], closed: true } : entity));
    }

    // As entidades extras da ferramenta ativa entram junto dos candidatos do índice espacial.
    const allCandidates = extraEntities.length > 0
      ? [...(candidates as ReadonlyArray<SnapEntity>), ...extraEntities]
      : (candidates as ReadonlyArray<SnapEntity>);

    const tracks = this.settings.extension || this.settings.parallel || this.settings.apparent;

    if (tracks) {
      this.tracking = acquireSnapTracking(this.tracking, allCandidates.flatMap(trackingEdges), event.worldPoint, tolerance);
    }

    const result = findBestSnap(
      event.worldPoint,
      event.screenPoint,
      allCandidates,
      this.settings,
      context.viewport,
      referencePoint,
      tracks ? this.tracking : undefined
    );

    return this.settings.extension && this.tracking.extensions.length > 0
      ? { ...result, acquired: this.tracking.extensions.map(trackingEdgePoint) }
      : result;
  }
}

// As `limit` entidades de menor distância (ao envoltório) do ponto, da mais próxima para a mais distante.
export function nearestCandidates(
  candidates: ReadonlyArray<CadEntity>,
  point: Point2D,
  limit: number,
  blocks?: ReadonlyArray<BlockDefinition>,
  context?: BlockAnnotationContext
): ReadonlyArray<CadEntity> {
  const ranked = candidates.map((entity, order) => {
    const box = entityBoundingBox(entity, blocks, context);
    const dx = Math.max(box.minX - point.x, 0, point.x - box.maxX);
    const dy = Math.max(box.minY - point.y, 0, point.y - box.maxY);
    return { entity, order, distance: dx * dx + dy * dy };
  });

  ranked.sort((left, right) => left.distance - right.distance || left.order - right.order);
  return ranked.slice(0, limit).map((item) => item.entity);
}

export function resolveSnappedPoint(
  event: ToolPointerEvent,
  context: ToolContext,
  extraEntities?: ReadonlyArray<SnapEntity>,
  referencePoint?: Point2D
): Point2D {
  const snap = context.snapService.findSnap(event, context, extraEntities, referencePoint);
  // Um snap de objeto real tem prioridade sobre o Ortho (como no AutoCAD).
  if (snap?.snapped === true) {
    return snap.point;
  }
  // Com o Ortho ligado e um ponto de referencia (ex.: inicio da linha), trava o ponto no eixo H/V.
  if (context.orthoMode === true && referencePoint !== undefined) {
    return constrainToOrtho(referencePoint, event.worldPoint);
  }
  return snap?.point ?? event.worldPoint;
}
