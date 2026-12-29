import express from 'express';
import type { Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Store } from 'express-rate-limit';
import { createHealthRouter } from './routes/health.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { accountRoutes } from './modules/account/account.routes.js';
import { auditRoutes } from './modules/audit/audit.routes.js';
import { libraryRoutes } from './modules/libraries/libraries.routes.js';
import { templateRoutes } from './modules/templates/templates.routes.js';
import { userRoutes } from './modules/users/users.routes.js';
import { projectRoutes } from './modules/projects/projects.routes.js';
import { drawingRoutes } from './modules/drawings/drawings.routes.js';
import { assetRoutes, type AssetLimits } from './modules/assets/assets.routes.js';
import { drawingVersionRoutes } from './modules/versioning/drawingVersion.routes.js';
import { branchRoutes } from './modules/versioning/branches.routes.js';
import { commitRoutes } from './modules/versioning/commits.routes.js';
import {
  drawingMergeRequestRoutes,
  mergeRequestRoutes,
} from './modules/versioning/mergeRequests.routes.js';
import { authenticate } from './middleware/authenticate.js';
import { authRateLimiter, buildCors } from './middleware/security.js';
import { notFound } from './middleware/notFound.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { clientErrorRoutes } from './modules/observability/clientErrors.routes.js';
import { createObservability, type Observability } from './modules/observability/observability.js';
import { opsRoutes } from './modules/observability/ops.routes.js';
import { requestId } from './modules/observability/requestId.js';
import type { RealtimeStats } from './modules/observability/metrics.js';
import type { AppDatabase } from './db/client.js';
import type { Mailer } from './modules/mail/mailer.js';
import { invitationRoutes } from './modules/invitations/invitations.routes.js';
import { recoveryRoutes } from './modules/auth/recovery.routes.js';
import type { RealtimeNotifier } from './modules/realtime/realtime.server.js';

/** Dependencias injetadas na aplicacao; facilita trocar o banco nos testes. */
export interface AppDeps {
  db: AppDatabase;
  jwtSecret: string;
  /** Origens permitidas no CORS; ausente reflete a origem (dev/testes). */
  corsOrigins?: readonly string[];
  /** Habilita o rate limit nas rotas de auth (padrao: true). */
  rateLimit?: boolean;
  /** Logger pino para o log de requisicoes; ausente desliga o log (testes). */
  logger?: Logger;
  /** Envio de e-mails (convites e redefinicao de senha). */
  mailer: Mailer;
  /** Endereco publico do editor, base dos links dos e-mails (ex.: https://host/app/). */
  appUrl: string;
  /** Limites dos arquivos de imagem dos desenhos; ausente usa os padroes (25 MB por arquivo, sem cota por empresa). */
  assets?: AssetLimits;
  /** Avisos de tempo real (desenho salvo, commit...); ausente desliga (testes simples). */
  realtime?: RealtimeNotifier & { stats?: RealtimeStats };
  /** Metricas e registro de erros; ausente cria os do proprio app. */
  observability?: Observability;
  /** Chave das rotas de operacao (/metrics, /ops); ausente as desliga. */
  opsToken?: string;
  /** Quantos proxies ha na frente (para o limite por endereco valer por cliente). */
  trustProxy?: number;
  /** Contador do limite de tentativas por limitador (Redis, com varias instancias); ausente = memoria. */
  rateLimitStore?: (name: string) => Store;
  /** O Redis do tempo real responde? Entra na prontidao como aviso (a API segue atendendo sem ele). */
  redisCheck?: () => Promise<boolean>;
}

/**
 * Monta a aplicacao Express com middlewares, seguranca e rotas, sem iniciar o
 * listen. Separar a criacao do app da escuta da porta permite testa-lo em
 * memoria, sem abrir uma conexao de rede. O corpo JSON e interpretado por
 * router, com limites proprios (desenhos CAD aceitam ate 25 MB).
 */
export function createApp(deps: AppDeps): Express {
  const app = express();

  // Nao revela a tecnologia do servidor.
  app.disable('x-powered-by');
  if (deps.trustProxy !== undefined) app.set('trust proxy', deps.trustProxy);

  const { metrics, errors } = deps.observability ?? createObservability({ db: deps.db });
  const stats = deps.realtime?.stats;
  if (stats) metrics.watchRealtime(() => stats.call(deps.realtime));

  app.use(requestId);
  app.use(metrics.middleware);

  // Log estruturado de requisicoes quando um logger e fornecido.
  if (deps.logger) {
    // As consultas de saude e de metricas, feitas a cada poucos segundos, ficam fora do log.
    app.use(pinoHttp({ logger: deps.logger, autoLogging: { ignore: (req) => /^\/(health|metrics)\b/.test(req.url ?? '') } }));
  }

  // Cabecalhos de seguranca e politica de CORS.
  app.use(helmet());
  app.use(buildCors(deps.corsOrigins));

  // Saude (liveness/readiness), sem versionamento.
  app.use('/health', createHealthRouter(deps.db, deps.redisCheck));

  // Operacao (metricas, erros e backups), so com a chave configurada.
  if (deps.opsToken) app.use(opsRoutes({ db: deps.db, metrics, token: deps.opsToken }));

  const v1 = express.Router();

  // Rotas publicas de autenticacao (com rate limit).
  if (deps.rateLimit ?? true) {
    v1.use('/auth', authRateLimiter(deps.rateLimitStore?.('auth')), authRoutes(deps), recoveryRoutes(deps));
  } else {
    v1.use('/auth', authRoutes(deps), recoveryRoutes(deps));
  }

  // Publica: o editor pode falhar antes de alguem entrar.
  v1.use(
    '/client-errors',
    clientErrorRoutes({ errors, rateLimit: deps.rateLimit ?? true, ...(deps.rateLimitStore ? { rateLimitStore: deps.rateLimitStore('client-errors') } : {}) }),
  );

  // Rotas protegidas: exigem um token valido (autenticacao aplicada uma vez).
  const secure = express.Router();
  secure.use(authenticate(deps.jwtSecret, deps.db));
  secure.use('/', accountRoutes(deps));
  secure.use('/users/invitations', invitationRoutes(deps));
  secure.use('/users', userRoutes(deps));
  secure.use('/audit', auditRoutes(deps));
  secure.use('/libraries', libraryRoutes(deps));
  secure.use('/templates', templateRoutes(deps));
  secure.use('/projects', projectRoutes(deps));
  secure.use('/drawings', drawingRoutes(deps));
  secure.use('/drawings', assetRoutes(deps));
  secure.use('/drawings', drawingVersionRoutes(deps));
  secure.use('/drawings', drawingMergeRequestRoutes(deps));
  secure.use('/branches', branchRoutes(deps));
  secure.use('/commits', commitRoutes(deps));
  secure.use('/merge-requests', mergeRequestRoutes(deps));
  v1.use(secure);

  app.use('/api/v1', v1);

  // Sempre por ultimo: rota inexistente e tratamento de erros.
  app.use(notFound);
  app.use(createErrorHandler(errors));

  return app;
}
