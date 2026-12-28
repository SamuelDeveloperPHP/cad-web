import type { Logger } from 'pino';
import type { AppDatabase } from '../../db/client.js';
import { findDrawing, updateDrawing } from '../../repositories/drawings.repo.js';
import { LiveDocument } from './liveDocument.js';

/** Documento ao vivo de um desenho e o que e preciso para grava-lo e audita-lo. */
export interface LiveRoom {
  key: string;
  tenantId: string;
  drawingId: string;
  drawingName: string;
  projectId: string;
  doc: LiveDocument;
  /** Gravacoes no banco em sequencia (uma por vez), para nao se atropelarem. */
  writing: Promise<void>;
  debounceTimer?: NodeJS.Timeout;
  maxWaitTimer?: NodeJS.Timeout;
}

export interface LiveRoomsOptions {
  db: AppDatabase;
  logger?: Logger;
  /** Espera sem novas operacoes antes de gravar. */
  flushDebounceMs: number;
  /** Maximo que uma alteracao fica sem ser gravada, mesmo com operacoes continuas. */
  flushMaxWaitMs: number;
  /**
   * Confere, antes de cada gravacao, se esta instancia ainda manda no desenho (varias instancias da API: um dono
   * antigo, atrasado, nao pode sobrescrever o que o novo dono ja gravou). Ausente = sempre pode.
   */
  canWrite?: (room: LiveRoom) => Promise<boolean>;
  /** A gravacao foi negada por `canWrite`: a sala nao e' mais desta instancia. */
  onWriteDenied?: (room: LiveRoom) => void;
}

/**
 * Salas de documento ao vivo em memoria: carrega o desenho do banco na primeira
 * entrada, grava as alteracoes com atraso (e ao esvaziar) e descarta a sala depois.
 */
export class LiveRooms {
  private readonly rooms = new Map<string, LiveRoom>();
  private readonly loading = new Map<string, Promise<LiveRoom | null>>();

  constructor(private readonly options: LiveRoomsOptions) {}

  get(key: string): LiveRoom | undefined {
    return this.rooms.get(key);
  }

  get size(): number {
    return this.rooms.size;
  }

  /** As salas carregadas nesta instancia. */
  all(): LiveRoom[] {
    return [...this.rooms.values()];
  }

  /** A sala do desenho, carregando-o do banco se preciso; null se o desenho nao existe. */
  async ensure(key: string, tenantId: string, drawingId: string): Promise<LiveRoom | null> {
    const existing = this.rooms.get(key);
    if (existing) {
      return existing;
    }
    const pending = this.loading.get(key);
    if (pending) {
      return pending;
    }
    const load = (async (): Promise<LiveRoom | null> => {
      const drawing = await findDrawing(this.options.db, tenantId, drawingId);
      if (!drawing) {
        return null;
      }
      const room: LiveRoom = {
        key,
        tenantId,
        drawingId,
        drawingName: drawing.name,
        projectId: drawing.projectId,
        doc: new LiveDocument(drawing.document as Record<string, unknown>),
        writing: Promise.resolve(),
      };
      this.rooms.set(key, room);
      return room;
    })().finally(() => {
      this.loading.delete(key);
    });
    this.loading.set(key, load);
    return load;
  }

  /** Agenda a gravacao das alteracoes pendentes (debounce com limite de espera). */
  schedule(room: LiveRoom): void {
    if (room.debounceTimer) {
      clearTimeout(room.debounceTimer);
    }
    room.debounceTimer = setTimeout(() => void this.flush(room), this.options.flushDebounceMs);
    room.debounceTimer.unref();
    if (!room.maxWaitTimer) {
      room.maxWaitTimer = setTimeout(() => void this.flush(room), this.options.flushMaxWaitMs);
      room.maxWaitTimer.unref();
    }
  }

  private clearTimers(room: LiveRoom): void {
    if (room.debounceTimer) {
      clearTimeout(room.debounceTimer);
      delete room.debounceTimer;
    }
    if (room.maxWaitTimer) {
      clearTimeout(room.maxWaitTimer);
      delete room.maxWaitTimer;
    }
  }

  /** Grava o documento ao vivo no banco (se houver alteracoes) e espera terminar. */
  flush(room: LiveRoom): Promise<void> {
    this.clearTimers(room);
    room.writing = room.writing.then(async () => {
      if (!room.doc.dirty || this.rooms.get(room.key) !== room) {
        return;
      }
      if (this.options.canWrite) {
        let allowed = false;
        try {
          allowed = await this.options.canWrite(room);
        } catch (error) {
          // Sem como confirmar a posse nao se grava; tenta de novo adiante.
          this.options.logger?.warn({ err: error, drawingId: room.drawingId }, 'nao foi possivel confirmar a posse do desenho');
          this.schedule(room);
          return;
        }
        if (!allowed) {
          this.options.onWriteDenied?.(room);
          return;
        }
      }
      room.doc.dirty = false;
      try {
        await updateDrawing(this.options.db, room.tenantId, room.drawingId, { document: room.doc.document });
      } catch (error) {
        room.doc.dirty = true;
        this.options.logger?.error({ err: error, drawingId: room.drawingId }, 'falha ao gravar o desenho ao vivo');
        this.schedule(room);
      }
    });
    return room.writing;
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.rooms.values()].map((room) => this.flush(room)));
  }

  /** Grava e descarta a sala (chamar quando ninguem mais esta nela). */
  async release(room: LiveRoom, stillEmpty: () => boolean): Promise<void> {
    await this.flush(room);
    if (stillEmpty() && this.rooms.get(room.key) === room) {
      this.clearTimers(room);
      this.rooms.delete(room.key);
    }
  }

  /** Descarta a sala sem gravar (o desenho foi apagado). */
  drop(key: string): void {
    const room = this.rooms.get(key);
    if (room) {
      this.clearTimers(room);
      this.rooms.delete(key);
    }
  }

  /** Limpa temporizadores e salas (encerramento). */
  clear(): void {
    for (const room of this.rooms.values()) {
      this.clearTimers(room);
    }
    this.rooms.clear();
  }
}
