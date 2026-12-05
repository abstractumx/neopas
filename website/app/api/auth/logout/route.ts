import { revokeSession } from "@backend/services/auth";
import { clearSessionCookies } from "@backend/session-http";
import { formRoute, seeOther } from "../../_auth";

export const POST = formRoute(
  async ({ db, who }) => {
    if (who.via === "cookie") await revokeSession(db, who.token);
    return seeOther("/login?signed_out=1", clearSessionCookies());
  },
  () => "/account",
);
