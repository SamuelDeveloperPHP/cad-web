// Envia à própria API os erros que acontecem no navegador (nenhum serviço externo). Vai só o erro (nome,
// mensagem, pilha) e o caminho da página, sem o token e sem a query; o servidor ainda limpa dados pessoais.
import { apiUrl } from "./apiClient";

export type ErrorKind = "error" | "rejection" | "render";

/** No máximo isto por página aberta: um erro em laço não vira uma enxurrada. */
const MAX_REPORTS = 20;
const sent = new Set<string>();

// Ruído do navegador que não indica defeito do sistema.
const IGNORED = /ResizeObserver loop|^Script error\.?$|AbortError/i;

export function reportClientError(kind: ErrorKind, error: unknown): void {
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  const key = `${name}:${message}`;

  if (message === "" || IGNORED.test(message) || name === "AbortError" || /-extension:\/\//.test(stack)) return;
  if (sent.has(key) || sent.size >= MAX_REPORTS) return;
  sent.add(key);

  const release = import.meta.env.VITE_APP_RELEASE as string | undefined;
  void fetch(apiUrl("/api/v1/client-errors"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "omit",
    keepalive: true,
    body: JSON.stringify({
      kind,
      name: name.slice(0, 100),
      message: message.slice(0, 2000),
      stack: stack.slice(0, 8000),
      path: window.location.pathname.slice(0, 300),
      ...(release ? { release: release.slice(0, 60) } : {}),
    }),
  }).catch(() => {
    // Sem rede ou sem API não há o que fazer; o erro original já está no console.
  });
}

/** Passa a observar os erros que escapam do código. Chamada uma vez, na entrada do app. */
export function installErrorReporting(): void {
  window.addEventListener("error", (event) => reportClientError("error", event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => reportClientError("rejection", event.reason));
}
