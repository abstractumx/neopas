import { getDb } from "@backend/db";
import { reply, route } from "@backend/http";
import { issueEntryCode } from "@backend/services/pass-entry-code";
import { rateLimit } from "@backend/services/ratelimit";
import { requireUser } from "@backend/session-http";

type Ctx = { params: Promise<{ slug: string }> };

/** The caller's live entry code for this event: short-lived, asked for again while the screen is open. */
export const POST = route<Ctx>(async (req, ctx) => {
  const { slug } = await ctx.params;
  const db = await getDb();
  const { user } = await requireUser(req, db, { write: true });
  await rateLimit(db, `pass-entry-code:${user.id}`, 120, 600);
  return reply("POST /api/v1/events/{slug}/pass-entry-code", await issueEntryCode(db, user, slug));
});
