// Links de convite e de redefinição de senha chegam por e-mail como `?invite=<token>`,
// `?reset=<token>` (e `?forgot=1` vem do site, pelo "Esqueci minha senha"). O token é lido
// uma única vez, na carga da página, e tirado da barra de endereços na hora: assim não fica no
// histórico, nem em favoritos, nem vaza no cabeçalho Referer.

export type AccessLink = Readonly<{ kind: "invite" | "reset"; token: string }> | Readonly<{ kind: "forgot" }>;

/** Lê o link da URL informada e devolve o novo endereço (sem os parâmetros do link). */
export function parseAccessLink(search: string): { link: AccessLink | null; cleanSearch: string } {
  const params = new URLSearchParams(search);
  let link: AccessLink | null = null;
  const invite = params.get("invite");
  const reset = params.get("reset");

  if (invite) {
    link = { kind: "invite", token: invite };
  } else if (reset) {
    link = { kind: "reset", token: reset };
  } else if (params.get("forgot") !== null) {
    link = { kind: "forgot" };
  }

  params.delete("invite");
  params.delete("reset");
  params.delete("forgot");
  const rest = params.toString();

  return { link, cleanSearch: rest === "" ? "" : `?${rest}` };
}

function readFromLocation(): AccessLink | null {
  if (typeof window === "undefined") {
    return null;
  }

  const { link, cleanSearch } = parseAccessLink(window.location.search);

  if (link !== null) {
    window.history.replaceState(null, "", `${window.location.pathname}${cleanSearch}${window.location.hash}`);
  }

  return link;
}

// Calculado uma vez, quando o módulo carrega: o StrictMode do React renderiza duas vezes e
// a segunda leitura já não encontraria o token.
export const initialAccessLink: AccessLink | null = readFromLocation();
