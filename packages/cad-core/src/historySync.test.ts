import { describe, expect, it } from "vitest";
import {
  ClearDocumentCommand,
  CommandHistory,
  CommandRejectedError,
  CreateEntityCommand,
  DeleteEntitiesCommand,
  SetActiveLayerCommand,
  applyDocumentDelta,
  createEmptyDocument,
  type CadDocument,
  type CadEntity,
  type HistoryChange
} from "./index";

function line(id: string, x = 0): CadEntity {
  return { id, type: "line", layerId: "layer_0", start: { x, y: 0 }, end: { x: x + 10, y: 0 } } as unknown as CadEntity;
}

function doc(ids: string[]): CadDocument {
  return { ...createEmptyDocument("d"), entities: ids.map((id) => line(id)) };
}

const idsOf = (document: CadDocument): string[] => document.entities.map((entity) => entity.id);

// Simula outra pessoa adicionando uma entidade ao documento.
function remoteAdds(history: CommandHistory, entity: CadEntity): void {
  history.applyExternal({ ...history.currentDocument, entities: [...history.currentDocument.entities, entity] });
}

describe("CommandHistory.subscribe", () => {
  it("avisa execute, undo, redo e replace com o delta da mudança", () => {
    const history = new CommandHistory(doc(["a"]));
    const events: HistoryChange[] = [];
    history.subscribe((change) => events.push(change));

    history.execute(new CreateEntityCommand(line("b")));
    history.undo();
    history.redo();
    history.replaceDocument(doc(["z"]));

    expect(events.map((event) => event.kind)).toEqual(["execute", "undo", "redo", "replace"]);
    // O delta de cada evento reproduz o documento posterior.
    for (const event of events) {
      expect(applyDocumentDelta(event.before, event.delta)).toEqual(event.after);
    }
    expect(events[0]!.delta.collections?.entities?.insert?.map((item) => item.id)).toEqual(["b"]);
    expect(events[1]!.delta.collections?.entities?.remove).toEqual(["b"]);
    expect(events[0]!.command).toBeInstanceOf(CreateEntityCommand);
    expect(events[3]!.command).toBeUndefined();
  });

  it("não avisa quando o comando é rejeitado pelo guarda e permite cancelar a inscrição", () => {
    const history = new CommandHistory(doc(["a"]));
    const events: HistoryChange[] = [];
    const unsubscribe = history.subscribe((change) => events.push(change));
    history.setGuard(() => ({ message: "bloqueado", ids: ["a"] }));

    expect(() => history.execute(new DeleteEntitiesCommand(["a"]))).toThrow(CommandRejectedError);
    expect(events).toHaveLength(0);

    history.setGuard(null);
    unsubscribe();
    history.execute(new CreateEntityCommand(line("b")));
    expect(events).toHaveLength(0);
  });

  it("applyExternal troca o documento sem evento e sem mexer nas pilhas", () => {
    const history = new CommandHistory(doc(["a"]));
    const events: HistoryChange[] = [];
    history.subscribe((change) => events.push(change));
    history.execute(new CreateEntityCommand(line("b")));
    remoteAdds(history, line("c"));

    expect(idsOf(history.currentDocument)).toEqual(["a", "b", "c"]);
    expect(events).toHaveLength(1);
    expect(history.canUndo).toBe(true);
  });

  it("os campos de sessão ficam fora do delta", () => {
    const history = new CommandHistory({ ...doc(["a"]), layers: [{ id: "layer_0", name: "0", color: "#fff", visible: true, locked: false, order: 0 }] });
    history.trackExternalChanges({ excludeFields: ["activeLayerId"] });
    const events: HistoryChange[] = [];
    history.subscribe((change) => events.push(change));

    history.execute(new SetActiveLayerCommand("layer_0"));

    expect(events[0]!.delta).toEqual({});
  });
});

describe("desfazer e refazer com alterações externas", () => {
  it("sem rastreio, o desfazer de retrato inteiro atropela as alterações externas (comportamento antigo)", () => {
    const history = new CommandHistory(doc(["a", "b"]));
    history.execute(new ClearDocumentCommand());
    remoteAdds(history, line("c"));
    history.undo();

    expect(idsOf(history.currentDocument)).toEqual(["a", "b"]);
  });

  it("com rastreio, o desfazer só restaura o que o comando tocou e preserva o trabalho dos outros", () => {
    const history = new CommandHistory(doc(["a", "b"]));
    history.trackExternalChanges({});
    history.execute(new ClearDocumentCommand());
    remoteAdds(history, line("c"));
    history.undo();

    expect(idsOf(history.currentDocument).sort()).toEqual(["a", "b", "c"]);

    // Refazer apaga de novo só as entidades do comando; a "c" de outra pessoa continua.
    history.redo();
    expect(idsOf(history.currentDocument)).toEqual(["c"]);
  });

  it("desfazer um comando próprio não apaga entidade criada por outra pessoa depois dele", () => {
    const history = new CommandHistory(doc([]));
    history.trackExternalChanges({});
    history.execute(new CreateEntityCommand(line("mine")));
    remoteAdds(history, line("theirs"));
    history.undo();

    expect(idsOf(history.currentDocument)).toEqual(["theirs"]);
    history.redo();
    expect(idsOf(history.currentDocument).sort()).toEqual(["mine", "theirs"]);
  });

  it("alteração externa em entidade fora da pegada do comando é preservada", () => {
    const history = new CommandHistory(doc(["a", "b"]));
    history.trackExternalChanges({});
    history.execute(new DeleteEntitiesCommand(["a"]));
    history.applyExternal({ ...history.currentDocument, entities: [line("b", 500)] });
    history.undo();

    const b = history.currentDocument.entities.find((entity) => entity.id === "b") as unknown as { start: { x: number } };
    expect(b.start.x).toBe(500);
    expect(idsOf(history.currentDocument).sort()).toEqual(["a", "b"]);
  });

  it("o guarda também vale para o desfazer com escopo", () => {
    const history = new CommandHistory(doc(["a"]));
    history.trackExternalChanges({});
    history.execute(new CreateEntityCommand(line("b")));
    remoteAdds(history, line("c"));
    history.setGuard((before, after) => (before.entities.length > after.entities.length ? { message: "não", ids: ["b"] } : null));

    expect(() => history.undo()).toThrow(CommandRejectedError);
    expect(history.canUndo).toBe(true);
    expect(idsOf(history.currentDocument)).toEqual(["a", "b", "c"]);
  });

  it("sem alterações externas o desfazer é idêntico ao do comando (mesma referência de resultado)", () => {
    const history = new CommandHistory(doc(["a"]));
    history.trackExternalChanges({});
    const original = history.currentDocument;
    history.execute(new CreateEntityCommand(line("b")));
    history.undo();

    expect(history.currentDocument.entities).toEqual(original.entities);
  });
});

describe("CommandHistory.forget", () => {
  it("tira o comando das duas pilhas sem alterar o documento", () => {
    const history = new CommandHistory(doc(["a"]));
    const first = new CreateEntityCommand(line("b"));
    const second = new CreateEntityCommand(line("c"));
    history.execute(first);
    history.execute(second);
    history.undo();

    history.forget(first);
    history.forget(second);

    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
    expect(idsOf(history.currentDocument)).toEqual(["a", "b"]);
  });

  it("ignora comando que não está nas pilhas", () => {
    const history = new CommandHistory(doc(["a"]));
    history.execute(new CreateEntityCommand(line("b")));

    history.forget(new CreateEntityCommand(line("x")));

    expect(history.canUndo).toBe(true);
  });
});
