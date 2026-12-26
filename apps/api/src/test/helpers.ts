import request from 'supertest';
import type { Express } from 'express';

/** Registra uma empresa + admin e devolve o token de acesso. */
export async function registerAndLogin(
  app: Express,
  tenantName: string,
  email: string,
): Promise<string> {
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({ tenantName, email, password: 'segredo123' });
  return res.body.token as string;
}

/** Cria um projeto e devolve o id. */
export async function createProject(app: Express, token: string, name: string): Promise<string> {
  const res = await request(app)
    .post('/api/v1/projects')
    .set('Authorization', `Bearer ${token}`)
    .send({ name });
  return res.body.project.id as string;
}

/** O admin cadastra um usuario na empresa e devolve o id e o token de login dele. */
export async function addUserAndLogin(
  app: Express,
  adminToken: string,
  email: string,
  role: 'admin' | 'member' | 'guest',
): Promise<{ id: string; token: string }> {
  const created = await request(app)
    .post('/api/v1/users')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ email, password: 'segredo123', role });
  const login = await request(app).post('/api/v1/auth/login').send({ email, password: 'segredo123' });
  return { id: created.body.user.id as string, token: login.body.token as string };
}

/** Extrai o token de um link `?invite=` / `?reset=` do texto de um e-mail. */
export function tokenFromMail(text: string, key: 'invite' | 'reset'): string {
  const match = new RegExp(`[?&]${key}=([A-Za-z0-9_-]+)`).exec(text);
  if (!match?.[1]) {
    throw new Error(`Sem link ${key} no e-mail`);
  }
  return match[1];
}
