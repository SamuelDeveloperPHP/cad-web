// Todo log de erro que traz uma exceção (auditoria, e-mail, tempo real...) entra no registro de erros.
import type { LoggerOptions } from 'pino';

export function errorCaptureHooks(capture: (error: unknown, message: string | undefined) => void): NonNullable<LoggerOptions['hooks']> {
  return {
    logMethod(args, method, level) {
      const [details, message] = args as unknown as [{ err?: unknown; tracked?: boolean; res?: unknown } | undefined, string | undefined];

      // Ficam de fora o que o errorHandler já registrou (`tracked`) e o resumo automático da requisição (`res`),
      // que repetiria cada erro 500 como um erro genérico.
      if (level >= 50 && details?.err !== undefined && details.tracked !== true && details.res === undefined) {
        capture(details.err, message);
      }
      method.apply(this, args);
    },
  };
}
