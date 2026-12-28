import {
  analyzeAlignment,
  collectTerrainSource,
  planAlignmentDrawing,
  planContours,
  planPlatform,
  planSurfaceVolume,
  planSurveyImport,
  type AlignmentAnalysis,
  type AlignmentDrawing,
  type AlignmentDrawingGroup,
  type AnalysisOptions,
  type CadAlignment,
  type CadDocument,
  type CadPlatform,
  type ContourPlan,
  type ContourPlanOptions,
  type PlatformPlan,
  type ProgressReporter,
  type SurfaceVolumePlan,
  type SurfaceVolumeRequest,
  type SurveyImportOptions,
  type SurveyImportPlan,
  type SurveyPointInput,
  type TerrainLayers
} from "@cad-web/cad-core";
import { parseSurveyPoints, type SurveyParseOptions, type SurveyParseResult } from "@cad-web/cad-io";

/**
 * Cálculos pesados do desenho que rodam fora do fio principal (Web Worker). Cada trabalho é uma função pura do que
 * chega na requisição (documento e opções, tudo serializável) para um plano ou análise também serializável: quem pede
 * (o diálogo) só executa o comando com o resultado, no fio principal. O mesmo módulo atende o Worker e o fallback
 * sem Worker (testes e ambientes antigos), então os dois caminhos dão o mesmo resultado.
 *
 * Os relatores de andamento (`progress`) não atravessam o Worker: ele os injeta aqui, e as opções da requisição
 * não têm esse campo.
 */
export type ComputeResults = Readonly<{
  /** Pontos do texto de um arquivo CSV/TXT de levantamento. */
  surveyParse: SurveyParseResult;
  /** Entidades dos pontos do levantamento já convertidas pela georreferência. */
  surveyImport: SurveyImportPlan;
  /** Curvas de nível (e rótulos e TIN) de um levantamento. */
  contours: ContourPlan;
  /** Volume entre duas superfícies e o desenho dele. */
  surfaceVolume: SurfaceVolumePlan;
  /** Plataforma de terraplanagem contra o terreno. */
  platform: PlatformPlan;
  /** Perfil, seções e volumes de um alinhamento. */
  alignment: AlignmentAnalysis;
  /** Análise do alinhamento e os desenhos pedidos (planta, perfil, seções, volumes), sem alterar o documento. */
  alignmentDrawing: AlignmentDrawing;
}>;

export type ComputeKind = keyof ComputeResults;

export type ComputeRequests = Readonly<{
  surveyParse: Readonly<{ kind: "surveyParse"; text: string; options: SurveyParseOptions }>;
  surveyImport: Readonly<{ kind: "surveyImport"; document: CadDocument; points: ReadonlyArray<SurveyPointInput>; options: SurveyImportOptions }>;
  contours: Readonly<{
    kind: "contours";
    document: CadDocument;
    // Origem dos pontos: as entidades escolhidas ou as camadas do levantamento (sem nada, todos os pontos com cota).
    terrain: Readonly<{ entityIds?: ReadonlyArray<string>; layers?: TerrainLayers }>;
    options: Omit<ContourPlanOptions, "progress">;
  }>;
  surfaceVolume: Readonly<{ kind: "surfaceVolume"; document: CadDocument; request: Omit<SurfaceVolumeRequest, "progress"> }>;
  platform: Readonly<{ kind: "platform"; document: CadDocument; platform: CadPlatform; options?: Readonly<{ idPrefix?: string }> }>;
  alignment: Readonly<{ kind: "alignment"; document: CadDocument; alignment: CadAlignment; options?: Omit<AnalysisOptions, "progress"> }>;
  alignmentDrawing: Readonly<{ kind: "alignmentDrawing"; document: CadDocument; alignment: CadAlignment; groups: ReadonlyArray<AlignmentDrawingGroup> }>;
}>;

export type ComputeRequest = ComputeRequests[ComputeKind];
export type ComputeRequestOf<K extends ComputeKind> = ComputeRequests[K];
/** Resultado do pedido `R` (o `kind` do pedido escolhe o tipo do resultado). */
export type ComputeResultOf<R extends ComputeRequest> = ComputeResults[R["kind"]];

/** Andamento enviado à interface: a etapa em curso e a fração concluída (`null` = não mensurável). */
export type ComputeProgress = Readonly<{ stage: string; fraction: number | null }>;

/** Executa o trabalho e devolve o resultado; lança o erro do cálculo (a interface mostra a mensagem). */
export function runComputeJob<R extends ComputeRequest>(request: R, progress: ProgressReporter): ComputeResultOf<R> {
  // O estreitamento por `kind` não se propaga ao retorno genérico; o mapa de tipos acima garante a correspondência.
  const job: ComputeRequest = request;

  switch (job.kind) {
    case "surveyParse": {
      progress("Lendo os pontos do arquivo", null);
      return parseSurveyPoints(job.text, job.options) as ComputeResultOf<R>;
    }
    case "surveyImport": {
      progress("Convertendo os pontos pela georreferência", null);
      return planSurveyImport(job.document, job.points, job.options) as ComputeResultOf<R>;
    }
    case "contours": {
      progress("Lendo os pontos do terreno", 0.01);
      const source = collectTerrainSource(job.document, job.terrain.entityIds, job.terrain.layers);

      return planContours(job.document, source, { ...job.options, progress }) as ComputeResultOf<R>;
    }
    case "surfaceVolume":
      return planSurfaceVolume(job.document, { ...job.request, progress }) as ComputeResultOf<R>;
    case "platform":
      return planPlatform(job.document, job.platform, { ...job.options, progress }) as ComputeResultOf<R>;
    case "alignment":
      return analyzeAlignment(job.document, job.alignment, { ...job.options, progress }) as ComputeResultOf<R>;
    case "alignmentDrawing":
      return planAlignmentDrawing(job.document, job.alignment, job.groups, { progress }) as ComputeResultOf<R>;
  }
}
