// Leitor mínimo de ZIP para conferir o pacote exportado (entradas guardadas ou comprimidas com deflate).
import { inflateRawSync } from "node:zlib";

export function readZipEntries(zip: Buffer): Record<string, Buffer> {
  const entries: Record<string, Buffer> = {};
  let offset = 0;

  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const method = zip.readUInt16LE(offset + 8);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.toString("utf8", offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength;
    const data = zip.subarray(start, start + compressedSize);

    entries[name] = method === 0 ? Buffer.from(data) : inflateRawSync(data);
    offset = start + compressedSize;
  }

  return entries;
}
