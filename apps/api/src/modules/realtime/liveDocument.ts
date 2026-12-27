import {
  applyJsonDocumentDelta,
  touchedEntityIds,
  type JsonDocumentDelta,
  type JsonItem,
} from './jsonDelta.js';

/**
 * Documento ao vivo de um desenho: o JSON do desenho como os clientes o editam, com a
 * revisao (numero de operacoes aceitas) e o controle de operacoes ja aplicadas por
 * cliente. Puro (sem rede nem banco). Cada operacao aceita aumenta `rev` em 1 e todos
 * os participantes a aplicam na mesma ordem.
 */
export class LiveDocument {
  private current: JsonItem;
  private readonly lastRefs = new Map<string, number>();
  /** Revisao: quantas operacoes (e trocas inteiras) este documento ja recebeu desde que foi carregado. */
  rev = 0;
  /** Ha alteracoes ainda nao gravadas no banco. */
  dirty = false;

  constructor(document: JsonItem) {
    this.current = document;
  }

  get document(): JsonItem {
    return this.current;
  }

  /** Ultima operacao deste cliente (`clientKey`) que o servidor aplicou; 0 se nenhuma. */
  lastRefOf(clientKey: string): number {
    return this.lastRefs.get(clientKey) ?? 0;
  }

  /** Entidades que o delta tocaria neste documento (para conferir bloqueios antes de aplicar). */
  touched(delta: JsonDocumentDelta): Set<string> {
    return touchedEntityIds(this.current, delta);
  }

  /** Aplica a operacao `ref` do cliente; devolve a nova revisao. Nao altera nada se o delta falhar. */
  apply(clientKey: string, ref: number, delta: JsonDocumentDelta): number {
    const next = applyJsonDocumentDelta(this.current, delta);
    this.current = next;
    this.lastRefs.set(clientKey, ref);
    this.rev += 1;
    this.dirty = true;
    return this.rev;
  }

  /** Troca o documento inteiro (salvar por fora, checkout); devolve a nova revisao. */
  replace(document: JsonItem): number {
    this.current = document;
    this.rev += 1;
    this.dirty = true;
    return this.rev;
  }

  /** O documento serializado em pedacos de no maximo `chars` caracteres, para enviar a quem entra. */
  snapshotParts(chars: number): string[] {
    const text = JSON.stringify(this.current);
    const parts: string[] = [];
    for (let start = 0; start < text.length; start += chars) {
      parts.push(text.slice(start, start + chars));
    }
    return parts.length > 0 ? parts : [text];
  }
}
