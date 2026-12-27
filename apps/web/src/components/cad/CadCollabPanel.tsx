import { Lock, LockOpen } from "lucide-react";
import type { CollaborationSession } from "../../services/collaboration";
import type { CadStore } from "../../state/useCadStore";

// Aba "Equipe": quem está no desenho, o que cada pessoa está usando e os comandos de bloqueio.
export function CadCollabPanel({ cad, session }: Readonly<{ cad: CadStore; session: CollaborationSession | null }>) {
  if (cad.cloudDrawing === null) {
    return (
      <div className="cad-collab-panel">
        <p className="cad-collab-hint">Abra um desenho da nuvem (botão Nuvem) para ver quem está nele, os cursores e bloquear entidades em edição.</p>
      </div>
    );
  }

  if (session === null) {
    return (
      <div className="cad-collab-panel">
        <p className="cad-collab-hint">Faça login na nuvem para colaborar neste desenho.</p>
      </div>
    );
  }

  const you = session.you;
  const peers = session.peers;
  const mine = session.heldIds;
  const manual = [...mine.values()].filter((kind) => kind === "manual").length;
  const selectionIds = cad.selectedEntityIds;
  const canForce = cad.cloudDrawing.permissions.includes("drawing:unlock-others");

  const lockedBy = (sessionId: string): string[] => {
    const ids: string[] = [];

    for (const lock of session.locks.values()) {
      if (lock.sessionId === sessionId) {
        ids.push(lock.id);
      }
    }

    return ids;
  };

  return (
    <div className="cad-collab-panel">
      <div className="cad-collab-section">
        <h4>Conexão</h4>
        <p className={`cad-collab-state ${session.status}`}>
          {session.status === "online" && "Conectado em tempo real"}
          {session.status === "connecting" && "Conectando..."}
          {session.status === "reconnecting" && "Reconectando..."}
          {session.status === "closed" && "Desconectado"}
          {session.status === "error" && (session.error ?? "Sem conexão")}
        </p>
        {you !== null && !you.canEdit && <p className="cad-collab-hint">Você tem acesso de leitura: vê os outros, mas não bloqueia nem edita.</p>}
      </div>

      <div className="cad-collab-section">
        <h4>Pessoas ({you === null ? 0 : peers.length + 1})</h4>
        <ul className="cad-collab-people">
          {you !== null && (
            <li>
              <span className="cad-collab-swatch" style={{ background: you.color }} />
              <span className="cad-collab-name">{you.email} (você)</span>
              <span className="cad-collab-count" title="Entidades que você bloqueou">{mine.size} bloq.</span>
            </li>
          )}
          {peers.map((peer) => {
            const ids = lockedBy(peer.sessionId);

            return (
              <li key={peer.sessionId}>
                <span className="cad-collab-swatch" style={{ background: peer.color }} />
                <span className="cad-collab-name">
                  {peer.email}
                  {!peer.canEdit && <em> · leitura</em>}
                </span>
                <span className="cad-collab-count">{ids.length} bloq.</span>
                {canForce && ids.length > 0 && (
                  <button
                    type="button"
                    className="cad-collab-force"
                    title="Libera os bloqueios desta pessoa (use só se a sessão ficou esquecida)"
                    onClick={() => {
                      if (window.confirm(`Liberar ${ids.length} entidade(s) bloqueada(s) por ${peer.email}? Quem as editava pode perder o controle delas.`)) {
                        session.forceUnlock(ids);
                      }
                    }}
                  >
                    <LockOpen size={12} /> Liberar
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="cad-collab-section">
        <h4>Bloqueios</h4>
        <p className="cad-collab-hint">
          O que você seleciona fica reservado para você; os outros veem o contorno com o seu nome e não conseguem alterar. Um bloqueio manual
          continua mesmo sem seleção.
        </p>
        <div className="cad-collab-actions">
          <button
            type="button"
            disabled={session.status !== "online" || !session.canEdit || selectionIds.length === 0}
            onClick={() => session.lockManual(selectionIds)}
          >
            <Lock size={13} /> Bloquear seleção ({selectionIds.length})
          </button>
          <button type="button" disabled={session.manualCount === 0} onClick={() => session.unlockManual()}>
            <LockOpen size={13} /> Liberar manuais ({manual})
          </button>
        </div>
      </div>
    </div>
  );
}
