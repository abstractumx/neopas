import { changePassword } from "@backend/services/account";
import { sessionCookies } from "@backend/session-http";
import { formRoute, mustBeSignedIn, seeOther, withQuery } from "../../_auth";

export const POST = formRoute(
  async ({ db, who, field }) => {
    const user = mustBeSignedIn(who);
    // Every session is revoked; this browser gets a new one.
    const fresh = await changePassword(db, user, { current: field("current", 1000), next: field("password", 1000) });
    return seeOther("/account?saved=password", sessionCookies({ ...fresh, user }));
  },
  (code) => (code === "auth_required" ? "/login?next=%2Faccount" : withQuery("/account", { error: code })),
);
