import { resetPassword } from "@backend/services/auth";
import { clearSessionCookies } from "@backend/session-http";
import { authDeps, formRoute, requestContext, seeOther, withQuery } from "../../_auth";

export const POST = formRoute(
  async ({ req, db, field }) => {
    await resetPassword(db, { token: field("token"), password: field("password", 1000) }, requestContext(req), authDeps(req));
    // Every session of the account is gone, including one this browser may have held.
    return seeOther("/login?reset=1", clearSessionCookies());
  },
  (code, { field }) => withQuery("/reset", { token: code === "invalid_token" ? undefined : field("token"), error: code }),
);
