import { login } from "@backend/services/auth";
import { sessionCookies } from "@backend/session-http";
import { formRoute, requestContext, seeOther, withQuery } from "../../_auth";

export const POST = formRoute(
  async ({ req, db, field, next }) => {
    const session = await login(db, { email: field("email"), password: field("password", 1000) }, requestContext(req), "cookie");
    // Signed in but the address is not confirmed yet: straight to the page where the code is typed.
    const target = !session.user.email_verified ? "/verify" : session.user.age_confirmed ? next : withQuery("/account/complete", { next });
    return seeOther(target, sessionCookies(session));
  },
  (code, { next }) => withQuery("/login", { error: code, next: next === "/" ? undefined : next }),
);
