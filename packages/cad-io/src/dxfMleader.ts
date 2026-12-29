/**
 * Leitura do objeto MULTILEADER (chamada múltipla do AutoCAD) a partir dos grupos do DXF. A estrutura é a do DXF
 * (entidade com `CONTEXT_DATA{ ... }` e, dentro, `LEADER{ ... }` e `LEADER_LINE{ ... }`); aqui só se separam os
 * valores, em coordenadas e unidades do arquivo. A conversão para a entidade do documento fica no importador.
 */

export type MleaderPoint = Readonly<{ x: number; y: number }>;

export type MleaderLine = Readonly<{ vertices: ReadonlyArray<MleaderPoint> }>;

export type MleaderLeader = Readonly<{
  // Onde as linhas terminam e começa o apoio (junção).
  lastPoint: MleaderPoint;
  doglegVector: MleaderPoint;
  doglegLength: number;
  hasDoglegVector: boolean;
  // Direção de ligação (R2010+): 0 horizontal, 1 vertical.
  attachmentDirection: number;
  lines: ReadonlyArray<MleaderLine>;
}>;

export type MleaderText = Readonly<{
  content: string;
  location: MleaderPoint;
  direction: MleaderPoint | null;
  rotation: number;
  width: number;
  // 1 esquerda, 2 centro, 3 direita.
  alignment: number;
  lineSpacingFactor: number;
  color: number | null;
}>;

export type MleaderBlock = Readonly<{
  recordHandle: string;
  position: MleaderPoint;
  scaleX: number;
  scaleY: number;
  rotation: number;
}>;

export type MleaderData = Readonly<{
  // 0 sem conteúdo, 1 bloco, 2 texto.
  contentType: number;
  // 0 invisível, 1 reta, 2 spline.
  leaderType: number;
  hasLanding: boolean;
  hasDogleg: boolean;
  hasFrame: boolean;
  arrowHandle: string | undefined;
  lineColor: number | null;
  textColor: number | null;
  // Medidas do contexto: já multiplicadas pela escala.
  charHeight: number;
  arrowSize: number;
  landingGap: number;
  leftAttachment: number;
  rightAttachment: number;
  text: MleaderText | null;
  block: MleaderBlock | null;
  leaders: ReadonlyArray<MleaderLeader>;
}>;

/** Cor empacotada do MULTILEADER (0xC1 por camada, 0xC0 por bloco, 0xC2 RGB, 0xC3 índice ACI): índice/RGB ou null. */
export type MleaderColor = Readonly<{ kind: "aci"; index: number } | { kind: "rgb"; rgb: number }>;

export function decodeMleaderColor(raw: number | null): MleaderColor | null {
  if (raw === null) return null;

  const value = raw >>> 0;
  const flag = value >>> 24;

  if (flag === 0xc3) return { kind: "aci", index: value & 0xff };
  if (flag === 0xc2) return { kind: "rgb", rgb: value & 0xffffff };

  return null;
}

function num(text: string | undefined, fallback = 0): number {
  const value = Number((text ?? "").trim());

  return Number.isFinite(value) ? value : fallback;
}

/** Lê o MULTILEADER dos grupos (código, valor) do registro; null quando não há contexto com chamada utilizável. */
export function readMleader(codes: ReadonlyArray<number>, values: ReadonlyArray<string>): MleaderData | null {
  type Context = "entity" | "context" | "leader" | "line";

  let state: Context = "entity";
  const at = (index: number): string => values[index] ?? "";
  // Ponto de grupos (base, base+10): o y vem logo depois do x.
  const point = (index: number): MleaderPoint => ({ x: num(at(index)), y: num(at(index + 1)) });

  let contentType = -1;
  let leaderType = 1;
  let hasLanding = true;
  let hasDogleg = true;
  let hasFrame = false;
  let arrowHandle: string | undefined;
  let lineColor: number | null = null;
  let textColor: number | null = null;
  let charHeight = 0;
  let arrowSize = 0;
  let landingGap = 0;
  let leftAttachment = 1;
  let rightAttachment = 1;
  let hasText = false;
  let hasBlock = false;
  let content = "";
  let location: MleaderPoint = { x: 0, y: 0 };
  let direction: MleaderPoint | null = null;
  let textRotation = 0;
  let textWidth = 0;
  let alignment = 1;
  let lineSpacingFactor = 1;
  let blockHandle = "";
  let blockPosition: MleaderPoint = { x: 0, y: 0 };
  let blockScale: MleaderPoint = { x: 1, y: 1 };
  let blockRotation = 0;
  let contextSeen = false;

  const leaders: MleaderLeader[] = [];
  let leader: { lastPoint: MleaderPoint; doglegVector: MleaderPoint; doglegLength: number; hasDoglegVector: boolean; attachmentDirection: number; lines: MleaderLine[] } | null = null;
  let line: MleaderPoint[] | null = null;

  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index]!;
    const value = at(index);

    if (code === 300 && value.trim() === "CONTEXT_DATA{") {
      state = "context";
      contextSeen = true;
      continue;
    }

    if (code === 301) {
      state = "entity";
      continue;
    }

    if (code === 302 && value.trim() === "LEADER{") {
      state = "leader";
      leader = { lastPoint: { x: 0, y: 0 }, doglegVector: { x: 1, y: 0 }, doglegLength: 0, hasDoglegVector: false, attachmentDirection: 0, lines: [] };
      continue;
    }

    if (code === 303) {
      if (leader !== null) {
        leaders.push(leader);
      }

      leader = null;
      state = "context";
      continue;
    }

    if (code === 304 && value.trim() === "LEADER_LINE{" && state === "leader") {
      state = "line";
      line = [];
      continue;
    }

    if (code === 305) {
      if (leader !== null && line !== null && line.length > 0) {
        leader.lines.push({ vertices: line });
      }

      line = null;
      state = "leader";
      continue;
    }

    if (state === "line") {
      if (code === 10 && line !== null) {
        line.push(point(index));
      }

      continue;
    }

    if (state === "leader" && leader !== null) {
      switch (code) {
        case 10: leader.lastPoint = point(index); break;
        case 11: leader.doglegVector = point(index); break;
        case 291: leader.hasDoglegVector = num(value) !== 0; break;
        case 40: leader.doglegLength = num(value); break;
        case 271: leader.attachmentDirection = num(value); break;
        default: break;
      }

      continue;
    }

    if (state === "context") {
      switch (code) {
        case 41: charHeight = num(value); break;
        case 140: arrowSize = num(value); break;
        case 145: landingGap = num(value); break;
        case 174: leftAttachment = num(value); break;
        case 175: rightAttachment = num(value); break;
        case 290: hasText = num(value) !== 0; break;
        case 296: hasBlock = num(value) !== 0; break;
        // Conteúdo de texto.
        case 304: content = value; break;
        case 12: location = point(index); break;
        case 13: direction = point(index); break;
        case 42: textRotation = num(value); break;
        case 43: textWidth = num(value); break;
        case 171: alignment = num(value, 1); break;
        case 45: lineSpacingFactor = num(value, 1); break;
        // Conteúdo de bloco.
        case 341: blockHandle = value.trim().toUpperCase(); break;
        case 15: blockPosition = point(index); break;
        case 16: blockScale = point(index); break;
        case 46: blockRotation = num(value); break;
        default: break;
      }

      continue;
    }

    // Propriedades da própria entidade (depois do contexto).
    switch (code) {
      case 170: leaderType = num(value, 1); break;
      case 91: lineColor = num(value); break;
      case 290: hasLanding = num(value) !== 0; break;
      case 291: hasDogleg = num(value) !== 0; break;
      case 342: arrowHandle = value.trim().toUpperCase(); break;
      case 172: contentType = num(value); break;
      case 92: textColor = num(value); break;
      case 292: hasFrame = num(value) !== 0; break;
      default: break;
    }
  }

  if (!contextSeen) return null;

  // O conteúdo vale pelo contexto (o tipo do conteúdo da entidade diz o mesmo; sem ele, vale o que o contexto tem).
  const hasContentText = hasText && contentType !== 1 && contentType !== 0;
  const hasContentBlock = hasBlock && contentType !== 2 && contentType !== 0;

  return {
    contentType: hasContentText ? 2 : hasContentBlock ? 1 : 0,
    leaderType,
    hasLanding,
    hasDogleg,
    hasFrame,
    arrowHandle,
    lineColor,
    textColor,
    charHeight,
    arrowSize,
    landingGap,
    leftAttachment,
    rightAttachment,
    text: hasContentText ? { content, location, direction, rotation: textRotation, width: textWidth, alignment, lineSpacingFactor, color: textColor } : null,
    block: hasContentBlock ? { recordHandle: blockHandle, position: blockPosition, scaleX: blockScale.x, scaleY: blockScale.y, rotation: blockRotation } : null,
    leaders
  };
}
