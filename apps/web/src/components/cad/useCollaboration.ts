import { useEffect, useState, useSyncExternalStore } from "react";
import { createEntityLockGuard } from "@cad-web/cad-core";
import { getToken, onTokenChange, realtimeUrl } from "../../services/apiClient";
import { CollaborationSession } from "../../services/collaboration";
import type { CadStore } from "../../state/useCadStore";

const NO_SUBSCRIBE = (): (() => void) => () => undefined;

// Liga o editor à colaboração em tempo real quando há um desenho da nuvem aberto: cria a sessão, envia o cursor,
// transforma a seleção em bloqueio, tira da seleção o que é de outra pessoa e instala o guarda do histórico.
export function useCollaboration(cad: CadStore): CollaborationSession | null {
  const drawingId = cad.cloudDrawing?.id ?? null;
  const [token, setTokenState] = useState(() => getToken());
  const [session, setSession] = useState<CollaborationSession | null>(null);

  useEffect(() => onTokenChange(() => setTokenState(getToken())), []);

  useEffect(() => {
    if (drawingId === null || token === null) {
      setSession(null);
      return undefined;
    }

    const next = new CollaborationSession({ url: realtimeUrl(), drawingId, getToken });
    next.connect();
    setSession(next);

    return () => {
      next.disconnect();
      setSession((current) => (current === next ? null : current));
    };
  }, [drawingId, token]);

  // Reage a qualquer mudança de presença ou bloqueio.
  useSyncExternalStore(session?.subscribe ?? NO_SUBSCRIBE, session?.getVersion ?? (() => 0));

  const { setCommandGuard, deselectEntities, notify } = cad;

  // Nenhum comando (nem desfazer/refazer) pode alterar entidade bloqueada por outra pessoa.
  useEffect(() => {
    if (session === null) {
      return undefined;
    }

    setCommandGuard(
      createEntityLockGuard(
        () => session.lockedByOthers,
        (ids) => {
          const owner = session.lockedByOthers.get(ids[0]!);
          const email = owner === undefined ? "outra pessoa" : session.peerBySession(owner.sessionId)?.email ?? "outra pessoa";
          return ids.length === 1 ? `Entidade bloqueada por ${email}.` : `${ids.length} entidades bloqueadas por outras pessoas (${email}...).`;
        }
      )
    );

    return () => setCommandGuard(null);
  }, [session, setCommandGuard]);

  // Entidades que outra pessoa bloqueou saem da seleção; o servidor também avisa quando nega um pedido.
  useEffect(() => {
    if (session === null) {
      return undefined;
    }

    session.onDenied((ids) => {
      deselectEntities(new Set(ids));
      notify("Entidade em uso por outra pessoa: não foi selecionada.");
    });

    return () => session.onDenied(null);
  }, [session, deselectEntities, notify]);

  const others = session?.lockedByOthers;
  const selection = cad.selectedEntityIds;

  useEffect(() => {
    if (session === null || others === undefined || selection.length === 0) {
      return;
    }

    const blocked = new Set(selection.filter((id) => others.has(id)));

    if (blocked.size > 0) {
      deselectEntities(blocked);
      const owner = others.get([...blocked][0]!);
      const email = owner === undefined ? "outra pessoa" : session.peerBySession(owner.sessionId)?.email ?? "outra pessoa";
      notify(`Bloqueada por ${email}.`);
    }
  }, [session, others, selection, deselectEntities, notify, session?.version]);

  // A seleção própria vira bloqueio (o que já é de outra pessoa nunca entra).
  useEffect(() => {
    if (session === null) {
      return;
    }

    session.setSelection(selection.filter((id) => !session.lockedByOthers.has(id)));
  }, [session, selection, session?.version]);

  // Cursor: posição do mouse no mundo, no espaço (modelo ou layout) em que a pessoa trabalha.
  const { x, y } = cad.mouseWorld;
  const space = cad.activeLayoutId;

  useEffect(() => {
    session?.sendCursor(x, y, space);
  }, [session, x, y, space]);

  useEffect(() => {
    if (session === null) {
      return undefined;
    }

    const onHidden = () => {
      if (document.visibilityState === "hidden") {
        session.leaveCursor();
      }
    };

    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, [session]);

  return session;
}
