import type { AlignedDimensionDef, AngularDimensionDef, DimensionStyle, DiameterDimensionDef, LinearDimensionDef, RadiusDimensionDef } from "@cad-web/cad-core";
import type { DimensionArrowType, Point2D } from "@cad-web/cad-geometry";
import { aciToHex } from "./dxfColors";
import { decodeDxfText, DXF_TEXT_CAP_RATIO } from "./dxfText";

/**
 * Leitura de DIMENSION do DXF como cota editável do CAD-WEB: pontos de definição, estilo (DIMSTYLE) e sobrescritas
 * de estilo da própria cota (dados estendidos DSTYLE). O módulo trabalha com pontos já convertidos para o documento
 * (Y para baixo, milímetros) por quem chama; aqui só se interpretam os grupos.
 */

// Registro DXF visto de fora: o necessário para ler grupos sem depender da classe interna do importador.
export type DxfGroups = Readonly<{
  type: string;
  codes: ReadonlyArray<number>;
  values: ReadonlyArray<string>;
  str(code: number): string | undefined;
  num(code: number, fallback: number): number;
}>;

export type ImportedDimension = Readonly<{
  dimensionType: "linear" | "aligned" | "radius" | "diameter" | "angular";
  definition: LinearDimensionDef | AlignedDimensionDef | RadiusDimensionDef | DiameterDimensionDef | AngularDimensionDef;
}>;

type PointMap = (x: number, y: number) => Point2D;

const EPS = 1e-9;

function readPoint(record: DxfGroups, code: number, map: PointMap): Point2D | null {
  if (record.str(code) === undefined || record.str(code + 10) === undefined) {
    return null;
  }

  return map(record.num(code, 0), record.num(code + 10, 0));
}

function intersectLines(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): Point2D | null {
  const rx = a2.x - a1.x;
  const ry = a2.y - a1.y;
  const sx = b2.x - b1.x;
  const sy = b2.y - b1.y;
  const denominator = rx * sy - ry * sx;

  if (Math.abs(denominator) < EPS * Math.max(1, Math.hypot(rx, ry) * Math.hypot(sx, sy))) {
    return null;
  }

  const t = ((b1.x - a1.x) * sy - (b1.y - a1.y) * sx) / denominator;
  return { x: a1.x + rx * t, y: a1.y + ry * t };
}

function farther(vertex: Point2D, a: Point2D, b: Point2D): Point2D {
  return Math.hypot(a.x - vertex.x, a.y - vertex.y) >= Math.hypot(b.x - vertex.x, b.y - vertex.y) ? a : b;
}

/**
 * Pontos de definição da DIMENSION (grupo 70 & 7: 0 linear, 1 alinhada, 2 angular por duas linhas, 3 diâmetro,
 * 4 raio, 5 angular por três pontos). Devolve null para o que o CAD-WEB não representa (ordenada, linear girada em
 * ângulo qualquer) ou quando faltam pontos: o importador então mantém o desenho do bloco anônimo.
 */
export function readDimensionDefinition(record: DxfGroups, map: PointMap): ImportedDimension | null {
  const kind = Math.round(record.num(70, 0)) & 7;
  const p10 = readPoint(record, 10, map);
  const p11 = readPoint(record, 11, map);
  const p13 = readPoint(record, 13, map);
  const p14 = readPoint(record, 14, map);
  const p15 = readPoint(record, 15, map);
  const p16 = readPoint(record, 16, map);

  if (kind === 0 || kind === 1) {
    if (p10 === null || p13 === null || p14 === null || Math.hypot(p14.x - p13.x, p14.y - p13.y) < EPS) {
      return null;
    }

    if (kind === 1) {
      return { dimensionType: "aligned", definition: { firstPoint: p13, secondPoint: p14, dimensionLinePoint: p10 } };
    }

    // O ângulo (50) é o da linha de cota; só horizontal e vertical existem no CAD-WEB.
    const angle = ((record.num(50, 0) % 180) + 180) % 180;
    const orientation = Math.min(angle, 180 - angle) < 1e-4 ? "horizontal" : Math.abs(angle - 90) < 1e-4 ? "vertical" : null;

    return orientation === null
      ? null
      : { dimensionType: "linear", definition: { firstPoint: p13, secondPoint: p14, dimensionLinePoint: p10, orientation } };
  }

  if (kind === 4 || kind === 3) {
    // Raio: 10 = centro e 15 = ponto no círculo. Diâmetro: 10 e 15 são os dois extremos.
    if (p10 === null || p15 === null) {
      return null;
    }

    const center = kind === 4 ? p10 : { x: (p10.x + p15.x) / 2, y: (p10.y + p15.y) / 2 };
    const radius = kind === 4 ? Math.hypot(p15.x - p10.x, p15.y - p10.y) : Math.hypot(p15.x - p10.x, p15.y - p10.y) / 2;

    if (!(radius > EPS)) {
      return null;
    }

    // O texto (11) fica no fim da linha de chamada; sem ele, a chamada sai sobre o ponto do círculo.
    const leaderEndPoint = p11 ?? p15;
    const definition = { center, radius, leaderEndPoint };

    return kind === 4 ? { dimensionType: "radius", definition } : { dimensionType: "diameter", definition };
  }

  if (kind === 5) {
    // Três pontos: 15 = vértice, 13 e 14 = pontos nos lados, 10 = ponto do arco de cota.
    if (p10 === null || p13 === null || p14 === null || p15 === null) {
      return null;
    }

    return { dimensionType: "angular", definition: { vertex: p15, firstPoint: p13, secondPoint: p14, arcPoint: p10 } };
  }

  if (kind === 2) {
    // Duas linhas: 13→14 e 15→10; o vértice é o cruzamento delas e 16 fica sobre o arco.
    if (p10 === null || p13 === null || p14 === null || p15 === null || p16 === null) {
      return null;
    }

    const vertex = intersectLines(p13, p14, p15, p10);

    if (vertex === null) {
      return null;
    }

    return {
      dimensionType: "angular",
      definition: { vertex, firstPoint: farther(vertex, p13, p14), secondPoint: farther(vertex, p15, p10), arcPoint: p16 }
    };
  }

  return null;
}

// ------------------------------------------------------------------------------------------------
// Estilos
// ------------------------------------------------------------------------------------------------

export type ImportedDimStyle = Readonly<{ name: string } & Omit<DimensionStyle, "id" | "name">>;

function colorOf(index: number): string | undefined {
  return index > 0 && index < 256 ? aciToHex(index) ?? undefined : undefined;
}

// DIMPOST: "<>" marca onde vai o valor; o que vem depois é o sufixo (sem marca, o texto todo é o sufixo).
function suffixOf(post: string): string {
  const marker = post.indexOf("<>");
  return marker === -1 ? post : post.slice(marker + 2);
}

/**
 * DIMLFAC (144) como fator do estilo. `valueFactor` compensa a diferença entre a unidade do arquivo e a unidade de
 * exibição do documento (1 quando são a mesma), para o valor mostrado ser o do AutoCAD. Valores negativos valem só
 * no espaço de papel e são ignorados.
 */
function linearFactorOf(dimlfac: number, valueFactor: number): number | undefined {
  const factor = (dimlfac > 0 ? dimlfac : 1) * valueFactor;
  return Math.abs(factor - 1) > 1e-9 ? factor : undefined;
}

/**
 * Estilo de cota (DIMSTYLE). `scale` converte as unidades do arquivo em milímetros; DIMSCALE (40) multiplica os
 * tamanhos, como no AutoCAD. Variáveis ausentes valem os padrões do AutoCAD.
 */
export function readDimStyle(record: DxfGroups, scale: number, valueFactor = 1): ImportedDimStyle | null {
  const name = (record.str(2) ?? "").trim();

  if (name === "") {
    return null;
  }

  const dimscale = record.num(40, 1) > 0 ? record.num(40, 1) : 1;
  const size = (code: number, fallback: number): number => record.num(code, fallback) * dimscale * scale;
  const tick = record.num(142, 0) > 0;
  // DIMTSZ é metade do tamanho da marca arquitetônica do CAD-WEB (ver o exportador), por isso dobra.
  const arrowSize = tick ? 2 * record.num(142, 0) * dimscale * scale : size(41, 0.18);
  const lineColor = colorOf(record.num(176, 0));
  const textColor = colorOf(record.num(178, 0));
  const arrowType: DimensionArrowType = tick ? "tick" : "arrow";
  const linearFactor = linearFactorOf(record.num(144, 1), valueFactor);

  return {
    name,
    // DIMTXT é a altura das maiúsculas; o corpo do texto do CAD-WEB é maior (DXF_TEXT_CAP_RATIO), então o tamanho visual se mantém.
    textHeight: size(140, 0.18) / DXF_TEXT_CAP_RATIO,
    arrowSize,
    extensionOffset: size(42, 0.0625),
    extensionOvershoot: size(44, 0.18),
    precision: Math.max(0, Math.min(8, Math.round(record.num(271, 2)))),
    unitSuffix: suffixOf(decodeDxfText(record.str(3) ?? "")),
    arrowType,
    ...(linearFactor !== undefined ? { linearFactor } : {}),
    ...(lineColor !== undefined ? { lineColor } : {}),
    ...(textColor !== undefined ? { textColor } : {})
  };
}

/**
 * Sobrescritas de estilo da própria cota, gravadas como dados estendidos: 1001 ACAD, 1000 DSTYLE, 1002 {, pares
 * (1070 código da variável, valor) e 1002 }. Só as variáveis que o CAD-WEB conhece entram.
 */
export function readDimensionOverrides(record: DxfGroups, scale: number, valueFactor = 1): Partial<DimensionStyle> {
  const start = record.codes.findIndex((code, index) => code === 1000 && record.values[index]!.trim().toUpperCase() === "DSTYLE");

  if (start === -1) {
    return {};
  }

  const overrides: Record<string, unknown> = {};
  const rawNumber = (index: number): number => Number(record.values[index]!.trim());
  let dimscale = 1;
  const pairs: Array<{ code: number; value: string }> = [];

  for (let index = start + 1; index < record.codes.length; index += 1) {
    if (record.codes[index] === 1002) {
      if (record.values[index]!.trim() === "}") {
        break;
      }

      continue;
    }

    if (record.codes[index] === 1070 && index + 1 < record.codes.length) {
      pairs.push({ code: rawNumber(index), value: record.values[index + 1]!.trim() });
      index += 1;
    }
  }

  const find = (code: number): string | undefined => pairs.find((pair) => pair.code === code)?.value;

  if (find(40) !== undefined && Number(find(40)) > 0) {
    dimscale = Number(find(40));
  }

  const length = (code: number): number | undefined => {
    const value = find(code);
    return value === undefined || !Number.isFinite(Number(value)) ? undefined : Number(value) * dimscale * scale;
  };
  const set = (key: string, value: unknown): void => {
    if (value !== undefined) {
      overrides[key] = value;
    }
  };

  const capHeight = length(140);

  set("textHeight", capHeight === undefined ? undefined : capHeight / DXF_TEXT_CAP_RATIO);
  set("arrowSize", length(41));
  set("extensionOffset", length(42));
  set("extensionOvershoot", length(44));

  const precision = find(271);

  if (precision !== undefined && Number.isFinite(Number(precision))) {
    set("precision", Math.max(0, Math.min(8, Math.round(Number(precision)))));
  }

  const tick = find(142);

  if (tick !== undefined && Number.isFinite(Number(tick))) {
    set("arrowType", Number(tick) > 0 ? "tick" : "arrow");

    if (Number(tick) > 0 && overrides.arrowSize === undefined) {
      set("arrowSize", 2 * Number(tick) * dimscale * scale);
    }
  }

  const linear = find(144);

  if (linear !== undefined && Number(linear) > 0) {
    set("linearFactor", Number(linear) * valueFactor);
  }

  const line = colorOf(Number(find(176) ?? 0));
  const text = colorOf(Number(find(178) ?? 0));

  set("lineColor", line);
  set("textColor", text);

  return overrides as Partial<DimensionStyle>;
}

/** Id do estilo no documento a partir do nome do DIMSTYLE ("Standard" é o estilo padrão do documento). */
export function dimStyleId(name: string): string {
  const slug = name.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return `dimstyle_${slug === "" ? "style" : slug}`;
}
