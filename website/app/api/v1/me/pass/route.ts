import { getDb } from "@backend/db";
import { passCancelHours } from "@backend/env";
import { reply, route } from "@backend/http";
import { getMyPass } from "@backend/services/passes";
import { requireUser } from "@backend/session-http";

// The caller's own active pass (or null). The user id comes from the session only.
export const GET = route(async (req) => {
  const db = await getDb();
  const { user } = await requireUser(req, db);
  return reply("GET /api/v1/me/pass", await getMyPass(db, user.id, { cancelHours: passCancelHours() }));
});
