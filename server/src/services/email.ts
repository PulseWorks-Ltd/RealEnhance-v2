import { MailService } from '@sendgrid/mail';

/**
 * Email sending for the whole app. Two providers, chosen by EMAIL_PROVIDER:
 *   - "sendgrid" (default): SENDGRID_API_KEY, SENDGRID_FROM_EMAIL,
 *     optional SENDGRID_USE_TEMPLATES + SENDGRID_TEMPLATE_ID
 *   - "mailgun": MAILGUN_API_KEY, MAILGUN_DOMAIN, MAILGUN_REGION ("us" or "eu")
 * EMAIL_FROM (e.g. "RealEnhance <noreply@mg.example.com>") overrides the
 * sender for either provider. Switching back is just changing EMAIL_PROVIDER.
 */
export type EmailProvider = 'sendgrid' | 'mailgun';

export function emailProvider(): EmailProvider {
  return String(process.env.EMAIL_PROVIDER || '').trim().toLowerCase() === 'mailgun' ? 'mailgun' : 'sendgrid';
}

/** Whether the chosen provider has the settings it needs to send. */
export function emailConfigured(): boolean {
  if (emailProvider() === 'mailgun') return !!(process.env.MAILGUN_API_KEY && process.env.MAILGUN_DOMAIN);
  return !!process.env.SENDGRID_API_KEY;
}

const PLAIN_ADDRESS = /^[^\s@<>"'`]+@[^\s@<>"'`]+\.[^\s@<>"'`]+$/;

/**
 * Tidies a sender setting and checks its shape. Accepts "name@domain" or
 * "Display Name <name@domain>"; strips stray wrapping quotes or backticks.
 * Returns null when it still isn't a usable address.
 */
export function normaliseFromAddress(raw: string | undefined): string | null {
  let value = String(raw ?? '').trim();
  while (/^(["'`]).*\1$/.test(value) && value.length > 1) value = value.slice(1, -1).trim();
  if (!value) return null;
  if (PLAIN_ADDRESS.test(value)) return value;
  const named = value.match(/^(.*?)\s*<\s*([^<>]+?)\s*>$/);
  if (!named) return null;
  const name = named[1].trim().replace(/^["']|["']$/g, '').trim();
  const address = named[2].trim();
  if (!PLAIN_ADDRESS.test(address)) return null;
  if (/[<>`]/.test(name)) return null;
  return name ? `${name} <${address}>` : address;
}

/** The Mailgun sending domain, without any https:// or slashes pasted in. */
function mailgunDomain(): string {
  return String(process.env.MAILGUN_DOMAIN || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

let warnedBadFrom = false;

/** Sender address for app emails. */
export function defaultFromEmail(): string {
  const fallback =
    emailProvider() === 'mailgun'
      ? `RealEnhance <noreply@${mailgunDomain()}>`
      : process.env.SENDGRID_FROM_EMAIL || 'noreply@polishmypic.com';
  const explicitRaw = process.env.EMAIL_FROM;
  if (explicitRaw && explicitRaw.trim()) {
    const explicit = normaliseFromAddress(explicitRaw);
    if (explicit) return explicit;
    if (!warnedBadFrom) {
      warnedBadFrom = true;
      console.warn(`[EMAIL] EMAIL_FROM is not a valid address (${JSON.stringify(explicitRaw)}); using ${fallback} instead`);
    }
  }
  return fallback;
}

function mailgunApiBase(): string {
  const override = process.env.MAILGUN_API_BASE?.trim().replace(/\/+$/, '');
  if (override) return override;
  return String(process.env.MAILGUN_REGION || '').trim().toLowerCase() === 'eu'
    ? 'https://api.eu.mailgun.net'
    : 'https://api.mailgun.net';
}

if (!emailConfigured()) {
  console.warn(`[EMAIL] ${emailProvider()} is not configured - email notifications disabled`);
}

const mailService = new MailService();
if (process.env.SENDGRID_API_KEY) {
  mailService.setApiKey(process.env.SENDGRID_API_KEY);
}

// Check if dynamic templates are enabled (SendGrid only)
const USE_DYNAMIC_TEMPLATES = process.env.SENDGRID_USE_TEMPLATES === '1' || process.env.SENDGRID_USE_TEMPLATES === 'true';
const DYNAMIC_TEMPLATE_ID = process.env.SENDGRID_TEMPLATE_ID || '';

if (USE_DYNAMIC_TEMPLATES && !DYNAMIC_TEMPLATE_ID) {
  console.warn('[EMAIL] SENDGRID_USE_TEMPLATES is enabled but SENDGRID_TEMPLATE_ID is not set');
}

/** SendGrid dynamic templates only apply when SendGrid is the provider. */
function useSendgridTemplates(): boolean {
  return emailProvider() === 'sendgrid' && USE_DYNAMIC_TEMPLATES && !!DYNAMIC_TEMPLATE_ID;
}

interface EmailParams {
  to: string;
  from: string;
  subject: string;
  text?: string;
  html?: string;
  attachments?: Array<{
    filename: string;
    content: Buffer;
    type: string;
  }>;
}

async function sendViaMailgun(params: EmailParams): Promise<boolean> {
  const domain = mailgunDomain();
  const form = new FormData();
  form.append('from', params.from);
  form.append('to', params.to);
  form.append('subject', params.subject);
  if (params.text) form.append('text', params.text);
  if (params.html) form.append('html', params.html);
  for (const file of params.attachments || []) {
    form.append('attachment', new Blob([new Uint8Array(file.content)], { type: file.type }), file.filename);
  }
  try {
    const res = await fetch(`${mailgunApiBase()}/v3/${encodeURIComponent(domain)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`api:${process.env.MAILGUN_API_KEY}`).toString('base64')}` },
      body: form,
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      console.error(`[EMAIL] Mailgun send failed: ${res.status} ${detail} (from: ${JSON.stringify(params.from)})`);
      return false;
    }
    return true;
  } catch (error) {
    console.error('[EMAIL] Mailgun send error:', error);
    return false;
  }
}

export async function sendEmail(params: EmailParams): Promise<boolean> {
  if (!emailConfigured()) {
    console.log(`Email notification skipped - ${emailProvider()} not configured`);
    return false;
  }
  
  if (!params.to || !params.from) {
    console.error('Email send failed: missing required to or from fields');
    return false;
  }

  if (emailProvider() === 'mailgun') return sendViaMailgun(params);
  
  try {
    const emailData: any = {
      to: params.to,
      from: params.from,
      subject: params.subject,
    };
    
    if (params.text) emailData.text = params.text;
    if (params.html) emailData.html = params.html;
    if (params.attachments) emailData.attachments = params.attachments;
    
    await mailService.send(emailData);
    return true;
  } catch (error) {
    console.error('SendGrid email error:', error);
    return false;
  }
}

interface TemplateEmailParams {
  to: string;
  from: string;
  notificationType: 'invitation' | 'password_reset' | 'subscription_update' | 'bundle_purchase' | 'batch_complete';
  heading: string;
  greeting: string;
  bodyText: string;
  ctaText?: string;
  ctaUrl?: string;
  footerText?: string;
  additionalInfo?: string;
}

/**
 * Send email using SendGrid dynamic template
 * Template must be created in SendGrid dashboard with these dynamic fields:
 * - notification_type, heading, greeting, body_text, cta_text, cta_url, footer_text, additional_info
 */
export async function sendTemplateEmail(params: TemplateEmailParams): Promise<boolean> {
  if (!emailConfigured()) {
    console.log(`[EMAIL] Email notification skipped - ${emailProvider()} not configured`);
    return false;
  }

  if (!useSendgridTemplates()) {
    console.log('[EMAIL] Dynamic templates not configured, falling back to plain email');
    // Fallback: construct simple HTML email
    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #2563eb;">${params.heading}</h2>
        <p>${params.greeting}</p>
        <p>${params.bodyText}</p>
        ${params.ctaUrl && params.ctaText ? `
          <div style="margin: 30px 0;">
            <a href="${params.ctaUrl}" style="background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
              ${params.ctaText}
            </a>
          </div>
        ` : ''}
        ${params.additionalInfo ? `<p style="color: #6b7280; font-size: 14px;">${params.additionalInfo}</p>` : ''}
        ${params.footerText ? `
          <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;" />
          <p style="color: #9ca3af; font-size: 12px;">${params.footerText}</p>
        ` : ''}
      </div>
    `;
    return sendEmail({
      to: params.to,
      from: params.from,
      subject: params.heading,
      html: htmlContent,
    });
  }

  if (!params.to || !params.from) {
    console.error('[EMAIL] Send failed: missing required to or from fields');
    return false;
  }

  try {
    await mailService.send({
      to: params.to,
      from: params.from,
      templateId: DYNAMIC_TEMPLATE_ID,
      dynamicTemplateData: {
        notification_type: params.notificationType,
        heading: params.heading,
        greeting: params.greeting,
        body_text: params.bodyText,
        cta_text: params.ctaText || '',
        cta_url: params.ctaUrl || '',
        footer_text: params.footerText || '',
        additional_info: params.additionalInfo || '',
      },
    });
    console.log(`[EMAIL] Template email sent to ${params.to} (type: ${params.notificationType})`);
    return true;
  } catch (error) {
    console.error('[EMAIL] SendGrid template email error:', error);
    return false;
  }
}

export async function sendBatchCompleteEmail(opts: {
  userEmail: string;
  results: Array<{ filename: string; ok: boolean; error?: string }>;
  zipBuffer?: Buffer;
}): Promise<boolean> {
  const { userEmail, results, zipBuffer } = opts;
  const fromEmail = defaultFromEmail();

  const successCount = results.filter(r => r.ok).length;
  const failCount = results.filter(r => !r.ok).length;

  // If using templates and no attachments, use template email
  if (useSendgridTemplates() && !zipBuffer) {
    let bodyText = `Your batch image processing is complete!\n\n✅ Successfully processed: ${successCount} images`;
    
    let additionalInfo = '';
    if (failCount > 0) {
      additionalInfo = `❌ Failed: ${failCount} images\n\n`;
      additionalInfo += results.filter(r => !r.ok).map(r => `• ${r.filename}: ${r.error || 'Unknown error'}`).join('\n');
    }

    return sendTemplateEmail({
      to: userEmail,
      from: fromEmail,
      notificationType: 'batch_complete',
      heading: `Batch Processing Complete - ${successCount}/${results.length} images`,
      greeting: 'Your batch processing has finished!',
      bodyText,
      footerText: 'RealEnhance — Elevate your property photos',
      additionalInfo: additionalInfo || undefined,
    });
  }

  // Fallback to traditional email (with attachments or when templates disabled)
  let subject = `Batch Processing Complete - ${successCount}/${results.length} images processed`;

  let text = `Your batch image processing is complete!\n\n`;
  text += `✅ Successfully processed: ${successCount} images\n`;
  if (failCount > 0) {
    text += `❌ Failed: ${failCount} images\n\n`;
    text += `Failed images:\n`;
    results.filter(r => !r.ok).forEach(r => {
      text += `- ${r.filename}: ${r.error}\n`;
    });
  }

  if (zipBuffer && successCount > 0) {
    text += `\nYour processed images are attached as a ZIP file.\n`;
  }

  const attachments = zipBuffer ? [{
    filename: 'processed-images.zip',
    content: zipBuffer,
    type: 'application/zip'
  }] : undefined;

  return sendEmail({
    to: userEmail,
    from: fromEmail,
    subject,
    text,
    attachments
  });
}

/**
 * Send an invitation email to a new team member
 */
export async function sendInvitationEmail(params: {
  toEmail: string;
  inviterName: string;
  agencyName: string;
  role: string;
  inviteToken: string;
  acceptUrl: string;
}): Promise<{ ok: boolean; error?: string }> {
  const fromEmail = defaultFromEmail();

  if (!emailConfigured()) {
    console.warn('[EMAIL] Email provider not configured, invitation email not sent');
    return { ok: false, error: 'Email not configured' };
  }

  const { toEmail, inviterName, agencyName, role, acceptUrl } = params;

  const subject = `You've been invited to join ${agencyName} on RealEnhance`;

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">You've Been Invited!</h2>

      <p>Hi there,</p>

      <p><strong>${inviterName}</strong> has invited you to join <strong>${agencyName}</strong> on RealEnhance as a <strong>${role}</strong>.</p>

      <p>RealEnhance helps real estate teams quickly turn everyday listing photos into polished, professional-quality images that attract buyers.</p>

      <div style="margin: 30px 0;">
        <a href="${acceptUrl}"
           style="background-color: #2563eb; color: white; padding: 12px 24px;
                  text-decoration: none; border-radius: 6px; display: inline-block;">
          Accept Invitation
        </a>
      </div>

      <p style="color: #6b7280; font-size: 14px;">
        This invitation will expire in 7 days. If you didn't expect this invitation, you can safely ignore this email.
      </p>

      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;" />

      <p style="color: #9ca3af; font-size: 12px;">
        RealEnhance — Elevate your property photos<br/>
        If the button above doesn't work, copy and paste this link:<br/>
        <a href="${acceptUrl}" style="color: #2563eb;">${acceptUrl}</a>
      </p>
    </div>
  `;

  const textContent = `
You've Been Invited!

${inviterName} has invited you to join ${agencyName} on RealEnhance as a ${role}.

RealEnhance helps real estate teams quickly turn everyday listing photos into polished, professional-quality images that attract buyers.

Accept your invitation by visiting:
${acceptUrl}

This invitation will expire in 7 days. If you didn't expect this invitation, you can safely ignore this email.

---
RealEnhance — Elevate your property photos
  `.trim();

  // Use template email if configured
  if (useSendgridTemplates()) {
    const success = await sendTemplateEmail({
      to: toEmail,
      from: fromEmail,
      notificationType: 'invitation',
      heading: `You've been invited to join ${agencyName}`,
      greeting: 'Hi there,',
      bodyText: `${inviterName} has invited you to join ${agencyName} on RealEnhance as a ${role}.\n\nRealEnhance helps real estate teams quickly turn everyday listing photos into polished, professional-quality images that attract buyers.`,
      ctaText: 'Accept Invitation',
      ctaUrl: acceptUrl,
      additionalInfo: 'This invitation will expire in 7 days. If you didn\'t expect this invitation, you can safely ignore this email.',
      footerText: `RealEnhance — Elevate your property photos\nIf the button above doesn't work, copy and paste this link: ${acceptUrl}`,
    });
    return { ok: success, error: success ? undefined : 'Email sending failed' };
  }

  // Fallback to traditional HTML email
  const success = await sendEmail({
    to: toEmail,
    from: fromEmail,
    subject,
    text: textContent,
    html: htmlContent,
  });

  return { ok: success, error: success ? undefined : 'Email sending failed' };
}

/**
 * Send a password reset email
 */
export async function sendPasswordResetEmail(params: {
  toEmail: string;
  resetLink: string;
  displayName?: string;
  ttlMinutes?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const fromEmail = defaultFromEmail();

  if (!emailConfigured()) {
    console.warn('[EMAIL] Email provider not configured, password reset email not sent');
    return { ok: false, error: 'Email not configured' };
  }

  const { toEmail, resetLink, displayName, ttlMinutes = Number(process.env.RESET_TOKEN_TTL_MINUTES || 30) } = params;

  const subject = "Reset your RealEnhance password";
  const friendlyName = displayName || toEmail;

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Reset your password</h2>

      <p>Hi ${friendlyName},</p>

      <p>We received a request to reset your RealEnhance password. Click the button below to set a new password.</p>

      <div style="margin: 30px 0;">
        <a href="${resetLink}"
           style="background-color: #2563eb; color: white; padding: 12px 24px;
                  text-decoration: none; border-radius: 6px; display: inline-block;">
          Reset Password
        </a>
      </div>

      <p style="color: #6b7280; font-size: 14px;">
        This link will expire in ${ttlMinutes} minutes. If you didn't request a reset, you can safely ignore this email.
      </p>

      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;" />

      <p style="color: #9ca3af; font-size: 12px;">
        RealEnhance — Elevate your property photos<br/>
        If the button above doesn't work, copy and paste this link:<br/>
        <a href="${resetLink}" style="color: #2563eb;">${resetLink}</a>
      </p>
    </div>
  `;

  const textContent = `
Reset your password

Hi ${friendlyName},

We received a request to reset your RealEnhance password. Use the link below to set a new password (expires in ${ttlMinutes} minutes):
${resetLink}

If you didn't request a reset, you can safely ignore this email.

---
RealEnhance — Elevate your property photos
  `.trim();

  // Use template email if configured
  if (useSendgridTemplates()) {
    const success = await sendTemplateEmail({
      to: toEmail,
      from: fromEmail,
      notificationType: 'password_reset',
      heading: 'Reset your password',
      greeting: `Hi ${friendlyName},`,
      bodyText: 'We received a request to reset your RealEnhance password. Click the button below to set a new password.',
      ctaText: 'Reset Password',
      ctaUrl: resetLink,
      additionalInfo: `This link will expire in ${ttlMinutes} minutes. If you didn't request a reset, you can safely ignore this email.`,
      footerText: `RealEnhance — Elevate your property photos\nIf the button above doesn't work, copy and paste this link: ${resetLink}`,
    });
    return { ok: success, error: success ? undefined : 'Email sending failed' };
  }

  // Fallback to traditional HTML email
  const success = await sendEmail({
    to: toEmail,
    from: fromEmail,
    subject,
    text: textContent,
    html: htmlContent,
  });

  return { ok: success, error: success ? undefined : 'Email sending failed' };
}

export type PasswordChangeKind = "changed" | "reset" | "set";

const escapeEmailHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Wording for the "your password was changed" security notice. Pure, so it
 * can be tested without sending anything.
 */
export function buildPasswordChangedEmail(params: {
  toEmail: string;
  displayName?: string;
  kind: PasswordChangeKind;
  changedAt: Date;
  resetPageLink: string;
  supportEmail: string;
}) {
  const { toEmail, kind, changedAt, resetPageLink, supportEmail } = params;
  const friendlyName = params.displayName || toEmail;
  const when = changedAt.toLocaleString("en-NZ", {
    timeZone: "Pacific/Auckland",
    dateStyle: "long",
    timeStyle: "short",
  });
  const action =
    kind === "set" ? "A password was added to" : kind === "reset" ? "The password was reset for" : "The password was changed for";
  const signedOut =
    kind === "reset"
      ? "For your security, we've signed your account out on all devices."
      : "For your security, we've signed your account out on your other devices.";
  const subject =
    kind === "set" ? "A password was added to your RealEnhance account" : "Your RealEnhance password was changed";
  const intro = `${action} your RealEnhance account (${toEmail}) on ${when} (NZ time).`;
  const ifYou = "If you made this change, you don't need to do anything.";
  const ifNot = `If you didn't, reset your password straight away using the button below, then email us at ${supportEmail} so we can help secure your account.`;

  const text = `
${subject}

Hi ${friendlyName},

${intro}

${signedOut}

${ifYou}

${ifNot}
Reset your password: ${resetPageLink}

---
RealEnhance
  `.trim();

  const e = escapeEmailHtml;
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">${e(subject)}</h2>
      <p>Hi ${e(friendlyName)},</p>
      <p>${e(intro)}</p>
      <p>${e(signedOut)}</p>
      <p><strong>${e(ifYou)}</strong></p>
      <p>${e(ifNot)}</p>
      <div style="margin: 30px 0;">
        <a href="${e(resetPageLink)}"
           style="background-color: #2563eb; color: white; padding: 12px 24px;
                  text-decoration: none; border-radius: 6px; display: inline-block;">
          Reset Password
        </a>
      </div>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">
        RealEnhance<br/>
        If the button above doesn't work, copy and paste this link:<br/>
        <a href="${e(resetPageLink)}" style="color: #2563eb;">${e(resetPageLink)}</a>
      </p>
    </div>
  `;

  return { subject, text, html, intro, signedOut, ifYou, ifNot };
}

/**
 * Security notice sent after a password is changed, reset or added.
 * Never throws; a failed send must not undo the password change.
 */
export async function sendPasswordChangedEmail(params: {
  toEmail: string;
  displayName?: string;
  kind: PasswordChangeKind;
  changedAt?: Date;
  resetPageLink: string;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    if (!emailConfigured()) {
      console.warn('[EMAIL] Email provider not configured, password changed notice not sent');
      return { ok: false, error: 'Email not configured' };
    }
    const fromEmail = defaultFromEmail();
    const supportEmail = 'hello@pulseworks.co.nz';
    const content = buildPasswordChangedEmail({
      toEmail: params.toEmail,
      displayName: params.displayName,
      kind: params.kind,
      changedAt: params.changedAt ?? new Date(),
      resetPageLink: params.resetPageLink,
      supportEmail,
    });

    if (useSendgridTemplates()) {
      const success = await sendTemplateEmail({
        to: params.toEmail,
        from: fromEmail,
        notificationType: 'password_reset',
        heading: content.subject,
        greeting: `Hi ${params.displayName || params.toEmail},`,
        bodyText: `${content.intro} ${content.signedOut} ${content.ifYou}`,
        ctaText: 'Reset Password',
        ctaUrl: params.resetPageLink,
        additionalInfo: content.ifNot,
        footerText: `RealEnhance\nIf the button above doesn't work, copy and paste this link: ${params.resetPageLink}`,
      });
      return { ok: success, error: success ? undefined : 'Email sending failed' };
    }

    const success = await sendEmail({
      to: params.toEmail,
      from: fromEmail,
      subject: content.subject,
      text: content.text,
      html: content.html,
    });
    return { ok: success, error: success ? undefined : 'Email sending failed' };
  } catch (err: any) {
    console.error('[EMAIL] password changed notice failed', err);
    return { ok: false, error: err?.message || 'Email sending failed' };
  }
}

/**
 * Reply to a reset request for an account that has no password (it signs in
 * with Google). Explains how to get in instead of silently sending nothing.
 */
export function buildGoogleAccountResetEmail(params: { toEmail: string; displayName?: string; loginLink: string }) {
  const friendlyName = params.displayName || params.toEmail;
  const subject = "How to sign in to RealEnhance";
  const lines = [
    `We received a request to reset the password for your RealEnhance account (${params.toEmail}).`,
    "Your account doesn't have a password because you sign in with Google. To get in, open the sign-in page and choose \"Continue with Google\".",
    "If you'd also like to sign in with your email and a password, you can add one under Password & security once you're signed in.",
    "If you didn't request this, you can safely ignore this email.",
  ];
  const text = `${subject}\n\nHi ${friendlyName},\n\n${lines.join("\n\n")}\n\nSign in: ${params.loginLink}\n\n---\nRealEnhance`;
  const e = escapeEmailHtml;
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">${e(subject)}</h2>
      <p>Hi ${e(friendlyName)},</p>
      ${lines.map((l) => `<p>${e(l)}</p>`).join("\n      ")}
      <div style="margin: 30px 0;">
        <a href="${e(params.loginLink)}"
           style="background-color: #2563eb; color: white; padding: 12px 24px;
                  text-decoration: none; border-radius: 6px; display: inline-block;">
          Go to sign in
        </a>
      </div>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">RealEnhance</p>
    </div>
  `;
  return { subject, text, html };
}

export async function sendGoogleAccountResetEmail(params: {
  toEmail: string;
  displayName?: string;
  loginLink: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!emailConfigured()) return { ok: false, error: 'Email not configured' };
  const content = buildGoogleAccountResetEmail(params);
  const success = await sendEmail({
    to: params.toEmail,
    from: defaultFromEmail(),
    subject: content.subject,
    text: content.text,
    html: content.html,
  });
  return { ok: success, error: success ? undefined : 'Email sending failed' };
}

/**
 * Send an email verification email
 */
export async function sendEmailVerificationEmail(params: {
  toEmail: string;
  verifyLink: string;
  displayName?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const fromEmail = defaultFromEmail();

  if (!emailConfigured()) {
    console.warn('[EMAIL] Email provider not configured, verification email not sent');
    return { ok: false, error: 'Email not configured' };
  }

  const { toEmail, verifyLink, displayName } = params;
  const friendlyName = displayName || toEmail;
  const subject = 'Verify your email address';

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Verify your email address</h2>

      <p>Hi ${friendlyName},</p>

      <p>Thanks for signing up to RealEnhance. Please confirm your email address to enable downloads and billing.</p>

      <div style="margin: 30px 0;">
        <a href="${verifyLink}"
           style="background-color: #2563eb; color: white; padding: 12px 24px;
                  text-decoration: none; border-radius: 6px; display: inline-block;">
          Verify Email
        </a>
      </div>

      <p style="color: #6b7280; font-size: 14px;">
        This link expires in 24 hours. If you didn't create this account, you can ignore this email.
      </p>

      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;" />

      <p style="color: #9ca3af; font-size: 12px;">
        RealEnhance — Elevate your property photos<br/>
        If the button above doesn't work, copy and paste this link:<br/>
        <a href="${verifyLink}" style="color: #2563eb;">${verifyLink}</a>
      </p>
    </div>
  `;

  const textContent = `
Verify your email address

Hi ${friendlyName},

Thanks for signing up to RealEnhance. Please confirm your email address to enable downloads and billing.

Verify your email:
${verifyLink}

This link expires in 24 hours. If you didn't create this account, you can ignore this email.
  `.trim();

  const ok = await sendEmail({
    to: toEmail,
    from: fromEmail,
    subject,
    text: textContent,
    html: htmlContent,
  });

  return { ok, error: ok ? undefined : 'Email sending failed' };
}

/**
 * Send subscription update notification
 */
export async function sendSubscriptionUpdateEmail(params: {
  toEmail: string;
  planName: string;
  status: 'activated' | 'cancelled' | 'updated';
  effectiveDate?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const fromEmail = defaultFromEmail();

  if (!emailConfigured()) {
    console.warn('[EMAIL] Email provider not configured, subscription email not sent');
    return { ok: false, error: 'Email not configured' };
  }

  const { toEmail, planName, status, effectiveDate } = params;

  let heading = 'Subscription Update';
  let bodyText = '';
  
  if (status === 'activated') {
    heading = 'Welcome to RealEnhance!';
    bodyText = `Your ${planName} subscription is now active. You can start enhancing your property photos right away.`;
  } else if (status === 'cancelled') {
    heading = 'Subscription Cancelled';
    bodyText = `Your ${planName} subscription has been cancelled${effectiveDate ? ` and will remain active until ${effectiveDate}` : ''}.`;
  } else {
    heading = 'Subscription Updated';
    bodyText = `Your subscription has been updated to ${planName}${effectiveDate ? ` effective ${effectiveDate}` : ''}.`;
  }

  if (useSendgridTemplates()) {
    const success = await sendTemplateEmail({
      to: toEmail,
      from: fromEmail,
      notificationType: 'subscription_update',
      heading,
      greeting: 'Hi there,',
      bodyText,
      ctaText: status === 'activated' || status === 'updated' ? 'Go to Dashboard' : undefined,
      ctaUrl: status === 'activated' || status === 'updated' ? process.env.CLIENT_URL || 'https://realenhance.com' : undefined,
      footerText: 'RealEnhance — Elevate your property photos',
    });
    return { ok: success, error: success ? undefined : 'Email sending failed' };
  }

  // Fallback to simple email
  const success = await sendEmail({
    to: toEmail,
    from: fromEmail,
    subject: heading,
    text: bodyText,
  });

  return { ok: success, error: success ? undefined : 'Email sending failed' };
}

/**
 * Send bundle purchase confirmation
 */
export async function sendBundlePurchaseEmail(params: {
  toEmail: string;
  bundleName: string;
  imageCount: number;
  amount: string;
}): Promise<{ ok: boolean; error?: string }> {
  const fromEmail = defaultFromEmail();

  if (!emailConfigured()) {
    console.warn('[EMAIL] Email provider not configured, bundle purchase email not sent');
    return { ok: false, error: 'Email not configured' };
  }

  const { toEmail, bundleName, imageCount, amount } = params;

  const heading = 'Bundle Purchase Confirmed';
  const bodyText = `Thank you for your purchase!\n\nYour ${bundleName} bundle (${imageCount} images) has been added to your account. You can start enhancing your property photos right away.`;

  if (useSendgridTemplates()) {
    const success = await sendTemplateEmail({
      to: toEmail,
      from: fromEmail,
      notificationType: 'bundle_purchase',
      heading,
      greeting: 'Hi there,',
      bodyText,
      ctaText: 'Start Enhancing',
      ctaUrl: process.env.CLIENT_URL || 'https://realenhance.com',
      additionalInfo: `Amount charged: ${amount}`,
      footerText: 'RealEnhance — Elevate your property photos',
    });
    return { ok: success, error: success ? undefined : 'Email sending failed' };
  }

  // Fallback to simple email
  const success = await sendEmail({
    to: toEmail,
    from: fromEmail,
    subject: heading,
    text: bodyText + `\n\nAmount charged: ${amount}`,
  });

  return { ok: success, error: success ? undefined : 'Email sending failed' };
}