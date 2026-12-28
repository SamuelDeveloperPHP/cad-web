import { describe, expect, it } from "vitest";
import { createEmptyDocument, createImageEntity, imageBoundingBox, imageCorners, imagePixelToWorld, mirrorEntity, rotateEntity, type CadDocument, type ImageEntity } from "@cad-web/cad-core";
import { createDxfExport, parseDxfDocumentWithReport, serializeCadDocumentToDxfModern } from "./index";

const group = (code: number, value: string | number): string => `${code}\n${value}`;

function dxf(options: { entities?: string[]; objects?: string[]; unit?: number } = {}): string {
  return [
    group(0, "SECTION"), group(2, "HEADER"), group(9, "$ACADVER"), group(1, "AC1021"), group(9, "$INSUNITS"), group(70, options.unit ?? 4), group(0, "ENDSEC"),
    group(0, "SECTION"), group(2, "TABLES"), group(0, "TABLE"), group(2, "LAYER"), group(70, 1),
    group(0, "LAYER"), group(2, "0"), group(70, 0), group(62, 7), group(6, "CONTINUOUS"), group(0, "ENDTAB"), group(0, "ENDSEC"),
    group(0, "SECTION"), group(2, "ENTITIES"), ...(options.entities ?? []), group(0, "ENDSEC"),
    group(0, "SECTION"), group(2, "OBJECTS"), ...(options.objects ?? []), group(0, "ENDSEC"),
    group(0, "EOF")
  ].join("\n") + "\n";
}

const imageDef = (handle: string, path: string, width = 0, height = 0): string =>
  [group(0, "IMAGEDEF"), group(5, handle), group(1, path), ...(width > 0 ? [group(10, width), group(20, height)] : []), group(280, 1), group(281, 0)].join("\n");

// Imagem de 200 × 100 px; um pixel mede 2 unidades; canto inferior esquerdo em (10, 20).
const imageEntity = (extra: string[] = [], handle = "A1"): string =>
  [
    group(0, "IMAGE"), group(5, "E1"), group(8, "0"), group(100, "AcDbRasterImage"), group(90, 0),
    group(10, 10), group(20, 20), group(30, 0),
    group(11, 2), group(21, 0), group(31, 0),
    group(12, 0), group(22, 2), group(32, 0),
    group(13, 200), group(23, 100),
    group(340, handle), group(70, 7), group(280, 0), group(281, 50), group(282, 50), group(283, 0),
    ...extra
  ].join("\n");

const imageOf = (document: ReturnType<typeof parseDxfDocumentWithReport>["document"]): ImageEntity => document.entities.find((entity): entity is ImageEntity => entity.type === "image")!;
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe("importação de IMAGE e IMAGEDEF", () => {
  it("lê o quadro com Y invertido: o canto inferior esquerdo do DXF fica abaixo da imagem no desenho", () => {
    const { document, report } = parseDxfDocumentWithReport(dxf({ entities: [imageEntity()], objects: [imageDef("A1", "C:\\obra\\Planta 1.JPG", 200, 100)] }));
    const image = imageOf(document);
    const [topLeft, topRight, bottomRight, bottomLeft] = imageCorners(image);

    near(bottomLeft, { x: 10, y: -20 });
    near(bottomRight, { x: 410, y: -20 });
    near(topLeft, { x: 10, y: -220 });
    near(topRight, { x: 410, y: -220 });
    near(imagePixelToWorld(image, { x: 100, y: 50 }), { x: 210, y: -120 });
    expect(image.width).toBe(200);
    expect(image.height).toBe(100);
    expect(document.images).toEqual([{ id: "dxf_img_1", name: "Planta 1.JPG", path: "C:\\obra\\Planta 1.JPG", width: 200, height: 100 }]);
    expect(report.images).toBe(1);
  });

  it("aplica a unidade do arquivo (metros → milímetros)", () => {
    const { document } = parseDxfDocumentWithReport(dxf({ unit: 6, entities: [imageEntity()], objects: [imageDef("A1", "x.png")] }));

    near(imageCorners(imageOf(document))[3], { x: 10_000, y: -20_000 });
    expect(imageBoundingBox(imageOf(document)).maxX).toBeCloseTo(410_000, 6);
  });

  it("imagem girada 90° (U aponta para cima) mantém o sentido de leitura", () => {
    // U = (0, 2) e V = (-2, 0): a imagem inteira girada no sentido anti-horário.
    const rotated = imageEntity().replace(group(11, 2) + "\n" + group(21, 0), group(11, 0) + "\n" + group(21, 2)).replace(group(12, 0) + "\n" + group(22, 2), group(12, -2) + "\n" + group(22, 0));
    const { document } = parseDxfDocumentWithReport(dxf({ entities: [rotated], objects: [imageDef("A1", "x.png")] }));
    const image = imageOf(document);

    // O canto inferior esquerdo do DXF é o pixel (0, H) da imagem.
    near(imagePixelToWorld(image, { x: 0, y: 100 }), { x: 10, y: -20 });
    // O canto inferior direito do DXF = pixel (W, H): P + W·U = (10, 20 + 400).
    near(imagePixelToWorld(image, { x: 200, y: 100 }), { x: 10, y: -420 });
  });

  it("recorte retangular e poligonal em pixels da esquerda e de cima", () => {
    const rectangle = imageEntity([group(71, 1), group(91, 2), group(14, -0.5), group(24, -0.5), group(14, 99.5), group(24, 49.5)]).replace(group(280, 0), group(280, 1));
    const rect = imageOf(parseDxfDocumentWithReport(dxf({ entities: [rectangle], objects: [imageDef("A1", "x.png")] })).document);

    expect(rect.clip).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]);

    const polygon = imageEntity([group(71, 2), group(91, 4), group(14, 9.5), group(24, 9.5), group(14, 109.5), group(24, 9.5), group(14, 59.5), group(24, 79.5), group(14, 9.5), group(24, 9.5)]).replace(group(280, 0), group(280, 1));
    const poly = imageOf(parseDxfDocumentWithReport(dxf({ entities: [polygon], objects: [imageDef("A1", "x.png")] })).document);

    expect(poly.clip).toEqual([{ x: 10, y: 10 }, { x: 110, y: 10 }, { x: 60, y: 80 }]);
  });

  it("recorte que cobre o quadro inteiro, ou desligado, não vira recorte", () => {
    const full = imageEntity([group(71, 1), group(91, 2), group(14, -0.5), group(24, -0.5), group(14, 199.5), group(24, 99.5)]).replace(group(280, 0), group(280, 1));
    const off = imageEntity([group(71, 1), group(91, 2), group(14, 9.5), group(24, 9.5), group(14, 99.5), group(24, 49.5)]);

    expect(imageOf(parseDxfDocumentWithReport(dxf({ entities: [full], objects: [imageDef("A1", "x.png")] })).document).clip).toBeUndefined();
    expect(imageOf(parseDxfDocumentWithReport(dxf({ entities: [off], objects: [imageDef("A1", "x.png")] })).document).clip).toBeUndefined();
  });

  it("brilho, contraste e fade só entram quando diferem do padrão", () => {
    const adjusted = imageEntity().replace(group(281, 50), group(281, 70)).replace(group(283, 0), group(283, 30));
    const image = imageOf(parseDxfDocumentWithReport(dxf({ entities: [adjusted], objects: [imageDef("A1", "x.png")] })).document);

    expect(image.brightness).toBe(70);
    expect(image.fade).toBe(30);
    expect(image.contrast).toBeUndefined();
  });

  it("duas imagens do mesmo arquivo (ou do mesmo caminho em dois IMAGEDEF) dividem a definição", () => {
    const second = imageEntity([], "A2").replace(group(5, "E1"), group(5, "E2"));
    const { document } = parseDxfDocumentWithReport(dxf({ entities: [imageEntity(), second], objects: [imageDef("A1", "C:\\a\\X.png"), imageDef("A2", "c:\\a\\x.PNG")] }));

    expect(document.images).toHaveLength(1);
    expect(document.entities.filter((entity) => entity.type === "image").map((entity) => (entity as ImageEntity).imageId)).toEqual(["dxf_img_1", "dxf_img_1"]);
  });

  it("IMAGEDEF sem uso não vira definição; IMAGE sem IMAGEDEF é ignorada e contada", () => {
    const { document, report } = parseDxfDocumentWithReport(dxf({ entities: [imageEntity([], "ZZ")], objects: [imageDef("A1", "x.png")] }));

    expect(document.images).toBeUndefined();
    expect(document.entities).toHaveLength(0);
    expect(report.skipped["IMAGE (sem o arquivo de imagem)"]).toBe(1);
  });

  it("quadro degenerado é ignorado", () => {
    const flat = imageEntity().replace(group(12, 0) + "\n" + group(22, 2), group(12, 0) + "\n" + group(22, 0));
    const { document, report } = parseDxfDocumentWithReport(dxf({ entities: [flat], objects: [imageDef("A1", "x.png")] }));

    expect(document.entities).toHaveLength(0);
    expect(report.skipped["IMAGE (quadro inválido)"]).toBe(1);
  });
});

describe("exportação de IMAGE e IMAGEDEF (R2000/R2018)", () => {
  const definition = { id: "img_1", name: "Planta 1.png", path: "C:\\obra\\Planta 1.png", hash: "ab".repeat(32), format: "png" as const, bytes: 10, width: 200, height: 100 };
  const base = createImageEntity({ id: "e1", layerId: "layer_0", imageId: "img_1", widthPixels: 200, heightPixels: 100, insertion: { x: 10, y: 300 }, width: 400 });
  const documentWith = (image: ImageEntity, images = [definition]): CadDocument => ({ ...createEmptyDocument("doc"), images, entities: [image] });

  it("ida e volta mantém o quadro, o recorte e os ajustes (R2018 e R2000)", () => {
    const image: ImageEntity = { ...base, clip: [{ x: 20, y: 10 }, { x: 180, y: 10 }, { x: 100, y: 90 }], brightness: 60, contrast: 40, fade: 25 };

    for (const version of ["R2018", "R2000"] as const) {
      const text = serializeCadDocumentToDxfModern(documentWith(image), { version, unit: "mm" });
      const back = parseDxfDocumentWithReport(text).document;
      const result = back.entities.find((entity): entity is ImageEntity => entity.type === "image")!;

      for (const [index, corner] of imageCorners(result).entries()) {
        near(corner, imageCorners(image)[index]!);
      }

      expect(result.width).toBe(200);
      expect(result.height).toBe(100);
      expect(result.clip).toEqual(image.clip);
      expect([result.brightness, result.contrast, result.fade]).toEqual([60, 40, 25]);
      expect(back.images).toEqual([{ id: "dxf_img_1", name: "Planta 1.png", path: "Planta 1.png", width: 200, height: 100 }]);
    }
  });

  it("imagem girada e espelhada volta igual; o caminho gravado é o do arquivo ou o escolhido", () => {
    const mirrored = mirrorEntity(rotateEntity(base, { x: 0, y: 0 }, 0.4), { x: 0, y: 0 }, { x: 0, y: 1 }) as ImageEntity;
    const custom = serializeCadDocumentToDxfModern(documentWith(mirrored), { imagePath: (item) => `imagens/${item.name}` });
    const result = parseDxfDocumentWithReport(custom).document;

    for (const [index, corner] of imageCorners(result.entities[0] as ImageEntity).entries()) {
      near(corner, imageCorners(mirrored)[index]!);
    }

    expect(result.images?.[0]?.path).toBe("imagens/Planta 1.png");
  });

  it("imagem sem o arquivo grava o caminho original; recorte retangular vira dois cantos", () => {
    const rectangular: ImageEntity = { ...base, clip: [{ x: 10, y: 5 }, { x: 110, y: 5 }, { x: 110, y: 55 }, { x: 10, y: 55 }] };
    const text = serializeCadDocumentToDxfModern(documentWith(rectangular, [{ id: "img_1", name: "Planta 1.png", path: "C:\\obra\\Planta 1.png" }]));

    expect(text).toContain("C:\\obra\\Planta 1.png");
    expect(text).toMatch(/\r\n71\r\n1\r\n91\r\n2\r\n/);
    expect(parseDxfDocumentWithReport(text).document.entities[0]).toMatchObject({ clip: rectangular.clip });
  });

  it("o quadro oculto volta oculto (RASTERVARIABLES)", () => {
    const text = serializeCadDocumentToDxfModern(documentWith({ ...base, showFrame: false }));

    expect((parseDxfDocumentWithReport(text).document.entities[0] as ImageEntity).showFrame).toBe(false);
  });

  it("imagem sem definição no desenho não é gravada e entra no relatório", () => {
    // O relatório só fica completo depois de consumir os pedaços.
    const exported = createDxfExport({ ...createEmptyDocument("doc"), entities: [base] });
    void Array.from(exported.chunks);

    expect(exported.report().skipped["image (invalid geometry)"]).toBe(1);
  });
});
