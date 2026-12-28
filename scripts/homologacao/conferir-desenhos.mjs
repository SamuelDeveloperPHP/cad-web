// Confere os desenhos reais da empresa para a homologação. Ver `--help`.
// Requer os pacotes compilados (`npx tsc -b`). Documentação: docs/MVP 8.8 — Homologação.md
import { run } from "./lib.mjs";

process.exitCode = await run(process.argv.slice(2));
