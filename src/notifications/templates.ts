/**
 * Plain, inline-styled transactional emails. Every template returns HTML and a
 * text version. Never put identity numbers or full account numbers in an email.
 */
export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function layout(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html><body style="margin:0;background:#f5f7fb;font-family:Arial,Helvetica,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" style="max-width:520px;background:#ffffff;border-radius:12px;padding:32px">
<tr><td>
<p style="margin:0 0 24px;font-size:20px;font-weight:bold;color:#0f766e">PaySplit</p>
<h1 style="margin:0 0 16px;font-size:20px">${escapeHtml(title)}</h1>
${bodyHtml}
<p style="margin:32px 0 0;font-size:12px;color:#6b7280">This is an automated message from PaySplit. Please do not reply.</p>
</td></tr></table></td></tr></table></body></html>`;
}

function codeBlock(code: string): string {
  return `<p style="margin:24px 0;font-size:32px;letter-spacing:8px;font-weight:bold;text-align:center">${escapeHtml(code)}</p>`;
}

export function verificationCodeEmail(firstName: string, code: string): RenderedEmail {
  const name = escapeHtml(firstName);
  return {
    subject: 'Welcome to PaySplit: verify your email',
    html: layout(
      'Verify your email',
      `<p>Hi ${name}, welcome to PaySplit.</p>
<p>Enter this code to verify your email address:</p>
${codeBlock(code)}
<p>The code expires in 15 minutes. If you did not create a PaySplit account, you can ignore this email.</p>`,
    ),
    text: `Hi ${firstName}, welcome to PaySplit.\n\nYour verification code is ${code}. It expires in 15 minutes.\n\nIf you did not create a PaySplit account, you can ignore this email.`,
  };
}

export function passwordResetCodeEmail(firstName: string, code: string): RenderedEmail {
  const name = escapeHtml(firstName);
  return {
    subject: 'Your PaySplit password reset code',
    html: layout(
      'Reset your password',
      `<p>Hi ${name},</p>
<p>We received a request to reset your PaySplit password. Enter this code to choose a new one:</p>
${codeBlock(code)}
<p>The code expires in 15 minutes. If you did not ask for this, ignore this email; your password stays the same.</p>`,
    ),
    text: `Hi ${firstName},\n\nYour PaySplit password reset code is ${code}. It expires in 15 minutes.\n\nIf you did not ask for this, ignore this email; your password stays the same.`,
  };
}

export function accountExistsEmail(firstName: string): RenderedEmail {
  const name = escapeHtml(firstName);
  return {
    subject: 'Someone tried to sign up with your email',
    html: layout(
      'You already have a PaySplit account',
      `<p>Hi ${name},</p>
<p>Someone tried to create a new PaySplit account with this email address. You already have an account, so nothing was changed.</p>
<p>If this was you, sign in instead. If you forgot your password, use "Forgot password" on the sign-in screen.</p>`,
    ),
    text: `Hi ${firstName},\n\nSomeone tried to create a new PaySplit account with this email address. You already have an account, so nothing was changed.\n\nIf this was you, sign in instead, or use "Forgot password".`,
  };
}

export function passwordChangedEmail(firstName: string): RenderedEmail {
  const name = escapeHtml(firstName);
  return {
    subject: 'Your PaySplit password was changed',
    html: layout(
      'Your password was changed',
      `<p>Hi ${name},</p>
<p>Your PaySplit password was just reset, and every device was signed out.</p>
<p>If you did not do this, reset your password again straight away and contact support.</p>`,
    ),
    text: `Hi ${firstName},\n\nYour PaySplit password was just reset, and every device was signed out.\n\nIf you did not do this, reset your password again straight away and contact support.`,
  };
}
