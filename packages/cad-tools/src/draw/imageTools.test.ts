import { CommandHistory, createEmptyDocument, createImageEntity, imageRotation, imageSize, imageWorldToPixel, isImageEntity, type CadEntity, type CadImageDefinition, type ImageEntity } from "@cad-web/cad-core";
import { visualDegreesToWorldRadians } from "@cad-web/cad-geometry";
import { describe, expect, it } from "vitest";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import { ImageClipTool } from "./ImageClipTool";
import { InsertImageTool } from "./InsertImageTool";

const DEFINITION: CadImageDefinition = { id: "img1", name: "planta.png", hash: "h".repeat(64), format: "png", width: 200, height: 100 };

function setup(tool: CadTool, options: Readonly<{ entities?: ReadonlyArray<CadEntity>; images?: ReadonlyArray<CadImageDefinition>; selected?: ReadonlyArray<string>; unitScale?: number }> = {}) {
  const base = createEmptyDocument("doc");
  const history = new CommandHistory({ ...base, entities: options.entities ?? [], images: options.images ?? [DEFINITION] });
  const messages: string[] = [];
  const selections: string[][] = [];
  const context = {
    get document() {
      return history.currentDocument;
    },
    unitScale: options.unitScale ?? 1,
    orthoMode: false,
    viewport: { origin: { x: 0, y: 0 }, scale: 1 },
    snapService: { findSnap: () => null },
    selection: { entityIds: options.selected ?? [] },
    executeCommand: (command: Parameters<CommandHistory["execute"]>[0]) => history.execute(command),
    showMessage: (message: string) => messages.push(message),
    setPreview: () => undefined,
    clearPreview: () => undefined,
    selectEntities: (ids: ReadonlyArray<string>) => selections.push([...ids])
  } as unknown as ToolContext;

  return { history, context, messages, selections, activate: () => tool.activate(context) };
}

const click = (x: number, y: number) => ({ button: "primary", worldPoint: { x, y }, screenPoint: { x, y } }) as ToolPointerEvent;
const escape = { key: "Escape", code: "Escape", repeat: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false } as ToolKeyboardEvent;
const enter = { ...escape, key: "Enter", code: "Enter" } as ToolKeyboardEvent;

const images = (history: CommandHistory): ImageEntity[] => history.currentDocument.entities.filter(isImageEntity);

describe("InsertImageTool", () => {
  it("o segundo clique define largura e giro; um desfazer remove a imagem; a altura segue o arquivo", () => {
    const tool = new InsertImageTool();
    const finished: number[] = [];
    const { history, context, selections, activate } = setup(tool);
    tool.presetImage("img1", (placed) => finished.push(placed));
    activate();

    // O ponto de inserção já mostra a imagem acompanhando o cursor.
    expect(tool.onPointerDown(click(100, 300), context).type).toBe("preview");
    expect(tool.onPointerDown(click(300, 300), context).type).toBe("complete");

    const [image] = images(history);
    expect(imageSize(image!)).toEqual({ width: 200, height: 100 });
    expect(imageRotation(image!)).toBeCloseTo(0, 12);
    expect(image).toMatchObject({ imageId: "img1", width: 200, height: 100, layerId: history.currentDocument.activeLayerId });
    // O ponto de inserção é o canto inferior esquerdo.
    expect(imageWorldToPixel(image!, { x: 100, y: 300 })).toEqual({ x: 0, y: 100 });
    expect(selections.at(-1)).toEqual([image!.id]);
    expect(finished).toEqual([1]);

    history.undo();
    expect(images(history)).toHaveLength(0);
    // A definição já estava no desenho e fica (o app a trata à parte).
    expect(history.currentDocument.images).toHaveLength(1);
  });

  it("segundo ponto inclinado dá largura pela distância e o giro pelo ângulo", () => {
    const tool = new InsertImageTool();
    const { history, context, activate } = setup(tool);
    tool.presetImage("img1");
    activate();
    tool.onPointerDown(click(0, 0), context);
    tool.onPointerDown(click(30, 40), context);

    const [image] = images(history);
    expect(imageSize(image!).width).toBeCloseTo(50, 9);
    expect(imageRotation(image!)).toBeCloseTo(Math.atan2(40, 30), 9);
  });

  it("largura digitada usa a unidade de trabalho e r= gira no sentido do AutoCAD", () => {
    const tool = new InsertImageTool();
    const { history, context, activate } = setup(tool, { unitScale: 10 });
    tool.presetImage("img1");
    activate();
    tool.onCommandInput("5,5", context);

    expect(tool.claimsCommandInput("r=90")).toBe(true);
    expect(tool.claimsCommandInput("12")).toBe(false);
    tool.onCommandInput("r=90", context);
    expect(tool.onCommandInput("20", context).type).toBe("complete");

    const [image] = images(history);
    expect(imageSize(image!).width).toBeCloseTo(200, 9);
    expect(imageRotation(image!)).toBeCloseTo(visualDegreesToWorldRadians(90), 9);
  });

  it("Enter vazio usa o tamanho natural a 96 pixels por polegada", () => {
    const tool = new InsertImageTool();
    const { history, context, activate } = setup(tool);
    tool.presetImage("img1");
    activate();
    tool.onPointerDown(click(0, 0), context);
    tool.onCommandInput("", context);

    expect(imageSize(images(history)[0]!).width).toBeCloseTo((200 * 25.4) / 96, 9);
  });

  it("segundo clique em cima do primeiro também vale o tamanho natural", () => {
    const tool = new InsertImageTool();
    const { history, context, activate } = setup(tool);
    tool.presetImage("img1");
    activate();
    tool.onPointerDown(click(10, 10), context);
    tool.onPointerDown(click(10, 10), context);

    expect(imageSize(images(history)[0]!).width).toBeCloseTo((200 * 25.4) / 96, 9);
  });

  it("Esc volta ao ponto e depois encerra, avisando que nada foi inserido", () => {
    const tool = new InsertImageTool();
    const finished: number[] = [];
    const { history, context, activate } = setup(tool);
    tool.presetImage("img1", (placed) => finished.push(placed));
    activate();
    tool.onPointerDown(click(0, 0), context);

    expect(tool.onKeyDown(escape, context).type).toBe("none");
    expect(finished).toEqual([]);
    expect(tool.onKeyDown(escape, context).type).toBe("cancel");
    expect(finished).toEqual([0]);
    expect(images(history)).toHaveLength(0);
  });

  it("sair da ferramenta sem inserir avisa uma só vez", () => {
    const tool = new InsertImageTool();
    const finished: number[] = [];
    const { context, activate } = setup(tool);
    tool.presetImage("img1", (placed) => finished.push(placed));
    activate();
    tool.deactivate(context);
    tool.deactivate(context);

    expect(finished).toEqual([0]);
  });

  it("sem arquivo escolhido ou sem o tamanho do bitmap a ferramenta recusa", () => {
    const withoutPreset = new InsertImageTool();
    const first = setup(withoutPreset);
    first.activate();
    expect(withoutPreset.onPointerDown(click(0, 0), first.context).type).toBe("none");
    expect(withoutPreset.onCommandInput("10", first.context).type).toBe("error");

    const withoutSize = new InsertImageTool();
    const second = setup(withoutSize, { images: [{ id: "img1", name: "a.png", hash: "h".repeat(64), format: "png" }] });
    withoutSize.presetImage("img1");
    second.activate();
    expect(withoutSize.onPointerDown(click(0, 0), second.context).type).toBe("none");
    expect(images(second.history)).toHaveLength(0);
  });

  it("largura zero ou texto inválido não cria nada", () => {
    const tool = new InsertImageTool();
    const { history, context, activate } = setup(tool);
    tool.presetImage("img1");
    activate();
    tool.onPointerDown(click(0, 0), context);

    expect(tool.onCommandInput("abc", context).type).toBe("error");
    expect(tool.onCommandInput("0", context).type).toBe("error");
    expect(images(history)).toHaveLength(0);
  });
});

// Imagem de 200 × 100 pixels com um pixel por unidade, canto superior esquerdo em (0,0).
const flat = createImageEntity({ id: "im", layerId: "layer_0", imageId: "img1", widthPixels: 200, heightPixels: 100, insertion: { x: 0, y: 100 }, width: 200 });

describe("ImageClipTool", () => {
  it("recorte retangular por dois cantos, no desenho de uma só vez", () => {
    const tool = new ImageClipTool();
    const { history, context, activate } = setup(tool, { entities: [flat], selected: ["im"] });
    activate();

    expect(tool.onPointerDown(click(20, 10), context).type).toBe("none");
    expect(tool.onPointerDown(click(120, 60), context).type).toBe("complete");

    expect(images(history)[0]!.clip).toEqual([{ x: 20, y: 10 }, { x: 120, y: 10 }, { x: 120, y: 60 }, { x: 20, y: 60 }]);
    history.undo();
    expect(images(history)[0]!.clip).toBeUndefined();
  });

  it("o retângulo acompanha os eixos da imagem girada", () => {
    const rotated = createImageEntity({ id: "im", layerId: "layer_0", imageId: "img1", widthPixels: 200, heightPixels: 100, insertion: { x: 0, y: 0 }, width: 200, rotation: Math.PI / 2 });
    const tool = new ImageClipTool();
    const { history, context, activate } = setup(tool, { entities: [rotated], selected: ["im"] });
    activate();

    // Girada em 90°, a imagem cobre x de 0 a 100 e y de 0 a 200. Dois pontos dentro dela: o recorte é um retângulo
    // alinhado em pixels (aqui, de (40,20) a (150,70)).
    const a = { x: 80, y: 40 };
    const b = { x: 30, y: 150 };
    tool.onPointerDown(click(a.x, a.y), context);
    tool.onPointerDown(click(b.x, b.y), context);

    const clip = images(history)[0]!.clip!;
    const pa = imageWorldToPixel(rotated, a)!;
    const pb = imageWorldToPixel(rotated, b)!;

    expect([pa.x, pa.y, pb.x, pb.y].map((value) => Math.round(value * 1e6) / 1e6)).toEqual([40, 20, 150, 70]);
    expect(clip).toHaveLength(4);
    expect(Math.min(...clip.map((point) => point.x))).toBeCloseTo(Math.min(pa.x, pb.x), 9);
    expect(Math.max(...clip.map((point) => point.x))).toBeCloseTo(Math.max(pa.x, pb.x), 9);
    expect(Math.min(...clip.map((point) => point.y))).toBeCloseTo(Math.min(pa.y, pb.y), 9);
    expect(Math.max(...clip.map((point) => point.y))).toBeCloseTo(Math.max(pa.y, pb.y), 9);
  });

  it("contorno que passa da moldura é cortado por ela", () => {
    const tool = new ImageClipTool();
    const { history, context, activate } = setup(tool, { entities: [flat], selected: ["im"] });
    activate();
    tool.onPointerDown(click(-50, -50), context);
    tool.onPointerDown(click(100, 50), context);

    const clip = images(history)[0]!.clip!;
    expect(Math.min(...clip.map((point) => point.x))).toBe(0);
    expect(Math.max(...clip.map((point) => point.x))).toBe(100);
    expect(Math.max(...clip.map((point) => point.y))).toBe(50);
  });

  it("contorno totalmente fora da imagem é recusado", () => {
    const tool = new ImageClipTool();
    const { history, context, activate } = setup(tool, { entities: [flat], selected: ["im"] });
    activate();
    tool.onPointerDown(click(500, 500), context);

    expect(tool.onPointerDown(click(600, 600), context).type).toBe("error");
    expect(images(history)[0]!.clip).toBeUndefined();
  });

  it("recorte poligonal pelos vértices, fechado com C; contorno cruzado é recusado", () => {
    const tool = new ImageClipTool();
    const { history, context, activate } = setup(tool, { entities: [flat], selected: ["im"] });
    activate();

    expect(tool.claimsCommandInput("p")).toBe(true);
    tool.onCommandInput("p", context);
    expect(tool.claimsCommandInput("c")).toBe(true);
    expect(tool.onCommandInput("c", context).type).toBe("error");
    tool.onPointerDown(click(10, 10), context);
    tool.onPointerDown(click(100, 90), context);
    tool.onPointerDown(click(100, 10), context);
    tool.onPointerDown(click(10, 90), context);
    expect(tool.onCommandInput("c", context).type).toBe("error");
    expect(images(history)[0]!.clip).toBeUndefined();

    tool.onKeyDown(escape, context);
    tool.onCommandInput("p", context);
    tool.onPointerDown(click(10, 10), context);
    tool.onPointerDown(click(100, 10), context);
    tool.onPointerDown(click(55, 80), context);
    expect(tool.onKeyDown(enter, context).type).toBe("complete");
    expect(images(history)[0]!.clip).toEqual([{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 55, y: 80 }]);
  });

  it("recorte por objeto usa a polilinha fechada clicada", () => {
    const outline: CadEntity = { id: "poly", type: "polyline", layerId: "layer_0", closed: true, points: [{ x: 30, y: 20 }, { x: 90, y: 20 }, { x: 90, y: 70 }, { x: 30, y: 70 }] };
    const tool = new ImageClipTool();
    const { history, context, activate } = setup(tool, { entities: [flat, outline], selected: ["im"] });
    activate();
    tool.onCommandInput("o", context);

    expect(tool.onPointerDown(click(60, 20), context).type).toBe("complete");
    expect(images(history)[0]!.clip).toEqual([{ x: 30, y: 20 }, { x: 90, y: 20 }, { x: 90, y: 70 }, { x: 30, y: 70 }]);
  });

  it("excluir remove o recorte (e desfazer o devolve); sem recorte avisa", () => {
    const clipped: ImageEntity = { ...flat, clip: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }] };
    const tool = new ImageClipTool();
    const { history, context, activate } = setup(tool, { entities: [clipped], selected: ["im"] });
    activate();

    expect(tool.onCommandInput("e", context).type).toBe("complete");
    expect(images(history)[0]!.clip).toBeUndefined();
    expect("clip" in images(history)[0]!).toBe(false);
    history.undo();
    expect(images(history)[0]!.clip).toHaveLength(3);

    const again = new ImageClipTool();
    const second = setup(again, { entities: [flat], selected: ["im"] });
    second.activate();
    expect(again.onCommandInput("e", second.context).type).toBe("error");
  });

  it("sem imagem selecionada pede para clicar nela e só aceita imagens", () => {
    const text: CadEntity = { id: "t", type: "text", layerId: "layer_0", position: { x: 300, y: 300 }, content: "x", height: 10 };
    const tool = new ImageClipTool();
    const { context, messages, activate } = setup(tool, { entities: [flat, text] });
    activate();

    expect(messages.at(-1)).toContain("Selecione a imagem");
    expect(tool.onPointerDown(click(300, 300), context).type).toBe("error");
    expect(tool.onPointerDown(click(0, 50), context).type).toBe("none");
    expect(messages.at(-1)).toContain("primeiro canto");
  });

  it("Esc descarta o contorno em andamento e depois encerra", () => {
    const tool = new ImageClipTool();
    const { context, activate } = setup(tool, { entities: [flat], selected: ["im"] });
    activate();
    tool.onPointerDown(click(10, 10), context);

    expect(tool.onKeyDown(escape, context).type).toBe("none");
    expect(tool.onKeyDown(escape, context).type).toBe("cancel");
  });
});

