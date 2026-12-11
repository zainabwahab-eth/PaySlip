import { formatLagosDateTime } from '../common/lagos-time.js';
/**
 * Plain, inline-styled transactional emails. Every template returns HTML and a
 * text version. Never put identity numbers or account numbers in an email.
 */
export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
  /** Short text for the in-app feed. Only account events have it; codes and sign-up notices do not. */
  inApp?: { title: string; body: string };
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

export function verificationCodeEmail(
  firstName: string,
  code: string,
): RenderedEmail {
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

export function passwordResetCodeEmail(
  firstName: string,
  code: string,
): RenderedEmail {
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
<p>Your PaySplit password was just changed, and every other device was signed out.</p>
<p>If you did not do this, reset your password straight away and contact support.</p>`,
    ),
    text: `Hi ${firstName},\n\nYour PaySplit password was just changed, and every other device was signed out.\n\nIf you did not do this, reset your password straight away and contact support.`,
    inApp: {
      title: 'Password changed',
      body: 'Your password was changed and other devices were signed out. If this was not you, reset it now.',
    },
  };
}

export function kycApprovedEmail(
  firstName: string,
  salaryAccountReady: boolean,
): RenderedEmail {
  const name = escapeHtml(firstName);
  const account = salaryAccountReady
    ? 'Your dedicated salary account is ready. Open PaySplit to see its bank name, account number and account name, and share them with your employer or payroll team.'
    : 'We are setting up your dedicated salary account now. It will appear in PaySplit as soon as it is ready.';
  return {
    subject: 'Your identity is verified',
    html: layout(
      'Identity verified',
      `<p>Hi ${name},</p>
<p>Your ID and liveness check have been confirmed, so your account now has full access to PaySplit.</p>
<p>${escapeHtml(account)}</p>`,
    ),
    text: `Hi ${firstName},\n\nYour ID and liveness check have been confirmed, so your account now has full access to PaySplit.\n\n${account}`,
    inApp: {
      title: 'Identity verified',
      body: salaryAccountReady
        ? 'Your account has full access and your salary account is ready.'
        : 'Your account has full access. Your salary account is being set up.',
    },
  };
}

export function kycRejectedEmail(firstName: string): RenderedEmail {
  const name = escapeHtml(firstName);
  const body =
    'We could not complete your identity verification after several attempts, so it has been closed. Contact PaySplit support and we will help you finish it.';
  return {
    subject: 'We could not verify your identity',
    html: layout(
      'Verification unsuccessful',
      `<p>Hi ${name},</p>\n<p>${escapeHtml(body)}</p>`,
    ),
    text: `Hi ${firstName},\n\n${body}`,
    inApp: {
      title: 'Verification unsuccessful',
      body: 'We could not verify your identity. Contact support to finish it.',
    },
  };
}

export function salaryReceivedEmail(
  firstName: string,
  amount: string,
  senderName: string | null,
  receivedOn: string,
): RenderedEmail {
  const name = escapeHtml(firstName);
  const from = senderName ? ` from ${senderName}` : '';
  return {
    subject: `Salary received: ${amount}`,
    html: layout(
      'Salary received',
      `<p>Hi ${name},</p>
<p>We received <strong>${escapeHtml(amount)}</strong>${escapeHtml(from)} in your PaySplit salary account on ${escapeHtml(receivedOn)}.</p>
<p>Your active split rules will run on it automatically. You can see the details in PaySplit.</p>`,
    ),
    text: `Hi ${firstName},\n\nWe received ${amount}${from} in your PaySplit salary account on ${receivedOn}.\n\nYour active split rules will run on it automatically. You can see the details in PaySplit.`,
    inApp: {
      title: 'Salary received',
      body: `${amount}${from} arrived in your salary account.`,
    },
  };
}

export interface SplitSummaryLine {
  name: string;
  amount: string;
  status: string;
}

export function splitSummaryEmail(
  firstName: string,
  s: {
    trigger: 'AUTO' | 'MANUAL';
    reference: string;
    status: string;
    available: string;
    toWallets: string;
    toBeneficiaries: string;
    remaining: string;
    lines: SplitSummaryLine[];
  },
): RenderedEmail {
  const name = escapeHtml(firstName);
  const what =
    s.trigger === 'AUTO'
      ? 'Your salary was split'
      : 'Your Run Now split finished';
  const rows = s.lines
    .map(
      (l) =>
        `<tr><td style="padding:4px 8px 4px 0">${escapeHtml(l.name)}</td><td style="padding:4px 8px;text-align:right">${escapeHtml(l.amount)}</td><td style="padding:4px 0 4px 8px;color:#6b7280">${escapeHtml(l.status)}</td></tr>`,
    )
    .join('');
  const textLines = s.lines
    .map((l) => `- ${l.name}: ${l.amount} (${l.status})`)
    .join('\n');
  return {
    subject: `${what}: ${s.status.toLowerCase().replace('_', ' ')}`,
    html: layout(
      what,
      `<p>Hi ${name},</p>
<p>Split ${escapeHtml(s.reference)} finished with status <strong>${escapeHtml(s.status)}</strong>.</p>
<p>Available: ${escapeHtml(s.available)}<br>To wallets: ${escapeHtml(s.toWallets)}<br>To beneficiaries: ${escapeHtml(s.toBeneficiaries)}<br>Left unallocated: ${escapeHtml(s.remaining)}</p>
<table role="presentation" style="font-size:14px;border-collapse:collapse">${rows}</table>
<p>Unallocated money stays in your salary balance. You can see every allocation in PaySplit.</p>`,
    ),
    text: `Hi ${firstName},\n\nSplit ${s.reference} finished with status ${s.status}.\n\nAvailable: ${s.available}\nTo wallets: ${s.toWallets}\nTo beneficiaries: ${s.toBeneficiaries}\nLeft unallocated: ${s.remaining}\n\n${textLines}\n\nUnallocated money stays in your salary balance.`,
    inApp: {
      title: what,
      body: `${s.toWallets} to wallets, ${s.toBeneficiaries} to beneficiaries, ${s.remaining} left unallocated.`,
    },
  };
}

export function transferFailedEmail(
  firstName: string,
  amount: string,
  beneficiaryName: string,
  reason: string,
): RenderedEmail {
  const name = escapeHtml(firstName);
  return {
    subject: `Transfer to ${beneficiaryName} failed`,
    html: layout(
      'A transfer failed',
      `<p>Hi ${name},</p>
<p>Your transfer of <strong>${escapeHtml(amount)}</strong> to ${escapeHtml(beneficiaryName)} did not go through: ${escapeHtml(reason)}.</p>
<p>The money (and any fee held for it) is back in your salary balance. You can check the beneficiary's details and use Run Now to try again.</p>`,
    ),
    text: `Hi ${firstName},\n\nYour transfer of ${amount} to ${beneficiaryName} did not go through: ${reason}.\n\nThe money (and any fee held for it) is back in your salary balance. You can check the beneficiary's details and use Run Now to try again.`,
    inApp: {
      title: 'Transfer failed',
      body: `${amount} to ${beneficiaryName} did not go through. The money is back in your salary balance.`,
    },
  };
}

export function transferReversedEmail(
  firstName: string,
  amount: string,
  beneficiaryName: string,
): RenderedEmail {
  const name = escapeHtml(firstName);
  return {
    subject: `Transfer to ${beneficiaryName} was returned`,
    html: layout(
      'A transfer was returned',
      `<p>Hi ${name},</p>
<p>The receiving bank sent back your transfer of <strong>${escapeHtml(amount)}</strong> to ${escapeHtml(beneficiaryName)}.</p>
<p>The amount is back in your salary balance. The transfer fee, if any, is not refunded by the bank.</p>`,
    ),
    text: `Hi ${firstName},\n\nThe receiving bank sent back your transfer of ${amount} to ${beneficiaryName}.\n\nThe amount is back in your salary balance. The transfer fee, if any, is not refunded by the bank.`,
    inApp: {
      title: 'Transfer returned',
      body: `${amount} to ${beneficiaryName} was sent back by the bank and is in your salary balance.`,
    },
  };
}

export function transferReceiptEmail(r: {
  firstName: string;
  amount: string;
  fee: string;
  beneficiaryName: string;
  bankName: string;
  accountNumberMasked: string;
  reference: string;
  completedAt: Date;
}): RenderedEmail {
  const when = formatLagosDateTime(r.completedAt);
  const to = `${r.beneficiaryName} (${r.bankName} ${r.accountNumberMasked})`;
  return {
    subject: `Receipt: ${r.amount} sent to ${r.beneficiaryName}`,
    html: layout(
      'Transfer receipt',
      `<p>Hi ${escapeHtml(r.firstName)},</p>
<p>Your transfer of <strong>${escapeHtml(r.amount)}</strong> to ${escapeHtml(to)} was completed on ${escapeHtml(when)}.</p>
<p>Fee: ${escapeHtml(r.fee)}<br>Reference: ${escapeHtml(r.reference)}</p>
<p>You can download a PDF receipt from your transaction history in PaySplit.</p>`,
    ),
    text: `Hi ${r.firstName},\n\nYour transfer of ${r.amount} to ${to} was completed on ${when}.\n\nFee: ${r.fee}\nReference: ${r.reference}\n\nYou can download a PDF receipt from your transaction history in PaySplit.`,
    inApp: {
      title: 'Transfer completed',
      body: `${r.amount} sent to ${r.beneficiaryName}.`,
    },
  };
}
