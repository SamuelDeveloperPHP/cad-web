import { describe, expect, it } from "vitest";
import {
  isClippedViewport,
  mirrorViewport,
  moveViewport,
  rotateViewport,
  scaleViewport,
  stretchViewport,
  viewportAnchor,
  viewportAsPolyline,
  viewportBoundingBox,
  viewportContainsPaperPoint,
  viewportFromOutline,
  viewportModelRegion,
  viewportModelToPaper,
  viewportModelWindow,
  viewportOutline,
  viewportOutlineIsValid,
  viewportPaperToModel,
  viewportToRectangle,
  withViewportOutline,
  type ViewportEntity
} from "./index";

const base = (): ViewportEntity => ({ id: "vp", type: "viewport", layerId: "VIEWPORTS", x: 20, y: 30, width: 100, height: 60, center: { x: 5000, y: 3000 }, scale: 0.01 });
const close = (a: { x: number; y: number }, b: { x: number; y: number }, digits = 9) => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
};

describe("janela poligonal e girada", () => {
  it("o contorno do retângulo são os quatro cantos e a janela não é poligonal", () => {
    expect(viewportOutline(base())).toEqual([{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 120, y: 90 }, { x: 20, y: 90 }]);
    expect(isClippedViewport(base())).toBe(false);
    expect(viewportAnchor(base())).toEqual({ x: 70, y: 60 });
  });

  it("a janela poligonal guarda a caixa do contorno e mantém a âncora ao trocar o contorno", () => {
    const polygon = withViewportOutline(base(), [{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 70, y: 90 }]);

    expect(isClippedViewport(polygon)).toBe(true);
    expect(viewportBoundingBox(polygon)).toEqual({ minX: 20, minY: 30, maxX: 120, maxY: 90 });
    expect(polygon).toMatchObject({ x: 20, y: 30, width: 100, height: 60, anchor: { x: 70, y: 60 } });
    // O conteúdo não anda quando o contorno muda: o centro do modelo continua no mesmo ponto do papel.
    close(viewportModelToPaper(polygon, "mm", { x: 5000, y: 3000 }), { x: 70, y: 60 });
  });

  it("contém pontos pelo polígono e pelas bordas", () => {
    const triangle = withViewportOutline(base(), [{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 70, y: 90 }]);

    expect(viewportContainsPaperPoint(triangle, { x: 70, y: 50 })).toBe(true);
    expect(viewportContainsPaperPoint(triangle, { x: 25, y: 85 })).toBe(false);
    expect(viewportContainsPaperPoint(triangle, { x: 70, y: 30 })).toBe(true);
    expect(viewportContainsPaperPoint(base(), { x: 25, y: 85 })).toBe(true);
    expect(viewportContainsPaperPoint(base(), { x: 125, y: 85 })).toBe(false);
  });

  it("valida contornos: precisa de área, de caixa mínima e de arestas que não se cruzam", () => {
    expect(viewportOutlineIsValid([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])).toBe(true);
    expect(viewportOutlineIsValid([{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBe(false);
    expect(viewportOutlineIsValid([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }])).toBe(false);
    expect(viewportOutlineIsValid([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toBe(false);
    expect(viewportOutlineIsValid([{ x: 0, y: 0 }, { x: 0.2, y: 0 }, { x: 0.2, y: 0.2 }])).toBe(false);
    expect(viewportFromOutline(base(), [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toBeNull();
    expect(viewportFromOutline(base(), [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])).not.toBeNull();
  });

  it("o giro da vista gira o modelo em torno da âncora e o mapeamento é reversível", () => {
    const turned: ViewportEntity = { ...base(), twist: Math.PI / 2 };

    // 100 mm do modelo à direita do centro (1 m na escala 1:100 em mm) → 1 mm de papel; girado 90°: vai para baixo.
    close(viewportModelToPaper(turned, "mm", { x: 5000 + 100, y: 3000 }), { x: 70, y: 61 });
    const point = { x: 5321.5, y: 2740.25 };
    close(viewportPaperToModel(turned, "mm", viewportModelToPaper(turned, "mm", point)), point, 7);
  });

  it("a região e a janela do modelo acompanham o giro", () => {
    const turned: ViewportEntity = { ...base(), twist: Math.PI / 2 };
    const window = viewportModelWindow(turned, "mm");

    // O retângulo de 100 × 60 mm de papel mostra 10 000 × 6 000 mm; girado 90°, a caixa é 6 000 × 10 000.
    expect(window.maxX - window.minX).toBeCloseTo(6000, 6);
    expect(window.maxY - window.minY).toBeCloseTo(10000, 6);
    expect(viewportModelRegion(turned, "mm")).toHaveLength(4);
  });

  it("girar um retângulo vira janela poligonal, acrescenta o giro e leva o conteúdo junto", () => {
    const pivot = { x: 0, y: 0 };
    const angle = Math.PI / 6;
    const turned = rotateViewport(base(), pivot, angle);
    const point = { x: 5800, y: 2600 };

    expect(isClippedViewport(turned)).toBe(true);
    expect(turned.twist).toBeCloseTo(angle, 12);

    // O ponto do modelo em papel gira em torno do pivô exatamente como o contorno.
    const before = viewportModelToPaper(base(), "mm", point);
    const expected = { x: before.x * Math.cos(angle) - before.y * Math.sin(angle), y: before.x * Math.sin(angle) + before.y * Math.cos(angle) };
    close(viewportModelToPaper(turned, "mm", point), expected, 9);
    const same = base();
    expect(rotateViewport(same, pivot, 0)).toBe(same);
  });

  it("girar duas vezes soma os giros e girar a volta inteira zera o giro", () => {
    const once = rotateViewport(base(), { x: 70, y: 60 }, 1);
    const twice = rotateViewport(once, { x: 70, y: 60 }, 2);
    const full = rotateViewport(twice, { x: 70, y: 60 }, 2 * Math.PI - 3);

    expect(twice.twist).toBeCloseTo(3, 12);
    expect(full.twist).toBeUndefined();
    close(viewportAnchor(full), { x: 70, y: 60 });
  });

  it("mover leva contorno e âncora; escalar redimensiona o contorno sem mudar a escala do modelo", () => {
    const polygon = withViewportOutline(base(), [{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 70, y: 90 }]);
    const moved = moveViewport(polygon, { x: 5, y: -10 });

    expect(moved.clip).toEqual([{ x: 25, y: 20 }, { x: 125, y: 20 }, { x: 75, y: 80 }]);
    expect(moved.anchor).toEqual({ x: 75, y: 50 });
    expect(moved).toMatchObject({ x: 25, y: 20 });

    const scaled = scaleViewport(polygon, { x: 20, y: 30 }, 2);

    expect(scaled.clip).toEqual([{ x: 20, y: 30 }, { x: 220, y: 30 }, { x: 120, y: 150 }]);
    expect(scaled.scale).toBe(polygon.scale);
    expect(scaled.width).toBe(200);
  });

  it("espelhar não espelha o conteúdo: o giro fica e o contorno vai para o outro lado", () => {
    const mirror = { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const rect = mirrorViewport(base(), mirror);
    const polygon = mirrorViewport(withViewportOutline({ ...base(), twist: 0.5 }, [{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 70, y: 90 }]), mirror);

    expect(rect).toMatchObject({ x: -120, y: 30, width: 100, height: 60 });
    expect(polygon.clip?.[0]).toEqual({ x: -20, y: 30 });
    expect(polygon.twist).toBeCloseTo(0.5, 12);
    expect(polygon.anchor?.x).toBeCloseTo(-70, 9);
  });

  it("esticar um vértice muda o contorno sem mexer na âncora; contorno cruzado é recusado", () => {
    const polygon = withViewportOutline(base(), [{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 120, y: 90 }, { x: 20, y: 90 }]);
    const stretched = stretchViewport(polygon, { minX: 110, minY: 20, maxX: 130, maxY: 40 }, { x: 10, y: -5 });

    expect(stretched.clip?.[1]).toEqual({ x: 130, y: 25 });
    expect(stretched.anchor).toEqual({ x: 70, y: 60 });
    expect(viewportBoundingBox(stretched)).toEqual({ minX: 20, minY: 25, maxX: 130, maxY: 90 });
    expect(stretchViewport(polygon, { minX: 110, minY: 20, maxX: 130, maxY: 40 }, { x: -130, y: 30 })).toBe(polygon);
    expect(stretchViewport(polygon, { minX: 0, minY: 0, maxX: 5, maxY: 5 }, { x: 1, y: 1 })).toBe(polygon);
    // Janela de captura com todos os vértices: a janela inteira anda.
    expect(stretchViewport(polygon, { minX: 0, minY: 0, maxX: 200, maxY: 200 }, { x: 3, y: 4 })).toMatchObject({ x: 23, y: 34, anchor: { x: 73, y: 64 } });
  });

  it("volta a ser retângulo pela caixa do contorno, mantendo a vista", () => {
    const polygon = withViewportOutline(base(), [{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 70, y: 90 }]);
    const rectangle = viewportToRectangle(polygon);

    expect(isClippedViewport(rectangle)).toBe(false);
    expect(rectangle).toMatchObject({ x: 20, y: 30, width: 100, height: 60, anchor: { x: 70, y: 60 } });
  });

  it("o contorno vira polilinha fechada para seleção, snaps e destaque", () => {
    const polyline = viewportAsPolyline(withViewportOutline(base(), [{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 70, y: 90 }]));

    expect(polyline).toMatchObject({ id: "vp", type: "polyline", closed: true });
    expect(polyline.points).toHaveLength(3);
    expect(viewportAsPolyline(base()).points).toHaveLength(4);
  });
});
