import { Check, CloudOff, Loader2, TriangleAlert, Users, X } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { CollaborationSession, DrawingUpdateKind } from "../../services/collaboration";
import { LiveSync, type LiveStatus } from "../../services/liveSync";
import type { CadStore } from "../../state/useCadStore";

// O que cada aviso diz. Salvar por fora e checkout trocam o desenho ao vivo (já está na tela); commit e merge só avisam.
const NOTICE_TEXT: Record<DrawingUpdateKind, string> = {
  saved: "salvou o desenho por outro caminho; o desenho na tela foi atualizado",
  commit: "criou um commit",
  checkout: "restaurou o desenho para um commit; o desenho na tela foi atualizado",
  merged: "mesclou uma branch"
};

function initials(email: string): string {
  return email.slice(0, 2).toUpperCase();
}

// Estado da sincronização do desenho: texto curto e o ícone correspondente.
function syncLabel(status: LiveStatus, pending: number, error: string | null): { text: string; title: string } {
  switch (status) {
    case "synced":
      return { text: "Sincronizado", title: "Todas as alterações já estão no servidor." };
    case "syncing":
      return { text: "Sincronizando...", title: `${pending} alteração(ões) sendo enviada(s).` };
    case "offline":
      return {
        text: pending > 0 ? `Sem conexão (${pending} pendente${pending === 1 ? "" : "s"})` : "Sem conexão",
        title: "As alterações ficam guardadas e seguem quando a conexão voltar."
      };
    case "error":
      return { text: "Sincronização interrompida", title: error ?? "Reabra o desenho." };
    default:
      return { text: "Carregando o desenho...", title: "Recebendo o desenho do servidor." };
  }
}

function SyncIcon({ status }: Readonly<{ status: LiveStatus }>) {
  if (status === "synced") {
    return <Check size={12} />;
  }

  if (status === "syncing" || status === "connecting") {
    return <Loader2 size={12} className="cad-collab-spin" />;
  }

  return status === "offline" ? <CloudOff size={12} /> : <TriangleAlert size={12} />;
}

// Faixa no canto do editor: quem está no desenho (avatares coloridos), estado da conexão e da sincronização
// e os avisos de que outra pessoa fez um commit, um merge ou trocou o desenho.
export function CadCollabBar({ session }: Readonly<{ cad: CadStore; session: CollaborationSession }>) {
  const notice = session.notice;
  const peers = session.peers;
  const you = session.you;
  const live = session.live instanceof LiveSync ? session.live : null;
  // O motor avisa a sessão a cada mudança (ver useCollaboration), então a assinatura da sessão basta.
  useSyncExternalStore(session.subscribe, session.getVersion);
  const sync = live === null ? null : syncLabel(live.status, live.pendingCount, live.error);

  const statusText =
    session.status === "online"
      ? peers.length === 0
        ? "Só você neste desenho"
        : `${peers.length + 1} pessoas`
      : session.status === "error"
        ? session.error ?? "Sem conexão"
        : session.status === "closed"
          ? "Desconectado"
          : "Conectando...";

  return (
    <div className="cad-collab-bar" role="region" aria-label="Colaboração em tempo real">
      <div className="cad-collab-chip" title={statusText}>
        <span className={`cad-collab-dot ${session.status}`} aria-hidden="true" />
        <Users size={13} />
        <span className="cad-collab-status">{statusText}</span>
        {session.status === "online" && (
          <span className="cad-collab-avatars">
            {you !== null && (
              <span className="cad-collab-avatar you" style={{ background: you.color }} title={`Você (${you.email})${you.canEdit ? "" : " — somente leitura"}`}>
                {initials(you.email)}
              </span>
            )}
            {peers.slice(0, 6).map((peer) => (
              <span
                key={peer.sessionId}
                className="cad-collab-avatar"
                style={{ background: peer.color }}
                title={`${peer.email}${peer.canEdit ? "" : " — somente leitura"}`}
              >
                {initials(peer.email)}
              </span>
            ))}
            {peers.length > 6 && <span className="cad-collab-avatar more">+{peers.length - 6}</span>}
          </span>
        )}
      </div>
      {live !== null && sync !== null && (
        <div className={`cad-collab-chip cad-collab-sync ${live.status}`} title={sync.title} role="status">
          <SyncIcon status={live.status} />
          <span>{sync.text}</span>
          {you !== null && !you.canEdit && <span className="cad-collab-readonly">somente leitura</span>}
        </div>
      )}
      {notice !== null && (
        <div className="cad-collab-notice" role="status">
          <span>
            <strong>{notice.by.email}</strong> {NOTICE_TEXT[notice.kind]} às {new Date(notice.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.
          </span>
          <button type="button" className="cad-collab-dismiss" onClick={() => session.dismissNotice()} aria-label="Dispensar aviso">
            <X size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
