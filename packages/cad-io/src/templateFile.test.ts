import { TEMPLATE_CATALOG, createDocumentFromTemplate } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { CadIoValidationError } from "./json";
import { DOCUMENT_TEMPLATE_FORMAT, parseDocumentTemplate, parseDocumentTemplateObject, serializeDocumentTemplate } from "./templateFile";
import { parseDxfDocument } from "./dxf";
import { serializeCadDocumentToDxfModern } from "./dxfExportModern";

describe("arquivo de template", () => {
  it("ida e volta de todo o catálogo é idêntica", () => {
    for (const template of TEMPLATE_CATALOG) {
      expect(parseDocumentTemplate(serializeDocumentTemplate(template))).toEqual(template);
      expect(parseDocumentTemplate(serializeDocumentTemplate(template, { pretty: false }))).toEqual(template);
    }
  });

  it("um desenho criado do template sobrevive ao DXF com tipos, espessuras e camadas", () => {
    const template = TEMPLATE_CATALOG.find((candidate) => candidate.id === "abnt-mecanica")!;
    const document = createDocumentFromTemplate(template, { id: "d" });
    const back = parseDxfDocument(serializeCadDocumentToDxfModern(document, { version: "R2018" }));

    for (const layer of template.layers) {
      const found = back.layers.find((candidate) => candidate.name === layer.name);
      expect(found, layer.name).toBeDefined();
      expect(found!.lineType).toBe(layer.lineType);
      // 0,25 mm é a espessura padrão: o importador não a grava na camada.
      expect(found!.lineThickness ?? 1).toBeCloseTo(layer.lineThickness!, 6);
    }
  });

  const valid = () => JSON.parse(serializeDocumentTemplate(TEMPLATE_CATALOG[0]!));
  const fail = (mutate: (file: any) => void, fragment: string) => {
    const file = valid();
    mutate(file);
    expect(() => parseDocumentTemplate(file)).toThrow(CadIoValidationError);
    expect(() => parseDocumentTemplate(file)).toThrow(fragment);
  };

  it("recusa o que não é um template válido", () => {
    expect(() => parseDocumentTemplate("{")).toThrow("not valid JSON");
    expect(() => parseDocumentTemplate({ format: "outro" })).toThrow(DOCUMENT_TEMPLATE_FORMAT);
    fail((file) => { file.version = 99; }, "newer");
    fail((file) => { file.version = 0; }, "version");
    fail((file) => { file.template.layers[0].color = "vermelho"; }, "#rrggbb");
    fail((file) => { file.template.layers[0].lineType = "ondulada"; }, "Line type");
    fail((file) => { file.template.layers[0].lineThickness = -1; }, "positive");
    fail((file) => { file.template.layers[1].name = file.template.layers[0].name; }, "repetida");
    fail((file) => { file.template.units = "km"; }, "units");
    fail((file) => { file.template.discipline = "naval"; }, "Discipline");
    fail((file) => { file.template.dimensionStyles[0].arrowType = "estrela"; }, "arrowType");
    fail((file) => { file.template.dimensionStyles[0].textHeight = 0; }, "textHeight");
    fail((file) => { file.template.activeDimensionStyleId = "nao-existe"; }, "estilo de cota ativo");
    fail((file) => { file.template.layers = "x"; }, "layers");
    fail((file) => { file.template.name = "  "; }, "name");
  });

  it("completa o que é opcional e ignora campos desconhecidos", () => {
    const parsed = parseDocumentTemplateObject({
      id: "x",
      name: "Mínimo",
      units: "mm",
      layers: [{ name: "A", color: "#FFFFFF", extra: 1 }],
      dimensionStyles: [],
      campoNovo: true
    });

    expect(parsed).toEqual({ id: "x", name: "Mínimo", description: "", discipline: "general", standards: [], units: "mm", layers: [{ name: "A", color: "#ffffff" }], dimensionStyles: [] });
  });
});
