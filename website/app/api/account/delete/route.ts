import { deleteAccount } from "@backend/services/account";
import { clearSessionCookies } from "@backend/session-http";
import { authDeps, formRoute, mustBeSignedIn, seeOther, withQuery } from "../../_auth";

export const POST = formRoute(
  async ({ req, db, who, field, checked }) => {
    await deleteAccount(db, mustBeSignedIn(who), { password: field("password", 1000), confirm: checked("confirm") }, authDeps(req));
    return seeOther("/login?deleted=1", clearSessionCookies());
  },
  (code) => (code === "auth_required" ? "/login?next=%2Faccount" : withQuery("/account", { error: code })),
);
