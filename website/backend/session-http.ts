// HTTP side of sessions: where the token travels (cookie for the web, bearer for API
// clients), the cookies themselves, and the same-origin check that protects cookie-
// authenticated writes against CSRF.
import { authSecret, openCookie, sealCookie } from "./access";
import type { Db } from "./db";
import { env } from "./env";
import { AppError } from "./errors";
import { getSessionUser } from "./services/auth";
import type { UserDTO } from "@shared/types";

const production = () => process.env.NODE_ENV === "production";

/** `__Host-` pins the cookie to this exact host over HTTPS; plain name on http://localhost. */
export const sessionCookieName = () => (production() ? "__Host-session" : "session");
/** Signed pass read by the proxy when REQUIRE_LOGIN_TO_BROWSE is on. Opens public pages only. */
export const GATE_COOKIE = "browse_pass";
/** Not a credential: lets the static header show "Account" instead of "Sign in". */
export const HINT_COOKIE = "signed_in";
export const OAUTH_COOKIE = "oauth_tx";
export const PENDING_COOKIE = "pending_signup";
const PENDING_SECONDS = 24 * 3600;

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

function cookie(name: string, value: string, opts: { maxAge: number; httpOnly?: boolean; sameSite?: "Lax" | "None" }): string {
  const sameSite = opts.sameSite ?? "Lax";
  return [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `Max-Age=${opts.maxAge}`,
    `SameSite=${sameSite}`,
    opts.httpOnly === false ? "" : "HttpOnly",
    production() || sameSite === "None" ? "Secure" : "",
  ].filter(Boolean).join("; ");
}

/** Set-Cookie values that sign the browser in. */
export function sessionCookies(session: { token: string; expiresAt: Date; user: UserDTO }, now: Date = new Date()): string[] {
  const maxAge = Math.max(0, Math.floor((session.expiresAt.getTime() - now.getTime()) / 1000));
  const out = [cookie(sessionCookieName(), session.token, { maxAge }), cookie(HINT_COOKIE, "1", { maxAge, httpOnly: false })];
  const secret = authSecret();
  if (secret) out.push(cookie(GATE_COOKIE, sealCookie({ uid: session.user.id }, secret, maxAge, now), { maxAge }));
  return out;
}

export function clearSessionCookies(): string[] {
  return [cookie(sessionCookieName(), "", { maxAge: 0 }), cookie(HINT_COOKIE, "", { maxAge: 0, httpOnly: false }), cookie(GATE_COOKIE, "", { maxAge: 0 })];
}

/** Apple answers with a cross-site POST, which only carries SameSite=None cookies. */
export function oauthCookie(data: Record<string, unknown> | null): string {
  const sameSite = production() ? "None" : "Lax";
  const secret = authSecret();
  if (!data || !secret) return cookie(OAUTH_COOKIE, "", { maxAge: 0, sameSite });
  return cookie(OAUTH_COOKIE, sealCookie(data, secret, 600), { maxAge: 600, sameSite });
}

export function readOAuthCookie<T extends Record<string, unknown>>(req: Request): T | null {
  return openCookie<T>(readCookie(req, OAUTH_COOKIE), authSecret());
}

/**
 * Set when the sign-up form is submitted: which account this browser is waiting to confirm,
 * and where to go afterwards. Signed, so it cannot be pointed at someone else's account.
 */
export interface PendingSignupCookie extends Record<string, unknown> {
  uid: string;
  email: string;
  next: string;
}

export function pendingCookie(data: PendingSignupCookie | null): string {
  const secret = authSecret();
  if (!data || !secret) return cookie(PENDING_COOKIE, "", { maxAge: 0 });
  return cookie(PENDING_COOKIE, sealCookie(data, secret, PENDING_SECONDS), { maxAge: PENDING_SECONDS });
}

export const readPendingCookie = (req: Request) => openPendingCookie(readCookie(req, PENDING_COOKIE));

export function openPendingCookie(value: string | undefined): PendingSignupCookie | null {
  const data = openCookie<PendingSignupCookie>(value, authSecret());
  return data && typeof data.uid === "string" && typeof data.email === "string" ? { uid: data.uid, email: data.email, next: typeof data.next === "string" ? data.next : "/" } : null;
}

export function hasGatePass(req: Request): boolean {
  return openCookie(readCookie(req, GATE_COOKIE), authSecret()) !== null;
}

export function bearer(req: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  return m ? m[1] : null;
}

/**
 * CSRF defence for requests authenticated by cookie (or that set one): the browser-sent
 * Origin (or Referer) must be this site, and Sec-Fetch-Site must not say "cross-site".
 * Requests with neither header are refused. Bearer-token requests are not subject to CSRF.
 */
export function assertSameOrigin(req: Request): void {
  const allowed = new Set([new URL(req.url).origin]);
  const site = env("SITE_URL");
  if (site) {
    try {
      allowed.add(new URL(site).origin);
    } catch {
      /* ignore a malformed SITE_URL */
    }
  }
  const forwardedHost = req.headers.get("x-forwarded-host");
  if (forwardedHost) allowed.add(`${req.headers.get("x-forwarded-proto") ?? "https"}://${forwardedHost}`);
  const fetchSite = req.headers.get("sec-fetch-site");
  const source = req.headers.get("origin") ?? req.headers.get("referer");
  let origin: string | null = null;
  try {
    origin = source ? new URL(source).origin : null;
  } catch {
    origin = null;
  }
  if (fetchSite === "cross-site" || !origin || !allowed.has(origin)) {
    throw new AppError(403, "cross_site_request", "This request did not come from this site.");
  }
}

export interface Caller {
  user: UserDTO | null;
  token: string | null;
  via: "bearer" | "cookie" | null;
}

/** Who is calling. A bearer token wins over a cookie. Never throws for "nobody". */
export async function caller(req: Request, db: Db): Promise<Caller> {
  const fromHeader = bearer(req);
  const token = fromHeader ?? readCookie(req, sessionCookieName()) ?? null;
  const via = fromHeader ? "bearer" : token ? "cookie" : null;
  return { user: await getSessionUser(db, token), token, via };
}

/**
 * For writes: when a cookie is what authenticates the request it must be same-origin.
 * (An anonymous request has no authority to abuse; a bearer token is never sent by a browser on its own.)
 */
export async function callerForWrite(req: Request, db: Db): Promise<Caller> {
  const who = await caller(req, db);
  if (who.via === "cookie" && who.user) assertSameOrigin(req);
  return who;
}

export async function requireUser(req: Request, db: Db, opts: { write?: boolean } = {}): Promise<Caller & { user: UserDTO; token: string }> {
  const who = opts.write ? await callerForWrite(req, db) : await caller(req, db);
  if (!who.user || !who.token) throw new AppError(401, "auth_required", "Sign in to continue.");
  return who as Caller & { user: UserDTO; token: string };
}
