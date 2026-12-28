import { convertDwgInputs, migrateDxfFiles, type MigrationInput, type MigrationOptions, type MigrationResult } from "@cad-web/cad-library";
import type { LibraryMigrateRequest, LibraryMigrateResponse } from "../workers/libraryMigrate.worker";

/** Lê os arquivos escolhidos; "Pasta/Sub/x.dxf" perde o nome da pasta escolhida, para as subpastas virarem bibliotecas. */
export async function readMigrationFiles(files: ReadonlyArray<File>): Promise<MigrationInput[]> {
  const inputs: MigrationInput[] = [];

  for (const file of files) {
    const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? "";
    const path = relative === "" ? file.name : relative.split("/").slice(1).join("/") || file.name;

    inputs.push({ path, content: new Uint8Array(await file.arrayBuffer()) });
  }

  return inputs;
}

/** Roda a migração em um Worker (sem Worker, na thread principal, com o mesmo resultado). */
export function runLibraryMigration(inputs: ReadonlyArray<MigrationInput>, options: MigrationOptions): Promise<MigrationResult> {
  if (typeof Worker === "undefined") {
    return import("@cad-web/cad-dwg")
      .then(({ convertDwgToDxf }) => convertDwgInputs(inputs, async (content) => (await convertDwgToDxf(content)).dxf))
      .then((prepared) => migrateDxfFiles(prepared, options));
  }

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../workers/libraryMigrate.worker.ts", import.meta.url), { type: "module" });

    worker.onmessage = (event: MessageEvent<LibraryMigrateResponse>) => {
      worker.terminate();

      if (event.data.kind === "done") {
        resolve(event.data.result);
      } else {
        reject(new Error(event.data.message));
      }
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || "A migração falhou."));
    };

    const request: LibraryMigrateRequest = { inputs, options };
    worker.postMessage(request);
  });
}
