import { updateProfile } from "@backend/services/account";
import { authDeps, formRoute, mustBeSignedIn, seeOther, withQuery } from "../../_auth";

export const POST = formRoute(
  async ({ req, db, who, field, checked }) => {
    await updateProfile(db, mustBeSignedIn(who), { name: field("name"), marketing_opt_in: checked("marketing_opt_in") }, authDeps(req));
    return seeOther("/account?saved=profile");
  },
  (code) => (code === "auth_required" ? "/login?next=%2Faccount" : withQuery("/account", { error: code })),
);
