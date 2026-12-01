import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

const isDev = process.env.NODE_ENV !== 'production';

let cachedTransporter: Transporter | null = null;

function envValue(name: string, fallback = ''): string {
  const value = process.env[name] || fallback;
  const trimmed = value.trim();
  return trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
    ? trimmed.slice(1, -1)
    : trimmed;
}

function buildTransportOptions() {
  const host = envValue('SMTP_HOST', 'smtp.hostinger.com');
  const user = envValue('SMTP_USER');
  const pass = envValue('SMTP_PASS');

  return {
    host,
    port: 587,
    secure: false,
    requireTLS: true,
    pool: true,
    maxConnections: 5,
    maxMessages: 100,
    auth: { user, pass },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    tls: {
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2' as const,
    },
  };
}

function createTransporter(): Transporter | null {
  if (cachedTransporter) {
    return cachedTransporter;
  }

  const host = envValue('SMTP_HOST');
  const user = envValue('SMTP_USER');
  const pass = envValue('SMTP_PASS');

  if (!host || !user || !pass) {
    if (isDev) {
      console.info('[Email] SMTP credentials not configured. Using console transport.');
      return null;
    }
    throw new Error('SMTP credentials not configured. Set SMTP_HOST, SMTP_USER, and SMTP_PASS.');
  }

  if (envValue('SMTP_PORT') && envValue('SMTP_PORT') !== '587') {
    throw new Error('SMTP_PORT must be 587 with STARTTLS enabled');
  }

  const transporter = nodemailer.createTransport(buildTransportOptions());
  cachedTransporter = transporter;
  return transporter;
}

const fromName = envValue('SMTP_FROM_NAME', 'LioranDB');
const fromEmail = envValue('SMTP_FROM_EMAIL') || envValue('SMTP_USER') || 'liorandb@liorandb.com';

export interface SendEmailParams {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export async function sendEmail(params: SendEmailParams): Promise<void> {
  const { to, subject, html, text } = params;
  const transporter = createTransporter();

  if (!transporter) {
    console.info(`[Email] SMTP is not configured; suppressed development email subject=${JSON.stringify(subject)}`);
    return;
  }

  const mailOptions = {
    from: `"${fromName}" <${fromEmail}>`,
    to,
    subject,
    html,
    text: text || html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim(),
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.info(`[Email Sent] MessageId: ${info.messageId}`);
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.warn(`[Email Attempt 1 Failed]: ${errorMsg}. Retrying once over configured STARTTLS transport.`);

    // Recreate the same STARTTLS transport once; never downgrade to implicit TLS
    // on port 465 or send an unencrypted message.
    cachedTransporter = null;
    const retryTransporter = createTransporter();

    if (retryTransporter) {
      try {
        const retryInfo = await retryTransporter.sendMail(mailOptions);
        console.info(`[Email Retry Succeeded] MessageId: ${retryInfo.messageId}`);
        return;
      } catch (retryErr: unknown) {
        const retryErrMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        console.error(`[Email Retry Failed]: ${retryErrMsg}`);
        if (!isDev) {
          throw retryErr;
        }
      }
    }

    if (isDev) {
      console.info(`[Email] Development delivery suppressed after SMTP failure subject=${JSON.stringify(subject)}`);
      return;
    }
    throw err;
  }
}

