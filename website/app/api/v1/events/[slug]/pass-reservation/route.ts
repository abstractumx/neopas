import { revalidatePath } from "next/cache";
import { getDb } from "@backend/db";
import { passCancelHours } from "@backend/env";
import { readJson, reply, route } from "@backend/http";
import { cancelPassReservation, reserveWithPass } from "@backend/services/pass-reservations";
import { rateLimit } from "@backend/services/ratelimit";
import { requireUser } from "@backend/session-http";

type Ctx = { params: Promise<{ slug: string }> };

function refresh(slug: string) {
  try {
    revalidatePath(`/events/${slug}`); // `remaining` and pass seats changed
  } catch {
    /* outside a Next request (tests): nothing to revalidate */
  }
}

/** Reserve entry to this event with the caller's pass. Always one place, for the holder. */
export const POST = route<Ctx>(async (req, ctx) => {
  const { slug } = await ctx.params;
  const body = (await req.clone().text()).trim() ? await readJson(req, 1024) : {};
  const db = await getDb();
  const { user } = await requireUser(req, db, { write: true });
  await rateLimit(db, `pass-reserve:${user.id}`, 30, 600);
  const data = await reserveWithPass(db, user, slug, body);
  refresh(data.event);
  return reply("POST /api/v1/events/{slug}/pass-reservation", data);
});

/** Cancel it (until the cutoff before doors). */
export const DELETE = route<Ctx>(async (req, ctx) => {
  const { slug } = await ctx.params;
  const db = await getDb();
  const { user } = await requireUser(req, db, { write: true });
  const data = await cancelPassReservation(db, user, slug, { cancelHours: passCancelHours() });
  refresh(data.event);
  return reply("DELETE /api/v1/events/{slug}/pass-reservation", { status: "cancelled", event: data.event });
});
