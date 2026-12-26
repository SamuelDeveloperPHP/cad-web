#!/usr/bin/env node
// Migra a biblioteca DXF/DWG da empresa para bibliotecas JSON do CAD-WEB. Ver `--help`.
// Requer os pacotes compilados (`npx tsc -b`). Documentação: docs/MVP 5.5 — Migração da biblioteca DXF e DWG.md
import { run } from "./lib.mjs";

process.exitCode = await run(process.argv.slice(2));
