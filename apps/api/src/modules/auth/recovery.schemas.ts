import { z } from 'zod';

// Token de link: base64url de 32 bytes (43 caracteres); aceita folga para nao revelar o formato.
const tokenField = z.string().min(20).max(200);
const passwordField = z.string().min(8).max(200);

export const lookupInviteSchema = z.object({ token: tokenField });
export const acceptInviteSchema = z.object({ token: tokenField, password: passwordField });
export const forgotPasswordSchema = z.object({ email: z.email().trim() });
export const resetPasswordSchema = z.object({ token: tokenField, password: passwordField });
