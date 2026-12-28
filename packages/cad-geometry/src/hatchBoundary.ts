import { pointInPolygon, polygonSignedArea, type HatchLoop } from "./hatch";
import type { Point2D } from "./types";

/**
 * Detecção de contornos para a hachura: dado um ponto interno e as curvas do desenho, acha o laço fechado mais
 * interno que o cerca (mais as ilhas dentro dele), e dado um conjunto de curvas escolhidas, monta os laços fechados.
 *
 * As curvas chegam já amostradas em pontos (a precisão da amostragem é a da entidade). Trechos que vieram de um
 * círculo ou arco levam a marca `arc`, para o laço resultante guardar arcos exatos (bulge) em vez de polígonos;
 * segmentos de uma reta marcada com `line` são fundidos quando ficam consecutivos.
 */

export type HatchBoundaryPath = Readonly<{
  points: ReadonlyArray<Point2D>;
  closed: boolean;
  // Presente quando todos os pontos estão sobre um mesmo círculo/arco.
  arc?: Readonly<{ center: Point2D; radius: number }>;
  // Uma reta (dois pontos): permite fundir os pedaços que a interseção separou.
  line?: boolean;
}>;

export type HatchBoundaryOptions = Readonly<{
  maxSegments?: number;
}>;

const DEFAULT_MAX_SEGMENTS = 120000;

type EdgeTag = Readonly<{ kind: "arc"; path: number; center: Point2D; radius: number }> | Readonly<{ kind: "line"; path: number }>;

type Segment = { a: Point2D; b: Point2D; path: number; tag: EdgeTag | undefined; splits: Array<{ t: number; point: Point2D }> };

type Edge = { from: number; to: number; tag: EdgeTag | undefined };

type HalfEdge = { from: number; to: number; edge: number; twin: number; angle: number; component: number };

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/**
 * Laços da região que contém o ponto, ou null se o ponto não está dentro de nenhuma região fechada (ou se há
 * segmentos demais para o cálculo).
 */
export function findHatchBoundaryAtPoint(point: Point2D, paths: ReadonlyArray<HatchBoundaryPath>, options: HatchBoundaryOptions = {}): ReadonlyArray<HatchLoop> | null {
  const graph = buildGraph(paths, options.maxSegments ?? DEFAULT_MAX_SEGMENTS, point);

  if (graph === null) {
    return null;
  }

  const { nodes, half } = graph;
  // Ciclos de cada meia-aresta (face à esquerda) e área com sinal: ciclos CCW são faces limitadas.
  const cycleOf = new Int32Array(half.length).fill(-1);
  const cycles: Array<{ halfEdges: number[]; area: number; component: number }> = [];

  const trace = (start: number): number => {
    if (cycleOf[start]! >= 0) {
      return cycleOf[start]!;
    }

    const members: number[] = [];
    let current = start;

    do {
      members.push(current);
      current = graph.next[current]!;
    } while (current !== start && members.length <= half.length);

    const id = cycles.length;
    members.forEach((member) => { cycleOf[member] = id; });
    cycles.push({ halfEdges: members, area: polygonSignedArea(members.map((member) => nodes[half[member]!.from]!)), component: half[start]!.component });
    return id;
  };

  // Raio para +x: arestas cruzadas, da mais próxima à mais distante.
  const hits: Array<{ x: number; edge: number }> = [];

  for (let index = 0; index < graph.edges.length; index += 1) {
    const edge = graph.edges[index]!;
    const a = nodes[edge.from]!;
    const b = nodes[edge.to]!;

    if (a.y > point.y !== b.y > point.y) {
      const x = a.x + ((point.y - a.y) / (b.y - a.y)) * (b.x - a.x);

      if (x > point.x) {
        hits.push({ x, edge: index });
      }
    }
  }

  hits.sort((left, right) => left.x - right.x);

  const skippedComponents = new Set<number>();
  let outerCycle = -1;

  for (const hit of hits) {
    const edge = graph.edges[hit.edge]!;
    const component = half[graph.halfOfEdge[hit.edge]!]!.component;

    if (skippedComponents.has(component)) {
      continue;
    }

    const a = nodes[edge.from]!;
    const b = nodes[edge.to]!;
    // A meia-aresta que tem o ponto à esquerda (a face onde o ponto está).
    const forward = cross(b.x - a.x, b.y - a.y, point.x - a.x, point.y - a.y) > 0;
    const halfIndex = graph.halfOfEdge[hit.edge]! + (forward ? 0 : 1);
    const cycle = cycles[trace(halfIndex)]!;

    if (cycle.area > 0) {
      outerCycle = cycleOf[halfIndex]!;
      break;
    }

    // O ponto está fora deste conjunto de curvas: ele vira candidato a ilha e o raio segue adiante.
    skippedComponents.add(component);
  }

  if (outerCycle < 0) {
    return null;
  }

  const outer = cycles[outerCycle]!;
  const outerPolygon = outer.halfEdges.map((member) => nodes[half[member]!.from]!);
  const loops: HatchLoop[] = [cycleToLoop(outer.halfEdges, graph)];

  // Ilhas: todo outro conjunto de curvas com o contorno externo dentro da face (ciclo CW de cada componente).
  for (let index = 0; index < half.length; index += 1) {
    trace(index);
  }

  const seen = new Set<number>([outer.component]);

  for (const cycle of cycles) {
    if (cycle.area >= 0 || seen.has(cycle.component)) {
      continue;
    }

    const probe = nodes[half[cycle.halfEdges[0]!]!.from]!;

    if (pointInPolygon(probe, outerPolygon)) {
      seen.add(cycle.component);
      // O contorno externo do componente é o ciclo CW; percorrê-lo ao contrário dá o laço da ilha.
      loops.push(cycleToLoop(cycle.halfEdges, graph));
    }
  }

  return loops;
}

/**
 * Contornos externos de um conjunto de curvas que não se encontram pelas pontas — retas que passam dos cantos, como
 * nos contornos de hachura de muitos arquivos DWG: as curvas são cortadas nos cruzamentos, as sobras são descartadas
 * e cada conjunto ligado vira o seu laço externo. Vazio se nada se fecha.
 */
export function hatchOuterLoops(paths: ReadonlyArray<HatchBoundaryPath>, options: HatchBoundaryOptions = {}): ReadonlyArray<HatchLoop> {
  const maxSegments = options.maxSegments ?? DEFAULT_MAX_SEGMENTS;
  let loops = outerContours(paths, maxSegments);

  // Nada fechou: emenda brechas pequenas (um chanfro que falta no canto), da menor tolerância para a maior.
  for (const fraction of GAP_FRACTIONS) {
    if (loops.length > 0) {
      break;
    }

    const bridges = gapBridges(paths, fraction);

    if (bridges.length > 0) {
      loops = outerContours([...paths, ...bridges], maxSegments);
    }
  }

  return loops;
}

// Maior brecha emendada, em fração da diagonal do contorno.
const GAP_FRACTIONS = [0.002, 0.02] as const;

// Liga cada ponta solta de curva aberta à ponta solta mais próxima, dentro da tolerância.
function gapBridges(paths: ReadonlyArray<HatchBoundaryPath>, fraction: number): HatchBoundaryPath[] {
  const points = paths.flatMap((path) => path.points);

  if (points.length === 0) {
    return [];
  }

  const width = points.reduce((max, p) => Math.max(max, p.x), -Infinity) - points.reduce((min, p) => Math.min(min, p.x), Infinity);
  const height = points.reduce((max, p) => Math.max(max, p.y), -Infinity) - points.reduce((min, p) => Math.min(min, p.y), Infinity);
  const diagonal = Math.hypot(width, height);
  const tolerance = diagonal * fraction;
  const eps = diagonal * 1e-7;
  const ends = paths.filter((path) => !path.closed && path.points.length >= 2).flatMap((path) => [path.points[0]!, path.points[path.points.length - 1]!]);
  const distance = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);
  const loose = ends.filter((end, index) => !ends.some((other, position) => position !== index && distance(end, other) <= eps));
  const bridges: HatchBoundaryPath[] = [];

  for (const end of loose) {
    let nearest: Point2D | undefined;

    for (const other of loose) {
      if (other !== end && distance(end, other) <= tolerance && (nearest === undefined || distance(end, other) < distance(end, nearest))) {
        nearest = other;
      }
    }

    if (nearest !== undefined) {
      bridges.push({ points: [end, nearest], closed: false, line: true });
    }
  }

  return bridges;
}

function outerContours(paths: ReadonlyArray<HatchBoundaryPath>, maxSegments: number): HatchLoop[] {
  const focus = paths.find((path) => path.points.length > 0)?.points[0];
  const graph = focus === undefined ? null : buildGraph(paths, maxSegments, focus);

  if (graph === null) {
    return [];
  }

  const { nodes, half } = graph;
  const visited = new Array<boolean>(half.length).fill(false);
  // O ciclo de área negativa mais extensa de cada conjunto ligado é o seu contorno externo.
  const outer = new Map<number, { halfEdges: number[]; area: number }>();

  for (let start = 0; start < half.length; start += 1) {
    if (visited[start]) {
      continue;
    }

    const members: number[] = [];

    for (let current = start; !visited[current]; current = graph.next[current]!) {
      visited[current] = true;
      members.push(current);
    }

    const area = polygonSignedArea(members.map((member) => nodes[half[member]!.from]!));
    const component = half[start]!.component;

    if (area < 0 && area < (outer.get(component)?.area ?? 0)) {
      outer.set(component, { halfEdges: members, area });
    }
  }

  return [...outer.values()].map((cycle) => cycleToLoop(cycle.halfEdges, graph));
}

/**
 * Laços fechados a partir de curvas escolhidas: as já fechadas viram laços diretos e as abertas são encadeadas pelas
 * extremidades coincidentes. `open` conta as curvas que não fecharam nenhum laço.
 */
export function hatchLoopsFromPaths(paths: ReadonlyArray<HatchBoundaryPath>): Readonly<{ loops: ReadonlyArray<HatchLoop>; open: number }> {
  const loops: HatchLoop[] = [];
  const extent = Math.max(1, ...paths.flatMap((path) => path.points.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y)))));
  const eps = extent * 1e-7;
  const pending: Array<{ points: Point2D[]; tag: EdgeTag | undefined; path: number }> = [];

  paths.forEach((path, index) => {
    const tag = tagOf(path, index);

    if (path.closed && path.points.length >= 3) {
      const loop = loopFromEdges(path.points.map((p, i) => ({ from: p, to: path.points[(i + 1) % path.points.length]!, tag })));

      if (loop !== null) {
        loops.push(loop);
      }

      return;
    }

    if (path.points.length >= 2) {
      pending.push({ points: [...path.points], tag, path: index });
    }
  });

  // Encadeia as abertas: junta pelo ponto final/inicial coincidente, até fechar ou esgotar.
  const edgesOfChain = (chain: Array<{ points: Point2D[]; tag: EdgeTag | undefined }>): Array<{ from: Point2D; to: Point2D; tag: EdgeTag | undefined }> =>
    chain.flatMap((piece) => piece.points.slice(0, -1).map((p, i) => ({ from: p, to: piece.points[i + 1]!, tag: piece.tag })));
  const near = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y) <= eps;
  let leftover = 0;

  while (pending.length > 0) {
    const chain = [pending.shift()!];
    let grew = true;

    while (grew) {
      grew = false;
      const head = chain[0]!.points[0]!;
      const tail = chain[chain.length - 1]!.points[chain[chain.length - 1]!.points.length - 1]!;

      if (near(head, tail) && chain.length > 0 && edgesOfChain(chain).length >= 2) {
        break;
      }

      for (let index = 0; index < pending.length; index += 1) {
        const candidate = pending[index]!;
        const first = candidate.points[0]!;
        const last = candidate.points[candidate.points.length - 1]!;

        if (near(tail, first)) {
          chain.push(candidate);
        } else if (near(tail, last)) {
          chain.push({ ...candidate, points: [...candidate.points].reverse() });
        } else if (near(head, last)) {
          chain.unshift(candidate);
        } else if (near(head, first)) {
          chain.unshift({ ...candidate, points: [...candidate.points].reverse() });
        } else {
          continue;
        }

        pending.splice(index, 1);
        grew = true;
        break;
      }
    }

    const head = chain[0]!.points[0]!;
    const tail = chain[chain.length - 1]!.points[chain[chain.length - 1]!.points.length - 1]!;
    const loop = near(head, tail) ? loopFromEdges(edgesOfChain(chain)) : null;

    if (loop === null) {
      leftover += chain.length;
    } else {
      loops.push(loop);
    }
  }

  return { loops, open: leftover };
}

function tagOf(path: HatchBoundaryPath, index: number): EdgeTag | undefined {
  if (path.arc !== undefined) {
    return { kind: "arc", path: index, center: path.arc.center, radius: path.arc.radius };
  }

  return path.line === true ? { kind: "line", path: index } : undefined;
}

// ------------------------------------------------------------------------------------------------
// Grafo planar
// ------------------------------------------------------------------------------------------------

type Graph = {
  nodes: Point2D[];
  edges: Edge[];
  half: HalfEdge[];
  next: Int32Array;
  // Índice da meia-aresta "ida" de cada aresta (a volta é o índice + 1).
  halfOfEdge: Int32Array;
};

function buildGraph(paths: ReadonlyArray<HatchBoundaryPath>, maxSegments: number, focus: Point2D): Graph | null {
  const segments: Segment[] = [];
  let minX = focus.x;
  let minY = focus.y;
  let maxX = focus.x;
  let maxY = focus.y;

  paths.forEach((path, index) => {
    const tag = tagOf(path, index);
    const count = path.closed ? path.points.length : path.points.length - 1;

    for (let i = 0; i < count; i += 1) {
      const a = path.points[i]!;
      const b = path.points[(i + 1) % path.points.length]!;

      if (Math.hypot(b.x - a.x, b.y - a.y) > 0) {
        segments.push({ a, b, path: index, tag, splits: [] });
        minX = Math.min(minX, a.x, b.x);
        minY = Math.min(minY, a.y, b.y);
        maxX = Math.max(maxX, a.x, b.x);
        maxY = Math.max(maxY, a.y, b.y);
      }
    }
  });

  if (segments.length === 0 || segments.length > maxSegments) {
    return null;
  }

  const extent = Math.max(maxX - minX, maxY - minY, 1);
  const eps = extent * 1e-7;

  findIntersections(segments, minX, minY, maxX, maxY, eps);

  // Nós, com fusão de pontos coincidentes (tabela espacial de células do tamanho da tolerância).
  const nodes: Point2D[] = [];
  const cells = new Map<string, number[]>();
  const cell = eps * 8;
  const nodeAt = (point: Point2D): number => {
    const cx = Math.floor(point.x / cell);
    const cy = Math.floor(point.y / cell);

    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (const id of cells.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (Math.hypot(nodes[id]!.x - point.x, nodes[id]!.y - point.y) <= eps) {
            return id;
          }
        }
      }
    }

    const id = nodes.length;
    nodes.push(point);
    const key = `${cx},${cy}`;
    cells.set(key, [...(cells.get(key) ?? []), id]);
    return id;
  };

  const edgeByPair = new Map<string, number>();
  const edges: Edge[] = [];

  for (const segment of segments) {
    const ordered = segment.splits.sort((left, right) => left.t - right.t);
    const chain = [segment.a, ...ordered.map((split) => split.point), segment.b];

    for (let i = 0; i + 1 < chain.length; i += 1) {
      const from = nodeAt(chain[i]!);
      const to = nodeAt(chain[i + 1]!);

      if (from === to) {
        continue;
      }

      const key = from < to ? `${from}:${to}` : `${to}:${from}`;
      const existing = edgeByPair.get(key);

      if (existing !== undefined) {
        // Arestas sobrepostas: vale a que tem marca de arco (mantém o bulge exato).
        if (edges[existing]!.tag === undefined && segment.tag !== undefined) {
          edges[existing] = { from, to, tag: segment.tag };
        }

        continue;
      }

      edgeByPair.set(key, edges.length);
      edges.push({ from, to, tag: segment.tag });
    }
  }

  // Poda de arestas soltas (grau 1): não delimitam face alguma.
  const degree = new Int32Array(nodes.length);
  const alive = new Array<boolean>(edges.length).fill(true);

  for (const edge of edges) {
    degree[edge.from]! += 1;
    degree[edge.to]! += 1;
  }

  const incident: number[][] = nodes.map(() => []);
  edges.forEach((edge, index) => {
    incident[edge.from]!.push(index);
    incident[edge.to]!.push(index);
  });

  const queue: number[] = [];
  degree.forEach((value, node) => { if (value === 1) queue.push(node); });

  while (queue.length > 0) {
    const node = queue.pop()!;

    if (degree[node] !== 1) {
      continue;
    }

    for (const index of incident[node]!) {
      if (!alive[index]) {
        continue;
      }

      alive[index] = false;
      degree[node]! -= 1;
      const other = edges[index]!.from === node ? edges[index]!.to : edges[index]!.from;
      degree[other]! -= 1;

      if (degree[other] === 1) {
        queue.push(other);
      }
    }
  }

  const kept = edges.filter((_edge, index) => alive[index]);

  if (kept.length < 3) {
    return null;
  }

  // Meias-arestas, ordenadas por ângulo em cada nó.
  const half: HalfEdge[] = [];
  const halfOfEdge = new Int32Array(kept.length);
  const outgoing: number[][] = nodes.map(() => []);

  kept.forEach((edge, index) => {
    const a = nodes[edge.from]!;
    const b = nodes[edge.to]!;
    const forward = half.length;
    halfOfEdge[index] = forward;
    half.push({ from: edge.from, to: edge.to, edge: index, twin: forward + 1, angle: Math.atan2(b.y - a.y, b.x - a.x), component: -1 });
    half.push({ from: edge.to, to: edge.from, edge: index, twin: forward, angle: Math.atan2(a.y - b.y, a.x - b.x), component: -1 });
    outgoing[edge.from]!.push(forward);
    outgoing[edge.to]!.push(forward + 1);
  });

  const positionInNode = new Int32Array(half.length);

  for (const list of outgoing) {
    list.sort((left, right) => half[left]!.angle - half[right]!.angle);
    list.forEach((value, position) => { positionInNode[value] = position; });
  }

  // Próxima meia-aresta da mesma face (face à esquerda): a anterior à gêmea, no sentido anti-horário, no nó de chegada.
  const next = new Int32Array(half.length);

  half.forEach((entry, index) => {
    const list = outgoing[entry.to]!;
    const twinPosition = positionInNode[entry.twin]!;
    next[index] = list[(twinPosition - 1 + list.length) % list.length]!;
  });

  // Componentes conexos (por nó) para separar conjuntos de curvas independentes.
  const componentOfNode = new Int32Array(nodes.length).fill(-1);
  let components = 0;

  for (let node = 0; node < nodes.length; node += 1) {
    if (componentOfNode[node]! >= 0 || outgoing[node]!.length === 0) {
      continue;
    }

    const stack = [node];
    componentOfNode[node] = components;

    while (stack.length > 0) {
      const current = stack.pop()!;

      for (const index of outgoing[current]!) {
        const target = half[index]!.to;

        if (componentOfNode[target]! < 0) {
          componentOfNode[target] = components;
          stack.push(target);
        }
      }
    }

    components += 1;
  }

  half.forEach((entry) => { entry.component = componentOfNode[entry.from]!; });

  return { nodes, edges: kept, half, next, halfOfEdge };
}

function findIntersections(segments: Segment[], minX: number, minY: number, maxX: number, maxY: number, eps: number): void {
  // Grade uniforme: cada segmento entra nas células que sua caixa cobre; só pares da mesma célula são testados.
  const size = Math.max(Math.sqrt(((maxX - minX) * (maxY - minY)) / Math.max(segments.length, 1)) * 2, (maxX - minX + maxY - minY) / 400, eps * 100);
  const grid = new Map<string, number[]>();

  segments.forEach((segment, index) => {
    const x0 = Math.floor((Math.min(segment.a.x, segment.b.x) - minX) / size);
    const x1 = Math.floor((Math.max(segment.a.x, segment.b.x) - minX) / size);
    const y0 = Math.floor((Math.min(segment.a.y, segment.b.y) - minY) / size);
    const y1 = Math.floor((Math.max(segment.a.y, segment.b.y) - minY) / size);

    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        const key = `${x},${y}`;
        const list = grid.get(key);

        if (list === undefined) {
          grid.set(key, [index]);
        } else {
          list.push(index);
        }
      }
    }
  });

  const tested = new Set<number>();
  const count = segments.length;

  for (const list of grid.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const first = list[i]!;
        const second = list[j]!;
        const key = first * count + second;

        if (tested.has(key)) {
          continue;
        }

        tested.add(key);
        intersectSegments(segments[first]!, segments[second]!, eps);
      }
    }
  }
}

function addSplit(segment: Segment, t: number, point: Point2D, eps: number): void {
  const length = Math.hypot(segment.b.x - segment.a.x, segment.b.y - segment.a.y);

  if (t * length > eps && (1 - t) * length > eps) {
    segment.splits.push({ t, point });
  }
}

function intersectSegments(s: Segment, t: Segment, eps: number): void {
  const rx = s.b.x - s.a.x;
  const ry = s.b.y - s.a.y;
  const qx = t.b.x - t.a.x;
  const qy = t.b.y - t.a.y;
  const denominator = cross(rx, ry, qx, qy);
  const lengthS = Math.hypot(rx, ry);
  const lengthT = Math.hypot(qx, qy);

  if (Math.abs(denominator) > 1e-12 * lengthS * lengthT) {
    const ux = t.a.x - s.a.x;
    const uy = t.a.y - s.a.y;
    const ts = cross(ux, uy, qx, qy) / denominator;
    const tt = cross(ux, uy, rx, ry) / denominator;
    const slackS = eps / lengthS;
    const slackT = eps / lengthT;

    if (ts >= -slackS && ts <= 1 + slackS && tt >= -slackT && tt <= 1 + slackT) {
      const point = { x: s.a.x + rx * ts, y: s.a.y + ry * ts };
      addSplit(s, Math.min(1, Math.max(0, ts)), point, eps);
      addSplit(t, Math.min(1, Math.max(0, tt)), point, eps);
    }

    return;
  }

  // Paralelos: só importa se forem colineares e se sobrepuserem; as pontas de um dividem o outro.
  const offset = Math.abs(cross(rx, ry, t.a.x - s.a.x, t.a.y - s.a.y)) / lengthS;

  if (offset > eps) {
    return;
  }

  for (const end of [t.a, t.b]) {
    const along = ((end.x - s.a.x) * rx + (end.y - s.a.y) * ry) / (lengthS * lengthS);

    if (along > 0 && along < 1) {
      addSplit(s, along, end, eps);
    }
  }

  for (const end of [s.a, s.b]) {
    const along = ((end.x - t.a.x) * qx + (end.y - t.a.y) * qy) / (lengthT * lengthT);

    if (along > 0 && along < 1) {
      addSplit(t, along, end, eps);
    }
  }
}

// ------------------------------------------------------------------------------------------------
// Ciclo → laço (com arcos exatos)
// ------------------------------------------------------------------------------------------------

function cycleToLoop(halfEdges: ReadonlyArray<number>, graph: Graph): HatchLoop {
  const edges = halfEdges.map((index) => {
    const entry = graph.half[index]!;
    return { from: graph.nodes[entry.from]!, to: graph.nodes[entry.to]!, tag: graph.edges[entry.edge]!.tag };
  });

  return loopFromEdges(edges) ?? { points: edges.map((edge) => edge.from) };
}

/**
 * Funde arestas consecutivas da mesma curva marcada: de arcos num único trecho com bulge (partido ao meio se
 * passar de 180°) e de retas num único segmento. Devolve null quando sobram menos de 3 vértices.
 */
function loopFromEdges(edges: ReadonlyArray<Readonly<{ from: Point2D; to: Point2D; tag: EdgeTag | undefined }>>): HatchLoop | null {
  if (edges.length < 2) {
    return null;
  }

  // Rotação inicial: começa onde a marca muda, para nenhuma corrida cruzar o fechamento do laço.
  let start = 0;

  for (let index = 0; index < edges.length; index += 1) {
    if (!sameRun(edges[index]!.tag, edges[(index + edges.length - 1) % edges.length]!.tag)) {
      start = index;
      break;
    }
  }

  const ordered = [...edges.slice(start), ...edges.slice(0, start)];
  const points: Point2D[] = [];
  const bulges: number[] = [];
  let index = 0;

  while (index < ordered.length) {
    const tag = ordered[index]!.tag;
    let end = index + 1;

    while (end < ordered.length && sameRun(ordered[end]!.tag, tag)) {
      end += 1;
    }

    const run = ordered.slice(index, end);

    if (tag?.kind === "arc") {
      // Varredura total do trecho, somando o ângulo de cada aresta em torno do centro.
      const angles = run.map((edge) => signedAngle(tag.center, edge.from, edge.to));
      const total = angles.reduce((sum, value) => sum + value, 0);

      if (Math.abs(total) > Math.PI + 1e-9 && run.length >= 2) {
        // Partir ao meio: um bulge só descreve até 180°.
        let accumulated = 0;
        let cut = 0;

        for (; cut < run.length - 1; cut += 1) {
          accumulated += angles[cut]!;

          if (Math.abs(accumulated) >= Math.abs(total) / 2) {
            break;
          }
        }

        const firstHalf = angles.slice(0, cut + 1).reduce((sum, value) => sum + value, 0);
        points.push(run[0]!.from, run[cut]!.to);
        bulges.push(Math.tan(firstHalf / 4), Math.tan((total - firstHalf) / 4));
      } else {
        points.push(run[0]!.from);
        bulges.push(Math.abs(total) < 1e-12 ? 0 : Math.tan(total / 4));
      }
    } else if (tag?.kind === "line") {
      points.push(run[0]!.from);
      bulges.push(0);
    } else {
      for (const edge of run) {
        points.push(edge.from);
        bulges.push(0);
      }
    }

    index = end;
  }

  if (points.length < 3 && !bulges.some((bulge) => bulge !== 0)) {
    return null;
  }

  if (points.length < 2) {
    return null;
  }

  return { points, ...(bulges.some((bulge) => bulge !== 0) ? { bulges } : {}) };
}

function sameRun(a: EdgeTag | undefined, b: EdgeTag | undefined): boolean {
  return a !== undefined && b !== undefined && a.kind === b.kind && a.path === b.path;
}

function signedAngle(center: Point2D, from: Point2D, to: Point2D): number {
  const ax = from.x - center.x;
  const ay = from.y - center.y;
  const bx = to.x - center.x;
  const by = to.y - center.y;
  return Math.atan2(cross(ax, ay, bx, by), ax * bx + ay * by);
}

