import { getDb } from "@backend/db";
import { reply, route } from "@backend/http";
import { joinEarlyBirds, leaveEarlyBirds } from "@backend/services/early-birds";
import { rateLimit } from "@backend/services/ratelimit";
import { requireUser } from "@backend/session-http";

type Ctx = { params: Promise<{ slug: string }> };

/** Put the caller on this event's early-bird list. The account comes from the session only. */
export const POST = route<Ctx>(async (req, ctx) => {
  const { slug } = await ctx.params;
  const db = await getDb();
  const { user } = await requireUser(req, db, { write: true });
  await rateLimit(db, `early-bird:${user.id}`, 60, 600);
  return reply("POST /api/v1/events/{slug}/early-bird", await joinEarlyBirds(db, user, slug));
});

/** Take the caller off the list. */
export const DELETE = route<Ctx>(async (req, ctx) => {
  const { slug } = await ctx.params;
  const db = await getDb();
  const { user } = await requireUser(req, db, { write: true });
  return reply("DELETE /api/v1/events/{slug}/early-bird", await leaveEarlyBirds(db, user, slug));
});
