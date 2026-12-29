import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, it } from "vitest";
import { DISCIPLINAS, PACOTE, ROTEIRO_PADRAO, buildPackage, cleanText, csv, parseRoteiro, passo, run } from "./pacote.mjs";

const silent = { log: () => undefined, error: () => undefined };
const now = new Date("2026-03-05T12:00:00Z");

// Lê o CSV do pacote de volta: remove a marca de ordem de bytes e respeita as aspas.
function readCsv(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        value += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else value += char;
    } else if (char === '"') quoted = true;
    else if (char === ";") {
      row.push(value);
      value = "";
    } else if (char === "\r") continue;
    else if (char === "\n") {
      row.push(value);
      rows.push(row);
      row = [];
      value = "";
    } else value += char;
  }

  return rows;
}

describe("leitura do roteiro de aceite", () => {
  let markdown;
  let roteiro;

  beforeAll(async () => {
    markdown = await readFile(ROTEIRO_PADRAO, "utf8");
    roteiro = parseRoteiro(markdown);
  });

  it("lê as nove seções (0 a 8), cada uma com seus passos numerados e sem repetição", () => {
    assert.deepEqual([...roteiro.sections.keys()], [0, 1, 2, 3, 4, 5, 6, 7, 8]);

    const ids = [];

    for (const section of roteiro.sections.values()) {
      assert.ok(section.steps.length >= 3, `a seção ${section.number} tem poucos passos`);

      for (const step of section.steps) {
        assert.ok(step.id.startsWith(`${section.number}.`), `${step.id} fora da seção ${section.number}`);
        assert.ok(step.step !== "" && step.expected !== "", `${step.id} sem passo ou sem resultado esperado`);
        ids.push(step.id);
      }
    }

    assert.equal(new Set(ids).size, ids.length);
  });

  it("mantém a barra escapada dentro do texto do passo e tira a marcação do Markdown", () => {
    const step = roteiro.sections.get(1).steps.find((item) => item.id === "1.17");

    assert.ok(step.expected.includes("NOME|camada"), step.expected);
    assert.equal(cleanText("**Impeditivo** e `XREF` e a\\|b"), "Impeditivo e XREF e a|b");
  });

  it("traz as disciplinas do termo de aceite iguais às do pacote", () => {
    const names = roteiro.termo.rows.map((row) => row[0]);

    assert.deepEqual(names, DISCIPLINAS.map((item) => item.nome));
    assert.ok(roteiro.how.text.includes("Gravidade"));
    assert.ok(roteiro.limits.text.includes("DWG é só leitura"));
  });

  it("recusa um roteiro que perdeu uma parte usada pelo pacote", () => {
    assert.throws(() => parseRoteiro(markdown.replace("## Termo de aceite", "## Outro")), /Termo de aceite/);
    assert.throws(() => parseRoteiro(markdown.replace("## Como registrar", "## Outro")), /Como registrar/);
    // A seção que some do roteiro é recusada na montagem, que diz qual disciplina a usa.
    assert.throws(() => buildPackage(markdown.replace("## 3. Topografia e infraestrutura", "## Topografia"), { now }), /"Topografia" usa a seção 3/);
    assert.throws(() => buildPackage(markdown.replace("## 6. Mecânica", "## Mecânica"), { now }), /"Mecânica" usa a seção 6/);
  });
});

describe("montagem do pacote", () => {
  let markdown;
  let roteiro;
  let files;

  beforeAll(async () => {
    markdown = await readFile(ROTEIRO_PADRAO, "utf8");
    roteiro = parseRoteiro(markdown);
    files = buildPackage(markdown, { now, endereco: "https://homolog.exemplo.local" });
  });

  it("gera uma planilha por disciplina, a ficha, o registro, o termo, o roteiro e o LEIA-ME", () => {
    const names = [...files.keys()].map((path) => path.replace(`${PACOTE}/`, ""));

    assert.deepEqual(names.sort(), [
      "00-ficha-de-desenhos.csv",
      "00-registro-de-defeitos.csv",
      "00-termo-de-aceite.csv",
      "01-civil-e-arquitetura.csv",
      "02-topografia.csv",
      "03-eletrica.csv",
      "04-hidraulica.csv",
      "05-mecanica.csv",
      "06-coordenacao.csv",
      "07-operacao.csv",
      "LEIA-ME.md",
      "roteiro-completo.md"
    ]);
  });

  it("cada planilha tem os passos da sua disciplina e todos os passos do roteiro caem em alguma", () => {
    const covered = new Set();

    DISCIPLINAS.forEach((discipline, index) => {
      const file = `${PACOTE}/${String(index + 1).padStart(2, "0")}-${discipline.slug}.csv`;
      const text = files.get(file);

      assert.ok(text.startsWith("\uFEFF"), "falta a marca de ordem de bytes (acentos no Excel)");

      const [header, ...rows] = readCsv(text.slice(1));
      const expected = discipline.secoes.flatMap((number) => roteiro.sections.get(number).steps);

      assert.equal(header[1], "Passo");
      assert.equal(rows.length, expected.length, discipline.nome);
      assert.deepEqual(rows.map((row) => row[1]), expected.map((step) => passo(step.id)));
      assert.ok(rows.every((row) => row[4] === "" && row.length === header.length), "as colunas de resposta saem em branco");

      for (const step of expected) covered.add(step.id);
    });

    const all = [...roteiro.sections.values()].flatMap((section) => section.steps.map((step) => step.id));
    assert.deepEqual([...covered].sort(), all.sort());
  });

  it("escreve o passo com P na frente (o Excel em português leria 1.10 como número) e guarda o texto inteiro", () => {
    const [, ...rows] = readCsv(files.get(`${PACOTE}/01-civil-e-arquitetura.csv`).slice(1));
    const step = rows.find((row) => row[1] === "P1.10");

    assert.ok(step !== undefined);
    assert.equal(rows.filter((row) => row[1] === "P1.1").length, 1);
    assert.ok(rows.some((row) => row[3].includes("NOME|camada")));
  });

  it("a ficha tem três linhas por disciplina que desenha; o termo repete as sete disciplinas", () => {
    const [, ...ficha] = readCsv(files.get(`${PACOTE}/00-ficha-de-desenhos.csv`).slice(1));
    const [termoHeader, ...termo] = readCsv(files.get(`${PACOTE}/00-termo-de-aceite.csv`).slice(1));

    assert.equal(ficha.length, 15);
    assert.deepEqual([...new Set(ficha.map((row) => row[0]))], ["Civil e arquitetura", "Topografia", "Elétrica", "Hidráulica", "Mecânica"]);
    assert.equal(termo.length, 7);
    assert.equal(termoHeader[0], "Disciplina");
    assert.ok(termo.every((row) => row.slice(1).every((cell) => cell === "")));
  });

  it("o LEIA-ME tem o endereço, a data, as gravidades e os limites conhecidos do roteiro", () => {
    const text = files.get(`${PACOTE}/LEIA-ME.md`);

    assert.ok(text.includes("https://homolog.exemplo.local"));
    assert.ok(text.includes("05/03/2026"));
    assert.ok(text.includes('$env:E2E_BASE_URL="https://homolog.exemplo.local"'), "o comando da conferência automática usa o endereço informado");
    assert.ok(!files.get(`${PACOTE}/LEIA-ME.md`).includes("endereco-do-ambiente"));
    assert.ok(buildPackage(markdown, { now }).get(`${PACOTE}/LEIA-ME.md`).includes("https://endereco-do-ambiente"), "sem endereço, o comando traz o marcador");
    assert.ok(text.includes("**Impeditivo**"));
    assert.ok(text.includes("DWG é só leitura"));
    assert.ok(text.includes("`02-topografia.csv`"));
    assert.ok(!text.includes("undefined"));
    assert.ok(!text.includes("cópia deste arquivo"), "a frase do roteiro sobre a cópia por disciplina não vale dentro do pacote");
    assert.ok(text.includes("Em cada linha: **OK**"), "o resto de Como registrar continua inteiro");
  });

  it("o texto que começaria como fórmula vira texto e as aspas e quebras de linha são protegidas", () => {
    assert.equal(csv([["=SOMA(A1)", "a;b", 'diz "oi"', "duas\nlinhas", "normal"]]), '\uFEFF\'=SOMA(A1);"a;b";"diz ""oi""";"duas\nlinhas";normal\r\n');
  });
});

describe("linha de comando", () => {
  let root;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "cadweb-pacote-"));
  });

  afterAll(() => rm(root, { recursive: true, force: true }));

  it("escreve a pasta e o zip com os mesmos arquivos", async () => {
    const out = join(root, "saida");
    const messages = [];

    assert.equal(await run(["--saida", out, "--endereco", "https://x.local"], { log: (text) => messages.push(text), error: (text) => messages.push(text) }), 0);
    assert.ok(messages.some((text) => text.includes("12 arquivos")), messages.join("\n"));

    const inFolder = (await readdir(join(out, PACOTE))).sort();
    const zipped = unzipSync(new Uint8Array(await readFile(join(out, `${PACOTE}.zip`))));
    const inZip = Object.keys(zipped).map((path) => path.replace(`${PACOTE}/`, "")).sort();

    assert.deepEqual(inZip, inFolder);
    assert.ok(new TextDecoder().decode(zipped[`${PACOTE}/LEIA-ME.md`]).includes("https://x.local"));
  });

  it("explica o erro em português quando falta a saída, a opção é desconhecida ou o roteiro não abre", async () => {
    const errors = [];
    const io = { log: () => undefined, error: (text) => errors.push(text) };

    assert.equal(await run([], io), 2);
    assert.equal(await run(["--saida", join(root, "x"), "--tal"], io), 2);
    assert.equal(await run(["--saida", join(root, "y"), "--roteiro", join(root, "nao-existe.md")], io), 1);
    assert.ok(errors.some((text) => text.includes("Informe --saida")));
    assert.ok(errors.some((text) => text.includes("Não foi possível montar o pacote")));
  });

  it("recusa um roteiro sem a seção que uma disciplina usa", async () => {
    const roteiro = join(root, "roteiro.md");
    await writeFile(roteiro, "# Roteiro\n\n## 1. Só uma seção\n\n| # | Passo | Esperado |\n| --- | --- | --- |\n| 1.1 | a | b |\n", "utf8");

    assert.equal(await run(["--saida", join(root, "z"), "--roteiro", roteiro], silent), 1);
  });
});
