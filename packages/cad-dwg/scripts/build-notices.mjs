// Gera o aviso das bibliotecas de terceiros embutidas no WebAssembly, a partir do que o Cargo realmente compila.
// É chamado por build-wasm.mjs; uma cópia vai para o app, que a oferece a quem usa o programa (a MPL-2.0 exige
// informar onde está o código-fonte; as licenças MIT, BSD e afins exigem o aviso junto do binário).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = join(root, "rust", "Cargo.toml");
const outputs = [join(root, "THIRD_PARTY_NOTICES.txt"), resolve(root, "../../apps/web/public/third-party-notices.txt")];
const cargo = (args) => execFileSync("cargo", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

export function buildNotices() {
  const linked = new Set(
    cargo(["tree", "--manifest-path", manifest, "--locked", "--target", "wasm32-unknown-unknown", "-e", "normal", "--prefix", "none", "--format", "{p}"])
      .split("\n")
      .map((line) => /^(\S+) v(\S+)/.exec(line.trim()))
      .filter((match) => match !== null && match[1] !== "cad_dwg")
      .map((match) => `${match[1]}@${match[2]}`)
  );
  const { packages } = JSON.parse(cargo(["metadata", "--manifest-path", manifest, "--locked", "--format-version", "1"]));
  const libraries = packages.filter((pkg) => linked.has(`${pkg.name}@${pkg.version}`)).sort((a, b) => a.name.localeCompare(b.name));

  const sections = libraries.map((pkg) => {
    const folder = dirname(pkg.manifest_path);
    const files = readdirSync(folder).filter((name) => /^(licen[cs]e|copying|copyright|notice|third[_-]party)/i.test(name)).sort();
    const texts = files.map((name) => `--- ${name} ---\n\n${readFileSync(join(folder, name), "utf8").replace(/\r\n/g, "\n").trim()}`);

    return [
      "=".repeat(100),
      `${pkg.name} ${pkg.version} - ${pkg.license ?? "see license file"}`,
      `Source code: https://crates.io/crates/${pkg.name}/${pkg.version}${pkg.repository ? ` | ${pkg.repository}` : ""}`,
      "",
      ...texts
    ].join("\n");
  });

  const header = [
    "Third-party software in the DWG reader (cad_dwg_bg.wasm)",
    "",
    "CAD-WEB reads DWG files with the libraries below, compiled to WebAssembly without modifications.",
    "The source code of each one, including the MPL-2.0 licensed acadrust, is available at the addresses listed.",
    "",
    ...libraries.map((pkg) => `  ${pkg.name} ${pkg.version} (${pkg.license ?? "see license file"})`),
    ""
  ].join("\n");
  // A marca de ordem de bytes faz o navegador ler os acentos dos nomes dos autores mesmo sem o charset no cabeçalho.
  const text = `\uFEFF${header}\n${sections.join("\n\n")}\n`;

  for (const output of outputs) {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, text);
  }

  return libraries.length;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`${buildNotices()} bibliotecas listadas.`);
}
