import { beforeEach, describe, expect, it } from "vitest";
import { createEmptyDocument, type CadXrefDefinition } from "@cad-web/cad-core";
import { serializeCadDocument } from "@cad-web/cad-io";
import { provideXrefFiles, readXrefSourceFile } from "./xrefAttach";
import { createMemoryXrefBackend, readXrefFileDocument, setXrefFileBackend } from "./xrefFiles";

const jsonFile = (name: string, id = "origem"): File =>
  new File([serializeCadDocument({ ...createEmptyDocument(id), entities: [{ id: "l", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 3, y: 4 } }] })], name, { type: "application/json" });

const group = (code: number, value: string | number): string => `${code}\n${value}`;
const dxfText = [
  group(0, "SECTION"), group(2, "ENTITIES"),
  group(0, "LINE"), group(8, "0"), group(10, 0), group(20, 0), group(30, 0), group(11, 10), group(21, 0), group(31, 0),
  group(0, "ENDSEC"), group(0, "EOF")
].join("\n") + "\n";

beforeEach(() => setXrefFileBackend(createMemoryXrefBackend()));

describe("readXrefSourceFile", () => {
  it("lê um JSON, guarda o arquivo convertido pelo hash e o desenho volta igual", async () => {
    const result = await readXrefSourceFile(jsonFile("estrutura.json"));

    expect(result.ok).toBe(true);

    if (result.ok) {
      expect(result.fileName).toBe("estrutura.json");
      expect(result.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(await readXrefFileDocument(result.hash)).toMatchObject({ entities: [{ id: "l" }] });
    }
  });

  it("lê um DXF e avisa quando ele não declara a unidade", async () => {
    const result = await readXrefSourceFile(new File([dxfText], "planta.dxf"));

    expect(result.ok).toBe(true);

    if (result.ok) {
      expect(result.document.entities).toHaveLength(1);
      expect(result.notes.some((note) => note.includes("unidade"))).toBe(true);
    }
  });

  it("recusa um arquivo inválido com uma mensagem que cita o nome", async () => {
    const result = await readXrefSourceFile(new File(["isto não é um desenho"], "lixo.json"));

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toContain("lixo.json");
  });
});

describe("provideXrefFiles", () => {
  const waiting = (id: string, fileName: string): CadXrefDefinition => ({ id, name: id.toUpperCase(), source: { kind: "file", fileName } });

  it("casa os arquivos pelo nome (sem diferenciar caixa nem pasta) e separa o que não serve", async () => {
    const definitions = [waiting("a", "Estrutura.json"), waiting("b", "hidraulica.json"), waiting("c", "ja-tem.json")];
    const files = [jsonFile("ESTRUTURA.JSON"), jsonFile("outra.json"), new File(["ruim"], "hidraulica.json")];
    const match = await provideXrefFiles(files, definitions, (definition) => definition.id !== "c");

    expect(match.updates.map((update) => update.xrefId)).toEqual(["a"]);
    expect(match.updates[0]!.source).toMatchObject({ kind: "file", fileName: "Estrutura.json", hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(match.unused).toEqual(["outra.json"]);
    expect(match.rejected.map((item) => item.name)).toEqual(["hidraulica.json"]);
  });

  it("o mesmo arquivo atende várias referências com o mesmo nome", async () => {
    const definitions = [waiting("a", "base.json"), waiting("b", "base.json")];
    const match = await provideXrefFiles([jsonFile("base.json")], definitions, () => true);

    expect(match.updates.map((update) => update.xrefId)).toEqual(["a", "b"]);
  });
});
