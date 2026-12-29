import { describe, expect, it } from "vitest";
import { getEntityGripPoints, supportsEntityGrips, updateEntityByGrip, type GripEntityShape } from "./entityGrips";
import type { GridTableRoleStyle } from "./gridTable";

const leader: Extract<GripEntityShape, { kind: "multileader" }> = {
  type: "annotation",
  kind: "multileader",
  roots: [
    { joint: { x: 50, y: 20 }, dogleg: { x: 10, y: 0 }, lines: [[{ x: 0, y: 0 }, { x: 20, y: 10 }], [{ x: 0, y: 40 }]] },
    { joint: { x: 50, y: 80 }, lines: [[{ x: 5, y: 90 }]] }
  ],
  contentPosition: { x: 62, y: 20 }
};

const role = (extra: Partial<GridTableRoleStyle> = {}): GridTableRoleStyle => ({ textHeight: 2.5, align: "middleLeft", bold: false, ...extra });

const gridTable: Extract<GripEntityShape, { kind: "gridTable" }> = {
  type: "annotation",
  kind: "gridTable",
  position: { x: 10, y: 20 },
  columnWidths: [40, 20],
  rowHeights: [8, 8],
  cells: [[{ text: "A" }, { text: "B" }], [{ text: "C" }, { text: "D" }]],
  merges: [],
  marginX: 1.5,
  marginY: 1,
  titleRow: false,
  headerRow: false,
  title: role(),
  header: role(),
  data: role(),
  outerBorder: true,
  innerBorder: true
};

describe("grips da chamada múltipla", () => {
  it("há grip na ponta, no vértice, na junção e no texto", () => {
    const ids = getEntityGripPoints(leader).map((grip) => grip.id);

    expect(ids).toEqual(["tip:0:0", "v:0:0:1", "tip:0:1", "joint:0", "tip:1:0", "joint:1", "content"]);
    expect(supportsEntityGrips(leader)).toBe(true);
  });

  it("mover a ponta só muda a ponta", () => {
    const moved = updateEntityByGrip(leader, "tip:0:1", { x: 3, y: 44 })!;

    expect(moved.roots[0]!.lines[1]![0]).toEqual({ x: 3, y: 44 });
    expect(moved.roots[0]!.lines[0]).toEqual(leader.roots[0]!.lines[0]);
    expect(moved.roots[0]!.joint).toEqual(leader.roots[0]!.joint);
  });

  it("mover um vértice intermediário", () => {
    const moved = updateEntityByGrip(leader, "v:0:0:1", { x: 25, y: 12 })!;

    expect(moved.roots[0]!.lines[0]![1]).toEqual({ x: 25, y: 12 });
  });

  it("mover a junção com apoio mantém o ponto de ligação com o texto", () => {
    const moved = updateEntityByGrip(leader, "joint:0", { x: 40, y: 30 })!;
    const root = moved.roots[0]!;

    expect(root.joint).toEqual({ x: 40, y: 30 });
    expect({ x: root.joint.x + root.dogleg!.x, y: root.joint.y + root.dogleg!.y }).toEqual({ x: 60, y: 20 });
  });

  it("mover a junção sem apoio só anda a junção", () => {
    const moved = updateEntityByGrip(leader, "joint:1", { x: 40, y: 70 })!;

    expect(moved.roots[1]!.joint).toEqual({ x: 40, y: 70 });
    expect(moved.roots[1]!.dogleg).toBeUndefined();
  });

  it("mover o texto leva as junções junto e as pontas ficam", () => {
    const moved = updateEntityByGrip(leader, "content", { x: 72, y: 30 })!;

    expect(moved.contentPosition).toEqual({ x: 72, y: 30 });
    expect(moved.roots[0]!.joint).toEqual({ x: 60, y: 30 });
    expect(moved.roots[1]!.joint).toEqual({ x: 60, y: 90 });
    expect(moved.roots[0]!.lines[0]![0]).toEqual({ x: 0, y: 0 });
  });

  it("grips inexistentes não fazem nada", () => {
    expect(updateEntityByGrip(leader, "tip:9:0", { x: 0, y: 0 })).toBeNull();
    expect(updateEntityByGrip(leader, "v:0:0:9", { x: 0, y: 0 })).toBeNull();
    expect(updateEntityByGrip(leader, "xyz", { x: 0, y: 0 })).toBeNull();
  });
});

describe("grips da tabela em grade", () => {
  it("canto, colunas e linhas", () => {
    const ids = getEntityGripPoints(gridTable).map((grip) => grip.id);

    expect(ids).toEqual(["insert", "col:0", "col:1", "row:0", "row:1"]);
  });

  it("os grips ficam nas bordas", () => {
    const grips = new Map(getEntityGripPoints(gridTable).map((grip) => [grip.id, grip.point]));

    expect(grips.get("col:0")).toEqual({ x: 50, y: 20 });
    expect(grips.get("col:1")).toEqual({ x: 70, y: 20 });
    expect(grips.get("row:0")).toEqual({ x: 10, y: 28 });
  });

  it("arrastar uma borda de coluna muda a largura", () => {
    const resized = updateEntityByGrip(gridTable, "col:0", { x: 65, y: 20 })!;

    expect(resized.columnWidths).toEqual([55, 20]);
    expect(updateEntityByGrip(gridTable, "col:0", { x: 5, y: 20 })).toBeNull();
  });

  it("arrastar uma borda de linha muda a altura mínima", () => {
    const resized = updateEntityByGrip(gridTable, "row:1", { x: 10, y: 50 })!;

    expect(resized.rowHeights).toEqual([8, 22]);
  });

  it("o canto move a tabela e a tabela girada acompanha o giro", () => {
    expect(updateEntityByGrip(gridTable, "insert", { x: 0, y: 0 })!.position).toEqual({ x: 0, y: 0 });

    const rotated = { ...gridTable, rotation: Math.PI / 2 };
    const grip = getEntityGripPoints(rotated).find((item) => item.id === "col:0")!;

    expect(grip.point.x).toBeCloseTo(10, 9);
    expect(grip.point.y).toBeCloseTo(60, 9);
    expect(updateEntityByGrip(rotated, "col:0", { x: 10, y: 70 })!.columnWidths).toEqual([50, 20]);
  });
});
