import { migrateDxfFiles, type MigrationInput, type MigrationOptions, type MigrationResult } from "@cad-web/cad-library";

/**
 * Worker da migração de DXF para biblioteca: ler dezenas de arquivos DXF levaria segundos de tarefa contínua na
 * thread principal. Só chama o cad-library (sem DOM, sem React).
 */
export type LibraryMigrateRequest = Readonly<{ inputs: ReadonlyArray<MigrationInput>; options: MigrationOptions }>;
export type LibraryMigrateResponse = Readonly<{ kind: "done"; result: MigrationResult } | { kind: "error"; message: string }>;

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<LibraryMigrateRequest>) => void) | null;
  postMessage: (message: LibraryMigrateResponse) => void;
};

scope.onmessage = (event) => {
  try {
    scope.postMessage({ kind: "done", result: migrateDxfFiles(event.data.inputs, event.data.options) });
  } catch (error) {
    scope.postMessage({ kind: "error", message: error instanceof Error ? error.message : "Erro inesperado na migração." });
  }
};
