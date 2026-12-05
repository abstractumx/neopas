import { AppError } from "@backend/errors";
import { resendVerification } from "@backend/services/auth";
import { readPendingCookie } from "@backend/session-http";
import { authDeps, formRoute, seeOther, withQuery } from "../../_auth";

// A new code and link for the signed-in user, or for the account this browser signed up as.
export const POST = formRoute(
  async ({ req, db, who }) => {
    const id = who.user?.id ?? readPendingCookie(req)?.uid;
    if (!id) throw new AppError(401, "auth_required", "Sign in to continue.");
    await resendVerification(db, { id }, authDeps(req));
    return seeOther("/verify?sent=1");
  },
  (code) => (code === "auth_required" ? "/login?next=%2Fverify" : withQuery("/verify", { error: code })),
);
