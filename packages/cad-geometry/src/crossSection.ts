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

/**
 * Forma da plataforma numa estaca quando difere da seção-tipo (superlargura e superelevação): larguras e inclinações de
 * cada lado, em decimal (positiva = desce do eixo para a borda).
 */
export type PlatformShape = Readonly<{ leftWidth: number; rightWidth: number; leftFall: number; rightFall: number }>;

export function designCrossSection(terrain: ReadonlyArray<SectionPoint>, centerElevation: number, template: SectionTemplate, shape?: PlatformShape): DesignSection {
  const fall = template.crossSlope / 100;
  const leftWidth = shape?.leftWidth ?? template.leftWidth;
  const rightWidth = shape?.rightWidth ?? template.rightWidth;
  const leftEdge = { offset: -leftWidth, z: centerElevation - (shape?.leftFall ?? fall) * leftWidth };
  const rightEdge = { offset: rightWidth, z: centerElevation - (shape?.rightFall ?? fall) * rightWidth };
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

/** Área e primeiro momento (em relação ao afastamento 0) de uma faixa de altura linear entre `a` e `b`. */
function trapezoidPiece(a: number, b: number, heightA: number, heightB: number): Readonly<{ area: number; moment: number }> {
  const width = b - a;
  const area = (width * (heightA + heightB)) / 2;

  // Centroide medido de `a`: width (hA + 2 hB) / (3 (hA + hB)); o momento é área × posição do centroide.
  return { area, moment: a * area + (width * width * (heightA + 2 * heightB)) / 6 };
}

export type AreaMoment = Readonly<{ area: number; moment: number }>;

export type SectionAreaDetails = Readonly<{
  cut: number;
  fill: number;
  // Primeiro momento (m³) das áreas em relação ao eixo; momento / área = afastamento do centroide.
  cutMoment: number;
  fillMoment: number;
}>;

/** Faixa de afastamentos em que o terreno e o projeto existem, com os vértices dos dois. */
function sharedOffsets(terrain: ReadonlyArray<SectionPoint>, design: ReadonlyArray<SectionPoint>): number[] {
  if (terrain.length < 2 || design.length < 2) return [];

  const from = Math.max(terrain[0]!.offset, design[0]!.offset);
  const to = Math.min(terrain[terrain.length - 1]!.offset, design[design.length - 1]!.offset);

  return [...new Set([from, to, ...terrain.map((p) => p.offset), ...design.map((p) => p.offset)])]
    .filter((offset) => offset >= from && offset <= to)
    .sort((a, b) => a - b);
}

/** Áreas (m²) de corte e aterro entre o terreno e o projeto, com os momentos para achar os centroides. */
export function sectionAreaDetails(terrain: ReadonlyArray<SectionPoint>, design: ReadonlyArray<SectionPoint>): SectionAreaDetails {
  const offsets = sharedOffsets(terrain, design);
  let cut = 0;
  let fill = 0;
  let cutMoment = 0;
  let fillMoment = 0;
  const add = (a: number, b: number, heightA: number, heightB: number): void => {
    if (heightA + heightB > 0) {
      const piece = trapezoidPiece(a, b, heightA, heightB);
      cut += piece.area;
      cutMoment += piece.moment;
    } else {
      const piece = trapezoidPiece(a, b, -heightA, -heightB);
      fill += piece.area;
      fillMoment += piece.moment;
    }
  };

  for (let i = 0; i + 1 < offsets.length; i++) {
    const a = offsets[i]!;
    const b = offsets[i + 1]!;
    const ha = sectionElevationAt(terrain, a)! - sectionElevationAt(design, a)!;
    const hb = sectionElevationAt(terrain, b)! - sectionElevationAt(design, b)!;

    if (ha * hb < 0) {
      // O terreno cruza o projeto no meio do intervalo: dois triângulos.
      const middle = a + ((b - a) * ha) / (ha - hb);
      add(a, middle, ha, 0);
      add(middle, b, 0, hb);
    } else {
      add(a, b, ha, hb);
    }
  }

  return { cut, fill, cutMoment, fillMoment };
}

/** Áreas (m²) entre o terreno e o projeto, na faixa em que os dois existem. */
export function sectionAreas(terrain: ReadonlyArray<SectionPoint>, design: ReadonlyArray<SectionPoint>): Readonly<{ cut: number; fill: number }> {
  const { cut, fill } = sectionAreaDetails(terrain, design);

  return { cut, fill };
}

/**
 * Topo de uma camada de material abaixo da primeira: cota fixa (camada horizontal) ou profundidade abaixo do
 * terreno (camada paralela ao terreno).
 */
export type LayerBoundary = Readonly<{ kind: "elevation" | "depth"; value: number }>;

/**
 * Área de corte (m²) e momento de cada camada de material. A camada 0 começa no terreno; a camada k começa no
 * topo `boundaries[k − 1]` (nunca acima do terreno nem da camada de cima) e vai até o topo da seguinte; a última
 * segue para baixo. Só entra o que está acima do projeto (o corte). A soma das camadas é a área de corte da seção.
 */
export function sectionMaterialCuts(terrain: ReadonlyArray<SectionPoint>, design: ReadonlyArray<SectionPoint>, boundaries: ReadonlyArray<LayerBoundary>): AreaMoment[] {
  const layers = boundaries.length + 1;
  const area = new Array<number>(layers).fill(0);
  const moment = new Array<number>(layers).fill(0);
  const offsets = sharedOffsets(terrain, design);

  // Em cada trecho entre vértices o terreno, o projeto e as camadas são retas; os pontos onde duas retas se
  // cruzam separam trechos em que a espessura de cada camada é linear.
  const thickness = (x: number): number[] => {
    const ground = sectionElevationAt(terrain, x)!;
    const floor = sectionElevationAt(design, x)!;
    const tops = [ground];

    boundaries.forEach((boundary) => {
      const raw = boundary.kind === "elevation" ? boundary.value : ground - boundary.value;
      tops.push(Math.min(tops[tops.length - 1]!, raw));
    });

    return tops.map((top, k) => {
      const bottom = k + 1 < tops.length ? Math.max(tops[k + 1]!, floor) : floor;

      return Math.max(0, top - bottom);
    });
  };

  for (let i = 0; i + 1 < offsets.length; i++) {
    const a = offsets[i]!;
    const b = offsets[i + 1]!;
    const lines: Array<readonly [number, number]> = [
      [sectionElevationAt(terrain, a)!, sectionElevationAt(terrain, b)!],
      [sectionElevationAt(design, a)!, sectionElevationAt(design, b)!]
    ];

    boundaries.forEach((boundary) => {
      lines.push(boundary.kind === "elevation" ? [boundary.value, boundary.value] : [lines[0]![0] - boundary.value, lines[0]![1] - boundary.value]);
    });

    const breaks = [0, 1];

    for (let p = 0; p < lines.length; p++) {
      for (let q = p + 1; q < lines.length; q++) {
        const slope = lines[p]![1] - lines[p]![0] - (lines[q]![1] - lines[q]![0]);

        if (Math.abs(slope) < 1e-12) continue;

        const t = (lines[q]![0] - lines[p]![0]) / slope;
        if (t > 1e-9 && t < 1 - 1e-9) breaks.push(t);
      }
    }

    breaks.sort((x, y) => x - y);

    for (let j = 0; j + 1 < breaks.length; j++) {
      const x0 = a + (b - a) * breaks[j]!;
      const x1 = a + (b - a) * breaks[j + 1]!;

      if (x1 - x0 < 1e-12) continue;

      const h0 = thickness(x0);
      const h1 = thickness(x1);

      for (let k = 0; k < layers; k++) {
        const piece = trapezoidPiece(x0, x1, h0[k]!, h1[k]!);
        area[k]! += piece.area;
        moment[k]! += piece.moment;
      }
    }
  }

  return area.map((value, k) => ({ area: value, moment: moment[k]! }));
}
