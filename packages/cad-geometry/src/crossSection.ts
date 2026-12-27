/**
 * Seção transversal: aplica a seção-tipo (plataforma e taludes) sobre o terreno e mede as áreas de corte e
 * aterro. Afastamentos em metros (negativo = esquerda) e cotas em metros.
 */

export type SectionPoint = Readonly<{ offset: number; z: number }>;

export type SectionTemplate = Readonly<{
  leftWidth: number;
  rightWidth: number;
  // Declividade transversal da plataforma em %, positiva caindo do eixo para as bordas.
  crossSlope: number;
  // Taludes na razão H:V (1,5 = 1,5 na horizontal para 1 na vertical).
  cutSlope: number;
  fillSlope: number;
  // Bermas: a cada `benchHeight` de talude, um patamar de `benchWidth` (0 = sem bermas).
  benchHeight: number;
  benchWidth: number;
}>;

export type SideKind = "cut" | "fill" | "open";

export type DesignSection = Readonly<{
  // Da ponta esquerda (off-set) à direita.
  points: ReadonlyArray<SectionPoint>;
  leftKind: SideKind;
  rightKind: SideKind;
}>;

export function validateSectionTemplate(template: SectionTemplate): string | null {
  const values = [template.leftWidth, template.rightWidth, template.crossSlope, template.cutSlope, template.fillSlope, template.benchHeight, template.benchWidth];

  if (!values.every((value) => Number.isFinite(value))) return "A seção-tipo tem valores inválidos.";
  if (template.leftWidth < 0 || template.rightWidth < 0 || template.leftWidth + template.rightWidth <= 0) return "A plataforma precisa de largura maior que zero.";
  if (template.cutSlope <= 0 || template.fillSlope <= 0) return "Os taludes (H:V) devem ser maiores que zero.";
  if (template.benchHeight < 0 || template.benchWidth < 0) return "As bermas não podem ter medidas negativas.";

  return null;
}

/** Cota do terreno num afastamento; null fora da linha de terreno. */
export function sectionElevationAt(terrain: ReadonlyArray<SectionPoint>, offset: number): number | null {
  const first = terrain[0];
  const last = terrain[terrain.length - 1];

  if (first === undefined || last === undefined || offset < first.offset - 1e-9 || offset > last.offset + 1e-9) return null;

  let low = 0;
  let high = terrain.length - 1;

  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (terrain[middle]!.offset <= offset) low = middle;
    else high = middle;
  }

  const a = terrain[low]!;
  const b = terrain[high]!;
  const ratio = b.offset > a.offset ? Math.min(1, Math.max(0, (offset - a.offset) / (b.offset - a.offset))) : 0;

  return a.z + (b.z - a.z) * ratio;
}

/**
 * Sai da borda da plataforma para fora (direction −1 ou +1) até o talude encontrar o terreno (off-set).
 */
function walkSlope(
  terrain: ReadonlyArray<SectionPoint>,
  edge: SectionPoint,
  direction: -1 | 1,
  template: SectionTemplate
): { points: SectionPoint[]; kind: SideKind } {
  const ground = sectionElevationAt(terrain, edge.offset);

  if (ground === null) return { points: [], kind: "open" };
  if (Math.abs(ground - edge.z) < 1e-9) return { points: [], kind: ground >= edge.z ? "cut" : "fill" };

  const cut = ground > edge.z;
  const ratio = cut ? template.cutSlope : template.fillSlope;
  const rise = (cut ? 1 : -1) / ratio;
  const sign = cut ? 1 : -1;
  // Vértices do terreno à frente, do mais próximo ao mais distante.
  const ahead = terrain.filter((point) => (point.offset - edge.offset) * direction > 1e-12);
  if (direction < 0) ahead.reverse();

  const points: SectionPoint[] = [];
  let current = edge;
  let index = 0;

  // Avança `run` na horizontal com inclinação `slope`; devolve true quando encontrou o terreno (ou acabou).
  const advance = (run: number, slope: number): "hit" | "end" | "next" => {
    const origin = current;
    const limit = origin.offset + direction * run;
    let previous = origin;
    let previousGap = sectionElevationAt(terrain, origin.offset)! - origin.z;

    for (;;) {
      const vertex = ahead[index];
      const atLimit = vertex === undefined || (vertex.offset - limit) * direction >= 0;

      if (vertex === undefined && !Number.isFinite(limit)) {
        points.push(previous);
        return "end";
      }

      const offset = atLimit && Number.isFinite(limit) ? limit : vertex!.offset;
      const z = origin.z + slope * Math.abs(offset - origin.offset);
      const groundAt = sectionElevationAt(terrain, offset);

      if (groundAt === null) {
        points.push(previous);
        return "end";
      }

      const gap = groundAt - z;

      if (gap * sign <= 1e-9) {
        const t = previousGap / (previousGap - gap);
        const hit = { offset: previous.offset + (offset - previous.offset) * t, z: previous.z + (z - previous.z) * t };
        points.push(hit);
        current = hit;
        return "hit";
      }

      previous = { offset, z };
      previousGap = gap;

      if (atLimit) {
        points.push(previous);
        current = previous;
        return "next";
      }

      index++;
    }
  };

  const benches = template.benchHeight > 0;

  for (let level = 0; level < 200; level++) {
    let result = advance(benches ? template.benchHeight * ratio : Infinity, rise);

    if (result === "next" && template.benchWidth > 0) result = advance(template.benchWidth, 0);
    if (result === "hit") return { points, kind: cut ? "cut" : "fill" };
    if (result === "end") return { points, kind: "open" };
  }

  return { points, kind: "open" };
}

export function designCrossSection(terrain: ReadonlyArray<SectionPoint>, centerElevation: number, template: SectionTemplate): DesignSection {
  const fall = template.crossSlope / 100;
  const leftEdge = { offset: -template.leftWidth, z: centerElevation - fall * template.leftWidth };
  const rightEdge = { offset: template.rightWidth, z: centerElevation - fall * template.rightWidth };
  const left = walkSlope(terrain, leftEdge, -1, template);
  const right = walkSlope(terrain, rightEdge, 1, template);
  const points = [...left.points].reverse();

  points.push(leftEdge, { offset: 0, z: centerElevation }, rightEdge, ...right.points);

  return {
    points: points.filter((point, index) => index === 0 || Math.abs(point.offset - points[index - 1]!.offset) > 1e-9 || Math.abs(point.z - points[index - 1]!.z) > 1e-9),
    leftKind: left.kind,
    rightKind: right.kind
  };
}

/** Áreas (m²) entre o terreno e o projeto, na faixa em que os dois existem. */
export function sectionAreas(terrain: ReadonlyArray<SectionPoint>, design: ReadonlyArray<SectionPoint>): Readonly<{ cut: number; fill: number }> {
  if (terrain.length < 2 || design.length < 2) return { cut: 0, fill: 0 };

  const from = Math.max(terrain[0]!.offset, design[0]!.offset);
  const to = Math.min(terrain[terrain.length - 1]!.offset, design[design.length - 1]!.offset);
  const offsets = [...new Set([from, to, ...terrain.map((p) => p.offset), ...design.map((p) => p.offset)])]
    .filter((offset) => offset >= from && offset <= to)
    .sort((a, b) => a - b);
  let cut = 0;
  let fill = 0;
  const add = (height: number, width: number): void => {
    if (height > 0) cut += height * width;
    else fill -= height * width;
  };

  for (let i = 0; i + 1 < offsets.length; i++) {
    const a = offsets[i]!;
    const b = offsets[i + 1]!;
    const ha = sectionElevationAt(terrain, a)! - sectionElevationAt(design, a)!;
    const hb = sectionElevationAt(terrain, b)! - sectionElevationAt(design, b)!;

    if (ha * hb < 0) {
      // O terreno cruza o projeto no meio do intervalo: dois triângulos.
      const middle = a + ((b - a) * ha) / (ha - hb);
      add(ha / 2, middle - a);
      add(hb / 2, b - middle);
    } else {
      add((ha + hb) / 2, b - a);
    }
  }

  return { cut, fill };
}
