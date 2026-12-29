// Grade NTv2 (.gsb) sintética para os testes: uma subgrade de 3 × 3 nós, 1° de espaçamento, com deslocamento
// constante (latitude e longitude, em segundos de arco; longitude positiva para oeste, como no formato).
// O arquivo é lido pelo PROJ e pelo leitor do app com o mesmo resultado (conferido em vetores do cad-geometry).

const RECORD = 16;

function label(bytes: Uint8Array, offset: number, text: string): void {
  for (let index = 0; index < text.length; index++) {
    bytes[offset + index] = text.charCodeAt(index);
  }
}

export type SyntheticGrid = Readonly<{
  /** Canto sudoeste e nordeste (graus; oeste negativo). */
  south: number;
  north: number;
  west: number;
  east: number;
  latShiftSeconds: number;
  lonShiftSecondsWest: number;
}>;

export const SAO_PAULO_GRID: SyntheticGrid = { south: -25, north: -23, west: -48, east: -45, latShiftSeconds: 2, lonShiftSecondsWest: 1 };

export function buildNtv2(grid: SyntheticGrid = SAO_PAULO_GRID): Buffer {
  const columns = Math.round(grid.east - grid.west) + 1;
  const rows = Math.round(grid.north - grid.south) + 1;
  const nodes = columns * rows;
  // Cabeçalho (11) + subgrade (11) + nós + registro final "END".
  const bytes = new Uint8Array(RECORD * 22 + nodes * RECORD + RECORD);
  const view = new DataView(bytes.buffer);
  const int = (base: number, record: number, name: string, value: number): void => {
    label(bytes, base + record * RECORD, name);
    view.setInt32(base + record * RECORD + 8, value, true);
  };
  const text = (base: number, record: number, name: string, value: string): void => {
    label(bytes, base + record * RECORD, name);
    label(bytes, base + record * RECORD + 8, value);
  };
  const real = (base: number, record: number, name: string, value: number): void => {
    label(bytes, base + record * RECORD, name);
    view.setFloat64(base + record * RECORD + 8, value, true);
  };

  int(0, 0, "NUM_OREC", 11);
  int(0, 1, "NUM_SREC", 11);
  int(0, 2, "NUM_FILE", 1);
  text(0, 3, "GS_TYPE", "SECONDS");
  text(0, 4, "VERSION", "E2E");
  text(0, 5, "SYSTEM_F", "SAD69");
  text(0, 6, "SYSTEM_T", "SIRGAS");
  real(0, 7, "MAJOR_F", 6378160);
  real(0, 8, "MINOR_F", 6356774.719195306);
  real(0, 9, "MAJOR_T", 6378137);
  real(0, 10, "MINOR_T", 6356752.314140356);

  const sub = RECORD * 11;

  text(sub, 0, "SUB_NAME", "SP");
  text(sub, 1, "PARENT", "NONE");
  text(sub, 2, "CREATED", "20260101");
  text(sub, 3, "UPDATED", "20260101");
  real(sub, 4, "S_LAT", grid.south * 3600);
  real(sub, 5, "N_LAT", grid.north * 3600);
  // No arquivo a longitude cresce para o oeste: "E_LONG" é o limite leste (menor) e "W_LONG" o oeste.
  real(sub, 6, "E_LONG", -grid.east * 3600);
  real(sub, 7, "W_LONG", -grid.west * 3600);
  real(sub, 8, "LAT_INC", 3600);
  real(sub, 9, "LONG_INC", 3600);
  int(sub, 10, "GS_COUNT", nodes);

  for (let node = 0; node < nodes; node++) {
    const at = sub + RECORD * 11 + node * RECORD;

    view.setFloat32(at, grid.latShiftSeconds, true);
    view.setFloat32(at + 4, grid.lonShiftSecondsWest, true);
    view.setFloat32(at + 8, 0.01, true);
    view.setFloat32(at + 12, 0.01, true);
  }

  label(bytes, sub + RECORD * 11 + nodes * RECORD, "END");
  label(bytes, sub + RECORD * 11 + nodes * RECORD + 8, "");

  return Buffer.from(bytes);
}
