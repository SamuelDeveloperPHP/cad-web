import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { addUserAndLogin, createProject, registerAndLogin } from '../../test/helpers.js';
import { XREF_FILE_MAGIC, detectAssetFormat } from './imageFormat.js';

// Mesmos vetores usados pelo kernel (detectImageFormat em packages/cad-core): as duas implementacoes concordam.
const vectors = JSON.parse(
  readFileSync(new URL('../../../../../packages/cad-core/test-vectors/image-signatures.json', import.meta.url), 'utf8'),
) as { cases: Array<{ name: string; hex: string; format: string | null }> };

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// PNG minimo (1 x 1) com a assinatura correta; a API nao decodifica, so confere a assinatura e o hash.
const png = (extra = 0) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(`imagem-${extra}`)]);

describe('assinatura dos arquivos (vetores compartilhados com o kernel)', () => {
  it.each(vectors.cases)('$name', ({ hex, format }) => {
    expect(detectAssetFormat(Uint8Array.from(Buffer.from(hex, 'hex')))).toBe(format);
  });
});

describe('arquivos de imagem dos desenhos', () => {
  let ctx: TestApp;
  let admin: string;
  let editor: { id: string; token: string };
  let guest: { id: string; token: string };
  let drawingId: string;
  let otherDrawing: string;

  const authed = (token: string) => (method: 'get' | 'put' | 'delete', url: string) =>
    request(ctx.app)[method](`/api/v1${url}`).set('Authorization', `Bearer ${token}`);

  const upload = (token: string, drawing: string, bytes: Buffer, hash = sha(bytes)) =>
    authed(token)('put', `/drawings/${drawing}/assets/${hash}`).set('Content-Type', 'application/octet-stream').send(bytes);

  async function newDrawing(token: string, projectId: string, name: string): Promise<string> {
    const res = await request(ctx.app).post(`/api/v1/projects/${projectId}/drawings`).set('Authorization', `Bearer ${token}`).send({ name, document: { entities: [] } });
    return res.body.drawing.id as string;
  }

  beforeEach(async () => {
    ctx = await makeTestApp();
    admin = await registerAndLogin(ctx.app, 'Acme Eng', 'admin@acme.com');
    editor = await addUserAndLogin(ctx.app, admin, 'ana@acme.com', 'member');
    guest = await addUserAndLogin(ctx.app, admin, 'convidado@acme.com', 'guest');
    const projectId = await createProject(ctx.app, admin, 'Obra');
    drawingId = await newDrawing(admin, projectId, 'Planta');
    otherDrawing = await newDrawing(admin, projectId, 'Corte');
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('envia, lista e baixa o arquivo com o tipo e o cache corretos', async () => {
    const file = png(1);
    const sent = await upload(admin, drawingId, file);

    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ stored: true, asset: { hash: sha(file), format: 'png', byteSize: file.length } });

    const list = await authed(admin)('get', `/drawings/${drawingId}/assets`);
    expect(list.status).toBe(200);
    expect(list.body.assets).toEqual([{ hash: sha(file), format: 'png', byteSize: file.length }]);

    const got = await authed(admin)('get', `/drawings/${drawingId}/assets/${sha(file)}`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    expect(got.headers['cache-control']).toContain('immutable');
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(got.headers['content-security-policy']).toContain('sandbox');
    expect(Buffer.compare(got.body as Buffer, file)).toBe(0);
  });

  it('aceita o arquivo de referencia externa pela assinatura (e so por ela)', async () => {
    const file = Buffer.from(`${XREF_FILE_MAGIC}{"schemaVersion":"1"}`);
    const sent = await upload(admin, drawingId, file);

    expect(sent.status).toBe(201);
    expect(sent.body.asset).toMatchObject({ hash: sha(file), format: 'xref' });

    const got = await authed(admin)('get', `/drawings/${drawingId}/assets/${sha(file)}`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(got.headers['content-type']).toBe('application/octet-stream');
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(got.body as Buffer, file)).toBe(0);

    // Só o cabeçalho (sem conteúdo) ou um texto parecido não servem.
    expect(detectAssetFormat(Uint8Array.from(Buffer.from(XREF_FILE_MAGIC)))).toBeNull();
    expect(detectAssetFormat(Uint8Array.from(Buffer.from('CADWEB-XREF-FILE {}')))).toBeNull();
    expect(XREF_FILE_MAGIC).toBe('CADWEB-XREF-FILE\n');
  });

  it('repetir o envio e inofensivo e o mesmo arquivo em outro desenho vira um registro so', async () => {
    const file = png(2);

    expect((await upload(admin, drawingId, file)).status).toBe(201);
    const again = await upload(admin, drawingId, file);
    expect(again.status).toBe(200);
    expect(again.body.stored).toBe(false);

    const second = await upload(admin, otherDrawing, file);
    expect(second.status).toBe(200);
    expect((await authed(admin)('get', `/drawings/${otherDrawing}/assets`)).body.assets).toHaveLength(1);
  });

  it('confere o hash, a assinatura e o corpo vazio', async () => {
    const file = png(3);

    const wrongHash = await upload(admin, drawingId, file, 'a'.repeat(64));
    expect(wrongHash.status).toBe(422);

    const badHash = await upload(admin, drawingId, file, 'nao-e-hash');
    expect(badHash.status).toBe(422);

    const notImage = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const rejected = await upload(admin, drawingId, notImage);
    expect(rejected.status).toBe(415);

    const empty = await authed(admin)('put', `/drawings/${drawingId}/assets/${sha(Buffer.alloc(0))}`).set('Content-Type', 'application/octet-stream').send(Buffer.alloc(0));
    expect(empty.status).toBe(422);

    expect((await authed(admin)('get', `/drawings/${drawingId}/assets`)).body.assets).toEqual([]);
  });

  it('recusa arquivo acima do limite sem guarda-lo', async () => {
    await ctx.close();
    ctx = await makeTestApp({ assets: { maxBytes: 1024, tenantQuotaBytes: 0 } });
    admin = await registerAndLogin(ctx.app, 'Acme Eng', 'admin@acme.com');
    const projectId = await createProject(ctx.app, admin, 'Obra');
    drawingId = await newDrawing(admin, projectId, 'Planta');

    const big = Buffer.concat([png(4), Buffer.alloc(2048, 7)]);
    const res = await upload(admin, drawingId, big);

    expect(res.status).toBe(413);
    expect((await authed(admin)('get', `/drawings/${drawingId}/assets`)).body.assets).toEqual([]);
  });

  it('aplica a cota da empresa (e reaproveitar um arquivo ja guardado nao gasta cota)', async () => {
    await ctx.close();
    ctx = await makeTestApp({ assets: { maxBytes: 1024 * 1024, tenantQuotaBytes: 100 } });
    admin = await registerAndLogin(ctx.app, 'Acme Eng', 'admin@acme.com');
    const projectId = await createProject(ctx.app, admin, 'Obra');
    drawingId = await newDrawing(admin, projectId, 'Planta');
    otherDrawing = await newDrawing(admin, projectId, 'Corte');

    const first = png(5); // ~ 8 + 8 bytes
    const second = Buffer.concat([png(6), Buffer.alloc(120, 1)]);

    expect((await upload(admin, drawingId, first)).status).toBe(201);
    const over = await upload(admin, drawingId, second);
    expect(over.status).toBe(413);
    expect(over.body.error).toBe('QuotaExceeded');
    // O mesmo arquivo em outro desenho nao gasta cota nova.
    expect((await upload(admin, otherDrawing, first)).status).toBe(200);
  });

  it('so editores enviam; leitores baixam; convidado sem acesso nao ve o desenho', async () => {
    const file = png(7);

    // O projeto e' da empresa (member vira editor); o convidado da empresa nao enxerga o projeto.
    expect((await upload(editor.token, drawingId, file)).status).toBe(201);
    expect((await authed(editor.token)('get', `/drawings/${drawingId}/assets/${sha(file)}`)).status).toBe(200);
    expect((await upload(guest.token, drawingId, png(8))).status).toBe(404);
    expect((await authed(guest.token)('get', `/drawings/${drawingId}/assets/${sha(file)}`)).status).toBe(404);
    expect((await request(ctx.app).get(`/api/v1/drawings/${drawingId}/assets/${sha(file)}`)).status).toBe(401);
  });

  it('visualizador do projeto le mas nao envia', async () => {
    const projectId = await createProject(ctx.app, admin, 'Restrito');
    const drawing = await newDrawing(admin, projectId, 'Nota');
    const file = png(9);
    await upload(admin, drawing, file);

    // Projeto restrito: ana entra so como visualizadora.
    await request(ctx.app).patch(`/api/v1/projects/${projectId}`).set('Authorization', `Bearer ${admin}`).send({ access: 'restricted' });
    await request(ctx.app).put(`/api/v1/projects/${projectId}/members/${editor.id}`).set('Authorization', `Bearer ${admin}`).send({ role: 'viewer' });

    expect((await authed(editor.token)('get', `/drawings/${drawing}/assets/${sha(file)}`)).status).toBe(200);
    const denied = await upload(editor.token, drawing, png(10));
    expect(denied.status).toBe(403);
  });

  it('o arquivo de um desenho nao e baixado por outro que nao o usa, nem de outra empresa', async () => {
    const file = png(11);
    await upload(admin, drawingId, file);

    expect((await authed(admin)('get', `/drawings/${otherDrawing}/assets/${sha(file)}`)).status).toBe(404);

    const outsider = await registerAndLogin(ctx.app, 'Outra Empresa', 'dono@outra.com');
    expect((await authed(outsider)('get', `/drawings/${drawingId}/assets/${sha(file)}`)).status).toBe(404);

    const outsiderProject = await createProject(ctx.app, outsider, 'Deles');
    const theirs = await newDrawing(outsider, outsiderProject, 'Deles');
    // O mesmo conteudo na outra empresa e' um arquivo separado.
    expect((await upload(outsider, theirs, file)).status).toBe(201);
  });

  it('apagar o desenho libera os arquivos que so ele usava e mantem os compartilhados', async () => {
    const own = png(12);
    const shared = png(13);
    await upload(admin, drawingId, own);
    await upload(admin, drawingId, shared);
    await upload(admin, otherDrawing, shared);

    expect((await authed(admin)('delete', `/drawings/${drawingId}`)).status).toBe(204);

    const { tenantAssetBytes } = await import('../../repositories/assets.repo.js');
    const registered = await request(ctx.app).get('/api/v1/me').set('Authorization', `Bearer ${admin}`);
    const tenantId = registered.body.user?.tenantId ?? registered.body.tenant?.id;
    expect(await tenantAssetBytes(ctx.db, tenantId)).toBe(shared.length);
    expect((await authed(admin)('get', `/drawings/${otherDrawing}/assets/${sha(shared)}`)).status).toBe(200);
  });

  it('registra o envio na auditoria uma vez por arquivo novo no desenho', async () => {
    const file = png(14);
    await upload(admin, drawingId, file);
    await upload(admin, drawingId, file);

    const audit = await request(ctx.app).get('/api/v1/audit?action=drawing.asset_uploaded').set('Authorization', `Bearer ${admin}`);
    expect(audit.status).toBe(200);
    expect(audit.body.events).toHaveLength(1);
    expect(audit.body.events[0]).toMatchObject({ action: 'drawing.asset_uploaded', actorEmail: 'admin@acme.com' });
    expect(audit.body.events[0].details).toMatchObject({ hash: sha(file), format: 'png' });
  });
});
