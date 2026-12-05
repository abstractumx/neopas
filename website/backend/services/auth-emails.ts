// Account e-mails (rendered by the backend, English only for now). Deliberately plain.
import type { TicketEmail } from "./tickets";

/** How long a confirmation code works. */
export const CODE_MINUTES = 30;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function message(to: string, subject: string, lines: string[], link?: { label: string; url: string }, code?: string): TicketEmail {
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#111;max-width:520px;margin:0 auto;padding:16px">
    ${lines.map((l) => `<p>${esc(l)}</p>`).join("")}
    ${code ? `<p style="font-size:32px;letter-spacing:8px;font-weight:600;margin:24px 0">${esc(code)}</p>` : ""}
    ${link ? `<p><a href="${esc(link.url)}">${esc(link.label)}</a></p><p style="color:#555;font-size:13px">If the link does not open, copy this address into your browser:<br>${esc(link.url)}</p>` : ""}
  </body></html>`;
  const text = [...lines, ...(code ? ["", `Confirmation code: ${code}`] : []), ...(link ? ["", `${link.label}: ${link.url}`] : [])].join("\n");
  return { to, subject, html, text, attachments: [] };
}

const hello = (name: string) => (name ? `Hi ${name},` : "Hi,");

export const authEmail = {
  verify: (to: string, name: string, code: string, url: string) =>
    message(to, "Your confirmation code", [
      hello(name),
      `Enter this code on the page where you signed up to confirm your e-mail address and finish creating your account. It works for ${CODE_MINUTES} minutes.`,
      "On another device? Use the link below instead: it works for 24 hours and asks for the password you chose.",
      "If you did not sign up, ignore this message: nothing happens without the code or your password.",
    ], { label: "Confirm my e-mail", url }, code),
  reset: (to: string, name: string, url: string) =>
    message(to, "Reset your password", [
      hello(name),
      "Use the link below to choose a new password. It works once, for one hour, and signs you out everywhere.",
      "If you did not ask for this, ignore this message: your password stays as it is.",
    ], { label: "Choose a new password", url }),
  alreadyRegistered: (to: string, siteUrl: string) =>
    message(to, "You already have an account", [
      "Hi,",
      "Someone, probably you, tried to sign up with this e-mail address, which already has an account. Sign in instead, or reset your password if you have forgotten it.",
    ], { label: "Sign in", url: `${siteUrl}/login` }),
};

/** The confirmation code inside an account e-mail, if it has one. */
export function codeIn(email: TicketEmail): string | null {
  return /^Confirmation code: (\d{6})$/m.exec(email.text)?.[1] ?? null;
}

/** The link inside an account e-mail (for the development console and tests). */
export function linkIn(email: TicketEmail): string | null {
  return /https?:\/\/\S+/.exec(email.text.split("\n").reverse().join("\n"))?.[0] ?? null;
}
