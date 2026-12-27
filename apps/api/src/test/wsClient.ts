import request from 'supertest';
import { WebSocket } from 'ws';
import { expect } from 'vitest';
import type { TestApp } from './makeTestApp.js';
import type { ServerMessage } from '../modules/realtime/protocol.js';

/** Cliente de teste: guarda as mensagens e deixa esperar por uma delas. */
export class Client {
  readonly messages: ServerMessage[] = [];
  closeCode: number | null = null;
  private waiters: Array<() => void> = [];

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      this.messages.push(JSON.parse(raw.toString()) as ServerMessage);
      this.wake();
    });
    ws.on('close', (code) => {
      this.closeCode = code;
      this.wake();
    });
  }

  static async open(url: string, origin?: string): Promise<Client> {
    const ws = new WebSocket(url, origin ? { origin } : undefined);
    const client = new Client(ws);
    await new Promise<void>((resolve) => {
      ws.once('open', () => resolve());
      ws.once('error', () => resolve());
      ws.once('unexpected-response', () => resolve());
    });
    return client;
  }

  send(message: unknown): void {
    this.ws.send(JSON.stringify(message));
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach((resolve) => resolve());
  }

  /** Espera por uma mensagem do tipo (ainda nao consumida), com limite de tempo. */
  async next<T extends ServerMessage['t']>(
    type: T,
    predicate: (message: Extract<ServerMessage, { t: T }>) => boolean = () => true,
  ): Promise<Extract<ServerMessage, { t: T }>> {
    const deadline = Date.now() + 3000;
    for (;;) {
      const index = this.messages.findIndex(
        (message) => message.t === type && predicate(message as Extract<ServerMessage, { t: T }>),
      );
      if (index >= 0) {
        return this.messages.splice(index, 1)[0] as Extract<ServerMessage, { t: T }>;
      }
      if (Date.now() > deadline) {
        throw new Error(`Mensagem ${type} nao chegou; recebidas: ${JSON.stringify(this.messages)}`);
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  async closed(): Promise<number> {
    const deadline = Date.now() + 3000;
    while (this.closeCode === null) {
      if (Date.now() > deadline) {
        throw new Error('Socket nao fechou');
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
    return this.closeCode;
  }

  /** Garante que nenhuma mensagem do tipo chega nos proximos instantes. */
  async expectNone(type: ServerMessage['t'], waitMs = 150): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    expect(this.messages.filter((message) => message.t === type)).toEqual([]);
  }

  close(): void {
    this.ws.close();
  }
}

export async function createDrawing(app: TestApp['app'], token: string, projectId: string, name = 'Planta'): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/projects/${projectId}/drawings`)
    .set('Authorization', `Bearer ${token}`)
    .send({ name, document: { schemaVersion: '1.0.0', entities: [] } });
  return res.body.drawing.id as string;
}

