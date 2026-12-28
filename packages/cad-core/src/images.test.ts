import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  InsertImageCommand,
  PurgeUnusedImagesCommand,
  UpsertImageDefinitionsCommand,
  applyDocumentDelta,
  applyImageAdjustments,
  collectImageEntities,
  createEmptyDocument,
  createImageEntity,
  detectImageFormat,
  diffDocumentDelta,
  diffDocuments,
  entityBoundingBox,
  imageBoundingBox,
  imageCorners,
  imageFileName,
  imageHashesInUse,
  imageIsMirrored,
  imageNameKey,
  imageOutline,
  imagePixelToWorld,
  imageRotation,
  imageInsertionPoint,
  imageSize,
  imageWorldToPixel,
  listImageUsage,
  mergeDocuments,
  mirrorEntity,
  moveEntity,
  resizeImageWidth,
  rotateEntity,
  rotateImageAboutInsertion,
  scaleEntity,
  stretchEntity,
  transformEntityByMatrix,
  type CadDocument,
  type CadImageDefinition,
  type ImageEntity
} from "./index";

const definition: CadImageDefinition = { id: "img_1", name: "planta.png", path: "C:\\obra\\planta.png" };
const stored: CadImageDefinition = { ...definition, hash: "a".repeat(64), format: "png", bytes: 1234, width: 200, height: 100 };

// Imagem de 200 × 100 pixels com 400 unidades de largura (2 unidades por pixel), canto inferior esquerdo em (10, 300).
const image = (): ImageEntity => createImageEntity({ id: "e1", layerId: "layer_default", imageId: "img_1", widthPixels: 200, heightPixels: 100, insertion: { x: 10, y: 300 }, width: 400 });

const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe("formato do arquivo de imagem", () => {
  it("reconhece pela assinatura, não pela extensão", () => {
    expect(detectImageFormat(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe("jpeg");
    expect(detectImageFormat(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("png");
    expect(detectImageFormat(new TextEncoder().encode("GIF89a...."))).toBe("gif");
    expect(detectImageFormat(Uint8Array.from([0x42, 0x4d, ...new Array(12).fill(0), 40, 0, 0, 0, ...new Array(8).fill(0)]))).toBe("bmp");
    expect(detectImageFormat(Uint8Array.from([0x42, 0x4d, 0, 0]))).toBeNull(); // só "BM" não basta
    expect(detectImageFormat(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
    expect(detectImageFormat(Uint8Array.from([0x49, 0x49, 0x2a, 0x00]))).toBeNull(); // TIFF
    expect(detectImageFormat(new Uint8Array())).toBeNull();
  });

  it("concorda com os vetores compartilhados com a API", () => {
    const vectors = JSON.parse(readFileSync(new URL("../test-vectors/image-signatures.json", import.meta.url), "utf8")) as { cases: Array<{ name: string; hex: string; format: string | null }> };

    for (const item of vectors.cases) {
      const bytes = Uint8Array.from((item.hex.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16)));
      expect(detectImageFormat(bytes), item.name).toBe(item.format);
    }
  });

  it("nome do arquivo de um caminho do Windows ou do Unix, sem diferenciar caixa na chave", () => {
    expect(imageFileName("C:\\Users\\obra\\Foto 1.JPG")).toBe("Foto 1.JPG");
    expect(imageFileName("/home/x/foto.png")).toBe("foto.png");
    expect(imageNameKey("C:\\a\\Foto 1.JPG")).toBe("foto 1.jpg");
  });
});

describe("geometria da imagem", () => {
  it("o ponto de inserção é o canto inferior esquerdo e a imagem fica acima dele (Y para baixo)", () => {
    const [topLeft, topRight, bottomRight, bottomLeft] = imageCorners(image());

    near(bottomLeft, { x: 10, y: 300 });
    near(bottomRight, { x: 410, y: 300 });
    near(topLeft, { x: 10, y: 100 });
    near(topRight, { x: 410, y: 100 });
    expect(imageSize(image())).toEqual({ width: 400, height: 200 });
    expect(imageRotation(image())).toBeCloseTo(0, 9);
    expect(imageIsMirrored(image())).toBe(false);
  });

  it("converte pixel ↔ desenho nos dois sentidos", () => {
    const entity = image();

    near(imagePixelToWorld(entity, { x: 0, y: 0 }), { x: 10, y: 100 });
    near(imagePixelToWorld(entity, { x: 200, y: 100 }), { x: 410, y: 300 });
    near(imageWorldToPixel(entity, { x: 210, y: 200 })!, { x: 100, y: 50 });
    expect(imageWorldToPixel({ ...entity, u: { x: 0, y: 0 } }, { x: 1, y: 1 })).toBeNull();
  });

  it("girada, a caixa envolve o quadro girado", () => {
    const rotated = createImageEntity({ id: "e", layerId: "l", imageId: "i", widthPixels: 100, heightPixels: 100, insertion: { x: 0, y: 0 }, width: 100, rotation: Math.PI / 2 });
    const box = imageBoundingBox(rotated);

    expect(imageRotation(rotated)).toBeCloseTo(Math.PI / 2, 9);
    expect(box.maxX - box.minX).toBeCloseTo(100, 6);
    expect(box.maxY - box.minY).toBeCloseTo(100, 6);
  });

  it("com recorte, o contorno e a caixa são os do recorte", () => {
    const clipped: ImageEntity = { ...image(), clip: [{ x: 50, y: 25 }, { x: 150, y: 25 }, { x: 100, y: 75 }] };
    const box = entityBoundingBox(clipped);

    expect(imageOutline(clipped)).toHaveLength(3);
    expect(box.minX).toBeCloseTo(110, 6);
    expect(box.maxX).toBeCloseTo(310, 6);
    expect(box.minY).toBeCloseTo(150, 6);
    expect(box.maxY).toBeCloseTo(250, 6);
  });
});

describe("transformações da imagem", () => {
  it("move", () => {
    const moved = moveEntity(image(), { x: 5, y: -5 }) as ImageEntity;

    near(imageCorners(moved)[3], { x: 15, y: 295 });
    expect(moved.u).toEqual(image().u);
  });

  it("gira em torno de um pivô e acumula a rotação", () => {
    const rotated = rotateEntity(image(), { x: 10, y: 300 }, Math.PI / 2) as ImageEntity;

    near(imageCorners(rotated)[3], { x: 10, y: 300 });
    expect(imageRotation(rotated)).toBeCloseTo(Math.PI / 2, 9);
    expect(imageSize(rotated).width).toBeCloseTo(400, 6);
    expect(imageIsMirrored(rotated)).toBe(false);
  });

  it("escala em torno de um pivô", () => {
    const scaled = scaleEntity(image(), { x: 10, y: 300 }, 0.5) as ImageEntity;

    near(imageCorners(scaled)[3], { x: 10, y: 300 });
    expect(imageSize(scaled)).toEqual({ width: 200, height: 100 });
  });

  it("espelha de verdade: o determinante muda de sinal e o quadro cai do outro lado do eixo", () => {
    const mirrored = mirrorEntity(image(), { x: 0, y: 0 }, { x: 0, y: 1 }) as ImageEntity;

    expect(imageIsMirrored(mirrored)).toBe(true);
    const box = imageBoundingBox(mirrored);
    expect(box.minX).toBeCloseTo(-410, 6);
    expect(box.maxX).toBeCloseTo(-10, 6);
    expect(imageSize(mirrored)).toEqual({ width: 400, height: 200 });
  });

  it("o Stretch só move a imagem com os quatro cantos dentro da janela", () => {
    const all = { minX: 0, minY: 0, maxX: 500, maxY: 400 };
    const half = { minX: 0, minY: 0, maxX: 200, maxY: 400 };

    expect(imageCorners(stretchEntity(image(), all, { x: 7, y: 0 }) as ImageEntity)[3].x).toBeCloseTo(17, 9);
    expect(imageCorners(stretchEntity(image(), half, { x: 7, y: 0 }) as ImageEntity)[3].x).toBeCloseTo(10, 9);
  });

  it("matriz afim qualquer (bloco com escala não uniforme) mantém o quadro, deformado", () => {
    const sheared = transformEntityByMatrix(image(), { a: 2, b: 0, c: 0.5, d: 1, e: 0, f: 0 }) as ImageEntity;

    expect(sheared.type).toBe("image");
    near(imageCorners(sheared)[0], { x: 2 * 10 + 0.5 * 100, y: 100 });
  });
});

describe("definições e comandos", () => {
  const base = (): CadDocument => createEmptyDocument("doc");

  it("inserir cria a definição e a entidade com um desfazer", () => {
    const command = new InsertImageCommand(image(), definition);
    const after = command.execute(base());

    expect(after.entities).toHaveLength(1);
    expect(after.images).toEqual([definition]);
    const undone = command.undo(after);
    expect(undone.entities).toHaveLength(0);
    expect(undone.images).toBeUndefined();
  });

  it("inserir de novo o mesmo arquivo reaproveita a definição", () => {
    const first = new InsertImageCommand(image(), stored).execute(base());
    const second = new InsertImageCommand({ ...image(), id: "e2" }).execute(first);

    expect(second.images).toEqual([stored]);
    expect(collectImageEntities(second)).toHaveLength(2);
  });

  it("fornecer o arquivo que faltava troca a definição e o desfazer a devolve", () => {
    const missing = new InsertImageCommand(image(), definition).execute(base());
    const command = new UpsertImageDefinitionsCommand([stored]);
    const linked = command.execute(missing);

    expect(linked.images).toEqual([stored]);
    expect(command.undo(linked).images).toEqual([definition]);
  });

  it("lista o uso, o que falta e os hashes em uso", () => {
    let document = new InsertImageCommand(image(), definition).execute(base());
    document = new InsertImageCommand({ ...image(), id: "e2", imageId: "img_sem_definicao" }).execute(document);

    const usage = listImageUsage(document);
    expect(usage.find((item) => item.definition.id === "img_1")).toMatchObject({ uses: 1, missing: true });
    expect(usage.find((item) => item.definition.id === "img_sem_definicao")).toMatchObject({ uses: 1, missing: true });
    expect(imageHashesInUse(document)).toEqual([]);
    expect(imageHashesInUse(new UpsertImageDefinitionsCommand([stored]).execute(document))).toEqual(["a".repeat(64)]);
  });

  it("limpar remove só as definições sem uso e o desfazer as devolve", () => {
    const document = new UpsertImageDefinitionsCommand([stored, { id: "img_2", name: "x.jpg" }]).execute(new InsertImageCommand(image()).execute(base()));
    const purge = new PurgeUnusedImagesCommand();
    const cleaned = purge.execute(document);

    expect(cleaned.images?.map((item) => item.id)).toEqual(["img_1"]);
    expect(purge.undo(cleaned).images).toHaveLength(2);
  });

  it("imagens de um layout também contam como uso", () => {
    const withLayout: CadDocument = { ...base(), images: [stored], layouts: [{ id: "lay", name: "A1", paper: { widthMm: 841, heightMm: 594 }, entities: [image()] }] };

    expect(collectImageEntities(withLayout)).toHaveLength(1);
    expect(new PurgeUnusedImagesCommand().execute(withLayout).images).toHaveLength(1);
  });
});

describe("imagens dentro de blocos e ajustes de pixels", () => {
  it("imagem dentro de uma definição de bloco também conta como uso e não é descartada", () => {
    const withBlock: CadDocument = { ...createEmptyDocument("doc"), images: [stored], blocks: [{ name: "SELO", basePoint: { x: 0, y: 0 }, entities: [image()] }] };

    expect(collectImageEntities(withBlock)).toHaveLength(1);
    expect(imageHashesInUse(withBlock)).toEqual([stored.hash]);
    expect(new PurgeUnusedImagesCommand().execute(withBlock).images).toHaveLength(1);
  });

  it("brilho e contraste agem nos canais de cor e não no alfa", () => {
    const pixels = Uint8ClampedArray.from([0, 128, 255, 200, 100, 100, 100, 50]);
    applyImageAdjustments(pixels, 1, 1);
    expect(Array.from(pixels)).toEqual([0, 128, 255, 200, 100, 100, 100, 50]);

    // Dobra o brilho: 100 → 200 e 255 satura; o alfa fica.
    applyImageAdjustments(pixels, 2, 1);
    expect(Array.from(pixels)).toEqual([0, 255, 255, 200, 200, 200, 200, 50]);

    // Contraste zero leva tudo ao cinza médio.
    const flat = Uint8ClampedArray.from([0, 255, 10, 255]);
    applyImageAdjustments(flat, 1, 0);
    expect(Array.from(flat)).toEqual([128, 128, 128, 255]);
  });
});

describe("sincronização, comparação e mesclagem", () => {
  const withImage = (definitionToUse: CadImageDefinition): CadDocument => new InsertImageCommand(image(), definitionToUse).execute(createEmptyDocument("doc"));

  it("o delta leva a definição e a imagem (só a referência, nunca os pixels)", () => {
    const before = createEmptyDocument("doc");
    const after = withImage(stored);
    const delta = diffDocumentDelta(before, after);

    expect(delta.collections?.images?.insert?.map((item) => (item as { id: string }).id)).toEqual(["img_1"]);
    expect(applyDocumentDelta(before, delta).images).toEqual([stored]);
  });

  it("fornecer o arquivo é uma alteração da definição", () => {
    const delta = diffDocumentDelta(withImage(definition), withImage(stored));

    expect(Object.keys(delta.collections ?? {})).toEqual(["images"]);
    expect(delta.collections!.images!.update).toHaveLength(1);
  });

  it("diff lista as imagens adicionadas, removidas e modificadas", () => {
    const result = diffDocuments(withImage(definition), withImage(stored));

    expect(result.images.modified).toHaveLength(1);
    expect(diffDocuments(createEmptyDocument("doc"), withImage(definition)).images.added).toHaveLength(1);
  });

  it("merge junta os arquivos dos dois ramos e prefere quem tem o arquivo", () => {
    const base = createEmptyDocument("doc");
    const ours = withImage(definition);
    const theirs = new UpsertImageDefinitionsCommand([stored]).execute(withImage(definition));
    const result = mergeDocuments(base, ours, theirs);

    expect(result.conflicts).toEqual([]);
    expect(result.merged?.images).toEqual([stored]);
  });
});

describe("largura e giro em torno do ponto de inserção", () => {
  const turned = createImageEntity({ id: "i", layerId: "layer_0", imageId: "d", widthPixels: 200, heightPixels: 100, insertion: { x: 50, y: 300 }, width: 200, rotation: 0.3 });

  it("mudar a largura mantém proporção, giro e o ponto de inserção", () => {
    const resized = resizeImageWidth(turned, 500)!;

    expect(imageSize(resized).width).toBeCloseTo(500, 9);
    expect(imageSize(resized).height).toBeCloseTo(250, 9);
    expect(imageRotation(resized)).toBeCloseTo(0.3, 12);
    expect(imageInsertionPoint(resized).x).toBeCloseTo(50, 9);
    expect(imageInsertionPoint(resized).y).toBeCloseTo(300, 9);
  });

  it("recusa largura zero, negativa ou inválida", () => {
    expect(resizeImageWidth(turned, 0)).toBeNull();
    expect(resizeImageWidth(turned, -3)).toBeNull();
    expect(resizeImageWidth(turned, Number.NaN)).toBeNull();
  });

  it("girar muda só o ângulo e mantém tamanho e ponto de inserção; girar de volta devolve o quadro", () => {
    const rotated = rotateImageAboutInsertion(turned, 0.5);

    expect(imageRotation(rotated)).toBeCloseTo(0.8, 12);
    expect(imageSize(rotated).width).toBeCloseTo(200, 9);
    expect(imageSize(rotated).height).toBeCloseTo(100, 9);
    expect(imageInsertionPoint(rotated).x).toBeCloseTo(50, 9);
    expect(imageInsertionPoint(rotated).y).toBeCloseTo(300, 9);

    const back = rotateImageAboutInsertion(rotated, -0.5);
    expect(back.origin.x).toBeCloseTo(turned.origin.x, 9);
    expect(back.origin.y).toBeCloseTo(turned.origin.y, 9);
  });
});
