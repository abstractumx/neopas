import { getDb } from "@backend/db";
import { AppError } from "@backend/errors";
import { PUBLIC_CACHE, reply, route } from "@backend/http";
import { getEvent } from "@backend/services/events";
import { isSlug } from "@shared/validation";

export const GET = route<{ params: Promise<{ slug: string }> }>(async (_req, ctx) => {
  const { slug } = await ctx.params;
  const event = isSlug(slug) ? await getEvent(await getDb(), slug) : null;
  if (!event) throw new AppError(404, "event_not_found", "This event does not exist.");
  return reply("GET /api/v1/events/{slug}", event, { cache: PUBLIC_CACHE });
});
