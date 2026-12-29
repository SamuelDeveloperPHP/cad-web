// Conferência em lote dos desenhos reais da empresa: abre cada DXF/DWG como o editor abre, faz as idas e voltas
// (formato nativo e DXF), gera o PDF para comparar com o AutoCAD e escreve um relatório. Tudo local.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isAbsolute, join, relative, resolve } from "node:path";
import { createPlotPdf, createDxfExport, parseCadDocument, parseDxfDocumentWithReport, serializeCadDocument } from "@cad-web/cad-io";
import { convertDwgToDxf, isDwg } from "@cad-web/cad-dwg";
import { loadDwgFromDisk } from "@cad-web/cad-dwg/node";
import { collectFiles } from "../migrate-library/lib.mjs";

export const USAGE = `Uso: npm run homologacao:desenhos -- <pasta-dos-desenhos> --saida <pasta-do-relatorio> [opções]
  --unidade mm|cm|m|in|ft   unidade dos arquivos que não declaram a sua (padrão: mm)
  --sem-pdf                 não gera os PDFs de comparação`;

const UNITS = new Set(["mm", "cm", "dm", "m", "in", "ft"]);

export function parseArgs(argv) {
  const options = { source: undefined, out: undefined, unit: undefined, pdf: true, help: false };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--sem-pdf") options.pdf = false;
    else if (argument === "--saida") options.out = argv[(index += 1)];
    else if (argument === "--unidade") {
      options.unit = argv[(index += 1)];
      if (!UNITS.has(options.unit)) throw new Error(`Unidade inválida: ${options.unit}`);
    } else if (argument.startsWith("-")) throw new Error(`Opção desconhecida: ${argument}`);
    else if (options.source === undefined) options.source = argument;
    else throw new Error(`Argumento a mais: ${argument}`);
  }

  if (!options.help && (!options.source || !options.out)) throw new Error("Informe a pasta dos desenhos e --saida.");
  return options;
}

const countByType = (entities) => {
  const counts = {};
  for (const entity of entities) counts[entity.type] = (counts[entity.type] ?? 0) + 1;
  return counts;
};

// Compara quantidades por tipo; devolve as diferenças em texto ("line 10→9").
export function differences(before, after) {
  const a = countByType(before);
  const b = countByType(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .sort()
    .filter((type) => (a[type] ?? 0) !== (b[type] ?? 0))
    .map((type) => `${type} ${a[type] ?? 0}→${b[type] ?? 0}`);
}

let dwgReady = null;

export async function checkDrawing(bytes, { unit, pdf = true } = {}) {
  const started = Date.now();
  const result = { format: "DXF", status: "ok", entities: 0, byType: {}, layers: 0, blocks: 0, unit: "", skipped: {}, notes: [], pdf: null, seconds: 0 };
  const attention = (note) => {
    result.notes.push(note);
    if (result.status === "ok") result.status = "atenção";
  };
  // Cada etapa falha sozinha: um PDF que não sai não esconde o resultado da importação.
  const step = async (name, action) => {
    try {
      await action();
    } catch (error) {
      result.status = "falhou";
      result.notes.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  let document = null;

  await step("abrir", async () => {
    let source = bytes;

    if (isDwg(bytes)) {
      result.format = "DWG";
      await (dwgReady ??= loadDwgFromDisk());
      const converted = await convertDwgToDxf(bytes);
      result.format = `DWG ${converted.release}`;
      for (const warning of converted.warnings) attention(`leitor de DWG: ${warning}`);
      source = converted.dxf;
    }

    const imported = parseDxfDocumentWithReport(source, unit ? { unitlessUnit: unit } : {});
    document = imported.document;
    const { report } = imported;
    Object.assign(result, {
      entities: document.entities.length,
      byType: countByType(document.entities),
      layers: report.layers,
      blocks: report.blocks,
      unit: report.unitDeclared ? report.sourceUnit : "não declarada",
      skipped: report.skipped
    });
    // O aviso de unidade tem o seu texto abaixo; o do importador repetiria a mesma coisa.
    for (const warning of report.warnings) if (report.unitDeclared || !warning.includes("$INSUNITS")) attention(warning);
    const skipped = Object.entries(report.skipped);
    if (skipped.length > 0) attention(`ficaram de fora: ${skipped.map(([type, count]) => `${type} (${count})`).join(", ")}`);
    if (!report.unitDeclared) attention(`o arquivo não declara a unidade (aberto em ${unit ?? "mm"}): conferir uma medida conhecida`);
    if (document.entities.length === 0) attention("nenhum objeto foi importado");
  });

  if (document !== null) {
    await step("salvar e reabrir", async () => {
      const changed = differences(document.entities, parseCadDocument(serializeCadDocument(document)).entities);
      if (changed.length > 0) attention(`salvar e reabrir mudou: ${changed.join(", ")}`);
    });
    await step("exportar DXF e reimportar", async () => {
      const text = [...createDxfExport(document, { version: "R2018" }).chunks].join("");
      const changed = differences(document.entities, parseDxfDocumentWithReport(text).document.entities);
      if (changed.length > 0) attention(`ida e volta em DXF mudou: ${changed.join(", ")}`);
    });
    if (pdf && document.entities.length > 0) {
      await step("gerar PDF", async () => {
        const plot = await createPlotPdf(document, {
          area: { kind: "extents" },
          // As mesmas fontes que o app embute (latim estendido, grego, cirílico e símbolos); árabe, hebraico e CJK só saem como imagem no navegador.
          fonts: (style) => readFile(fileURLToPath(new URL(`../../apps/web/public/fonts/${style === "bold" ? "dejavu-sans-bold" : "dejavu-sans"}.ttf`, import.meta.url))),
          layout: { paper: { format: "A1", orientation: "auto" }, scale: { kind: "fit" }, marginMm: 10, center: true, tile: false }
        });
        result.pdf = plot.bytes;
        for (const warning of plot.warnings) attention(`PDF: ${warning}`);
      });
    }
  }

  result.seconds = Math.round((Date.now() - started) / 100) / 10;
  return result;
}

const cell = (value) => String(value).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const csvCell = (value) => {
  const text = String(value);
  // Nome de arquivo que começa como fórmula não pode ser executado pela planilha.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[;"\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function reportMarkdown(results) {
  const total = (status) => results.filter((entry) => entry.status === status).length;
  const lines = [
    "# Conferência dos desenhos",
    "",
    `${results.length} arquivo(s): ${total("ok")} ok, ${total("atenção")} com atenção, ${total("falhou")} com falha.`,
    "",
    "| Arquivo | Formato | Situação | Objetos | Camadas | Blocos | Unidade | Segundos |",
    "| --- | --- | --- | ---: | ---: | ---: | --- | ---: |",
    ...results.map((r) => `| ${cell(r.path)} | ${r.format} | ${r.status} | ${r.entities} | ${r.layers} | ${r.blocks} | ${cell(r.unit)} | ${r.seconds} |`),
    ""
  ];

  for (const r of results.filter((entry) => entry.notes.length > 0)) {
    lines.push(`## ${r.path}`, "", ...r.notes.map((note) => `- ${note}`), "");
    lines.push(`Objetos por tipo: ${Object.entries(r.byType).map(([type, count]) => `${type} ${count}`).join(", ") || "nenhum"}.`, "");
  }

  lines.push(
    "A conferência automática não vê o desenho: compare cada PDF de `pdf/` com a plotagem do mesmo arquivo no AutoCAD.",
    ""
  );
  return lines.join("\n");
}

export function reportCsv(results) {
  const header = ["arquivo", "formato", "situacao", "objetos", "camadas", "blocos", "unidade", "segundos", "observacoes", "conferido_por", "aprovado"];
  const rows = results.map((r) => [r.path, r.format, r.status, r.entities, r.layers, r.blocks, r.unit, String(r.seconds).replace(".", ","), r.notes.join(" | "), "", ""]);
  // BOM e ponto e vírgula: abre direto no Excel em português.
  return `﻿${[header, ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n")}\r\n`;
}

export async function run(argv, { log = console.log, error = console.error } = {}) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (problem) {
    error(`${problem.message}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    log(USAGE);
    return 0;
  }

  const source = resolve(options.source);
  const out = resolve(options.out);
  const inside = relative(source, out);
  if (inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))) {
    error("A pasta do relatório precisa ficar fora da pasta dos desenhos.");
    return 2;
  }

  let files;
  try {
    files = await collectFiles(source);
  } catch (problem) {
    error(`Não foi possível ler ${source}: ${problem.message}`);
    return 2;
  }
  if (files.length === 0) {
    error("Nenhum DXF ou DWG encontrado.");
    return 2;
  }

  await mkdir(join(out, "pdf"), { recursive: true });
  const results = [];

  for (const [index, file] of files.entries()) {
    const result = { path: file.path, ...(await checkDrawing(new Uint8Array(await readFile(file.absolute)), options)) };
    if (result.pdf) await writeFile(join(out, "pdf", `${file.path.replace(/[\\/]/g, "__")}.pdf`), result.pdf);
    delete result.pdf;
    results.push(result);
    log(`[${index + 1}/${files.length}] ${result.status.padEnd(8)} ${file.path}`);
  }

  await writeFile(join(out, "relatorio.md"), reportMarkdown(results), "utf8");
  await writeFile(join(out, "relatorio.csv"), reportCsv(results), "utf8");
  log(`Relatório em ${join(out, "relatorio.md")}`);
  return results.some((result) => result.status === "falhou") ? 1 : 0;
}
