/** Erro HTTP esperado (validacao, autorizacao, conflito); o errorHandler o converte em resposta JSON. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const notFound = (message: string): HttpError => new HttpError(404, 'NotFound', message);
export const forbidden = (message: string): HttpError => new HttpError(403, 'Forbidden', message);
export const conflict = (message: string): HttpError => new HttpError(409, 'Conflict', message);
export const unprocessable = (message: string): HttpError =>
  new HttpError(422, 'ValidationError', message);
export const unavailable = (message: string): HttpError => new HttpError(503, 'ServiceUnavailable', message);
