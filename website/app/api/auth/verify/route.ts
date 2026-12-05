import { verifyEmail } from "@backend/services/auth";
import { sessionCookies } from "@backend/session-http";
import { authDeps, formRoute, requestContext, seeOther, viaTasteStep, withQuery } from "../../_auth";

export const POST = formRoute(
  async ({ req, db, field }) => {
    const session = await verifyEmail(db, { token: field("token"), password: field("password", 1000) }, requestContext(req), authDeps(req));
    return seeOther(viaTasteStep(session.user, "/account?verified=1"), sessionCookies(session));
  },
  (code, { field }) => withQuery("/verify", { token: code === "invalid_token" ? undefined : field("token"), error: code }),
);
