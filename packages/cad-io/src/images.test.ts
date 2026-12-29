import { describe, expect, it } from "vitest";
import { InsertImageCommand, createEmptyDocument, createImageEntity, diffDocumentDelta, type CadDocument, type CadImageDefinition, type ImageEntity } from "@cad-web/cad-core";
import { CadIoValidationError, checkLiveDelta, parseCadDocument, parseSvgDocument, serializeCadDocument, serializeCadDocumentToSvg, serializeLayoutToSvg } from "./index";

const HASH = "ab".repeat(32);
const definition: CadImageDefinition = { id: "img_1", name: "planta.png", path: "C:\\obra\\planta.png", hash: HASH, format: "png", bytes: 10, width: 200, height: 100 };
const entity = (): ImageEntity => ({
  ...createImageEntity({ id: "e1", layerId: "layer_0", imageId: "img_1", widthPixels: 200, heightPixels: 100, insertion: { x: 10, y: 300 }, width: 400 }),
  clip: [{ x: 20, y: 10 }, { x: 180, y: 10 }, { x: 100, y: 90 }],
  brightness: 60,
  contrast: 40,
  fade: 25,
  showFrame: false
});

function documentWithImage(withFile = true): CadDocument {
  const base = createEmptyDocument("doc");
  return new InsertImageCommand(entity(), withFile ? definition : { id: "img_1", name: "planta.png" }).execute(base);
}

describe("JSON com imagens", () => {
  it("ida e volta preserva a entidade e a definição", () => {
    const parsed = parseCadDocument(serializeCadDocument(documentWithImage()));

    expect(parsed.images).toEqual([definition]);
    expect(parsed.entities.find((item) => item.type === "image")).toEqual(entity());
  });

  it("documento sem imagens não leva o campo", () => {
    expect(serializeCadDocument(createEmptyDocument("doc"))).not.toContain('"images"');
  });

  it("recusa quadro degenerado, ajuste fora de 0–100, hash inválido e recorte curto", () => {
    const bad = (change: (document: Record<string, any>) => void) => {
      const document = JSON.parse(serializeCadDocument(documentWithImage()));
      change(document);
      return () => parseCadDocument(JSON.stringify(document));
    };
    const image = (document: Record<string, any>) => document.entities.find((item: any) => item.type === "image");

    expect(bad((document) => { image(document).u = { x: 1, y: 1 }; image(document).v = { x: 2, y: 2 }; })).toThrow(CadIoValidationError);
    expect(bad((document) => { image(document).fade = 120; })).toThrow(CadIoValidationError);
    expect(bad((document) => { image(document).brightness = -1; })).toThrow(CadIoValidationError);
    expect(bad((document) => { image(document).clip = [{ x: 0, y: 0 }, { x: 1, y: 1 }]; })).toThrow(CadIoValidationError);
    expect(bad((document) => { image(document).width = 0; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.images[0].hash = "xyz"; })).toThrow(CadIoValidationError);
    expect(bad((document) => { delete document.images[0].format; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.images.push({ ...document.images[0] }); })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.images = {}; })).toThrow(CadIoValidationError);
  });

  it("aceita definição sem arquivo (faltando)", () => {
    const parsed = parseCadDocument(serializeCadDocument(documentWithImage(false)));

    expect(parsed.images).toEqual([{ id: "img_1", name: "planta.png" }]);
  });
});

describe("canal ao vivo", () => {
  it("aceita a definição e a imagem e descarta as inválidas", () => {
    const before = createEmptyDocument("doc");
    const after = documentWithImage();
    const delta = diffDocumentDelta(before, after);

    expect(checkLiveDelta(delta).rejected).toBe(0);

    const broken = JSON.parse(JSON.stringify(delta));
    broken.collections.images.insert[0].hash = "nao-e-hash";
    broken.collections.entities.insert[0].fade = 500;

    expect(checkLiveDelta(broken).rejected).toBe(2);
  });
});

describe("SVG com imagens", () => {
  const source = (item: CadImageDefinition) => (item.hash === HASH ? "data:image/png;base64,AAAA" : undefined);

  it("com o arquivo: <image> com matriz, recorte, opacidade e filtro", () => {
    const svg = serializeCadDocumentToSvg(documentWithImage(), { imageSource: source });

    expect(svg).toContain('<image href="data:image/png;base64,AAAA"');
    expect(svg).toContain("<clipPath");
    expect(svg).toContain('opacity="0.75"');
    expect(svg).toContain("filter:brightness(1.2) contrast(0.8)");
    expect(svg).toMatch(/transform="matrix\(2 0 0 2 10 100\)"/);
  });

  it("sem o arquivo: moldura, diagonais e o nome", () => {
    const svg = serializeCadDocumentToSvg(documentWithImage(), { imageSource: () => undefined });

    expect(svg).not.toContain("<image");
    expect(svg).toContain('data-image-missing="true"');
    expect(svg).toContain("<title>planta.png</title>");
    expect(svg.match(/<line /g)).toHaveLength(2);
  });

  it("a caixa do SVG envolve a imagem", () => {
    const svg = serializeCadDocumentToSvg(documentWithImage(), { imageSource: source, padding: 0 });
    const viewBox = /viewBox="([^"]+)"/.exec(svg)![1]!.split(" ").map(Number);

    // Com recorte, a caixa é a do recorte: 10 + 20 px × 2 = 50.
    expect(viewBox[0]).toBeCloseTo(50, 3);
  });

  it("ida e volta pelo SVG preserva a imagem e a definição (sem os pixels)", () => {
    const parsed = parseSvgDocument(serializeCadDocumentToSvg(documentWithImage(), { imageSource: source }));

    expect(parsed.images).toEqual([definition]);
    expect(parsed.entities.find((item) => item.type === "image")).toEqual(entity());
  });

  it("o SVG do layout também leva a imagem", () => {
    const document: CadDocument = {
      ...documentWithImage(),
      entities: [],
      layouts: [{ id: "lay", name: "A4", paper: { widthMm: 297, heightMm: 210 }, entities: [{ ...entity(), id: "p1" }] }]
    };

    expect(serializeLayoutToSvg(document, "lay", { imageSource: source })).toContain("<image");
  });
});
