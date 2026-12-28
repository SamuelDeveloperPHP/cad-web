// Recompila o WebAssembly de rust/ para wasm/. Os arquivos gerados são versionados (o app, os testes e o Docker
// não dependem do Rust), então só é preciso rodar quando o código Rust ou a versão das bibliotecas mudar.
//
// Requisitos: Rust (rustup) com o alvo wasm32-unknown-unknown e o wasm-bindgen-cli na MESMA versão de rust/Cargo.toml:
//   rustup target add wasm32-unknown-unknown
//   cargo install wasm-bindgen-cli --version 0.2.131 --locked
//
// Uso: npm run build:wasm --workspace @cad-web/cad-dwg
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildNotices } from "./build-notices.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = join(root, "rust", "Cargo.toml");
const output = join(root, "wasm");
const targetDir = resolve(process.env.CARGO_TARGET_DIR ?? join(root, "rust", "target"));
const cargoHome = resolve(process.env.CARGO_HOME ?? join(homedir(), ".cargo"));
const run = (command, args, env = {}) => execFileSync(command, args, { stdio: "inherit", env: { ...process.env, ...env } });

// As mensagens de erro do Rust guardam o caminho dos fontes: sem isto o binário versionado levaria as pastas (e o
// nome de usuário) de quem compilou. A variável "encoded" separa os argumentos sem quebrar nos espaços.
const flags = [`--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${root}=/cad-dwg`];

run("cargo", ["build", "--release", "--locked", "--target", "wasm32-unknown-unknown", "--manifest-path", manifest], {
  CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f")
});
run("wasm-bindgen", [
  join(targetDir, "wasm32-unknown-unknown", "release", "cad_dwg.wasm"),
  "--target",
  "web",
  "--out-dir",
  output,
  "--out-name",
  "cad_dwg",
  "--remove-name-section",
  "--remove-producers-section",
  // Permite recriar a instância depois de uma falha fatal (panic) num arquivo, sem recarregar o módulo.
  "--experimental-reset-state-function"
]);

// Nenhum caminho local pode ter sobrado no binário.
const binary = readFileSync(join(output, "cad_dwg_bg.wasm"));
const leaked = [cargoHome, root, homedir()].find((path) => binary.includes(path));

if (leaked !== undefined) {
  console.error(`O binário gerado contém o caminho local "${leaked}". Não o versione.`);
  process.exit(1);
}

console.log(`Avisos de terceiros: ${buildNotices()} bibliotecas.`);
