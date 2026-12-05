import { deleteAccount } from "@backend/services/account";
import { clearSessionCookies } from "@backend/session-http";
import { accountDeps, formRoute, mustBeSignedIn, seeOther, withQuery } from "../../_auth";

export const POST = formRoute(
  async ({ db, who, checked }) => {
    await deleteAccount(db, mustBeSignedIn(who), { confirm: checked("confirm") }, accountDeps());
    return seeOther("/login?deleted=1", clearSessionCookies());
  },
  (code) => (code === "auth_required" ? "/login?next=%2Faccount" : withQuery("/account", { error: code })),
);
