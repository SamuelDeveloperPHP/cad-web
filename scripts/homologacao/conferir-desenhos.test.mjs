import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { createEmptyDocument } from "@cad-web/cad-core";
import { serializeCadDocumentToDxf } from "@cad-web/cad-io";
import { differences, run } from "./lib.mjs";

const silent = { log: () => undefined, error: () => undefined };
const drawing = serializeCadDocumentToDxf({
  ...createEmptyDocument("d"),
  entities: [{ id: "l", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 100, y: -50 } }]
});

describe("conferência dos desenhos", () => {
  let root;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "cadweb-homologacao-"));
    await mkdir(join(root, "desenhos", "civil"), { recursive: true });
    await writeFile(join(root, "desenhos", "civil", "planta.dxf"), drawing, "latin1");
    await writeFile(join(root, "desenhos", "=quebrado.dwg"), "AC1032 isto não é um desenho");
  });

  afterAll(() => rm(root, { recursive: true, force: true }));

  it("abre o que dá, aponta a falha, gera os PDFs e o relatório", async () => {
    const out = join(root, "saida");

    assert.equal(await run([join(root, "desenhos"), "--saida", out], silent), 1);
    const markdown = await readFile(join(out, "relatorio.md"), "utf8");
    const csv = await readFile(join(out, "relatorio.csv"), "utf8");

    assert.match(markdown, /2 arquivo\(s\): 1 ok, 0 com atenção, 1 com falha/);
    assert.match(markdown, /\| civil\/planta\.dxf \| DXF \| ok \| 1 \|/);
    assert.match(csv, /'=quebrado\.dwg;DWG/);
    assert.deepEqual(await readdir(join(out, "pdf")), ["civil__planta.dxf.pdf"]);
  });

  it("recusa gravar dentro da pasta dos desenhos e exige os argumentos", async () => {
    assert.equal(await run([join(root, "desenhos"), "--saida", join(root, "desenhos", "saida")], silent), 2);
    assert.equal(await run([join(root, "desenhos")], silent), 2);
  });

  it("resume as diferenças por tipo", () => {
    assert.deepEqual(differences([{ type: "line" }, { type: "text" }], [{ type: "line" }, { type: "line" }]), ["line 1→2", "text 1→0"]);
  });
});
