// Starts "Continue with Google / Apple": remembers state, nonce and the PKCE verifier in a
// signed httpOnly cookie and sends the browser to the provider.
import { authSecret } from "@backend/access";
import { siteUrl } from "@backend/env";
import { origin } from "@backend/http";
import { beginOAuth, isOAuthProvider, offeredProviders } from "@backend/integrations/oauth";
import { oauthCookie } from "@backend/session-http";
import { safeNext } from "@shared/next";
import { seeOther } from "../../../_auth";

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const offer = isOAuthProvider(provider) ? offeredProviders().find((o) => o.provider === provider) : undefined;
  if (!offer || !isOAuthProvider(provider)) return seeOther("/login?error=provider_unavailable");
  // Outside production the button exists even without credentials; say so instead of failing.
  if (!offer.connected || !authSecret()) return seeOther(`/login/unavailable?provider=${provider}`);
  try {
    const redirectUri = `${siteUrl(origin(req))}/api/auth/oauth/${provider}/callback`;
    const { url, tx } = await beginOAuth(provider, redirectUri);
    const next = safeNext(new URL(req.url).searchParams.get("next"));
    return new Response(null, {
      status: 302,
      headers: { Location: url, "Set-Cookie": oauthCookie({ ...tx, next }), "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error(`[auth] could not start ${provider} sign-in:`, err instanceof Error ? err.message : err);
    return seeOther("/login?error=oauth_failed");
  }
}
