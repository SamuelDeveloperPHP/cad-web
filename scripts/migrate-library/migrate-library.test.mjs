import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll as after, beforeAll as before, describe, it } from "vitest";
import { createEmptyDocument } from "@cad-web/cad-core";
import { serializeCadDocumentToDxf } from "@cad-web/cad-io";
import { parseBlockLibrary, symbol } from "@cad-web/cad-library";
import { collectFiles, parseArgs, publishLibraries, run } from "./lib.mjs";

const line = (x2) => ({ id: "l", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: x2, y: -10 } });
const single = (x2) => serializeCadDocumentToDxf({ ...createEmptyDocument("s"), entities: [line(x2)] });
const sheet = (...blocks) =>
  serializeCadDocumentToDxf({
    ...createEmptyDocument("p"),
    blocks,
    entities: blocks.map((block, index) => ({ id: `r${index}`, layerId: "layer_0", type: "block", blockName: block.name, position: { x: index * 50, y: 0 } }))
  });

let root;
const messages = [];
const io = (env = {}) => ({ env: { PATH: process.env.PATH, ...env }, log: (text) => messages.push(text), error: (text) => messages.push(text) });

before(async () => {
  root = await mkdtemp(join(tmpdir(), "cadweb-migrate-test-"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

async function tree(files) {
  const base = await mkdtemp(join(root, "src-"));

  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(base, path, ".."), { recursive: true });
    await writeFile(join(base, path), content);
  }

  return base;
}

describe("argumentos", () => {
  it("lê opções, valida valores e recusa o que não conhece", () => {
    assert.deepEqual(parseArgs(["pasta", "--out", "saida", "--mode", "file", "--update"]), { options: { out: "saida", mode: "file", update: true }, source: "pasta" });
    assert.throws(() => parseArgs(["a", "--mode", "xyz"]), /--mode deve ser/);
    assert.throws(() => parseArgs(["a", "--out"]), /precisa de um valor/);
    assert.throws(() => parseArgs(["a", "--nada"]), /desconhecida/);
    assert.throws(() => parseArgs(["a", "b"]), /uma só pasta/);
  });
});

describe("migração de pastas", () => {
  it("percorre as pastas, grava uma biblioteca por pasta e o relatório", async () => {
    const src = await tree({
      "Elétrica/Tomadas/tomada.dxf": single(5),
      "Elétrica/Tomadas/notas.txt": "ignorar",
      "Hidráulica/prancha.dxf": sheet(symbol("REG").line(0, 0, 4, 4).build(), symbol("VALV").circle(0, 0, 2).build()),
      "Hidráulica/.oculta/x.dxf": single(1)
    });
    const out = join(root, "out1");

    assert.deepEqual((await collectFiles(src)).map((file) => file.path), ["Elétrica/Tomadas/tomada.dxf", "Hidráulica/prancha.dxf"]);
    assert.equal(await run([src, "--out", out], io()), 0);

    const names = (await readdir(out)).sort();
    assert.deepEqual(names, ["eletrica.cadlib.json", "hidraulica.cadlib.json", "relatorio-migracao.json", "relatorio-migracao.txt"]);
    const electric = parseBlockLibrary(await readFile(join(out, "eletrica.cadlib.json"), "utf8"));
    assert.equal(electric.discipline, "eletrica");
    assert.equal(electric.blocks[0].category, "Tomadas");
    const report = JSON.parse(await readFile(join(out, "relatorio-migracao.json"), "utf8"));
    assert.equal(report.totals.blocks, 3);
  });

  it("--dry-run não grava nada e o código de saída reflete o resultado", async () => {
    const src = await tree({ "a/b.dxf": single(3) });
    const out = join(root, "out-dry");

    assert.equal(await run([src, "--out", out, "--dry-run"], io()), 0);
    await assert.rejects(readdir(out));
    assert.equal(await run([join(root, "nao-existe"), "--out", out], io()), 2);
    assert.equal(await run([], io()), 2);

    const empty = await tree({ "so.txt": "x" });
    assert.equal(await run([empty, "--out", out], io()), 1);
  });

  it("lê o DWG direto e um DWG ilegível vira erro no relatório", async () => {
    const drawing = await readFile(new URL("../../docs/modelos-cad/DES-16.DWG", import.meta.url));
    const src = await tree({ "Mecânica/real.dwg": drawing, "Mecânica/quebrado.dwg": "AC1032" });
    const out = join(root, "out-dwg");

    // Código 3: houve arquivo com erro, mas o que pôde ser migrado foi gravado.
    assert.equal(await run([src, "--out", out, "--unit", "m"], io()), 3);
    const report = JSON.parse(await readFile(join(out, "relatorio-migracao.json"), "utf8"));
    assert.equal(report.totals.migrated, 1);
    assert.equal(report.totals.failed, 1);
    assert.match(await readFile(join(out, "relatorio-migracao.txt"), "utf8"), /\[erro\] Mecânica\/quebrado\.dwg/);
  });

  it.skipIf(process.platform === "win32")("converte os DWG com o conversor informado e migra o resultado", async () => {
    const src = await tree({ "Civil/porta.dwg": single(7), "Civil/janela.dwg": single(8), "Civil/janela.dxf": single(9) });
    const fake = join(root, "fake-oda.sh");
    // Imita o ODA File Converter: cada .dwg da entrada vira um .dxf (aqui o "dwg" já contém DXF) na saída.
    await writeFile(
      fake,
      `#!/bin/sh
in="$1"; out="$2"
find "$in" -iname '*.dwg' | while read -r f; do
  rel="\${f#$in/}"; dest="$out/\${rel%.*}.dxf"; mkdir -p "$(dirname "$dest")"; cp "$f" "$dest"
done
`
    );
    await chmod(fake, 0o755);

    const out = join(root, "out-oda");
    assert.equal(await run([src, "--out", out, "--oda", fake], io()), 0);
    const library = parseBlockLibrary(await readFile(join(out, "civil.cadlib.json"), "utf8"));
    const titles = library.blocks.map((block) => block.title).sort();
    // janela.dxf já existe ao lado do DWG: vale o DXF original, sem duplicar.
    assert.deepEqual(titles, ["janela", "porta"]);
    const window = library.blocks.find((block) => block.title === "janela");
    assert.equal(window.definition.entities[0].end.x, 9);
  });

  it("um DWG que o ODA não gerou passa ao leitor embutido", async () => {
    const src = await tree({ "x/a.dwg": "AC1032", "x/b.dxf": single(1) });
    const fake = join(root, "fake-oda-nada.sh");
    await writeFile(fake, "#!/bin/sh\nexit 0\n");
    await chmod(fake, 0o755);
    const out = join(root, "out-oda-nada");

    assert.equal(await run([src, "--out", out, "--oda", fake], io()), 3);
    const report = JSON.parse(await readFile(join(out, "relatorio-migracao.json"), "utf8"));
    assert.equal(report.totals.failed, 1);
  });

  it("falha clara quando o conversor termina com erro", async () => {
    const src = await tree({ "x/a.dwg": "AC1032" });
    const fake = join(root, "fake-oda-erro.sh");
    await writeFile(fake, "#!/bin/sh\necho licenca invalida >&2\nexit 7\n");
    await chmod(fake, 0o755);

    await assert.rejects(run([src, "--out", join(root, "out-erro"), "--oda", fake], io()), /código 7.*licenca invalida/s);
  });
});

describe("publicação na nuvem", () => {
  let server;
  let base;
  const calls = [];
  let stored = [];

  before(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const json = body === "" ? null : JSON.parse(body);
        calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: json });
        const reply = (status, data) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(data));
        };

        if (req.url === "/api/v1/auth/login") return reply(json.password === "certa" ? 200 : 401, json.password === "certa" ? { token: "tok123" } : { error: "Unauthorized", message: "Credenciais invalidas" });
        if (req.headers.authorization !== "Bearer tok123" && req.headers.authorization !== "Bearer manual") return reply(401, { error: "Unauthorized" });
        if (req.url === "/api/v1/libraries" && req.method === "GET") return reply(200, { libraries: stored });
        if (req.url === "/api/v1/libraries" && req.method === "POST") {
          stored.push({ id: `c${stored.length}`, name: json.library.name, revision: 1 });
          return reply(201, { library: stored.at(-1) });
        }

        if (req.method === "PUT") return reply(json.baseRevision === 1 ? 200 : 409, { library: {} });
        return reply(404, {});
      });
    });
    await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => server.close());

  const libs = [{ name: "Elétrica", blocks: [] }, { name: "Civil", blocks: [] }];

  it("entra com e-mail e senha, cria as novas e pula as que já existem", async () => {
    stored = [{ id: "ja", name: "civil", revision: 1 }];
    calls.length = 0;
    const results = await publishLibraries(base, libs, { env: { CADWEB_EMAIL: "a@b.com", CADWEB_PASSWORD: "certa" }, visibility: "private" });

    assert.deepEqual(results.map((item) => [item.name, item.status]), [["Elétrica", "created"], ["Civil", "skipped"]]);
    assert.equal(calls.find((call) => call.method === "POST" && call.url === "/api/v1/libraries").body.visibility, "private");
  });

  it("com --update atualiza pela revisão lida; revisão velha vira falha, não exceção", async () => {
    stored = [{ id: "ja", name: "Elétrica", revision: 1 }, { id: "velha", name: "Civil", revision: 5 }];
    const results = await publishLibraries(base, libs, { env: { CADWEB_TOKEN: "manual" }, update: true });

    assert.deepEqual(results.map((item) => item.status), ["updated", "updated"].map((value, index) => (index === 1 ? "failed" : value)));
    assert.match(results[1].message, /409/);
  });

  it("exige credenciais e relata senha errada", async () => {
    await assert.rejects(publishLibraries(base, libs, { env: {} }), /CADWEB_TOKEN/);
    await assert.rejects(publishLibraries(base, libs, { env: { CADWEB_EMAIL: "a@b.com", CADWEB_PASSWORD: "errada" } }), /401/);
  });

  it("a opção --publish do comando publica e a falha de uma biblioteca dá código 3", async () => {
    const src = await tree({ "Civil/a.dxf": single(3) });
    stored = [{ id: "velha", name: "Civil", revision: 5 }];

    assert.equal(await run([src, "--out", join(root, "out-pub"), "--publish", base, "--update"], io({ CADWEB_TOKEN: "manual" })), 3);
    stored = [];
    assert.equal(await run([src, "--out", join(root, "out-pub2"), "--publish", base], io({ CADWEB_TOKEN: "manual" })), 0);
    assert.equal(stored.length, 1);
  });
});
