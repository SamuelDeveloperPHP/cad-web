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

  it("lê e recusa a folha do template", () => {
    const base = { id: "x", name: "N", units: "mm", layers: [], dimensionStyles: [] };
    const ok = parseDocumentTemplateObject({ ...base, sheet: { format: "A2", orientation: "portrait", revisionRows: 4, fields: { EMPRESA: "Nexo" } } });

    expect(ok.sheet).toEqual({ format: "A2", orientation: "portrait", revisionRows: 4, fields: { EMPRESA: "Nexo" } });
    expect(() => parseDocumentTemplateObject({ ...base, sheet: { format: "A5", orientation: "portrait" } })).toThrow(CadIoValidationError);
    expect(() => parseDocumentTemplateObject({ ...base, sheet: { format: "A4", orientation: "diagonal" } })).toThrow(CadIoValidationError);
    expect(() => parseDocumentTemplateObject({ ...base, sheet: { format: "A4", orientation: "portrait", revisionRows: 99 } })).toThrow(CadIoValidationError);
    expect(() => parseDocumentTemplateObject({ ...base, sheet: { format: "A4", orientation: "portrait", fields: { INVENTADO: "x" } } })).toThrow(CadIoValidationError);
  });

  it("o desenho com a folha sobrevive ao DXF moderno com os atributos da legenda", () => {
    const template = TEMPLATE_CATALOG.find((candidate) => candidate.id === "abnt-eletrica")!;
    const document = createDocumentFromTemplate(template, { id: "d", sheetFields: { TITULO: "Quadro de cargas", PROJETO: "Galpão" } });
    const back = parseDxfDocument(serializeCadDocumentToDxfModern(document, { version: "R2018" }));
    const reference = back.entities.find((entity) => entity.type === "block");

    expect(back.blocks?.map((block) => block.name)).toContain("FOLHA_A1_H_R3_L2");
    expect(reference?.type === "block" && reference.attributes?.TITULO?.value).toBe("Quadro de cargas");
    expect(reference?.type === "block" && reference.attributes?.PROJETO?.value).toBe("Galpão");
  });

  it("lê e recusa as medidas de dobra da folha", () => {
    const base = { id: "x", name: "N", units: "mm", layers: [], dimensionStyles: [] };
    const sheet = { format: "A1", orientation: "landscape" };
    const ok = parseDocumentTemplateObject({ ...base, sheet: { ...sheet, fold: { vertical: 190, horizontal: 297, corner: 0 } } });

    expect(ok.sheet?.fold).toEqual({ vertical: 190, horizontal: 297, corner: 0 });
    // A4 não se dobra: a medida é aceita e descartada.
    expect(parseDocumentTemplateObject({ ...base, sheet: { format: "A4", orientation: "portrait", fold: { vertical: 185, horizontal: 297, corner: 0 } } }).sheet?.fold).toBeUndefined();
    expect(() => parseDocumentTemplateObject({ ...base, sheet: { ...sheet, fold: { vertical: 10, horizontal: 297, corner: 0 } } })).toThrow(CadIoValidationError);
    expect(() => parseDocumentTemplateObject({ ...base, sheet: { ...sheet, fold: { vertical: 185.5, horizontal: 297, corner: 0 } } })).toThrow(CadIoValidationError);
    expect(() => parseDocumentTemplateObject({ ...base, sheet: { ...sheet, fold: { vertical: 185, horizontal: 297, corner: 500 } } })).toThrow(CadIoValidationError);
    expect(() => parseDocumentTemplateObject({ ...base, sheet: { ...sheet, fold: { vertical: 185, horizontal: 297 } } })).toThrow(CadIoValidationError);
    expect(() => parseDocumentTemplateObject({ ...base, sheet: { ...sheet, fold: "sim" } })).toThrow(CadIoValidationError);
  });
});
