import { describe, expect, it } from "vitest";
import { createWebToolRegistry } from "./toolRegistry";

describe("registro de ferramentas do app", () => {
  it("todo id de ferramenta resolve para a própria ferramenta (o registro compara em minúsculas)", () => {
    const registry = createWebToolRegistry();

    for (const tool of registry.list()) {
      expect(registry.resolve(tool.id)?.id, `a ferramenta ${tool.id} não resolve pelo próprio id`).toBe(tool.id);
    }
  });

  it("as ferramentas de imagem respondem pelos apelidos da linha de comando", () => {
    const registry = createWebToolRegistry();

    for (const alias of ["insertimage", "imageattach", "imagem", "iattach"]) {
      expect(registry.resolve(alias)?.id).toBe("insertImage");
    }

    for (const alias of ["imageclip", "iclip", "recortarimagem"]) {
      expect(registry.resolve(alias)?.id).toBe("imageClip");
    }
  });
});
