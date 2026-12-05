import { AppError } from "@backend/errors";
import { verifyEmailCode } from "@backend/services/auth";
import { pendingCookie, readPendingCookie, sessionCookies } from "@backend/session-http";
import { authDeps, formRoute, requestContext, seeOther, viaTasteStep, withQuery } from "../../_auth";

// Confirms the e-mail address with the six-digit code. Which account is being confirmed comes
// from the session or the signed pending-sign-up cookie, never from the form.
export const POST = formRoute(
  async ({ req, db, who, field }) => {
    const pending = readPendingCookie(req);
    if (who.user?.email_verified) return seeOther("/account", [pendingCookie(null)]);
    const userId = who.user?.id ?? pending?.uid;
    if (!userId) throw new AppError(401, "auth_required", "Sign in to continue.");
    const session = await verifyEmailCode(db, { userId, code: field("code", 20) }, requestContext(req), authDeps(req));
    const next = pending?.uid === userId ? pending.next : "/";
    return seeOther(viaTasteStep(session.user, next === "/" ? "/account?verified=1" : next), [...sessionCookies(session), pendingCookie(null)]);
  },
  (code) => (code === "auth_required" ? "/login?next=%2Fverify" : withQuery("/verify", { error: code })),
);
