import { symbol, type SymbolBuilder } from "../builder";
import { entry, library, regularPolygon } from "./helpers";
import type { LibraryBlock } from "../types";

// Elementos de máquinas em tamanho real (mm). Dimensões dos fixadores: ISO 4014/4032/7089 (série M6 a M12).
const FIXADORES = "Fixadores";
const ROLAMENTOS = "Rolamentos";
const TRANSMISSAO = "Engrenagens e molas";
const SIMBOLOS = "Símbolos de desenho técnico";
const CENTER = { lineType: "dashed" } as const;

// Parafuso/porca sextavados: s = chave, k = altura da cabeça, m = altura da porca, d = diâmetro, w1/w2 = arruela.
const SIZES = [
  { d: 6, s: 10, k: 4, m: 5.2, hole: 6.4, outer: 12, wh: 1.6 },
  { d: 8, s: 13, k: 5.3, m: 6.8, hole: 8.4, outer: 16, wh: 1.6 },
  { d: 10, s: 16, k: 6.4, m: 8.4, hole: 10.5, outer: 20, wh: 2 },
  { d: 12, s: 18, k: 7.5, m: 10.8, hole: 13, outer: 24, wh: 2.5 }
] as const;

function hexagonAcrossFlats(s: number): Array<[number, number]> {
  return regularPolygon(6, s / Math.sqrt(3), 30);
}

function boltTop(size: (typeof SIZES)[number]): SymbolBuilder {
  const r = size.d / 2;
  return symbol(`MEC-PARAFUSO-M${size.d}-TOPO`).polyline(hexagonAcrossFlats(size.s), true).circle(0, 0, r).arc(0, 0, r * 0.85, 0, 270).line(-size.s / 2 - 4, 0, size.s / 2 + 4, 0, CENTER).line(0, -size.s / 2 - 4, 0, size.s / 2 + 4, CENTER);
}

function boltSide(size: (typeof SIZES)[number], length = 30): SymbolBuilder {
  const r = size.d / 2;
  const half = size.s / 2;
  return symbol(`MEC-PARAFUSO-M${size.d}-LATERAL`)
    .rect(-half, 0, size.s, size.k)
    .line(-half * 0.55, 0, -half * 0.55, size.k)
    .line(half * 0.55, 0, half * 0.55, size.k)
    .polyline([[-r, 0], [-r, -length + 1], [-r + 1, -length], [r - 1, -length], [r, -length + 1], [r, 0]])
    .line(-r * 0.85, 0, -r * 0.85, -length + 1)
    .line(r * 0.85, 0, r * 0.85, -length + 1)
    .line(0, size.k + 4, 0, -length - 4, CENTER);
}

function nutTop(size: (typeof SIZES)[number]): SymbolBuilder {
  const r = size.d / 2;
  return symbol(`MEC-PORCA-M${size.d}-TOPO`).polyline(hexagonAcrossFlats(size.s), true).circle(0, 0, size.s / 2).circle(0, 0, r).arc(0, 0, r * 0.85, 0, 270).line(-size.s / 2 - 4, 0, size.s / 2 + 4, 0, CENTER).line(0, -size.s / 2 - 4, 0, size.s / 2 + 4, CENTER);
}

function nutSide(size: (typeof SIZES)[number]): SymbolBuilder {
  const half = size.s / 2;
  return symbol(`MEC-PORCA-M${size.d}-LATERAL`).rect(-half, 0, size.s, size.m).line(-half * 0.55, 0, -half * 0.55, size.m).line(half * 0.55, 0, half * 0.55, size.m).line(0, -4, 0, size.m + 4, CENTER);
}

function washerTop(size: (typeof SIZES)[number]): SymbolBuilder {
  return symbol(`MEC-ARRUELA-M${size.d}-TOPO`).circle(0, 0, size.outer / 2).circle(0, 0, size.hole / 2).line(-size.outer / 2 - 3, 0, size.outer / 2 + 3, 0, CENTER).line(0, -size.outer / 2 - 3, 0, size.outer / 2 + 3, CENTER);
}

function washerSide(size: (typeof SIZES)[number]): SymbolBuilder {
  return symbol(`MEC-ARRUELA-M${size.d}-LATERAL`).rect(-size.outer / 2, 0, size.outer, size.wh).line(-size.hole / 2, 0, -size.hole / 2, size.wh, CENTER).line(size.hole / 2, 0, size.hole / 2, size.wh, CENTER);
}

function fasteners(): LibraryBlock[] {
  return SIZES.flatMap((size) => [
    entry({ id: `parafuso-m${size.d}-topo`, title: `Parafuso sextavado M${size.d} — vista superior`, description: `Cabeça sextavada, ${size.s} mm entre faces (ISO 4014).`, category: FIXADORES, tags: ["parafuso", "sextavado", `m${size.d}`, "topo", "superior"], builder: boltTop(size) }),
    entry({ id: `parafuso-m${size.d}-lateral`, title: `Parafuso sextavado M${size.d} × 30 — vista lateral`, description: `Cabeça ${size.s} × ${size.k} mm, haste de 30 mm; ajuste a escala em Y para outro comprimento.`, category: FIXADORES, tags: ["parafuso", "sextavado", `m${size.d}`, "lateral"], builder: boltSide(size) }),
    entry({ id: `porca-m${size.d}-topo`, title: `Porca sextavada M${size.d} — vista superior`, description: `Porca de ${size.s} mm entre faces (ISO 4032).`, category: FIXADORES, tags: ["porca", "sextavada", `m${size.d}`, "topo", "superior"], builder: nutTop(size) }),
    entry({ id: `porca-m${size.d}-lateral`, title: `Porca sextavada M${size.d} — vista lateral`, description: `Altura de ${size.m} mm.`, category: FIXADORES, tags: ["porca", "sextavada", `m${size.d}`, "lateral"], builder: nutSide(size) }),
    entry({ id: `arruela-m${size.d}-topo`, title: `Arruela lisa M${size.d} — vista superior`, description: `Furo ${size.hole} mm, ø externo ${size.outer} mm (ISO 7089).`, category: FIXADORES, tags: ["arruela", "lisa", `m${size.d}`, "topo", "superior"], builder: washerTop(size) }),
    entry({ id: `arruela-m${size.d}-lateral`, title: `Arruela lisa M${size.d} — vista lateral`, description: `Espessura de ${size.wh} mm.`, category: FIXADORES, tags: ["arruela", "lisa", `m${size.d}`, "lateral"], builder: washerSide(size) })
  ]);
}

function threadedHole(): SymbolBuilder {
  return symbol("MEC-FURO-ROSCADO-M8").circle(0, 0, 4).arc(0, 0, 3.4, 0, 270).line(-8, 0, 8, 0, CENTER).line(0, -8, 0, 8, CENTER);
}

// Rolamento rígido de esferas, vista frontal: anéis externo e interno com a pista das esferas.
const BEARINGS = [
  { code: "6200", d: 10, D: 30, B: 9 },
  { code: "6202", d: 15, D: 35, B: 11 },
  { code: "6204", d: 20, D: 47, B: 14 },
  { code: "6206", d: 30, D: 62, B: 16 }
] as const;

function bearing(item: (typeof BEARINGS)[number]): SymbolBuilder {
  const outer = item.D / 2;
  const inner = item.d / 2;
  const race = (outer - inner) * 0.22;
  return symbol(`MEC-ROLAMENTO-${item.code}`).circle(0, 0, outer).circle(0, 0, outer - race).circle(0, 0, inner + race).circle(0, 0, inner).line(-outer - 4, 0, outer + 4, 0, CENTER).line(0, -outer - 4, 0, outer + 4, CENTER);
}

// Engrenagem cilíndrica de dentes retos, vista frontal: dentes trapezoidais entre o círculo de pé e o de topo.
function gear(teeth: number, module: number): SymbolBuilder {
  const pitch = (teeth * module) / 2;
  const tip = pitch + module;
  const root = pitch - 1.25 * module;
  const step = 360 / teeth;
  const points: Array<[number, number]> = [];

  for (let index = 0; index < teeth; index += 1) {
    const base = index * step;
    const polar = (radius: number, offset: number): [number, number] => [radius * Math.cos(((base + offset) * Math.PI) / 180), radius * Math.sin(((base + offset) * Math.PI) / 180)];
    points.push(polar(root, 0), polar(pitch, step * 0.12), polar(tip, step * 0.22), polar(tip, step * 0.38), polar(pitch, step * 0.48), polar(root, step * 0.6));
  }

  const bore = Math.max(4, Math.round(root * 0.5));
  return symbol(`MEC-ENGRENAGEM-Z${teeth}-M${module}`)
    .polyline(points, true)
    .circle(0, 0, pitch, CENTER)
    .circle(0, 0, bore / 2)
    .rect(-1.5, bore / 2 - 0.2, 3, 1.7)
    .line(-tip - 4, 0, tip + 4, 0, CENTER)
    .line(0, -tip - 4, 0, tip + 4, CENTER)
    .attribute("MODULO", "Módulo", String(module), tip + 6, 0, Math.max(3, module * 1.2), { vertical: "middle" });
}

function compressionSpring(): SymbolBuilder {
  const builder = symbol("MEC-MOLA-COMPRESSAO").line(-10, 0, 10, 0, CENTER);
  const coils = 8;
  const pitch = 40 / coils;

  for (let index = 0; index < coils; index += 1) {
    builder.line(-10, index * pitch - 20, 10, (index + 0.5) * pitch - 20);
  }

  return builder.line(-12, -20, 12, -20).line(-12, 20, 12, 20);
}

function key(): SymbolBuilder {
  return symbol("MEC-CHAVETA-6X25").line(-9.5, 3, 9.5, 3).line(-9.5, -3, 9.5, -3).arc(-9.5, 0, 3, 90, 270).arc(9.5, 0, 3, 270, 90).line(-15, 0, 15, 0, CENTER);
}

export const MECANICA = library(
  { id: "cad-web.mecanica", name: "Mecânica", discipline: "mecanica", description: "Fixadores, rolamentos, engrenagens e símbolos de desenho técnico, em tamanho real (mm)." },
  [
    ...fasteners(),
    entry({ id: "furo-roscado-m8", title: "Furo roscado M8 — vista superior", description: "Furo roscado com a rosca em três quartos de círculo e linhas de centro.", category: FIXADORES, tags: ["furo", "roscado", "rosca", "m8"], builder: threadedHole() }),
    entry({ id: "chaveta-6x25", title: "Chaveta 6 × 25", description: "Chaveta paralela de extremidades arredondadas, vista superior.", category: FIXADORES, tags: ["chaveta", "eixo", "chavetas"], builder: key() }),
    ...BEARINGS.map((item) => entry({ id: `rolamento-${item.code}`, title: `Rolamento rígido de esferas ${item.code}`, description: `d = ${item.d}, D = ${item.D}, B = ${item.B} mm. Vista frontal.`, category: ROLAMENTOS, tags: ["rolamento", "esferas", item.code], builder: bearing(item) })),
    entry({ id: "engrenagem-z20-m2", title: "Engrenagem Z20, módulo 2", description: "Engrenagem cilíndrica de dentes retos com 20 dentes; círculo primitivo tracejado.", category: TRANSMISSAO, tags: ["engrenagem", "dentes retos", "z20", "modulo 2"], builder: gear(20, 2) }),
    entry({ id: "engrenagem-z40-m2", title: "Engrenagem Z40, módulo 2", description: "Engrenagem cilíndrica de dentes retos com 40 dentes.", category: TRANSMISSAO, tags: ["engrenagem", "dentes retos", "z40", "modulo 2"], builder: gear(40, 2) }),
    entry({ id: "engrenagem-z24-m3", title: "Engrenagem Z24, módulo 3", description: "Engrenagem cilíndrica de dentes retos com 24 dentes.", category: TRANSMISSAO, tags: ["engrenagem", "dentes retos", "z24", "modulo 3"], builder: gear(24, 3) }),
    entry({ id: "mola-compressao", title: "Mola de compressão", description: "Mola helicoidal de compressão, vista lateral esquemática.", category: TRANSMISSAO, tags: ["mola", "compressao", "helicoidal"], builder: compressionSpring() }),
    entry({
      id: "rugosidade",
      title: "Símbolo de rugosidade",
      description: "Indicação de rugosidade superficial com o valor de Ra.",
      category: SIMBOLOS,
      tags: ["rugosidade", "acabamento", "ra", "superficie"],
      builder: symbol("MEC-RUGOSIDADE").polyline([[-4, 6], [0, 0], [8, 12], [20, 12]]).attribute("RA", "Rugosidade Ra (µm)", "1.6", 9, 13.5, 3.5)
    }),
    entry({
      id: "referencia-datum",
      title: "Referência (datum)",
      description: "Triângulo de referência com a letra do datum.",
      category: SIMBOLOS,
      tags: ["datum", "referencia", "tolerancia", "gdt"],
      builder: symbol("MEC-DATUM").polyline([[-4, 0], [4, 0], [0, 7]], true).solid([[-4, 0], [4, 0], [0, 7]]).line(0, 7, 0, 12).rect(-4, 12, 8, 8).attribute("DATUM", "Letra da referência", "A", 0, 16, 4.5, { align: "center", vertical: "middle" })
    }),
    entry({
      id: "quadro-tolerancia",
      title: "Quadro de tolerância geométrica",
      description: "Quadro de controle com símbolo, valor e referências.",
      category: SIMBOLOS,
      tags: ["tolerancia", "geometrica", "gdt", "quadro", "controle"],
      builder: symbol("MEC-QUADRO-TOLERANCIA")
        .rect(0, 0, 8, 8)
        .rect(8, 0, 18, 8)
        .rect(26, 0, 8, 8)
        .rect(34, 0, 8, 8)
        .attribute("SIMBOLO", "Símbolo da tolerância", "⌖", 4, 4, 4.5, { align: "center", vertical: "middle" })
        .attribute("VALOR", "Valor da tolerância", "ø0.05", 17, 4, 4, { align: "center", vertical: "middle" })
        .attribute("REF1", "Referência 1", "A", 30, 4, 4.5, { align: "center", vertical: "middle" })
        .attribute("REF2", "Referência 2", "B", 38, 4, 4.5, { align: "center", vertical: "middle" })
    }),
    entry({ id: "marca-centro", title: "Marca de centro", description: "Cruz de centro com linhas de eixo para furos e círculos.", category: SIMBOLOS, tags: ["centro", "eixo", "marca", "furo"], builder: symbol("MEC-MARCA-CENTRO").line(-6, 0, 6, 0).line(0, -6, 0, 6).line(-10, 0, -8, 0).line(8, 0, 10, 0).line(0, -10, 0, -8).line(0, 8, 0, 10) })
  ]
);
