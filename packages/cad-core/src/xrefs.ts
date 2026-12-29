import { convertUnit, scaleMatrix, transformUtm, type Point2D } from "@cad-web/cad-geometry";
import { INHERIT_LAYER_ID, transformEntityByMatrix } from "./blocks";
import type { CadImageDefinition } from "./images";
import { modelToUtm, systemOfGeoReference, utmToModel } from "./survey";
import type { BlockDefinition, BlockReferenceEntity, CadCommand, CadDocument, CadEntity, CadLayer, DimensionStyle } from "./index";
import { scaleEntity } from "./index";
import type { LineType } from "./lineTypes";

/**
 * Referência externa (XREF): o desenho de outra pessoa, ou de outra disciplina, aparece no desenho aberto sem ser copiado.
 * `document.xrefs` guarda só a ligação (de onde vem, se está carregada, o que foi mudado nas camadas); a geometria vem do
 * desenho de origem a cada abertura e **nunca** é gravada no desenho que a usa. A inserção é uma entidade `block` comum
 * (posição, giro, escala e recorte) cujo `blockName` é o nome da referência, então mover, girar, copiar, selecionar e
 * capturar pontos funcionam como num bloco.
 *
 * O desenho que o app mostra é o "desenho efetivo" (`applyXrefs`): o desenho real mais blocos, camadas, estilos de cota e
 * imagens **virtuais** da referência (ids `xref:...`, nomes `NOME|camada`, marcados por `xref`). O desenho efetivo serve só
 * para ver, medir e exportar; os comandos agem sempre no desenho real.
 */

/** De onde vem o desenho referenciado. */
export type XrefSource =
  | Readonly<{
    kind: "cloud";
    // Desenho da nuvem (qualquer projeto da empresa a que a pessoa tenha acesso de leitura).
    drawingId: string;
    // Nome do desenho quando foi vinculado (só informativo; a referência acompanha o id).
    name: string;
    // Versão fixa (commit) do desenho; ausente = sempre a mais recente.
    commitId?: string;
  }>
  | Readonly<{
    kind: "file";
    // Nome do arquivo (sem pasta), como o DXF/DWG o guardava.
    fileName: string;
    // Caminho original do DXF/DWG (só informativo, para a pessoa achar o arquivo).
    path?: string;
    // SHA-256 do conteúdo guardado no repositório de arquivos; ausente = ainda não fornecido ("faltando").
    hash?: string;
  }>;

/** Mudança de uma camada da referência, só neste desenho (a origem não é alterada). */
export type XrefLayerOverride = Readonly<{
  visible?: boolean;
  color?: string;
  lineType?: LineType;
  lineThickness?: number;
}>;

export type CadXrefDefinition = Readonly<{
  id: string;
  // Nome da referência = nome do bloco virtual que as inserções usam; único entre blocos e referências.
  name: string;
  source: XrefSource;
  // Sobreposição: não aparece quando este desenho é, por sua vez, referenciado por outro (evita ciclos).
  overlay?: boolean;
  // Descarregada: a ligação fica, mas nada é lido nem desenhado.
  unloaded?: boolean;
  // Mudanças por camada da origem (a chave é o id da camada, como o desenho efetivo da origem a enxerga).
  layerOverrides?: Readonly<Record<string, XrefLayerOverride>>;
}>;

/** O que a origem entrega: o desenho e as referências dele já resolvidas (aninhamento). */
export type XrefContent = Readonly<{
  document: CadDocument;
  contents?: XrefContents;
}>;

/** Conteúdo das referências de um desenho, pelo id da referência. Quem monta guarda a mesma instância enquanto nada mudar. */
export type XrefContents = ReadonlyMap<string, XrefContent>;

export const MAX_XREF_DEPTH = 8;
export const XREF_NAME_SEPARATOR = "|";
const XREF_ID_PREFIX = "xref:";
const VIRTUAL_LAYER_ORDER = 1_000_000;
const FORBIDDEN_NAME_CHARACTERS = /[<>/\\":;?*|,=`]/;
const FORBIDDEN_NAME_CHARACTERS_EVERYWHERE = /[<>/\\":;?*|,=`]/g;

// ---------------------------------------------------------------------------------------------------
// Nomes e consultas

export function isXrefVirtualId(id: string): boolean {
  return id.startsWith(XREF_ID_PREFIX);
}

export function xrefVirtualId(xrefId: string, innerId: string): string {
  return `${XREF_ID_PREFIX}${xrefId}:${innerId}`;
}

export function xrefsOf(document: Pick<CadDocument, "xrefs">): ReadonlyArray<CadXrefDefinition> {
  return document.xrefs ?? [];
}

export function findXref(document: Pick<CadDocument, "xrefs">, id: string): CadXrefDefinition | undefined {
  return document.xrefs?.find((xref) => xref.id === id);
}

export function findXrefByName(document: Pick<CadDocument, "xrefs">, name: string): CadXrefDefinition | undefined {
  const key = name.toLowerCase();

  return document.xrefs?.find((xref) => xref.name.toLowerCase() === key);
}

/** A inserção é de uma referência externa (e não de um bloco comum). */
export function isXrefReference(document: Pick<CadDocument, "xrefs">, entity: CadEntity): entity is BlockReferenceEntity {
  return entity.type === "block" && findXrefByName(document, entity.blockName) !== undefined;
}

/** Motivo pelo qual o nome não serve para uma referência (ou null). `ignoreId` é a própria referência, ao renomear. */
export function xrefNameError(document: Pick<CadDocument, "xrefs" | "blocks">, name: string, ignoreId?: string): string | null {
  const trimmed = name.trim();

  if (trimmed === "") {
    return "Informe o nome da referência.";
  }

  if (trimmed.length > 255) {
    return "O nome da referência passa de 255 caracteres.";
  }

  if (FORBIDDEN_NAME_CHARACTERS.test(trimmed)) {
    return "O nome não pode ter < > / \\ \" : ; ? * | , = `.";
  }

  const key = trimmed.toLowerCase();

  if (document.xrefs?.some((xref) => xref.id !== ignoreId && xref.name.toLowerCase() === key)) {
    return "Já existe uma referência externa com esse nome.";
  }

  if (document.blocks?.some((block) => block.xref === undefined && block.name.toLowerCase() === key)) {
    return "Já existe um bloco com esse nome.";
  }

  return null;
}

/** Um nome livre a partir de uma sugestão (acrescenta _2, _3...). */
export function suggestXrefName(document: Pick<CadDocument, "xrefs" | "blocks">, wanted: string): string {
  const cleaned = wanted.replace(FORBIDDEN_NAME_CHARACTERS_EVERYWHERE, "_").replace(/\.[A-Za-z0-9]{2,4}$/, "").trim() || "Referencia";
  let candidate = cleaned;
  let suffix = 2;

  while (xrefNameError(document, candidate) !== null && suffix < 10_000) {
    candidate = `${cleaned}_${suffix}`;
    suffix += 1;
  }

  return candidate;
}

export function isValidXrefSource(source: unknown): source is XrefSource {
  if (typeof source !== "object" || source === null) {
    return false;
  }

  const value = source as Record<string, unknown>;

  if (value.kind === "cloud") {
    return typeof value.drawingId === "string" && value.drawingId !== "" && typeof value.name === "string" && (value.commitId === undefined || (typeof value.commitId === "string" && value.commitId !== ""));
  }

  return value.kind === "file" && typeof value.fileName === "string" && value.fileName !== "" && (value.hash === undefined || (typeof value.hash === "string" && /^[0-9a-f]{64}$/.test(value.hash)));
}

/** Quantas inserções (no modelo, nos layouts e dentro de blocos) usam a referência. */
export function countXrefReferences(document: CadDocument, xref: CadXrefDefinition): number {
  const count = (entities: ReadonlyArray<CadEntity>) => entities.filter((entity) => entity.type === "block" && entity.blockName === xref.name).length;
  let total = count(document.entities);

  for (const layout of document.layouts ?? []) {
    total += count(layout.entities);
  }

  for (const block of document.blocks ?? []) {
    if (block.xref === undefined) {
      total += count(block.entities);
    }
  }

  return total;
}

// ---------------------------------------------------------------------------------------------------
// Desenho efetivo

type XrefVirtual = {
  block: BlockDefinition;
  blocks: BlockDefinition[];
  layers: CadLayer[];
  dimensionStyles: DimensionStyle[];
  images: CadImageDefinition[];
};

type XrefParts = {
  byXref: Map<string, XrefVirtual>;
  blocks: BlockDefinition[];
  layers: CadLayer[];
  dimensionStyles: DimensionStyle[];
  images: CadImageDefinition[];
  merged: { blocks?: [ReadonlyArray<BlockDefinition> | undefined, ReadonlyArray<BlockDefinition>]; layers?: [ReadonlyArray<CadLayer>, ReadonlyArray<CadLayer>]; dimensionStyles?: [ReadonlyArray<DimensionStyle>, ReadonlyArray<DimensionStyle>]; images?: [ReadonlyArray<CadImageDefinition> | undefined, ReadonlyArray<CadImageDefinition>] };
};

export type ApplyXrefsOptions = Readonly<{
  // Ao montar o conteúdo de uma referência, as sobreposições dela ficam de fora.
  skipOverlay?: boolean;
  depth?: number;
}>;

const partsCache = new WeakMap<ReadonlyArray<CadXrefDefinition>, { contents: XrefContents | undefined; units: string; skipOverlay: boolean; depth: number; parts: XrefParts }>();

/**
 * O desenho com o conteúdo das referências carregadas: blocos, camadas, estilos de cota e imagens virtuais ao lado dos
 * reais. Sem referências (ou sem conteúdo) devolve o próprio desenho. O resultado de cada parte é reaproveitado
 * enquanto as referências, o conteúdo e a lista real correspondente não mudam, o que mantém o cache de expansão dos blocos.
 */
export function applyXrefs(document: CadDocument, contents: XrefContents | undefined, options: ApplyXrefsOptions = {}): CadDocument {
  if (document.xrefs === undefined || document.xrefs.length === 0 || contents === undefined || contents.size === 0) {
    return document;
  }

  const parts = xrefParts(document, contents, options);

  if (parts.byXref.size === 0) {
    return document;
  }

  const blocks = mergedList(parts, "blocks", document.blocks, parts.blocks);
  const layers = mergedList(parts, "layers", document.layers, parts.layers);
  const dimensionStyles = mergedList(parts, "dimensionStyles", document.dimensionStyles, parts.dimensionStyles);
  const images = mergedList(parts, "images", document.images, parts.images);

  return { ...document, blocks, layers, dimensionStyles, ...(images.length > 0 ? { images } : {}) };
}

function mergedList<K extends keyof XrefParts["merged"], T>(parts: XrefParts, key: K, real: ReadonlyArray<T> | undefined, virtual: ReadonlyArray<T>): ReadonlyArray<T> {
  const cached = parts.merged[key] as [ReadonlyArray<T> | undefined, ReadonlyArray<T>] | undefined;

  if (cached !== undefined && cached[0] === real) {
    return cached[1];
  }

  const merged = [...(real ?? []), ...virtual];
  (parts.merged as Record<string, unknown>)[key] = [real, merged];

  return merged;
}

function xrefParts(document: CadDocument, contents: XrefContents, options: ApplyXrefsOptions): XrefParts {
  const xrefs = document.xrefs!;
  const skipOverlay = options.skipOverlay === true;
  const depth = options.depth ?? 0;
  const cached = partsCache.get(xrefs);

  if (cached !== undefined && cached.contents === contents && cached.units === document.units && cached.skipOverlay === skipOverlay && cached.depth === depth) {
    return cached.parts;
  }

  const parts: XrefParts = { byXref: new Map(), blocks: [], layers: [], dimensionStyles: [], images: [], merged: {} };

  if (depth < MAX_XREF_DEPTH) {
    for (const xref of xrefs) {
      const content = contents.get(xref.id);

      if (content === undefined || xref.unloaded === true || (skipOverlay && xref.overlay === true)) {
        continue;
      }

      const virtual = buildVirtual(document, xref, content, depth);
      parts.byXref.set(xref.id, virtual);
      parts.blocks.push(virtual.block, ...virtual.blocks);
      parts.layers.push(...virtual.layers);
      parts.dimensionStyles.push(...virtual.dimensionStyles);
      parts.images.push(...virtual.images);
    }
  }

  partsCache.set(xrefs, { contents, units: document.units, skipOverlay, depth, parts });

  return parts;
}

function buildVirtual(host: CadDocument, xref: CadXrefDefinition, content: XrefContent, depth: number): XrefVirtual {
  // O que a origem enxerga (inclusive as próprias referências anexadas), sem as sobreposições dela.
  const source = applyXrefs(content.document, content.contents, { skipOverlay: true, depth: depth + 1 });
  const prefix = `${xref.name}${XREF_NAME_SEPARATOR}`;
  const mapLayer = (layerId: string) => xrefVirtualId(xref.id, layerId);
  const mapStyle = (styleId: string) => xrefVirtualId(xref.id, styleId);
  const mapImage = (imageId: string) => xrefVirtualId(xref.id, imageId);
  const mapBlock = (name: string) => `${prefix}${name}`;
  const ratio = source.units === host.units ? 1 : convertUnit(1, source.units, host.units);

  const remap = (entity: CadEntity, inBlock: boolean): CadEntity => {
    // Camada "0" dentro de um bloco herda a camada da inserção; fora dele a referência tem a sua camada "0".
    const layerId = inBlock && entity.layerId === INHERIT_LAYER_ID ? entity.layerId : mapLayer(entity.layerId);
    const base = { ...entity, layerId } as CadEntity;

    switch (base.type) {
      case "block":
        return { ...base, blockName: mapBlock(base.blockName) };
      case "image":
        return { ...base, imageId: mapImage(base.imageId) };
      case "dimension":
        return { ...base, dimensionStyleId: mapStyle(base.dimensionStyleId || "dimstyle_standard") };
      default:
        return base;
    }
  };

  const toHostUnits = (entity: CadEntity): CadEntity => {
    if (ratio === 1) {
      return entity;
    }

    return transformEntityByMatrix(entity, scaleMatrix(ratio)) ?? scaleEntity(entity, { x: 0, y: 0 }, ratio);
  };

  const entities = source.entities.filter((entity) => entity.type !== "viewport").map((entity) => toHostUnits(remap(entity, false)));
  const dependents: BlockDefinition[] = (source.blocks ?? []).map((block) => ({
    name: mapBlock(block.name),
    basePoint: ratio === 1 ? block.basePoint : { x: block.basePoint.x * ratio, y: block.basePoint.y * ratio },
    entities: block.entities.map((entity) => {
      const mapped = remap(entity, true);

      // O desenho da origem está em outra unidade: a escala vai nas inserções (a definição segue na unidade da origem).
      return ratio === 1 || mapped.type !== "block" ? mapped : toHostUnits(mapped);
    }),
    xref: xref.id
  }));

  const overrides = xref.layerOverrides ?? {};
  const layers: CadLayer[] = source.layers.map((layer, index) => {
    const override = overrides[layer.id];

    return {
      id: mapLayer(layer.id),
      name: `${prefix}${layer.name}`,
      color: override?.color ?? layer.color,
      visible: layer.visible && override?.visible !== false,
      locked: false,
      ...(layer.opacity !== undefined ? { opacity: layer.opacity } : {}),
      order: VIRTUAL_LAYER_ORDER + index,
      ...((override?.lineType ?? layer.lineType) !== undefined ? { lineType: override?.lineType ?? layer.lineType } : {}),
      ...((override?.lineThickness ?? layer.lineThickness) !== undefined ? { lineThickness: override?.lineThickness ?? layer.lineThickness } : {}),
      xref: { id: xref.id, layerId: layer.id }
    };
  });
  const dimensionStyles: DimensionStyle[] = source.dimensionStyles.map((style) => ({ ...style, id: mapStyle(style.id), name: `${prefix}${style.name}`, xref: xref.id }));
  const images: CadImageDefinition[] = (source.images ?? []).map((image) => ({ ...image, id: mapImage(image.id), xref: xref.id }));

  return {
    block: { name: xref.name, basePoint: { x: 0, y: 0 }, entities, xref: xref.id },
    blocks: dependents,
    layers,
    dimensionStyles,
    images
  };
}

/** As camadas virtuais de uma referência (o painel de camadas mostra no grupo da referência). */
export function xrefLayersOf(document: CadDocument, xrefId: string): ReadonlyArray<CadLayer> {
  return document.layers.filter((layer) => layer.xref?.id === xrefId);
}

/** As camadas do desenho que são reais (as virtuais das referências ficam de fora). */
export function ownLayers(document: Pick<CadDocument, "layers">): ReadonlyArray<CadLayer> {
  return document.layers.filter((layer) => layer.xref === undefined);
}

/** Blocos que a pessoa criou (sem as definições virtuais das referências). */
export function ownBlocks(document: Pick<CadDocument, "blocks">): ReadonlyArray<BlockDefinition> {
  return (document.blocks ?? []).filter((block) => block.xref === undefined);
}

// ---------------------------------------------------------------------------------------------------
// Incorporar (BIND e INSERT do AutoCAD)

export type XrefBindMode = "bind" | "insert";

export type XrefBindPlan = Readonly<{
  xrefId: string;
  mode: XrefBindMode;
  blocks: ReadonlyArray<BlockDefinition>;
  layers: ReadonlyArray<CadLayer>;
  dimensionStyles: ReadonlyArray<DimensionStyle>;
  images: ReadonlyArray<CadImageDefinition>;
}>;

/**
 * Plano para transformar a referência em parte do desenho. Em "bind" os nomes ganham o prefixo `NOME$0$` (como no AutoCAD);
 * em "insert" as camadas, os blocos e os estilos entram com o nome da origem e se juntam aos de mesmo nome que o desenho já tem.
 * Devolve null quando a referência não está carregada.
 */
export function planXrefBind(document: CadDocument, xrefId: string, contents: XrefContents | undefined, mode: XrefBindMode): XrefBindPlan | null {
  const xref = findXref(document, xrefId);

  if (xref === undefined || xref.unloaded === true || contents === undefined) {
    return null;
  }

  const virtual = xrefParts(document, contents, {}).byXref.get(xrefId);

  if (virtual === undefined) {
    return null;
  }

  const prefix = `${xref.name}${XREF_NAME_SEPARATOR}`;
  const plain = (name: string) => (name.startsWith(prefix) ? name.slice(prefix.length) : name);
  const bound = (name: string) => `${xref.name}$0$${plain(name).split(XREF_NAME_SEPARATOR).join("$0$")}`;
  const ownedLayers = ownLayers(document);
  const usedLayerNames = new Set(ownedLayers.map((layer) => layer.name.toLowerCase()));
  const usedLayerIds = new Set(ownedLayers.map((layer) => layer.id));
  const usedBlockNames = new Set(ownBlocks(document).map((block) => block.name.toLowerCase()));
  const styles = document.dimensionStyles.filter((style) => style.xref === undefined);
  const usedStyleNames = new Set(styles.map((style) => style.name.toLowerCase()));
  const usedStyleIds = new Set(styles.map((style) => style.id));
  const realImages = (document.images ?? []).filter((image) => image.xref === undefined);
  const usedImageIds = new Set(realImages.map((image) => image.id));

  const uniqueName = (wanted: string, used: Set<string>) => {
    let candidate = wanted;
    let suffix = 2;

    while (used.has(candidate.toLowerCase())) {
      candidate = `${wanted}_${suffix}`;
      suffix += 1;
    }

    used.add(candidate.toLowerCase());

    return candidate;
  };
  const uniqueId = (wanted: string, used: Set<string>) => {
    let candidate = wanted;
    let suffix = 2;

    while (used.has(candidate)) {
      candidate = `${wanted}_${suffix}`;
      suffix += 1;
    }

    used.add(candidate);

    return candidate;
  };

  // Camadas
  const layerMap = new Map<string, string>();
  const newLayers: CadLayer[] = [];
  let nextOrder = ownedLayers.reduce((highest, layer) => Math.max(highest, layer.order), 0) + 1;

  for (const layer of virtual.layers) {
    const wanted = mode === "bind" ? bound(layer.name) : plain(layer.name);
    const existing = mode === "insert" ? ownedLayers.find((item) => item.name.toLowerCase() === wanted.toLowerCase()) : undefined;

    if (existing !== undefined) {
      layerMap.set(layer.id, existing.id);
      continue;
    }

    const name = uniqueName(wanted, usedLayerNames);
    const id = uniqueId(`layer_xref_${xref.id}_${newLayers.length + 1}`, usedLayerIds);
    const { xref: _marker, ...rest } = layer;
    layerMap.set(layer.id, id);
    newLayers.push({ ...rest, id, name, order: nextOrder });
    nextOrder += 1;
  }

  // Estilos de cota
  const styleMap = new Map<string, string>();
  const newStyles: DimensionStyle[] = [];

  for (const style of virtual.dimensionStyles) {
    const wanted = mode === "bind" ? bound(style.name) : plain(style.name);
    const existing = mode === "insert" ? styles.find((item) => item.name.toLowerCase() === wanted.toLowerCase()) : undefined;

    if (existing !== undefined) {
      styleMap.set(style.id, existing.id);
      continue;
    }

    const name = uniqueName(wanted, usedStyleNames);
    const id = uniqueId(`dimstyle_xref_${xref.id}_${newStyles.length + 1}`, usedStyleIds);
    const { xref: _marker, ...rest } = style;
    styleMap.set(style.id, id);
    newStyles.push({ ...rest, id, name });
  }

  // Imagens (a mesma arquivo no desenho vira a mesma definição)
  const imageMap = new Map<string, string>();
  const newImages: CadImageDefinition[] = [];

  for (const image of virtual.images) {
    const existing = image.hash === undefined ? undefined : realImages.find((item) => item.hash === image.hash);

    if (existing !== undefined) {
      imageMap.set(image.id, existing.id);
      continue;
    }

    const id = uniqueId(`img_xref_${xref.id}_${newImages.length + 1}`, usedImageIds);
    const { xref: _marker, ...rest } = image;
    imageMap.set(image.id, id);
    newImages.push({ ...rest, id });
  }

  // Blocos: o do próprio nome da referência vira o bloco real; os dependentes ganham nome conforme o modo.
  const blockMap = new Map<string, string>([[virtual.block.name, virtual.block.name]]);
  const reusedBlocks = new Set<string>();

  for (const block of virtual.blocks) {
    const wanted = mode === "bind" ? bound(block.name) : plain(block.name);

    if (mode === "insert" && usedBlockNames.has(wanted.toLowerCase())) {
      blockMap.set(block.name, ownBlocks(document).find((item) => item.name.toLowerCase() === wanted.toLowerCase())!.name);
      reusedBlocks.add(block.name);
      continue;
    }

    blockMap.set(block.name, uniqueName(wanted, usedBlockNames));
  }

  usedBlockNames.add(virtual.block.name.toLowerCase());

  const realize = (entity: CadEntity): CadEntity => {
    const layerId = layerMap.get(entity.layerId) ?? entity.layerId;
    const base = { ...entity, layerId } as CadEntity;

    switch (base.type) {
      case "block":
        return { ...base, blockName: blockMap.get(base.blockName) ?? base.blockName };
      case "image":
        return { ...base, imageId: imageMap.get(base.imageId) ?? base.imageId };
      case "dimension":
        return base.dimensionStyleId === undefined ? base : { ...base, dimensionStyleId: styleMap.get(base.dimensionStyleId) ?? base.dimensionStyleId };
      default:
        return base;
    }
  };
  const realBlock = (block: BlockDefinition): BlockDefinition => {
    const { xref: _marker, ...rest } = block;

    return { ...rest, name: blockMap.get(block.name) ?? block.name, entities: block.entities.map(realize) };
  };

  return {
    xrefId,
    mode,
    blocks: [realBlock(virtual.block), ...virtual.blocks.filter((block) => !reusedBlocks.has(block.name)).map(realBlock)],
    layers: newLayers,
    dimensionStyles: newStyles,
    images: newImages
  };
}

// ---------------------------------------------------------------------------------------------------
// Posição pela georreferência

/**
 * Onde inserir a referência para que as coordenadas UTM da origem e do desenho coincidam (datum e fuso diferentes são
 * convertidos). Devolve a posição, o giro e a escala da inserção; null se algum dos dois não tem georreferência.
 */
export function xrefPlacementByGeoreference(host: CadDocument, source: CadDocument): Readonly<{ position: Point2D; rotation: number; scale: number }> | null {
  if (host.georeference === undefined || source.georeference === undefined) {
    return null;
  }

  // Dois pontos da origem, a 1 000 m um do outro ao longo do eixo X dela.
  const sourceUnit = convertUnit(1, source.units, "m");
  const length = 1000 / sourceUnit;
  const toHost = (point: Point2D): Point2D | null => {
    const utm = modelToUtm(source, point);

    if (utm === null) {
      return null;
    }

    const from = systemOfGeoReference(source.georeference!);
    const to = systemOfGeoReference(host.georeference!);
    const moved = transformUtm({ zone: from.zone, hemisphere: from.hemisphere, easting: utm.easting, northing: utm.northing }, from.datum, to.datum, { zone: to.zone, hemisphere: to.hemisphere });

    return utmToModel(host, moved.easting, moved.northing);
  };
  const first = toHost({ x: 0, y: 0 });
  const second = toHost({ x: length, y: 0 });

  if (first === null || second === null) {
    return null;
  }

  const delta = { x: second.x - first.x, y: second.y - first.y };
  const hostLength = Math.hypot(delta.x, delta.y);

  if (hostLength === 0) {
    return null;
  }

  // O conteúdo virtual já está na unidade do desenho; a escala é o que sobra (escala da quadrícula, troca de fuso).
  const ratio = convertUnit(1, source.units, host.units);

  return { position: first, rotation: Math.atan2(delta.y, delta.x), scale: hostLength / (length * ratio) };
}

// ---------------------------------------------------------------------------------------------------
// Fusão (ramos diferentes)

/** Mescla as listas de referências de dois ramos: a mesma referência com origem mais definida vence; empate fica com a primeira. */
export function mergeXrefDefinitions(ours: ReadonlyArray<CadXrefDefinition>, theirs: ReadonlyArray<CadXrefDefinition>): ReadonlyArray<CadXrefDefinition> {
  const merged = new Map(ours.map((xref) => [xref.id, xref]));

  for (const xref of theirs) {
    const current = merged.get(xref.id);

    if (current === undefined || (current.source.kind === "file" && current.source.hash === undefined && xref.source.kind === "file" && xref.source.hash !== undefined)) {
      merged.set(xref.id, xref);
    }
  }

  return [...merged.values()];
}

// ---------------------------------------------------------------------------------------------------
// Comandos

function withXrefs(document: CadDocument, xrefs: ReadonlyArray<CadXrefDefinition> | undefined): CadDocument {
  const { xrefs: _previous, ...rest } = document;

  return xrefs === undefined || xrefs.length === 0 ? rest : { ...rest, xrefs };
}

function replaceReferences(entities: ReadonlyArray<CadEntity>, fromName: string, toName: string | null): ReadonlyArray<CadEntity> {
  let changed = false;
  const next: CadEntity[] = [];

  for (const entity of entities) {
    if (entity.type === "block" && entity.blockName === fromName) {
      changed = true;

      if (toName !== null) {
        next.push({ ...entity, blockName: toName });
      }

      continue;
    }

    next.push(entity);
  }

  return changed ? next : entities;
}

function replaceAllReferences(document: CadDocument, fromName: string, toName: string | null): CadDocument {
  const layouts = document.layouts?.map((layout) => {
    const entities = replaceReferences(layout.entities, fromName, toName);

    return entities === layout.entities ? layout : { ...layout, entities };
  });
  const blocks = document.blocks?.map((block) => {
    if (block.xref !== undefined) {
      return block;
    }

    const entities = replaceReferences(block.entities, fromName, toName);

    return entities === block.entities ? block : { ...block, entities };
  });

  return {
    ...document,
    entities: replaceReferences(document.entities, fromName, toName),
    ...(layouts !== undefined ? { layouts } : {}),
    ...(blocks !== undefined ? { blocks } : {})
  };
}

// Devolve as inserções e a lista de referências ao que eram antes do comando (o desfazer acontece na ordem inversa, então o resto não mudou).
function restoreReferences(document: CadDocument, previous: CadDocument): CadDocument {
  const { layouts: _layouts, blocks: _blocks, ...rest } = withXrefs(document, previous.xrefs);

  return { ...rest, entities: previous.entities, ...(previous.layouts !== undefined ? { layouts: previous.layouts } : {}), ...(previous.blocks !== undefined ? { blocks: previous.blocks } : {}) };
}

/** Anexa a referência (e, se houver, a primeira inserção) num único desfazer. */
export class AttachXrefCommand implements CadCommand {
  readonly type = "AttachXrefCommand";
  readonly description = "Attaches an external reference.";
  private previous: ReadonlyArray<CadXrefDefinition> | undefined;
  private hadField = false;

  constructor(readonly definition: CadXrefDefinition, readonly reference?: BlockReferenceEntity) {}

  get id(): string {
    return `cmd_attach_xref_${this.definition.id}`;
  }

  execute(document: CadDocument): CadDocument {
    this.previous = document.xrefs;
    this.hadField = document.xrefs !== undefined;
    const next = withXrefs(document, [...(document.xrefs ?? []).filter((xref) => xref.id !== this.definition.id), this.definition]);

    return this.reference === undefined ? next : { ...next, entities: [...next.entities, this.reference] };
  }

  undo(document: CadDocument): CadDocument {
    const next = withXrefs(document, this.hadField ? this.previous : undefined);

    return this.reference === undefined ? next : { ...next, entities: next.entities.filter((entity) => entity.id !== this.reference!.id) };
  }
}

/** Altera uma referência (origem, tipo, carregada) num único desfazer. As mudanças de camada têm comando próprio. */
export class UpdateXrefCommand implements CadCommand {
  readonly type = "UpdateXrefCommand";
  readonly description = "Updates an external reference.";
  private previous: CadXrefDefinition | undefined;

  constructor(readonly xrefId: string, readonly patch: Partial<Pick<CadXrefDefinition, "source" | "overlay" | "unloaded">>) {}

  get id(): string {
    return `cmd_update_xref_${this.xrefId}`;
  }

  execute(document: CadDocument): CadDocument {
    const current = findXref(document, this.xrefId);

    if (current === undefined) {
      return document;
    }

    this.previous = current;
    const { overlay, unloaded, ...rest } = current;
    const next: CadXrefDefinition = {
      ...rest,
      ...(this.patch.source !== undefined ? { source: this.patch.source } : {}),
      ...((this.patch.overlay !== undefined ? this.patch.overlay : overlay === true) ? { overlay: true } : {}),
      ...((this.patch.unloaded !== undefined ? this.patch.unloaded : unloaded === true) ? { unloaded: true } : {})
    };

    return withXrefs(document, document.xrefs!.map((xref) => (xref.id === this.xrefId ? next : xref)));
  }

  undo(document: CadDocument): CadDocument {
    if (this.previous === undefined) {
      return document;
    }

    return withXrefs(document, document.xrefs!.map((xref) => (xref.id === this.xrefId ? this.previous! : xref)));
  }
}

/** Muda (ou desfaz a mudança de) uma camada da referência, só neste desenho. `override` null volta ao que a origem define. */
export class SetXrefLayerOverrideCommand implements CadCommand {
  readonly type = "SetXrefLayerOverrideCommand";
  readonly description = "Overrides a layer of an external reference.";
  private previous: CadXrefDefinition | undefined;

  constructor(readonly xrefId: string, readonly layerId: string, readonly override: XrefLayerOverride | null) {}

  get id(): string {
    return `cmd_xref_layer_${this.xrefId}_${this.layerId}`;
  }

  execute(document: CadDocument): CadDocument {
    const current = findXref(document, this.xrefId);

    if (current === undefined) {
      return document;
    }

    this.previous = current;
    const { layerOverrides, ...rest } = current;
    const overrides: Record<string, XrefLayerOverride> = { ...(layerOverrides ?? {}) };

    if (this.override === null || Object.keys(this.override).length === 0) {
      delete overrides[this.layerId];
    } else {
      overrides[this.layerId] = this.override;
    }

    const next: CadXrefDefinition = Object.keys(overrides).length === 0 ? rest : { ...rest, layerOverrides: overrides };

    return withXrefs(document, document.xrefs!.map((xref) => (xref.id === this.xrefId ? next : xref)));
  }

  undo(document: CadDocument): CadDocument {
    if (this.previous === undefined) {
      return document;
    }

    return withXrefs(document, document.xrefs!.map((xref) => (xref.id === this.xrefId ? this.previous! : xref)));
  }
}

/** Troca o nome da referência e das inserções dela. */
export class RenameXrefCommand implements CadCommand {
  readonly type = "RenameXrefCommand";
  readonly description = "Renames an external reference.";
  private previous: CadDocument | undefined;

  constructor(readonly xrefId: string, readonly name: string) {}

  get id(): string {
    return `cmd_rename_xref_${this.xrefId}`;
  }

  execute(document: CadDocument): CadDocument {
    const current = findXref(document, this.xrefId);

    if (current === undefined || current.name === this.name || xrefNameError(document, this.name, this.xrefId) !== null) {
      return document;
    }

    this.previous = document;
    const renamed = replaceAllReferences(document, current.name, this.name.trim());

    return withXrefs(renamed, document.xrefs!.map((xref) => (xref.id === this.xrefId ? { ...xref, name: this.name.trim() } : xref)));
  }

  undo(document: CadDocument): CadDocument {
    if (this.previous === undefined) {
      return document;
    }

    return restoreReferences(document, this.previous);
  }
}

/** Desanexa: remove a referência e todas as inserções dela (modelo, layouts e blocos). */
export class DetachXrefCommand implements CadCommand {
  readonly type = "DetachXrefCommand";
  readonly description = "Detaches an external reference.";
  private previous: CadDocument | undefined;

  constructor(readonly xrefId: string) {}

  get id(): string {
    return `cmd_detach_xref_${this.xrefId}`;
  }

  execute(document: CadDocument): CadDocument {
    const current = findXref(document, this.xrefId);

    if (current === undefined) {
      return document;
    }

    this.previous = document;
    const cleaned = replaceAllReferences(document, current.name, null);

    return withXrefs(cleaned, document.xrefs!.filter((xref) => xref.id !== this.xrefId));
  }

  undo(document: CadDocument): CadDocument {
    if (this.previous === undefined) {
      return document;
    }

    return restoreReferences(document, this.previous);
  }
}

/**
 * Incorpora ao desenho todas as referências carregadas (o BIND do AutoCAD em todas de uma vez), por exemplo para gravar um DXF
 * sem depender dos arquivos de origem. As descarregadas ou sem conteúdo continuam referências. Não altera o desenho recebido.
 */
export function bindAllXrefs(document: CadDocument, contents: XrefContents | undefined, mode: XrefBindMode = "bind"): CadDocument {
  let current = document;

  for (const xref of document.xrefs ?? []) {
    const plan = planXrefBind(current, xref.id, contents, mode);

    if (plan !== null) {
      current = new BindXrefCommand(plan).execute(current);
    }
  }

  return current;
}

/** Incorpora a referência ao desenho (o plano vem de `planXrefBind`): um desfazer devolve a referência. */
export class BindXrefCommand implements CadCommand {
  readonly type = "BindXrefCommand";
  readonly description = "Binds an external reference into the drawing.";
  private previous: Readonly<{ xrefs: CadDocument["xrefs"]; blocks: CadDocument["blocks"]; layers: CadDocument["layers"]; dimensionStyles: CadDocument["dimensionStyles"]; images: CadDocument["images"] }> | undefined;

  constructor(readonly plan: XrefBindPlan) {}

  get id(): string {
    return `cmd_bind_xref_${this.plan.xrefId}`;
  }

  execute(document: CadDocument): CadDocument {
    this.previous = { xrefs: document.xrefs, blocks: document.blocks, layers: document.layers, dimensionStyles: document.dimensionStyles, images: document.images };
    const { images: _images, ...rest } = withXrefs(document, (document.xrefs ?? []).filter((xref) => xref.id !== this.plan.xrefId));
    const images = [...(document.images ?? []), ...this.plan.images];

    return {
      ...rest,
      blocks: [...(document.blocks ?? []), ...this.plan.blocks],
      layers: [...document.layers, ...this.plan.layers],
      dimensionStyles: [...document.dimensionStyles, ...this.plan.dimensionStyles],
      ...(images.length > 0 ? { images } : {})
    };
  }

  undo(document: CadDocument): CadDocument {
    if (this.previous === undefined) {
      return document;
    }

    const { xrefs, blocks, layers, dimensionStyles, images } = this.previous;
    const { images: _images, blocks: _blocks, ...rest } = withXrefs(document, xrefs);

    return { ...rest, ...(blocks !== undefined ? { blocks } : {}), layers: layers!, dimensionStyles: dimensionStyles!, ...(images !== undefined ? { images } : {}) };
  }
}
