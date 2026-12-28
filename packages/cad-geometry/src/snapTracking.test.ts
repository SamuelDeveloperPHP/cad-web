import { describe, expect, it } from "vitest";
import { DEFAULT_SNAP_SETTINGS, findBestSnap, snapWorldToScreen, trackingEdges, type SnapEntity } from "./snap";
import { acquireSnapTracking, apparentIntersectionPoints, EMPTY_SNAP_TRACKING, extensionPoint, MAX_TRACKED_EXTENSIONS, parallelPoint, type SnapTracking } from "./snapTracking";
import type { Point2D } from "./types";

const viewport = { origin: { x: 0, y: 0 }, scale: 1 };
const line = (id: string, ax: number, ay: number, bx: number, by: number): SnapEntity => ({ id, type: "line", start: { x: ax, y: ay }, end: { x: bx, y: by } });
const acquire = (entities: ReadonlyArray<SnapEntity>, ...points: Point2D[]): SnapTracking =>
  points.reduce((tracking, point) => acquireSnapTracking(tracking, entities.flatMap(trackingEdges), point, 2), EMPTY_SNAP_TRACKING);
const snap = (point: Point2D, tracking: SnapTracking, reference?: Point2D, entities: ReadonlyArray<SnapEntity> = []) =>
  findBestSnap(point, snapWorldToScreen(point, viewport), entities, DEFAULT_SNAP_SETTINGS, viewport, reference, tracking);

describe("rastreamento de snaps", () => {
  const horizontal = line("h", 0, 0, 100, 0);

  it("adquire a extremidade tocada e a aresta sobre a qual o cursor passa", () => {
    const tracking = acquire([horizontal], { x: 100, y: 1 }, { x: 50, y: 1 });

    expect(tracking.extensions.map((extension) => extension.end)).toEqual(["end"]);
    expect(tracking.edges).toHaveLength(1);
    expect(acquire([horizontal], { x: 50, y: 40 })).toBe(EMPTY_SNAP_TRACKING);
  });

  it("guarda no máximo quatro extremidades, as mais recentes", () => {
    const lines = [0, 1, 2, 3, 4, 5].map((index) => line(`l${index}`, index * 50, 0, index * 50, 30));
    const tracking = acquire(lines, ...lines.map((_, index) => ({ x: index * 50, y: 30 })));

    expect(tracking.extensions).toHaveLength(MAX_TRACKED_EXTENSIONS);
    expect(tracking.extensions.map((extension) => extension.edge.entityId)).toEqual(["l2", "l3", "l4", "l5"]);
  });

  it("extensão: prende no prolongamento além da ponta, com o caminho tracejado", () => {
    const result = snap({ x: 140, y: 3 }, acquire([horizontal], { x: 100, y: 0 }));

    expect(result.candidate?.type).toBe("extension");
    expect(result.point).toEqual({ x: 140, y: 0 });
    expect(result.candidate?.guides).toEqual([[{ x: 100, y: 0 }, { x: 140, y: 0 }]]);
    // Para dentro da própria linha não é extensão.
    expect(extensionPoint(acquire([horizontal], { x: 100, y: 0 }).extensions[0]!, { x: 60, y: 1 }, 2)).toBeNull();
  });

  it("extensão de arco: continua o círculo além da ponta adquirida", () => {
    // Arco de 0° a 90° (Y para baixo, sentido horário na tela), raio 100.
    const arc: SnapEntity = { id: "a", type: "arc", center: { x: 0, y: 0 }, radius: 100, startAngle: 0, endAngle: Math.PI / 2, clockwise: true };
    const tracking = acquire([arc], { x: 0, y: 100 });
    const beyond = { x: 100 * Math.cos(2), y: 100 * Math.sin(2) };
    const result = snap({ x: beyond.x + 1, y: beyond.y + 1 }, tracking);

    expect(result.candidate?.type).toBe("extension");
    expect(Math.hypot(result.point.x, result.point.y)).toBeCloseTo(100, 9);
    expect(result.point.x).toBeLessThan(0);
    // Sobre o próprio arco não há extensão.
    expect(extensionPoint(tracking.extensions[0]!, { x: 70, y: 70 }, 2)).toBeNull();
  });

  it("paralelo: prende na direção da aresta marcada, a partir do ponto anterior", () => {
    const tracking = acquire([horizontal], { x: 50, y: 0 });
    const result = snap({ x: 80, y: 42 }, tracking, { x: 0, y: 40 });

    expect(result.candidate?.type).toBe("parallel");
    expect(result.point).toEqual({ x: 80, y: 40 });
    // Sem ponto anterior não há paralelo; com ele na própria reta, também não.
    expect(snap({ x: 80, y: 42 }, tracking).snapped).toBe(false);
    expect(parallelPoint(tracking.edges[0]!, { x: 120, y: 0 }, { x: 150, y: 0 }, 2)).toBeNull();
  });

  it("interseção aparente: onde duas linhas se cruzariam se prolongadas", () => {
    const vertical = line("v", 200, 50, 200, 120);
    const tracking = acquire([horizontal, vertical], { x: 50, y: 0 }, { x: 200, y: 80 });
    const result = snap({ x: 201, y: 2 }, tracking);

    expect(result.candidate?.type).toBe("apparent");
    expect(result.point).toEqual({ x: 200, y: 0 });
    expect(result.candidate?.guides).toHaveLength(2);
  });

  it("interseção aparente entre reta e círculo ignora os cruzamentos que já existem", () => {
    const circle: SnapEntity = { id: "c", type: "circle", center: { x: 200, y: 0 }, radius: 30 };
    const [segment] = trackingEdges(horizontal);
    const [ring] = trackingEdges(circle);
    const points = apparentIntersectionPoints(segment!, ring!).map((found) => found.point.x).sort((a, b) => a - b);

    expect(points.map((x) => Math.round(x))).toEqual([170, 230]);

    const crossing = trackingEdges(line("x", 0, 0, 300, 0))[0]!;
    expect(apparentIntersectionPoints(crossing, ring!)).toHaveLength(0);
  });

  it("os snaps sobre os objetos valem mais que os rastreados", () => {
    const other = line("o", 140, 0, 140, 50);
    const result = snap({ x: 140, y: 1 }, acquire([horizontal], { x: 100, y: 0 }), undefined, [other]);

    expect(result.candidate?.type).toBe("endpoint");
  });

  it("cada snap rastreado pode ser desligado", () => {
    const tracking = acquire([horizontal], { x: 100, y: 0 });
    const point = { x: 140, y: 3 };
    const result = findBestSnap(point, point, [], { ...DEFAULT_SNAP_SETTINGS, extension: false }, viewport, undefined, tracking);

    expect(result.snapped).toBe(false);
  });
});
