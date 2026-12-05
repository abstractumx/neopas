// Google and Sign in with Apple through OpenID Connect. Discovery, PKCE, state, nonce and
// ID-token validation are done by `openid-client`; Apple's client secret (a short-lived
// ES256 JWT) is signed with `jose`. A provider whose credentials are missing is not offered.
import { importPKCS8, SignJWT } from "jose";
import * as oidc from "openid-client";
import { authSecret } from "../access";
import { env } from "../env";
import { AppError } from "../errors";
import type { VerifiedIdentity } from "../services/auth";
import type { OAuthProvider } from "@shared/types";

const ISSUER: Record<OAuthProvider, string> = { google: "https://accounts.google.com", apple: "https://appleid.apple.com" };
const REQUIRED: Record<OAuthProvider, string[]> = {
  google: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  apple: ["APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY"],
};
const APPLE_SECRET_SECONDS = 3600;

const globalStore = globalThis as unknown as { __oauthLogged?: Set<string> };
function logOnce(key: string, line: string) {
  globalStore.__oauthLogged ??= new Set();
  if (globalStore.__oauthLogged.has(key)) return;
  globalStore.__oauthLogged.add(key);
  console.warn(line);
}

export function isOAuthProvider(v: unknown): v is OAuthProvider {
  return v === "google" || v === "apple";
}

/** Providers whose environment is complete; the others are hidden and a log line says why. */
export function configuredProviders(): OAuthProvider[] {
  const secret = authSecret();
  return (Object.keys(REQUIRED) as OAuthProvider[]).filter((p) => {
    const missing = REQUIRED[p].filter((name) => !env(name));
    if (!secret) missing.push("AUTH_SECRET (32+ characters)");
    if (missing.length) logOnce(p, `[auth] ${p} sign-in is off: ${missing.join(", ")} not set.`);
    return missing.length === 0;
  });
}

/**
 * THE rule for which sign-in buttons exist.
 *  - Production: only providers whose credentials are complete. A button never leads nowhere.
 *  - Anywhere else: both buttons always show, so the pages look as they will; one without
 *    credentials leads to a "not connected yet" page instead of the provider.
 */
export function offeredProviders(
  opts: { production: boolean; configured: OAuthProvider[] } = { production: process.env.NODE_ENV === "production", configured: configuredProviders() },
): { provider: OAuthProvider; connected: boolean }[] {
  return (Object.keys(REQUIRED) as OAuthProvider[])
    .map((provider) => ({ provider, connected: opts.configured.includes(provider) }))
    .filter((o) => o.connected || !opts.production);
}

const cache = new Map<OAuthProvider, { config: oidc.Configuration; until: number }>();

async function configuration(provider: OAuthProvider): Promise<oidc.Configuration> {
  if (!configuredProviders().includes(provider)) throw new AppError(404, "provider_unavailable", "This sign-in method is not available.");
  const hit = cache.get(provider);
  if (hit && hit.until > Date.now()) return hit.config;
  let clientId: string;
  let secret: string;
  let ttl = 24 * 3600;
  if (provider === "google") {
    clientId = env("GOOGLE_CLIENT_ID")!;
    secret = env("GOOGLE_CLIENT_SECRET")!;
  } else {
    clientId = env("APPLE_CLIENT_ID")!;
    // The key is usually pasted into env with literal "\n".
    const key = await importPKCS8(env("APPLE_PRIVATE_KEY")!.replace(/\\n/g, "\n"), "ES256");
    secret = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: env("APPLE_KEY_ID")! })
      .setIssuer(env("APPLE_TEAM_ID")!)
      .setSubject(clientId)
      .setAudience(ISSUER.apple)
      .setIssuedAt()
      .setExpirationTime(`${APPLE_SECRET_SECONDS}s`)
      .sign(key);
    ttl = APPLE_SECRET_SECONDS - 300;
  }
  const config = await oidc.discovery(new URL(ISSUER[provider]), clientId, undefined, oidc.ClientSecretPost(secret));
  cache.set(provider, { config, until: Date.now() + ttl * 1000 });
  return config;
}

/** What must survive the round trip to the provider (kept in a signed, httpOnly cookie). */
export interface OAuthTransaction {
  provider: OAuthProvider;
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
}

export async function beginOAuth(provider: OAuthProvider, redirectUri: string): Promise<{ url: string; tx: OAuthTransaction }> {
  const config = await configuration(provider);
  const tx: OAuthTransaction = {
    provider,
    state: oidc.randomState(),
    nonce: oidc.randomNonce(),
    codeVerifier: oidc.randomPKCECodeVerifier(),
    redirectUri,
  };
  const params: Record<string, string> = {
    redirect_uri: redirectUri,
    scope: provider === "google" ? "openid email profile" : "openid name email",
    state: tx.state,
    nonce: tx.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(tx.codeVerifier),
    code_challenge_method: "S256",
  };
  // Apple only returns name/e-mail scopes with a form_post back to us.
  if (provider === "apple") params.response_mode = "form_post";
  return { url: oidc.buildAuthorizationUrl(config, params).href, tx };
}

/**
 * Exchanges the callback for tokens and returns the validated identity. `callback` is the
 * incoming Request (Apple posts a form) or its URL (Google redirects with a query string).
 */
export async function finishOAuth(tx: OAuthTransaction, callback: Request | URL, appleUserJson?: string | null): Promise<VerifiedIdentity> {
  const config = await configuration(tx.provider);
  let claims: oidc.IDToken | undefined;
  try {
    const tokens = await oidc.authorizationCodeGrant(config, callback, {
      pkceCodeVerifier: tx.codeVerifier,
      expectedState: tx.state,
      expectedNonce: tx.nonce,
      idTokenExpected: true,
    });
    claims = tokens.claims();
  } catch (err) {
    console.error(`[auth] ${tx.provider} sign-in failed:`, err instanceof Error ? err.message : err);
    throw new AppError(400, "oauth_failed", "Sign-in did not complete. Please try again.");
  }
  if (!claims?.sub) throw new AppError(400, "oauth_failed", "Sign-in did not complete. Please try again.");
  let name = typeof claims.name === "string" ? claims.name : "";
  if (tx.provider === "apple" && appleUserJson) {
    // Apple sends the name once, outside the ID token, on the very first authorization.
    try {
      const n = JSON.parse(appleUserJson)?.name;
      name = [n?.firstName, n?.lastName].filter((x) => typeof x === "string" && x).join(" ");
    } catch {
      /* no name then */
    }
  }
  return {
    provider: tx.provider,
    subject: claims.sub,
    email: typeof claims.email === "string" ? claims.email : null,
    // Apple encodes booleans as strings in some responses.
    emailVerified: claims.email_verified === true || (claims.email_verified as unknown) === "true",
    name,
  };
}
