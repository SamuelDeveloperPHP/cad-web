import type { ImageFormat } from "@cad-web/cad-core";
import { apiUrl, getToken } from "./apiClient";

/** Arquivos de imagem de um desenho da nuvem (a API guarda os bytes por SHA-256 e confere o conteúdo). */

export type CloudImageInfo = Readonly<{ hash: string; format: ImageFormat; byteSize: number }>;

/** Erro de uma chamada de arquivo: `status` 0 = sem conexão, 404 = a nuvem ainda não tem o arquivo. */
export class ImageCloudError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "ImageCloudError";
  }
}

function headers(): Record<string, string> {
  const token = getToken();

  return token === null ? {} : { Authorization: `Bearer ${token}` };
}

async function call(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(apiUrl(path), { ...init, headers: { ...headers(), ...(init.headers as Record<string, string> | undefined) } });
  } catch {
    throw new ImageCloudError(0, "Não foi possível conectar ao servidor.");
  }
}

async function failure(response: Response): Promise<ImageCloudError> {
  let message = `Erro ${response.status}`;

  try {
    const data = (await response.json()) as { message?: unknown };
    if (typeof data.message === "string") message = data.message;
  } catch {
    // Corpo sem JSON: fica a mensagem genérica.
  }

  return new ImageCloudError(response.status, message);
}

/** Arquivos que o desenho já tem na nuvem. */
export async function listCloudImages(drawingId: string): Promise<ReadonlyArray<CloudImageInfo>> {
  const response = await call(`/api/v1/drawings/${drawingId}/assets`, { method: "GET" });

  if (!response.ok) throw await failure(response);

  return ((await response.json()) as { assets: CloudImageInfo[] }).assets;
}

/** Envia o arquivo (só quem edita o desenho). Devolve se era novo na empresa. */
export async function uploadCloudImage(drawingId: string, hash: string, bytes: Uint8Array): Promise<{ stored: boolean }> {
  const response = await call(`/api/v1/drawings/${drawingId}/assets/${hash}`, {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream" },
    body: bytes as unknown as BodyInit
  });

  if (!response.ok) throw await failure(response);

  return { stored: ((await response.json()) as { stored: boolean }).stored };
}

/** Baixa o arquivo; null quando a nuvem ainda não o tem (quem o inseriu pode não ter terminado de enviar). */
export async function downloadCloudImage(drawingId: string, hash: string): Promise<Uint8Array | null> {
  const response = await call(`/api/v1/drawings/${drawingId}/assets/${hash}`, { method: "GET" });

  if (response.status === 404) return null;
  if (!response.ok) throw await failure(response);

  return new Uint8Array(await response.arrayBuffer());
}
