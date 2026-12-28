import type { CadDocument, CadEntity } from "@cad-web/cad-core";
import { parseCadDocument, type DxfImportReport, type DxfUnitlessUnit } from "@cad-web/cad-io";
import type { DrawingImportResult, DwgSummary } from "./readDrawing";
import type { DocumentParseRequest, DocumentParseResponse } from "../workers/documentParse.worker";

/**
 * Análise de documentos fora da thread principal (Web Worker). Sem Worker (testes, ambientes antigos) a análise
 * cai para a thread principal com o mesmo resultado.
 */
function parseInWorker(request: DocumentParseRequest, transfer: Transferable[]): Promise<Readonly<{ document: CadDocument; report: DxfImportReport | null; dwg: DwgSummary | null }>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../workers/documentParse.worker.ts", import.meta.url), { type: "module" });
    let header: Extract<DocumentParseResponse, { kind: "header" }> | null = null;
    const entities: CadEntity[] = [];

    const fail = (message: string) => {
      worker.terminate();
      reject(new Error(message));
    };

    worker.onmessage = (event: MessageEvent<DocumentParseResponse>) => {
      const message = event.data;

      if (message.kind === "header") {
        header = message;
      } else if (message.kind === "entities") {
        for (const entity of message.entities) {
          entities.push(entity);
        }
      } else if (message.kind === "done" && header !== null) {
        worker.terminate();
        resolve({ document: { ...header.document, entities }, report: header.report, dwg: header.dwg });
      } else if (message.kind === "error") {
        fail(message.message);
      }
    };
    worker.onerror = (event) => fail(event.message || "A leitura do arquivo falhou.");

    worker.postMessage(request, transfer);
  });
}

// DWG ou DXF, reconhecidos pelo conteúdo. A decodificação do texto do DXF é feita pelo importador.
export async function parseDrawingBuffer(buffer: ArrayBuffer, documentId: string, forcedUnit?: DxfUnitlessUnit): Promise<DrawingImportResult> {
  if (typeof Worker === "undefined") {
    const { readDrawing } = await import("./readDrawing");
    return readDrawing(new Uint8Array(buffer), { documentId, forcedUnit });
  }

  // O buffer é transferido (sem cópia) para o worker.
  const { document, report, dwg } = await parseInWorker({ kind: "drawing", buffer, documentId, forcedUnit }, [buffer]);

  if (report === null) {
    throw new Error("A leitura do desenho não devolveu o resumo da importação.");
  }

  return { document, report, dwg };
}

// JSON nativo (documento persistido ou arquivo aberto).
export async function parseJsonDocument(source: string): Promise<CadDocument> {
  if (typeof Worker === "undefined") {
    return parseCadDocument(source);
  }

  return (await parseInWorker({ kind: "json", source }, [])).document;
}
