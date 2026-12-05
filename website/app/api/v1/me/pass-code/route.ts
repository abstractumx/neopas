import { getDb } from "@backend/db";
import { reply, route } from "@backend/http";
import { issueHolderCode } from "@backend/services/pass-entry-code";
import { rateLimit } from "@backend/services/ratelimit";
import { requireUser } from "@backend/session-http";

/** The account's personal live pass QR: short-lived, asked for again while the screen is open. */
export const GET = route(async (req) => {
  const db = await getDb();
  const { user } = await requireUser(req, db);
  await rateLimit(db, `pass-code:${user.id}`, 120, 600);
  return reply("GET /api/v1/me/pass-code", await issueHolderCode(db, user));
});
