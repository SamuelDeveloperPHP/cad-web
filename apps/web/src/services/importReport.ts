import { describeDxfUnit, type DxfImportReport } from "@cad-web/cad-io";
import type { DwgSummary } from "./readDrawing";

const number = (value: number): string => value.toLocaleString("pt-BR", { maximumFractionDigits: 7 });
const count = (value: number, one: string, many: string): string => `${number(value)} ${value === 1 ? one : many}`;

// Título e linhas do resumo mostrado depois de importar um DWG ou DXF.
export function describeDrawingImport(fileName: string, report: DxfImportReport, dwg: DwgSummary | null): Readonly<{ title: string; lines: ReadonlyArray<string> }> {
  const skipped = Object.entries(report.skipped).map(([type, total]) => `${number(total)} × ${type}`);
  const scale = report.scaleToMillimeters === 1 ? "" : `, ×${number(report.scaleToMillimeters)} para mm`;

  return {
    title: `${dwg === null ? "DXF" : "DWG"} importado: ${fileName}`,
    lines: [
      `${count(report.entities, "objeto", "objetos")}, ${count(report.blocks, "bloco", "blocos")}, ${count(report.layers, "camada", "camadas")} (unidade: ${describeDxfUnit(report.sourceUnit)}${scale}).`,
      ...(report.layouts !== undefined && report.layouts > 0 ? [`${count(report.layouts, "layout", "layouts")} de papel com ${count(report.viewports ?? 0, "janela", "janelas")}.`] : []),
      // Os avisos do leitor de DWG vêm da biblioteca de terceiros, que só escreve em inglês.
      ...(dwg === null ? [] : [`Versão do DWG: AutoCAD ${dwg.release}.`, ...dwg.warnings.map((warning) => `Aviso do leitor de DWG (em inglês): ${warning}`)]),
      ...(report.images !== undefined && report.images > 0 ? [`${count(report.images, "imagem raster", "imagens raster")}: o arquivo guarda só o caminho de cada imagem. Escolha os arquivos na janela Imagens (Inserir → Arquivos) para vê-las; sem eles aparece só a moldura.`] : []),
      ...(report.xrefs !== undefined && report.xrefs > 0 ? [`${count(report.xrefs, "referência externa", "referências externas")} (XREF): o arquivo guarda só o caminho de cada uma. Abra Inserir → Gerenciar e escolha os arquivos (ou a pasta onde estão) para ver o conteúdo; sem eles a referência aparece como faltando.`] : []),
      ...(report.clippedInserts !== undefined && report.clippedInserts > 0 ? [`${count(report.clippedInserts, "inserção recortada", "inserções recortadas")} (XCLIP): o recorte foi mantido.`] : []),
      ...(skipped.length > 0 ? [`Ignorados ou simplificados: ${skipped.join(", ")}.`] : []),
      ...report.warnings
    ]
  };
}
