import { WebSocket } from 'ws';
import type { RealtimeCluster } from './cluster.js';

/**
 * Socket de uma pessoa ligada a OUTRA instancia da API, visto pela instancia dona da sala. Tem o mesmo uso que um
 * `WebSocket` no servidor de tempo real (enviar, fechar), mas o que sai vai pelo Redis para a instancia de origem,
 * que o entrega ao socket de verdade.
 */
export class RemoteSocket {
  /** Mesmo vocabulario do `WebSocket`: OPEN enquanto a sessao existe, CLOSED depois. */
  readyState: number = WebSocket.OPEN;
  /** O atraso do socket e' medido pela instancia de origem; aqui nunca ha fila. */
  readonly bufferedAmount = 0;

  constructor(
    private readonly cluster: RealtimeCluster,
    readonly home: string,
    readonly sessionId: string,
    private readonly onClosed: () => void,
  ) {}

  /** Envia a mensagem ao socket remoto; cursor (`droppable`) pode ser descartado pela origem se o socket atrasar. */
  send(data: string, droppable = false): void {
    if (this.readyState === WebSocket.OPEN) {
      this.cluster.sendOut(this.home, [this.sessionId], data, droppable);
    }
  }

  /** Pede a origem que feche o socket e encerra a sessao deste lado. */
  close(code?: number, reason?: string): void {
    if (this.readyState !== WebSocket.OPEN) {
      return;
    }
    this.readyState = WebSocket.CLOSED;
    this.cluster.sendClose(this.home, this.sessionId, code ?? 1000, reason ?? '');
    queueMicrotask(this.onClosed);
  }

  terminate(): void {
    this.close(1012, 'terminated');
  }

  /** A origem avisou que o socket saiu (ou a instancia de origem sumiu): nao ha mais a quem enviar. */
  markClosed(): void {
    this.readyState = WebSocket.CLOSED;
  }
}
