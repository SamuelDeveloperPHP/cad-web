import { entityBoundingBox, getEntityById, type CadEntity } from "@cad-web/cad-core";
import { worldToScreen } from "@cad-web/cad-renderer";
import { useMemo } from "react";
import type { CollaborationSession } from "../../services/collaboration";
import type { CadStore } from "../../state/useCadStore";

// Acima disto, as entidades bloqueadas de uma pessoa viram uma única caixa (evita milhares de elementos).
const MAX_BOXES = 300;
const CURSOR_PATH = "M0 0 L0 15 L4 11.5 L7 18 L9.5 17 L6.5 10.5 L12 10.5 Z";

interface WorldBox {
  readonly sessionId: string;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

// Caixas (no mundo) das entidades bloqueadas por outras pessoas, no espaço atual; recalculadas só quando os bloqueios ou o desenho mudam.
function lockedBoxes(session: CollaborationSession, document: CadStore["document"]): WorldBox[] {
  const boxes: WorldBox[] = [];
  const merged = new Map<string, WorldBox>();
  const perOwner = new Map<string, number>();

  for (const lock of session.lockedByOthers.values()) {
    const entity: CadEntity | undefined = getEntityById(document, lock.id);

    if (entity === undefined) {
      continue;
    }

    const bounds = entityBoundingBox(entity, document.blocks);
    const box: WorldBox = { sessionId: lock.sessionId, minX: bounds.minX, minY: bounds.minY, maxX: bounds.maxX, maxY: bounds.maxY };
    const count = (perOwner.get(lock.sessionId) ?? 0) + 1;
    perOwner.set(lock.sessionId, count);

    if (boxes.length < MAX_BOXES) {
      boxes.push(box);
    }

    const current = merged.get(lock.sessionId);
    merged.set(
      lock.sessionId,
      current === undefined
        ? box
        : {
            sessionId: lock.sessionId,
            minX: Math.min(current.minX, box.minX),
            minY: Math.min(current.minY, box.minY),
            maxX: Math.max(current.maxX, box.maxX),
            maxY: Math.max(current.maxY, box.maxY)
          }
    );
  }

  // Quem passou do limite aparece também com a caixa que envolve tudo o que bloqueou.
  for (const [sessionId, count] of perOwner) {
    if (count > MAX_BOXES) {
      boxes.push(merged.get(sessionId)!);
    }
  }

  return boxes;
}

// Camada sobre o canvas (sem receber o mouse): cursores de quem está no mesmo espaço e o contorno das entidades
// bloqueadas por outras pessoas, na cor e com o nome de quem as bloqueou.
export function CadCollabOverlay({ cad, session }: Readonly<{ cad: CadStore; session: CollaborationSession }>) {
  const document = cad.document;
  const version = session.version;
  // O recálculo das caixas depende só do que foi bloqueado e do documento, não do pan/zoom.
  const boxes = useMemo(() => lockedBoxes(session, document), [session, document, version]);
  const cursors = session.visibleCursors(cad.activeViewport === null ? cad.activeLayoutId : null);

  if (session.status !== "online") {
    return null;
  }

  return (
    <svg className="cad-collab-overlay" width="100%" height="100%" aria-hidden="true">
      {boxes.map((box, index) => {
        const peer = session.peerBySession(box.sessionId);
        const color = peer?.color ?? "#888";
        const a = worldToScreen({ x: box.minX, y: box.minY }, cad.workViewport);
        const b = worldToScreen({ x: box.maxX, y: box.maxY }, cad.workViewport);
        const x = Math.min(a.x, b.x) - 3;
        const y = Math.min(a.y, b.y) - 3;
        const width = Math.abs(b.x - a.x) + 6;
        const height = Math.abs(b.y - a.y) + 6;

        return (
          <g key={`${box.sessionId}-${index}`}>
            <rect x={x} y={y} width={width} height={height} fill={color} fillOpacity={0.08} stroke={color} strokeWidth={1.5} strokeDasharray="5 3" />
            {index < 40 && (
              <text x={x} y={y - 4} fill={color} fontSize={11} fontWeight={600}>
                {peer?.email.split("@")[0] ?? "outra pessoa"}
              </text>
            )}
          </g>
        );
      })}
      {cursors.map((peer) => {
        const point = worldToScreen({ x: peer.cursor!.x, y: peer.cursor!.y }, cad.workViewport);
        const label = peer.email.split("@")[0]!;

        return (
          <g key={peer.sessionId} transform={`translate(${point.x} ${point.y})`}>
            <path d={CURSOR_PATH} fill={peer.color} stroke="#fff" strokeWidth={1} />
            <rect x={12} y={16} width={label.length * 6.6 + 10} height={17} rx={4} fill={peer.color} />
            <text x={17} y={28.5} fill="#fff" fontSize={11}>
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
