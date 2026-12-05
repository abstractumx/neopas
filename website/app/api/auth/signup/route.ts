import { signup } from "@backend/services/auth";
import { pendingCookie } from "@backend/session-http";
import { authDeps, formRoute, requestContext, seeOther, withQuery } from "../../_auth";

export const POST = formRoute(
  async ({ req, db, field, checked, next }) => {
    const pending = await signup(
      db,
      {
        email: field("email"),
        password: field("password", 1000),
        name: field("name"),
        age_confirmed: checked("age_confirmed"),
        marketing_opt_in: checked("marketing_opt_in"),
      },
      requestContext(req),
      authDeps(req),
    );
    // The browser that chose the password is the one allowed to type the code.
    return seeOther("/verify", [pendingCookie({ uid: pending.userId, email: pending.email, next })]);
  },
  (code, { next }) => withQuery("/signup", { error: code, next: next === "/" ? undefined : next }),
);
