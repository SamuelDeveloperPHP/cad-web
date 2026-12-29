/**
 * Grade de deslocamento NTv2 (arquivos `.gsb`, como as do IBGE para SAD 69 → SIRGAS 2000): leitura com validação e
 * interpolação bilinear. Matemática pura: quem lê o arquivo (navegador, Node) entrega os bytes.
 *
 * Formato (NTv2 1.0, NRCan): cabeçalho geral de 11 registros de 16 bytes (8 de rótulo + 8 de valor), depois, para cada
 * subgrade, 11 registros de cabeçalho e os nós com 4 números de 32 bits (deslocamento de latitude, de longitude,
 * precisão de latitude e de longitude). Valores em segundos de arco; a longitude é positiva a OESTE; os nós vêm em
 * linhas de sul a norte e, em cada linha, do leste para o oeste. O leitor entrega tudo na convenção comum do desenho
 * (longitude positiva a leste, colunas de oeste a leste).
 */

export type Ntv2Subgrid = Readonly<{
  name: string;
  parent: string;
  /** Limites da subgrade em graus (longitude comum: leste positivo). */
  south: number;
  north: number;
  west: number;
  east: number;
  /** Espaçamento entre nós em graus. */
  latInc: number;
  lonInc: number;
  rows: number;
  cols: number;
  /** Deslocamento de latitude em segundos de arco (norte positivo); linhas de sul a norte, colunas de oeste a leste. */
  latShift: Float32Array;
  /** Deslocamento de longitude em segundos de arco (LESTE positivo); mesma ordem de `latShift`. */
  lonShift: Float32Array;
}>;

export type Ntv2Grid = Readonly<{
  version: string;
  /** Sistemas de origem e de destino declarados no cabeçalho (texto livre do arquivo, ex.: "SAD69"). */
  systemFrom: string;
  systemTo: string;
  subgrids: ReadonlyArray<Ntv2Subgrid>;
  /** Quantidade total de nós. */
  nodes: number;
}>;

/** Arquivo que não é uma grade NTv2 válida; a mensagem já vem em português para ir direto à tela. */
export class Ntv2FormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Ntv2FormatError";
  }
}

const RECORD_BYTES = 16;
const HEADER_RECORDS = 11;
const NODE_BYTES = 16;
const ARC_SECONDS_PER_DEGREE = 3600;
/** Limite de nós aceito: acima disso o arquivo (≈ 1 GB) não cabe no navegador de qualquer forma. */
const MAX_NODES = 60_000_000;

function readLabel(bytes: Uint8Array, offset: number, length = 8): string {
  let text = "";

  for (let index = 0; index < length; index++) {
    const code = bytes[offset + index] ?? 0;

    if (code === 0) {
      break;
    }

    text += String.fromCharCode(code);
  }

  return text.trim();
}

/** Lê uma grade NTv2 (little ou big endian, reconhecido pelo cabeçalho). Lança `Ntv2FormatError` se o arquivo não servir. */
export function parseNtv2(source: ArrayBuffer | ArrayBufferView): Ntv2Grid {
  const bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : new Uint8Array(source.buffer, source.byteOffset, source.byteLength);

  if (bytes.byteLength < HEADER_RECORDS * RECORD_BYTES) {
    throw new Ntv2FormatError("O arquivo é pequeno demais para ser uma grade NTv2 (.gsb).");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (readLabel(bytes, 0) !== "NUM_OREC") {
    throw new Ntv2FormatError("O arquivo não é uma grade NTv2 (.gsb): falta o cabeçalho NUM_OREC.");
  }

  // O número de registros do cabeçalho (11) revela a ordem dos bytes.
  const littleEndian = view.getInt32(8, true) === HEADER_RECORDS;

  if (!littleEndian && view.getInt32(8, false) !== HEADER_RECORDS) {
    throw new Ntv2FormatError("Grade NTv2 com cabeçalho inesperado (NUM_OREC diferente de 11).");
  }

  const expectLabel = (index: number, label: string): void => {
    if (readLabel(bytes, index * RECORD_BYTES) !== label) {
      throw new Ntv2FormatError(`Grade NTv2 inválida: esperava o campo ${label} no cabeçalho.`);
    }
  };

  expectLabel(1, "NUM_SREC");
  expectLabel(2, "NUM_FILE");
  expectLabel(3, "GS_TYPE");

  if (view.getInt32(RECORD_BYTES + 8, littleEndian) !== HEADER_RECORDS) {
    throw new Ntv2FormatError("Grade NTv2 com cabeçalho de subgrade inesperado (NUM_SREC diferente de 11).");
  }

  const subgridCount = view.getInt32(2 * RECORD_BYTES + 8, littleEndian);

  if (!Number.isInteger(subgridCount) || subgridCount < 1 || subgridCount > 100_000) {
    throw new Ntv2FormatError("Grade NTv2 sem subgrades (NUM_FILE inválido).");
  }

  if (readLabel(bytes, 3 * RECORD_BYTES + 8) !== "SECONDS") {
    throw new Ntv2FormatError("Só grades NTv2 em segundos de arco (GS_TYPE = SECONDS) são aceitas.");
  }

  const version = readLabel(bytes, 4 * RECORD_BYTES + 8);
  const systemFrom = readLabel(bytes, 5 * RECORD_BYTES + 8);
  const systemTo = readLabel(bytes, 6 * RECORD_BYTES + 8);
  const subgrids: Ntv2Subgrid[] = [];
  let offset = HEADER_RECORDS * RECORD_BYTES;
  let nodes = 0;

  for (let index = 0; index < subgridCount; index++) {
    if (offset + HEADER_RECORDS * RECORD_BYTES > bytes.byteLength) {
      throw new Ntv2FormatError(`Grade NTv2 truncada: faltam os dados da subgrade ${index + 1} de ${subgridCount}.`);
    }

    const field = (record: number): number => view.getFloat64(offset + record * RECORD_BYTES + 8, littleEndian);
    const name = readLabel(bytes, offset + 8);
    const parent = readLabel(bytes, offset + RECORD_BYTES + 8);
    const southSeconds = field(4);
    const northSeconds = field(5);
    const eastWestSeconds = field(6);
    const westWestSeconds = field(7);
    const latIncSeconds = field(8);
    const lonIncSeconds = field(9);
    const count = view.getInt32(offset + 10 * RECORD_BYTES + 8, littleEndian);
    const numbers = [southSeconds, northSeconds, eastWestSeconds, westWestSeconds, latIncSeconds, lonIncSeconds];

    if (!numbers.every(Number.isFinite) || latIncSeconds <= 0 || lonIncSeconds <= 0 || northSeconds <= southSeconds || westWestSeconds <= eastWestSeconds) {
      throw new Ntv2FormatError(`Subgrade ${name || index + 1} com limites ou espaçamento inválidos.`);
    }

    const rows = Math.round((northSeconds - southSeconds) / latIncSeconds) + 1;
    const cols = Math.round((westWestSeconds - eastWestSeconds) / lonIncSeconds) + 1;

    if (rows < 2 || cols < 2 || rows * cols !== count) {
      throw new Ntv2FormatError(`Subgrade ${name || index + 1} com ${count} nós, mas os limites pedem ${rows} × ${cols}.`);
    }

    nodes += count;

    if (nodes > MAX_NODES) {
      throw new Ntv2FormatError("A grade NTv2 tem nós demais para o navegador.");
    }

    const dataStart = offset + HEADER_RECORDS * RECORD_BYTES;

    if (dataStart + count * NODE_BYTES > bytes.byteLength) {
      throw new Ntv2FormatError(`Grade NTv2 truncada: a subgrade ${name || index + 1} promete ${count} nós e o arquivo acaba antes.`);
    }

    const latShift = new Float32Array(count);
    const lonShift = new Float32Array(count);

    for (let row = 0; row < rows; row++) {
      for (let fileColumn = 0; fileColumn < cols; fileColumn++) {
        const nodeOffset = dataStart + (row * cols + fileColumn) * NODE_BYTES;
        // O arquivo vai do leste para o oeste; aqui a coluna 0 é a mais a oeste e a longitude passa a ser positiva a leste.
        const target = row * cols + (cols - 1 - fileColumn);

        latShift[target] = view.getFloat32(nodeOffset, littleEndian);
        lonShift[target] = -view.getFloat32(nodeOffset + 4, littleEndian);
      }
    }

    subgrids.push({
      name,
      parent,
      south: southSeconds / ARC_SECONDS_PER_DEGREE,
      north: northSeconds / ARC_SECONDS_PER_DEGREE,
      west: -westWestSeconds / ARC_SECONDS_PER_DEGREE,
      east: -eastWestSeconds / ARC_SECONDS_PER_DEGREE,
      latInc: latIncSeconds / ARC_SECONDS_PER_DEGREE,
      lonInc: lonIncSeconds / ARC_SECONDS_PER_DEGREE,
      rows,
      cols,
      latShift,
      lonShift
    });
    offset = dataStart + count * NODE_BYTES;
  }

  return { version, systemFrom, systemTo, subgrids, nodes };
}

/** Retângulo (graus) que contém todas as subgrades. */
export function ntv2Extent(grid: Ntv2Grid): Readonly<{ south: number; north: number; west: number; east: number }> {
  return grid.subgrids.reduce(
    (box, subgrid) => ({
      south: Math.min(box.south, subgrid.south),
      north: Math.max(box.north, subgrid.north),
      west: Math.min(box.west, subgrid.west),
      east: Math.max(box.east, subgrid.east)
    }),
    { south: Infinity, north: -Infinity, west: Infinity, east: -Infinity }
  );
}

function subgridContains(subgrid: Ntv2Subgrid, latitude: number, longitude: number): boolean {
  // A tolerância (1 bilionésimo do espaçamento) deixa os pontos exatamente na borda dentro da grade.
  const latTolerance = subgrid.latInc * 1e-9;
  const lonTolerance = subgrid.lonInc * 1e-9;

  return (
    latitude >= subgrid.south - latTolerance &&
    latitude <= subgrid.north + latTolerance &&
    longitude >= subgrid.west - lonTolerance &&
    longitude <= subgrid.east + lonTolerance
  );
}

/** Subgrade mais fina (menor célula) que contém o ponto; undefined fora da cobertura. */
export function ntv2Subgrid(grid: Ntv2Grid, latitude: number, longitude: number): Ntv2Subgrid | undefined {
  let best: Ntv2Subgrid | undefined;

  for (const subgrid of grid.subgrids) {
    if (subgridContains(subgrid, latitude, longitude) && (best === undefined || subgrid.latInc * subgrid.lonInc < best.latInc * best.lonInc)) {
      best = subgrid;
    }
  }

  return best;
}

export type Ntv2Shift = Readonly<{
  /** Deslocamento em graus (norte e leste positivos) a somar à posição no sistema de origem. */
  latitude: number;
  longitude: number;
  subgrid: string;
}>;

/** Deslocamento (origem → destino) na posição dada, por interpolação bilinear; null fora da cobertura da grade. */
export function ntv2Shift(grid: Ntv2Grid, latitude: number, longitude: number): Ntv2Shift | null {
  const subgrid = ntv2Subgrid(grid, latitude, longitude);

  if (subgrid === undefined) {
    return null;
  }

  const gx = (longitude - subgrid.west) / subgrid.lonInc;
  const gy = (latitude - subgrid.south) / subgrid.latInc;
  // Na última linha/coluna usa a célula anterior com fração 1, para a borda também interpolar.
  const ix = Math.max(0, Math.min(subgrid.cols - 2, Math.floor(gx)));
  const iy = Math.max(0, Math.min(subgrid.rows - 2, Math.floor(gy)));
  const fx = Math.min(1, Math.max(0, gx - ix));
  const fy = Math.min(1, Math.max(0, gy - iy));
  const i00 = iy * subgrid.cols + ix;
  const i10 = i00 + 1;
  const i01 = i00 + subgrid.cols;
  const i11 = i01 + 1;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  const lat = subgrid.latShift[i00]! * w00 + subgrid.latShift[i10]! * w10 + subgrid.latShift[i01]! * w01 + subgrid.latShift[i11]! * w11;
  const lon = subgrid.lonShift[i00]! * w00 + subgrid.lonShift[i10]! * w10 + subgrid.lonShift[i01]! * w01 + subgrid.lonShift[i11]! * w11;

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }

  return { latitude: lat / ARC_SECONDS_PER_DEGREE, longitude: lon / ARC_SECONDS_PER_DEGREE, subgrid: subgrid.name };
}

/**
 * Deslocamento inverso: o que somar a uma posição do sistema de DESTINO para voltar ao de origem. A grade só existe
 * no sistema de origem, então o resultado sai de uma iteração de ponto fixo; null fora da cobertura da grade.
 */
export function ntv2ShiftInverse(grid: Ntv2Grid, latitude: number, longitude: number): Ntv2Shift | null {
  let guessLat = latitude;
  let guessLon = longitude;
  let subgrid = "";

  for (let iteration = 0; iteration < 30; iteration++) {
    const shift = ntv2Shift(grid, guessLat, guessLon);

    if (shift === null) {
      // O ponto pedido está na grade (a primeira busca achou), mas a correção o empurrou para além da borda: vale o palpite.
      if (iteration === 0) {
        return null;
      }

      break;
    }

    subgrid = shift.subgrid;
    // O palpite, levado para o destino pela grade, deve cair em cima do ponto pedido.
    const errorLat = guessLat + shift.latitude - latitude;
    const errorLon = guessLon + shift.longitude - longitude;

    guessLat -= errorLat;
    guessLon -= errorLon;

    if (Math.abs(errorLat) < 1e-13 && Math.abs(errorLon) < 1e-13) {
      break;
    }
  }

  return { latitude: guessLat - latitude, longitude: guessLon - longitude, subgrid };
}
