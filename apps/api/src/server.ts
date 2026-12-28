import pino from 'pino';
import { createApp, type AppDeps } from './app.js';
import { createDb } from './db/client.js';
import { env } from './env.js';
import { createRealtime } from './modules/realtime/realtime.server.js';
import { createLogMailer, createSmtpMailer, type Mailer } from './modules/mail/mailer.js';
import { backupProblem, createAlerter, type Alerter } from './modules/observability/alerts.js';
import { errorCaptureHooks } from './modules/observability/logHooks.js';
import { createObservability, type Observability } from './modules/observability/observability.js';
import { lastSuccessfulBackup, listBackupRuns } from './repositories/observability.repo.js';

const startedAt = Date.now();
let observability: Observability | null = null;

// Redige cabecalhos sensiveis (token e cookie) para nao vazarem nos logs.
const logger = pino({
  level: env.logLevel,
  redact: ['req.headers.authorization', 'req.headers.cookie'],
  hooks: errorCaptureHooks((error, message) => {
    void observability?.errors.capture({ source: 'api', error, context: { log: message } });
  }),
});

// Valida a configuracao obrigatoria antes de subir, falhando cedo se faltar.
const { databaseUrl, jwtSecret } = env;
if (!databaseUrl) {
  throw new Error('DATABASE_URL nao configurada');
}
if (!jwtSecret) {
  throw new Error('JWT_SECRET nao configurada');
}
// Em producao, exige um segredo forte o suficiente para assinar os tokens.
if (env.nodeEnv === 'production' && jwtSecret.length < 32) {
  throw new Error('JWT_SECRET muito curto para producao (use ao menos 32 caracteres)');
}

const { db, pool } = createDb(databaseUrl);

// Links dos e-mails apontam para o editor; em producao o endereco e obrigatorio.
if (!env.appUrl && env.nodeEnv === 'production') {
  throw new Error('APP_URL nao configurada (ex.: https://seu-dominio/app/)');
}
const appUrl = env.appUrl ?? 'http://127.0.0.1:5173/';

let mailer: Mailer;
if (env.mailTransport === 'smtp') {
  if (!env.smtp.host || !env.smtp.from) {
    throw new Error('SMTP_HOST e MAIL_FROM sao obrigatorios com MAIL_TRANSPORT=smtp');
  }
  mailer = createSmtpMailer({
    host: env.smtp.host,
    port: env.smtp.port,
    secure: env.smtp.secure,
    from: env.smtp.from,
    ...(env.smtp.user !== undefined ? { user: env.smtp.user } : {}),
    ...(env.smtp.pass !== undefined ? { pass: env.smtp.pass } : {}),
  });
} else {
  mailer = createLogMailer(logger);
  if (env.nodeEnv === 'production') {
    logger.warn('SMTP nao configurado em producao: convites e redefinicoes de senha nao serao entregues (so vao para o log).');
  }
}

let alerter: Alerter | null = null;
if (env.opsEmail) {
  alerter = createAlerter({ mailer, to: env.opsEmail, onFailure: (error) => logger.warn({ err: error }, 'falha ao enviar o aviso') });
}

observability = createObservability({
  db,
  processMetrics: env.opsToken !== undefined,
  ...(env.release ? { release: env.release } : {}),
  onNewError: (event) => alerter?.newError(event),
  // Aviso, e nao erro: senao a falha em registrar voltaria para o registro.
  onFailure: (error) => logger.warn({ err: error }, 'falha ao registrar o erro'),
});

// Colaboracao em tempo real (presenca, cursores e bloqueios) no mesmo processo da API.
const realtime = createRealtime({
  db,
  jwtSecret,
  logger,
  ...(env.corsOrigins ? { allowedOrigins: env.corsOrigins } : {}),
  ...(env.trustProxy !== undefined ? { trustProxy: env.trustProxy } : {}),
});

const deps: AppDeps = { db, jwtSecret, rateLimit: true, logger, mailer, appUrl, realtime, observability };
if (env.opsToken) deps.opsToken = env.opsToken;
if (env.trustProxy !== undefined) deps.trustProxy = env.trustProxy;
if (env.corsOrigins) {
  deps.corsOrigins = env.corsOrigins;
} else if (env.nodeEnv === 'production') {
  // Sem origens explicitas, o CORS reflete qualquer origem: perigoso em producao.
  logger.warn('CORS_ORIGINS nao definido em producao: o CORS refletira qualquer origem.');
}

const app = createApp(deps);

const server = app.listen(env.port, () => {
  logger.info(`CAD-WEB backend no ar na porta ${env.port} (${env.nodeEnv})`);
});

realtime.attach(server);

// Backup atrasado ou com falha vira aviso por e-mail.
if (env.backupMonitor) {
  const check = async (): Promise<void> => {
    const [latest] = await listBackupRuns(db, 1);
    const problem = backupProblem(latest, await lastSuccessfulBackup(db), Date.now(), startedAt);
    if (problem !== null) logger.warn(problem);
    alerter?.backup(problem);
  };
  setInterval(() => void check().catch((error: unknown) => logger.warn({ err: error }, 'falha ao conferir o backup')), 3_600_000).unref();
}

// Falha que derrubaria o processo: registra antes de sair (o orquestrador reinicia).
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(event, (error: unknown) => {
    logger.fatal({ err: error }, `falha nao tratada (${event})`);
    const saved = observability?.errors.capture({ source: 'api', error, context: { event } }) ?? Promise.resolve();
    void Promise.race([saved, new Promise((resolve) => setTimeout(resolve, 3_000))]).finally(() => process.exit(1));
  });
}

// Encerra o servidor e o pool de conexoes de forma ordenada ao receber sinal.
function shutdown(): void {
  logger.info('encerrando o backend...');
  void realtime.close();
  server.close(() => {
    void pool.end();
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
