// Monta o pacote de homologação que vai para a equipe: uma planilha por disciplina (aberta no Excel), a ficha dos
// desenhos, o registro de defeitos, o termo de aceite e o LEIA-ME, tudo a partir do roteiro de aceite versionado em
// `docs/`. O roteiro continua sendo a única fonte: mudou o roteiro, basta montar o pacote de novo.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { strToU8, zipSync } from "fflate";

export const USAGE = `Uso: npm run homologacao:pacote -- --saida <pasta> [opções]
  --endereco <url>    endereço do ambiente, que vai escrito no LEIA-ME
  --roteiro <arquivo> roteiro de aceite em Markdown (padrão: docs/Homologação — roteiro de aceite.md)`;

export const ROTEIRO_PADRAO = fileURLToPath(new URL("../../docs/Homologação — roteiro de aceite.md", import.meta.url));

/** Pasta (e nome do .zip) do pacote. */
export const PACOTE = "pacote-homologacao";

/**
 * Disciplinas do termo de aceite e as seções do roteiro que cada uma confere. A seção 1 ("Todos os usuários") vale
 * para quem desenha; a coordenação só confere o trabalho em equipe e a operação só o que cabe a quem hospeda.
 * Os nomes são os mesmos das linhas do "Termo de aceite" do roteiro.
 */
export const DISCIPLINAS = [
  { slug: "civil-e-arquitetura", nome: "Civil e arquitetura", secoes: [1, 2], desenha: true },
  { slug: "topografia", nome: "Topografia", secoes: [1, 3], desenha: true },
  { slug: "eletrica", nome: "Elétrica", secoes: [1, 4], desenha: true },
  { slug: "hidraulica", nome: "Hidráulica", secoes: [1, 5], desenha: true },
  { slug: "mecanica", nome: "Mecânica", secoes: [1, 6], desenha: true },
  { slug: "coordenacao", nome: "Coordenação", secoes: [7], desenha: false },
  { slug: "operacao", nome: "Operação", secoes: [0, 8], desenha: false }
];

// ---------------------------------------------------------------------------------------------------------------
// Leitura do roteiro

/** Divide uma linha de tabela Markdown nas barras que não estão escapadas (`\|` é uma barra dentro do texto). */
function splitRow(line) {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim());
}

/** Texto de uma célula sem a marcação do Markdown (negrito, crases e barra escapada). */
export function cleanText(text) {
  return text.replace(/\*\*/g, "").replace(/`/g, "").replace(/\\\|/g, "|").trim();
}

/** A primeira tabela de um bloco de linhas: cabeçalho e linhas (a linha de traços é ignorada). */
function readTable(lines) {
  const rows = lines.filter((line) => line.trim().startsWith("|"));
  if (rows.length < 2) return null;
  const [header, , ...body] = rows;
  return { header: splitRow(header).map(cleanText), rows: body.map((row) => splitRow(row).map(cleanText)) };
}

/**
 * Lê o roteiro: título, seções numeradas (com os passos de cada uma), "Como registrar", limites conhecidos e a tabela do
 * termo de aceite. Falha com a causa em português se faltar uma parte que o pacote usa.
 */
export function parseRoteiro(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let title = "";

  for (const line of lines) {
    if (line.startsWith("# ") && title === "") title = line.slice(2).trim();
    else if (line.startsWith("## ")) blocks.push({ heading: line.slice(3).trim(), lines: [] });
    else if (blocks.length > 0) blocks.at(-1).lines.push(line);
  }

  const sections = new Map();

  for (const block of blocks) {
    const numbered = /^(\d+)\.\s+(.+)$/.exec(block.heading);
    if (numbered === null) continue;

    const number = Number(numbered[1]);
    const table = readTable(block.lines);
    if (table === null) throw new Error(`A seção ${number} do roteiro não tem tabela de passos.`);

    const steps = table.rows.map((cells) => {
      if (cells.length < 3 || !/^\d+\.\d+$/.test(cells[0])) {
        throw new Error(`Passo mal formado na seção ${number} do roteiro: "${cells.join(" | ")}".`);
      }
      return { id: cells[0], step: cells[1], expected: cells[2] };
    });

    sections.set(number, { number, title: cleanText(numbered[2]), steps });
  }

  const find = (start) => blocks.find((block) => block.heading.startsWith(start));
  const how = find("Como registrar");
  const limits = find("Não registrar como defeito");
  const termoBlock = find("Termo de aceite");
  const termo = termoBlock === undefined ? null : readTable(termoBlock.lines);

  if (how === undefined) throw new Error('O roteiro não tem a seção "Como registrar".');
  if (limits === undefined) throw new Error('O roteiro não tem a seção "Não registrar como defeito".');
  if (termo === null) throw new Error('O roteiro não tem a tabela "Termo de aceite".');

  return {
    title,
    sections,
    how: { heading: how.heading, text: trimBlank(how.lines) },
    limits: { heading: limits.heading, text: trimBlank(limits.lines) },
    termo
  };
}

const trimBlank = (lines) => lines.join("\n").replace(/^\n+/, "").replace(/\n+$/, "");

// ---------------------------------------------------------------------------------------------------------------
// CSV para o Excel em português: separador ";", aspas nos textos que precisam e marca de ordem de bytes (acentos)

// Texto que começaria como fórmula ganha apóstrofo.
const FORMULA = /^[=@+-]/;

function csvCell(value) {
  const text = String(value);
  const safe = FORMULA.test(text) ? `'${text}` : text;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function csv(rows) {
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(";")).join("\r\n")}\r\n`;
}

/**
 * O Excel em português lê "1.10" como número (perde o zero e confunde com o passo 1.1), então o passo vai com um
 * "P" na frente: P1.10 é o passo 1.10 do roteiro.
 */
export const passo = (id) => `P${id}`;

const slugOf = (index, discipline) => `${String(index + 1).padStart(2, "0")}-${discipline.slug}.csv`;

// ---------------------------------------------------------------------------------------------------------------
// Montagem

const SECAO_NAO_ENCONTRADA = (number, name) => `A disciplina "${name}" usa a seção ${number}, que não existe no roteiro.`;

function checklist(roteiro, discipline) {
  const rows = [["Seção", "Passo", "O que fazer", "Esperado", "Resultado (OK / NOK / NA)", "Gravidade (se NOK)", "Observação", "Conferido por", "Data"]];

  for (const number of discipline.secoes) {
    const section = roteiro.sections.get(number);
    if (section === undefined) throw new Error(SECAO_NAO_ENCONTRADA(number, discipline.nome));

    for (const step of section.steps) {
      rows.push([`${number}. ${section.title}`, passo(step.id), step.step, step.expected, "", "", "", "", ""]);
    }
  }

  return csv(rows);
}

function defectLog() {
  return csv([
    ["Disciplina", "Passo (ex.: P1.10)", "Gravidade (Impeditivo / Importante / Menor)", "O que aconteceu", "Arquivo do desenho", "Como repetir", "Registrado por", "Data", "Decisão (corrigir / conviver)"]
  ]);
}

function drawingSheet() {
  const rows = [["Disciplina", "Arquivo (DWG ou DXF)", "É o desenho grande? (sim / não)", "Medida conhecida (ex.: vão de 3,20 m)", "Valor no AutoCAD", "Valor no CAD-WEB", "Plotagem em PDF do AutoCAD (arquivo)", "Observação"]];

  for (const discipline of DISCIPLINAS.filter((item) => item.desenha)) {
    for (let index = 0; index < 3; index += 1) rows.push([discipline.nome, "", "", "", "", "", "", ""]);
  }

  return csv(rows);
}

function acceptance(roteiro) {
  return csv([roteiro.termo.header, ...roteiro.termo.rows]);
}

function readme(roteiro, { endereco, date, files }) {
  const total = [...roteiro.sections.values()].reduce((sum, section) => sum + section.steps.length, 0);
  // No pacote cada disciplina já tem a sua cópia: a frase do roteiro sobre "uma cópia deste arquivo" não se aplica.
  // O comando da conferência automática já sai com o endereço do ambiente, quando ele foi informado.
  const alvo = endereco ?? "https://endereco-do-ambiente";
  const howText = roteiro.how.text.replace(/^Uma cópia deste arquivo por disciplina\.\s*/, "");
  const table = files.map((file) => `| \`${file.name}\` | ${file.who} | ${file.what} |`).join("\n");

  return `# Pacote de homologação — CAD-WEB

Gerado em ${date} a partir do roteiro de aceite (${total} passos em ${roteiro.sections.size} seções). Este pacote é para a
equipe da empresa conferir o sistema com **desenhos reais**, antes de usá-lo em projeto.

**Endereço do ambiente:** ${endereco === undefined ? "______________________ (quem hospeda preenche)" : endereco}

## O que tem no pacote

| Arquivo | Para quem | O que é |
| --- | --- | --- |
${table}

As planilhas \`.csv\` abrem direto no Excel (separador ponto e vírgula, acentos corretos). Os passos aparecem como
**P1.10** (o passo 1.10 do roteiro): o Excel em português trata "1.10" como número e perderia o zero.

## Como preencher

1. Cada pessoa abre **a planilha da sua disciplina**. As disciplinas que desenham conferem também os passos da seção 1
   (\`Todos os usuários\`), que já vêm na planilha.
2. Antes de começar, separe os desenhos e preencha a **ficha dos desenhos** (as regras estão em "Como registrar", abaixo).
3. Em cada linha, marque **OK**, **NOK** (e escreva o que aconteceu) ou **NA** (não se aplica a esta empresa).
4. Todo **NOK** recebe uma gravidade (tabela abaixo) e entra também no **registro de defeitos**, com o arquivo do
   desenho e como repetir, para quem corrige conseguir reproduzir.
5. Ao final, preencha a sua linha do **termo de aceite** e devolva as planilhas preenchidas a quem hospeda.

## ${roteiro.how.heading}

${howText}

## ${roteiro.limits.heading}

${roteiro.limits.text}

## Quem hospeda: a conferência automática (seção 0 do roteiro)

Faça **antes** de a equipe começar. O teste ponta a ponta **cria empresas de teste no banco**. No PowerShell, na pasta
do projeto (com \`npm ci\` e \`npx tsc -b\` feitos):

\`\`\`powershell
$env:E2E_BASE_URL="${alvo}"; npx playwright test
npm run homologacao:desenhos -- C:\\desenhos --saida C:\\conferencia
\`\`\`

O segundo comando abre cada DXF/DWG como o editor, confere as idas e voltas, gera um PDF por arquivo e escreve o
\`relatorio.md\`; nada é enviado para fora da máquina. Detalhes em \`docs/MVP 8.8 — Homologação.md\`.
`;
}

/**
 * Monta os arquivos do pacote em memória: { caminho relativo → conteúdo }. \`roteiroMarkdown\` é o texto do roteiro.
 */
export function buildPackage(roteiroMarkdown, { endereco, now = new Date() } = {}) {
  const roteiro = parseRoteiro(roteiroMarkdown);
  const date = now.toISOString().slice(0, 10).split("-").reverse().join("/");
  const files = new Map();

  const listed = DISCIPLINAS.map((discipline, index) => ({
    name: slugOf(index, discipline),
    who: discipline.nome,
    what: discipline.desenha
      ? `Passos da seção 1 e da sua disciplina (${discipline.secoes.map(String).join(" e ")})`
      : discipline.secoes.includes(0)
        ? "Conferência automática (seção 0) e operação (seção 8): quem hospeda"
        : "Trabalho em equipe (seção 7)"
  }));

  const extras = [
    { name: "00-ficha-de-desenhos.csv", who: "Quem desenha", what: "Os desenhos reais separados, a medida conhecida e a plotagem do AutoCAD" },
    { name: "00-registro-de-defeitos.csv", who: "Todos", what: "Cada NOK com gravidade, arquivo e como repetir" },
    { name: "00-termo-de-aceite.csv", who: "Responsável de cada disciplina", what: "O aceite, ao final" },
    { name: "roteiro-completo.md", who: "Todos", what: "O roteiro inteiro para leitura (as planilhas saem dele)" }
  ];

  files.set(`${PACOTE}/LEIA-ME.md`, readme(roteiro, { endereco, date, files: [...extras, ...listed] }));
  files.set(`${PACOTE}/00-ficha-de-desenhos.csv`, drawingSheet());
  files.set(`${PACOTE}/00-registro-de-defeitos.csv`, defectLog());
  files.set(`${PACOTE}/00-termo-de-aceite.csv`, acceptance(roteiro));
  files.set(`${PACOTE}/roteiro-completo.md`, roteiroMarkdown.replace(/\r\n/g, "\n"));

  DISCIPLINAS.forEach((discipline, index) => {
    files.set(`${PACOTE}/${slugOf(index, discipline)}`, checklist(roteiro, discipline));
  });

  return files;
}

/** Escreve o pacote em \`<saida>/pacote-homologacao/\` e o \`.zip\` ao lado. Devolve o que foi escrito. */
export async function writePackage(files, out) {
  const root = resolve(out);
  await mkdir(join(root, PACOTE), { recursive: true });

  const zipped = {};

  for (const [path, content] of files) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
    zipped[path] = strToU8(content);
  }

  const zipPath = join(root, `${PACOTE}.zip`);
  await writeFile(zipPath, zipSync(zipped, { level: 6 }));

  return { folder: join(root, PACOTE), zip: zipPath, files: [...files.keys()] };
}

export function parseArgs(argv) {
  const options = { out: undefined, endereco: undefined, roteiro: undefined, help: false };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--saida") options.out = argv[(index += 1)];
    else if (argument === "--endereco") options.endereco = argv[(index += 1)];
    else if (argument === "--roteiro") options.roteiro = argv[(index += 1)];
    else throw new Error(`Opção desconhecida: ${argument}`);
  }

  if (!options.help && !options.out) throw new Error("Informe --saida.");
  return options;
}

export async function run(argv, io = console) {
  let options;

  try {
    options = parseArgs(argv);
  } catch (error) {
    io.error(`${error.message}\n${USAGE}`);
    return 2;
  }

  if (options.help) {
    io.log(USAGE);
    return 0;
  }

  try {
    const markdown = await readFile(options.roteiro ?? ROTEIRO_PADRAO, "utf8");
    const written = await writePackage(buildPackage(markdown, { endereco: options.endereco }), options.out);

    io.log(`Pacote com ${written.files.length} arquivos em ${written.folder}`);
    io.log(`Zip: ${written.zip}`);
    return 0;
  } catch (error) {
    io.error(`Não foi possível montar o pacote: ${error.message}`);
    return 1;
  }
}
