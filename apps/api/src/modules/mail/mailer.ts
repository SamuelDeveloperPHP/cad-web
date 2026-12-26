import nodemailer from 'nodemailer';
import type { Logger } from 'pino';

/** Mensagem de e-mail em texto e HTML (o texto e a alternativa para clientes sem HTML). */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Envio de e-mails; a implementacao (SMTP, log, memoria) e escolhida na subida do servidor. */
export interface Mailer {
  /** smtp envia de verdade; log so registra no log (dev); memory guarda em memoria (testes). */
  readonly kind: 'smtp' | 'log' | 'memory';
  send(message: MailMessage): Promise<void>;
}

/** Configuracao do transporte SMTP (variaveis SMTP_* e MAIL_FROM). */
export interface SmtpConfig {
  host: string;
  port: number;
  /** TLS direto (porta 465); falso usa STARTTLS quando o servidor oferece. */
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

export function createSmtpMailer(config: SmtpConfig): Mailer {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    ...(config.user !== undefined ? { auth: { user: config.user, pass: config.pass ?? '' } } : {}),
  });
  return {
    kind: 'smtp',
    async send(message) {
      await transport.sendMail({
        from: config.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
    },
  };
}

/** Sem SMTP: o e-mail inteiro (com o link) vai para o log, util em desenvolvimento. */
export function createLogMailer(logger?: Logger): Mailer {
  return {
    kind: 'log',
    async send(message) {
      logger?.info({ to: message.to, subject: message.subject }, `E-mail (nao enviado, MAIL_TRANSPORT=log):\n${message.text}`);
    },
  };
}

/** Guarda as mensagens em memoria; `failNext` simula uma falha de envio. */
export interface MemoryMailer extends Mailer {
  readonly kind: 'memory';
  readonly sent: MailMessage[];
  failNext: boolean;
}

export function createMemoryMailer(): MemoryMailer {
  const mailer: MemoryMailer = {
    kind: 'memory',
    sent: [],
    failNext: false,
    async send(message) {
      if (mailer.failNext) {
        mailer.failNext = false;
        throw new Error('falha simulada de envio');
      }
      mailer.sent.push(message);
    },
  };
  return mailer;
}
