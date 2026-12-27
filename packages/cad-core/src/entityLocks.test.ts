import { describe, expect, it } from "vitest";
import {
  CommandHistory,
  CommandRejectedError,
  createEmptyDocument,
  createEntityLockGuard,
  findLockedViolations,
  type CadCommand,
  type CadDocument,
  type CadEntity
} from "./index";

function line(id: string, x = 0): CadEntity {
  return { id, type: "line", layerId: "layer_0", start: { x, y: 0 }, end: { x: x + 10, y: 0 } } as unknown as CadEntity;
}

function withEntities(entities: CadEntity[]): CadDocument {
  return { ...createEmptyDocument("d"), entities };
}

function moveCommand(id: string, dx: number): CadCommand {
  return {
    id: `move_${id}`,
    type: "test:move",
    description: "mover",
    execute: (doc) => ({
      ...doc,
      entities: doc.entities.map((entity) =>
        entity.id === id ? ({ ...entity, start: { x: 5 + dx, y: 0 } } as unknown as CadEntity) : entity
      )
    }),
    undo: (doc) => ({
      ...doc,
      entities: doc.entities.map((entity) => (entity.id === id ? line(id) : entity))
    })
  };
}

const eraseCommand = (id: string): CadCommand => ({
  id: `erase_${id}`,
  type: "test:erase",
  description: "apagar",
  execute: (doc) => ({ ...doc, entities: doc.entities.filter((entity) => entity.id !== id) }),
  undo: (doc) => ({ ...doc, entities: [...doc.entities, line(id)] })
});

describe("findLockedViolations", () => {
  const before = withEntities([line("a"), line("b"), line("c")]);

  it("não acusa nada sem bloqueios ou quando o documento não mudou", () => {
    expect(findLockedViolations(before, before, new Set(["a"]))).toEqual([]);
    expect(findLockedViolations(before, withEntities([line("x")]), new Set())).toEqual([]);
  });

  it("acusa a entidade bloqueada que mudou ou sumiu, e só ela", () => {
    const moved = moveCommand("a", 1).execute(before);
    expect(findLockedViolations(before, moved, new Set(["a", "b"]))).toEqual(["a"]);
    expect(findLockedViolations(before, moved, new Set(["b"]))).toEqual([]);
    const erased = eraseCommand("b").execute(before);
    expect(findLockedViolations(before, erased, new Map([["b", { by: "x" }]]))).toEqual(["b"]);
  });

  it("não acusa quando o comando só recria o objeto com o mesmo conteúdo", () => {
    const cloned = withEntities(before.entities.map((entity) => ({ ...entity }) as CadEntity));
    expect(findLockedViolations(before, cloned, new Set(["a", "b", "c"]))).toEqual([]);
  });

  it("ignora bloqueio de entidade que não existe no documento e entidades novas", () => {
    const added = withEntities([...before.entities, line("novo")]);
    expect(findLockedViolations(before, added, new Set(["fantasma", "novo"]))).toEqual([]);
  });

  it("também vigia entidades dentro de layouts", () => {
    const layoutBefore: CadDocument = {
      ...before,
      layouts: [{ id: "L1", name: "A3", paper: { widthMm: 420, heightMm: 297 }, entities: [line("p1")] } as never]
    };
    const layoutAfter: CadDocument = {
      ...layoutBefore,
      layouts: [{ ...layoutBefore.layouts![0]!, entities: [line("p1", 50)] } as never]
    };
    expect(findLockedViolations(layoutBefore, layoutAfter, new Set(["p1"]))).toEqual(["p1"]);
  });
});

describe("CommandHistory com guarda de bloqueio", () => {
  const setup = (locked: Set<string>) => {
    const history = new CommandHistory(withEntities([line("a"), line("b")]));
    history.setGuard(createEntityLockGuard(() => locked));
    return history;
  };

  it("rejeita o comando que altera entidade bloqueada e mantém documento e pilhas", () => {
    const history = setup(new Set(["a"]));
    const initial = history.currentDocument;
    expect(() => history.execute(moveCommand("a", 3))).toThrow(CommandRejectedError);
    expect(history.currentDocument).toBe(initial);
    expect(history.canUndo).toBe(false);
  });

  it("informa os ids e permite os comandos que não tocam nas bloqueadas", () => {
    const history = setup(new Set(["a"]));
    try {
      history.execute(eraseCommand("a"));
      expect.unreachable();
    } catch (error) {
      expect((error as CommandRejectedError).ids).toEqual(["a"]);
    }
    history.execute(moveCommand("b", 2));
    expect(history.canUndo).toBe(true);
  });

  it("desfazer e refazer também são vigiados e o comando volta para a pilha", () => {
    const locked = new Set<string>();
    const history = setup(locked);
    history.execute(moveCommand("a", 3));
    locked.add("a");
    expect(() => history.undo()).toThrow(CommandRejectedError);
    expect(history.canUndo).toBe(true);
    expect(history.canRedo).toBe(false);

    locked.clear();
    history.undo();
    expect(history.canRedo).toBe(true);
    locked.add("a");
    expect(() => history.redo()).toThrow(CommandRejectedError);
    expect(history.canRedo).toBe(true);
    expect(history.canUndo).toBe(false);

    locked.clear();
    history.redo();
    expect(history.canUndo).toBe(true);
  });

  it("sem guarda o histórico funciona como antes e setGuard(null) o remove", () => {
    const history = setup(new Set(["a"]));
    history.setGuard(null);
    history.execute(moveCommand("a", 1));
    expect(history.canUndo).toBe(true);
  });
});
