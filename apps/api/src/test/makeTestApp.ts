import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from 'pino';
import { createApp } from '../app.js';
import { createMemoryMailer, type MemoryMailer } from '../modules/mail/mailer.js';
import type { AppDatabase } from '../db/client.js';
import { migrationsFolder } from '../db/paths.js';
import { createRealtime, type RealtimeHub, type RealtimeOptions } from '../modules/realtime/realtime.server.js';
import * as schema from '../db/schema.js';

/** Backend de teste com um PostgreSQL em memoria (PGlite) ja migrado. */
export interface TestApp {
  app: ReturnType<typeof createApp>;
  db: AppDatabase;
  jwtSecret: string;
  mailer: MemoryMailer;
  /** Servico de tempo real ja ligado ao app (usar `listen` para abrir a porta). */
  realtime: RealtimeHub;
  /** Abre o app em uma porta livre (com o canal WebSocket) e devolve o endereco ws. */
  listen: () => Promise<{ wsUrl: string; httpUrl: string; server: Server }>;
  close: () => Promise<void>;
}

/** Ajustes opcionais para exercitar o hardening (rate limit, CORS, logger). */
export interface TestAppOverrides {
  rateLimit?: boolean;
  corsOrigins?: readonly string[];
  logger?: Logger;
  opsToken?: string;
  realtime?: Partial<
    Pick<RealtimeOptions, 'joinTimeoutMs' | 'heartbeatMs' | 'maxSessionsPerUser' | 'allowedOrigins' | 'flushDebounceMs' | 'flushMaxWaitMs'>
  >;
}

/** Cria um backend isolado para testes, com banco proprio e migrado. */
export async function makeTestApp(overrides: TestAppOverrides = {}): Promise<TestApp> {
  const client = new PGlite();
  const pgliteDb = drizzle(client, { schema });
  await migrate(pgliteDb, { migrationsFolder });

  // O Drizzle do PGlite expoe a mesma API do node-postgres em runtime.
  const db = pgliteDb as unknown as AppDatabase;
  const jwtSecret = 'test-secret-cad-web';

  // O rate limit fica desligado por padrao para nao interferir nos testes.
  const mailer = createMemoryMailer();
  const realtime = createRealtime({ db, jwtSecret, ...overrides.realtime });
  const app = createApp({
    realtime,
    db,
    jwtSecret,
    mailer,
    appUrl: 'http://app.test/app/',
    rateLimit: overrides.rateLimit ?? false,
    ...(overrides.corsOrigins ? { corsOrigins: overrides.corsOrigins } : {}),
    ...(overrides.logger ? { logger: overrides.logger } : {}),
    ...(overrides.opsToken ? { opsToken: overrides.opsToken } : {}),
  });

  const servers: Server[] = [];
  return {
    app,
    db,
    jwtSecret,
    mailer,
    realtime,
    listen: async () => {
      const server = createServer(app);
      realtime.attach(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      servers.push(server);
      const { port } = server.address() as AddressInfo;
      return { wsUrl: `ws://127.0.0.1:${port}/api/v1/realtime`, httpUrl: `http://127.0.0.1:${port}`, server };
    },
    close: async () => {
      await realtime.close();
      for (const server of servers) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await client.close();
    },
  };
}
