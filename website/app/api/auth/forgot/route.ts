import { requestPasswordReset } from "@backend/services/auth";
import { authDeps, formRoute, requestContext, seeOther, withQuery } from "../../_auth";

// Always lands on the same "check your inbox" page, whether or not the address has an account.
export const POST = formRoute(
  async ({ req, db, field }) => {
    await requestPasswordReset(db, field("email"), requestContext(req), authDeps(req));
    return seeOther("/forgot?sent=1");
  },
  (code) => withQuery("/forgot", { error: code }),
);
