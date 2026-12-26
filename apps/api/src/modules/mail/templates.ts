import type { MailMessage } from './mailer.js';

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);

// Moldura simples e compativel com clientes de e-mail (estilos inline, sem imagens externas).
function layout(title: string, paragraphs: string[], link: string, button: string, footer: string): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 14px;line-height:1.5">${p}</p>`).join('');
  return `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f4f5f7;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#1f2933">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:8px;padding:28px">
<h1 style="margin:0 0 18px;font-size:20px">${escapeHtml(title)}</h1>
${body}
<p style="margin:22px 0"><a href="${escapeHtml(link)}" style="background:#2563eb;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:6px;display:inline-block">${escapeHtml(button)}</a></p>
<p style="margin:0 0 6px;font-size:12px;color:#52606d;word-break:break-all">Se o botão não funcionar, copie este endereço no navegador:<br>${escapeHtml(link)}</p>
<p style="margin:14px 0 0;font-size:12px;color:#52606d">${escapeHtml(footer)}</p>
</div></body></html>`;
}

export interface InviteMailInput {
  to: string;
  tenantName: string;
  inviterEmail: string;
  roleLabel: string;
  link: string;
  expiresInDays: number;
}

/** E-mail de convite para entrar na empresa. */
export function inviteMail(input: InviteMailInput): MailMessage {
  const subject = `Convite para o NexoCAD: ${input.tenantName}`;
  const intro = `${input.inviterEmail} convidou você para a empresa "${input.tenantName}" no NexoCAD, com o papel de ${input.roleLabel}.`;
  const footer = `O convite vale por ${input.expiresInDays} dias. Se você não esperava este e-mail, ignore-o.`;
  return {
    to: input.to,
    subject,
    text: `${intro}\n\nAceite o convite e defina sua senha:\n${input.link}\n\n${footer}\n`,
    html: layout(
      'Você foi convidado',
      [
        `${escapeHtml(input.inviterEmail)} convidou você para a empresa <b>${escapeHtml(input.tenantName)}</b> no NexoCAD, com o papel de <b>${escapeHtml(input.roleLabel)}</b>.`,
      ],
      input.link,
      'Aceitar convite',
      footer,
    ),
  };
}

export interface ResetMailInput {
  to: string;
  link: string;
  expiresInMinutes: number;
}

/** E-mail de redefinicao de senha. */
export function resetMail(input: ResetMailInput): MailMessage {
  const footer = `O link vale por ${input.expiresInMinutes} minutos e só pode ser usado uma vez. Se você não pediu a redefinição, ignore este e-mail: sua senha continua a mesma.`;
  return {
    to: input.to,
    subject: 'Redefinição de senha do NexoCAD',
    text: `Recebemos um pedido para redefinir a senha da sua conta no NexoCAD.\n\nEscolha uma nova senha:\n${input.link}\n\n${footer}\n`,
    html: layout(
      'Redefinição de senha',
      ['Recebemos um pedido para redefinir a senha da sua conta no NexoCAD.'],
      input.link,
      'Escolher nova senha',
      footer,
    ),
  };
}
