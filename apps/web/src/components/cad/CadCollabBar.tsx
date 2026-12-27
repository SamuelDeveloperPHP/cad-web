import { RefreshCw, Users, X } from "lucide-react";
import { useState } from "react";
import { parseCadDocument } from "@cad-web/cad-io";
import { api } from "../../services/apiClient";
import type { CollaborationSession, DrawingUpdateKind } from "../../services/collaboration";
import type { CadStore } from "../../state/useCadStore";

const NOTICE_TEXT: Record<DrawingUpdateKind, string> = {
  saved: "salvou o desenho na nuvem",
  commit: "criou um commit",
  checkout: "restaurou o desenho para um commit",
  merged: "mesclou uma branch"
};

// Uma versão nova do desenho só existe na nuvem depois de salvar ou restaurar; commit e merge não a alteram.
const NOTICE_CHANGES_DRAWING: Record<DrawingUpdateKind, boolean> = { saved: true, commit: false, checkout: true, merged: false };

function initials(email: string): string {
  return email.slice(0, 2).toUpperCase();
}

// Faixa no canto do editor: quem está no desenho (avatares coloridos), estado da conexão e o aviso de que outra
// pessoa salvou, com a opção de recarregar.
export function CadCollabBar({ cad, session }: Readonly<{ cad: CadStore; session: CollaborationSession }>) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const notice = session.notice;
  const peers = session.peers;
  const you = session.you;

  const reload = async (): Promise<void> => {
    const info = cad.cloudDrawing;

    if (info === null) {
      return;
    }

    if (cad.canUndo && !window.confirm("Há alterações locais neste desenho. Recarregar da nuvem descarta o que ainda não foi salvo. Continuar?")) {
      return;
    }

    setBusy(true);
    setFailure(null);

    try {
      const { drawing } = await api.getDrawing(info.id);
      const loaded = parseCadDocument(JSON.stringify(drawing.document));

      if (cad.importDocument(loaded, { zoomToFit: false })) {
        cad.setCloudDrawing(info);
        session.dismissNotice();
      }
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Não foi possível recarregar.");
    } finally {
      setBusy(false);
    }
  };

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
      {notice !== null && (
        <div className="cad-collab-notice" role="status">
          <span>
            <strong>{notice.by.email}</strong> {NOTICE_TEXT[notice.kind]} às {new Date(notice.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.
          </span>
          {NOTICE_CHANGES_DRAWING[notice.kind] && (
            <button type="button" onClick={() => void reload()} disabled={busy}>
              <RefreshCw size={12} /> Recarregar
            </button>
          )}
          <button type="button" className="cad-collab-dismiss" onClick={() => session.dismissNotice()} aria-label="Dispensar aviso">
            <X size={12} />
          </button>
          {failure !== null && <span className="cad-collab-failure">{failure}</span>}
        </div>
      )}
    </div>
  );
}
