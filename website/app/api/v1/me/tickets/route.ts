import { getDb } from "@backend/db";
import { reply, route } from "@backend/http";
import { listMyTickets } from "@backend/services/account";
import { requireUser } from "@backend/session-http";

// Only ever the caller's own orders: the user id comes from the session, never from the request.
export const GET = route(async (req) => {
  const db = await getDb();
  const { user } = await requireUser(req, db);
  return reply("GET /api/v1/me/tickets", await listMyTickets(db, user.id));
});
