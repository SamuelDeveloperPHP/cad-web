import type { BlockDefinition, CadDocument, CadEntity, CadLayer } from "@cad-web/cad-core";
import { dimensionPrimitives, transformEntityByMatrix } from "@cad-web/cad-core";
import { decodeDxfBytes, parseDxfDocumentWithReport } from "@cad-web/cad-io";
import { scaleMatrix } from "@cad-web/cad-geometry";
import { sameDefinition } from "./equality";
import { createBlockLibrary, libraryBlockFromDocument, slug, validateBlockLibrary } from "./library";
import { normalizeSearchText } from "./search";
import { BlockLibraryError, type BlockLibrary, type LibraryBlock, type LibraryDiscipline } from "./types";

/**
 * Migração de bibliotecas DXF para bibliotecas JSON (MVP 5.5). Este módulo é puro: recebe o conteúdo dos arquivos
 * (a leitura de pastas fica no script ou no app) e devolve as bibliotecas e um relatório do que foi migrado.
 *
 * Duas formas de biblioteca existem nas empresas e as duas são tratadas:
 *  - "blocks": o DXF é uma prancha de símbolos, com cada símbolo definido como bloco (BLOCK/ENDBLK);
 *  - "file": o DXF é um símbolo só, desenhado no espaço modelo (um arquivo por símbolo); o nome do arquivo vira o
 *    nome do bloco.
 * No modo "auto" um arquivo sem blocos é "file" e um arquivo com blocos é "blocks".
 *
 * As camadas do DXF não viajam com o bloco da biblioteca (o desenho de destino tem as suas): cada entidade passa a
 * herdar a camada da inserção e leva consigo a cor que a camada dava, para o símbolo não mudar de aparência.
 */

export type MigrationMode = "auto" | "blocks" | "file";
export type MigrationGrouping = "folder" | "single";
export type MigrationUnit = "mm" | "cm" | "m" | "in";

export type MigrationInput = Readonly<{
  // Caminho relativo do arquivo dentro da pasta migrada (separadores "/" ou "\\"); as pastas viram categorias.
  path: string;
  content: string | Uint8Array;
  // O conteúdo já é DXF, ainda que o caminho termine em .dwg (ver convertDwgInputs).
  format?: "dxf";
  // Falha ao preparar o arquivo: ele entra no relatório como erro, com esta mensagem.
  error?: string;
}>;

// Converte o conteúdo de um DWG em DXF. É injetado por quem chama: este pacote não depende do leitor de DWG.
export type DwgConverter = (content: Uint8Array) => Promise<Uint8Array>;

export type MigrationOptions = Readonly<{
  mode?: MigrationMode;
  // "folder": uma biblioteca por pasta de primeiro nível; "single": tudo numa só.
  grouping?: MigrationGrouping;
  // Nome da biblioteca única ("single") ou da que recebe os arquivos soltos na raiz.
  libraryName?: string;
  // Força a disciplina; sem ela, é deduzida do nome das pastas.
  discipline?: LibraryDiscipline;
  version?: string;
  // Prefixo do id das bibliotecas geradas (padrão "migrada."): evita colidir com as embutidas e faz migrar de novo
  // a mesma pasta gerar os mesmos ids (a biblioteca anterior é substituída em vez de duplicada).
  idPrefix?: string;
  // Unidade assumida para arquivos sem $INSUNITS (o padrão do DXF sem unidade é milímetro).
  assumeUnit?: MigrationUnit;
  // Unidade imposta a todos os arquivos, mesmo aos que declaram outra (declaração errada).
  forceUnit?: MigrationUnit;
}>;

export type MigrationFileStatus = "migrated" | "empty" | "failed" | "needs-conversion" | "ignored";

export type MigrationFileReport = Readonly<{
  path: string;
  status: MigrationFileStatus;
  mode?: "blocks" | "file";
  blocks: number;
  message?: string;
  warnings: ReadonlyArray<string>;
}>;

export type MigrationLibrarySummary = Readonly<{ id: string; name: string; discipline: LibraryDiscipline; blocks: number; categories: number }>;

export type MigrationReport = Readonly<{
  files: ReadonlyArray<MigrationFileReport>;
  libraries: ReadonlyArray<MigrationLibrarySummary>;
  totals: Readonly<{
    files: number;
    migrated: number;
    failed: number;
    empty: number;
    needsConversion: number;
    ignored: number;
    blocks: number;
    // Blocos iguais a outro da mesma biblioteca (descartados) e blocos renomeados por nome repetido com conteúdo diferente.
    duplicates: number;
    renamed: number;
  }>;
}>;

export type MigrationResult = Readonly<{ libraries: ReadonlyArray<BlockLibrary>; report: MigrationReport }>;

const MAX_BLOCKS_PER_LIBRARY = 5000;
const INHERIT_LAYER_ID = "layer_0";
const UNIT_FACTORS: Readonly<Record<MigrationUnit, number>> = { mm: 1, cm: 10, m: 1000, in: 25.4 };
// A cor branca/preta do DXF é "a cor do desenho": não é gravada, para o símbolo seguir o tema e a camada de destino.
const THEME_COLORS = new Set(["#ffffff", "#000000", "#fff", "#000"]);

// ------------------------------------------------------------------------------------------------
// Nomes, pastas e disciplinas
// ------------------------------------------------------------------------------------------------

export function normalizeMigrationPath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/");
}

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function baseNameOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? name : name.slice(0, dot);
}

// "tomada_2P-10A" → "tomada 2P 10A": o título que a pessoa lê na biblioteca.
export function prettifyName(raw: string): string {
  const spaced = raw.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return spaced === "" ? raw : spaced;
}

// Caracteres que o AutoCAD não aceita em nome de bloco.
export function sanitizeBlockName(raw: string): string {
  const cleaned = raw.replace(/[<>/\\":;?*|,=`]/g, "_").replace(/\s+/g, " ").trim();
  return (cleaned === "" ? "Bloco" : cleaned).slice(0, 100);
}

const DISCIPLINE_KEYWORDS: ReadonlyArray<Readonly<{ discipline: LibraryDiscipline; pattern: RegExp }>> = [
  { discipline: "eletrica", pattern: /\b(eletric\w*|eletr\w*|elet|instalacoes? eletric\w*|iluminacao|luminaria\w*|tomada\w*|quadro\w* de|diagrama unifilar|unifilar|spda|cabeamento)\b/ },
  { discipline: "hidraulica", pattern: /\b(hidr\w*|agua|esgoto|pluvia\w*|sanitari\w*|incendio|gas|tubulac\w*|registro\w*|valvula\w*|bomba\w*)\b/ },
  { discipline: "mecanica", pattern: /\b(mecanic\w*|mec|parafuso\w*|rolamento\w*|eixo\w*|engrenagem\w*|usinagem|soldagem|fixador\w*|eletromecanic\w*|hvac|ar condicionado)\b/ },
  { discipline: "civil", pattern: /\b(civil|arquitet\w*|estrutur\w*|topografi\w*|terraplanagem|esquadria\w*|porta\w*|janela\w*|mobiliario|movel|moveis|paisagismo)\b/ }
];

// Disciplina deduzida das palavras do caminho (as pastas de cima valem mais); "geral" se nada reconhecer.
export function detectDiscipline(path: string): LibraryDiscipline {
  const parts = normalizeSearchText(path).split("/");

  for (const part of parts) {
    const text = part.replace(/[_\-.]+/g, " ");

    for (const { discipline, pattern } of DISCIPLINE_KEYWORDS) {
      if (pattern.test(text)) {
        return discipline;
      }
    }
  }

  return "geral";
}

function wordsOf(value: string): string[] {
  return normalizeSearchText(value)
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !/^\d+$/.test(word));
}

function unique<T>(values: ReadonlyArray<T>): T[] {
  return [...new Set(values)];
}

// ------------------------------------------------------------------------------------------------
// Extração dos blocos de um DXF
// ------------------------------------------------------------------------------------------------

type Stats = { hiddenDropped: number; dimensionsExploded: number; unsupported: number };

type Extracted = Readonly<{ definition: BlockDefinition; dependencies: ReadonlyArray<BlockDefinition> }>;

function isThemeColor(color: string | undefined): boolean {
  return color === undefined || color === "" || THEME_COLORS.has(color.toLowerCase());
}

// Troca a camada pela herança e grava a cor que a camada dava; descarta o que estava em camada oculta.
function bakeEntities(entities: ReadonlyArray<CadEntity>, layers: ReadonlyMap<string, CadLayer>, document: CadDocument, stats: Stats): CadEntity[] {
  const out: CadEntity[] = [];

  for (const entity of entities) {
    if (entity.type === "dimension") {
      // A cota depende dos estilos do desenho de origem; vira linhas e texto (o que se vê), na mesma camada.
      stats.dimensionsExploded += 1;
      out.push(...bakeEntities(dimensionPrimitives(entity, document), layers, document, stats));
      continue;
    }

    const layer = layers.get(entity.layerId);

    if (layer !== undefined && !layer.visible) {
      stats.hiddenDropped += 1;
      continue;
    }

    // A biblioteca não leva camadas: tipo e espessura de linha da camada de origem passam para o objeto.
    const lineType = entity.lineType ?? layer?.lineType;
    const lineThickness = entity.lineThickness ?? layer?.lineThickness;
    const lineStyle = { ...(lineType !== undefined ? { lineType } : {}), ...(lineThickness !== undefined ? { lineThickness } : {}) };

    if (layer === undefined || entity.layerId === INHERIT_LAYER_ID) {
      out.push({ ...entity, ...lineStyle, layerId: INHERIT_LAYER_ID } as CadEntity);
      continue;
    }

    const color = entity.color ?? (isThemeColor(layer.color) ? undefined : layer.color);
    out.push({ ...entity, ...lineStyle, layerId: INHERIT_LAYER_ID, ...(color !== undefined ? { color } : {}) } as CadEntity);
  }

  return out;
}

// Ids estáveis e únicos por definição: o mesmo símbolo gera o mesmo JSON, venha de que arquivo vier.
function renumberIds(definition: BlockDefinition): BlockDefinition {
  const prefix = slug(definition.name);
  return { ...definition, entities: definition.entities.map((entity, index) => ({ ...entity, id: `${prefix}:${index + 1}` }) as CadEntity) };
}

function scaleDefinition(definition: BlockDefinition, factor: number): BlockDefinition {
  if (factor === 1) {
    return definition;
  }

  const matrix = scaleMatrix(factor);
  const entities = definition.entities.flatMap((entity): CadEntity[] => {
    if (entity.type === "block") {
      // O conteúdo da inserção já é escalado na definição dela; aqui só a posição acompanha.
      return [{ ...entity, position: { x: entity.position.x * factor, y: entity.position.y * factor } }];
    }

    const moved = transformEntityByMatrix(entity, matrix);
    return moved === null ? [] : [moved];
  });

  return { ...definition, basePoint: { x: definition.basePoint.x * factor, y: definition.basePoint.y * factor }, entities };
}

// $INSBASE: o ponto de inserção que o AutoCAD grava quando o desenho é salvo para ser inserido (WBLOCK).
function readInsertionBase(source: string | Uint8Array, scale: number): { x: number; y: number } {
  const text = typeof source === "string" ? source : decodeDxfBytes(source);
  const match = /\$INSBASE\s*\r?\n\s*10\s*\r?\n\s*([-+0-9.eE]+)\s*\r?\n\s*20\s*\r?\n\s*([-+0-9.eE]+)/.exec(text);

  if (match === null) {
    return { x: 0, y: 0 };
  }

  const x = Number(match[1]) * scale;
  const y = -Number(match[2]) * scale;
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) && y !== 0 ? y : 0 };
}

type FileExtraction = Readonly<{
  mode: "blocks" | "file";
  blocks: ReadonlyArray<Readonly<{ extracted: Extracted; origin: "block" | "file" }>>;
  warnings: ReadonlyArray<string>;
}>;

/**
 * Prepara os DWG para a migração, convertendo cada um em DXF (o caminho continua com .dwg, para o relatório e a
 * descrição dos blocos). Quando existe `x.dxf` ao lado de `x.dwg`, vale o DXF original e o DWG sai da lista.
 */
export async function convertDwgInputs(inputs: ReadonlyArray<MigrationInput>, convert: DwgConverter): Promise<MigrationInput[]> {
  const key = (path: string): string => normalizeMigrationPath(path).toLowerCase();
  const dxfPaths = new Set(inputs.filter((input) => extensionOf(key(input.path)) === "dxf").map((input) => key(input.path)));
  const prepared: MigrationInput[] = [];

  // Um arquivo por vez: a conversão é síncrona no WebAssembly e usa bastante memória.
  for (const input of inputs) {
    if (extensionOf(key(input.path)) !== "dwg" || input.format === "dxf" || typeof input.content === "string" || input.content.length === 0) {
      prepared.push(input);
      continue;
    }

    if (dxfPaths.has(key(input.path).replace(/dwg$/, "dxf"))) {
      continue;
    }

    try {
      prepared.push({ path: input.path, content: await convert(input.content), format: "dxf" });
    } catch (error) {
      prepared.push({ ...input, error: error instanceof Error ? error.message : "Não foi possível ler o DWG." });
    }
  }

  return prepared;
}

/**
 * Blocos de biblioteca de um DXF já lido. `chosen` força o modo; em "auto" um arquivo sem blocos é um símbolo só.
 * Cada resultado leva as definições aninhadas de que depende, já com camadas e ids normalizados.
 */
export function extractLibraryBlocks(
  source: string | Uint8Array,
  fileName: string,
  options: Readonly<{ mode?: MigrationMode; assumeUnit?: MigrationUnit; forceUnit?: MigrationUnit }> = {}
): FileExtraction {
  const { document, report } = parseDxfDocumentWithReport(source, { forcedUnit: options.forceUnit });
  const warnings: string[] = [...report.warnings];
  const stats: Stats = { hiddenDropped: 0, dimensionsExploded: 0, unsupported: 0 };
  const layers = new Map(document.layers.map((layer) => [layer.id, layer]));
  const sourceBlocks = (document.blocks ?? []).filter((block) => block.entities.length > 0);
  const requested = options.mode ?? "auto";
  const mode: "blocks" | "file" = requested === "auto" ? (sourceBlocks.length > 0 ? "blocks" : "file") : requested;
  const factor = report.sourceUnit === "unspecified" && options.assumeUnit !== undefined ? UNIT_FACTORS[options.assumeUnit] : 1;

  if (factor !== 1) {
    warnings.push(`Arquivo sem unidade: assumido em ${options.assumeUnit} (escala ${factor}).`);
  }

  // Definições do desenho com camadas assadas; dependências saem daqui.
  const baked = sourceBlocks.map((block) => scaleDefinition({ ...block, entities: bakeEntities(block.entities, layers, document, stats) }, factor));
  const loose = document.entities.filter((entity) => entity.type !== "block");
  const bakedByName = new Map(baked.map((block) => [block.name, block]));

  const finish = (definition: BlockDefinition): Extracted => {
    const pool: BlockDefinition[] = [...baked.filter((block) => block.name !== definition.name), definition];
    const probe: CadDocument = { ...document, blocks: pool };
    const entry = libraryBlockFromDocument(probe, definition.name, { category: "x" })!;
    const dependencies = (entry.dependencies ?? []).map(renumberIds);
    return { definition: renumberIds(definition), dependencies };
  };

  const results: Array<{ extracted: Extracted; origin: "block" | "file" }> = [];

  if (mode === "blocks") {
    for (const block of baked) {
      if (block.entities.length > 0) {
        results.push({ extracted: finish(block), origin: "block" });
      }
    }

    if (loose.length > 0 && requested === "auto") {
      warnings.push(`${loose.length} objeto(s) soltos no espaço modelo não foram migrados (o arquivo tem blocos); use o modo "file" para tratar o arquivo como um símbolo só.`);
    }
  } else {
    const entities = bakeEntities(document.entities, layers, document, stats);
    const insertion = readInsertionBase(source, report.scaleToMillimeters);
    const definition = scaleDefinition({ name: sanitizeBlockName(prettifyName(baseNameOf(fileName))), basePoint: insertion, entities }, factor);

    // Referências a blocos que o arquivo não define já foram descartadas pela importação.
    if (definition.entities.length > 0) {
      const missing = definition.entities.flatMap((entity) => (entity.type === "block" && !bakedByName.has(entity.blockName) ? [entity.blockName] : []));

      if (missing.length > 0) {
        warnings.push(`Blocos aninhados ausentes: ${unique(missing).join(", ")}.`);
      }

      results.push({ extracted: finish(definition), origin: "file" });
    }
  }

  if (stats.hiddenDropped > 0) {
    warnings.push(`${stats.hiddenDropped} objeto(s) em camada oculta ou congelada não foram migrados.`);
  }

  if (stats.dimensionsExploded > 0) {
    warnings.push(`${stats.dimensionsExploded} cota(s) viraram linhas e texto (a biblioteca não leva estilos de cota).`);
  }

  for (const [type, count] of Object.entries(report.skipped)) {
    warnings.push(`${count} objeto(s) do tipo ${type} não são suportados e ficaram de fora.`);
  }

  return { mode, blocks: results, warnings };
}

// ------------------------------------------------------------------------------------------------
// Migração em lote
// ------------------------------------------------------------------------------------------------

type Candidate = {
  path: string;
  folders: string[];
  fileBase: string;
  extracted: Extracted;
  origin: "block" | "file";
  groupKey: string;
  groupName: string;
  discipline: LibraryDiscipline;
};

function uniqueName(base: string, taken: ReadonlySet<string>): string {
  let suffix = 2;
  let candidate = `${base}_${suffix}`;

  while (taken.has(candidate.toLowerCase())) {
    suffix += 1;
    candidate = `${base}_${suffix}`;
  }

  return candidate;
}

function categoryOf(candidate: Candidate, multiBlockFile: boolean): string {
  // Pasta de primeiro nível é a biblioteca; as demais viram a categoria. Prancha com vários símbolos usa o nome do arquivo.
  const parts = [...candidate.folders];

  if (multiBlockFile) {
    parts.push(prettifyName(candidate.fileBase));
  }

  return parts.length === 0 ? "Geral" : parts.map(prettifyName).join(" · ");
}

/**
 * Converte os arquivos em bibliotecas. Nunca lança por causa de um arquivo ruim: ele entra no relatório como "failed"
 * e os demais seguem. Os DWG precisam passar antes por convertDwgInputs; sem isso aparecem como "needs-conversion".
 */
export function migrateDxfFiles(inputs: ReadonlyArray<MigrationInput>, options: MigrationOptions = {}): MigrationResult {
  const grouping = options.grouping ?? "folder";
  const fileReports: MigrationFileReport[] = [];
  const candidates: Candidate[] = [];
  const sorted = [...inputs].map((input) => ({ ...input, path: normalizeMigrationPath(input.path) })).sort((a, b) => a.path.localeCompare(b.path, "pt-BR"));

  for (const input of sorted) {
    const extension = extensionOf(input.path);

    if (input.error !== undefined) {
      fileReports.push({ path: input.path, status: "failed", blocks: 0, message: input.error, warnings: [] });
      continue;
    }

    if (extension === "dwg" && input.format !== "dxf") {
      fileReports.push({ path: input.path, status: "needs-conversion", blocks: 0, message: "DWG não convertido para DXF.", warnings: [] });
      continue;
    }

    if (extension !== "dxf" && input.format !== "dxf") {
      fileReports.push({ path: input.path, status: "ignored", blocks: 0, message: "Não é um arquivo DXF.", warnings: [] });
      continue;
    }

    const segments = input.path.split("/");
    const folders = segments.slice(0, -1);

    try {
      const extraction = extractLibraryBlocks(input.content, input.path, {
        ...(options.mode !== undefined ? { mode: options.mode } : {}),
        ...(options.assumeUnit !== undefined ? { assumeUnit: options.assumeUnit } : {}),
        ...(options.forceUnit !== undefined ? { forceUnit: options.forceUnit } : {})
      });

      if (extraction.blocks.length === 0) {
        fileReports.push({ path: input.path, status: "empty", mode: extraction.mode, blocks: 0, message: "Nenhum símbolo encontrado no arquivo.", warnings: extraction.warnings });
        continue;
      }

      const top = grouping === "folder" ? folders[0] : undefined;
      const groupName = top !== undefined ? prettifyName(top) : (options.libraryName?.trim() || "Biblioteca migrada");
      const rest = top !== undefined ? folders.slice(1) : grouping === "single" ? folders : [];
      const discipline = options.discipline ?? detectDiscipline(top !== undefined ? input.path : `${options.libraryName ?? ""}/${folders.join("/")}`);

      for (const block of extraction.blocks) {
        candidates.push({
          path: input.path,
          folders: rest,
          fileBase: baseNameOf(input.path),
          extracted: block.extracted,
          origin: block.origin,
          groupKey: top !== undefined ? `dir:${normalizeSearchText(top)}` : "root",
          groupName,
          discipline
        });
      }

      fileReports.push({ path: input.path, status: "migrated", mode: extraction.mode, blocks: extraction.blocks.length, warnings: extraction.warnings });
    } catch (error) {
      fileReports.push({ path: input.path, status: "failed", blocks: 0, message: error instanceof Error ? error.message : "Erro desconhecido ao ler o arquivo.", warnings: [] });
    }
  }

  // Agrupa em bibliotecas, resolve nomes repetidos e monta os blocos.
  const groups = new Map<string, Candidate[]>();

  for (const candidate of candidates) {
    const key = grouping === "single" ? "single" : candidate.groupKey;
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }

  const fileBlockCount = new Map<string, number>();

  for (const candidate of candidates) {
    fileBlockCount.set(candidate.path, (fileBlockCount.get(candidate.path) ?? 0) + 1);
  }

  let duplicates = 0;
  let renamed = 0;
  const libraries: BlockLibrary[] = [];
  const invalid = new Map<string, string>();
  const takenLibraryIds = new Set<string>();

  for (const members of groups.values()) {
    const first = members[0]!;
    const names = new Map<string, BlockDefinition>();
    const ids = new Set<string>();
    const blocks: LibraryBlock[] = [];

    for (const candidate of members) {
      let { definition } = candidate.extracted;
      const lowered = definition.name.toLowerCase();
      const existing = names.get(lowered);
      const comparable = (value: BlockDefinition) => ({ ...value, name: "" });

      if (existing !== undefined) {
        // Mesmo nome e mesmo conteúdo: é o mesmo símbolo repetido em outro arquivo. Conteúdo diferente: renomeia.
        if (sameDefinition(comparable(existing), comparable(definition))) {
          duplicates += 1;
          continue;
        }

        definition = { ...definition, name: uniqueName(definition.name, new Set(names.keys())) };
        renamed += 1;
      }

      names.set(definition.name.toLowerCase(), definition);

      let id = slug(definition.name);
      let suffix = 2;

      while (ids.has(id)) {
        id = `${slug(definition.name)}-${suffix}`;
        suffix += 1;
      }

      ids.add(id);

      const multiBlockFile = candidate.origin === "block" && (fileBlockCount.get(candidate.path) ?? 0) > 1;
      const category = categoryOf(candidate, multiBlockFile);
      const title = prettifyName(definition.name);
      const tags = unique([...candidate.folders.flatMap(wordsOf), ...wordsOf(candidate.fileBase), ...wordsOf(title)]).slice(0, 10);
      const hasAttributes = definition.entities.some((entity) => entity.type === "text" && entity.attribute !== undefined);

      blocks.push({
        id,
        title,
        description: `Migrado de ${candidate.path}${candidate.origin === "block" ? ` (bloco ${candidate.extracted.definition.name})` : ""}.`,
        category,
        tags: hasAttributes ? unique([...tags, "atributos"]) : tags,
        definition: { ...definition, entities: definition.entities.map((entity, index) => ({ ...entity, id: `${slug(definition.name)}:${index + 1}` }) as CadEntity) },
        ...(candidate.extracted.dependencies.length > 0 ? { dependencies: candidate.extracted.dependencies } : {})
      });
    }

    const chunks = Math.max(1, Math.ceil(blocks.length / MAX_BLOCKS_PER_LIBRARY));

    for (let chunk = 0; chunk < chunks; chunk += 1) {
      const name = chunks === 1 ? first.groupName : `${first.groupName} (parte ${chunk + 1})`;
      const idBase = `${options.idPrefix ?? "migrada."}${slug(name)}`;
      let id = idBase;
      let suffix = 2;

      while (takenLibraryIds.has(id)) {
        id = `${idBase}-${suffix}`;
        suffix += 1;
      }

      takenLibraryIds.add(id);
      const library: BlockLibrary = {
        ...createBlockLibrary({ id, name, discipline: first.discipline, description: "Biblioteca migrada de arquivos DXF.", ...(options.version !== undefined ? { version: options.version } : {}) }),
        blocks: blocks.slice(chunk * MAX_BLOCKS_PER_LIBRARY, (chunk + 1) * MAX_BLOCKS_PER_LIBRARY)
      };

      try {
        libraries.push(validateBlockLibrary(library));
      } catch {
        // Um bloco inválido não pode derrubar o lote: separa os válidos e aponta o arquivo dos demais.
        const valid: LibraryBlock[] = [];

        for (const block of library.blocks) {
          try {
            validateBlockLibrary({ ...library, blocks: [block] });
            valid.push(block);
          } catch (blockError) {
            invalid.set(pathOfBlock(block), blockError instanceof BlockLibraryError ? blockError.message : "Bloco inválido.");
          }
        }

        if (valid.length > 0) {
          libraries.push(validateBlockLibrary({ ...library, blocks: valid }));
        }
      }
    }
  }

  const finalReports = fileReports.map((report) => (invalid.has(report.path) ? { ...report, status: "failed" as const, blocks: 0, message: invalid.get(report.path)! } : report));

  const migrated = finalReports.filter((report) => report.status === "migrated");
  const totalBlocks = libraries.reduce((sum, library) => sum + library.blocks.length, 0);

  return {
    libraries,
    report: {
      files: finalReports,
      libraries: libraries.map((library) => ({
        id: library.id,
        name: library.name,
        discipline: library.discipline,
        blocks: library.blocks.length,
        categories: new Set(library.blocks.map((block) => block.category)).size
      })),
      totals: {
        files: finalReports.length,
        migrated: migrated.length,
        failed: finalReports.filter((report) => report.status === "failed").length,
        empty: finalReports.filter((report) => report.status === "empty").length,
        needsConversion: finalReports.filter((report) => report.status === "needs-conversion").length,
        ignored: finalReports.filter((report) => report.status === "ignored").length,
        blocks: totalBlocks,
        duplicates,
        renamed
      }
    }
  };
}

// O caminho de origem vem da descrição ("Migrado de <caminho>..."); usado só para apontar o arquivo de um bloco inválido.
function pathOfBlock(block: LibraryBlock): string {
  const match = /^Migrado de (.*?)(?: \(bloco .*\))?\.$/.exec(block.description ?? "");
  return match?.[1] ?? "";
}

// Texto do relatório para o terminal e para guardar junto das bibliotecas.
export function formatMigrationReport(report: MigrationReport): string {
  const { totals } = report;
  const lines: string[] = [
    `Arquivos: ${totals.files} · migrados ${totals.migrated} · vazios ${totals.empty} · com erro ${totals.failed} · DWG a converter ${totals.needsConversion} · ignorados ${totals.ignored}`,
    `Blocos migrados: ${totals.blocks} (duplicados descartados ${totals.duplicates}, renomeados ${totals.renamed})`,
    ""
  ];

  for (const library of report.libraries) {
    lines.push(`Biblioteca "${library.name}" [${library.discipline}]: ${library.blocks} bloco(s) em ${library.categories} categoria(s)`);
  }

  const problems = report.files.filter((file) => file.status !== "migrated" || file.warnings.length > 0);

  if (problems.length > 0) {
    lines.push("", "Atenção:");

    for (const file of problems) {
      const label = file.status === "migrated" ? "aviso" : file.status === "needs-conversion" ? "converter" : file.status === "failed" ? "erro" : file.status === "empty" ? "vazio" : "ignorado";
      lines.push(`  [${label}] ${file.path}${file.message !== undefined ? ` — ${file.message}` : ""}`);

      for (const warning of file.warnings) {
        lines.push(`      · ${warning}`);
      }
    }
  }

  return lines.join("\n");
}

