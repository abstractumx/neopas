// Where Google (GET, query string) and Apple (cross-site form POST) send the browser back.
// Not subject to the same-origin check by design: the signed transaction cookie plus the
// state / nonce / PKCE checks inside finishOAuth are what tie this request to our own start.
import { getDb } from "@backend/db";
import { AppError } from "@backend/errors";
import { finishOAuth, isOAuthProvider, type OAuthTransaction } from "@backend/integrations/oauth";
import { signInWithIdentity } from "@backend/services/auth";
import { oauthCookie, readOAuthCookie, sessionCookies } from "@backend/session-http";
import { safeNext } from "@shared/next";
import { authDeps, seeOther, withQuery } from "../../../../_auth";

async function handle(req: Request, ctx: { params: Promise<{ provider: string }> }): Promise<Response> {
  const clear = oauthCookie(null);
  try {
    const { provider } = await ctx.params;
    const tx = readOAuthCookie<OAuthTransaction & { next?: string } & Record<string, unknown>>(req);
    if (!isOAuthProvider(provider) || !tx || tx.provider !== provider) {
      throw new AppError(400, "oauth_failed", "Sign-in did not complete. Please try again.");
    }
    // Rebuild the callback on the exact redirect URI we registered, whatever host the proxy shows us.
    let callback: Request | URL;
    let appleUser: string | null = null;
    if (req.method === "POST") {
      const body = (await req.text()).slice(0, 20_000);
      appleUser = new URLSearchParams(body).get("user");
      callback = new Request(tx.redirectUri, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    } else {
      callback = new URL(tx.redirectUri);
      callback.search = new URL(req.url).search;
    }
    const identity = await finishOAuth(tx, callback, appleUser);
    const session = await signInWithIdentity(await getDb(), identity, authDeps(req));
    const next = safeNext(tx.next);
    const target = session.user.age_confirmed ? next : withQuery("/account/complete", { next });
    return seeOther(target, [...sessionCookies(session), clear]);
  } catch (err) {
    if (!(err instanceof AppError)) console.error("[auth] OAuth callback failed:", err);
    const code = err instanceof AppError ? err.code : "oauth_failed";
    return seeOther(withQuery("/login", { error: code }), [clear]);
  }
}

export const GET = handle;
export const POST = handle;
