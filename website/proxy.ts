// Runs before every request. Its only job is the optional browse gate
// (REQUIRE_LOGIN_TO_BROWSE); the policy itself lives in backend/access.ts.
import { NextResponse, type NextRequest } from "next/server";
import { gateDecision, requireLoginToBrowse } from "@backend/access";
import { hasGatePass } from "@backend/session-http";

export function proxy(request: NextRequest) {
  const enabled = requireLoginToBrowse();
  if (!enabled) return NextResponse.next();
  const { pathname, search } = request.nextUrl;
  const decision = gateDecision({ pathname, enabled, hasPass: hasGatePass(request) });
  if (decision === "allow") return NextResponse.next();
  if (decision === "unauthorized") {
    return NextResponse.json({ error: { code: "auth_required", message: "Sign in to continue." } }, { status: 401 });
  }
  const login = new URL("/login", request.url);
  login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

export const config = {
  // Everything except build assets and files with an extension.
  matcher: ["/((?!_next/static|_next/image|.*\\.[a-z0-9]+$).*)"],
};
