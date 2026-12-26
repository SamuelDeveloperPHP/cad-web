import { createEmptyDocument, type CadDocument, type HatchEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { CadIoValidationError, parseCadDocument, parseSvgDocument, serializeCadDocument, serializeCadDocumentToSvg } from "./index";

const hatch = (extra: Partial<HatchEntity> = {}): HatchEntity => ({
  id: "h1",
  layerId: "layer_0",
  type: "hatch",
  loops: [
    { points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }], bulges: [0, 0.5, 0, 0] },
    { points: [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 }] }
  ],
  fill: "pattern",
  pattern: { name: "ANSI31", scale: 1.5, angle: 15 },
  islands: "normal",
  ...extra
});

const documentWith = (entity: HatchEntity): CadDocument => ({ ...createEmptyDocument("hatch_io"), entities: [entity] });

describe("hachura no JSON", () => {
  it("ida e volta exata, sólida ou com padrão importado", () => {
    for (const entity of [
      hatch(),
      hatch({ fill: "solid", pattern: undefined, color: "#336699" }),
      hatch({ pattern: { name: "CUSTOM", scale: 2, angle: 0, families: [{ angle: 30, origin: { x: 0, y: 0 }, offset: { x: 1, y: 4 }, dashes: [3, -1, 0, -1] }] }, islands: "outer" })
    ]) {
      const document = documentWith(entity);
      expect(parseCadDocument(serializeCadDocument(document))).toEqual(document);
    }
  });

  it("rejeita laço com menos de 3 pontos, bulges de tamanho errado e padrão inválido", () => {
    expect(() => serializeCadDocument(documentWith(hatch({ loops: [{ points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }] })))).toThrow(CadIoValidationError);
    expect(() => serializeCadDocument(documentWith(hatch({ loops: [{ points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], bulges: [0] }] })))).toThrow("one value per point");
    expect(() => serializeCadDocument(documentWith(hatch({ pattern: { name: "X", scale: 0, angle: 0 } })))).toThrow(CadIoValidationError);
    expect(() => serializeCadDocument(documentWith(hatch({ pattern: undefined })))).toThrow("pattern");
    expect(() => serializeCadDocument(documentWith(hatch({ loops: [] })))).toThrow("loops");
  });
});

describe("hachura no SVG", () => {
  it("exporta as linhas do padrão e volta idêntica pelo JSON embutido", () => {
    const document = documentWith(hatch());
    const svg = serializeCadDocumentToSvg(document);

    expect(svg).toContain('data-entity-type="hatch"');
    expect(svg).toMatch(/<path d="M [\d. -]+ L/);
    expect(parseSvgDocument(svg).entities).toEqual(document.entities);
  });

  it("a hachura sólida usa evenodd e arcos (A) no contorno", () => {
    const svg = serializeCadDocumentToSvg(documentWith(hatch({ fill: "solid", pattern: undefined })));

    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg).toMatch(/ A [\d.]+ [\d.]+ 0 [01] [01] /);
  });
});
