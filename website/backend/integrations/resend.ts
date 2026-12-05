import { env } from "../env";
import { codeIn, linkIn } from "../services/auth-emails";
import type { TicketEmail } from "../services/tickets";

/** Sends one e-mail through Resend's REST API. Throws with a clear message when it cannot. */
export async function sendEmail(email: TicketEmail): Promise<void> {
  const key = env("EMAIL_API_KEY");
  const from = env("EMAIL_FROM");
  if (!key) throw new Error("EMAIL_API_KEY is not set, so ticket e-mails cannot be sent");
  if (!from) throw new Error("EMAIL_FROM is not set, so ticket e-mails cannot be sent");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [email.to],
      subject: email.subject,
      html: email.html,
      text: email.text,
      attachments: email.attachments.map((a) => ({ filename: a.filename, content: a.contentBase64, content_id: a.contentId })),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Resend answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

/** True when account e-mails really leave the building. */
export function emailConfigured(): boolean {
  return Boolean(env("EMAIL_API_KEY") && env("EMAIL_FROM"));
}

// Development only: the last confirmation code "sent" to each address while no e-mail
// provider is connected, so the sign-up flow can be tried end to end. Never filled in production.
const devStore = globalThis as { __devEmailCodes?: Map<string, string> };

/** The code a preview without e-mail would have sent to this address; null in production. */
export function devEmailCode(to: string): string | null {
  if (process.env.NODE_ENV === "production" || emailConfigured()) return null;
  return devStore.__devEmailCodes?.get(to.toLowerCase()) ?? null;
}

/**
 * Account e-mails (verification, reset). Without EMAIL_API_KEY in development the link is
 * printed to the server console so the flows can be exercised; never in production.
 */
export async function sendAccountEmail(email: TicketEmail): Promise<void> {
  if (!emailConfigured() && process.env.NODE_ENV !== "production") {
    const code = codeIn(email);
    if (code) (devStore.__devEmailCodes ??= new Map()).set(email.to.toLowerCase(), code);
    console.log(`[auth][dev] E-mail is not connected (EMAIL_API_KEY / EMAIL_FROM). "${email.subject}" for ${email.to}: ${code ? `code ${code}, ` : ""}${linkIn(email) ?? "(no link)"}`);
    return;
  }
  await sendEmail(email);
}
