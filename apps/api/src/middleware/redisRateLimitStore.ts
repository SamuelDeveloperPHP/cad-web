import { Redis } from 'ioredis';
import type { ClientRateLimitInfo, Options, Store } from 'express-rate-limit';
import type { Logger } from 'pino';

// Soma um acerto e, no primeiro da janela, define a validade; devolve o total e o que falta para zerar.
const INCREMENT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {hits, ttl}
`;
const DECREMENT_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  return redis.call('DECR', KEYS[1])
end
return 0
`;

type ScriptedRedis = Redis & {
  rlIncrement(key: string, windowMs: number): Promise<[number, number]>;
  rlDecrement(key: string): Promise<number>;
};

export interface RedisRateLimitOptions {
  redisUrl: string;
  /** Prefixo das chaves (o mesmo do tempo real, para isolar ambientes). */
  keyPrefix: string;
  /** Nome do limitador (cada rota tem o seu contador). */
  name: string;
  logger?: Logger;
}

/**
 * Contador do `express-rate-limit` no Redis, para o limite valer por cliente e nao por instancia da API.
 * Se o Redis nao responde, conta na memoria da propria instancia (o limite continua existindo, so deixa de ser
 * compartilhado) em vez de recusar o login de todo mundo.
 */
export class RedisRateLimitStore implements Store {
  localKeys = false;
  prefix: string;
  private windowMs = 15 * 60 * 1000;
  private readonly redis: ScriptedRedis;
  private readonly local = new Map<string, { hits: number; resetAt: number }>();
  private warnedAt = 0;
  /** Depois de uma falha, pula o Redis por um instante (nao paga o tempo limite a cada tentativa). */
  private skipUntil = 0;

  constructor(private readonly options: RedisRateLimitOptions) {
    this.prefix = `${options.keyPrefix}rl:${options.name}:`;
    const redis = new Redis(options.redisUrl, {
      // Sem conexao o comando falha na hora (cai no contador local) em vez de esperar numa fila e atrasar o login.
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      commandTimeout: 1_500,
      retryStrategy: (attempt) => Math.min(attempt * 200, 2_000),
    }) as ScriptedRedis;
    redis.defineCommand('rlIncrement', { numberOfKeys: 1, lua: INCREMENT_SCRIPT });
    redis.defineCommand('rlDecrement', { numberOfKeys: 1, lua: DECREMENT_SCRIPT });
    redis.on('error', () => undefined);
    this.redis = redis;
  }

  /** Espera a conexao com o Redis (ate' `timeoutMs`); sem ela o contador local atende. */
  ready(timeoutMs = 3_000): Promise<boolean> {
    if (this.redis.status === 'ready') {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.redis.off('ready', onReady);
        resolve(false);
      }, timeoutMs);
      const onReady = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      this.redis.once('ready', onReady);
    });
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private key(key: string): string {
    return `${this.prefix}${key}`;
  }

  private usable(): boolean {
    return this.redis.status === 'ready' && Date.now() >= this.skipUntil;
  }

  private warn(error: unknown): void {
    this.skipUntil = Date.now() + 2_000;
    // Uma vez por minuto: com o Redis fora, cada tentativa de login cairia aqui.
    if (Date.now() - this.warnedAt > 60_000) {
      this.warnedAt = Date.now();
      this.options.logger?.warn({ err: error }, 'Redis fora do ar: o limite de tentativas conta so nesta instancia');
    }
  }

  private incrementLocal(key: string): ClientRateLimitInfo {
    const now = Date.now();
    let entry = this.local.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { hits: 0, resetAt: now + this.windowMs };
      this.local.set(key, entry);
      // Limpa o que ja venceu para a tabela nao crescer.
      if (this.local.size > 10_000) {
        for (const [candidate, value] of this.local) {
          if (value.resetAt <= now) {
            this.local.delete(candidate);
          }
        }
      }
    }
    entry.hits += 1;
    return { totalHits: entry.hits, resetTime: new Date(entry.resetAt) };
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    if (!this.usable()) {
      return this.incrementLocal(key);
    }
    try {
      const [hits, ttl] = await this.redis.rlIncrement(this.key(key), this.windowMs);
      return { totalHits: hits, resetTime: new Date(Date.now() + ttl) };
    } catch (error) {
      this.warn(error);
      return this.incrementLocal(key);
    }
  }

  async decrement(key: string): Promise<void> {
    const entry = this.local.get(key);
    if (entry && entry.hits > 0) {
      entry.hits -= 1;
    }
    if (!this.usable()) {
      return;
    }
    try {
      await this.redis.rlDecrement(this.key(key));
    } catch (error) {
      this.warn(error);
    }
  }

  async resetKey(key: string): Promise<void> {
    this.local.delete(key);
    if (!this.usable()) {
      return;
    }
    try {
      await this.redis.del(this.key(key));
    } catch (error) {
      this.warn(error);
    }
  }

  async shutdown(): Promise<void> {
    this.redis.disconnect();
  }
}
