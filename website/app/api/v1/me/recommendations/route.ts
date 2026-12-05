import { getDb } from "@backend/db";
import { reply, route } from "@backend/http";
import { listRecommendations } from "@backend/services/profile";
import { requireUser } from "@backend/session-http";

// Upcoming events that fit the caller's taste profile, and why. Suggestions only.
export const GET = route(async (req) => {
  const db = await getDb();
  const { user } = await requireUser(req, db);
  return reply("GET /api/v1/me/recommendations", await listRecommendations(db, user));
});
