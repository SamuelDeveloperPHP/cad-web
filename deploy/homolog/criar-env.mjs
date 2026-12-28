// Cria deploy/homolog/.env com segredos aleatórios. Não sobrescreve um arquivo existente.
//   node deploy/homolog/criar-env.mjs <ip ou nome do servidor> [porta-https] [porta-http]
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [host, httpsPort = "443", httpPort = "80"] = process.argv.slice(2);
const file = join(dirname(fileURLToPath(import.meta.url)), ".env");

if (!host || !/^[A-Za-z0-9.-]+$/.test(host)) {
  console.error("Uso: node deploy/homolog/criar-env.mjs <ip ou nome do servidor> [porta-https] [porta-http]");
  process.exit(1);
}
if (![httpsPort, httpPort].every((port) => /^\d+$/.test(port))) {
  console.error("As portas precisam ser números.");
  process.exit(1);
}
if (existsSync(file)) {
  console.error(`${file} já existe; apague-o se quiser gerar outro (a senha do banco só vale na primeira subida).`);
  process.exit(1);
}

const secret = () => randomBytes(32).toString("hex");
const url = `https://${host}${httpsPort === "443" ? "" : `:${httpsPort}`}`;

writeFileSync(
  file,
  `# Gerado por criar-env.mjs. Contém segredos: não versionar nem enviar por e-mail.
PUBLIC_HOST=${host}
PUBLIC_URL=${url}
HTTPS_PORT=${httpsPort}
HTTP_PORT=${httpPort}
OPS_PORT=3333
JWT_SECRET=${secret()}
POSTGRES_PASSWORD=${secret()}
OPS_TOKEN=${secret()}
BACKUP_DIR=./backups/homologacao
APP_RELEASE=

# E-mail (convites, redefinição de senha e avisos). Sem SMTP_HOST nada é entregue.
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
MAIL_FROM=
OPS_EMAIL=
`,
  { mode: 0o600 }
);
console.log(`Criado ${file}\nEndereço da homologação: ${url}`);
