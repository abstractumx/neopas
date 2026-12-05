import { completeProfile } from "@backend/services/account";
import { authDeps, formRoute, mustBeSignedIn, seeOther, viaTasteStep, withQuery } from "../../_auth";

export const POST = formRoute(
  async ({ req, db, who, checked, next }) => {
    const user = await completeProfile(db, mustBeSignedIn(who), { age_confirmed: checked("age_confirmed"), marketing_opt_in: checked("marketing_opt_in") }, authDeps(req));
    return seeOther(viaTasteStep(user, next));
  },
  (code, { next }) => (code === "auth_required" ? "/login" : withQuery("/account/complete", { error: code, next: next === "/" ? undefined : next })),
);
