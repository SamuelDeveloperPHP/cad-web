import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogMailer, createMemoryMailer } from './mailer.js';
import { inviteMail, resetMail } from './templates.js';
import { loadEnv } from '../../env.js';
import { buildLink, generateToken, hashToken } from '../tokens/tokens.service.js';

describe('e-mails e tokens', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('o HTML do convite escapa nome da empresa e e-mail de quem convidou', () => {
    const mail = inviteMail({
      to: 'a@b.com',
      tenantName: '<script>alert(1)</script> & Cia',
      inviterEmail: 'x"y@b.com',
      roleLabel: 'Membro',
      link: 'http://h/app/?invite=abc&x=1',
      expiresInDays: 7,
    });
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&lt;script&gt;');
    expect(mail.html).toContain('x&quot;y@b.com');
    expect(mail.html).toContain('href="http://h/app/?invite=abc&amp;x=1"');
    expect(mail.text).toContain('http://h/app/?invite=abc&x=1');
    expect(mail.text).toContain('7 dias');
  });

  it('o e-mail de redefinicao traz o link e a validade', () => {
    const mail = resetMail({ to: 'a@b.com', link: 'http://h/?reset=t', expiresInMinutes: 60 });
    expect(mail.subject).toContain('Redefinição');
    expect(mail.text).toContain('60 minutos');
    expect(mail.text).toContain('http://h/?reset=t');
  });

  it('gera tokens de 256 bits, distintos, e so o hash identifica o token', () => {
    const a = generateToken();
    const b = generateToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('monta o link preservando o caminho e outros parametros do endereco do editor', () => {
    expect(buildLink('https://h.com/app/', 'reset', 'T')).toBe('https://h.com/app/?reset=T');
    expect(buildLink('http://127.0.0.1:5173/', 'invite', 'T')).toBe('http://127.0.0.1:5173/?invite=T');
    expect(buildLink('https://h.com/app/?lang=pt', 'invite', 'T')).toBe('https://h.com/app/?lang=pt&invite=T');
  });

  it('os transportes memoria e log aceitam envio; memoria simula falha uma vez', async () => {
    const memory = createMemoryMailer();
    memory.failNext = true;
    await expect(memory.send({ to: 'a', subject: 's', text: 't', html: 'h' })).rejects.toThrow();
    await memory.send({ to: 'a', subject: 's', text: 't', html: 'h' });
    expect(memory.sent).toHaveLength(1);
    await expect(createLogMailer().send({ to: 'a', subject: 's', text: 't', html: 'h' })).resolves.toBeUndefined();
  });

  it('a configuracao do e-mail vem do ambiente e valida os valores', () => {
    vi.stubEnv('SMTP_HOST', '');
    vi.stubEnv('MAIL_TRANSPORT', '');
    expect(loadEnv().mailTransport).toBe('log');
    vi.stubEnv('SMTP_HOST', 'smtp.exemplo.com');
    vi.stubEnv('MAIL_TRANSPORT', '');
    expect(loadEnv().mailTransport).toBe('smtp');
    vi.stubEnv('SMTP_PORT', '465');
    expect(loadEnv().smtp).toMatchObject({ host: 'smtp.exemplo.com', port: 465, secure: true });
    vi.stubEnv('SMTP_PORT', '587');
    expect(loadEnv().smtp.secure).toBe(false);
    vi.stubEnv('MAIL_TRANSPORT', 'pombo');
    expect(() => loadEnv()).toThrow(/MAIL_TRANSPORT/);
    vi.stubEnv('MAIL_TRANSPORT', 'log');
    vi.stubEnv('SMTP_PORT', 'abc');
    expect(() => loadEnv()).toThrow(/SMTP_PORT/);
  });
});
