import { describe, expect, it } from "vitest";
import { expandBlockReference } from "./blocks";
import {
  entityBoundingBox,
  mirrorEntity,
  moveEntity,
  rotateEntity,
  scaleEntity,
  stretchEntity,
  type BlockDefinition,
  type CadEntity,
  type HatchEntity
} from "./index";
import { transformEntityByMatrix } from "./blocks";

const hatch = (extra: Partial<HatchEntity> = {}): HatchEntity => ({
  id: "h1",
  layerId: "layer_0",
  type: "hatch",
  loops: [{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] }],
  fill: "pattern",
  pattern: { name: "ANSI31", scale: 2, angle: 30 },
  ...extra
});

describe("hachura no kernel", () => {
  it("a caixa envolvente cobre os arcos do contorno", () => {
    const rounded = hatch({ loops: [{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], bulges: [1, 1] }] });
    const box = entityBoundingBox(rounded);

    expect(box.minX).toBeCloseTo(0, 6);
    expect(box.maxX).toBeCloseTo(10, 6);
    expect(box.minY).toBeCloseTo(-5, 1);
    expect(box.maxY).toBeCloseTo(5, 1);
  });

  it("mover desloca o contorno e deixa o padrão ancorado na origem", () => {
    const moved = moveEntity(hatch(), { x: 5, y: -3 }) as HatchEntity;

    expect(moved.loops[0]!.points[0]).toEqual({ x: 5, y: -3 });
    expect(moved.pattern).toEqual({ name: "ANSI31", scale: 2, angle: 30 });
  });

  it("girar soma o ângulo do padrão na convenção do AutoCAD (anti-horário na tela)", () => {
    // Um giro de 90° no documento (Y para baixo) é horário na tela: o ângulo visual cai 90°.
    const turned = rotateEntity(hatch(), { x: 0, y: 0 }, Math.PI / 2) as HatchEntity;

    expect(turned.pattern!.angle).toBeCloseTo(300, 6);
    expect(turned.loops[0]!.points[1]!.x).toBeCloseTo(0, 9);
    expect(turned.loops[0]!.points[1]!.y).toBeCloseTo(10, 9);
  });

  it("escalar multiplica a escala do padrão e as coordenadas", () => {
    const scaled = scaleEntity(hatch(), { x: 0, y: 0 }, 3) as HatchEntity;

    expect(scaled.pattern!.scale).toBe(6);
    expect(scaled.loops[0]!.points[2]).toEqual({ x: 30, y: 30 });
  });

  it("espelhar inverte o sinal dos bulges e mantém a direção do padrão", () => {
    const rounded = hatch({ loops: [{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], bulges: [0.5, 0, 0] }] });
    const mirrored = mirrorEntity(rounded, { x: 0, y: 0 }, { x: 1, y: 0 }) as HatchEntity;

    expect(mirrored.loops[0]!.bulges![0]).toBe(-0.5);
    expect(mirrored.loops[0]!.points[2]).toEqual({ x: 10, y: -10 });
    expect(mirrored.pattern!.angle).toBe(30);
  });

  it("esticar move só os vértices dentro da janela", () => {
    const stretched = stretchEntity(hatch(), { minX: 5, minY: -1, maxX: 11, maxY: 11 }, { x: 4, y: 0 }) as HatchEntity;

    expect(stretched.loops[0]!.points.map((point) => point.x)).toEqual([0, 14, 14, 0]);
  });

  it("dentro de um bloco, a hachura acompanha giro e escala da inserção", () => {
    const block: BlockDefinition = { name: "piso", basePoint: { x: 0, y: 0 }, entities: [hatch()] };
    const [expanded] = expandBlockReference(
      [block],
      { id: "r", layerId: "layer_0", type: "block", blockName: "piso", position: { x: 100, y: 0 }, scaleX: 2, scaleY: 2 }
    ) as ReadonlyArray<CadEntity>;
    const result = expanded as HatchEntity;

    expect(result.type).toBe("hatch");
    expect(result.loops[0]!.points[2]).toEqual({ x: 120, y: 20 });
    expect(result.pattern!.scale).toBe(4);
  });

  it("escala não uniforme achata os arcos em vez de distorcê-los", () => {
    const rounded = hatch({ loops: [{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], bulges: [1, 1] }] });
    const stretched = transformEntityByMatrix(rounded, { a: 2, b: 0, c: 0, d: 1, e: 0, f: 0 }) as HatchEntity;

    expect(stretched.loops[0]!.bulges).toBeUndefined();
    expect(stretched.loops[0]!.points.length).toBeGreaterThan(10);
  });
});

import { createEmptyDocument } from "./index";
import { pointInHatch } from "@cad-web/cad-geometry";
import { hatchArea, hatchSeedPoint } from "./hatchEntity";
import { detectHatchBoundary, selectedHatchBoundary } from "./hatchBoundary";

describe("contorno da hachura a partir do desenho", () => {
  const entities: CadEntity[] = [
    { id: "r1", layerId: "layer_0", type: "rectangle", x: 0, y: 0, width: 100, height: 60 },
    { id: "c1", layerId: "layer_0", type: "circle", center: { x: 30, y: 30 }, radius: 10 },
    { id: "l1", layerId: "layer_0", type: "line", start: { x: 70, y: 0 }, end: { x: 70, y: 60 } },
    { id: "t1", layerId: "layer_0", type: "text", content: "x", position: { x: 80, y: 30 }, height: 5 }
  ];
  const document = { ...createEmptyDocument("hatch_boundary"), entities };

  it("um clique entre o retângulo e o círculo traz o círculo como ilha", () => {
    const loops = detectHatchBoundary(document, { x: 5, y: 5 })!;

    expect(loops).toHaveLength(2);
    expect(loops.some((loop) => loop.bulges !== undefined)).toBe(true);
  });

  it("a reta que cruza o retângulo o divide e o clique acha só o lado clicado", () => {
    const loops = detectHatchBoundary(document, { x: 85, y: 30 })!;

    expect(loops).toHaveLength(1);
    expect(loops[0]!.points).toHaveLength(4);
  });

  it("camada oculta não delimita região", () => {
    const hidden = { ...document, layers: document.layers.map((layer) => ({ ...layer, visible: false })) };
    expect(detectHatchBoundary(hidden, { x: 5, y: 5 })).toBeNull();
  });

  it("os objetos escolhidos viram laços; a reta sozinha não fecha", () => {
    const result = selectedHatchBoundary(document, ["r1", "c1", "l1"]);

    expect(result.loops).toHaveLength(2);
    expect(result.open).toBe(1);
  });
});

describe("área da hachura", () => {
  it("desconta as ilhas conforme o estilo", () => {
    const outer = { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] };
    const hole = { points: [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }] };
    const base = { id: "h", layerId: "layer_0", type: "hatch" as const, loops: [outer, hole], fill: "solid" as const };

    expect(hatchArea(base)).toBeCloseTo(10000 - 400, 6);
    expect(hatchArea({ ...base, islands: "outer" })).toBeCloseTo(10000 - 400, 6);
    expect(hatchArea({ ...base, islands: "ignore" })).toBeCloseTo(10000, 6);
  });
});

describe("ponto interno da hachura", () => {
  it("cai dentro da região, fora das ilhas", () => {
    const outer = { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] };
    // A ilha cobre o centro: o ponto precisa vir de outro trecho.
    const hole = { points: [{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 90 }, { x: 10, y: 90 }] };
    const hatch = { id: "h", layerId: "layer_0", type: "hatch" as const, loops: [outer, hole], fill: "solid" as const };
    const seed = hatchSeedPoint(hatch)!;

    expect(seed).not.toBeNull();
    expect(pointInHatch(seed, hatch.loops, "normal")).toBe(true);
  });
});
