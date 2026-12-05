// Unsubscribe links: /unsubscribe?email=..&sig=.. with sig = hex HMAC-SHA256(UNSUBSCRIBE_SECRET, lowercased email).
import { AppError, notConfigured } from "../errors";
import { hmacHex, safeEqual } from "../security";
import { isEmail } from "@shared/validation";

export function unsubscribeSignature(secret: string, email: string): string {
  return hmacHex(secret, email.trim().toLowerCase());
}

/** Returns the normalised e-mail when the link is genuine, otherwise null. */
export function verifyUnsubscribeLink(email: unknown, sig: unknown, secret: string | undefined): string | null {
  if (!secret || typeof email !== "string" || typeof sig !== "string") return null;
  const normalised = email.trim().toLowerCase();
  if (!isEmail(normalised) || !/^[0-9a-f]{64}$/i.test(sig)) return null;
  return safeEqual(sig.toLowerCase(), unsubscribeSignature(secret, normalised)) ? normalised : null;
}

export interface UnsubscribeDeps {
  secret: string | undefined;
  /** Sets agency_opt_in=false on the CRM contact; resolves false when no such contact exists. */
  setOptOut(email: string): Promise<boolean>;
}

export async function unsubscribe(email: unknown, sig: unknown, deps: UnsubscribeDeps): Promise<{ email: string; contact_found: boolean }> {
  if (!deps.secret) throw notConfigured("UNSUBSCRIBE_SECRET", "Unsubscribe");
  const verified = verifyUnsubscribeLink(email, sig, deps.secret);
  if (!verified) throw new AppError(403, "invalid_signature", "This unsubscribe link is not valid.");
  return { email: verified, contact_found: await deps.setOptOut(verified) };
}
