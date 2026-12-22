/**
 * Outgoing mail (decision 0034 §9): Resend when `AUTH_RESEND_KEY` is set, SMTP
 * when `SMTP_CONNECTION_URL` is, and none otherwise. A self-hosted instance
 * runs without mail: sign-in is by password or a provider, and invitations
 * are links an admin copies.
 */

type Environment = Readonly<Record<string, string | undefined>>;

export type MailProvider = "resend" | "smtp";

export type MailMessage = {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
};

export class MailNotConfiguredError extends Error {
  constructor() {
    super("This instance has no outgoing mail configured.");
    this.name = "MailNotConfiguredError";
  }
}

function value(environment: Environment, name: string) {
  return environment[name]?.trim() || undefined;
}

/** Which provider sends, or null when the instance has no mail. */
export function mailProvider(environment: Environment = process.env): MailProvider | null {
  if (value(environment, "AUTH_RESEND_KEY")) return "resend";
  if (value(environment, "SMTP_CONNECTION_URL")) return "smtp";
  return null;
}

/** What is wrong with the mail configuration, for the boot check. */
export function mailConfigurationProblems(environment: Environment): string[] {
  const problems: string[] = [];
  const smtp = value(environment, "SMTP_CONNECTION_URL");
  if (value(environment, "AUTH_RESEND_KEY") && smtp) {
    problems.push("Configure one mail provider: AUTH_RESEND_KEY or SMTP_CONNECTION_URL.");
  }
  if (smtp) {
    try {
      const url = new URL(smtp);
      if (url.protocol !== "smtp:" && url.protocol !== "smtps:") throw new Error("protocol");
      if (!url.hostname) throw new Error("host");
    } catch {
      problems.push("SMTP_CONNECTION_URL must be an smtp:// or smtps:// URL.");
    }
  }
  if (mailProvider(environment) && !value(environment, "EMAIL_FROM")) {
    problems.push("EMAIL_FROM is required when mail is configured.");
  }
  return problems;
}

type Sender = (message: MailMessage & { readonly from: string }) => Promise<void>;

let cached: { readonly key: string; readonly send: Sender } | null = null;

async function senderFor(environment: Environment): Promise<Sender> {
  const provider = mailProvider(environment);
  if (!provider) throw new MailNotConfiguredError();
  const secret =
    provider === "resend"
      ? value(environment, "AUTH_RESEND_KEY")!
      : value(environment, "SMTP_CONNECTION_URL")!;
  const key = `${provider}\0${secret}`;
  if (cached?.key === key) return cached.send;

  let send: Sender;
  if (provider === "resend") {
    const { Resend } = await import("resend");
    const resend = new Resend(secret);
    send = async ({ from, to, subject, text, html }) => {
      const { error } = await resend.emails.send({
        from,
        to,
        subject,
        text,
        ...(html ? { html } : {}),
      });
      if (error) throw new Error(`Resend refused the message: ${error.name}`);
    };
  } else {
    const { createTransport } = await import("nodemailer");
    const transport = createTransport(secret);
    send = async (message) => {
      await transport.sendMail(message);
    };
  }
  cached = { key, send };
  return send;
}

/** Sends one message from `EMAIL_FROM`. Throws `MailNotConfiguredError` on an instance without mail. */
export async function sendMail(
  message: MailMessage,
  environment: Environment = process.env,
): Promise<void> {
  const send = await senderFor(environment);
  await send({ ...message, from: value(environment, "EMAIL_FROM") ?? "" });
}
