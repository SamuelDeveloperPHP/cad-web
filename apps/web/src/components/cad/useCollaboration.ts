import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  createDisciplineGuard,
  createEntityLockGuard,
  describeLayerViolations,
  NO_LAYER_RESTRICTIONS,
  restrictedEntityIds,
  restrictedLayerIds,
  ownLayers
} from "@cad-web/cad-core";
import { getToken, onTokenChange, realtimeUrl } from "../../services/apiClient";
import { CollaborationSession } from "../../services/collaboration";
import { LiveSync } from "../../services/liveSync";
import type { CadStore } from "../../state/useCadStore";

const NO_SUBSCRIBE = (): (() => void) => () => undefined;

// Liga o editor à colaboração em tempo real quando há um desenho da nuvem aberto: cria a sessão e o motor de
// sincronização ao vivo do desenho, envia o cursor, transforma a seleção em bloqueio, tira da seleção o que é de
// outra pessoa e instala o guarda do histórico (bloqueios de outras pessoas, leitura somente, fila cheia).
export function useCollaboration(cad: CadStore): CollaborationSession | null {
  const drawingId = cad.cloudDrawing?.id ?? null;
  const [token, setTokenState] = useState(() => getToken());
  const [session, setSession] = useState<CollaborationSession | null>(null);
  // O store e o aviso podem mudar de identidade a cada render; a sessão não deve reiniciar por isso.
  const liveBridge = cad.live;
  const notifyRef = useRef(cad.notify);
  notifyRef.current = cad.notify;

  useEffect(() => onTokenChange(() => setTokenState(getToken())), []);

  useEffect(() => {
    if (drawingId === null || token === null) {
      setSession(null);
      return undefined;
    }

    const next = new CollaborationSession({ url: realtimeUrl(), drawingId, getToken });
    const live = new LiveSync({
      history: liveBridge.history,
      transport: next,
      onDocument: (document) => liveBridge.publish(document),
      onNotice: (message) => notifyRef.current(message),
      onChange: () => next.notifyChange()
    });
    next.setLiveHandler(live);
    live.attach();
    next.connect();
    setSession(next);

    return () => {
      next.disconnect();
      live.detach();
      next.setLiveHandler(null);
      setSession((current) => (current === next ? null : current));
    };
  }, [drawingId, token, liveBridge]);

  // Reage a qualquer mudança de presença ou bloqueio.
  useSyncExternalStore(session?.subscribe ?? NO_SUBSCRIBE, session?.getVersion ?? (() => 0));

  const { setCommandGuard, deselectEntities, notify } = cad;

  // Nenhum comando (nem desfazer/refazer) pode alterar entidade bloqueada por outra pessoa, nem valer sem a
  // sincronização pronta (carregando, somente leitura, fila de envio cheia).
  useEffect(() => {
    if (session === null) {
      return undefined;
    }

    const live = session.live instanceof LiveSync ? session.live : null;
    const lockGuard = createEntityLockGuard(
      () => session.lockedByOthers,
      (ids) => {
        const owner = session.lockedByOthers.get(ids[0]!);
        const email = owner === undefined ? "outra pessoa" : session.peerBySession(owner.sessionId)?.email ?? "outra pessoa";
        return ids.length === 1 ? `Entidade bloqueada por ${email}.` : `${ids.length} entidades bloqueadas por outras pessoas (${email}...).`;
      }
    );

    const disciplineGuard = createDisciplineGuard(() => session.restrictions);

    setCommandGuard((before, after) => {
      const blocked = live?.writeBlock() ?? null;
      return blocked === null ? lockGuard(before, after) ?? disciplineGuard(before, after) : { message: blocked, ids: [] };
    });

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

  // Restrições de disciplina: os painéis leem do store.
  const restrictions = session?.restrictions ?? NO_LAYER_RESTRICTIONS;
  const { setLayerRestrictions, setActiveLayerSilently } = cad;

  useEffect(() => {
    setLayerRestrictions(restrictions);
  }, [restrictions, setLayerRestrictions]);

  // Camada ativa de outra disciplina: troca para uma livre, senão todo desenho novo seria recusado.
  const activeLayerId = cad.document.activeLayerId;
  const layers = ownLayers(cad.document);
  const synced = session?.live instanceof LiveSync && session.live.writeBlock() === null;

  useEffect(() => {
    if (!synced) {
      return;
    }

    const restricted = restrictedLayerIds(cad.document, restrictions);
    const violation = restricted.get(activeLayerId);
    const free = violation === undefined ? undefined : layers.find((layer) => !restricted.has(layer.id));

    if (violation !== undefined && free !== undefined) {
      setActiveLayerSilently(free.id);
      notify(`${describeLayerViolations([violation])} Camada ativa: "${free.name}".`);
    }
    // O documento inteiro muda a cada edição; só a camada ativa e a lista de camadas importam.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [synced, restrictions, activeLayerId, layers, setActiveLayerSilently, notify]);

  // A seleção própria vira bloqueio (o que já é de outra pessoa, ou de outra disciplina, nunca entra).
  useEffect(() => {
    if (session === null) {
      return;
    }

    const others = selection.filter((id) => !session.lockedByOthers.has(id));
    const excluded = new Set(restrictedEntityIds(cad.document, session.restrictions, others));
    session.setSelection(others.filter((id) => !excluded.has(id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, selection, restrictions, session?.version]);

  // Cursor: posição do mouse no mundo, no espaço (modelo ou layout) em que a pessoa trabalha.
  const { x, y } = cad.mouseWorld;
  // Com uma janela ativa (MSPACE) o ponteiro está em coordenadas do modelo: conta como o espaço Modelo.
  const space = cad.activeViewport === null ? cad.activeLayoutId : null;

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
