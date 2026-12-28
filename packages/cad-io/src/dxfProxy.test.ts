import { describe, expect, it } from "vitest";

import { decodeProxyGraphic } from "./dxfProxy";
import { parseDxfDocumentWithReport } from "./index";

type Field = Readonly<{ u32: number }> | Readonly<{ f64: number }>;

const u32 = (value: number): Field => ({ u32: value });
const f64 = (...values: number[]): Field[] => values.map((value) => ({ f64: value }));

// Bloco de gráficos: cabeçalho (tamanho, quantidade) e comandos [tamanho, tipo, dados].
function blob(commands: ReadonlyArray<Readonly<{ type: number; data: ReadonlyArray<Field> }>>): Uint8Array {
  const sizes = commands.map((command) => 8 + command.data.reduce((total, field) => total + ("u32" in field ? 4 : 8), 0));
  const bytes = new Uint8Array(8 + sizes.reduce((total, size) => total + size, 0));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, bytes.length, true);
  view.setUint32(4, commands.length, true);
  let offset = 8;

  commands.forEach((command, index) => {
    view.setUint32(offset, sizes[index]!, true);
    view.setUint32(offset + 4, command.type, true);
    offset += 8;

    for (const field of command.data) {
      if ("u32" in field) {
        view.setUint32(offset, field.u32, true);
        offset += 4;
      } else {
        view.setFloat64(offset, field.f64, true);
        offset += 8;
      }
    }
  });

  return bytes;
}

const wall = blob([
  { type: 16, data: [u32(1)] },
  { type: 14, data: [u32(1)] },
  { type: 6, data: [u32(2), ...f64(0, 0, 0, 100, 0, 0)] },
  { type: 14, data: [u32(256)] },
  // Arco de 90° anti-horário: centro, raio, normal, eixo inicial e varredura.
  { type: 4, data: [...f64(10, 10, 0), ...f64(5), ...f64(0, 0, 1), ...f64(1, 0, 0), ...f64(Math.PI / 2)] },
  { type: 99, data: [] }
]);

function dxf(entity: string): string {
  const layers = "0\nTABLE\n2\nLAYER\n0\nLAYER\n2\nwall\n70\n0\n62\n2\n0\nLAYER\n2\nPATT\n70\n0\n62\n3\n0\nENDTAB\n";
  return `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n9\n$CLAYER\n8\nPATT\n0\nENDSEC\n0\nSECTION\n2\nTABLES\n${layers}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${entity}0\nENDSEC\n0\nEOF\n`;
}

function proxy(data: Uint8Array | null): string {
  if (data === null) {
    return "0\nACAD_PROXY_ENTITY\n8\nwall\n";
  }

  const hex = [...data].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const chunks = hex.match(/.{1,254}/g)!.map((chunk) => `310\n${chunk}\n`).join("");
  return `0\nACAD_PROXY_ENTITY\n5\n1A\n8\nwall\n62\n5\n92\n${data.length}\n${chunks}93\n0\n`;
}

describe("gráficos de objetos proxy", () => {
  it("decodifica traços com cor e camada e conta o que não conhece", () => {
    const graphic = decodeProxyGraphic(wall);

    expect(graphic.unsupported).toBe(1);
    expect(graphic.primitives.map((primitive) => [primitive.kind, primitive.color, primitive.layer])).toEqual([["path", 1, 1], ["arc", 256, 1]]);
    expect(graphic.primitives[1]).toMatchObject({ center: { x: 10, y: 10 }, radius: 5, start: 0 });
  });

  it("não trava em bloco truncado", () => {
    expect(decodeProxyGraphic(wall.subarray(0, 40)).primitives).toEqual([]);
  });

  it("importa o objeto como linhas e arcos, na camada e cor de cada traço", () => {
    const { document, report } = parseDxfDocumentWithReport(dxf(proxy(wall)));
    const [line, arc] = document.entities;

    expect(line).toMatchObject({ type: "line", start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, color: "#ff0000" });
    expect(arc).toMatchObject({ type: "arc", center: { x: 10, y: -10 }, radius: 5 });
    expect(arc!.color).toBeUndefined();
    expect(document.layers.find((layer) => layer.id === line!.layerId)?.name).toBe("PATT");
    expect(report.skipped["ACAD_PROXY_ENTITY"]).toBeUndefined();
  });

  it("relata o proxy sem desenho e respeita a camada corrente do arquivo", () => {
    const { document, report } = parseDxfDocumentWithReport(dxf(proxy(null)));

    expect(report.skipped["ACAD_PROXY_ENTITY (sem desenho no arquivo)"]).toBe(1);
    expect(document.layers.find((layer) => layer.id === document.activeLayerId)?.name).toBe("PATT");
  });
});
