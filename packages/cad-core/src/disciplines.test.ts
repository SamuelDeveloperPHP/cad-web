import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CommandHistory,
  CommandRejectedError,
  createDisciplineGuard,
  createEmptyDocument,
  CreateEntityCommand,
  describeLayerViolations,
  findDisciplineViolations,
  layerNameMatches,
  restrictedBlockUsage,
  restrictedEntityIds,
  restrictingDiscipline,
  type CadDocument,
  type LayerRestrictions
} from "./index";

// Vetores compartilhados com o servidor (apps/api): as duas implementações precisam concordar.
const vectors = JSON.parse(readFileSync(new URL("../test-vectors/discipline-restrictions.json", import.meta.url), "utf8")) as {
  before: CadDocument;
  cases: ReadonlyArray<{ name: string; restrictions: LayerRestrictions; after: CadDocument; violations: ReadonlyArray<string> }>;
};

describe("permissões por disciplina", () => {
  for (const item of vectors.cases) {
    it(item.name, () => {
      const found = findDisciplineViolations(vectors.before, item.after, item.restrictions).map((violation) => violation.layer);
      expect(found.sort()).toEqual([...item.violations].sort());
    });
  }

  it("casa nomes de camada com curinga, sem diferenciar maiúsculas", () => {
    expect(layerNameMatches("ELE-*", "ele-tomadas")).toBe(true);
    expect(layerNameMatches("*-agua", "HID-AGUA")).toBe(true);
    expect(layerNameMatches("a*b*a", "aba")).toBe(true);
    expect(layerNameMatches("ab*ba", "aba")).toBe(false);
    expect(layerNameMatches("ELE", "ELE-1")).toBe(false);
    expect(restrictingDiscipline({ blocked: [{ name: "X", layers: ["a"] }], allowed: ["A"] }, "a")).toBeNull();
  });

  it("aponta os ids que estão em camadas alheias", () => {
    const rules = vectors.cases[0]!.restrictions;
    expect(restrictedEntityIds(vectors.before, rules, ["m1", "e1", "le", "h1"]).sort()).toEqual(["e1", "le"]);
  });

  it("diz qual disciplina alheia usa um bloco, inclusive aninhado", () => {
    const rules = vectors.cases[0]!.restrictions;

    expect(restrictedBlockUsage(vectors.before, rules, "PINO")?.discipline).toBe("Elétrica");
    expect(restrictedBlockUsage(vectors.before, rules, "VALVULA")).toBeNull();
  });

  it("o guarda recusa o comando e explica", () => {
    const document: CadDocument = { ...createEmptyDocument("d"), layers: [...createEmptyDocument("d").layers, { id: "e", name: "ELE-1", color: "#fff", visible: true, locked: false, order: 1 }] };
    const history = new CommandHistory(document);
    history.setGuard(createDisciplineGuard(() => ({ blocked: [{ name: "Elétrica", layers: ["ELE-*"] }], allowed: [] })));

    expect(() => history.execute(new CreateEntityCommand({ id: "n", layerId: "e", type: "line", start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }))).toThrow(CommandRejectedError);
    expect(history.currentDocument).toBe(document);
    expect(describeLayerViolations([{ layer: "ELE-1", discipline: "Elétrica" }])).toContain("Elétrica");
  });
});
