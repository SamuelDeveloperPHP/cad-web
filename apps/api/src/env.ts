// Centraliza a leitura das variaveis de ambiente do backend e aplica
// valores padrao seguros para o desenvolvimento local.

/** Descreve as configuracoes derivadas do ambiente de execucao. */
export interface AppEnv {
  /** Porta HTTP em que o servidor escuta. */
  readonly port: number;
  /** Ambiente de execucao (development, test, production). */
  readonly nodeEnv: string;
  /** String de conexao com o PostgreSQL (obrigatoria para subir o servidor). */
  readonly databaseUrl: string | undefined;
  /** Segredo usado para assinar os tokens JWT (obrigatorio para subir). */
  readonly jwtSecret: string | undefined;
  /** Origens permitidas no CORS; ausente reflete a origem da requisicao. */
  readonly corsOrigins: readonly string[] | undefined;
  /** Nivel de log do pino (trace, debug, info, warn, error, fatal). */
  readonly logLevel: string;
  /** Chave das rotas de operacao (/metrics e /ops); ausente as desliga. */
  readonly opsToken: string | undefined;
  /** E-mail de quem hospeda, avisado de erros novos e de backup com problema. */
  readonly opsEmail: string | undefined;
  /** Confere o backup de hora em hora (ligado onde o servico de backup roda). */
  readonly backupMonitor: boolean;
  /** Proxies na frente da API (Nginx = 1). */
  readonly trustProxy: number | undefined;
  /**
   * Redis compartilhado por varias instancias da API (tempo real entre instancias e limite de tentativas).
   * Ausente = uma instancia so, tudo em memoria.
   */
  readonly redisUrl: string | undefined;
  /** Nome desta instancia no Redis (padrao: maquina-processo-sufixo; precisa ser unico entre as instancias vivas). */
  readonly instanceId: string | undefined;
  /** Prefixo das chaves no Redis (varios ambientes no mesmo Redis). */
  readonly redisKeyPrefix: string | undefined;
  /** Tamanho maximo de um arquivo de imagem de desenho, em MB (o Nginx tambem limita: client_max_body_size). */
  readonly assetMaxMb: number;
  /** Total de imagens guardadas por empresa, em MB; 0 = sem limite. */
  readonly assetTenantQuotaMb: number;
  /** Versao implantada, anotada nos erros registrados. */
  readonly release: string | undefined;
  /** Endereco publico do editor (base dos links dos e-mails). */
  readonly appUrl: string | undefined;
  /** smtp envia de verdade; log so registra no log. Padrao: smtp se SMTP_HOST existir. */
  readonly mailTransport: 'smtp' | 'log';
  readonly smtp: {
    readonly host: string | undefined;
    readonly port: number;
    readonly secure: boolean;
    readonly user: string | undefined;
    readonly pass: string | undefined;
    readonly from: string | undefined;
  };
}

/** Le um numero inteiro opcional do ambiente (vazio = padrao) dentro de um intervalo. */
function readNumber(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} invalido: "${raw}" (inteiro entre ${min} e ${max})`);
  }
  return value;
}

/** Le e valida as variaveis de ambiente, usando padroes de desenvolvimento. */
export function loadEnv(): AppEnv {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const rawPort = process.env.PORT ?? '3333';
  const port = Number.parseInt(rawPort, 10);

  // Garante que a porta configurada e um numero valido antes de subir o app.
  if (Number.isNaN(port) || port <= 0) {
    throw new Error(`PORT invalida: "${rawPort}"`);
  }

  // Aceita uma lista de origens separadas por virgula.
  const corsRaw = process.env.CORS_ORIGINS;
  const corsOrigins = corsRaw
    ? corsRaw.split(',').map((origin) => origin.trim()).filter((origin) => origin.length > 0)
    : undefined;

  const logLevel = process.env.LOG_LEVEL ?? 'info';

  const smtpPort = Number.parseInt(process.env.SMTP_PORT || '587', 10);
  if (Number.isNaN(smtpPort) || smtpPort <= 0) {
    throw new Error(`SMTP_PORT invalida: "${process.env.SMTP_PORT}"`);
  }
  // Variavel vazia (ex.: docker-compose sem valor) conta como ausente.
  const transportRaw = process.env.MAIL_TRANSPORT || undefined;
  if (transportRaw !== undefined && transportRaw !== 'smtp' && transportRaw !== 'log') {
    throw new Error(`MAIL_TRANSPORT invalido: "${transportRaw}" (use smtp ou log)`);
  }
  const mailTransport = transportRaw ?? (process.env.SMTP_HOST ? 'smtp' : 'log');

  const trustRaw = process.env.TRUST_PROXY || undefined;
  const trustProxy = trustRaw === undefined ? undefined : Number.parseInt(trustRaw, 10);
  if (trustProxy !== undefined && (Number.isNaN(trustProxy) || trustProxy < 0)) {
    throw new Error(`TRUST_PROXY invalido: "${trustRaw}" (numero de proxies)`);
  }
  const redisUrl = process.env.REDIS_URL || undefined;
  if (redisUrl !== undefined && !/^rediss?:\/\//.test(redisUrl)) {
    throw new Error('REDIS_URL invalida (use redis://host:porta ou rediss://host:porta)');
  }
  const instanceId = process.env.INSTANCE_ID || undefined;
  if (instanceId !== undefined && !/^[A-Za-z0-9._-]{1,64}$/.test(instanceId)) {
    throw new Error('INSTANCE_ID invalido (ate 64 caracteres: letras, numeros, ponto, hifen e sublinhado)');
  }
  const opsToken = process.env.OPS_TOKEN || undefined;
  if (opsToken !== undefined && opsToken.length < 16) {
    throw new Error('OPS_TOKEN muito curto (use ao menos 16 caracteres)');
  }

  const assetMaxMb = readNumber('ASSET_MAX_MB', 25, 1, 500);
  const assetTenantQuotaMb = readNumber('ASSET_TENANT_QUOTA_MB', 0, 0, 10_000_000);

  return {
    assetMaxMb,
    assetTenantQuotaMb,
    opsToken,
    redisUrl,
    instanceId,
    redisKeyPrefix: process.env.REDIS_KEY_PREFIX || undefined,
    opsEmail: process.env.OPS_EMAIL || undefined,
    backupMonitor: process.env.BACKUP_MONITOR === '1',
    trustProxy,
    release: process.env.APP_RELEASE || undefined,
    port,
    nodeEnv,
    databaseUrl: process.env.DATABASE_URL,
    jwtSecret: process.env.JWT_SECRET,
    corsOrigins,
    logLevel,
    appUrl: process.env.APP_URL || undefined,
    mailTransport,
    smtp: {
      host: process.env.SMTP_HOST,
      port: smtpPort,
      // Porta 465 usa TLS direto; as demais, STARTTLS quando disponivel.
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : smtpPort === 465,
      user: process.env.SMTP_USER || undefined,
      pass: process.env.SMTP_PASS || undefined,
      from: process.env.MAIL_FROM || undefined,
    },
  };
}

/** Expoe uma instancia unica das configuracoes para uso em todo o backend. */
export const env: AppEnv = loadEnv();
