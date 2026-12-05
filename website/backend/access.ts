// THE access policy, in one place. Who may see or do what on the site is decided here;
// the proxy (proxy.ts), the checkout service and the routes all read from this file.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "./env";

export const ACCESS = {
  /**
   * Browsing (home, listings, event pages, map) is public unless REQUIRE_LOGIN_TO_BROWSE=true.
   * Buying always needs a signed-in account with a verified e-mail and a confirmed legal age.
   */
  buying: { requiresSession: true, requiresVerifiedEmail: true, requiresAgeConfirmation: true },

  /** Reachable without signing in even when REQUIRE_LOGIN_TO_BROWSE is on. */
  alwaysPublic: [
    "/login", "/signup",                                 // getting an account (Apple / Google)
    "/legal",                                            // terms / privacy pages
    "/api/auth", "/api/v1/auth",                         // the endpoints those pages use
    "/unsubscribe", "/api/unsubscribe",                  // links in e-mails already sent must keep working
    "/scan", "/api/scan",                                // door staff: protected by the staff PIN
    "/development", "/api/development",                  // the owner's Development page: its own gate (OWNER_PASSPHRASE), like /scan
    "/api/stripe/webhook", "/api/admin",                 // machines: own signature / bearer token
    "/.well-known",
  ],
} as const;

export function requireLoginToBrowse(): boolean {
  return (env("REQUIRE_LOGIN_TO_BROWSE") ?? "").toLowerCase() === "true";
}

const globalStore = globalThis as unknown as { __devAuthSecret?: string };

/** The shortest AUTH_SECRET that counts as a key. */
export const AUTH_SECRET_MIN = 32;

/**
 * Key for signed cookies (OAuth round trip, browse-gate pass, the owner's session on
 * /development, the door staff's session on /scan). Customers' sessions do not depend on it. In
 * development a random per-process key stands in when AUTH_SECRET is unset, so those cookies end
 * when the server restarts.
 */
export function authSecret(): string | undefined {
  const secret = env("AUTH_SECRET");
  if (secret && secret.length >= AUTH_SECRET_MIN) return secret;
  if (process.env.NODE_ENV === "production") return undefined;
  globalStore.__devAuthSecret ??= randomBytes(32).toString("hex");
  return globalStore.__devAuthSecret;
}

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

/** `payload.signature`, payload being base64url JSON with an `exp` (unix seconds). */
export function sealCookie(data: Record<string, unknown>, secret: string, ttlSeconds: number, now: Date = new Date()): string {
  const payload = Buffer.from(JSON.stringify({ ...data, exp: Math.floor(now.getTime() / 1000) + ttlSeconds })).toString("base64url");
  return `${payload}.${sign(secret, payload)}`;
}

export function openCookie<T extends Record<string, unknown>>(value: string | undefined, secret: string | undefined, now: Date = new Date()): T | null {
  if (!value || !secret) return null;
  const [payload, signature] = value.split(".");
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(secret, payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof data.exp === "number" && data.exp > now.getTime() / 1000 ? (data as T) : null;
  } catch {
    return null;
  }
}

export type GateDecision = "allow" | "redirect" | "unauthorized";

/**
 * The browse gate. With the gate off everything passes. With it on, only `alwaysPublic`
 * paths and framework assets pass without a valid pass; pages redirect to /login, API
 * calls get a 401. (The pass only opens public content: buying and account pages always
 * check the real session in the database.)
 */
export function gateDecision(input: { pathname: string; enabled: boolean; hasPass: boolean }): GateDecision {
  if (!input.enabled || input.hasPass) return "allow";
  const path = input.pathname;
  if (path.startsWith("/_next/") || path === "/favicon.ico" || path === "/robots.txt") return "allow";
  if (ACCESS.alwaysPublic.some((p) => path === p || path.startsWith(`${p}/`))) return "allow";
  return path.startsWith("/api/") ? "unauthorized" : "redirect";
}
