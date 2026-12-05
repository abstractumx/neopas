// Sign in with Apple from the iPhone app. The app receives an identity token (a JWT signed by
// Apple) on the device and sends it here; we check Apple's signature, that the token was made
// for our app and for this very request (nonce), and only then trust who it says the person is.
// No Apple secret is needed for this: only Apple's public keys.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { env } from "../env";
import { AppError, notConfigured } from "../errors";
import { sha256Hex } from "../security";
import type { VerifiedIdentity } from "../services/auth";

const APPLE_ISSUER = "https://appleid.apple.com";
let appleKeys: JWTVerifyGetKey | undefined;

/** Bundle identifiers of our apps: the only audiences an identity token may be issued for. */
export function appleAppIds(): string[] {
  return (env("APPLE_APP_BUNDLE_ID") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

const failed = () => new AppError(401, "oauth_failed", "Sign in with Apple did not complete. Please try again.");

export async function verifyAppleIdentityToken(
  input: { identityToken: unknown; nonce: unknown; name?: unknown },
  deps: { keys?: JWTVerifyGetKey; audiences?: string[]; now?: Date } = {},
): Promise<VerifiedIdentity> {
  const audiences = deps.audiences ?? appleAppIds();
  if (!audiences.length) throw notConfigured("APPLE_APP_BUNDLE_ID", "Sign in with Apple in the app");
  const { identityToken, nonce } = input;
  if (typeof identityToken !== "string" || identityToken.length > 5000 || typeof nonce !== "string" || nonce.length < 16 || nonce.length > 200) throw failed();
  const keys = deps.keys ?? (appleKeys ??= createRemoteJWKSet(new URL(`${APPLE_ISSUER}/auth/keys`)));
  let claims;
  try {
    claims = (await jwtVerify(identityToken, keys, { issuer: APPLE_ISSUER, audience: audiences, algorithms: ["RS256", "ES256"], currentDate: deps.now })).payload;
  } catch {
    throw failed();
  }
  // The app sends Apple the SHA-256 of a random value and sends us the value itself: a token
  // captured elsewhere cannot be replayed without it.
  if (claims.nonce !== sha256Hex(nonce) || typeof claims.sub !== "string" || !claims.sub) throw failed();
  return {
    provider: "apple",
    subject: claims.sub,
    // With "Hide My Email" this is the person's private relay address; mail sent to it reaches them.
    email: typeof claims.email === "string" ? claims.email : null,
    emailVerified: claims.email_verified === true || claims.email_verified === "true",
    name: typeof input.name === "string" ? input.name : "",
  };
}
