import { convertDwgToDxf } from "@cad-web/cad-dwg";
import { convertDwgInputs, migrateDxfFiles, type MigrationInput, type MigrationOptions, type MigrationResult } from "@cad-web/cad-library";

/**
 * Worker da migração de DWG/DXF para biblioteca: ler dezenas de arquivos levaria segundos de tarefa contínua na
 * thread principal. Só chama o cad-dwg e o cad-library (sem DOM, sem React).
 */
export type LibraryMigrateRequest = Readonly<{ inputs: ReadonlyArray<MigrationInput>; options: MigrationOptions }>;
export type LibraryMigrateResponse = Readonly<{ kind: "done"; result: MigrationResult } | { kind: "error"; message: string }>;

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<LibraryMigrateRequest>) => void) | null;
  postMessage: (message: LibraryMigrateResponse) => void;
};

scope.onmessage = async (event) => {
  try {
    const inputs = await convertDwgInputs(event.data.inputs, async (content) => (await convertDwgToDxf(content)).dxf);
    scope.postMessage({ kind: "done", result: migrateDxfFiles(inputs, event.data.options) });
  } catch (error) {
    scope.postMessage({ kind: "error", message: error instanceof Error ? error.message : "Erro inesperado na migração." });
  }
};
