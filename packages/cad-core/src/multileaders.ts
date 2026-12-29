import {
  hasDogleg,
  multiLeaderAttachPoint,
  multiLeaderConnection,
  multiLeaderReattachOffsets,
  multiLeaderRootSide,
  multiLeaderShapes,
  multiLeaderTextBox,
  type AnnotationShape,
  type DimensionArrowType,
  type MultiLeaderAttachment,
  type MultiLeaderFrame,
  type MultiLeaderLineType,
  type MultiLeaderRootShape,
  type MultiLeaderTextShape,
  type Point2D,
  type TextHorizontalAlign
} from "@cad-web/cad-geometry";
import type { BaseEntity, BlockDefinition, BlockReferenceEntity, CadEntity } from "./index";
import type { BlockAnnotationContext } from "./blocks";

/**
 * Chamada múltipla (MLEADER do AutoCAD): uma ou mais linhas de chamada com seta, um apoio (dogleg) e um conteúdo
 * (texto, bloco ou nada). A entidade guarda só os pontos e os valores; o desenho é sempre derivado
 * (`annotationPrimitives`), por isso tela, seleção, SVG, PDF e DXF mostram a mesma coisa.
 */

export type MultiLeaderRoot = Readonly<{
  // Onde as linhas da raiz terminam e começa o apoio.
  joint: Point2D;
  // Cada linha: da ponta (seta) até a junção, sem repeti-la.
  lines: ReadonlyArray<ReadonlyArray<Point2D>>;
  // Vetor da junção ao ponto de ligação do conteúdo; ausente = sem apoio.
  dogleg?: Point2D;
}>;

export type MultiLeaderTextContent = Readonly<{
  kind: "text";
  text: string;
  // Ponto de inserção: canto superior esquerdo, central ou direito conforme o alinhamento.
  position: Point2D;
  height: number;
  // Giro do texto em radianos (mesma convenção do texto); ausente = horizontal.
  rotation?: number;
  align: TextHorizontalAlign;
  lineSpacing?: number;
  frame?: MultiLeaderFrame;
  bold?: boolean;
  // Cor própria do texto; ausente = a da chamada.
  color?: string;
}>;

export type MultiLeaderBlockContent = Readonly<{
  kind: "block";
  name: string;
  position: Point2D;
  scale: number;
  rotation?: number;
  // Valor de cada atributo do bloco, pelo identificador.
  attributes?: Readonly<Record<string, string>>;
}>;

export type MultiLeaderContent = MultiLeaderTextContent | MultiLeaderBlockContent | Readonly<{ kind: "none" }>;

export type MultiLeaderEntity = BaseEntity & Readonly<{
  type: "annotation";
  kind: "multileader";
  roots: ReadonlyArray<MultiLeaderRoot>;
  content: MultiLeaderContent;
  leaderType: MultiLeaderLineType;
  arrowType: DimensionArrowType;
  arrowSize: number;
  // Folga entre o conteúdo e a linha de ligação.
  gap: number;
  leftAttachment: MultiLeaderAttachment;
  rightAttachment: MultiLeaderAttachment;
}>;

/** O que o desenho precisa do documento: as definições de bloco (conteúdo em bloco) e o contexto dos blocos. */
export type AnnotationContext = BlockAnnotationContext & Readonly<{ blocks?: ReadonlyArray<BlockDefinition> | undefined }>;

// ------------------------------------------------------------------------------------------------
// Valores padrão
// ------------------------------------------------------------------------------------------------

export type MultiLeaderDefaults = Readonly<{
  arrowType: DimensionArrowType;
  leaderType: MultiLeaderLineType;
  attachment: MultiLeaderAttachment;
  frame?: MultiLeaderFrame;
}>;

export const DEFAULT_MULTILEADER: MultiLeaderDefaults = { arrowType: "arrow", leaderType: "straight", attachment: 1 };

/** Medidas que acompanham o tamanho do texto: seta, apoio e folga. */
export function multiLeaderProportions(textHeight: number): Readonly<{ arrowSize: number; doglegLength: number; gap: number }> {
  return { arrowSize: textHeight, doglegLength: textHeight * 2, gap: textHeight * 0.4 };
}

// ------------------------------------------------------------------------------------------------
// Conteúdo
// ------------------------------------------------------------------------------------------------

export function multiLeaderTextShape(entity: MultiLeaderEntity): MultiLeaderTextShape | undefined {
  const content = entity.content;

  if (content.kind !== "text") return undefined;

  return {
    content: content.text,
    position: content.position,
    height: content.height,
    rotation: content.rotation,
    align: content.align,
    lineSpacing: content.lineSpacing,
    frame: content.frame,
    gap: entity.gap,
    leftAttachment: entity.leftAttachment,
    rightAttachment: entity.rightAttachment
  };
}

/** Inserção de bloco que representa o conteúdo em bloco (os atributos viram valores da inserção). */
export function multiLeaderBlockReference(entity: MultiLeaderEntity): BlockReferenceEntity | undefined {
  const content = entity.content;

  if (content.kind !== "block") return undefined;

  const attributes = content.attributes === undefined
    ? undefined
    : Object.fromEntries(Object.entries(content.attributes).map(([tag, value]) => [tag, { value }]));

  return {
    id: `${entity.id}~content`,
    type: "block",
    layerId: entity.layerId,
    blockName: content.name,
    position: content.position,
    scaleX: content.scale,
    scaleY: content.scale,
    ...(content.rotation !== undefined && content.rotation !== 0 ? { rotation: content.rotation } : {}),
    ...(attributes !== undefined ? { attributes } : {}),
    ...(entity.color !== undefined ? { color: entity.color } : {})
  };
}

function rootShapes(entity: MultiLeaderEntity): ReadonlyArray<MultiLeaderRootShape> {
  return entity.roots;
}

/** Dados do conteúdo em bloco para o cálculo dos pontos de ligação (sem depender da expansão do bloco). */
export type BlockExtent = (reference: BlockReferenceEntity) => { minX: number; minY: number; maxX: number; maxY: number } | null;

/** Ponto de ligação do conteúdo em um lado: texto pela caixa e tipo de ligação; bloco pelo meio da lateral. */
export function multiLeaderAttachPointOf(entity: MultiLeaderEntity, side: "left" | "right", blockExtent?: BlockExtent): Point2D | null {
  const text = multiLeaderTextShape(entity);

  if (text !== undefined) return multiLeaderAttachPoint(text, side);

  const reference = multiLeaderBlockReference(entity);
  const box = reference === undefined || blockExtent === undefined ? null : blockExtent(reference);

  if (box === null) return entity.content.kind === "block" ? entity.content.position : null;

  return { x: side === "left" ? box.minX - entity.gap : box.maxX + entity.gap, y: (box.minY + box.maxY) / 2 };
}

/** Posição do conteúdo (ponto de inserção); null quando não há conteúdo. */
export function multiLeaderContentPosition(entity: MultiLeaderEntity): Point2D | null {
  return entity.content.kind === "none" ? null : entity.content.position;
}

/** O conteúdo com outra posição (texto ou bloco). */
function withContentPosition(content: MultiLeaderContent, position: Point2D): MultiLeaderContent {
  return content.kind === "none" ? content : { ...content, position };
}

// ------------------------------------------------------------------------------------------------
// Desenho
// ------------------------------------------------------------------------------------------------

/** Formas da chamada (linhas, setas, apoio, texto e moldura). O bloco do conteúdo é expandido por quem tem as definições. */
export function multiLeaderEntityShapes(entity: MultiLeaderEntity): AnnotationShape[] {
  const text = multiLeaderTextShape(entity);
  const shapes = multiLeaderShapes({
    roots: rootShapes(entity),
    lineType: entity.leaderType,
    arrowType: entity.arrowType,
    arrowSize: entity.arrowSize,
    text
  });

  if (entity.content.kind !== "text") return shapes;

  const { bold, color } = entity.content;

  // O formato próprio do texto (negrito e cor) vai só na forma de texto.
  return shapes.map((shape) => (shape.kind === "text" ? { ...shape, ...(bold === true ? { bold: true } : {}), ...(color !== undefined ? { color } : {}) } : shape));
}

/** Pontos de referência da chamada (snap Node): pontas, vértices, junções e conteúdo. */
export function multiLeaderAnchors(entity: MultiLeaderEntity): ReadonlyArray<Point2D> {
  const points: Point2D[] = [];

  for (const root of entity.roots) {
    root.lines.forEach((line) => points.push(...line));
    points.push(root.joint);

    if (hasDogleg(root.dogleg)) points.push(multiLeaderConnection(root));
  }

  const position = multiLeaderContentPosition(entity);

  if (position !== null) points.push(position);

  return points;
}

// ------------------------------------------------------------------------------------------------
// Criação
// ------------------------------------------------------------------------------------------------

export type MultiLeaderCreateOptions = Readonly<{
  id: string;
  layerId: string;
  // Pontas das linhas de chamada (a primeira é a seta principal); com vértices intermediários nas linhas.
  lines: ReadonlyArray<ReadonlyArray<Point2D>>;
  // Junção das linhas (onde o apoio começa).
  joint: Point2D;
  text: string;
  textHeight: number;
  defaults?: MultiLeaderDefaults;
  // Apoio em unidades do desenho; ausente = proporcional ao texto. 0 = sem apoio.
  doglegLength?: number;
  arrowSize?: number;
  gap?: number;
  align?: TextHorizontalAlign;
  color?: string;
}>;

/** A chamada recém-criada: o texto fica do lado oposto às pontas, com o apoio horizontal ligando-o à junção. */
export function createMultiLeader(options: MultiLeaderCreateOptions): MultiLeaderEntity {
  const defaults = options.defaults ?? DEFAULT_MULTILEADER;
  const proportions = multiLeaderProportions(options.textHeight);
  const doglegLength = options.doglegLength ?? proportions.doglegLength;
  const tip = options.lines[0]?.[0] ?? options.joint;
  // O texto fica do lado para onde a junção aponta a partir da ponta.
  const toRight = options.joint.x >= tip.x;
  const dogleg = doglegLength > 0 ? { x: toRight ? doglegLength : -doglegLength, y: 0 } : undefined;
  const align: TextHorizontalAlign = options.align ?? (toRight ? "left" : "right");
  const base: MultiLeaderEntity = {
    id: options.id,
    type: "annotation",
    kind: "multileader",
    layerId: options.layerId,
    roots: [{ joint: options.joint, lines: options.lines.map((line) => [...line]), ...(dogleg !== undefined ? { dogleg } : {}) }],
    content: {
      kind: "text",
      text: options.text,
      position: options.joint,
      height: options.textHeight,
      align,
      ...(defaults.frame !== undefined ? { frame: defaults.frame } : {})
    },
    leaderType: defaults.leaderType,
    arrowType: defaults.arrowType,
    arrowSize: options.arrowSize ?? proportions.arrowSize,
    gap: options.gap ?? proportions.gap,
    leftAttachment: defaults.attachment,
    rightAttachment: defaults.attachment,
    ...(options.color !== undefined ? { color: options.color } : {})
  };

  return reattachMultiLeader(base);
}

// ------------------------------------------------------------------------------------------------
// Reencaixe e edição
// ------------------------------------------------------------------------------------------------

/**
 * Leva o conteúdo ao ponto de ligação da primeira raiz (o texto fica preso ao apoio, que não muda) e as demais
 * junções ao lado do texto em que se ligam. As pontas das linhas nunca andam.
 */
export function reattachMultiLeader(entity: MultiLeaderEntity, blockExtent?: BlockExtent): MultiLeaderEntity {
  const first = entity.roots[0];

  if (first === undefined || entity.content.kind === "none") return entity;

  let current = entity;

  if (entity.content.kind === "text") {
    // Posição do texto tal que o ponto de ligação do lado da primeira raiz caia no fim do apoio da primeira raiz.
    const probe = multiLeaderTextShape({ ...entity, content: { ...entity.content, position: { x: 0, y: 0 } } })!;
    const side = multiLeaderRootSide(first, entity.content, multiLeaderTextBox(probe));
    const attach = multiLeaderAttachPoint(probe, side);
    const connection = multiLeaderConnection(first);

    current = { ...entity, content: { ...entity.content, position: { x: connection.x - attach.x, y: connection.y - attach.y } } };
  } else if (blockExtent !== undefined) {
    const reference = multiLeaderBlockReference(entity)!;
    const box = blockExtent(reference);

    if (box !== null) {
      const connection = multiLeaderConnection(first);
      const side = connection.x <= (box.minX + box.maxX) / 2 ? "left" : "right";
      const attach = { x: side === "left" ? box.minX - entity.gap : box.maxX + entity.gap, y: (box.minY + box.maxY) / 2 };

      current = { ...entity, content: withContentPosition(entity.content, { x: entity.content.position.x + connection.x - attach.x, y: entity.content.position.y + connection.y - attach.y }) };
    }
  }

  const text = multiLeaderTextShape(current);

  if (text === undefined) return current;

  const offsets = multiLeaderReattachOffsets(current.roots, text);

  return {
    ...current,
    roots: current.roots.map((root, index) => {
      const offset = offsets[index]!;

      // A primeira raiz já está presa pelo ajuste do texto; as outras vão para o lado do texto que as recebe.
      return index === 0 || (Math.abs(offset.x) < 1e-9 && Math.abs(offset.y) < 1e-9) ? root : { ...root, joint: { x: root.joint.x + offset.x, y: root.joint.y + offset.y } };
    })
  };
}

/** Troca o texto (e reencaixa); sem texto antes, cria o conteúdo ao lado da primeira junção. */
export function setMultiLeaderText(entity: MultiLeaderEntity, text: string, textHeight?: number): MultiLeaderEntity {
  if (entity.content.kind === "text") {
    return reattachMultiLeader({ ...entity, content: { ...entity.content, text, ...(textHeight !== undefined ? { height: textHeight } : {}) } });
  }

  const joint = entity.roots[0]?.joint ?? { x: 0, y: 0 };
  const height = textHeight ?? 2.5;
  const created: MultiLeaderEntity = {
    ...entity,
    content: { kind: "text", text, position: joint, height, align: (entity.roots[0]?.dogleg?.x ?? 1) >= 0 ? "left" : "right" }
  };

  return reattachMultiLeader(created);
}

/** Adiciona uma linha de chamada: junta-se à raiz do lado da ponta (ou cria uma raiz do outro lado do texto). */
export function addMultiLeaderLine(entity: MultiLeaderEntity, tip: Point2D, blockExtent?: BlockExtent): MultiLeaderEntity {
  if (entity.roots.length === 0) return entity;

  const position = multiLeaderContentPosition(entity);
  const text = multiLeaderTextShape(entity);
  const box = text === undefined ? null : multiLeaderTextBox(text);
  const centerX = text !== undefined && box !== null
    ? text.position.x + ((box.minX + box.maxX) / 2) * box.direction.x + ((box.minY + box.maxY) / 2) * box.up.x
    : position?.x ?? entity.roots[0]!.joint.x;
  // A nova ponta fica à esquerda ou à direita do texto: a raiz correspondente recebe a linha.
  const wantsLeft = tip.x <= centerX;
  let target = -1;

  entity.roots.forEach((root, index) => {
    if (target >= 0) return;

    const dogleg = hasDogleg(root.dogleg);
    const rootLeft = dogleg ? root.dogleg!.x >= 0 : root.joint.x <= centerX;

    if (rootLeft === wantsLeft) target = index;
  });

  if (target >= 0) {
    return {
      ...entity,
      roots: entity.roots.map((root, index) => (index === target ? { ...root, lines: [...root.lines, [tip]] } : root))
    };
  }

  // Raiz do outro lado: o apoio sai do ponto de ligação desse lado, para fora do texto.
  const proportions = multiLeaderProportions(text?.height ?? 2.5);
  const length = hasDogleg(entity.roots[0]!.dogleg) ? Math.hypot(entity.roots[0]!.dogleg!.x, entity.roots[0]!.dogleg!.y) : proportions.doglegLength;
  const side: "left" | "right" = wantsLeft ? "left" : "right";
  const attach = multiLeaderAttachPointOf(entity, side, blockExtent) ?? entity.roots[0]!.joint;
  const dogleg = { x: side === "left" ? length : -length, y: 0 };
  const joint = { x: attach.x - dogleg.x, y: attach.y - dogleg.y };

  return { ...entity, roots: [...entity.roots, { joint, dogleg, lines: [[tip]] }] };
}

/** Remove uma linha de chamada; a raiz sem linhas some, e a última linha da chamada nunca é removida. */
export function removeMultiLeaderLine(entity: MultiLeaderEntity, rootIndex: number, lineIndex: number): MultiLeaderEntity | null {
  const total = entity.roots.reduce((sum, root) => sum + root.lines.length, 0);
  const root = entity.roots[rootIndex];

  if (total <= 1 || root === undefined || root.lines[lineIndex] === undefined) return null;

  const lines = root.lines.filter((_, index) => index !== lineIndex);
  const roots = lines.length === 0
    ? entity.roots.filter((_, index) => index !== rootIndex)
    : entity.roots.map((item, index) => (index === rootIndex ? { ...item, lines } : item));

  return { ...entity, roots };
}

/** A linha de chamada mais próxima de um ponto (para apagar com o clique); null sem linhas. */
export function nearestMultiLeaderLine(entity: MultiLeaderEntity, point: Point2D): { rootIndex: number; lineIndex: number; distance: number } | null {
  let best: { rootIndex: number; lineIndex: number; distance: number } | null = null;

  entity.roots.forEach((root, rootIndex) => {
    root.lines.forEach((line, lineIndex) => {
      const path = [...line, root.joint];

      for (let index = 0; index < path.length - 1; index += 1) {
        const a = path[index]!;
        const b = path[index + 1]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const length2 = dx * dx + dy * dy;
        const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2));
        const distance = Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));

        if (best === null || distance < best.distance) best = { rootIndex, lineIndex, distance };
      }
    });
  });

  return best;
}

// ------------------------------------------------------------------------------------------------
// Transformações
// ------------------------------------------------------------------------------------------------

export function moveMultiLeader(entity: MultiLeaderEntity, displacement: Point2D): MultiLeaderEntity {
  const move = (point: Point2D): Point2D => ({ x: point.x + displacement.x, y: point.y + displacement.y });

  return {
    ...entity,
    roots: entity.roots.map((root) => ({ ...root, joint: move(root.joint), lines: root.lines.map((line) => line.map(move)) })),
    content: entity.content.kind === "none" ? entity.content : { ...entity.content, position: move(entity.content.position) }
  };
}

/**
 * Imagem da chamada por uma transformação de pontos (girar, escalar, espelhar): os pontos acompanham, o texto continua
 * em pé e legível (como no AutoCAD) e as medidas crescem com a escala.
 */
export function transformMultiLeader(entity: MultiLeaderEntity, map: (point: Point2D) => Point2D, scale = 1, blockExtent?: BlockExtent): MultiLeaderEntity {
  const roots = entity.roots.map((root) => {
    const joint = map(root.joint);
    const connection = hasDogleg(root.dogleg) ? map(multiLeaderConnection(root)) : undefined;

    return {
      ...(connection !== undefined ? { dogleg: { x: connection.x - joint.x, y: connection.y - joint.y } } : {}),
      joint,
      lines: root.lines.map((line) => line.map(map))
    };
  });
  const origin = map({ x: 0, y: 0 });
  const axis = map({ x: 1, y: 0 });
  const content = entity.content;
  let next: MultiLeaderContent = content;

  if (content.kind === "text") {
    next = { ...content, position: map(content.position), height: content.height * scale };
  } else if (content.kind === "block") {
    next = { ...content, position: map(content.position), scale: content.scale * scale, rotation: (content.rotation ?? 0) + Math.atan2(axis.y - origin.y, axis.x - origin.x) };
  }

  return reattachMultiLeader({ ...entity, roots, content: next, arrowSize: entity.arrowSize * scale, gap: entity.gap * scale }, blockExtent);
}

/**
 * Estica a chamada: o que estiver dentro da janela anda; o texto na janela leva as junções junto (o apoio continua
 * ligado) e a ponta dentro da janela anda sozinha.
 */
export function stretchMultiLeader(entity: MultiLeaderEntity, inside: (point: Point2D) => boolean, displacement: Point2D): MultiLeaderEntity {
  const move = (point: Point2D): Point2D => ({ x: point.x + displacement.x, y: point.y + displacement.y });
  const position = multiLeaderContentPosition(entity);
  const contentMoves = position !== null && inside(position);

  return {
    ...entity,
    roots: entity.roots.map((root) => ({
      ...root,
      joint: contentMoves || inside(root.joint) ? move(root.joint) : root.joint,
      lines: root.lines.map((line) => line.map((point) => (inside(point) ? move(point) : point)))
    })),
    content: contentMoves && entity.content.kind !== "none" ? { ...entity.content, position: move(entity.content.position) } : entity.content
  };
}

/** Entidades que o conteúdo em bloco expande (ids próprios), para o desenho e a seleção. */
export function multiLeaderBlockParts(entity: MultiLeaderEntity, expand: (reference: BlockReferenceEntity) => ReadonlyArray<CadEntity>): ReadonlyArray<CadEntity> {
  const reference = multiLeaderBlockReference(entity);

  if (reference === undefined) return [];

  return expand(reference).map((part, index) => ({ ...part, id: `${entity.id}~blk${index}` }) as CadEntity);
}
