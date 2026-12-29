import type { Point2D } from "@cad-web/cad-geometry";
import type { DxfRecordLike } from "./dxfLayouts";

/**
 * Referências externas e recorte (XCLIP) no DXF.
 *
 * - O bloco de uma referência externa (XREF) tem as flags 4 (referência) e/ou 8 (sobreposição) no grupo 70 e o caminho
 *   do arquivo no grupo 1; não traz entidades. As camadas que o AutoCAD cria a partir dela (`NOME|camada`, flag 16 no
 *   grupo 70 da camada) são dependentes: pertencem à origem e não entram no desenho.
 * - O recorte de uma inserção é um objeto SPATIAL_FILTER, ligado por dois dicionários (o de extensão da inserção, com
 *   ACAD_FILTER, e este com SPATIAL). Os pontos (grupos 10/20) estão no sistema do recorte; as duas matrizes de 4 × 3 (24
 *   grupos 40, em colunas, com a translação por último) levam o sistema do recorte ao do desenho (a segunda) e este ao do
 *   bloco (a primeira, a inversa da transformação da inserção). Dois pontos são um retângulo (os cantos opostos).
 */

export const XREF_BLOCK_FLAG = 4;
export const XREF_OVERLAY_FLAG = 8;
export const XREF_DEPENDENT_LAYER_FLAG = 16;

export type DxfAffine = Readonly<{ a: number; b: number; c: number; d: number; e: number; f: number }>;

export type DxfSpatialFilter = Readonly<{
  // Pontos do recorte no sistema dele (o retângulo de dois pontos já vem com os quatro cantos).
  points: ReadonlyArray<Point2D>;
  origin: Point2D;
  // Matrizes reduzidas ao plano (x' = a·x + c·y + e; y' = b·x + d·y + f); ausentes = identidade.
  inverseBlock: DxfAffine | null;
  clipToWorld: DxfAffine | null;
}>;

export type DxfDictionaries = ReadonlyMap<string, ReadonlyMap<string, string>>;

const IDENTITY: DxfAffine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** Nome sem o prefixo de caminho ("C:\obras\planta.dxf" → "planta.dxf"). */
export function xrefFileName(path: string): string {
  const parts = path.split(/[\\/]/);
  const last = parts[parts.length - 1]?.trim() ?? "";

  return last === "" ? path.trim() : last;
}

/** Dicionários da seção OBJECTS: handle → (nome em maiúsculas → handle do alvo). */
export function readDictionaries(records: ReadonlyArray<DxfRecordLike>): DxfDictionaries {
  const result = new Map<string, Map<string, string>>();

  for (const record of records) {
    if (record.type !== "DICTIONARY" && record.type !== "ACDBDICTIONARYWDFLT") {
      continue;
    }

    const handle = (record.str(5) ?? "").trim().toUpperCase();

    if (handle === "") {
      continue;
    }

    const entries = new Map<string, string>();
    let name: string | null = null;

    for (let index = 0; index < record.codes.length; index += 1) {
      const code = record.codes[index];

      if (code === 3) {
        name = record.values[index]!.trim().toUpperCase();
      } else if ((code === 350 || code === 360) && name !== null) {
        entries.set(name, record.values[index]!.trim().toUpperCase());
        name = null;
      }
    }

    result.set(handle, entries);
  }

  return result;
}

function affineOf(values: ReadonlyArray<number>): DxfAffine {
  // 4 × 3 em colunas: coluna X (3), coluna Y (3), coluna Z (3) e a translação (3).
  return { a: values[0]!, b: values[1]!, c: values[3]!, d: values[4]!, e: values[9]!, f: values[10]! };
}

/** Objetos SPATIAL_FILTER pelo handle. */
export function readSpatialFilters(records: ReadonlyArray<DxfRecordLike>): ReadonlyMap<string, DxfSpatialFilter> {
  const result = new Map<string, DxfSpatialFilter>();

  for (const record of records) {
    if (record.type !== "SPATIAL_FILTER") {
      continue;
    }

    const handle = (record.str(5) ?? "").trim().toUpperCase();
    const xs = record.all(10);
    const ys = record.all(20);
    const count = Math.min(xs.length, ys.length);

    if (handle === "" || count < 2) {
      continue;
    }

    const raw: Point2D[] = [];

    for (let index = 0; index < count; index += 1) {
      raw.push({ x: xs[index]!, y: ys[index]! });
    }

    // Dois pontos: os cantos opostos de um retângulo.
    const points = raw.length === 2
      ? [
        { x: Math.min(raw[0]!.x, raw[1]!.x), y: Math.min(raw[0]!.y, raw[1]!.y) },
        { x: Math.max(raw[0]!.x, raw[1]!.x), y: Math.min(raw[0]!.y, raw[1]!.y) },
        { x: Math.max(raw[0]!.x, raw[1]!.x), y: Math.max(raw[0]!.y, raw[1]!.y) },
        { x: Math.min(raw[0]!.x, raw[1]!.x), y: Math.max(raw[0]!.y, raw[1]!.y) }
      ]
      : raw;
    // Os 24 últimos grupos 40 são as matrizes (antes delas pode haver a distância do plano frontal).
    const matrix = record.all(40);
    const matrices = matrix.length >= 24 ? matrix.slice(-24) : null;

    result.set(handle, {
      points,
      origin: { x: record.num(11, 0), y: record.num(21, 0) },
      inverseBlock: matrices !== null ? affineOf(matrices.slice(0, 12)) : null,
      clipToWorld: matrices !== null ? affineOf(matrices.slice(12, 24)) : null
    });
  }

  return result;
}

/** O filtro espacial da inserção (dicionário de extensão → ACAD_FILTER → SPATIAL), se houver. */
export function spatialFilterOf(insert: DxfRecordLike, dictionaries: DxfDictionaries, filters: ReadonlyMap<string, DxfSpatialFilter>): DxfSpatialFilter | undefined {
  const extension = (insert.str(360) ?? "").trim().toUpperCase();
  const filterDictionary = extension === "" ? undefined : dictionaries.get(extension)?.get("ACAD_FILTER");
  const spatial = filterDictionary === undefined ? undefined : dictionaries.get(filterDictionary)?.get("SPATIAL");

  return spatial === undefined ? undefined : filters.get(spatial);
}

function apply(matrix: DxfAffine | null, point: Point2D): Point2D {
  const m = matrix ?? IDENTITY;

  return { x: m.a * point.x + m.c * point.y + m.e, y: m.b * point.x + m.d * point.y + m.f };
}

/** Os pontos do recorte nas coordenadas da definição do bloco (espaço do DXF, Y para cima). */
export function clipInBlockSpace(filter: DxfSpatialFilter): Point2D[] {
  return filter.points.map((point) => apply(filter.inverseBlock, apply(filter.clipToWorld, { x: point.x + filter.origin.x, y: point.y + filter.origin.y })));
}

/** Os pontos do recorte lidos como já estando nas coordenadas da definição (alternativa quando as matrizes não ajudam). */
export function clipRaw(filter: DxfSpatialFilter): Point2D[] {
  return filter.points.map((point) => ({ x: point.x + filter.origin.x, y: point.y + filter.origin.y }));
}
