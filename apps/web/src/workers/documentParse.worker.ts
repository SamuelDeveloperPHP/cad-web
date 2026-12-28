import type { CadDocument, CadEntity } from "@cad-web/cad-core";
import { parseCadDocument, type DxfImportReport, type DxfUnitlessUnit } from "@cad-web/cad-io";
import { readDrawing, type DwgSummary } from "../services/readDrawing";

/**
 * Worker que interpreta documentos fora da thread principal: DWG ou DXF importado e JSON recarregado do IndexedDB. A
 * análise de arquivos de dezenas de MB levava segundos de tarefa contínua e congelava a interface. O worker só
 * chama o cad-dwg e o cad-io (sem DOM, sem React).
 *
 * O resultado volta em partes: um cabeçalho (documento sem entidades, mais o relatório do DXF) e lotes de entidades.
 * Uma única mensagem com milhões de objetos levaria centenas de milissegundos para ser desserializada na thread
 * principal; em lotes, cada desserialização é curta e a interface respira entre elas.
 */
export type DocumentParseRequest = Readonly<
  | { kind: "drawing"; buffer: ArrayBuffer; documentId: string; unitlessUnit?: DxfUnitlessUnit | undefined }
  | { kind: "json"; source: string }
>;
export type DocumentParseResponse = Readonly<
  | { kind: "header"; document: CadDocument; report: DxfImportReport | null; dwg: DwgSummary | null }
  | { kind: "entities"; entities: ReadonlyArray<CadEntity> }
  | { kind: "done" }
  | { kind: "error"; message: string }
>;

// Entidades por mensagem: equilibra o número de mensagens e a duração de cada desserialização.
const ENTITIES_PER_MESSAGE = 2000;

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<DocumentParseRequest>) => void) | null;
  postMessage: (message: DocumentParseResponse) => void;
};

scope.onmessage = async (event) => {
  try {
    const request = event.data;
    let document: CadDocument;
    let report: DxfImportReport | null = null;
    let dwg: DwgSummary | null = null;

    if (request.kind === "drawing") {
      const result = await readDrawing(new Uint8Array(request.buffer), { documentId: request.documentId, unitlessUnit: request.unitlessUnit });
      document = result.document;
      report = result.report;
      dwg = result.dwg;
    } else {
      document = parseCadDocument(request.source);
    }

    scope.postMessage({ kind: "header", document: { ...document, entities: [] }, report, dwg });

    for (let start = 0; start < document.entities.length; start += ENTITIES_PER_MESSAGE) {
      scope.postMessage({ kind: "entities", entities: document.entities.slice(start, start + ENTITIES_PER_MESSAGE) });
    }

    scope.postMessage({ kind: "done" });
  } catch (error) {
    scope.postMessage({ kind: "error", message: error instanceof Error ? error.message : "Unexpected error while reading the file." });
  }
};
