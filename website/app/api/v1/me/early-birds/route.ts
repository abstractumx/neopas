import { getDb } from "@backend/db";
import { reply, route } from "@backend/http";
import { listMyEarlyBirds } from "@backend/services/early-birds";
import { requireUser } from "@backend/session-http";

// The events whose early-bird list the caller is on. The user id comes from the session only.
export const GET = route(async (req) => {
  const db = await getDb();
  const { user } = await requireUser(req, db);
  return reply("GET /api/v1/me/early-birds", await listMyEarlyBirds(db, user));
});
