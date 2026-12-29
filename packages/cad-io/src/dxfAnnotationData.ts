import type { AnnotationEntity, BlockDefinition, CadEntity } from "@cad-web/cad-core";
import { validateCadEntityItem } from "./json";

/**
 * Dados do CAD-WEB que viajam num DXF dentro do próprio objeto: a chamada múltipla e a tabela em grade saem como um
 * bloco com o desenho (qualquer programa mostra) e levam, nos dados estendidos (XDATA) da inserção, a entidade para
 * o CAD-WEB reconstruir o objeto editável ao reabrir o arquivo. Quem edita a inserção fora (mover, girar, escalar)
 * leva a entidade junto, porque o importador compara a inserção atual com a que foi gravada.
 */

export const DXF_ANNOTATION_APP = "CADWEB_ANNOT";
// Prefixo dos blocos gerados; o importador descarta os que sobraram sem uso depois de reconstruir o objeto.
export const DXF_ANNOTATION_BLOCK_PREFIX = "CADWEB_OBJ_";
// O AutoCAD limita cada texto de dados estendidos a 255 caracteres.
const CHUNK_LENGTH = 200;
const PAYLOAD_VERSION = 1;

export type EmbeddedAnnotation = Readonly<{
  entity: AnnotationEntity;
  // Unidades do desenho por milímetro do arquivo gravado (o divisor `us` da exportação).
  unitDivisor: number;
}>;

/** Tipos de anotação que viajam como objeto próprio nos dados estendidos (os demais só viram bloco). */
export function isEmbeddedKind(kind: AnnotationEntity["kind"]): boolean {
  return kind === "multileader" || kind === "gridTable";
}

// Definições geradas pelo exportador → a anotação de origem.
const sources = new WeakMap<BlockDefinition, AnnotationEntity>();

export function rememberEmbeddedAnnotation(definition: BlockDefinition, entity: AnnotationEntity): void {
  sources.set(definition, entity);
}

export function embeddedAnnotationOf(definition: BlockDefinition | undefined): AnnotationEntity | undefined {
  return definition === undefined ? undefined : sources.get(definition);
}

/**
 * O JSON da entidade, sem identificador nem camada (o importador dá os próprios), em pedaços para o XDATA. Só ASCII
 * (o que não é vira \\uXXXX), para qualquer página de código do arquivo gravar e ler igual.
 */
export function encodeAnnotationChunks(source: AnnotationEntity, unitDivisor: number): string[] {
  const { id: _id, layerId: _layerId, ...entity } = source as AnnotationEntity & { id: string; layerId: string };
  const json = JSON.stringify({ v: PAYLOAD_VERSION, us: unitDivisor, entity }).replace(/[^\u0020-\u007e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const chunks: string[] = [];

  for (let index = 0; index < json.length; index += CHUNK_LENGTH) {
    chunks.push(json.slice(index, index + CHUNK_LENGTH));
  }

  return chunks;
}

/**
 * Lê o XDATA do CAD-WEB de uma entidade do DXF (lista plana de grupos). Devolve a anotação com um id e uma camada
 * provisórios, ou null quando não há dados, a versão é outra ou a entidade não passa na validação.
 */
export function decodeAnnotationXdata(codes: ReadonlyArray<number>, values: ReadonlyArray<string>): EmbeddedAnnotation | null {
  let start = -1;

  for (let index = 0; index < codes.length; index += 1) {
    if (codes[index] === 1001 && values[index]!.trim() === DXF_ANNOTATION_APP) {
      start = index + 1;
      break;
    }
  }

  if (start === -1) return null;

  let json = "";

  for (let index = start; index < codes.length && codes[index] !== 1001; index += 1) {
    if (codes[index] === 1000) json += values[index]!;
  }

  try {
    const payload = JSON.parse(json) as { v?: unknown; us?: unknown; entity?: unknown };

    if (payload.v !== PAYLOAD_VERSION || typeof payload.us !== "number" || !(payload.us > 0) || typeof payload.entity !== "object" || payload.entity === null) {
      return null;
    }

    const entity = { id: "embedded", layerId: "layer_0", ...(payload.entity as object) } as CadEntity;

    validateCadEntityItem(entity);

    return entity.type === "annotation" && isEmbeddedKind(entity.kind) ? { entity, unitDivisor: payload.us } : null;
  } catch {
    return null;
  }
}
