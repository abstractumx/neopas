import { getDb } from "@backend/db";
import { reply, route } from "@backend/http";
import { revokeSession } from "@backend/services/auth";
import { callerForWrite, clearSessionCookies } from "@backend/session-http";

// Revokes the session the request was made with. Succeeds even if it was already gone.
export const POST = route(async (req) => {
  const db = await getDb();
  const who = await callerForWrite(req, db);
  await revokeSession(db, who.token);
  const res = reply("POST /api/v1/auth/logout", { status: "signed_out" });
  if (who.via === "cookie") for (const c of clearSessionCookies()) res.headers.append("Set-Cookie", c);
  return res;
});
