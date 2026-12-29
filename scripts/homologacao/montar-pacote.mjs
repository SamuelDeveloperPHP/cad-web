// Monta o pacote de homologação para a equipe (planilhas por disciplina, ficha, registro e termo). Ver `--help`.
// Só usa o Node e o `fflate`; não precisa dos pacotes compilados. Documentação: docs/MVP 8.8 — Homologação.md
import { run } from "./pacote.mjs";

process.exitCode = await run(process.argv.slice(2));
