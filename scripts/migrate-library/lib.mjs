// Migração em lote da biblioteca DXF/DWG da empresa para bibliotecas JSON do CAD-WEB (MVP 5.5).
// A conversão em si é do pacote @cad-web/cad-library; este módulo só cuida do que é de Node: percorrer pastas,
// chamar o conversor de DWG, gravar os arquivos e publicar na nuvem.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, extname, join, relative, resolve, sep } from "node:path";
import { convertDwgToDxf } from "@cad-web/cad-dwg";
import { loadDwgFromDisk } from "@cad-web/cad-dwg/node";
import { LIBRARY_DISCIPLINES, blockLibraryFileName, convertDwgInputs, formatMigrationReport, migrateDxfFiles, serializeBlockLibrary } from "@cad-web/cad-library";

export const USAGE = `Uso: node scripts/migrate-library/migrate-library.mjs <pasta-de-origem> --out <pasta-de-saida> [opções]

Converte os arquivos DWG e DXF de uma pasta em bibliotecas .cadlib.json.
Cada pasta de primeiro nível vira uma biblioteca; as subpastas viram categorias.

Opções:
  --out <pasta>        onde gravar as bibliotecas e o relatório (obrigatório, salvo com --dry-run)
  --mode <modo>        auto (padrão) | blocks (cada BLOCK é um símbolo) | file (cada arquivo é um símbolo)
  --group <modo>       folder (padrão: uma biblioteca por pasta) | single (tudo numa só)
  --name <nome>        nome da biblioteca única (--group single) ou dos arquivos soltos na raiz
  --discipline <id>    ${LIBRARY_DISCIPLINES.map((item) => item.id).join(" | ")} (padrão: deduzida das pastas)
  --unit <un>          mm | cm | m | in — unidade dos arquivos sem unidade declarada (padrão: mm)
  --force-unit <un>    mm | cm | m | in — unidade imposta a todos os arquivos, mesmo aos que declaram outra
  --version <texto>    versão das bibliotecas (padrão 1.0.0)
  --oda <caminho>      opcional: converte os DWG com o ODA File Converter em vez do leitor embutido
                       (ou defina ODA_FILE_CONVERTER)
  --publish <url>      publica na nuvem do CAD-WEB (ex.: https://app.suaempresa.com); credenciais em
                       CADWEB_TOKEN ou CADWEB_EMAIL + CADWEB_PASSWORD
  --visibility <v>     tenant (padrão: toda a empresa) | private (só quem publica)
  --update             com --publish, atualiza a biblioteca de mesmo nome já publicada (padrão: pula)
  --dry-run            só mostra o relatório; não grava nem publica
  --help               esta ajuda
`;

const FLAGS_WITH_VALUE = new Set(["out", "mode", "group", "name", "discipline", "unit", "force-unit", "version", "oda", "publish", "visibility"]);
const BOOLEAN_FLAGS = new Set(["update", "dry-run", "help"]);

export function parseArgs(argv) {
  const options = {};
  const positional = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }

    const key = arg.slice(2);

    if (BOOLEAN_FLAGS.has(key)) {
      options[key] = true;
    } else if (FLAGS_WITH_VALUE.has(key)) {
      const value = argv[index + 1];

      if (value === undefined || value.startsWith("--")) {
        throw new Error(`A opção --${key} precisa de um valor.`);
      }

      options[key] = value;
      index += 1;
    } else {
      throw new Error(`Opção desconhecida: --${key}`);
    }
  }

  const oneOf = (key, allowed) => {
    if (options[key] !== undefined && !allowed.includes(options[key])) {
      throw new Error(`--${key} deve ser um de: ${allowed.join(", ")}.`);
    }
  };

  oneOf("mode", ["auto", "blocks", "file"]);
  oneOf("group", ["folder", "single"]);
  oneOf("unit", ["mm", "cm", "m", "in"]);
  oneOf("force-unit", ["mm", "cm", "m", "in"]);
  oneOf("visibility", ["tenant", "private"]);
  oneOf("discipline", LIBRARY_DISCIPLINES.map((item) => item.id));

  if (positional.length > 1) {
    throw new Error(`Informe uma só pasta de origem (recebi ${positional.length}).`);
  }

  return { options, source: positional[0] };
}

/** Lista os arquivos .dxf e .dwg da pasta (recursivo), com o caminho relativo em "/". */
export async function collectFiles(root) {
  const found = [];

  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

    for (const entry of entries) {
      const absolute = join(directory, entry.name);

      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".")) {
          await walk(absolute);
        }
      } else if (entry.isFile() && [".dxf", ".dwg"].includes(extname(entry.name).toLowerCase())) {
        found.push({ absolute, path: relative(root, absolute).split(sep).join("/") });
      }
    }
  }

  await walk(root);
  return found;
}

function runProcess(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolvePromise(output) : reject(new Error(`${command} terminou com código ${code}. ${output.trim().slice(-400)}`))));
  });
}

function onPath(name, env) {
  return (env.PATH ?? "").split(delimiter).some((directory) => directory !== "" && existsSync(join(directory, name)));
}

/**
 * Converte todos os DWG da pasta com o ODA File Converter e devolve a pasta com os DXF resultantes (mesma estrutura).
 * Sintaxe do conversor: ODAFileConverter <entrada> <saída> <versão> <DXF|DWG|DXB> <recursivo 0|1> <auditar 0|1> [filtro].
 * No Linux sem tela, usa xvfb-run quando existir (o conversor precisa de um display).
 */
export async function convertDwgFiles(odaPath, sourceRoot, env = process.env) {
  const outputRoot = await mkdtemp(join(tmpdir(), "cadweb-dwg-"));
  const args = [resolve(sourceRoot), outputRoot, "ACAD2018", "DXF", "1", "1", "*.DWG"];
  const needsDisplay = process.platform === "linux" && !env.DISPLAY && onPath("xvfb-run", env);

  if (needsDisplay) {
    await runProcess("xvfb-run", ["-a", odaPath, ...args]);
  } else {
    await runProcess(odaPath, args);
  }

  return outputRoot;
}

/**
 * Lê os arquivos para a migração. Com o ODA File Converter informado, o DWG entra pelo DXF que ele produzir; os
 * demais DWG entram como estão, para o leitor embutido. Se existir `x.dxf` ao lado de `x.dwg`, vale o DXF original.
 */
export async function loadInputs(sourceRoot, { oda, env = process.env, log = () => undefined } = {}) {
  const files = await collectFiles(sourceRoot);
  const inputs = [];
  const dxfPaths = new Set(files.filter((file) => file.path.toLowerCase().endsWith(".dxf")).map((file) => file.path.toLowerCase()));
  const dwgs = files.filter((file) => file.path.toLowerCase().endsWith(".dwg"));
  let converted = null;
  let cleanup = async () => undefined;

  if (dwgs.length > 0 && oda !== undefined) {
    log(`Convertendo ${dwgs.length} DWG com ${oda}...`);
    const outputRoot = await convertDwgFiles(oda, sourceRoot, env);
    cleanup = () => rm(outputRoot, { recursive: true, force: true });
    converted = await collectFiles(outputRoot);
  }

  const convertedByPath = new Map((converted ?? []).map((file) => [file.path.toLowerCase(), file]));

  for (const file of files) {
    const lower = file.path.toLowerCase();

    if (lower.endsWith(".dxf")) {
      inputs.push({ path: file.path, content: new Uint8Array(await readFile(file.absolute)) });
      continue;
    }

    const asDxf = `${file.path.slice(0, -4)}.dxf`;

    if (dxfPaths.has(asDxf.toLowerCase())) {
      continue;
    }

    const result = convertedByPath.get(asDxf.toLowerCase());

    if (result !== undefined) {
      // Mantém o nome do DWG nos caminhos do relatório e na descrição dos blocos.
      inputs.push({ path: asDxf, content: new Uint8Array(await readFile(result.absolute)) });
    } else {
      inputs.push({ path: file.path, content: new Uint8Array(await readFile(file.absolute)) });
    }
  }

  return { inputs, cleanup };
}

export async function writeOutputs(outDir, result) {
  await mkdir(outDir, { recursive: true });
  const written = [];

  for (const library of result.libraries) {
    const name = blockLibraryFileName(library);
    await writeFile(join(outDir, name), `${serializeBlockLibrary(library)}\n`, "utf8");
    written.push(name);
  }

  await writeFile(join(outDir, "relatorio-migracao.json"), `${JSON.stringify(result.report, null, 2)}\n`, "utf8");
  await writeFile(join(outDir, "relatorio-migracao.txt"), `${formatMigrationReport(result.report)}\n`, "utf8");
  return written;
}

async function request(base, path, { method = "GET", body, token } = {}) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  const data = text === "" ? null : JSON.parse(text);

  if (!response.ok) {
    throw new Error(`${method} ${path}: ${response.status} ${data?.message ?? data?.error ?? ""}`.trim());
  }

  return data;
}

/** Publica as bibliotecas na nuvem. Retorna uma linha de resultado por biblioteca. */
export async function publishLibraries(baseUrl, libraries, { env = process.env, visibility = "tenant", update = false } = {}) {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  let token = env.CADWEB_TOKEN;

  if (token === undefined || token === "") {
    if (!env.CADWEB_EMAIL || !env.CADWEB_PASSWORD) {
      throw new Error("Para publicar, defina CADWEB_TOKEN ou CADWEB_EMAIL e CADWEB_PASSWORD no ambiente.");
    }

    token = (await request(base, "api/v1/auth/login", { method: "POST", body: { email: env.CADWEB_EMAIL, password: env.CADWEB_PASSWORD } })).token;
  }

  const existing = (await request(base, "api/v1/libraries", { token })).libraries;
  const byName = new Map(existing.map((entry) => [entry.name.toLowerCase(), entry]));
  const results = [];

  for (const library of libraries) {
    const current = byName.get(library.name.toLowerCase());

    try {
      if (current === undefined) {
        await request(base, "api/v1/libraries", { method: "POST", token, body: { library, visibility } });
        results.push({ name: library.name, status: "created" });
      } else if (update) {
        await request(base, `api/v1/libraries/${current.id}`, { method: "PUT", token, body: { baseRevision: current.revision, library, visibility } });
        results.push({ name: library.name, status: "updated" });
      } else {
        results.push({ name: library.name, status: "skipped", message: "já existe na nuvem (use --update para atualizar)" });
      }
    } catch (error) {
      results.push({ name: library.name, status: "failed", message: error instanceof Error ? error.message : String(error) });
    }
  }

  return results;
}

/** Executa a migração. Devolve o código de saída; `io.log`/`io.error` recebem as mensagens. */
export async function run(argv, { env = process.env, log = console.log, error = console.error } = {}) {
  let parsed;

  try {
    parsed = parseArgs(argv);
  } catch (problem) {
    error(`${problem.message}\n\n${USAGE}`);
    return 2;
  }

  const { options, source } = parsed;

  if (options.help === true || source === undefined) {
    (options.help === true ? log : error)(USAGE);
    return options.help === true ? 0 : 2;
  }

  if (options["dry-run"] !== true && options.out === undefined) {
    error(`Informe --out <pasta> (ou use --dry-run).\n\n${USAGE}`);
    return 2;
  }

  if (!existsSync(source)) {
    error(`Pasta de origem não encontrada: ${source}`);
    return 2;
  }

  const oda = options.oda ?? env.ODA_FILE_CONVERTER;
  const { inputs, cleanup } = await loadInputs(source, { ...(oda !== undefined ? { oda } : {}), env, log });

  try {
    if (inputs.length === 0) {
      error("Nenhum arquivo .dxf ou .dwg encontrado.");
      return 1;
    }

    log(`Lendo ${inputs.length} arquivo(s)...`);

    if (inputs.some((input) => input.path.toLowerCase().endsWith(".dwg"))) {
      await loadDwgFromDisk();
    }

    const prepared = await convertDwgInputs(inputs, async (content) => (await convertDwgToDxf(content)).dxf);
    const result = migrateDxfFiles(
      prepared.filter((input) => input.content.length > 0 || input.path.toLowerCase().endsWith(".dwg")),
      {
        ...(options.mode !== undefined ? { mode: options.mode } : {}),
        ...(options.group !== undefined ? { grouping: options.group } : {}),
        ...(options.name !== undefined ? { libraryName: options.name } : {}),
        ...(options.discipline !== undefined ? { discipline: options.discipline } : {}),
        ...(options.unit !== undefined ? { assumeUnit: options.unit } : {}),
        ...(options["force-unit"] !== undefined ? { forceUnit: options["force-unit"] } : {}),
        ...(options.version !== undefined ? { version: options.version } : {})
      }
    );

    log(`\n${formatMigrationReport(result.report)}\n`);

    if (options["dry-run"] === true) {
      log("Simulação: nada foi gravado.");
      return result.report.totals.blocks > 0 ? 0 : 1;
    }

    const written = await writeOutputs(options.out, result);
    log(`Gravados em ${options.out}: ${written.join(", ")} e relatorio-migracao.{txt,json}`);
    let exit = result.report.totals.failed > 0 ? 3 : 0;

    if (options.publish !== undefined) {
      const published = await publishLibraries(options.publish, result.libraries, { env, visibility: options.visibility ?? "tenant", update: options.update === true });

      for (const item of published) {
        log(`Nuvem: ${item.name} — ${item.status}${item.message !== undefined ? ` (${item.message})` : ""}`);
      }

      if (published.some((item) => item.status === "failed")) {
        exit = 3;
      }
    }

    return result.report.totals.blocks === 0 ? 1 : exit;
  } finally {
    await cleanup();
  }
}
