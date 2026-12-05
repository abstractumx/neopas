import { getDb } from "@backend/db";
import { readJson, reply, route } from "@backend/http";
import { updateTasteProfile } from "@backend/services/profile";
import { rateLimit } from "@backend/services/ratelimit";
import { requireUser } from "@backend/session-http";

// The caller's taste profile (genres, age group, kind of night, cities). Optional, and never
// a condition for buying.
export const PUT = route(async (req) => {
  const body = await readJson(req, 8 * 1024);
  const db = await getDb();
  const { user } = await requireUser(req, db, { write: true });
  await rateLimit(db, `profile:${user.id}`, 60, 600);
  return reply("PUT /api/v1/me/profile", await updateTasteProfile(db, user, body));
});
