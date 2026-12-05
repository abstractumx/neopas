import { updateProfile } from "@backend/services/account";
import { formRoute, mustBeSignedIn, seeOther, withQuery } from "../../_auth";

export const POST = formRoute(
  async ({ db, who, field }) => {
    await updateProfile(db, mustBeSignedIn(who), { name: field("name") });
    return seeOther("/account?saved=profile");
  },
  (code) => (code === "auth_required" ? "/login?next=%2Faccount" : withQuery("/account", { error: code })),
);
