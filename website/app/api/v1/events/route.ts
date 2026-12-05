import { getDb } from "@backend/db";
import { badRequest } from "@backend/errors";
import { PUBLIC_CACHE, reply, route } from "@backend/http";
import type { VenueType } from "@shared/types";
import { DEFAULT_PAGE_SIZE, listEvents, MAX_PAGE_SIZE } from "@backend/services/events";

export const GET = route(async (req) => {
  const p = new URL(req.url).searchParams;
  const type = p.get("type") || undefined;
  if (type && type !== "club" && type !== "festival") throw badRequest("'type' must be 'club' or 'festival'.");
  const country = p.get("country") || undefined;
  if (country && !/^[A-Za-z]{2}$/.test(country)) throw badRequest("'country' must be an ISO-3166 alpha-2 code.");
  const city = p.get("city") || undefined;
  if (city && city.length > 120) throw badRequest("'city' is too long.");
  const tonight = p.get("tonight");
  if (tonight && !["1", "true", "0", "false"].includes(tonight)) throw badRequest("'tonight' must be true or false.");
  const pass = p.get("pass");
  if (pass && !["1", "true", "0", "false"].includes(pass)) throw badRequest("'pass' must be true or false.");
  const limitRaw = p.get("limit");
  const limit = limitRaw === null ? DEFAULT_PAGE_SIZE : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) throw badRequest(`'limit' must be an integer from 1 to ${MAX_PAGE_SIZE}.`);

  const page = await listEvents(await getDb(), {
    type: type as VenueType | undefined, country, city, limit,
    tonight: tonight === "1" || tonight === "true",
    pass: pass === "1" || pass === "true",
    cursor: p.get("cursor") || null,
  });
  return reply("GET /api/v1/events", page.events, { cache: PUBLIC_CACHE, nextCursor: page.next_cursor });
});
