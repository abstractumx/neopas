// Deleting an account that uses Sign in with Apple from the app: Apple asks apps to revoke the
// person's Apple tokens too, so NEOPAS disappears from their Apple ID's "Sign in with Apple" list.
// The app asks Apple for a fresh authorization code at the moment of deletion (the person confirms
// once more); we exchange it for a refresh token and revoke that straight away. Nothing is stored.
// Needs the same key as Sign in with Apple on the website (APPLE_TEAM_ID, APPLE_KEY_ID,
// APPLE_PRIVATE_KEY) and the app's bundle id (APPLE_APP_BUNDLE_ID); without them nothing is revoked.
import { decodeJwt, importPKCS8, SignJWT } from "jose";
import { env } from "../env";
import { appleAppIds } from "./apple-native";

const APPLE = "https://appleid.apple.com";

export function appleRevocationConfigured(): boolean {
  return Boolean(env("APPLE_TEAM_ID") && env("APPLE_KEY_ID") && env("APPLE_PRIVATE_KEY") && appleAppIds().length);
}

/** Apple's client secret for the app: a short-lived ES256 JWT signed with our Sign in with Apple key. */
async function clientSecret(clientId: string): Promise<string> {
  // The key is usually pasted into env with literal "\n".
  const key = await importPKCS8(env("APPLE_PRIVATE_KEY")!.replace(/\\n/g, "\n"), "ES256");
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: env("APPLE_KEY_ID")! })
    .setIssuer(env("APPLE_TEAM_ID")!)
    .setSubject(clientId)
    .setAudience(APPLE)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key);
}

async function post(path: string, form: Record<string, string>): Promise<Response> {
  return fetch(APPLE + path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(10_000),
  });
}

/**
 * Revokes the Apple authorization behind `code`, but only if it belongs to `subject` (the Apple
 * account linked to the NEOPAS account being deleted). True when Apple confirmed the revocation.
 */
export async function revokeAppleAuthorization(code: string, subject: string): Promise<boolean> {
  if (!appleRevocationConfigured()) return false;
  const clientId = appleAppIds()[0];
  const secret = await clientSecret(clientId);
  const exchanged = await post("/auth/token", { client_id: clientId, client_secret: secret, code, grant_type: "authorization_code" });
  if (!exchanged.ok) throw new Error(`Apple refused the authorization code (${exchanged.status})`);
  const tokens = (await exchanged.json()) as { refresh_token?: string; access_token?: string; id_token?: string };
  // Straight from Apple over TLS, so reading it without checking the signature is safe here.
  const sub = tokens.id_token ? decodeJwt(tokens.id_token).sub : undefined;
  if (sub !== subject) throw new Error("the Apple authorization belongs to another Apple account");
  const token = tokens.refresh_token ?? tokens.access_token;
  if (!token) throw new Error("Apple returned no token to revoke");
  const revoked = await post("/auth/revoke", {
    client_id: clientId,
    client_secret: secret,
    token,
    token_type_hint: tokens.refresh_token ? "refresh_token" : "access_token",
  });
  if (!revoked.ok) throw new Error(`Apple refused the revocation (${revoked.status})`);
  return true;
}
