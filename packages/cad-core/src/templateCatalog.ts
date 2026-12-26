import type { DimensionArrowType } from "@cad-web/cad-geometry";
import type { DocumentTemplate, TemplateDimensionStyle, TemplateDiscipline, TemplateLayer } from "./documentTemplate";
import { millimetersToThickness, type LineType } from "./lineTypes";

/**
 * Catálogo embutido de templates por disciplina. As espessuras e os tipos de linha seguem a NBR 8403 (largura
 * larga/estreita na razão 1:2, série 0,13 · 0,18 · 0,25 · 0,35 · 0,5 · 0,7 · 1,0 · 1,4 · 2,0 mm) e as cotas, a
 * NBR 10126 (texto de 2,5 ou 3,5 mm no papel, linha de extensão 2 mm além da linha de cota, afastamento de 1 mm).
 * Os NOMES e as CORES das camadas não são fixados por norma: são convenções de escritório, tomadas como ponto de
 * partida e editáveis ("Salvar como template" guarda as da empresa). As cores só distinguem as camadas na tela;
 * a espessura de plotagem vem da espessura da camada, não da cor.
 */

const NBR_8403 = "ABNT NBR 8403 (linhas)";
const NBR_10067 = "ABNT NBR 10067 (representação)";
const NBR_10126 = "ABNT NBR 10126 (cotagem)";
const NBR_13142 = "ABNT NBR 13142 (dobramento de cópia)";
const NBR_8196 = "ABNT NBR 8196 (escalas)";

function layer(name: string, color: string, widthMm: number, lineType: LineType, description: string): TemplateLayer {
  return {
    name,
    color,
    ...(lineType !== "solid" ? { lineType } : {}),
    lineThickness: millimetersToThickness(widthMm),
    description
  };
}

// Estilos de cota da NBR 10126, em mm de papel (a escala de plotagem os leva para o desenho).
function dimensionStyles(arrowType: DimensionArrowType, precision: number, unitSuffix: string): ReadonlyArray<TemplateDimensionStyle> {
  return [
    {
      id: "abnt_2_5",
      name: "ABNT 2,5",
      textHeight: 2.5,
      arrowSize: 2.5,
      extensionOffset: 1,
      extensionOvershoot: 2,
      precision,
      unitSuffix,
      arrowType
    },
    {
      id: "abnt_3_5",
      name: "ABNT 3,5",
      textHeight: 3.5,
      arrowSize: 3,
      extensionOffset: 1,
      extensionOvershoot: 2,
      precision,
      unitSuffix,
      arrowType
    }
  ];
}

const COMMON_DIM_AND_TEXT = (dimColor: string): ReadonlyArray<TemplateLayer> => [
  layer("COTAS", dimColor, 0.25, "solid", "Linhas de cota, de extensão e textos de cota (linha contínua estreita)."),
  layer("TEXTOS", "#ffffff", 0.25, "solid", "Textos, notas e legendas."),
  layer("HACHURAS", "#8c8c8c", 0.18, "solid", "Hachuras de corte e preenchimentos (linha contínua estreita)."),
  layer("MOLDURA", "#ffffff", 0.7, "solid", "Margem e moldura da folha.")
];

const GENERAL: DocumentTemplate = {
  id: "abnt-geral",
  name: "Geral — desenho técnico ABNT",
  description: "Tipos de linha da NBR 8403 (contorno, arestas ocultas, eixos, cortes, cotas) e cotas da NBR 10126. Serve de base para qualquer disciplina.",
  discipline: "general",
  standards: [NBR_8403, NBR_10067, NBR_10126, NBR_13142, NBR_8196],
  units: "mm",
  displayUnit: "mm",
  layers: [
    layer("CONTORNO", "#ff0000", 0.5, "solid", "Contornos e arestas visíveis (linha contínua larga)."),
    layer("ARESTAS-OCULTAS", "#ffa500", 0.25, "hidden", "Contornos e arestas não visíveis (tracejada estreita)."),
    layer("EIXOS", "#00ffff", 0.25, "center", "Eixos, linhas de centro e de simetria (traço e ponto estreita)."),
    layer("CORTES", "#ff00ff", 0.5, "center", "Planos de corte e de seção (traço e ponto, larga nas extremidades)."),
    layer("PECAS-ADJACENTES", "#8c8c8c", 0.25, "dashdot", "Contornos de peças adjacentes e posições limites."),
    layer("LINHAS-AUXILIARES", "#4d7fff", 0.13, "solid", "Construção e referências, que não são plotadas em geral."),
    ...COMMON_DIM_AND_TEXT("#00ff00")
  ],
  activeLayerName: "CONTORNO",
  dimensionStyles: dimensionStyles("arrow", 2, ""),
  activeDimensionStyleId: "abnt_2_5",
  plotScale: 1,
  sheet: { format: "A3", orientation: "landscape" }
};

const CIVIL: DocumentTemplate = {
  id: "abnt-civil-arquitetura",
  name: "Civil e arquitetura",
  description: "Plantas, cortes e fachadas em centímetros, com paredes em linha larga, esquadrias, estrutura, projeções tracejadas e cotas com traço oblíquo. Escala 1:50 por padrão.",
  discipline: "civil",
  standards: [NBR_8403, NBR_10067, NBR_10126, NBR_8196, "ABNT NBR 6492 (projetos de arquitetura)", NBR_13142],
  units: "mm",
  displayUnit: "cm",
  layers: [
    layer("ARQ-PAREDES", "#ff0000", 0.7, "solid", "Paredes cortadas pelo plano da planta (linha larga)."),
    layer("ARQ-PAREDES-BAIXAS", "#ff6a00", 0.35, "solid", "Muretas, platibandas e peitoris vistos."),
    layer("ARQ-ESQUADRIAS", "#ffff00", 0.35, "solid", "Portas e janelas, com o arco de abertura."),
    layer("ARQ-ESTRUTURA", "#a52a2a", 0.5, "solid", "Pilares, vigas e lajes em planta."),
    layer("ARQ-PROJECOES", "#ffa500", 0.25, "dashed", "Beirais, marquises e elementos acima do plano de corte (tracejada)."),
    layer("ARQ-PISOS", "#8c8c8c", 0.18, "solid", "Paginação de piso e acabamentos."),
    layer("ARQ-MOBILIARIO", "#00ff7f", 0.18, "solid", "Mobiliário e equipamentos."),
    layer("ARQ-LOUCAS-METAIS", "#00ffff", 0.25, "solid", "Louças, metais e aparelhos sanitários."),
    layer("ARQ-COBERTURA", "#c0c0c0", 0.35, "solid", "Telhado, caimentos e calhas."),
    layer("ARQ-NIVEIS", "#ff00ff", 0.25, "solid", "Níveis, cotas de altura e indicações de corte."),
    layer("ARQ-EIXOS", "#00ffff", 0.25, "center", "Eixos da estrutura e da modulação (traço e ponto estreita)."),
    layer("ARQ-TERRENO", "#ffa500", 0.5, "dashdot", "Divisas do terreno e recuos."),
    ...COMMON_DIM_AND_TEXT("#00ff00")
  ],
  activeLayerName: "ARQ-PAREDES",
  dimensionStyles: dimensionStyles("tick", 0, ""),
  activeDimensionStyleId: "abnt_2_5",
  plotScale: 50,
  sheet: { format: "A1", orientation: "landscape", revisionRows: 3 }
};

const ELECTRICAL: DocumentTemplate = {
  id: "abnt-eletrica",
  name: "Elétrica",
  description: "Instalações elétricas prediais: base de arquitetura esmaecida, eletrodutos de teto e de piso, fiação, pontos e quadros. Escala 1:50 por padrão.",
  discipline: "electrical",
  standards: [NBR_8403, NBR_10126, NBR_8196, "ABNT NBR 5444 (símbolos gráficos)", "ABNT NBR 5410 (baixa tensão)"],
  units: "mm",
  displayUnit: "cm",
  layers: [
    layer("ARQ-BASE", "#8c8c8c", 0.18, "solid", "Arquitetura de fundo, em linha estreita para não competir com o projeto."),
    layer("ELE-ELETRODUTOS-TETO", "#ffff00", 0.35, "solid", "Eletrodutos embutidos no teto ou na parede."),
    layer("ELE-ELETRODUTOS-PISO", "#ffa500", 0.35, "dashed", "Eletrodutos embutidos no piso (tracejada)."),
    layer("ELE-FIACAO", "#00ffff", 0.25, "solid", "Condutores (fase, neutro, retorno e terra)."),
    layer("ELE-ILUMINACAO", "#ffffff", 0.35, "solid", "Pontos de iluminação."),
    layer("ELE-TOMADAS", "#00ff7f", 0.35, "solid", "Tomadas de uso geral e específico."),
    layer("ELE-INTERRUPTORES", "#ff00ff", 0.35, "solid", "Interruptores e dimmers."),
    layer("ELE-QUADROS", "#ff0000", 0.5, "solid", "Quadros de distribuição e caixas de passagem."),
    layer("ELE-CIRCUITOS", "#4d7fff", 0.25, "solid", "Numeração e identificação dos circuitos."),
    layer("ELE-UNIFILAR", "#ff6a00", 0.35, "solid", "Diagrama unifilar."),
    ...COMMON_DIM_AND_TEXT("#00ff00")
  ],
  activeLayerName: "ELE-ELETRODUTOS-TETO",
  dimensionStyles: dimensionStyles("tick", 0, ""),
  activeDimensionStyleId: "abnt_2_5",
  plotScale: 50,
  sheet: { format: "A1", orientation: "landscape", revisionRows: 3 }
};

const HYDRAULIC: DocumentTemplate = {
  id: "abnt-hidraulica",
  name: "Hidráulica",
  description: "Água fria e quente, esgoto, ventilação, águas pluviais e incêndio, com tipos de linha por sistema. Escala 1:50 por padrão.",
  discipline: "hydraulic",
  standards: [NBR_8403, NBR_10126, NBR_8196, "ABNT NBR 5626 (água fria)", "ABNT NBR 7198 (água quente)", "ABNT NBR 8160 (esgoto sanitário)"],
  units: "mm",
  displayUnit: "cm",
  layers: [
    layer("ARQ-BASE", "#8c8c8c", 0.18, "solid", "Arquitetura de fundo, em linha estreita."),
    layer("HID-AGUA-FRIA", "#0000ff", 0.35, "solid", "Tubulação de água fria."),
    layer("HID-AGUA-QUENTE", "#ff0000", 0.35, "dashed", "Tubulação de água quente (tracejada)."),
    layer("HID-ESGOTO", "#a52a2a", 0.5, "solid", "Coletores e ramais de esgoto sanitário."),
    layer("HID-VENTILACAO", "#c08040", 0.35, "dashed", "Colunas e ramais de ventilação (tracejada)."),
    layer("HID-PLUVIAL", "#00aa00", 0.35, "dashdot", "Águas pluviais: calhas, condutores e coletores."),
    layer("HID-INCENDIO", "#ff6a00", 0.5, "solid", "Hidrantes, extintores e rede de incêndio."),
    layer("HID-GAS", "#ffff00", 0.35, "dashed", "Rede de gás (tracejada)."),
    layer("HID-PECAS", "#00ffff", 0.25, "solid", "Conexões, registros e aparelhos."),
    layer("HID-DIAMETROS", "#4d7fff", 0.25, "solid", "Diâmetros, declividades e cotas de nível das tubulações."),
    ...COMMON_DIM_AND_TEXT("#00ff00")
  ],
  activeLayerName: "HID-AGUA-FRIA",
  dimensionStyles: dimensionStyles("tick", 0, ""),
  activeDimensionStyleId: "abnt_2_5",
  plotScale: 50,
  sheet: { format: "A1", orientation: "landscape", revisionRows: 3 }
};

const MECHANICAL: DocumentTemplate = {
  id: "abnt-mecanica",
  name: "Mecânica",
  description: "Peças e conjuntos em milímetros, escala 1:1: contorno largo, arestas ocultas, eixos, cortes, hachuras e cotas com seta.",
  discipline: "mechanical",
  standards: [NBR_8403, NBR_10067, NBR_10126, NBR_8196, "ABNT NBR 12298 (hachuras)", NBR_13142],
  units: "mm",
  displayUnit: "mm",
  layers: [
    layer("CONTORNO", "#ff0000", 0.5, "solid", "Contornos e arestas visíveis (linha contínua larga)."),
    layer("ARESTAS-OCULTAS", "#ffa500", 0.25, "hidden", "Arestas não visíveis (tracejada estreita)."),
    layer("EIXOS", "#00ffff", 0.25, "center", "Eixos e linhas de centro (traço e ponto estreita)."),
    layer("CORTES", "#ff00ff", 0.5, "center", "Indicação dos planos de corte e de seção."),
    layer("TRATAMENTO", "#ffff00", 0.5, "dashdot", "Indicação de tratamento térmico ou superficial (traço e ponto larga)."),
    layer("PECAS-ADJACENTES", "#8c8c8c", 0.25, "dashdot", "Peças adjacentes e posições extremas."),
    layer("ROSCAS", "#4d7fff", 0.25, "solid", "Fundo de rosca e linhas de chamada."),
    layer("LINHAS-AUXILIARES", "#00aa00", 0.13, "solid", "Construção e referências."),
    layer("NOTAS", "#ffffff", 0.25, "solid", "Notas, tolerâncias e acabamento superficial."),
    ...COMMON_DIM_AND_TEXT("#00ff00")
  ],
  activeLayerName: "CONTORNO",
  dimensionStyles: dimensionStyles("arrow", 2, ""),
  activeDimensionStyleId: "abnt_2_5",
  plotScale: 1,
  sheet: { format: "A3", orientation: "landscape", revisionRows: 3 }
};

export const TEMPLATE_CATALOG: ReadonlyArray<DocumentTemplate> = Object.freeze([GENERAL, CIVIL, ELECTRICAL, HYDRAULIC, MECHANICAL]);

export function findCatalogTemplate(id: string): DocumentTemplate | undefined {
  return TEMPLATE_CATALOG.find((template) => template.id === id);
}

export function catalogTemplatesByDiscipline(discipline: TemplateDiscipline): ReadonlyArray<DocumentTemplate> {
  return TEMPLATE_CATALOG.filter((template) => template.discipline === discipline);
}
