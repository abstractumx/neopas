import { authSecret } from "@backend/access";
import { env } from "@backend/env";
import { clientIp } from "@backend/http";
import { ownerCookie, ownerGate, ownerLogin } from "@backend/services/devboard";
import { formRoute, seeOther, withQuery } from "../../_auth";

// The passphrase form on /development. Same-origin posts only (formRoute); 10 attempts per
// 15 minutes per address. The passphrase is what is checked; the server key signs the cookie.
// A failure goes back to the form with ?error=<code>.
export const POST = formRoute(
  async ({ req, db, field }) => {
    const gate = ownerGate(env("OWNER_PASSPHRASE"), authSecret());
    const token = await ownerLogin(db, { passphrase: field("passphrase", 1000), ip: clientIp(req) }, gate);
    return seeOther("/development", [ownerCookie(token, process.env.NODE_ENV === "production")]);
  },
  (code) => withQuery("/development", { error: code }),
);
